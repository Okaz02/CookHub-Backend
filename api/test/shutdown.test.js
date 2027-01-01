const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { startServerProcess } = require('./helpers');

async function untilConnectionsAreRefused(address) {
    for (;;) {
        const connection = net.connect(address);
        try {
            await once(connection, 'connect');
        } catch (error) {
            assert.equal(error.code, 'ECONNREFUSED');
            return;
        }
        connection.destroy();
        await wait(50);
    }
}

let server;
test.before(async () => { server = await startServerProcess(); });
test.after(() => server.process.kill('SIGKILL'));

test('終了の合図を受けたら、受け付け中の要求に答えてから止まる', { timeout: 60_000 }, async () => {
    const address = { host: '127.0.0.1', port: server.port };
    const body = JSON.stringify({ username: '', password: '' });
    const request = http.request({
        ...address,
        method: 'POST',
        path: '/api/accounts/login',
        agent: new http.Agent({ keepAlive: true }),
        headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Expect: '100-continue' }
    });
    request.flushHeaders();
    await once(request, 'continue');
    request.write(body.slice(0, 5));

    server.process.kill('SIGTERM');
    await untilConnectionsAreRefused(address);

    request.end(body.slice(5));
    const [response] = await once(request, 'response');
    response.resume();
    assert.equal(response.statusCode, 400);
    assert.deepEqual(await server.exited, [0, null]);
});
