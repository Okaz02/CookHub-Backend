const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const STORAGE = { S3_ENDPOINT: 'http://storage.test', S3_BUCKET: 'cookhub', S3_ACCESS_KEY: 'test', S3_SECRET_KEY: 'test', S3_PUBLIC_URL: 'https://images.test/cookhub' };
Object.assign(process.env, STORAGE);

const { skip, startIntegrationApp } = require('./helpers');

const SCRIPT = path.join(__dirname, '../../src/db/migrations/26_clear_external_image_urls.js');
const EXTERNAL = 'https://tracker.example/pixel.png';

test('保存済みの外部 URL を消す移行', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [user, other] = [await app.register('user'), await app.register('other')];
    const uploaded = `https://images.test/cookhub/images/202612/${crypto.randomUUID()}.jpg`;
    const run = (args = [], env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
    const rows = async (sql) => (await app.admin.query(sql))[0];
    const images = async () => ({
        avatars: await rows('SELECT user_id, avatar_url, updated_at FROM accounts ORDER BY user_id'),
        thumbnails: await rows('SELECT recipe_id, title, thumbnail FROM recipe_contents ORDER BY recipe_id'),
        steps: await rows('SELECT recipe_id, line_id, body, image_url FROM recipe_steps ORDER BY recipe_id, line_id')
    });
    const commitCount = async () => Number((await rows('SELECT COUNT(*) AS n FROM dolt_log'))[0].n);

    const own = await app.save(user, { title: '自分の写真', thumbnail: uploaded, steps: [{ body: '切る', image_url: uploaded }, { body: '煮る' }] });
    await app.save(other, { title: '外の写真', steps: [{ body: '焼く' }] });
    await app.admin.query("UPDATE recipe_contents SET thumbnail = ? WHERE title = '外の写真'", [EXTERNAL]);
    await app.admin.query("UPDATE recipe_steps SET image_url = ? WHERE body IN ('焼く', '煮る')", [EXTERNAL]);
    await app.admin.query("UPDATE accounts SET avatar_url = IF(username = 'user', ?, ?), updated_at = '2026-01-02 03:04:05'", [uploaded, EXTERNAL]);
    await app.admin.query("CALL DOLT_COMMIT('-A', '-m', '昔の保存')");
    const before = await images();
    const commitsBefore = await commitCount();

    await t.test('保存先の設定が無いときは、何もしない', async () => {
        const result = run([], { S3_ENDPOINT: '', S3_PUBLIC_URL: '' });
        assert.notEqual(result.status, 0);
        assert.deepEqual(await images(), before);
    });

    await t.test('--count は、場所ごとの件数を数えるだけ', async () => {
        const result = run(['--count']);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /accounts\.avatar_url: 1件（画像のある行は2件）/);
        assert.match(result.stdout, /recipe_contents\.thumbnail: 1件（画像のある行は2件）/);
        assert.match(result.stdout, /recipe_steps\.image_url: 2件（画像のある行は3件）/);
        assert.deepEqual([await images(), await commitCount()], [before, commitsBefore]);
    });

    await t.test('外部 URL の列だけを空にし、ほかは変えない', async () => {
        const result = run();
        assert.equal(result.status, 0, result.stderr);
        const keep = (url) => (url === EXTERNAL ? null : url);
        const expected = {
            avatars: before.avatars.map((row) => ({ ...row, avatar_url: keep(row.avatar_url) })),
            thumbnails: before.thumbnails.map((row) => ({ ...row, thumbnail: keep(row.thumbnail) })),
            steps: before.steps.map((row) => ({ ...row, image_url: keep(row.image_url) }))
        };
        assert.deepEqual([await images(), await commitCount()], [expected, commitsBefore + 1]);
        assert.deepEqual(await rows('SELECT * FROM dolt_status WHERE staged = 1'), []);
        run();
        assert.deepEqual([await images(), await commitCount()], [expected, commitsBefore + 1]);
        assert.equal((await app.call('GET', `/recipes/${own.id}`)).body.data.thumbnail, uploaded);
    });
});
