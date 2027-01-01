const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule, startApp } = require('./helpers');

const OWNER_TOKEN = 'a'.repeat(40);
const RECIPE_ID = 'AAAAAAAAAAAA';
const SAVED_AT = new Date('2026-01-01');

const recipeRow = (overrides) => ({
    recipe_id: 1,
    public_id: RECIPE_ID,
    parent_recipe_id: null,
    parent_public_id: null,
    visibility: 'public',
    is_public: 1,
    base_commit: null,
    title: '肉じゃが',
    description: 'old',
    thumbnail: null,
    servings: 2,
    user_id: 10,
    username: 'tanaka',
    avatar_url: null,
    stars_count: 0,
    changes_count: 1,
    arrangements_count: 0,
    last_change: null,
    collaborator_ids: null,
    editor_ids: null,
    created_at: SAVED_AT,
    updated_at: SAVED_AT,
    ...overrides
});

const pullRequestRow = (overrides) => ({
    id: 7,
    status: 'open',
    title: '改良',
    content: null,
    merged_commit_hash: null,
    created_at: SAVED_AT,
    updated_at: SAVED_AT,
    merged_at: null,
    closed_at: null,
    user_id: 10,
    username: 'tanaka',
    avatar_url: null,
    source_owner_id: 10,
    source_public_id: RECIPE_ID,
    source_title: '肉じゃが',
    target_owner_id: 99,
    target_public_id: 'CCCCCCCCCCCC',
    target_title: '元の肉じゃが',
    target_is_public: 1,
    ...overrides
});

const commitRow = { commit_hash: 'abc123', message: 'm', committer: 'tanaka', email: 'tanaka@example.com', date: SAVED_AT };
const content = { title: '肉じゃが', description: 'old', thumbnail: null, servings: 2, tools: [], ingredients: [], steps: [] };

const state = { updates: [] };

mockModule('db/pool.js', { pool: {}, databaseName: 'test' });
mockModule('db/setupTagDb.js', {
    registerSetupTags: async ({ tools }) => {
        if (tools?.includes('断られる器具')) {
            throw new Error('registerSetupTags refused');
        }
    }
});
mockModule('db/recipeContentDb.js', {
    listCommits: async () => [commitRow],
    countCommits: async () => 1,
    readContent: async () => content,
    listExternalImages: async () => ({ thumbnail: null, steps: [] }),
    listToolsByRecipeIds: async (ids) => new Map(ids.map((id) => [id, { tools: [] }]))
});
mockModule('db/recipeDb.js', {
    getRecipeIdByPublicId: async (id) => (id === RECIPE_ID ? 1 : null),
    getRecipeRow: async () => recipeRow(),
    isRecipeStarred: async () => false,
    recordRecipeView: async () => {},
    listPullRequestsByTarget: async () => [],
    countPullRequestsByTarget: async () => ({ all: 0, open: 0 }),
    getOpenPullRequestFrom: async (id) => pullRequestRow({ source_recipe_id: id }),
    listCollaborators: async () => [{ user_id: 20, username: 'sato', avatar_url: null, role: 'editor', created_at: SAVED_AT }],
    listFamilyIds: async (id) => ({ recipeIds: [id], truncated: false }),
    listFamilyMembers: async () => [{ recipe_id: 1, public_id: RECIPE_ID, parent_recipe_id: null, servings: 2, stars_count: 0, is_visible: 1 }],
    listRecipesByIds: async (ids) => ids.map(() => recipeRow()),
    updateRecipe: async (recipeId, userId, changes, { message }) => {
        state.updates.push({ changes, message });
        return { commit: 'h' };
    }
});
mockModule('db/accountDb.js', { listAccountStats: async () => new Map(), listFollowing: async (id) => [{ user_id: id + 1, username: 'suzuki', avatar_url: null, bio: null }] });
mockModule('services/accountService.js', {
    getAccountBySession: async () => ({ user_id: 10, username: 'tanaka' })
});

let app;
test.before(async () => {
    app = await startApp();
});
test.after(() => app.close());

