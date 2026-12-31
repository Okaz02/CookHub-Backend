const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout } = require('node:timers/promises');
const { skip, startIntegrationApp } = require('./helpers');

test('同時の書き込み', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const owner = await app.register('owner');
    const detailOf = async (id) => (await app.call('GET', `/recipes/${id}`, { token: owner.token })).body.data;

    await t.test('同じレシピを同時に保存しても、全部通って両方の変更が残る', async () => {
        const recipe = await app.save(owner, { title: 't0', description: 'd0', steps: [{ body: 's0' }] });
        for (let i = 1; i <= 25; i += 1) {
            const results = await Promise.all([
                app.putRecipe(owner, { id: recipe.id, title: `t${i}` }),
                app.putRecipe(owner, { id: recipe.id, title: `t${i}`, description: `d${i}` }),
                app.putRecipe(owner, { id: recipe.id, title: `t${i}`, steps: [{ body: `s${i}` }] })
            ]);
            assert.deepEqual(results.map((result) => result.status), [200, 200, 200]);
            const saved = await detailOf(recipe.id);
            assert.deepEqual([saved.title, saved.description, saved.steps.map((step) => step.body)], [`t${i}`, `d${i}`, [`s${i}`]]);
        }
    });

    await t.test('編集を始めたあとにほかの人が保存していれば、上書きせずに断る', async () => {
        const friend = await app.register('friend');
        const recipe = await app.save(owner, { title: '煮物', ingredients: [{ name: '塩', amount: '10g' }] });
        await app.call('POST', `/recipes/${recipe.id}/collaborators`, { token: owner.token, body: { username: 'friend', role: 'editor' } });
        const startEditing = async (user) => (await app.call('GET', `/recipes/${recipe.id}/edit`, { token: user.token })).body.data;
        const [ownDraft, friendDraft] = [await startEditing(owner), await startEditing(friend)];

        const [salt] = friendDraft.ingredients;
        const saved = await app.putRecipe(friend, { ...friendDraft, ingredients: [{ ...salt, amount: '5g' }], commit_message: '塩を減らす' });
        assert.equal(saved.status, 200);
        const lateSave = { ...ownDraft, title: '祖母の煮物', commit_message: '題名を直す' };
        const { status, body } = await app.putRecipe(owner, lateSave);
        assert.deepEqual([status, body.error], [409, 'このレシピは、開いたあとに変更されています。最新の内容を確かめてから、もう一度保存してください']);
        const kept = await detailOf(recipe.id);
        assert.deepEqual([kept.title, kept.ingredients[0].amount], ['煮物', 5]);

        const { expected_head } = await startEditing(owner);
        assert.equal((await app.putRecipe(owner, { ...lateSave, expected_head })).status, 200);
    });

    await t.test('1つのレシピの保存が詰まっても、ほかの人は待たされない', async () => {
        const recipe = await app.save(owner, { title: '人気' });
        const [[{ recipe_id: recipeId }]] = await app.admin.query('SELECT recipe_id FROM recipes WHERE public_id = ?', [recipe.id]);
        const lockName = `${process.env.DOLT_DATABASE}.recipe.${recipeId}`;
        await app.admin.query('SELECT GET_LOCK(?, 0)', [lockName]);
        const saves = Array.from({ length: 15 }, (_, i) => app.putRecipe(owner, { id: recipe.id, title: `人気${i}` }));
        await setTimeout(500);
        const answered = await Promise.race([detailOf(recipe.id).then(() => true), setTimeout(3000, false)]);
        await app.admin.query('SELECT RELEASE_LOCK(?)', [lockName]);
        assert.equal(answered, true);
        assert.deepEqual([...new Set((await Promise.all(saves)).map(({ status }) => status))], [200]);
    });

    await t.test('履歴の行だけがぶつかってやり直しても、レシピは1つしかできない', async () => {
        const { pool } = require('../../src/db/pool');
        const { getConnection } = pool;
        t.after(() => { pool.getConnection = getConnection; });
        let refusals = 0;
        pool.getConnection = async () => {
            const connection = await getConnection();
            const query = connection.query.bind(connection);
            connection.query = async (sql, ...rest) => {
                if (refusals === 0 && sql.startsWith('INSERT INTO recipe_events')) {
                    refusals += 1;
                    throw Object.assign(new Error('serialization failure'), { errno: 1213 });
                }
                return query(sql, ...rest);
            };
            return connection;
        };
        const recipe = await app.save(owner, { title: '1つだけ' });
        assert.equal(refusals, 1);
        const [rows] = await app.admin.query("SELECT recipe_id FROM recipe_contents WHERE title = '1つだけ'");
        assert.equal(rows.length, 1);
        assert.equal((await detailOf(recipe.id)).last_change, '保存');
    });

    await t.test('違う値を同時に書いても、500 にならない', async () => {
        const recipe = await app.save(owner, { title: 't', steps: [{ body: 's' }] });
        const together = async (count, request) => (await Promise.all(Array.from({ length: count }, (_, i) => request(i)))).map(({ status }) => status);
        const put = (body) => app.putRecipe(owner, body);
        assert.deepEqual([...new Set(await together(8, (i) => put({ id: recipe.id, title: `t${i}`, tools: [`道具${i}`] })))], [200]);
        assert.deepEqual([...new Set(await together(8, () => put({ title: '新しい', tools: ['初めての道具'] })))], [200]);
        assert.deepEqual([...new Set(await together(8, (i) => app.call('PATCH', '/users/me', { token: owner.token, body: { bio: `b${i}` } })))], [200]);
        const verifications = [];
        for (let i = 0; i < 5; i += 1) {
            const { body } = await app.call('POST', '/accounts/register', {
                body: { username: 'same-name', email: 'same@example.com', password: 'password1' }
            });
            verifications.push({ registration_id: body.registration_id, code: app.codeSentTo('same@example.com') });
        }
        const registered = await together(5, (i) => app.call('POST', '/accounts/register/verify', { body: verifications[i] }));
        assert.deepEqual(registered.toSorted(), [201, 409, 409, 409, 409]);
    });

    await t.test('削除と同時の保存は、消えたレシピに行を残さない', async () => {
        for (let i = 0; i < 4; i += 1) {
            const recipe = await app.save(owner, { title: '消す', steps: [{ body: 's' }] });
            const [[{ recipe_id: recipeId }]] = await app.admin.query('SELECT recipe_id FROM recipes WHERE public_id = ?', [recipe.id]);
            const remove = () => app.call('DELETE', `/recipes/${recipe.id}`, { token: owner.token });
            const [first, saved, second] = await Promise.all([
                remove(),
                app.putRecipe(owner, { id: recipe.id, title: '消す', steps: [{ body: '残骸' }] }),
                remove()
            ]);
            assert.deepEqual([first.status, second.status].toSorted(), [200, 404]);
            assert.ok([200, 404].includes(saved.status), String(saved.status));
            const [rows] = await app.admin.query('SELECT 1 FROM recipe_steps WHERE recipe_id = ?', [recipeId]);
            assert.equal(rows.length, 0);
        }
    });
});
