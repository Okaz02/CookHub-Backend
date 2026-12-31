const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const allLocalRecipes = require('../../src/data/local-recipes.json');
const jpNetworks = require('../../src/data/jp-networks.json');
const { skip, startIntegrationApp } = require('./helpers');

const IMPORT_SCRIPT = path.join(__dirname, '../../scripts/import-local-recipes.js');
const HOMES = 12;
const localRecipes = allLocalRecipes.filter(({ prefecture }, index) => prefecture === '香川県' || index % 10 === 0);

function addressIn(prefecture) {
    const [firstAddress] = jpNetworks.ipv4.find((network) => network[2] === prefecture);
    return firstAddress.match(/../g).map((byte) => parseInt(byte, 16)).join('.');
}

test('アレンジしよう', { skip }, async (t) => {
    process.env.TRUST_PROXY = '1';
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const viewer = await app.register('viewer');
    const author = await app.register('author');
    const suggestionsFor = async (token, ip) => (
        await app.call('GET', '/recipes/home', { token, headers: { 'X-Forwarded-For': ip } })
    ).body.data.arrange_suggestions;
    const manySuggestionsFor = async (token, ip) => (await Promise.all(Array.from({ length: HOMES }, () => suggestionsFor(token, ip)))).flat();
    const view = (recipe) => app.call('GET', `/recipes/${recipe.id}`, { token: viewer.token });
    const makeViewsOld = (days) => app.admin.query('UPDATE recipe_views SET last_viewed_at = NOW() - INTERVAL ? DAY', [days]);

    await t.test('郷土料理が無くても、ホームは開ける', async () => {
        assert.deepEqual(await suggestionsFor(viewer.token, '8.8.8.8'), []);
    });

    await t.test('郷土料理を登録する。もう一度動かしても増えない', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cookhub-local-recipes-'));
        t.after(() => fs.rmSync(folder, { recursive: true }));
        const recipesPath = path.join(folder, 'local-recipes.json');
        fs.writeFileSync(recipesPath, JSON.stringify(localRecipes));
        const run = () => execFileSync(process.execPath, [IMPORT_SCRIPT, recipesPath], { env: process.env, encoding: 'utf8' });
        assert.match(run(), new RegExp(`登録した郷土料理: ${localRecipes.length}件`));
        assert.match(run(), /登録した郷土料理: 0件/);
        const [[{ registered }]] = await app.admin.query('SELECT COUNT(*) AS registered FROM local_recipes');
        assert.equal(Number(registered), localRecipes.length);
    });

    await t.test('県が分かる IP なら地元の料理を混ぜ、残りは全国から出す', async () => {
        const suggestions = await suggestionsFor(viewer.token, addressIn('香川県'));
        assert.equal(suggestions.length, 6);
        assert.equal(new Set(suggestions.map(({ recipe }) => recipe.id)).size, 6);
        const nearby = suggestions.filter(({ reason }) => reason === 'nearby');
        assert.deepEqual(nearby.map(({ prefecture }) => prefecture), ['香川県', '香川県', '香川県']);
    });

    await t.test('県が分からない IP なら、全国からランダムに出す', async () => {
        const suggestions = await manySuggestionsFor(null, '8.8.8.8');
        assert.equal(suggestions.length, 6 * HOMES);
        assert.ok(suggestions.every(({ reason }) => reason === 'nationwide'));
        assert.ok(new Set(suggestions.map(({ prefecture }) => prefecture)).size > 10);
    });

    await t.test('郷土料理は出典を付けて開け、アレンジすると自分のレシピになる', async () => {
        const [{ recipe }] = await suggestionsFor(viewer.token, '8.8.8.8');
        const { body: { data: detail } } = await view(recipe);
        assert.match(detail.description, /出典: 農林水産省「うちの郷土料理」（https:\/\/www\.maff\.go\.jp\/.+）を加工して作成/);
        assert.ok(detail.ingredients.length > 0 && detail.steps.length > 0);
        const arrangement = await app.fork(viewer, recipe.id);
        assert.deepEqual([arrangement.owner.username, arrangement.parent.id], ['viewer', recipe.id]);
        const saved = await app.save(viewer, { id: arrangement.id, title: 'わたし流', steps: [{ body: '味噌を足す' }] });
        assert.equal(saved.title, 'わたし流');
    });

    await t.test('最近見たレシピは出さず、30日より前に見たレシピを出す', async () => {
        const recipe = await app.save(author, { title: '昔のカレー' });
        await view(recipe);
        const seen = async () => (await suggestionsFor(viewer.token, '8.8.8.8')).filter(({ reason }) => reason === 'seen_long_ago');
        await app.admin.query('DELETE FROM recipe_views WHERE recipe_id NOT IN (SELECT recipe_id FROM recipes WHERE public_id = ?)', [recipe.id]);
        await makeViewsOld(29);
        assert.deepEqual(await seen(), []);
        await makeViewsOld(31);
        assert.deepEqual((await seen()).map((suggestion) => [suggestion.recipe.title, suggestion.latest_arrangement]), [['昔のカレー', null]]);

        const arrangement = await app.fork(viewer, recipe.id, { title: '前のアレンジ' });
        assert.deepEqual((await seen()).map((suggestion) => suggestion.latest_arrangement), [{ id: arrangement.id, title: '前のアレンジ' }]);
        const nextArrangement = await app.fork(viewer, arrangement.id);
        assert.equal(nextArrangement.parent.id, arrangement.id);

        await view(recipe);
        assert.deepEqual(await seen(), []);
    });

    await t.test('見られなくなったレシピと消えたレシピは出さない', async () => {
        const hidden = await app.save(author, { title: '非公開になる' });
        const deleted = await app.save(author, { title: '消える' });
        await view(hidden);
        await view(deleted);
        await makeViewsOld(100);
        await app.save(author, { id: hidden.id, title: '非公開になる', visibility: 'private' });
        await app.call('DELETE', `/recipes/${deleted.id}`, { token: author.token });
        const titles = (await manySuggestionsFor(viewer.token, '8.8.8.8')).map(({ recipe }) => recipe.title);
        assert.ok(!titles.includes('非公開になる') && !titles.includes('消える'));
    });

    await t.test('郷土料理のアカウントには、パスワードを付けられない', async () => {
        const mailCount = app.sentMails.length;
        await app.call('POST', '/accounts/password-reset', { body: { email: 'local-recipes@cookhub.invalid' } });
        await new Promise((resolve) => { setTimeout(resolve, 300); });
        assert.equal(app.sentMails.length, mailCount);
    });
});
