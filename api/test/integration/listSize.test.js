const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

const LONG = 'あ'.repeat(20_000);
const EXCERPT = 200;

test('一覧の大きさ', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, other] = [await app.register('owner'), await app.register('other')];
    const recipe = await app.save(owner, { title: '長い', description: LONG });
    const [[{ recipe_id: recipeId }]] = await app.admin.query('SELECT recipe_id FROM recipes WHERE public_id = ?', [recipe.id]);
    const get = async (path, user = null) => (await app.call('GET', path, { token: user?.token })).body.data;
    const insertRecipes = async (count, firstId, ownerId) => {
        const ids = Array.from({ length: count }, (_, index) => firstId + index);
        await app.admin.query('INSERT INTO recipes (recipe_id, public_id, owner_id) VALUES ?', [ids.map((id) => [id, String(id).padStart(12, '0'), ownerId])]);
        await app.admin.query('INSERT INTO recipe_contents (recipe_id, title) VALUES ?', [ids.map((id) => [id, `r${id}`])]);
        return ids;
    };

    await t.test('一覧には説明の先頭だけを載せ、詳細には全部を載せる', async () => {
        await app.call('POST', `/recipes/${recipe.id}/collaborators`, { token: owner.token, body: { username: 'other', role: 'editor' } });
        const home = await get('/recipes/home');
        const lists = [
            home.active_recipes, home.popular_recipes, await get('/recipes/popular'), await get('/recipes/active'),
            (await get('/recipes/search?q=長い')).recipes, await get('/users/owner/recipes'), (await get('/users/owner')).original_recipes,
            (await get('/recipes/mine', owner)).public_recipes, await get('/recipes/shared', other)
        ];
        for (const [index, list] of lists.entries()) {
            assert.deepEqual(list.map((item) => item.description.length), [EXCERPT], String(index));
        }
        assert.equal((await get(`/recipes/${recipe.id}`)).description.length, LONG.length);
        assert.equal((await app.save(owner, { id: recipe.id, title: '長い' })).description.length, LONG.length);
    });

    await t.test('提案の一覧は新しい100件と本文の先頭だけで、未対応の数は全部を数える', async () => {
        const fork = await app.fork(other, recipe.id, { visibility: 'public' });
        await app.save(other, { id: fork.id, title: '長い', servings: 3 });
        const proposal = await app.propose(other, fork.id, { content: LONG });
        const [[{ source_recipe_id: sourceId }]] = await app.admin.query('SELECT source_recipe_id FROM recipe_pull_requests');
        await app.admin.query(
            'INSERT INTO recipe_pull_requests (target_recipe_id, source_recipe_id, user_id, title, content) VALUES ?',
            [Array.from({ length: 150 }, (_, index) => [recipeId, sourceId, other.user_id, `p${index}`, LONG])]
        );
        const detail = await get(`/recipes/${recipe.id}`);
        const own = await get('/users/me', owner);
        for (const list of [
            detail.pull_requests, await get(`/recipes/${recipe.id}/pull-requests`), await get('/recipes/pull-requests/mine', other),
            await get('/recipes/pull-requests/received', owner), own.received_pull_requests, (await get('/users/me', other)).sent_pull_requests
        ]) {
            assert.equal(list.length, 100);
            assert.ok(list.every((item) => item.content.length === EXCERPT));
        }
        assert.equal(detail.pull_requests[0].proposer.stats.proposals_open, 151);
        assert.equal(detail.open_pull_requests_count, 151);
        assert.equal((await get(`/recipes/${proposal.id}/pull-request`)).content.length, LONG.length);
    });

    await t.test('提案のやり取りは新しい200件のコメントまで', async () => {
        await app.admin.query(
            'INSERT INTO recipe_pull_request_comments (pull_request_id, user_id, body) VALUES ?',
            [Array.from({ length: 250 }, (_, index) => [1, other.user_id, `c${index}`])]
        );
        for (const thread of [(await get('/recipes/1/pull-request')).thread, await get('/recipes/1/pull-request/comments')]) {
            const comments = thread.filter((entry) => entry.kind === 'comment').map((entry) => entry.comment.body);
            assert.deepEqual([comments.length, comments[0], comments.at(-1)], [200, 'c50', 'c249']);
        }
    });

    await t.test('1人のレシピの一覧と、共有された一覧は1000件まで', async () => {
        await insertRecipes(1100, 10_000, other.user_id);
        assert.equal((await get('/users/other/recipes')).length, 1000);
        const page = await get('/users/other');
        assert.equal(page.original_recipes.length + page.arrangements.length, 1000);
        const mine = await get('/recipes/mine', other);
        assert.equal(mine.public_recipes.length + mine.private_recipes.length, 1000);
        await app.admin.query('INSERT INTO recipe_collaborators (recipe_id, user_id) SELECT recipe_id, ? FROM recipes WHERE owner_id = ?', [owner.user_id, other.user_id]);
        assert.equal((await get('/recipes/shared', owner)).length, 1000);
    });

    await t.test('フォローの一覧は1000件まで', async () => {
        const ids = Array.from({ length: 1100 }, (_, index) => 50_000 + index);
        await app.admin.query('INSERT INTO accounts (user_id, username, email) VALUES ?', [ids.map((id) => [id, `u${id}`, `u${id}@example.com`])]);
        await app.admin.query('INSERT INTO account_follows (follower_id, followee_id) VALUES ?', [ids.flatMap((id) => [[id, owner.user_id], [owner.user_id, id]])]);
        assert.equal((await get('/users/owner/followers')).length, 1000);
        assert.equal((await get('/users/owner/following')).length, 1000);
    });

    await t.test('キッチンは100件まで', async () => {
        const add = () => app.call('POST', '/users/me/kitchens', { token: owner.token, body: { name: 'k' } });
        await app.admin.query('INSERT INTO account_kitchens (user_id, name, tools) VALUES ?', [Array.from({ length: 99 }, () => [owner.user_id, 'k', '[]'])]);
        assert.equal((await add()).status, 201);
        assert.equal((await add()).status, 409);
        assert.equal((await get('/users/me/kitchens', owner)).length, 100);
    });
});
