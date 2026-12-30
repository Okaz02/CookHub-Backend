const test = require('node:test');
const assert = require('node:assert/strict');
const { startServerProcess } = require('../helpers');
const { skip, startIntegrationApp } = require('./helpers');

test('データベースにつないだあとでも、終了の合図で止まる', { skip, timeout: 60_000 }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const server = await startServerProcess();
    t.after(() => server.process.kill('SIGKILL'));
    const response = await fetch(`http://127.0.0.1:${server.port}/api/recipes/home`);
    assert.equal(response.status, 200);
    await response.json();

    server.process.kill('SIGTERM');
    assert.deepEqual(await server.exited, [0, null]);
});
