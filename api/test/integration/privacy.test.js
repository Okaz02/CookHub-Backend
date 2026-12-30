const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('非公開のレシピの情報', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [tanaka, sato, suzuki] = [await app.register('tanaka'), await app.register('sato'), await app.register('suzuki')];
    const get = async (path, user = null) => app.call('GET', path, { token: user?.token });
    const setVisibility = (user, id, visibility, title) => app.call('PUT', '/recipes', { token: user.token, body: { id, title, visibility } });

    await t.test('非公開になった元レシピの名前・オーナー・ID は、アレンジのどこにも出ない', async () => {
        const secret = await app.save(tanaka, { title: 'ひみつの煮物' });
        const fork = await app.fork(sato, secret.id, { title: '別の名前', visibility: 'public', servings: 4 });
        await app.call('POST', '/users/sato/follow', { token: suzuki.token });

        const before = await get(`/recipes/${fork.id}`);
        assert.equal(before.body.data.parent_recipe_id, secret.id);
        assert.match(before.body.data.latest_commit.message, /^元のレシピ: 「ひみつの煮物」（tanakaさん）/);

        await setVisibility(tanaka, secret.id, 'private', 'ひみつの煮物');
        const pages = [
            `/recipes/${fork.id}`,
            `/recipes/${fork.id}/commits`,
            `/recipes/${fork.id}/commits/${fork.latest_commit.sha}`,
            `/recipes/${fork.id}/family`,
            '/recipes/home',
            '/recipes/popular',
            '/recipes/active',
            '/recipes/feed',
            '/recipes/search?q=別の',
            '/users/sato',
            '/users/sato/recipes'
        ];
        for (const page of pages) {
            const { status, body } = await get(page, suzuki);
            assert.equal(status, 200, page);
            const text = JSON.stringify(body);
            assert.ok(text.includes('別の名前') || text.includes('アレンジを作成'), page);
            assert.ok(!text.includes('ひみつの煮物') && !text.includes(secret.id), `${page}: ${text.slice(0, 600)}`);
        }
        const family = await get(`/recipes/${fork.id}/family`, suzuki);
        assert.deepEqual(family.body.data.nodes.map((node) => node.variant), ['arrange']);
        const owner = await get(`/recipes/${fork.id}/commits`, tanaka);
        assert.match(owner.body.data.at(-1).message, /ひみつの煮物/);
    });

    await t.test('削除された元レシピの名前も、アレンジに残さない', async () => {
        const base = await app.save(tanaka, { title: '消したレシピ' });
        const fork = await app.fork(sato, base.id, { title: '残るほう', visibility: 'public' });
        await app.call('DELETE', `/recipes/${base.id}`, { token: tanaka.token });
        assert.ok(!JSON.stringify((await get(`/recipes/${fork.id}`)).body).includes('消したレシピ'));
        assert.ok(!JSON.stringify((await get(`/recipes/${fork.id}/commits`)).body).includes('消したレシピ'));
    });

    await t.test('元レシピが非公開のあいだ、アレンジは公開にできない', async () => {
        const secret = await app.save(tanaka, { title: '門外不出', visibility: 'private' });
        await app.call('POST', `/recipes/${secret.id}/collaborators`, { token: tanaka.token, body: { username: 'sato', role: 'viewer' } });
        const fork = await app.fork(sato, secret.id, { visibility: 'public' });
        assert.equal(fork.visibility, 'private');
        const refused = await setVisibility(sato, fork.id, 'public', '門外不出');
        assert.equal(refused.status, 403);
        assert.equal((await get(`/recipes/${fork.id}`)).status, 404);

        const secondFork = await app.fork(sato, fork.id, {});
        assert.equal((await setVisibility(sato, secondFork.id, 'public', '孫')).status, 403);

        const ownFork = await app.fork(tanaka, secret.id, {});
        assert.equal((await setVisibility(tanaka, ownFork.id, 'public', '自分のもの')).status, 200);
        await setVisibility(tanaka, secret.id, 'public', '門外不出');
        assert.equal((await setVisibility(sato, fork.id, 'public', '公開')).status, 200);
    });
});
