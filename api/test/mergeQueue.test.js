const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule, loadModule } = require('./helpers');

const connections = { opened: 0, fail: [] };
mockModule('db/pool.js', {
    pool: {},
    databaseName: 'test',
    retryLostWrites: (work) => work(),
    createDedicatedConnection: () => {
        connections.opened += 1;
        return new Promise((resolve, reject) => { connections.fail.push(reject); });
    }
});

const { mergeFork } = loadModule('db/recipeContentDb.js');
const settle = () => new Promise((resolve) => { setImmediate(resolve); });
const startMerge = (mergerId) => mergeFork({ label: 'x', forkRecipeId: 1, parentRecipeId: 2, mergerId }).catch((error) => error);

async function finishAll(merges) {
    while (connections.fail.length > 0) {
        connections.fail.shift()(new Error('closed'));
        await settle();
    }
    return Promise.all(merges);
}

test('同時に開く取り込み用の接続は、1人1本、全体で4本まで', async () => {
    const sameOwner = Array.from({ length: 3 }, () => startMerge(1));
    await settle();
    assert.equal(connections.opened, 1);
    const others = Array.from({ length: 10 }, (_, index) => startMerge(2 + index));
    await settle();
    assert.equal(connections.opened, 4);
    const results = await finishAll([...sameOwner, ...others]);
    assert.equal(connections.opened, 13);
    assert.ok(results.every((error) => error.message === 'closed'));
});

test('1人の順番待ちが多すぎるときは断る', async () => {
    const merges = Array.from({ length: 20 }, () => startMerge(1));
    await settle();
    const results = await finishAll(merges);
    assert.equal(results.filter((error) => error.status === 429).length, 9);
});
