const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.RATE_LIMIT_DISABLED = 'true';

const SRC = path.join(__dirname, '..', 'src');

function mockModule(relativePath, exports) {
    const resolved = require.resolve(path.join(SRC, relativePath));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

function loadModule(relativePath) {
    return require(path.join(SRC, relativePath));
}

async function startApp() {
    const server = loadModule('app.js').listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api`;

    async function call(method, urlPath, { token, body, headers = {} } = {}) {
        const res = await fetch(base + urlPath, {
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...headers
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: res.status, body: await res.json() };
    }

    return { url: base, call, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function startServerProcess() {
    const server = spawn(process.execPath, ['server.js'], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, HOST: '127.0.0.1', PORT: '0' }
    });
    const [line] = await once(server.stdout, 'data');
    const port = Number(/port (\d+)/.exec(line)[1]);
    return { process: server, port, exited: once(server, 'exit') };
}

module.exports = { mockModule, loadModule, startApp, startServerProcess };
