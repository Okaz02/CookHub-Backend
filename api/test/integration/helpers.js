const fs = require('fs');
const path = require('path');
const { Connection } = require('mysql2');
const mysql = require('mysql2/promise');
const { loadModule, mockModule, startApp } = require('../helpers');

const skip = process.env.DOLT_INTEGRATION !== '1' && 'set DOLT_INTEGRATION=1 to run';
const SQL_DIR = path.join(__dirname, '..', '..', 'src', 'db', 'sql');

async function createDatabase() {
    const database = `cookhub_test_${Date.now()}_${process.pid}`;
    const admin = await mysql.createConnection({
        host: process.env.DOLT_HOST,
        port: process.env.DOLT_PORT,
        user: process.env.DOLT_USER,
        password: process.env.DOLT_PASSWORD,
        multipleStatements: true
    });
    await admin.query(`CREATE DATABASE ${database}`);
    for (const file of fs.readdirSync(SQL_DIR).sort()) {
        await admin.query(fs.readFileSync(path.join(SQL_DIR, file), 'utf8').replaceAll('USE cookhub;', `USE ${database};`));
    }
    await admin.query(`USE ${database}`);
    process.env.DOLT_DATABASE = database;
    return admin;
}

async function countQueries(work) {
    const { addCommand } = Connection.prototype;
    let count = 0;
    Connection.prototype.addCommand = function countedAddCommand(...args) {
        count += 1;
        return addCommand.apply(this, args);
    };
    try {
        await work();
    } finally {
        delete Connection.prototype.addCommand;
    }
    return count;
}

async function startIntegrationApp() {
    const admin = await createDatabase();
    const sentMails = [];
    mockModule('clients/mailer.js', { sendMail: async (mail) => { sentMails.push(mail); } });
    const app = await startApp();
    let accounts = 0;

    async function register(name) {
        accounts += 1;
        const username = name ?? `user${accounts}`;
        const { body } = await registerAndVerify({ username, email: `user${accounts}@example.com`, password: 'password1' });
        return { ...body, username };
    }

    function codeSentTo(email) {
        return sentMails.findLast((mail) => mail.to === email)?.text.match(/確認コード: (\d{6})/)[1];
    }

    async function registerAndVerify(account) {
        const requested = await app.call('POST', '/accounts/register', { body: account });
        if (requested.status !== 202) {
            return requested;
        }
        return app.call('POST', '/accounts/register/verify', {
            body: { registration_id: requested.body.registration_id, code: codeSentTo(account.email) }
        });
    }

    function putRecipe(user, recipe) {
        return app.call('PUT', '/recipes', { token: user.token, body: { commit_message: '保存', ...recipe } });
    }

    async function save(user, recipe) {
        const { status, body } = await putRecipe(user, { title: '肉じゃが', ...recipe });
        if (status !== 200) {
            throw Object.assign(new Error(`save failed: ${status} ${JSON.stringify(body)}`), { status, body });
        }
        return body.data;
    }

    async function fork(user, recipeId, changes = {}) {
        const { status, body } = await app.call('POST', `/recipes/${recipeId}/fork`, { token: user.token });
        if (status !== 201) {
            throw Object.assign(new Error(`fork failed: ${status} ${JSON.stringify(body)}`), { status, body });
        }
        const { id, title } = body.data;
        return Object.keys(changes).length === 0 ? body.data : save(user, { id, title, ...changes });
    }

    async function propose(user, forkId, proposal = {}) {
        const { status, body } = await app.call('POST', `/recipes/${forkId}/pull-request/create`, {
            token: user.token, body: { title: '改良', ...proposal }
        });
        if (status !== 201) {
            throw Object.assign(new Error(`propose failed: ${status} ${JSON.stringify(body)}`), { status, body });
        }
        return body.data;
    }

    async function close() {
        await loadModule('db/pool.js').pool.end();
        await admin.query(`DROP DATABASE ${process.env.DOLT_DATABASE}`);
        await admin.end();
        await app.close();
    }

    return { ...app, admin, sentMails, codeSentTo, register, registerAndVerify, putRecipe, save, fork, propose, close };
}

module.exports = { skip, countQueries, startIntegrationApp };
