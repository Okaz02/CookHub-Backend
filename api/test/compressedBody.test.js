const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const { startApp } = require('./helpers');

test('圧縮した本文のあとに余分なバイトを付けても、サーバーは落ちない', async (t) => {
    const app = await startApp();
    t.after(() => app.close());
    const crashes = [];
    const listeners = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', (error) => crashes.push(error.message));
    t.after(() => {
        process.removeAllListeners('uncaughtException');
        listeners.forEach((listener) => process.on('uncaughtException', listener));
    });

    const compressed = Buffer.concat([gzipSync(JSON.stringify({ username: 'a' })), Buffer.alloc(1)]);
    const trailing = Buffer.from('trailing bytes');
    const status = await new Promise((resolve, reject) => {
        const request = http.request(`${app.url}/accounts/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': compressed.length + trailing.length }
        }, (response) => {
            response.resume();
            response.on('end', () => resolve(response.statusCode));
        });
        request.on('error', reject);
        request.write(compressed);
        delay(100).then(() => request.end(trailing));
    });
    await delay(100);
    assert.deepEqual(crashes, []);
    assert.equal(status, 400);
});
