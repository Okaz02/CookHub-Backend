const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, countQueries, startIntegrationApp } = require('./helpers');

const WEB = { 'X-CookHub-Client': 'web' };

test('ログインの続き', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const { token, username } = await app.register();
    const webLogin = () => fetch(`${app.url}/accounts/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...WEB },
        body: JSON.stringify({ username, password: 'password1' })
    });

    await t.test('最後に使った時刻は、1時間に1回だけ書く', async () => {
        const session = () => app.call('GET', '/accounts/session', { token });
        const lastUsed = async () => (await app.admin.query('SELECT last_used_at FROM auth_tokens'))[0][0].last_used_at;
        assert.equal(await lastUsed(), null);
        const [first, second] = [await countQueries(session), await countQueries(session)];
        assert.ok(second < first, `${second} < ${first}`);
        for (const [minutes, isUpdated] of [[59, false], [61, true]]) {
            await app.admin.query('UPDATE auth_tokens SET last_used_at = NOW() - INTERVAL ? MINUTE', [minutes]);
            const before = await lastUsed();
            await session();
            assert.equal(await lastUsed() > before, isUpdated, `${minutes}分前`);
        }
    });

    await t.test('長すぎるパスワードは、先頭が合っていても、違うパスワードとして断る', async () => {
        const password = 'a'.repeat(72);
        await app.registerAndVerify({ username: 'nagai', email: 'nagai@example.com', password });
        const login = (typed) => app.call('POST', '/accounts/login', { body: { username: 'nagai', password: typed } });
        assert.equal((await login(password)).status, 200);
        const refused = await login(`${password}b`);
        assert.deepEqual([refused.status, refused.body.error], [401, 'ユーザー名またはパスワードが正しくありません']);
    });

    await t.test('Web版のトークンは、JavaScript から読めない Cookie だけで渡す', async () => {
        const response = await webLogin();
        assert.equal('token' in await response.json(), false);
        const [cookie, ...others] = response.headers.getSetCookie();
        assert.deepEqual(others, []);
        const [session, ...attributes] = cookie.split('; ');
        assert.match(session, /^cookhub_session=[0-9a-f]{40}$/);
        assert.deepEqual(attributes.filter((attribute) => !attribute.startsWith('Expires=')).toSorted(), ['HttpOnly', 'Max-Age=2592000', 'Path=/api', 'SameSite=Lax', 'Secure']);
    });

    await t.test('Cookie は、Web版のヘッダーが付いたリクエストでだけ使え、ログアウトすると使えなくなる', async () => {
        const [cookie] = (await webLogin()).headers.getSetCookie()[0].split('; ');
        const status = async (headers) => (await app.call('GET', '/accounts/session', { headers: { Cookie: cookie, ...headers } })).status;
        assert.deepEqual([await status({}), await status(WEB)], [403, 200]);
        const logout = await fetch(`${app.url}/accounts/logout`, { method: 'POST', headers: { Cookie: cookie, ...WEB } });
        assert.match(logout.headers.getSetCookie()[0], /^cookhub_session=;.*Expires=Thu, 01 Jan 1970/);
        assert.equal(await status(WEB), 401);
    });
});
