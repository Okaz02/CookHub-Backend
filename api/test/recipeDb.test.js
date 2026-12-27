const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule, loadModule } = require('./helpers');

let queries = [];
const existingIds = [1, 2, 3];

const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (sql, params) => {
        if (sql.startsWith('SELECT')) {
            return [existingIds.map((id) => ({ id }))];
        }
        queries.push([sql, params]);
        return [{}];
    },
    execute: async (sql, params) => {
        queries.push([sql, params]);
        return [{}];
    }
};
mockModule('db/pool.js', { pool: { getConnection: async () => connection } });
mockModule('clients/doltClient.js', { commitDolt: async () => 'h' });

const { updateRecipeById } = loadModule('db/recipeDb.js');

const step = (body, id = null) => ({ id, body, image_url: null });

async function runUpdate(recipe) {
    queries = [];
    await updateRecipeById(5, 10, recipe, 'm');
    return queries.map(([sql, params]) => [sql.split(' ')[0], ...params]);
}

test('並べ替えた行は id のまま動かし、id の無い行は余った行に入れ、残りを消す', async () => {
    assert.deepEqual(await runUpdate({ steps: [step('c', 3), step('new')] }), [
        ['UPDATE', 0, 'c', null, 3, 5],
        ['UPDATE', 1, 'new', null, 1, 5],
        ['DELETE', [2]]
    ]);
});

test('既存行が足りなければ追加し、このレシピに無い id は使わない', async () => {
    assert.deepEqual(await runUpdate({ steps: [step('b', 2), step('x', 777), step('y'), step('z')] }), [
        ['UPDATE', 0, 'b', null, 2, 5],
        ['UPDATE', 1, 'x', null, 1, 5],
        ['UPDATE', 2, 'y', null, 3, 5],
        ['INSERT', 5, 3, 'z', null]
    ]);
});

test('空の配列は全削除、省略は現状維持', async () => {
    assert.deepEqual(await runUpdate({ steps: [] }), [['DELETE', [1, 2, 3]]]);
    assert.deepEqual(await runUpdate({ title: 'a' }), [['UPDATE', 'a', 5]]);
});
