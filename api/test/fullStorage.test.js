const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const sharp = require('sharp');
const { mockModule, startApp } = require('./helpers');

const QUOTA_EXCEEDED = 'Bucket quota exceeded. Current usage: 252000 bytes, limit: 300000 bytes';

const forgotten = [];
mockModule('db/pool.js', { pool: {}, databaseName: 'test' });
mockModule('db/uploadDb.js', { insertUpload: async () => {}, deleteUpload: async (key) => { forgotten.push(key); }, sumUploadedBytes: async () => 0 });
mockModule('services/accountService.js', { getAccountBySession: async () => ({ user_id: 1, username: 'u' }) });

test('保存先が断ったときの応答', async (t) => {
    let refusal;
    const storage = http.createServer((req, res) => {
        req.resume().once('end', () => {
            res.writeHead(refusal.status, { 'Content-Type': 'application/xml' });
            res.end(`<Error><Code>${refusal.code}</Code><Message>${refusal.message}</Message></Error>`);
        });
    }).listen(0, '127.0.0.1');
    await once(storage, 'listening');
    t.after(() => storage.close());
    Object.assign(process.env, {
        S3_ENDPOINT: `http://127.0.0.1:${storage.address().port}`, S3_BUCKET: 'cookhub', S3_ACCESS_KEY: 'test', S3_SECRET_KEY: 'test'
    });
    const app = await startApp();
    t.after(() => app.close());
    t.mock.method(console, 'error', () => {});
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
    const upload = async (answer) => {
        refusal = answer;
        const response = await fetch(`${app.url}/uploads/images`, { method: 'POST', headers: { Authorization: `Bearer ${'a'.repeat(40)}` }, body: image });
        return [response.status, (await response.json()).error];
    };

    await t.test('容量の上限なら、507 と理由を返し、画像の記録を残さない', async () => {
        assert.deepEqual(
            await upload({ status: 400, code: 'InvalidRequest', message: QUOTA_EXCEEDED }),
            [507, '画像の保存先がいっぱいで、今は保存できません']
        );
        assert.equal(forgotten.length, 1);
    });

    await t.test('ほかの理由なら、500 のまま理由を出さない', async () => {
        for (const answer of [
            { status: 400, code: 'InvalidRequest', message: 'Invalid request' },
            { status: 403, code: 'AccessDenied', message: 'Access Denied' }
        ]) {
            assert.deepEqual(await upload(answer), [500, 'サーバーでエラーが発生しました']);
        }
    });
});
