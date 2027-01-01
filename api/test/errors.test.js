const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule, startApp } = require('./helpers');

mockModule('db/pool.js', { pool: {}, databaseName: 'test' });
mockModule('services/accountService.js', { getAccountBySession: async () => ({ user_id: 1, username: 'u' }) });

const JAPANESE = /^[^A-Za-z]*[\u3040-\u30ff][^A-Za-z]*$/;

test('error は、どの間違いでも日本語で返す', async (t) => {
    const app = await startApp();
    t.after(() => app.close());
    const authorization = { Authorization: `Bearer ${'a'.repeat(40)}` };
    const send = async (method, path, body, headers) => {
        const response = await fetch(app.url + path, { method, body, headers: { ...authorization, ...headers } });
        return [response.status, (await response.json()).error];
    };
    const json = { 'Content-Type': 'application/json' };
    const responses = [
        [413, await send('PUT', '/recipes', JSON.stringify({ title: 'a'.repeat(210_000) }), json)],
        [400, await send('PUT', '/recipes', '{"title":', json)],
        [415, await send('PUT', '/recipes', '{}', { 'Content-Type': 'application/json; charset=x-unknown' })],
        [415, await send('PUT', '/recipes', '{}', { ...json, 'Content-Encoding': 'x-unknown' })],
        [400, await send('GET', '/users/%ff')],
        [413, await send('POST', '/uploads/images', Buffer.alloc(6 * 1024 * 1024), { 'Content-Type': 'image/png' })]
    ];
    for (const [expected, [status, error]] of responses) {
        assert.equal(status, expected, error);
        assert.match(error, JAPANESE);
    }
});
