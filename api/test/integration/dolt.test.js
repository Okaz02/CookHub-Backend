// Runs against a real Dolt server: DOLT_INTEGRATION=1 DOLT_HOST=... DOLT_PORT=... DOLT_USER=... DOLT_PASSWORD=...
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const enabled = process.env.DOLT_INTEGRATION === '1';
const database = `cookhub_test_${Date.now()}`;

async function createDatabase() {
    const connection = await mysql.createConnection({
        host: process.env.DOLT_HOST,
        port: process.env.DOLT_PORT,
        user: process.env.DOLT_USER,
        password: process.env.DOLT_PASSWORD,
        multipleStatements: true
    });
    await connection.query(`CREATE DATABASE ${database}`);
    const sqlDir = path.join(__dirname, '..', '..', 'src', 'db', 'sql');
    for (const file of fs.readdirSync(sqlDir).sort()) {
        const sql = fs.readFileSync(path.join(sqlDir, file), 'utf8').replaceAll('USE cookhub;', `USE ${database};`);
        await connection.query(sql);
    }
    await connection.query(`USE ${database}`);
    await connection.query(
        "INSERT INTO accounts (user_id, username, email) VALUES (1, 'owner', 'o@x'), (2, 'arranger', 'a@x'), (3, 'viewer', 'v@x')"
    );
    return connection;
}

