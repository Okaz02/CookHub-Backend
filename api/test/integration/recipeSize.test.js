const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, countQueries, startIntegrationApp } = require('./helpers');

const MAX_LINES = 200;
const steps = (count, body = '手順') => Array.from({ length: count }, (_, index) => ({ body: `${body}${index}` }));
const tools = (count, name) => Array.from({ length: count }, (_, index) => `${name}${index}`);
const ingredients = (count) => Array.from({ length: count }, (_, index) => ({ name: `材料${index}`, amount: '1g' }));

test('レシピの行数', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, proposer] = [await app.register('owner'), await app.register('proposer')];
    const put = (user, body) => app.putRecipe(user, body);
    const mergeProposal = async (proposal) => {
        const { body } = await app.call('GET', `/recipes/${proposal.id}/pull-request`, { token: owner.token });
        return app.call('POST', `/recipes/${proposal.id}/pull-request/merge`, { token: owner.token, body: { expected_head: body.data.source_head } });
    };

    await t.test('材料と手順は200行まで', async () => {
        const saved = await put(owner, { title: '多い', ingredients: ingredients(MAX_LINES), steps: steps(MAX_LINES) });
        assert.equal(saved.status, 200);
        assert.deepEqual([saved.body.data.ingredients.length, saved.body.data.steps.length], [MAX_LINES, MAX_LINES]);
        assert.equal(saved.body.data.steps[150].body, '手順150');
        assert.equal((await put(owner, { title: '多すぎ', steps: steps(MAX_LINES + 1) })).status, 400);
        assert.equal((await put(owner, { title: '多すぎ', ingredients: ingredients(MAX_LINES + 1) })).status, 400);
        assert.equal((await put(owner, { title: '空行', ingredients: Array.from({ length: 10_000 }, () => ({ name: '' })) })).status, 400);
    });

    await t.test('行は1回の問い合わせでまとめて書く', async () => {
        const recipe = await app.save(owner, { title: '数える', steps: steps(3) });
        const saveSteps = (rows) => countQueries(async () => {
            assert.equal((await put(owner, { id: recipe.id, title: '数える', steps: rows })).status, 200);
        });
        const few = await saveSteps(steps(3, 'a'));
        const many = await saveSteps(steps(MAX_LINES, 'b'));
        assert.deepEqual([few > 0, many], [true, few]);
    });

    await t.test('取り込みで200行を超えるときは断る', async () => {
        const target = await app.save(owner, { title: '満杯' });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        await put(proposer, { id: fork.id, title: '満杯', steps: steps(150, '提案') });
        await put(owner, { id: target.id, title: '満杯', steps: steps(150, '元') });
        assert.equal((await mergeProposal(await app.propose(proposer, fork.id))).status, 409);
        assert.equal((await app.call('GET', `/recipes/${target.id}`)).body.data.steps.length, 150);
    });

    await t.test('取り込みで器具が30個を超えるときも断る', async () => {
        const target = await app.save(owner, { title: '道具' });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        await app.save(proposer, { id: fork.id, title: '道具', tools: tools(16, '提案') });
        await app.save(owner, { id: target.id, title: '道具', tools: tools(15, '元') });
        const proposal = await app.propose(proposer, fork.id);
        const { status, body } = await mergeProposal(proposal);
        assert.deepEqual([status, body.error], [409, '取り込むと器具が30個を超えます。器具を減らしてから取り込んでください']);
        await app.save(proposer, { id: fork.id, title: '道具', tools: tools(15, '提案') });
        assert.equal((await mergeProposal(proposal)).status, 200);
    });

    await t.test('取り込みも、変わった行をまとめて書く', async () => {
        const mergeChanging = async (count) => {
            const target = await app.save(owner, { title: '元', tools: ['鍋', 'IH'], ingredients: ingredients(MAX_LINES), steps: steps(MAX_LINES) });
            const fork = await app.fork(proposer, target.id, { visibility: 'public' });
            const changed = await app.save(proposer, {
                id: fork.id,
                title: '元',
                tools: ['鍋', 'フライパン'],
                ingredients: fork.ingredients.slice(1).map((line, index) => ({ id: line.id, name: line.name, amount: index < count ? '2g' : '1g' })),
                steps: fork.steps.slice(1).map((line, index) => ({ ...line, body: index < count ? `直した${index}` : line.body }))
            });
            const proposal = await app.propose(proposer, fork.id);
            const { source_head } = (await app.call('GET', `/recipes/${proposal.id}/pull-request`, { token: owner.token })).body.data;
            const queries = await countQueries(async () => {
                const merged = await app.call('POST', `/recipes/${proposal.id}/pull-request/merge`, { token: owner.token, body: { expected_head: source_head } });
                assert.equal(merged.status, 200);
            });
            const after = (await app.call('GET', `/recipes/${target.id}`)).body.data;
            assert.deepEqual([after.tools, after.ingredients, after.steps], [changed.tools, changed.ingredients, changed.steps]);
            return queries;
        };
        const few = await mergeChanging(1);
        const many = await mergeChanging(MAX_LINES - 1);
        assert.ok(many <= few, `${many} > ${few}`);
    });
});
