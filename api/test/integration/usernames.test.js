const { execFileSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

const FILL_SCRIPT = path.join(__dirname, '../../src/db/migrations/25_fill_comparable_usernames.js');

test('似た名前', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    let emails = 0;
    const register = (username) => {
        emails += 1;
        return app.call('POST', '/accounts/register', { body: { username, email: `name${emails}@example.com`, password: 'password1' } });
    };
    const login = async (username) => (await app.call('POST', '/accounts/login', { body: { username, password: 'password1' } })).status;
    const names = async () => (await app.admin.query('SELECT username, comparable_username FROM accounts ORDER BY user_id'))[0];
    const fill = () => execFileSync(process.execPath, [FILL_SCRIPT], { env: process.env, encoding: 'utf8' });

    await t.test('大文字小文字・全角半角だけが違う名前は、登録できない', async () => {
        for (const [taken, similar] of [
            ['Tanaka', ['tanaka', 'TANAKA', 'Ｔａｎａｋａ', ' tanaka ']],
            ['カレー', ['ｶﾚｰ']],
            ['が', ['か\u3099']],
            ['Straße', ['STRASSE']]
        ]) {
            assert.equal((await register(taken)).status, 201, taken);
            for (const name of similar) {
                const refused = await register(name);
                assert.deepEqual([refused.status, refused.body.error], [409, 'そのユーザー名またはメールアドレスは既に使われています'], name);
            }
        }
        assert.equal((await register('tanaka2')).status, 201);
        assert.equal((await register('田中')).status, 201);
    });

    await t.test('登録した名前の書き方は変わらず、その名前でだけログインする', async () => {
        assert.equal((await app.call('GET', '/users/Tanaka')).body.data.username, 'Tanaka');
        assert.deepEqual([await login('Tanaka'), await login('tanaka')], [200, 401]);
    });

    await t.test('似た名前を同時に登録しても、1人だけになる', async () => {
        const responses = await Promise.all(['Sato', 'sato', 'SATO', 'ｓａｔｏ', 'sAto'].map(register));
        assert.deepEqual(responses.map(({ status }) => status).toSorted(), [201, 409, 409, 409, 409]);
    });

    await t.test('全角で書いた me・.・.. も断る', async () => {
        for (const name of ['ｍｅ', 'ＭＥ', '．', '．．', '‥']) {
            assert.equal((await register(name)).status, 400, name);
        }
    });

    await t.test('広げると長くなりすぎる名前は、理由を付けて断る', async () => {
        assert.equal((await register('㍿'.repeat(100))).status, 400);
    });

    await t.test('重なりのある前からのアカウントも、移行のあと、そのまま使える', async () => {
        const [{ insertId }] = await app.admin.query(
            "INSERT INTO accounts (username, email) VALUES ('Suzuki', 'old1@example.com'), ('suzuki', 'old2@example.com'), ('ＳＵＺＵＫＩ', 'old3@example.com'), ('yamada', 'old4@example.com')"
        );
        await app.admin.query(
            'INSERT INTO account_credentials (user_id, password_hash) SELECT ? + n, password_hash FROM account_credentials JOIN (SELECT 0 AS n UNION SELECT 1 UNION SELECT 2 UNION SELECT 3) numbers WHERE user_id = 1',
            [insertId]
        );
        await app.admin.query("UPDATE accounts SET updated_at = '2026-01-02 03:04:05'");
        const unchanged = async () => (await app.admin.query('SELECT user_id, username, email, avatar_url, bio, is_active, created_at, updated_at FROM accounts ORDER BY user_id'))[0];
        const before = await unchanged();

        const output = fill();
        assert.match(output, /2件/);
        assert.ok(!/suzuki|yamada/i.test(output), output);
        const after = await names();
        assert.deepEqual(await unchanged(), before);
        assert.deepEqual(after.slice(-4).map((row) => row.comparable_username), ['suzuki', null, null, 'yamada']);
        fill();
        assert.deepEqual(await names(), after);

        for (const name of ['Suzuki', 'suzuki', 'ＳＵＺＵＫＩ', 'yamada']) {
            assert.equal(await login(name), 200, name);
        }
        for (const name of ['SUZUKI', 'Yamada']) {
            assert.equal((await register(name)).status, 409, name);
        }
    });
});
