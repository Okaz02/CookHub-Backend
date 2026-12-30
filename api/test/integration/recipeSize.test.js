const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

const MAX_LINES = 200;
const steps = (count, body = '手順') => Array.from({ length: count }, (_, index) => ({ body: `${body}${index}` }));
const ingredients = (count) => Array.from({ length: count }, (_, index) => ({ name: `材料${index}`, amount: '1g' }));

test('レシピの行数', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, proposer] = [await app.register('owner'), await app.register('proposer')];
    const put = (user, body) => app.call('PUT', '/recipes', { token: user.token, body });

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
        const countQueries = async (body) => {
            const [[before]] = await app.admin.query("SHOW GLOBAL STATUS LIKE 'Questions'");
            assert.equal((await put(owner, { id: recipe.id, title: '数える', ...body })).status, 200);
            const [[after]] = await app.admin.query("SHOW GLOBAL STATUS LIKE 'Questions'");
            return Number(after.Value) - Number(before.Value);
        };
        const few = await countQueries({ steps: steps(3, 'a') });
        const many = await countQueries({ steps: steps(MAX_LINES, 'b') });
        assert.ok(few > 0 && many - few < 10, `${few} → ${many}`);
    });

    await t.test('取り込みで200行を超えるときは断る', async () => {
        const target = await app.save(owner, { title: '満杯' });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        await put(proposer, { id: fork.id, title: '満杯', steps: steps(150, '提案') });
        await put(owner, { id: target.id, title: '満杯', steps: steps(150, '元') });
        const proposal = await app.propose(proposer, fork.id);
        const reviewed = await app.call('GET', `/recipes/${proposal.id}/pull-request`, { token: owner.token });
        const merged = await app.call('POST', `/recipes/${proposal.id}/pull-request/merge`, {
            token: owner.token, body: { expected_head: reviewed.body.data.source_head }
        });
        assert.equal(merged.status, 409);
        assert.equal((await app.call('GET', `/recipes/${target.id}`)).body.data.steps.length, 150);
    });
});
