const assert = require('assert/strict');
const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');
const express = require('express');
const OpenApiValidator = require('express-openapi-validator');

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

const UNDECODABLE_PATH = /%ff/;

function collectSpecMismatches(mismatches) {
    return OpenApiValidator.middleware({
        apiSpec: path.join(__dirname, '..', 'openapi.yaml'),
        ignorePaths: UNDECODABLE_PATH,
        validateRequests: false,
        validateSecurity: false,
        fileUploader: false,
        validateResponses: { onError: (error, body, req) => mismatches.push(`${req.method} ${req.originalUrl}: ${error.message}`) }
    });
}

async function startApp() {
    const specMismatches = [];
    const server = express().use(collectSpecMismatches(specMismatches), loadModule('app.js')).listen(0, '127.0.0.1');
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
        const answer = { status: res.status, body: await res.json() };
        assert.deepEqual(specMismatches.splice(0), []);
        return answer;
    }

    async function close() {
        await new Promise((resolve) => server.close(resolve));
        assert.deepEqual(specMismatches.splice(0), []);
    }

    return { url: base, call, close };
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
