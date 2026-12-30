const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule, loadModule } = require('./helpers');

mockModule('db/pool.js', { pool: {}, createDedicatedConnection: () => {}, databaseName: 'test' });

const { updateContent } = loadModule('db/recipeContentDb.js');

async function runUpdate(content) {
    const queries = [];
    await updateContent({ query: async (sql, params) => { queries.push([sql, params]); return [[]]; } }, 5, content);
    return queries.filter(([sql]) => !sql.startsWith('SELECT'));
}

test('更新では渡された列だけを書き込む', async () => {
    assert.deepEqual(await runUpdate({ description: null }), [
        ['UPDATE recipe_contents SET description = ? WHERE recipe_id = ?', [null, 5]]
    ]);
    assert.deepEqual(await runUpdate({}), []);
});

test('空の配列は全削除、省略したリストは現状維持', async () => {
    assert.deepEqual(await runUpdate({ steps: [] }), [
        ['DELETE FROM recipe_steps WHERE recipe_id = ?', [5]]
    ]);
});
