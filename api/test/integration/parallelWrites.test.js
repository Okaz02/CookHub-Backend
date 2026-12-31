const test = require('node:test');
const assert = require('node:assert/strict');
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
                app.call('PUT', '/recipes', { token: owner.token, body: { id: recipe.id, title: `t${i}` } }),
                app.call('PUT', '/recipes', { token: owner.token, body: { id: recipe.id, title: `t${i}`, description: `d${i}` } }),
                app.call('PUT', '/recipes', { token: owner.token, body: { id: recipe.id, title: `t${i}`, steps: [{ body: `s${i}` }] } })
            ]);
            assert.deepEqual(results.map((result) => result.status), [200, 200, 200]);
            const saved = await detailOf(recipe.id);
            assert.deepEqual([saved.title, saved.description, saved.steps.map((step) => step.body)], [`t${i}`, `d${i}`, [`s${i}`]]);
        }
    });

    await t.test('違う値を同時に書いても、500 にならない', async () => {
        const recipe = await app.save(owner, { title: 't', steps: [{ body: 's' }] });
        const together = async (count, request) => (await Promise.all(Array.from({ length: count }, (_, i) => request(i)))).map(({ status }) => status);
        const put = (body) => app.call('PUT', '/recipes', { token: owner.token, body });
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
                app.call('PUT', '/recipes', { token: owner.token, body: { id: recipe.id, title: '消す', steps: [{ body: '残骸' }] } }),
                remove()
            ]);
            assert.deepEqual([first.status, second.status].toSorted(), [200, 404]);
            assert.ok([200, 404].includes(saved.status), String(saved.status));
            const [rows] = await app.admin.query('SELECT 1 FROM recipe_steps WHERE recipe_id = ?', [recipeId]);
            assert.equal(rows.length, 0);
        }
    });
});
