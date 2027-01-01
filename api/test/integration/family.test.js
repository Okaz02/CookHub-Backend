const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, countQueries, startIntegrationApp } = require('./helpers');

const CHAIN_LENGTH = 300;
const FLAT_FORKS = 2100;

test('家系図', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const owner = await app.register('owner');
    const publicIdOf = (id) => String(id).padStart(12, '0');
    const insertFamily = async (firstId, count, parentOf) => {
        const ids = Array.from({ length: count }, (_, index) => firstId + index);
        await app.admin.query(
            'INSERT INTO recipes (recipe_id, public_id, owner_id, parent_recipe_id) VALUES ?',
            [ids.map((id) => [id, publicIdOf(id), owner.user_id, id === firstId ? null : parentOf(id)])]
        );
        await app.admin.query('INSERT INTO recipe_contents (recipe_id, title, description) VALUES ?', [ids.map((id) => [id, `r${id}`, 'あ'.repeat(5000)])]);
    };
    const get = async (path) => (await app.call('GET', path)).body.data;

    await t.test('深いアレンジの列でも、問い合わせの数は増えない', async () => {
        await insertFamily(1000, CHAIN_LENGTH, (id) => id - 1);
        const queries = await countQueries(() => get(`/recipes/${publicIdOf(1000 + CHAIN_LENGTH - 1)}/family`));
        assert.ok(queries > 0 && queries < 20, String(queries));
        const { nodes, truncated } = await get(`/recipes/${publicIdOf(1100)}/family`);
        assert.deepEqual([nodes.length, truncated], [CHAIN_LENGTH, false]);
        const linked = new Map(nodes.map((node) => [node.id, node.tree_parent_id]));
        assert.deepEqual([linked.get(publicIdOf(1000)), linked.get(publicIdOf(1200))], [null, publicIdOf(1199)]);
        assert.ok(nodes.every((node) => node.description.length === 200));
    });

    await t.test('家系図は2000件で打ち切り、詳細のアレンジは30件ずつ返す', async () => {
        await insertFamily(10_000, FLAT_FORKS + 1, () => 10_000);
        const last = publicIdOf(10_000 + FLAT_FORKS);
        const family = await get(`/recipes/${last}/family`);
        assert.deepEqual([family.nodes.length, family.truncated], [2000, true]);
        assert.ok(family.nodes.some((node) => node.id === last));
        const path = `/recipes/${publicIdOf(10_000)}`;
        const detail = (await app.call('GET', path)).body;
        assert.deepEqual([detail.data.arrangements.length, detail.has_more.arrangements, detail.totals.arrangements], [30, true, 1999]);
        assert.equal(detail.data.arrangements_count, FLAT_FORKS);
        const secondPart = (await app.call('GET', `${path}?list=arrangements&offset=30`)).body;
        assert.deepEqual(Object.keys(secondPart.data), ['arrangements']);
        assert.equal(new Set([...detail.data.arrangements, ...secondPart.data.arrangements].map((node) => node.id)).size, 60);
        const lastPart = (await app.call('GET', `${path}?list=arrangements&offset=1980`)).body;
        assert.deepEqual([lastPart.data.arrangements.length, lastPart.has_more.arrangements], [19, false]);
    });
});