test('保存では変わった列だけを書き込む', async () => {
    const body = { id: RECIPE_ID, title: '肉じゃが', description: 'new', thumbnail: null, servings: 2, visibility: 'public', commit_message: '説明を足した' };
    const res = await app.call('PUT', '/recipes', { token: OWNER_TOKEN, body });
    assert.equal(res.status, 200);
    assert.deepEqual(state.updates.at(-1), { changes: { description: 'new' }, message: '説明を足した' });
});

test('器具の名前を覚えられずに失敗と答えたときは、レシピも保存していない', async (t) => {
    t.mock.method(console, 'error', () => {});
    const saves = state.updates.length;
    const body = { id: RECIPE_ID, title: '肉じゃが', tools: ['断られる器具'], commit_message: '器具を足す' };
    assert.equal((await app.call('PUT', '/recipes', { token: OWNER_TOKEN, body })).status, 500);
    assert.equal(state.updates.length, saves);
});

test('変更メモの無い保存は、新しいレシピでも編集でも断る', async () => {
    const saves = state.updates.length;
    for (const id of [null, RECIPE_ID]) {
        for (const commit_message of [undefined, null, '', ' 　']) {
            const res = await app.call('PUT', '/recipes', { token: OWNER_TOKEN, body: { id, title: '肉じゃが', commit_message } });
            assert.equal(res.status, 400);
            assert.match(res.body.issues, /^commit_message:/);
        }
    }
    assert.equal(state.updates.length, saves);
});

test('コミットの作者のメールアドレスは返さない', async () => {
    const recipe = await app.call('GET', `/recipes/${RECIPE_ID}`);
    assert.deepEqual(recipe.body.data.latest_commit.author, { username: 'tanaka' });
    assert.deepEqual(recipe.body.data.recent_commits[0].author, { username: 'tanaka' });
    const commits = await app.call('GET', `/recipes/${RECIPE_ID}/commits`);
    assert.deepEqual(commits.body.data[0].author, { username: 'tanaka' });
});

test('認証と入力の間違いは決まった形の JSON で返す', async () => {
    const noAuth = await app.call('PUT', '/recipes', { body: {} });
    assert.deepEqual([noAuth.status, noAuth.body.error], [401, '認証が必要です']);
    const badToken = await app.call('GET', '/recipes/home', { token: 'x' });
    assert.deepEqual([badToken.status, badToken.body.error], [401, 'トークンが無効です']);
    const cookieOnly = await app.call('PUT', '/recipes', { headers: { Cookie: `a=b; cookhub_session=${OWNER_TOKEN}` } });
    assert.equal(cookieOnly.status, 403);
    const badId = await app.call('GET', '/recipes/1');
    assert.deepEqual([badId.status, badId.body.error], [400, '送った内容に誤りがあります']);
    const missing = await app.call('GET', '/recipes/BBBBBBBBBBBB');
    assert.equal(missing.status, 404);
});

test('材料名は、書き方が違っても辞書にあれば登録済みと答える', async () => {
    const recognized = async (q) => (await app.call('GET', `/recipes/ingredients?${new URLSearchParams({ q })}`)).body.data.registered;
    assert.deepEqual(await Promise.all(['玉ねぎ', 'タマネギ', '玉ねぎ（みじん切り）'].map(recognized)), [true, true, true]);
    assert.deepEqual(await Promise.all(['わが家の玉ねぎだれ', '謎の粉', ''].map(recognized)), [false, false, false]);
});

test('長すぎる分量は、読み取る前に断る', async () => {
    const saves = state.updates.length;
    const body = { id: RECIPE_ID, title: '肉じゃが', commit_message: '保存', ingredients: [{ name: '塩', amount: `a${' '.repeat(150_000)}a` }] };
    const res = await app.call('PUT', '/recipes', { token: OWNER_TOKEN, body });
    assert.equal(res.status, 400);
    assert.match(res.body.issues, /^ingredients\.0\.amount:/);
    assert.equal(state.updates.length, saves);
});

