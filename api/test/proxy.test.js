const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule, loadModule, startApp } = require('./helpers');

mockModule('db/pool.js', { pool: {}, databaseName: 'test' });

test('プロキシの設定が無いまま X-Forwarded-For が届いたら、1回だけ警告する', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const app = await startApp();
    t.after(() => app.close());
    await app.call('PUT', '/recipes');
    assert.equal(warn.mock.callCount(), 0);
    await app.call('PUT', '/recipes', { headers: { 'X-Forwarded-For': '192.0.2.1' } });
    await app.call('PUT', '/recipes', { headers: { 'X-Forwarded-For': '192.0.2.1' } });
    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /TRUST_PROXY/);
});

test('TRUST_PROXY に住所を書くと、プロキシを通らない人の X-Forwarded-For は信じない', () => {
    const app = loadModule('app.js');
    app.set('trust proxy', 'loopback, 10.0.0.0/8');
    const trusts = app.get('trust proxy fn');
    assert.deepEqual([trusts('127.0.0.1', 0), trusts('10.1.2.3', 0), trusts('203.0.113.5', 0)], [true, true, false]);
});
