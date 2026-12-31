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

    await t.test('共同編集者は中身だけを変えられ、オーナーの操作はできない', async () => {
        const [helper, fan] = [await app.register('helper'), await app.register('fan')];
        const shared = await app.save(owner, { title: '家の味', visibility: 'public' });
        const fork = await app.fork(fan, shared.id, { visibility: 'public' });
        await app.save(fan, { id: fork.id, description: '味見をした' });
        const proposal = await app.propose(fan, fork.id);
        const members = `/recipes/${shared.id}/collaborators`;
        await app.call('POST', members, { token: owner.token, body: { username: 'helper', role: 'viewer' } });
        const calls = {
            編集: ['PUT', '/recipes', { id: shared.id, title: '家の味', description: '直した', commit_message: '保存' }],
            復元: ['POST', `/recipes/${shared.id}/commits/${shared.latest_commit.sha}/restore`, {}],
            非公開にする: ['PUT', '/recipes', { id: shared.id, title: '家の味', visibility: 'private', commit_message: '保存' }],
            メンバーの追加: ['POST', members, { username: 'fan', role: 'editor' }],
            役割の変更: ['PATCH', `${members}/${member.user_id}`, { role: 'editor' }],
            ほかの人を外す: ['DELETE', `${members}/${member.user_id}`],
            取り込み: ['POST', `/recipes/${proposal.id}/pull-request/merge`, { expected_head: 'a' }],
            見送り: ['POST', `/recipes/${proposal.id}/pull-request/close`],
            削除: ['DELETE', `/recipes/${shared.id}`]
        };
        for (const [role, allowed] of [['viewer', []], ['editor', ['編集', '復元']]]) {
            for (const username of ['helper', 'member']) {
                await app.call('POST', members, { token: owner.token, body: { username, role } });
            }
            await app.call('PATCH', `${members}/${helper.user_id}`, { token: owner.token, body: { role } });
            for (const [name, [method, path, body]] of Object.entries(calls)) {
                const { status } = await app.call(method, path, { token: helper.token, body });
                assert.equal(status, allowed.includes(name) ? 200 : 403, `${role}: ${name}`);
            }
        }
        assert.equal((await app.call('DELETE', `${members}/${helper.user_id}`, { token: helper.token })).status, 200);
        const { collaborators } = (await app.call('GET', members, { token: owner.token })).body.data;
        assert.deepEqual(collaborators.map(({ username, role }) => [username, role]), [['member', 'viewer']]);
    });

    await t.test('メンバーの一覧に付くフォロー中の人は、オーナーにだけ返る', async () => {
        await app.register('friend');
        for (const user of [owner, member]) {
            await app.call('POST', '/users/friend/follow', { token: user.token });
        }
        await add({ username: 'member', role: 'editor' });
        const listFor = async (user) => (await app.call('GET', `/recipes/${recipe.id}/collaborators`, { token: user.token })).body.data;
        const [forOwner, forMember] = [await listFor(owner), await listFor(member)];
        assert.deepEqual(forOwner.followed_users.map((user) => user.username), ['friend']);
        assert.deepEqual(forMember.followed_users, []);
        assert.deepEqual(forMember.collaborators, forOwner.collaborators);
    });
});
