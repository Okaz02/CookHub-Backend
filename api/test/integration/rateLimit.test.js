const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('回数制限', { skip }, async (t) => {
    process.env.TRUST_PROXY = '1';
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const tanaka = await app.register('tanaka');
    process.env.RATE_LIMIT_DISABLED = 'false';

    const login = (password, ip, username = tanaka.username) => app.call('POST', '/accounts/login', {
        body: { username, password }, headers: { 'X-Forwarded-For': ip }
    });

    await t.test('同時に送ったログインも1回ずつ数える', async () => {
        const results = await Promise.all(Array.from({ length: 40 }, () => login('wrong', '192.0.2.1')));
        const statuses = results.map((result) => result.status);
        const checked = statuses.filter((status) => status === 401).length;
        assert.ok(checked > 0 && checked <= 10, statuses.join());
        assert.ok(statuses.every((status) => status === 401 || status === 429), statuses.join());
    });

    await t.test('1つの IP から失敗を重ねても、本人はほかの IP からログインできる', async () => {
        for (let i = 0; i < 15; i += 1) {
            await login('wrong', '192.0.2.2');
        }
        assert.equal((await login('password1', '192.0.2.3')).status, 200);
    });

    await t.test('同じ IPv6 の /64 からの登録は、まとめて数える', async () => {
        const statuses = [];
        for (let i = 1; i <= 6; i += 1) {
            const { status } = await app.call('POST', '/accounts/register', {
                body: { username: `v6-${i}`, email: `v6-${i}@example.org`, password: 'password1' },
                headers: { 'X-Forwarded-For': `2001:db8:1:2:${i}::1` }
            });
            statuses.push(status);
        }
        assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
    });

    await t.test('多くの IP から1つのアカウントを試すと、アカウントごとの上限で止まる', async () => {
        const sato = 'sato';
        const statuses = [];
        for (let network = 0; network < 11; network += 1) {
            const results = await Promise.all(Array.from({ length: 10 }, () => login('wrong', `198.51.100.${network}`, sato)));
            statuses.push(...results.map((result) => result.status));
        }
        assert.equal(statuses.filter((status) => status === 401).length, 100);
    });
});
