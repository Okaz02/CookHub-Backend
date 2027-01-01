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
    const stepsOf = async (id) => (await detailOf(id)).steps.map((step) => step.body).join('/');
    const editableOf = async (user, id) => (await app.call('GET', `/recipes/${id}/edit`, { token: user.token })).body.data;
    const proposeSteps = async (ownerEdit, proposerEdit) => {
        const target = await app.save(owner, { title: '順番', steps: [{ body: '切る' }, { body: '煮る' }, { body: '盛る' }] });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        await editSteps(owner, target.id, '順番', ownerEdit(target.steps));
        await editSteps(proposer, fork.id, '順番', proposerEdit(fork.steps));
        return { target, fork, proposal: await app.propose(proposer, fork.id) };
    };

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

    await t.test('元レシピから消えた手順は、場所が変わっただけでは戻らず、書き換えたときだけ中身ごと追加として見せる', async () => {
        const target = await app.save(owner, { title: '煮物', steps: [{ body: '切る' }, { body: '煮る' }] });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        const [cut, boil] = fork.steps;
        await editSteps(proposer, fork.id, '煮物', [cut, boil, { body: '変なリンクを見る' }]);
        await reviewAndMerge(await app.propose(proposer, fork.id));
        await editSteps(owner, target.id, '煮物', (await detailOf(target.id)).steps.slice(0, 2));
        await app.save(proposer, { id: fork.id, title: '煮物', servings: 9 });
        await reviewAndMerge(await app.propose(proposer, fork.id));
        assert.equal((await detailOf(target.id)).steps.length, 2);

        const addedSteps = (reviewed) => stepRows(reviewed).filter((row) => row.diff_type === 'added').map((row) => valueOf(row, 'body').to);
        const forkSteps = (await detailOf(fork.id)).steps;
        const { steps: [taste, link, ...rest] } = await editSteps(proposer, fork.id, '煮物', [{ body: '味見する' }, forkSteps[2], forkSteps[0], forkSteps[1]]);
        assert.deepEqual(addedSteps(await reviewAndMerge(await app.propose(proposer, fork.id))), ['味見する']);
        assert.equal(await stepsOf(target.id), '味見する/切る/煮る');

        await editSteps(proposer, fork.id, '煮物', [taste, { ...link, body: '変なリンクを開く' }, ...rest]);
        assert.deepEqual(addedSteps(await review(await app.propose(proposer, fork.id))), ['変なリンクを開く']);
    });

    await t.test('足した行と動かした行は、提案した人のレシピで前にある行のうしろに入る', async () => {
        const [first, before] = [{ body: '米を研ぐ' }, { body: '出汁をとる' }];
        const [cut, boil, serve] = [0, 1, 2];
        const pick = (...places) => (steps) => places.map((place) => (Number.isInteger(place) ? steps[place] : place));
        const cases = [
            [pick(first, before, cut, boil, serve), pick(cut, boil, serve, { body: 'ネギを散らす' }), '米を研ぐ/出汁をとる/切る/煮る/盛る/ネギを散らす'],
            [pick(first, cut, boil, serve), pick({ body: '手を洗う' }, { body: '皮をむく' }, cut, boil, serve), '手を洗う/皮をむく/米を研ぐ/切る/煮る/盛る'],
            [pick(first, cut, boil, serve), pick(cut, serve), '米を研ぐ/切る/盛る'],
            [pick(cut, serve), pick({ body: '手を洗う' }, cut, boil, serve), '手を洗う/切る/盛る'],
            [pick(first, cut, boil, serve), pick(cut, serve, boil), '米を研ぐ/切る/盛る/煮る'],
            [pick(boil, cut, serve), pick(cut, boil, serve, { body: 'ネギを散らす' }), '煮る/切る/盛る/ネギを散らす'],
            [pick(cut, before, boil, serve), pick(cut, { body: '塩をふる' }, boil, serve), '切る/塩をふる/出汁をとる/煮る/盛る'],
            [pick(cut, boil, serve), pick(serve, cut, boil), '盛る/切る/煮る']
        ];
        for (const [ownerEdit, proposerEdit, expected] of cases) {
            const { target, proposal } = await proposeSteps(ownerEdit, proposerEdit);
            await reviewAndMerge(proposal);
            assert.equal(await stepsOf(target.id), expected);
        }
    });

    await t.test('2回目の提案でも、元レシピにだけある行の場所は変わらない', async () => {
        const { target, fork, proposal } = await proposeSteps(
            (steps) => [{ body: '米を研ぐ' }, ...steps], (steps) => [...steps, { body: 'ネギを散らす' }]
        );
        await reviewAndMerge(proposal);
        const forkSteps = (await detailOf(fork.id)).steps;
        await editSteps(proposer, fork.id, '順番', [{ body: '手を洗う' }, { body: '皮をむく' }, ...forkSteps]);
        await reviewAndMerge(await app.propose(proposer, fork.id));
        assert.equal(await stepsOf(target.id), '手を洗う/皮をむく/米を研ぐ/切る/煮る/盛る/ネギを散らす');
    });

    await t.test('同じ行の違う項目を変えていれば両方が入り、同じ項目を違う値にしていれば断る', async () => {
        const base = { title: '味', servings: 2, ingredients: [{ name: '砂糖', amount: '10g' }, { name: '酒', amount: '20g' }], steps: [{ body: '煮る' }] };
        const mergeEdits = async (ownerEdit, proposerEdit) => {
            const target = await app.save(owner, base);
            const fork = await app.fork(proposer, target.id, { visibility: 'public' });
            await app.save(owner, { id: target.id, title: '味', ...ownerEdit(await editableOf(owner, target.id)) });
            await app.save(proposer, { id: fork.id, title: '味', ...proposerEdit(await editableOf(proposer, fork.id)) });
            const proposal = await app.propose(proposer, fork.id);
            const { source_head: expected_head } = await review(proposal);
            const ownVersion = await detailOf(target.id);
            const merged = await merge(proposal, { expected_head });
            return { merged, ownVersion, after: await detailOf(target.id), proposalAfter: await review(proposal) };
        };
        const line = (place, change) => ({ ingredients }) => ({ ingredients: ingredients.map((item, index) => (index === place ? { ...item, ...change } : item)) });
        const without = (place) => ({ ingredients }) => ({ ingredients: ingredients.toSpliced(place, 1) });

        const both = await mergeEdits(line(0, { name: 'きび砂糖' }), line(0, { amount: '5g' }));
        assert.equal(both.merged.status, 200);
        assert.deepEqual(both.after.ingredients.map(({ name, amount, unit }) => [name, amount, unit]), [['きび砂糖', 5, 'g'], ['酒', 20, 'g']]);

        const same = await mergeEdits(line(0, { amount: '5g' }), line(0, { amount: '5g' }));
        assert.deepEqual([same.merged.status, same.proposalAfter.status], [200, 'merged']);

        const clashes = [
            [line(0, { amount: '8g' }), line(0, { amount: '5g' }), 'recipe_ingredients'],
            [line(0, { amount: '8g' }), without(0), 'recipe_ingredients'],
            [without(0), line(0, { amount: '5g' }), 'recipe_ingredients'],
            [() => ({ servings: 4 }), () => ({ servings: 3 }), 'recipe_contents']
        ];
        for (const [ownerEdit, proposerEdit, table] of clashes) {
            const { merged, ownVersion, after, proposalAfter } = await mergeEdits(ownerEdit, proposerEdit);
            assert.deepEqual([merged.status, merged.body.conflicts], [409, [{ table, count: 1 }]]);
            assert.deepEqual([after.servings, after.ingredients], [ownVersion.servings, ownVersion.ingredients]);
            assert.equal(proposalAfter.status, 'open');
        }
    });

    await t.test('取り込む前に見せる塩分と糖質は、取り込んだあとの値と同じ', async () => {
        const target = await app.save(owner, { title: '煮物', servings: 1, ingredients: [{ name: '砂糖', amount: '50g' }] });
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        const [{ id }] = target.ingredients;
        await app.save(owner, { id: target.id, title: '煮物', servings: 1, ingredients: [{ id, name: '砂糖', amount: '30g' }] });
        await app.save(proposer, { id: fork.id, title: '煮物', servings: 1, ingredients: [{ name: '醤油', amount: '大さじ1' }, { id, name: '砂糖', amount: '50g' }] });
        const { nutrition } = await reviewAndMerge(await app.propose(proposer, fork.id));
        const { salt, sugar } = (await detailOf(target.id)).nutrition;
        assert.deepEqual([nutrition.after.salt, nutrition.after.sugar], [salt, sugar]);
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

    await t.test('起動時に消すのは、取り込みの途中ではありえない古いブランチだけ', async () => {
        const { deleteStaleMergeBranches } = require('../../src/db/recipeContentDb');
        const minutesAgo = (minutes) => `merge-${Date.now() - minutes * 60 * 1000}-pr-1-abcd1234`;
        const names = [minutesAgo(1), minutesAgo(11), 'merge-pr-1-abcd1234', 'other'];
        for (const name of names) {
            await app.admin.query('CALL DOLT_BRANCH(?)', [name]);
        }
        await deleteStaleMergeBranches();
        const [left] = await app.admin.query("SELECT name FROM dolt_branches WHERE name <> 'main' ORDER BY name");
        assert.deepEqual(left.map(({ name }) => name), [names[0], 'other']);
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
