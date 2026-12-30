const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { setTimeout: wait } = require('node:timers/promises');
const sharp = require('sharp');
const { mockModule, startApp } = require('./helpers');

let PNG;
test.before(async () => { PNG = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer(); });
const storing = { now: 0, most: 0, keys: [] };

mockModule('db/pool.js', { pool: {}, databaseName: 'test' });
mockModule('db/uploadDb.js', { insertUpload: async () => {}, deleteUpload: async () => {}, sumUploadedBytes: async () => 0 });
mockModule('services/accountService.js', {
    getAccountBySession: async (token) => ({ user_id: Number.parseInt(token.slice(0, 2), 10), username: 'u' })
});
mockModule('clients/objectStorage.js', {
    putObject: async (key) => {
        storing.now += 1;
        storing.most = Math.max(storing.most, storing.now);
        storing.keys.push(key);
        await wait(600);
        storing.now -= 1;
        return `http://images.test/${key}`;
    }
});

let app;
test.before(async () => { app = await startApp(); });
test.after(() => app.close());

const upload = (user, body = PNG, headers = {}) => fetch(`${app.url}/uploads/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${String(user).padStart(2, '0')}${'a'.repeat(38)}`, 'Content-Type': 'image/png', ...headers },
    body
});

test('1人が同時に送れる画像は4枚までで、残りは順番を待つ', async () => {
    const responses = await Promise.all(Array.from({ length: 12 }, () => upload(1)));
    assert.deepEqual([...new Set(responses.map((response) => response.status))], [201]);
    assert.equal(storing.most, 4);
});

test('全体でも同時に受け取るのは40枚まで', async () => {
    storing.most = 0;
    const responses = await Promise.all(Array.from({ length: 90 }, (_, index) => upload(10 + (index % 45))));
    assert.deepEqual([...new Set(responses.map((response) => response.status))], [201]);
    assert.ok(storing.most > 20 && storing.most <= 40, String(storing.most));
});

test('順番待ちが多すぎるときは断る', async () => {
    const responses = await Promise.all(Array.from({ length: 60 }, () => upload(2)));
    const statuses = responses.map((response) => response.status);
    assert.ok(statuses.includes(429) && statuses.filter((status) => status === 201).length >= 4, statuses.join());
    assert.equal((await upload(2)).status, 201);
});

test('途中で切れた送信は、順番をふさがない', async () => {
    const requests = Array.from({ length: 4 }, () => {
        const request = http.request(`${app.url}/uploads/images`, {
            method: 'POST',
            headers: { Authorization: `Bearer 03${'a'.repeat(38)}`, 'Content-Type': 'image/png', 'Content-Length': 1000 }
        });
        request.on('error', () => {});
        request.write(PNG);
        return request;
    });
    await wait(100);
    requests.forEach((request) => request.destroy());
    assert.equal((await upload(3)).status, 201);
});

test('圧縮した本文は展開せずに断る', async () => {
    const response = await upload(4, zlib.gzipSync(Buffer.concat([PNG, Buffer.alloc(1_000_000)])), { 'Content-Encoding': 'gzip' });
    assert.equal(response.status, 415);
});
