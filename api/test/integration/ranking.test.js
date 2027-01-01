const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('ランキングと検索', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, fan, member] = [await app.register('owner'), await app.register('fan'), await app.register('member')];
    const nextSecond = () => new Promise((resolve) => { setTimeout(resolve, 1100); });
    const quiet = await app.save(owner, { title: '静かな煮物', tools: ['鍋'], servings: 2 });
    const liked = await app.save(owner, { title: '人気の煮物', tools: ['鍋', 'IH'], servings: 4, ingredients: [{ name: '大根', amount: '1本' }] });
    const busy = await app.save(owner, { title: '活発な焼き物', description: '大根おろしを添える' });
    const secret = await app.save(owner, { title: '秘密の煮物', visibility: 'private' });
    await app.call('POST', `/recipes/${liked.id}/star`, { token: fan.token });
    await app.save(owner, { id: busy.id, title: '活発な焼き物', servings: 3 });
    await app.fork(fan, busy.id, { title: '公開の派生', visibility: 'public' });
    await app.fork(fan, quiet.id, { title: '非公開の派生', visibility: 'private' });
    await nextSecond();
    await app.save(owner, { id: secret.id, title: '秘密の煮物', servings: 1 });
    const titles = async (path, user) => {
        const { data } = (await app.call('GET', path, { token: user?.token })).body;
        return (data.recipes ?? data).map((recipe) => recipe.title);
    };
    const homeTitles = async (section) => (await app.call('GET', '/recipes/home')).body.data[section].map((recipe) => recipe.title);
    const search = (query) => `/recipes/search?${new URLSearchParams(query)}`;

    await t.test('並び順と、非公開を除くこと', async () => {
        assert.equal((await homeTitles('popular_recipes'))[0], '人気の煮物');
        const active = await homeTitles('active_recipes');
        assert.equal(active[0], '活発な焼き物');
        for (const list of [active, await homeTitles('popular_recipes')]) {
            assert.deepEqual(list.toSorted(), ['公開の派生', '人気の煮物', '活発な焼き物', '静かな煮物'].toSorted());
        }
        await app.admin.query('UPDATE recipe_events SET created_at = NOW() - INTERVAL 40 DAY');
        await app.admin.query('UPDATE recipes SET created_at = NOW() - INTERVAL 40 DAY');
        assert.deepEqual(await homeTitles('active_recipes'), []);
    });

    await t.test('人気と活発には、1人のレシピを3件まで出す', async () => {
        const [many, few] = [await app.register('many'), await app.register('few')];
        const single = await app.save(few, { title: '1件だけの人' });
        const recipes = [];
        for (let index = 0; index < 5; index += 1) {
            recipes.push(await app.save(many, { title: `多い人${index}` }));
        }
        for (const index of [4, 2, 0]) {
            await app.call('POST', `/recipes/${recipes[index].id}/star`, { token: fan.token });
            await app.save(many, { id: recipes[index].id, title: `多い人${index}`, servings: 2 });
        }
        for (const section of ['popular_recipes', 'active_recipes']) {
            const listed = await homeTitles(section);
            assert.deepEqual(listed.filter((title) => title.startsWith('多い人')).toSorted(), ['多い人0', '多い人2', '多い人4'], section);
            assert.ok(listed.includes(single.title), section);
        }
        assert.equal((await titles(search({ q: '多い人' }))).length, 5);
        assert.equal((await titles('/users/many/recipes')).length, 5);
        assert.deepEqual((await titles('/users/many/recipes?sort=stars')).slice(0, 3).toSorted(), ['多い人0', '多い人2', '多い人4']);
    });

    await t.test('検索の条件', async () => {
        assert.deepEqual(await titles(search({ q: '煮物' })), ['人気の煮物', '静かな煮物']);
        assert.deepEqual((await titles(search({ q: '煮物' }), owner)).toSorted(), ['人気の煮物', '秘密の煮物', '静かな煮物'].toSorted());
        assert.deepEqual((await titles(search({ q: '大根' }))).toSorted(), ['人気の煮物', '公開の派生', '活発な焼き物'].toSorted());
        assert.deepEqual(await titles(search({ q: '煮物', servings: 4 })), ['人気の煮物']);
        assert.deepEqual(await titles(search({ q: '100%' })), []);
        await app.call('POST', `/recipes/${secret.id}/collaborators`, { token: owner.token, body: { username: 'member', role: 'editor' } });
        assert.ok((await titles(search({ q: '秘密' }), member)).includes('秘密の煮物'));
    });

    await t.test('大文字と小文字だけが違っても見つかる', async () => {
        const chef = await app.register('ChefAnna');
        await app.save(chef, { title: 'BBQソース', description: 'Easy', tools: ['Air fryer'], ingredients: [{ name: 'Olive oil', amount: '10g' }] });
        for (const q of ['bbq', 'BBQ', 'easy', 'OLIVE', 'chefanna']) {
            assert.deepEqual(await titles(search({ q })), ['BBQソース'], q);
        }
        const names = async (path) => (await app.call('GET', path)).body.data.map(({ username, name }) => username ?? name);
        assert.deepEqual(await names('/users?q=CHEF'), ['ChefAnna']);
        assert.deepEqual([await names('/recipes/setup-tags?q=ih'), await names('/recipes/setup-tags?q=AIR')], [['IH'], ['Air fryer']]);
    });

    await t.test('器具の検索は、一致した数の多い順に出し、レシピに無い器具を教える', async () => {
        await app.save(owner, { title: '焼き飯', tools: ['IH', 'ガス', 'フライパン'] });
        await app.save(owner, { title: 'トースト', tools: ['トースター'] });
        const found = async (tools, user) => (await app.call('GET', search({ tools }), { token: user?.token })).body.data.recipes
            .map(({ title, missing_tools: missing }) => [title, missing.toSorted()]);
        assert.deepEqual(await found('鍋'), [['静かな煮物', []], ['人気の煮物', []]]);
        assert.deepEqual(await found('IH,フライパン'), [['焼き飯', []], ['人気の煮物', ['フライパン']]]);
        assert.deepEqual(await found('ガス,フライパン,鍋'), [['焼き飯', ['鍋']], ['静かな煮物', ['ガス', 'フライパン']], ['人気の煮物', ['ガス', 'フライパン']]]);
        await app.save(owner, { title: '秘密の鍋', tools: ['鍋'], visibility: 'private' });
        assert.ok(!(await found('鍋')).some(([title]) => title === '秘密の鍋'));
        assert.ok((await found('鍋', owner)).some(([title]) => title === '秘密の鍋'));
    });

    await t.test('一覧に出ないレシピの分まで、列を計算しない', async () => {
        const ids = Array.from({ length: 1500 }, (_, index) => 1000 + index);
        const ownerIdOf = (id) => 10_000 + Math.floor((id - 1000) / 3);
        const ownerIds = [...new Set(ids.map(ownerIdOf))];
        await app.admin.query('INSERT INTO accounts (user_id, username, email) VALUES ?', [ownerIds.map((id) => [id, `owner${id}`, `owner${id}@example.com`])]);
        await app.admin.query('INSERT INTO recipes (recipe_id, public_id, owner_id) VALUES ?', [ids.map((id) => [id, String(id).padStart(12, '0'), ownerIdOf(id)])]);
        await app.admin.query('INSERT INTO recipe_contents (recipe_id, title) VALUES ?', [ids.map((id) => [id, `一覧${id}`])]);
        await app.admin.query('INSERT INTO recipe_events (recipe_id, actor_id, kind, message) VALUES ?', [ids.map((id) => [id, ownerIdOf(id), 'create', 'm'])]);
        const { pool } = require('../../src/db/pool');
        const original = pool.query;
        const selects = [];
        pool.query = (...args) => { selects.push(String(args[0])); return original(...args); };
        t.after(() => { pool.query = original; });
        for (const [read, listCount] of [
            [() => homeTitles('popular_recipes'), 2], [() => homeTitles('active_recipes'), 2], [() => titles(search({ q: '一覧' })), 1]
        ]) {
            selects.length = 0;
            assert.equal((await read()).length, 30);
            const withColumns = selects.filter((sql) => sql.includes('AS last_change'));
            assert.equal(withColumns.length, listCount);
            assert.ok(withColumns.every((sql) => /WHERE r\.recipe_id IN \(\?\)\s*$/.test(sql)));
        }
    });
});
