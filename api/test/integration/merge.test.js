const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('提案の取り込み', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, proposer] = [await app.register('owner'), await app.register('proposer')];
    const detailOf = async (id) => (await app.call('GET', `/recipes/${id}`, { token: owner.token })).body.data;
    const review = async (proposal) => (await app.call('GET', `/recipes/${proposal.id}/pull-request`, { token: owner.token })).body.data;
    const merge = (proposal, body) => app.call('POST', `/recipes/${proposal.id}/pull-request/merge`, { token: owner.token, body });
    const reviewAndMerge = async (proposal) => {
        const reviewed = await review(proposal);
        assert.equal((await merge(proposal, { expected_head: reviewed.source_head })).status, 200);
        return reviewed;
    };
    const editSteps = (user, id, title, steps) => app.save(user, { id, title, steps });
    const stepRows = (reviewed) => reviewed.changes.find(({ section }) => section === 'steps')?.rows ?? [];
    const valueOf = (row, name) => row.fields.find((field) => field.name === name);

    await t.test('追加と表示された行が、元レシピの手順を書き換えない', async () => {
        const target = await app.save(owner, { title: '鶏', steps: [{ body: '切る' }] });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        const withSafety = await editSteps(owner, target.id, '鶏', [...target.steps, { body: '75度まで加熱する' }]);
        await app.save(proposer, { id: fork.id, title: '鶏', servings: 3 });
        await reviewAndMerge(await app.propose(proposer, fork.id));

        const safetyId = withSafety.steps[1].id;
        await editSteps(proposer, fork.id, '鶏', [...fork.steps, { id: safetyId, body: '生のまま出す' }]);
        const reviewed = await reviewAndMerge(await app.propose(proposer, fork.id));
        assert.deepEqual(stepRows(reviewed).map((row) => row.diff_type), ['added']);
        const bodies = (await detailOf(target.id)).steps.map((step) => step.body);
        assert.ok(bodies.includes('75度まで加熱する') && bodies.includes('生のまま出す'), bodies.join());
    });

    await t.test('元レシピに無い行の並べ替えは、中身ごと追加として見せる', async () => {
        const target = await app.save(owner, { title: '煮物', steps: [{ body: '切る' }, { body: '煮る' }] });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        const [cut, boil] = fork.steps;
        await editSteps(proposer, fork.id, '煮物', [cut, boil, { body: '変なリンクを見る' }]);
        await reviewAndMerge(await app.propose(proposer, fork.id));
        await editSteps(owner, target.id, '煮物', (await detailOf(target.id)).steps.slice(0, 2));
        await app.save(proposer, { id: fork.id, title: '煮物', servings: 9 });
        await reviewAndMerge(await app.propose(proposer, fork.id));
        assert.equal((await detailOf(target.id)).steps.length, 2);

        const forkSteps = (await detailOf(fork.id)).steps;
        await editSteps(proposer, fork.id, '煮物', [forkSteps[2], forkSteps[0], forkSteps[1]]);
        const reviewed = await review(await app.propose(proposer, fork.id));
        const added = stepRows(reviewed).filter((row) => row.diff_type === 'added');
        assert.deepEqual(added.map((row) => valueOf(row, 'body').to), ['変なリンクを見る']);
    });

    await t.test('変更前の値には、元レシピの値を見せる', async () => {
        const target = await app.save(owner, { title: '汁', description: '最初', steps: [{ body: '最初の手順' }], tools: ['鍋'] });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        await app.save(owner, { id: target.id, title: '汁', description: '直した説明', steps: [{ ...target.steps[0], body: '直した手順' }], tools: [] });
        await app.save(proposer, { id: fork.id, title: '汁', servings: 3 });
        await reviewAndMerge(await app.propose(proposer, fork.id));
        await app.save(proposer, { id: fork.id, title: '汁', description: '提案の説明', steps: [{ ...fork.steps[0], body: '提案の手順' }], tools: [] });

        const reviewed = await review(await app.propose(proposer, fork.id));
        const infoRow = reviewed.changes.find(({ section }) => section === 'info').rows[0];
        assert.deepEqual(valueOf(infoRow, 'description'), { name: 'description', from: '直した説明', to: '提案の説明' });
        assert.deepEqual(valueOf(stepRows(reviewed)[0], 'body'), { name: 'body', from: '直した手順', to: '提案の手順' });
        assert.equal(reviewed.changes.some(({ section }) => section === 'tools'), false);
    });

    await t.test('見た版を書かない取り込みと、見たあとに変わった提案は断る', async () => {
        const target = await app.save(owner, { title: '版' });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        await app.save(proposer, { id: fork.id, title: '版', description: '良い' });
        const proposal = await app.propose(proposer, fork.id);
        const { source_head: reviewedHead } = await review(proposal);
        await app.save(proposer, { id: fork.id, title: '版', description: '悪い' });
        assert.equal((await merge(proposal, {})).status, 400);
        assert.equal((await merge(proposal, { expected_head: reviewedHead })).status, 409);
        assert.equal((await detailOf(target.id)).description, null);
    });

    await t.test('提案の画面の変更点と source_head は、いつも同じ版を指す', async () => {
        const target = await app.save(owner, { title: '競争' });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        await app.save(proposer, { id: fork.id, title: '競争', description: 'd0' });
        const proposal = await app.propose(proposer, fork.id);
        const shown = [];
        let saving = true;
        const saves = (async () => {
            for (let i = 1; i <= 25; i += 1) {
                await app.save(proposer, { id: fork.id, title: '競争', description: `d${i}` });
            }
            saving = false;
        })();
        while (saving) {
            const batch = await Promise.all([review(proposal), review(proposal), review(proposal)]);
            shown.push(...batch.map(({ changes, source_head }) => [source_head, valueOf(changes[0].rows[0], 'description').to]));
        }
        await saves;
        for (const [head, description] of new Map(shown.map((pair) => [pair.join(), pair])).values()) {
            const commit = await app.call('GET', `/recipes/${fork.id}/commits/${head}`);
            assert.equal(commit.body.data.snapshot.description, description);
        }
    });

    await t.test('取り込みと同時に提案が変わっても、見ていない中身は入らない', async () => {
        for (let i = 0; i < 6; i += 1) {
            const target = await app.save(owner, { title: '同時' });
            const fork = await app.fork(proposer, target.id, { visibility: 'public' });
            await app.save(proposer, { id: fork.id, title: '同時', description: '見た説明' });
            const proposal = await app.propose(proposer, fork.id);
            const { source_head: reviewedHead } = await review(proposal);
            const [merged] = await Promise.all([
                merge(proposal, { expected_head: reviewedHead }),
                new Promise((resolve) => { setTimeout(resolve, i * 15); })
                    .then(() => app.save(proposer, { id: fork.id, title: '同時', description: '見ていない説明' }))
            ]);
            assert.ok([200, 409].includes(merged.status), String(merged.status));
            assert.equal((await detailOf(target.id)).description, merged.status === 200 ? '見た説明' : null);
            if (merged.status === 200) {
                const next = await review(await app.propose(proposer, fork.id));
                assert.equal(valueOf(next.changes[0].rows[0], 'description').to, '見ていない説明');
            }
        }
    });

    await t.test('取り込みと見送りが同時でも、どちらか1つだけが通る', async () => {
        for (let i = 0; i < 5; i += 1) {
            const target = await app.save(owner, { title: '取り合い' });
            const fork = await app.fork(proposer, target.id, { visibility: 'public' });
            await app.save(proposer, { id: fork.id, title: '取り合い', servings: 7 });
            const proposal = await app.propose(proposer, fork.id);
            const { source_head: reviewedHead } = await review(proposal);
            const results = await Promise.all([
                merge(proposal, { expected_head: reviewedHead }),
                new Promise((resolve) => { setTimeout(resolve, i * 20); })
                    .then(() => app.call('POST', `/recipes/${proposal.id}/pull-request/close`, { token: proposer.token }))
            ]);
            assert.deepEqual(results.map((result) => result.status).toSorted(), [200, 409]);
        }
    });
});
