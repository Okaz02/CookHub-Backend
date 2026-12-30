const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('メンバーの多いレシピ', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const owner = await app.register('owner');
    const recipe = await app.save(owner, { visibility: 'private' });
    const [[{ recipe_id: recipeId }]] = await app.admin.query('SELECT recipe_id FROM recipes WHERE public_id = ?', [recipe.id]);
    const members = Array.from({ length: 400 }, (_, index) => [recipeId, 100_000 + index, 'editor']);
    await app.admin.query('INSERT INTO recipe_collaborators (recipe_id, user_id, role) VALUES ?', [members]);

    await t.test('一覧の後ろのほうのメンバーも、見て編集できる', async () => {
        const last = await app.register('last');
        await app.admin.query('UPDATE recipe_collaborators SET user_id = ? WHERE user_id = 100399', [last.user_id]);
        await app.admin.query('UPDATE accounts SET user_id = 200000 WHERE user_id = ?', [last.user_id]);
        await app.admin.query('UPDATE auth_tokens SET user_id = 200000 WHERE user_id = ?', [last.user_id]);
        await app.admin.query('UPDATE recipe_collaborators SET user_id = 200000 WHERE user_id = ?', [last.user_id]);
        const { status, body } = await app.call('GET', `/recipes/${recipe.id}`, { token: last.token });
        assert.equal(status, 200);
        assert.equal(body.data.permissions.push, true);
    });

    await t.test('番号の途中で切れて、別の人をメンバーとみなすことがない', async () => {
        const [accounts] = await app.admin.query('SELECT user_id FROM recipe_collaborators WHERE recipe_id = ?', [recipeId]);
        const outsider = await app.register('outsider');
        const memberIds = new Set(accounts.map((row) => row.user_id));
        for (const id of [1, 10, 100, 1000, 10_000]) {
            if (memberIds.has(id) || id === owner.user_id) {
                continue;
            }
            await app.admin.query('UPDATE accounts SET user_id = ? WHERE username = ?', [id, outsider.username]);
            await app.admin.query('UPDATE auth_tokens SET user_id = ? WHERE user_id = ?', [id, outsider.user_id]);
            outsider.user_id = id;
            assert.equal((await app.call('GET', `/recipes/${recipe.id}`, { token: outsider.token })).status, 404, String(id));
        }
    });
});
