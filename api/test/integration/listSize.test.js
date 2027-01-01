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
    const read = async (path, user = null) => (await app.call('GET', path, { token: user?.token })).body;
    const get = async (path, user) => (await read(path, user)).data;
    const keyOf = (item) => item.id ?? item.user_id ?? item.sha;

    const readPart = async (path, { list, user, ...range }) => {
        const query = new URLSearchParams({ ...(list && { list }), ...range });
        const { data, has_more: hasMore } = await read(`${path}${path.includes('?') ? '&' : '?'}${query}`, user);
        if (list) {
            assert.deepEqual([Object.keys(data), Object.keys(hasMore)], [[list], [list]], path);
        }
        return { keys: (list ? data[list] : data).map(keyOf), hasMore: list ? hasMore[list] : hasMore };
    };
    const assertComesInParts = async (path, { size, ...reader }) => {
        const label = `${path} ${reader.list}`;
        const [first, second] = [await readPart(path, reader), await readPart(path, { ...reader, offset: 30 })];
        assert.deepEqual([first, second].map(({ keys, hasMore }) => [keys.length, hasMore]), [[30, true], [30, true]], label);
        const both = await readPart(path, { ...reader, limit: 60 });
        assert.deepEqual([...first.keys, ...second.keys], both.keys, label);
        assert.equal(new Set(both.keys).size, 60, label);
        const last = await readPart(path, { ...reader, offset: size - 10 });
        assert.deepEqual([last.keys.length, last.hasMore], [10, false], label);
    };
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
            home.active_recipes, home.popular_recipes,
            (await get('/recipes/search?q=長い')).recipes, await get('/users/owner/recipes'), (await get('/users/owner')).original_recipes,
            (await get('/recipes/mine', owner)).public_recipes, (await get('/recipes/mine', other)).shared_recipes
        ];
        for (const [index, list] of lists.entries()) {
            assert.deepEqual(list.map((item) => item.description.length), [EXCERPT], String(index));
        }
        assert.equal((await get(`/recipes/${recipe.id}`)).description.length, LONG.length);
        assert.equal((await app.save(owner, { id: recipe.id, title: '長い' })).description.length, LONG.length);
    });

    await t.test('提案の一覧は本文の先頭だけを30件ずつ返し、数は全部を数える', async () => {
        const fork = await app.fork(other, recipe.id, { visibility: 'public' });
        await app.save(other, { id: fork.id, title: '長い', servings: 3 });
        const proposal = await app.propose(other, fork.id, { content: LONG });
        const [[{ source_recipe_id: sourceId }]] = await app.admin.query('SELECT source_recipe_id FROM recipe_pull_requests');
        await app.admin.query(
            'INSERT INTO recipe_pull_requests (target_recipe_id, source_recipe_id, user_id, title, content) VALUES ?',
            [Array.from({ length: 150 }, (_, index) => [recipeId, sourceId, other.user_id, `p${index}`, LONG])]
        );
        const detail = await read(`/recipes/${recipe.id}`);
        const [ownerPage, otherPage] = [await read('/users/me', owner), await read('/users/me', other)];
        for (const list of [detail.data.pull_requests, ownerPage.data.received_pull_requests, otherPage.data.sent_pull_requests]) {
            assert.ok(list.every((item) => item.content.length === EXCERPT));
        }
        assert.equal(detail.data.pull_requests[0].proposer.stats.proposals_open, 151);
        assert.equal(detail.data.open_pull_requests_count, 151);
        assert.equal(detail.totals.pull_requests, 151);
        assert.deepEqual([ownerPage.totals, otherPage.totals], [
            { received_pull_requests: 151, sent_pull_requests: 0 }, { received_pull_requests: 0, sent_pull_requests: 151 }
        ]);
        await assertComesInParts(`/recipes/${recipe.id}`, { list: 'pull_requests', size: 151 });
        await assertComesInParts('/users/me', { list: 'received_pull_requests', size: 151, user: owner });
        await assertComesInParts('/users/me', { list: 'sent_pull_requests', size: 151, user: other });
        assert.equal((await get(`/recipes/${proposal.id}/pull-request`)).content.length, LONG.length);
    });

    await t.test('提案のやり取りは新しい200件のコメントまで', async () => {
        await app.admin.query(
            'INSERT INTO recipe_pull_request_comments (pull_request_id, user_id, body) VALUES ?',
            [Array.from({ length: 250 }, (_, index) => [1, other.user_id, `c${index}`])]
        );
        const { thread } = await get('/recipes/1/pull-request');
        const comments = thread.filter((entry) => entry.kind === 'comment').map((entry) => entry.comment.body);
        assert.deepEqual([comments.length, comments[0], comments.at(-1)], [200, 'c50', 'c249']);
    });

    await t.test('1人のレシピの一覧と、共有された一覧は30件ずつ返す', async () => {
        const ids = await insertRecipes(300, 10_000, other.user_id);
        await app.admin.query("UPDATE recipes SET visibility = 'private' WHERE recipe_id IN (?)", [ids.slice(0, 100)]);
        await app.admin.query('UPDATE recipes SET parent_recipe_id = ? WHERE recipe_id IN (?)', [recipeId, ids.slice(100, 200)]);
        await app.admin.query('INSERT INTO recipe_collaborators (recipe_id, user_id) SELECT recipe_id, ? FROM recipes WHERE owner_id = ?', [owner.user_id, other.user_id]);
        await assertComesInParts('/users/other/recipes', { size: 201 });
        await assertComesInParts('/users/other/recipes?sort=stars', { size: 201 });
        await assertComesInParts('/users/other', { list: 'original_recipes', size: 100 });
        await assertComesInParts('/users/other', { list: 'arrangements', size: 101 });
        await assertComesInParts('/users/me', { list: 'original_recipes', size: 200, user: other });
        await assertComesInParts('/recipes/mine', { list: 'public_recipes', size: 201, user: other });
        await assertComesInParts('/recipes/mine', { list: 'private_recipes', size: 100, user: other });
        await assertComesInParts('/recipes/mine', { list: 'shared_recipes', size: 301, user: owner });
        assert.deepEqual((await read('/recipes/mine', other)).totals, { public_recipes: 201, private_recipes: 100, shared_recipes: 1 });
    });

    await t.test('フォローの一覧は30件ずつ返す', async () => {
        const ids = Array.from({ length: 200 }, (_, index) => 50_000 + index);
        await app.admin.query('INSERT INTO accounts (user_id, username, email) VALUES ?', [ids.map((id) => [id, `u${id}`, `u${id}@example.com`])]);
        await app.admin.query('INSERT INTO account_follows (follower_id, followee_id) VALUES ?', [ids.flatMap((id) => [[id, owner.user_id], [owner.user_id, id]])]);
        await assertComesInParts('/users/owner/followers', { size: 200 });
        await assertComesInParts('/users/owner/following', { size: 200 });
    });

    await t.test('ホームの一覧と検索の結果は30件ずつ返し、検索で見つかった人は最初にだけ付ける', async () => {
        const ids = Array.from({ length: 100 }, (_, index) => 50_000 + index);
        await app.admin.query('INSERT INTO recipes (recipe_id, public_id, owner_id) VALUES ?', [ids.map((id) => [id, String(id).padStart(12, '0'), id])]);
        await app.admin.query('INSERT INTO recipe_contents (recipe_id, title) VALUES ?', [ids.map((id) => [id, `ひとり1件${id}`])]);
        await app.admin.query('INSERT INTO recipe_events (recipe_id, actor_id, kind, message) VALUES ?', [ids.map((id) => [id, id, 'create', 'm'])]);
        await assertComesInParts('/recipes/home', { list: 'feed_events', size: 100, user: owner });
        await assertComesInParts('/recipes/home', { list: 'popular_recipes', size: 104 });
        await assertComesInParts('/recipes/home', { list: 'active_recipes', size: 102 });

        const search = async (query) => read(`/recipes/search?${new URLSearchParams(query)}`);
        const [first, second, last] = [await search({ q: 'u50' }), await search({ q: 'u50', offset: 30 }), await search({ q: 'u50', offset: 90 })];
        assert.deepEqual([first, second, last].map(({ data, has_more: hasMore }) => [data.recipes.length, data.users.length, hasMore]), [
            [30, 20, { recipes: true }], [30, 0, { recipes: true }], [10, 0, { recipes: false }]
        ]);
        assert.equal(new Set([...first.data.recipes, ...second.data.recipes].map(keyOf)).size, 60);
    });

    await t.test('変更履歴は30件ずつ返し、数は全部を数える', async () => {
        const before = await get(`/recipes/${recipe.id}`);
        for (let index = 0; index < 80; index += 1) {
            await app.admin.query("CALL DOLT_COMMIT('--allow-empty', '-m', ?)", [`空のコミット${index}`]);
        }
        await app.admin.query(
            "INSERT INTO recipe_commits (recipe_id, commit_hash, author_id) SELECT ?, commit_hash, ? FROM dolt_log WHERE message LIKE '空のコミット%'",
            [recipeId, owner.user_id]
        );
        const detail = await get(`/recipes/${recipe.id}`);
        assert.equal(detail.commits_count, before.commits_count + 80);
        assert.deepEqual(detail.recent_commits, (await get(`/recipes/${recipe.id}/commits`)).slice(0, 5));
        await assertComesInParts(`/recipes/${recipe.id}/commits`, { size: detail.commits_count });
    });

    await t.test('範囲の指定が決まりから外れていれば 400 で断る', async () => {
        const paths = [
            '/recipes/home?limit=1001', '/recipes/home?offset=-1', '/recipes/home?list=users', '/users/owner?list=received_pull_requests',
            '/users/owner/followers?limit=0', `/recipes/${recipe.id}/commits?offset=a`, '/recipes/search?q=a&limit=101'
        ];
        const statuses = await Promise.all(paths.map(async (path) => (await app.call('GET', path)).status));
        assert.deepEqual(statuses, paths.map(() => 400));
    });

    await t.test('キッチンは100件まで', async () => {
        const add = () => app.call('POST', '/users/me/kitchens', { token: owner.token, body: { name: 'k' } });
        await app.admin.query('INSERT INTO account_kitchens (user_id, name, tools) VALUES ?', [Array.from({ length: 99 }, () => [owner.user_id, 'k', '[]'])]);
        assert.equal((await add()).status, 201);
        assert.equal((await add()).status, 409);
        assert.equal((await get('/users/me/kitchens', owner)).length, 100);
    });
});
