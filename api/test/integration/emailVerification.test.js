const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout } = require('node:timers/promises');
const { skip, startIntegrationApp } = require('./helpers');

const WRONG_CODE = '確認コードが正しくないか、期限が切れています';
const differentCode = (code) => (code === '000000' ? '000001' : '000000');

test('メールアドレスの確認とパスワードの再設定', { skip }, async (t) => {
    process.env.TRUST_PROXY = '1';
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const post = (path, body, ip = '192.0.2.1') => app.call('POST', `/accounts/${path}`, { body, headers: { 'X-Forwarded-For': ip } });
    const login = async (username, password) => (await post('login', { username, password })).status;
    const accountCount = async (email) => (await app.admin.query('SELECT user_id FROM accounts WHERE email = ?', [email]))[0].length;
    const mika = { username: 'mika', email: 'mika@example.com', password: 'password1' };

    async function requestReset(email) {
        const mailCount = app.sentMails.length;
        const { status, body } = await post('password-reset', { email });
        assert.equal(status, 202);
        for (let wait = 0; wait < 100 && app.sentMails.length === mailCount; wait += 1) {
            await setTimeout(20);
        }
        return { reset_id: body.reset_id, code: app.codeSentTo(email) };
    }

    await t.test('メールの確認コードを入れるまで、アカウントは作られない', async () => {
        const requested = await post('register', mika);
        assert.equal(requested.status, 202);
        assert.deepEqual(Object.keys(requested.body), ['registration_id']);
        assert.equal(await accountCount(mika.email), 0);
        assert.equal(await login(mika.username, mika.password), 401);

        const { registration_id } = requested.body;
        const code = app.codeSentTo(mika.email);
        const refused = await post('register/verify', { registration_id, code: differentCode(code) });
        assert.deepEqual([refused.status, refused.body.error], [400, WRONG_CODE]);
        assert.equal(await accountCount(mika.email), 0);

        const verified = await post('register/verify', { registration_id, code });
        assert.equal(verified.status, 201);
        assert.match(verified.body.token, /^[0-9a-f]{40}$/);
        assert.equal(verified.body.password_hash, undefined);
        assert.equal(await login(mika.username, mika.password), 200);
        assert.equal((await post('register/verify', { registration_id, code })).status, 400);
    });

    await t.test('ほかの人の登録に送られたコードでは、自分の登録を確認できない', async () => {
        const attacker = await post('register', { username: 'attacker', email: 'victim@example.com', password: 'password1' });
        await post('register', { username: 'victim', email: 'victim@example.com', password: 'password2' });
        const victimCode = app.codeSentTo('victim@example.com');
        assert.equal((await post('register/verify', { registration_id: attacker.body.registration_id, code: victimCode })).status, 400);
    });

    await t.test('期限の切れたコードは使えない', async () => {
        const { body } = await post('register', { username: 'late', email: 'late@example.com', password: 'password1' });
        await app.admin.query('UPDATE pending_registrations SET expires_at = NOW() - INTERVAL 1 MINUTE');
        assert.equal((await post('register/verify', { registration_id: body.registration_id, code: app.codeSentTo('late@example.com') })).status, 400);
    });

    await t.test('パスワードを変えると、前のパスワードとログイン中のトークンは使えなくなる', async () => {
        const { body: { token } } = await post('login', mika);
        const reset = await requestReset('Mika@Example.com'.toLowerCase());
        assert.equal((await post('password-reset/confirm', { ...reset, code: differentCode(reset.code), password: 'password2' })).status, 400);
        assert.equal((await post('password-reset/confirm', { ...reset, password: 'short' })).status, 400);
        assert.equal((await post('password-reset/confirm', { ...reset, password: 'password2' })).status, 200);
        assert.deepEqual([await login('mika', 'password1'), await login('mika', 'password2')], [401, 200]);
        assert.equal((await app.call('GET', '/accounts/session', { token })).status, 401);
        assert.equal((await post('password-reset/confirm', { ...reset, password: 'password3' })).status, 400);
    });

    await t.test('大文字小文字が違うメールアドレスでも、登録したアドレスに届く', async () => {
        const mailCount = app.sentMails.length;
        await post('password-reset', { email: 'MIKA@example.com' });
        await setTimeout(300);
        assert.deepEqual(app.sentMails.slice(mailCount).map((mail) => mail.to), ['mika@example.com']);
    });

    await t.test('登録の無いメールアドレスでも同じ返事をし、メールは送らない', async () => {
        const mailCount = app.sentMails.length;
        const { status, body } = await post('password-reset', { email: 'nobody@example.com' });
        await setTimeout(300);
        assert.deepEqual([status, Object.keys(body), app.sentMails.length], [202, ['reset_id'], mailCount]);
    });

    await t.test('新しいコードを送ると、前のコードは使えなくなる', async () => {
        const previous = await requestReset(mika.email);
        const latest = await requestReset(mika.email);
        assert.equal((await post('password-reset/confirm', { ...previous, password: 'password4' })).status, 400);
        assert.equal((await post('password-reset/confirm', { ...latest, password: 'password4' })).status, 200);
    });

    await t.test('コードを続けて間違えると、正しいコードでも止まる', async () => {
        const reset = await requestReset(mika.email);
        process.env.RATE_LIMIT_DISABLED = 'false';
        const statuses = [];
        for (let i = 0; i < 5; i += 1) {
            statuses.push((await post('password-reset/confirm', { ...reset, code: differentCode(reset.code), password: 'password5' }, `192.0.2.${10 + i}`)).status);
        }
        statuses.push((await post('password-reset/confirm', { ...reset, password: 'password5' }, '192.0.2.20')).status);
        assert.deepEqual(statuses, [400, 400, 400, 400, 400, 429]);
    });

    await t.test('1つのメールアドレスには、IP を変えても1日10回までしか再設定のメールを送らない', async () => {
        const statuses = [];
        for (let i = 0; i < 11; i += 1) {
            statuses.push((await post('password-reset', { email: 'often@example.com' }, `198.51.100.${i}`)).status);
        }
        assert.deepEqual(statuses, [...Array(10).fill(202), 429]);
    });
});
