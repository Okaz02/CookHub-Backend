const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('返事待ちの提案', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, proposer] = [await app.register('owner'), await app.register('proposer')];
    const target = await app.save(owner, { title: '元' });
    const changedFork = async (servings) => {
        const fork = await app.fork(proposer, target.id, {});
        await app.save(proposer, { id: fork.id, title: 'アレンジ', servings });
        return fork;
    };
    const send = (fork) => app.call('POST', `/recipes/${fork.id}/pull-request/create`, { token: proposer.token, body: { title: '改良' } });
    const close = (id) => app.call('POST', `/recipes/${id}/pull-request/close`, { token: proposer.token });
    const statusesOf = async (fork) => (await app.admin.query(
        'SELECT p.id, p.status FROM recipe_pull_requests p JOIN recipes r ON r.recipe_id = p.source_recipe_id WHERE r.public_id = ? ORDER BY p.id', [fork.id]
    ))[0];

    await t.test('1つのアレンジから、返事待ちの提案は1件だけ出せる', async () => {
        const fork = await changedFork(2);
        const first = await send(fork);
        assert.equal(first.status, 201);
        const refused = await send(fork);
        assert.deepEqual([refused.status, refused.body.error], [409, 'このアレンジからの提案は、もう返事待ちです。見送ると、新しく出せます']);
        assert.equal((await send(await changedFork(3))).status, 201);

        await close(first.body.data.id);
        assert.equal((await send(fork)).status, 201);
        assert.deepEqual((await statusesOf(fork)).map((row) => row.status), ['closed', 'open']);
    });

    await t.test('返事待ちの提案は、出した本人がアレンジを開いたときだけ返る', async () => {
        const fork = await app.fork(proposer, target.id, { visibility: 'public' });
        await app.save(proposer, { id: fork.id, title: 'アレンジ', servings: 7 });
        const pendingFor = async (user) => (await app.call('GET', `/recipes/${fork.id}`, { token: user?.token })).body.data.pending_proposal;
        assert.equal(await pendingFor(proposer), null);
        const sent = (await send(fork)).body.data;
        assert.deepEqual(await pendingFor(proposer), sent);
        assert.deepEqual([await pendingFor(owner), await pendingFor(null)], [null, null]);
        await close(sent.id);
        assert.equal(await pendingFor(proposer), null);
    });

    await t.test('同時に送っても1件だけになる', async () => {
        const fork = await changedFork(4);
        const responses = await Promise.all(Array.from({ length: 8 }, () => send(fork)));
        assert.deepEqual(responses.map(({ status }) => status).toSorted(), [201, ...Array(7).fill(409)]);
        assert.equal((await statusesOf(fork)).length, 1);
    });

    await t.test('前から複数開いている提案は、そのまま残り、1件ずつ閉じられる', async () => {
        const fork = await changedFork(5);
        await send(fork);
        await app.admin.query(
            `INSERT INTO recipe_pull_requests (source_recipe_id, target_recipe_id, user_id, title)
             SELECT source_recipe_id, target_recipe_id, user_id, '前からの提案' FROM recipe_pull_requests p JOIN recipes r ON r.recipe_id = p.source_recipe_id WHERE r.public_id = ?`, [fork.id]
        );
        const [first, second] = await statusesOf(fork);
        assert.equal((await send(fork)).status, 409);
        assert.equal((await close(first.id)).status, 200);
        assert.equal((await send(fork)).status, 409);
        assert.equal((await close(second.id)).status, 200);
        assert.equal((await send(fork)).status, 201);
    });
});