test('メンバーかどうかを permissions で返す', async (t) => {
    const recipeDb = require('../src/db/recipeDb');
    const { getRecipeRow } = recipeDb;
    t.after(() => Object.assign(recipeDb, { getRecipeRow }));
    const permissionsWith = async (overrides, token = OWNER_TOKEN) => {
        recipeDb.getRecipeRow = async () => recipeRow(overrides);
        return (await app.call('GET', `/recipes/${RECIPE_ID}`, { token })).body.data.permissions;
    };
    assert.deepEqual(await permissionsWith({}), { admin: true, push: true, pull: true, member: true });
    assert.deepEqual(await permissionsWith({ user_id: 99, collaborator_ids: [10] }), { admin: false, push: false, pull: true, member: true });
    assert.deepEqual(await permissionsWith({ user_id: 99 }), { admin: false, push: false, pull: true, member: false });
    assert.deepEqual(await permissionsWith({ user_id: 99 }, null), { admin: false, push: false, pull: true, member: false });
});

test('権限が無いときは、何ができないのかをそのまま読める文で返す', async (t) => {
    const recipeDb = require('../src/db/recipeDb');
    const { getRecipeRow } = recipeDb;
    t.after(() => Object.assign(recipeDb, { getRecipeRow }));
    recipeDb.getRecipeRow = async () => recipeRow({ user_id: 99 });
    const refusedActions = { 'GET /edit': 'を編集する', 'DELETE ': 'を削除する', 'GET /collaborators': 'のメンバーを見る', 'POST /collaborators': 'のメンバーを追加する' };
    for (const [request, action] of Object.entries(refusedActions)) {
        const [method, path] = request.split(' ');
        const { status, body } = await app.call(method, `/recipes/${RECIPE_ID}${path}`, { token: OWNER_TOKEN });
        assert.deepEqual([status, body.error], [403, `このレシピ${action}権限がありません`]);
    }
});

test('手順が配列でなければ 400 で断る', async () => {
    const res = await app.call('PUT', '/recipes', { token: OWNER_TOKEN, body: { id: RECIPE_ID, title: '肉じゃが', commit_message: '保存', steps: 'a' } });
    assert.equal(res.status, 400);
    assert.match(res.body.issues, /^steps:/);
});

test('何も書いていない行だけを捨て、名前の無い分量と写真だけの手順は断る', async () => {
    const save = (lines) => app.call('PUT', '/recipes', { token: OWNER_TOKEN, body: { id: RECIPE_ID, title: '肉じゃが', commit_message: '保存', ...lines } });
    const saves = state.updates.length;
    assert.match((await save({ ingredients: [{ name: ' ', amount: '200g' }] })).body.issues, /^ingredients\.0\.name:/);
    assert.match((await save({ steps: [{ body: '', image_url: 'https://img.example.com/images/a.png' }] })).body.issues, /^steps\.0\.body:/);
    assert.equal(state.updates.length, saves);
    const ingredients = [{ name: '', amount: ' ' }, null, { name: '塩', amount: '少々' }];
    assert.equal((await save({ ingredients, steps: [{ body: ' ', image_url: null }, { body: '煮る' }] })).status, 200);
    const { changes } = state.updates.at(-1);
    assert.deepEqual([changes.ingredients.map(({ name }) => name), changes.steps.map(({ body }) => body)], [['塩'], ['煮る']]);
});

test('返事待ちの提案とフォロー中の人は、レシピのオーナーにだけ返す', async (t) => {
    const recipeDb = require('../src/db/recipeDb');
    const { getRecipeRow } = recipeDb;
    t.after(() => Object.assign(recipeDb, { getRecipeRow }));
    const read = async (path) => (await app.call('GET', `/recipes/${RECIPE_ID}${path}`, { token: OWNER_TOKEN })).body.data;
    const pending = (await read('')).pending_proposal;
    assert.deepEqual([pending.id, pending.source_recipe_id, pending.status], [7, RECIPE_ID, 'open']);
    assert.deepEqual((await read('/collaborators')).followed_users.map((user) => user.username), ['suzuki']);

    recipeDb.getRecipeRow = async () => recipeRow({ user_id: 99, collaborator_ids: [10], editor_ids: [10] });
    assert.equal((await read('')).pending_proposal, null);
    const members = await read('/collaborators');
    assert.deepEqual([members.collaborators.length, members.followed_users], [1, []]);
});
