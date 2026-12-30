const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('メンバーの追加には役割が要る', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, member] = [await app.register('owner'), await app.register('member')];
    const recipe = await app.save(owner, { visibility: 'private' });
    const add = (body) => app.call('POST', `/recipes/${recipe.id}/collaborators`, { token: owner.token, body });
    const read = () => app.call('GET', `/recipes/${recipe.id}`, { token: member.token });

    await t.test('役割が無いか、決まった役割でなければ 400 で、メンバーにもならない', async () => {
        for (const role of [undefined, null, '', 'admin', 'owner']) {
            const { status, body } = await add({ username: 'member', role });
            assert.equal(status, 400, String(role));
            assert.match(body.issues, /^role: /);
        }
        assert.equal((await read()).status, 404);
    });

    for (const [role, canEdit] of [['viewer', false], ['editor', true]]) {
        await t.test(`${role} として追加できる`, async () => {
            const { status, body } = await add({ username: 'member', role });
            assert.equal(status, 201);
            assert.equal(body.data.role, role);
            assert.equal((await read()).body.data.permissions.push, canEdit);
            const removed = await app.call('DELETE', `/recipes/${recipe.id}/collaborators/${member.user_id}`, { token: owner.token });
            assert.equal(removed.status, 200);
        });
    }
});