test('Dolt data layer', { skip: !enabled && 'set DOLT_INTEGRATION=1 to run' }, async (t) => {
    const admin = await createDatabase();
    process.env.DOLT_DATABASE = database;
    const recipeDb = require('../../src/db/recipeDb');
    const recipeContentDb = require('../../src/db/recipeContentDb');
    const setupTagDb = require('../../src/db/setupTagDb');
    const ingredientDb = require('../../src/db/ingredientDb');
    const { pool } = require('../../src/db/pool');

    t.after(async () => {
        await pool.end();
        await admin.query(`DROP DATABASE ${database}`);
        await admin.end();
    });

    const original = {
        title: '肉じゃが',
        description: '定番',
        thumbnail: null,
        servings: 2,
        heat_sources: ['IH', 'ガス'],
        tools: ['鍋'],
        ingredients: [
            { id: null, name: 'じゃがいも', amount: 3, unit: '個' },
            { id: null, name: '砂糖', amount: 20, unit: 'g' }
        ],
        steps: [{ id: null, body: '切る', image_url: null }, { id: null, body: '煮る', image_url: null }]
    };

    const { recipeId: parentId } = await recipeDb.createRecipe(1, { visibility: 'public', ...original }, 'create');
    const parent = await recipeDb.getRecipeDetail(parentId);

    await t.test('ignored tables never reach a commit', async () => {
        const [tables] = await admin.query("SHOW TABLES AS OF 'HEAD'");
        const names = tables.map((row) => Object.values(row)[0]).sort();
        assert.deepEqual(names, ['recipe_contents', 'recipe_ingredients', 'recipe_steps', 'recipe_tools']);
    });

    const { recipeId: forkId } = await recipeDb.forkRecipe(2, parentId, { title: '甘さ控えめ肉じゃが', visibility: 'public' }, 'fork');

    await t.test('a fork shares line ids with its parent', async () => {
        const fork = await recipeDb.getRecipeDetail(forkId);
        assert.deepEqual(fork.ingredients.map((row) => row.id), parent.ingredients.map((row) => row.id));
        assert.ok(fork.base_commit);
    });

    await t.test('recipes get a random public id that resolves back to them', async () => {
        const fork = await recipeDb.getRecipeRow(forkId);
        assert.match(parent.public_id, /^[0-9A-Za-z]{12}$/);
        assert.notEqual(fork.public_id, parent.public_id);
        assert.equal(fork.parent_public_id, parent.public_id);
        assert.equal(await recipeDb.getRecipeIdByPublicId(fork.public_id), forkId);
        assert.equal(await recipeDb.getRecipeIdByPublicId('000000000000'), null);
    });

    await t.test('history only lists commits that touched the recipe', async () => {
        const commits = await recipeContentDb.listCommits(parentId);
        assert.deepEqual(commits.map((row) => row.message), ['create']);
    });

    const [potato, sugar] = parent.ingredients;
    await recipeDb.updateRecipe(parentId, 1, {
        ...parent,
        steps: [{ ...parent.steps[0], body: '皮をむいて切る' }, parent.steps[1]]
    }, 'owner edits a step');

    const fork = await recipeDb.getRecipeDetail(forkId);
    await recipeDb.updateRecipe(forkId, 2, {
        ...fork,
        ingredients: [potato, { ...sugar, amount: 10 }, { id: null, name: 'みりん', amount: 1, unit: '大さじ' }]
    }, 'arranger halves sugar');

    await t.test('fork changes are computed by Dolt and exclude the title', async () => {
        const source = await recipeDb.getRecipeRow(forkId);
        const changes = await recipeContentDb.readForkChanges(pool, forkId, source.base_commit);
        assert.equal(changes.info.length, 0);
        assert.deepEqual(changes.ingredients.map((row) => row.diff_type).sort(), ['added', 'modified']);
        assert.equal(changes.steps.length, 0);
    });

    const pr = await recipeDb.createPullRequest(forkId, parentId, 2, { title: '砂糖を半分に', content: null });

    await t.test('merging keeps both sides and leaves no branch behind', async () => {
        const result = await recipeDb.mergePullRequest(await recipeDb.getPullRequest(pr.id), 1, 'merge #1');
        assert.equal(result.status, 'merged');

        const merged = await recipeDb.getRecipeDetail(parentId);
        assert.equal(merged.title, '肉じゃが');
        assert.equal(merged.steps[0].body, '皮をむいて切る');
        assert.deepEqual(merged.ingredients.map((row) => [row.name, Number(row.amount)]), [['じゃがいも', 3], ['砂糖', 10], ['みりん', 1]]);

        const [branches] = await admin.query('SELECT name FROM dolt_branches');
        assert.deepEqual(branches.map((row) => row.name), ['main']);
        assert.equal((await recipeDb.getPullRequest(pr.id)).status, 'merged');
    });

    await t.test('a second proposal only carries changes made after the last merge', async () => {
        const current = await recipeDb.getRecipeDetail(parentId);
        await recipeDb.updateRecipe(parentId, 1, {
            ...current,
            ingredients: current.ingredients.map((row) => (row.name === 'じゃがいも' ? { ...row, amount: 4 } : row))
        }, 'owner adds potatoes');

        const forkNow = await recipeDb.getRecipeDetail(forkId);
        await recipeDb.updateRecipe(forkId, 2, { ...forkNow, servings: 4 }, 'arranger doubles servings');

        const second = await recipeDb.createPullRequest(forkId, parentId, 2, { title: '4人分', content: null });
        const result = await recipeDb.mergePullRequest(await recipeDb.getPullRequest(second.id), 1, 'merge #2');
        assert.equal(result.status, 'merged');

        const merged = await recipeDb.getRecipeDetail(parentId);
        assert.equal(merged.servings, 4);
        assert.equal(Number(merged.ingredients.find((row) => row.name === 'じゃがいも').amount), 4);
    });

    await t.test('conflicting edits are rolled back and reported', async () => {
        const current = await recipeDb.getRecipeDetail(parentId);
        await recipeDb.updateRecipe(parentId, 1, {
            ...current,
            steps: current.steps.map((row, index) => (index === 1 ? { ...row, body: '弱火で煮る' } : row))
        }, 'owner edits step 2');

        const forkNow = await recipeDb.getRecipeDetail(forkId);
        await recipeDb.updateRecipe(forkId, 2, {
            ...forkNow,
            steps: forkNow.steps.map((row, index) => (index === 1 ? { ...row, body: '強火で煮る' } : row))
        }, 'arranger edits step 2');

        const third = await recipeDb.createPullRequest(forkId, parentId, 2, { title: '強火', content: null });
        const before = await recipeContentDb.headCommit();
        const result = await recipeDb.mergePullRequest(await recipeDb.getPullRequest(third.id), 1, 'merge #3');

        assert.equal(result.status, 'conflict');
        assert.deepEqual(result.conflicts.map((row) => row.table), ['recipe_steps']);
        assert.equal(await recipeContentDb.headCommit(), before);
        assert.equal((await recipeDb.getRecipeDetail(parentId)).steps[1].body, '弱火で煮る');
        assert.equal((await recipeDb.getPullRequest(third.id)).status, 'open');
        const [branches] = await admin.query('SELECT name FROM dolt_branches');
        assert.deepEqual(branches.map((row) => row.name), ['main']);
    });

    await t.test('a proposal closed during the merge leaves the recipe untouched', async () => {
        const { recipeId: target } = await recipeDb.createRecipe(1, { visibility: 'public', ...original, title: 'D' }, 'create D');
        const { recipeId: source } = await recipeDb.forkRecipe(2, target, { title: null, visibility: 'public' }, 'fork D');
        const forkNow = await recipeDb.getRecipeDetail(source);
        await recipeDb.updateRecipe(source, 2, { ...forkNow, description: '甘さ控えめ' }, 'arranger edits description');
        const proposal = await recipeDb.createPullRequest(source, target, 2, { title: '説明', content: null });
        const snapshot = await recipeDb.getPullRequest(proposal.id);
        await recipeDb.closePullRequest(proposal.id);

        const before = await recipeContentDb.headCommit();
        await assert.rejects(recipeDb.mergePullRequest(snapshot, 1, 'merge closed'), { status: 409 });
        assert.equal(await recipeContentDb.headCommit(), before);
        assert.equal((await recipeDb.getRecipeDetail(target)).description, '定番');
        const [branches] = await admin.query('SELECT name FROM dolt_branches');
        assert.deepEqual(branches.map((row) => row.name), ['main']);
    });

    await t.test('heat sources and tools are versioned separately and searchable', async () => {
        const detail = await recipeDb.getRecipeDetail(parentId);
        assert.deepEqual(detail.heat_sources, ['IH', 'ガス']);
        assert.deepEqual(detail.tools, ['鍋']);

        const { recipeId: microwave } = await recipeDb.createRecipe(
            3, { visibility: 'public', ...original, title: 'レンジ肉じゃが', heat_sources: ['電子レンジ'], tools: ['耐熱ボウル'] }, 'create'
        );
        const ids = async (filters) => (await recipeDb.searchRecipes({ q: '', heat: [], tools: [], ...filters }, null, 50))
            .map((row) => row.recipe_id);

        assert.ok((await ids({ heat: ['IH'] })).includes(parentId));
        assert.ok(!(await ids({ heat: ['IH'] })).includes(microwave));
        assert.ok((await ids({ tools: ['鍋', 'フライパン'] })).includes(parentId));
        const { recipeId: noTools } = await recipeDb.createRecipe(1, { visibility: 'public', ...original, title: '道具の記載なし', tools: [] }, 'no tools');
        assert.ok(!(await ids({ tools: ['鍋', 'フライパン'] })).includes(noTools));
        assert.ok((await ids({ q: '道具の記載なし', tools: [] })).includes(noTools));
        assert.ok(!(await ids({ tools: ['フライパン'] })).includes(parentId));
        assert.ok((await ids({ q: 'じゃがいも', heat: ['電子レンジ'] })).includes(microwave));
        assert.ok((await ids({ servings: original.servings })).includes(microwave));
        assert.ok(!(await ids({ servings: original.servings + 1 })).includes(microwave));

        await setupTagDb.registerSetupTags({ heat_sources: ['電子レンジ'], tools: ['耐熱ボウル'] });
        const tags = await setupTagDb.listSetupTags('heat', '', 20);
        assert.ok(tags.some((tag) => tag.name === '電子レンジ' && tag.count >= 1));
        assert.deepEqual((await setupTagDb.listSetupTags('tool', 'ボウル', 20)).map((tag) => tag.name), ['耐熱ボウル']);

        await ingredientDb.saveMatch('醤油', { fdc_id: 174277, grams_per_ml: 1.078 });
        await ingredientDb.saveMatch('秘伝のタレ', null);
        assert.deepEqual(await ingredientDb.listUntriedNames(['醤油', '秘伝のタレ', '砂糖']), ['砂糖']);
        const listed = await ingredientDb.listIngredients('', 50);
        assert.deepEqual(listed.map((item) => [item.name, item.registered]).sort(), [['秘伝のタレ', false], ['醤油', true]]);
        const densities = await ingredientDb.densitiesOf(['醤油', '秘伝のタレ']);
        assert.equal(densities.get('醤油').grams_per_ml, 1.078);
        assert.equal(densities.has('秘伝のタレ'), false);
    });

    await t.test('events feed the activity counts, the follow feed and the active ranking', async () => {
        const row = await recipeDb.getRecipeRow(parentId);
        assert.ok(Number(row.changes_count) >= 4);
        assert.equal(Number(row.arrangements_count), 1);
        assert.ok(row.last_change);

        await admin.query('INSERT INTO account_follows (follower_id, followee_id) VALUES (3, 1)');
        const feed = await recipeDb.listFeed(3, 50);
        assert.ok(feed.length > 0);
        assert.ok(feed.every((event) => event.user_id === 1));
        assert.ok(feed.some((event) => event.kind === 'merge'));

        const active = await recipeDb.listActiveRecipes(30, 50);
        assert.equal(active[0].recipe_id, parentId);
    });

    await t.test('kitchens are stored per user and never committed', async () => {
        const accountDb = require('../../src/db/accountDb');
        const kitchen = await accountDb.createKitchen(3, { name: '自宅', servings: 2, heat_sources: ['IH'], tools: ['鍋'] });
        assert.deepEqual((await accountDb.listKitchens(3)).map((row) => row.heat_sources), [['IH']]);
        assert.equal(await accountDb.updateKitchen(1, kitchen.id, { ...kitchen, name: '他人' }), null);
        const [tables] = await admin.query("SHOW TABLES AS OF 'HEAD'");
        assert.ok(!tables.map((row) => Object.values(row)[0]).includes('account_kitchens'));
    });

    await t.test('profiles keep a bio and list both follow directions', async () => {
        const accountDb = require('../../src/db/accountDb');
        const updated = await accountDb.updateProfileFields(3, { bio: '週末に煮込み料理を作ります' });
        assert.equal(updated.bio, '週末に煮込み料理を作ります');
        assert.equal((await accountDb.updateProfileFields(3, {})).bio, '週末に煮込み料理を作ります');
        assert.ok((await accountDb.listFollowers(1)).some((row) => row.user_id === 3));
        assert.ok((await accountDb.listFollowing(3)).some((row) => row.user_id === 1));
    });

    await t.test('concurrent writes produce separate commits', async () => {
        const [a, b] = await Promise.all([
            recipeDb.createRecipe(1, { visibility: 'public', ...original, title: 'A' }, 'create A'),
            recipeDb.createRecipe(3, { visibility: 'private', ...original, title: 'B' }, 'create B')
        ]);
        assert.deepEqual((await recipeContentDb.listCommits(a.recipeId)).map((row) => row.message), ['create A']);
        assert.deepEqual((await recipeContentDb.listCommits(b.recipeId)).map((row) => row.message), ['create B']);
    });

    await t.test('forks of a deleted recipe become originals', async () => {
        const { recipeId: base } = await recipeDb.createRecipe(1, { visibility: 'public', ...original, title: 'C' }, 'create C');
        const { recipeId: child } = await recipeDb.forkRecipe(2, base, { title: null, visibility: 'public' }, 'fork C');
        await recipeDb.deleteRecipe(base, 1, 'delete C');
        const row = await recipeDb.getRecipeRow(child);
        assert.equal(row.parent_recipe_id, null);
        assert.equal(row.base_commit, null);
    });
});
