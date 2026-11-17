const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule, memoryRateLimitDb, startApp, mockSessions, OWNER_TOKEN, OTHER_TOKEN } = require('./helpers');

// Public ids are 12 alphanumerics; these stand in for random ones.
const pid = (id) => `recipe${String(id).padStart(6, '0')}`;

function recipeRow(overrides) {
    return {
        public_id: pid(overrides.recipe_id),
        parent_public_id: overrides.parent_recipe_id ? pid(overrides.parent_recipe_id) : null,
        thumbnail: null,
        description: null,
        servings: 2,
        stars_count: 0,
        visibility: 'public',
        parent_recipe_id: null,
        base_commit: null,
        avatar_url: null,
        ...overrides
    };
}

const recipes = {
    1: recipeRow({ recipe_id: 1, user_id: 10, username: 'tanaka', title: '肉じゃが' }),
    2: recipeRow({ recipe_id: 2, user_id: 20, username: 'c', title: '秘密の肉じゃが', visibility: 'private', parent_recipe_id: 1, base_commit: 'base' }),
    3: recipeRow({ recipe_id: 3, user_id: 30, username: 'd', title: '肉じゃが4人分', parent_recipe_id: 2, servings: 4 }),
    // The DB layer returns collaborators as a GROUP_CONCAT string.
    4: recipeRow({ recipe_id: 4, user_id: 30, username: 'd', title: '共同の試作', visibility: 'private', collaborator_ids: '20,40', editor_ids: '20,40' }),
    5: recipeRow({ recipe_id: 5, user_id: 20, username: 'c', title: '公開アレンジ', parent_recipe_id: 1, base_commit: 'base' }),
    6: recipeRow({ recipe_id: 6, user_id: 10, username: 'tanaka', title: '家族用', visibility: 'private', collaborator_ids: '20', editor_ids: null })
};

const contents = {
    1: { heat_sources: ['IH'], tools: ['鍋'], ingredients: [{ id: 'l1', name: '砂糖', amount: 10, unit: 'g' }], steps: [] }
};

function detail(id) {
    return { ...recipes[id], ...(contents[id] ?? { heat_sources: [], tools: [], ingredients: [], steps: [] }), latest_commit: null };
}

const accounts = { tanaka: { user_id: 10, username: 'tanaka' }, c: { user_id: 20, username: 'c' } };
const collaborators = new Set(['4:20', '4:40', '6:20']);

const pullRequest = {
    id: 7, created_at: '2026-01-01T00:00:00Z', target_recipe_id: 1, source_recipe_id: 2, target_public_id: 'recipe000001', source_public_id: 'recipe000002', user_id: 20, username: 'c', title: '砂糖を減らす', content: null,
    status: 'open', target_owner_id: 10, target_visibility: 'public', target_title: '肉じゃが',
    source_owner_id: 20, source_visibility: 'private', source_title: '秘密の肉じゃが', source_base_commit: 'base'
};

const noChanges = { info: [], tools: [], ingredients: [], steps: [] };
const sugarChange = {
    ...noChanges,
    ingredients: [{
        diff_type: 'modified', from_line_id: 'l1', to_line_id: 'l1',
        from_name: '砂糖', to_name: '砂糖', from_amount: 10, to_amount: 5, from_unit: 'g', to_unit: 'g'
    }]
};

const issues = new Map();
const links = [];
const comments = [];
const state = { matched: new Map(), updates: [], merges: [], creates: [], forks: [], roles: [], tags: [], forkChanges: { 2: sugarChange, 5: noChanges } };

mockModule('db/rateLimitDb.js', memoryRateLimitDb());
mockModule('db/accountDb.js', {
    getAccountByUsername: async (username) => accounts[username] ?? null,
    getAccountStats: async () => ({ proposals_merged: 3, proposals_closed: 1 })
});
mockModule('db/setupTagDb.js', {
    registerSetupTags: async ({ heat_sources = [], tools = [] }) => {
        state.tags.push(...heat_sources, ...tools);
    },
    listSetupTags: async () => [{ name: 'IH', count: 2 }]
});
mockModule('db/ingredientDb.js', {
    listUsedNames: async (q) => [{ name: '秘伝のタレ', count: 3 }, { name: '砂糖', count: 1 }].filter((item) => item.name.includes(q))
});
mockModule('db/recipeContentDb.js', {
    listToolsByRecipeIds: async (ids) => new Map(ids.map((id) => [id, { heat_sources: ['IH'], tools: ['鍋'] }])),
    readContent: async (executor, id, commit) => (commit ? { ...detail(id), description: 'old' } : detail(id)),
    listCommits: async () => [{ commit_hash: 'head', message: 'm', committer: 'c', date: '2026-01-02T00:00:00Z' }],
    getCommit: async (recipeId, hash) => (
        hash === 'abc123' ? { commit_hash: hash, message: 'm', committer: 'tanaka', date: 'd', changes: noChanges } : null
    ),
    readForkChanges: async (executor, id) => state.forkChanges[id] ?? noChanges,
    hasChanges: (changes) => Object.values(changes).some((rows) => rows.length > 0)
});
mockModule('db/recipeDb.js', {
    getRecipeRow: async (id) => recipes[id] ?? null,
    getRecipeIdByPublicId: async (publicId) => Object.values(recipes).find((row) => row.public_id === publicId)?.recipe_id ?? null,
    getRecipeDetail: async (id) => (recipes[id] ? detail(id) : null),
    listRecipesByParentIds: async (ids) => Object.values(recipes).filter((row) => ids.includes(row.parent_recipe_id)),
    isRecipeStarred: async () => false,
    createRecipe: async (ownerId, recipe) => {
        state.creates.push(recipe);
        return { recipeId: 1, commit: 'h' };
    },
    forkRecipe: async (ownerId, parentId, input, message) => {
        state.forks.push({ ...input, message });
        return { recipeId: 5, commit: 'h' };
    },
    updateRecipe: async (recipeId, userId, recipe, message) => {
        state.updates.push({ recipeId, recipe, message });
        return { commit: 'h' };
    },
    getPullRequest: async (id) => (id === pullRequest.id ? pullRequest : null),
    listPullRequestsByTarget: async () => [pullRequest],
    createPullRequest: async () => pullRequest,
    mergePullRequest: async (pr) => {
        state.merges.push({ source: pr.source_recipe_id, target: pr.target_recipe_id });
        return state.nextMerge ?? { status: 'merged', commit: 'h' };
    },
    listCollaborators: async (recipeId) => [...collaborators]
        .filter((key) => key.startsWith(`${recipeId}:`))
        .map((key) => ({ user_id: Number(key.split(':')[1]), username: 'm', created_at: 'd' })),
    addCollaborator: async (recipeId, userId) => {
        if (collaborators.has(`${recipeId}:${userId}`)) {
            throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
        }
        collaborators.add(`${recipeId}:${userId}`);
    },
    setCollaboratorRole: async (recipeId, userId, role) => {
        state.roles.push({ recipeId, userId, role });
        return collaborators.has(`${recipeId}:${userId}`);
    },
    removeCollaborator: async (recipeId, userId) => collaborators.delete(`${recipeId}:${userId}`),
    createIssue: async (recipeId, userId, input) => {
        const id = issues.size + 1;
        issues.set(id, { id, recipe_id: recipeId, user_id: userId, username: 'u', status: 'open', closed_at: null, created_at: 'd', ...input });
        return issues.get(id);
    },
    getIssue: async (id) => issues.get(id) ?? null,
    listIssues: async (recipeId) => [...issues.values()].filter((issue) => issue.recipe_id === recipeId).reverse(),
    closeIssue: async (id) => {
        const issue = issues.get(id);
        if (issue.status === 'closed') {
            return false;
        }
        issue.status = 'closed';
        return true;
    },
    linkIssues: async (prId, ids) => links.push(...ids.map((id) => [prId, id])),
    listLinkedIssues: async (prId) => links.filter(([id]) => id === prId).map(([, issueId]) => issues.get(issueId)),
    listComments: async (prId) => comments.filter((comment) => comment.pull_request_id === prId),
    createComment: async (prId, userId, body) => {
        const comment = { id: comments.length + 1, pull_request_id: prId, user_id: userId, username: 'u', body, created_at: 'd' };
        comments.push(comment);
        return comment;
    }
});
mockSessions();

let app;
test.before(async () => {
    app = await startApp();
});
test.after(() => app.close());

test('レシピを保存すると、使った熱源と調理器具をタグとして登録する', async () => {
    await app.call('POST', '/recipes', { token: OWNER_TOKEN, body: { title: 'x', heat_sources: ['薪'], tools: ['飯ごう'] } });
    assert.deepEqual(state.tags.slice(-2), ['薪', '飯ごう']);
    const tags = await app.call('GET', '/recipes/setup-tags?kind=heat');
    assert.deepEqual(tags.body.data, [{ name: 'IH', count: 2 }]);
});

test('レシピの材料は成分表の食品と重さを添え、1人分の塩分・糖質を返す', async () => {
    const recipe = await app.call('GET', `/recipes/${pid(1)}`, { token: OWNER_TOKEN });
    const [sugar] = recipe.body.data.ingredients;
    assert.deepEqual([sugar.food.code, sugar.grams, sugar.grams_per_ml], ['03003', 10, 0.6]);
    assert.deepEqual(
        { salt: recipe.body.data.nutrition.salt, sugar: recipe.body.data.nutrition.sugar, per_serving: recipe.body.data.nutrition.per_serving },
        { salt: 0, sugar: 5, per_serving: true }
    );
});

test('材料の候補は成分表の辞書と公開レシピで使われた名前から出し、辞書にある名前に印を付ける', async () => {
    const found = await app.call('GET', `/recipes/ingredients?q=${encodeURIComponent('砂糖')}`);
    const byName = Object.fromEntries(found.body.data.map((item) => [item.name, item]));
    assert.equal(found.body.data[0].name, '砂糖');
    assert.deepEqual([byName['砂糖'].registered, byName['砂糖'].count], [true, 1]);
    assert.ok(byName['粉砂糖'].registered);

    const own = await app.call('GET', `/recipes/ingredients?q=${encodeURIComponent('タレ')}`);
    assert.deepEqual(own.body.data[0], { name: '秘伝のタレ', registered: false, count: 3 });
    assert.ok(own.body.data.some((item) => item.name === '焼肉のたれ' && item.registered));
});

test('新規作成は公開範囲を省略すると公開になる', async () => {
    const res = await app.call('POST', '/recipes', { token: OWNER_TOKEN, body: { title: 'x', recipe_status: 'private_draft' } });
    assert.equal(res.status, 201);
    assert.equal(state.creates.at(-1).visibility, 'public');
    assert.equal(state.creates.at(-1).recipe_status, undefined);
});

test('非公開レシピのアレンジは公開を指定しても非公開になる', async () => {
    const res = await app.call('POST', `/recipes/${pid(4)}/fork`, { token: OTHER_TOKEN, body: { visibility: 'public' } });
    assert.equal(res.status, 201);
    assert.equal(state.forks.at(-1).visibility, 'private');
});

test('人数を指定したアレンジは、材料を換算して人数ごと書き換える', async () => {
    const res = await app.call('POST', `/recipes/${pid(1)}/fork`, { token: OTHER_TOKEN, body: { servings: 4 } });
    assert.equal(res.status, 201);
    const fork = state.forks.at(-1);
    assert.equal(fork.servings, 4);
    assert.deepEqual(fork.ingredients.map(({ id, amount, unit }) => ({ id, amount, unit })), [{ id: 'l1', amount: 20, unit: 'g' }]);
    assert.match(fork.message, /2人分から4人分に換算/);
});

test('人数を変えたときの材料は、作らずに確かめられる', async () => {
    const res = await app.call('GET', `/recipes/${pid(1)}/port?servings=1&grams=true`);
    assert.equal(res.status, 200);
    assert.deepEqual([res.body.data.servings, res.body.data.ratio], [1, 0.5]);
    assert.deepEqual(res.body.data.ingredients.map(({ amount, unit, grams }) => ({ amount, unit, grams })), [{ amount: 5, unit: 'g', grams: 5 }]);
    assert.equal(res.body.data.nutrition.sugar, 5);
    assert.equal((await app.call('GET', `/recipes/${pid(1)}/port?servings=0`)).status, 400);
});

test('アレンジで人数か調理器具を変えたものは移植として扱う', async () => {
    const res = await app.call('GET', `/recipes/${pid(3)}/family`, { token: OTHER_TOKEN });
    const variants = Object.fromEntries(res.body.data.nodes.map((node) => [node.id, node.variant]));
    assert.deepEqual(variants, { [pid(1)]: 'original', [pid(2)]: 'arrange', [pid(3)]: 'port', [pid(5)]: 'arrange' });
});

test('家系図は見えないレシピを飛ばして近い祖先につなぐ', async () => {
    const anonymous = await app.call('GET', `/recipes/${pid(3)}/family`);
    assert.deepEqual(
        anonymous.body.data.nodes.map((node) => [node.id, node.tree_parent_id]).sort(),
        [[pid(1), null], [pid(3), pid(1)], [pid(5), pid(1)]]
    );

    const member = await app.call('GET', `/recipes/${pid(3)}/family`, { token: OTHER_TOKEN });
    assert.deepEqual(
        member.body.data.nodes.map((node) => [node.id, node.tree_parent_id]).sort(),
        [[pid(1), null], [pid(2), pid(1)], [pid(3), pid(2)], [pid(5), pid(1)]]
    );
});

test('提案一覧では見えない非公開レシピのタイトルを伏せ、提案者の実績を付ける', async () => {
    const anonymous = await app.call('GET', `/recipes/${pid(1)}/pull-requests`);
    assert.equal(anonymous.body.data[0].source_title, null);
    assert.equal(anonymous.body.data[0].proposer.stats.proposals_merged, 3);

    const owner = await app.call('GET', `/recipes/${pid(1)}/pull-requests`, { token: OWNER_TOKEN });
    assert.equal(owner.body.data[0].source_title, '秘密の肉じゃが');
    assert.equal(owner.body.data[0].target_recipe_id, pid(1));
    assert.equal(owner.body.data[0].source_recipe_id, pid(2));
});

test('変えたところが無いアレンジは提案できない', async () => {
    const res = await app.call('POST', `/recipes/${pid(5)}/pull-request/create`, { token: OTHER_TOKEN, body: { title: 't' } });
    assert.equal(res.status, 400);
});

test('提案の詳細は関係者だけが見られ、Dolt の差分を返す', async () => {
    assert.equal((await app.call('GET', '/recipes/7/pull-request')).status, 403);

    const owner = await app.call('GET', '/recipes/7/pull-request', { token: OWNER_TOKEN });
    assert.equal(owner.status, 200);
    assert.deepEqual(owner.body.data.permissions, { merge: true, close: true, comment: true });
    assert.deepEqual(owner.body.data.changes, {
        ...sugarChange,
        ingredients: [{ ...sugarChange.ingredients[0], from_grams: 10, to_grams: 5 }]
    });
    assert.equal(owner.body.data.source_head, 'head');
});

test('提案の詳細には、取り込む前と後の1人分の塩分・糖質とその差を付ける', async () => {
    const owner = await app.call('GET', '/recipes/7/pull-request', { token: OWNER_TOKEN });
    const { before, after, delta } = owner.body.data.nutrition;
    assert.equal(before.per_serving, true);
    assert.deepEqual([before.sugar, after.sugar, delta.sugar], [5, 2.5, -2.5]);
    assert.equal(delta.salt, 0);
});

test('確認したときから提案が更新されていれば取り込まない', async () => {
    const stale = await app.call('POST', '/recipes/7/pull-request/merge', { token: OWNER_TOKEN, body: { expected_head: 'old' } });
    assert.equal(stale.status, 409);
    assert.equal(state.merges.length, 0);

    const merged = await app.call('POST', '/recipes/7/pull-request/merge', { token: OWNER_TOKEN, body: { expected_head: 'head' } });
    assert.equal(merged.status, 200);
    assert.deepEqual(state.merges, [{ source: 2, target: 1 }]);
});

test('競合したら 409 で競合したテーブルを返す', async () => {
    state.nextMerge = { status: 'conflict', conflicts: [{ table: 'recipe_steps', count: 1 }] };
    const res = await app.call('POST', '/recipes/7/pull-request/merge', { token: OWNER_TOKEN });
    state.nextMerge = undefined;
    assert.equal(res.status, 409);
    assert.deepEqual(res.body.conflicts, [{ table: 'recipe_steps', count: 1 }]);
});

test('取り込めるのは取り込み先のオーナーだけ', async () => {
    const res = await app.call('POST', '/recipes/7/pull-request/merge', { token: OTHER_TOKEN });
    assert.equal(res.status, 403);
});

test('レシピに関係の無いコミットは 404', async () => {
    assert.equal((await app.call('GET', `/recipes/${pid(1)}/commits/zzz999`)).status, 404);
    const res = await app.call('GET', `/recipes/${pid(1)}/commits/abc123`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.snapshot.description, 'old');
    assert.equal(res.body.data.author.email, undefined);
});

test('以前の版に戻せるのはメンバーだけで、公開範囲は変えない', async () => {
    assert.equal((await app.call('POST', `/recipes/${pid(1)}/commits/abc123/restore`, { token: OTHER_TOKEN })).status, 403);
    assert.equal((await app.call('POST', `/recipes/${pid(1)}/commits/zzz999/restore`, { token: OWNER_TOKEN })).status, 404);

    const res = await app.call('POST', `/recipes/${pid(1)}/commits/abc123/restore`, { token: OWNER_TOKEN });
    assert.equal(res.status, 200);
    const { recipe } = state.updates.at(-1);
    assert.equal(recipe.description, 'old');
    assert.equal(recipe.ingredients[0].id, 'l1');
    assert.deepEqual(recipe.heat_sources, ['IH']);
    assert.equal(recipe.visibility, undefined);
});

test('非公開レシピはメンバー以外には存在しないのと同じ 404 を返し、連番の id は受け付けない', async () => {
    assert.equal((await app.call('GET', `/recipes/${pid(4)}`)).status, 404);
    assert.equal((await app.call('GET', `/recipes/${pid(4)}`, { token: OWNER_TOKEN })).status, 404);
    assert.equal((await app.call('GET', `/recipes/${pid(4)}/collaborators`)).status, 404);
    assert.equal((await app.call('GET', '/recipes/recipe999999')).status, 404);
    assert.equal((await app.call('GET', '/recipes/4')).status, 400);
});

test('レシピの id と親の id は公開用の id で返す', async () => {
    const res = await app.call('GET', `/recipes/${pid(5)}`);
    assert.equal(res.body.data.id, pid(5));
    assert.equal(res.body.data.parent_recipe_id, pid(1));
    assert.equal(res.body.data.parent.id, pid(1));
});

test('共同編集者は非公開レシピを閲覧・編集できるが、公開範囲は変えられない', async () => {

    const member = await app.call('GET', `/recipes/${pid(4)}`, { token: OTHER_TOKEN });
    assert.equal(member.status, 200);
    assert.deepEqual(member.body.data.permissions, { admin: false, push: true, pull: true });

    const edited = await app.call('PATCH', `/recipes/${pid(4)}`, { token: OTHER_TOKEN, body: { description: '塩を足す', visibility: 'private' } });
    assert.equal(edited.status, 200);
    assert.equal(state.updates.at(-1).recipe.description, '塩を足す');

    const published = await app.call('PATCH', `/recipes/${pid(4)}`, { token: OTHER_TOKEN, body: { visibility: 'public' } });
    assert.equal(published.status, 403);
});

test('メンバー一覧はメンバーにだけ見せる', async () => {
    assert.equal((await app.call('GET', `/recipes/${pid(1)}/collaborators`, { token: OTHER_TOKEN })).status, 403);

    const res = await app.call('GET', `/recipes/${pid(4)}/collaborators`, { token: OTHER_TOKEN });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.owner.user_id, 30);
    assert.deepEqual(res.body.data.collaborators.map((c) => c.user_id), [20, 40]);
});

test('共同編集者を追加できるのはオーナーだけ', async () => {
    assert.equal((await app.call('POST', `/recipes/${pid(1)}/collaborators`, { token: OTHER_TOKEN, body: { username: 'c' } })).status, 403);
    assert.equal((await app.call('POST', `/recipes/${pid(1)}/collaborators`, { token: OWNER_TOKEN, body: { username: 'nobody' } })).status, 404);
    assert.equal((await app.call('POST', `/recipes/${pid(1)}/collaborators`, { token: OWNER_TOKEN, body: { username: 'tanaka' } })).status, 400);

    assert.equal((await app.call('POST', `/recipes/${pid(1)}/collaborators`, { token: OWNER_TOKEN, body: { username: 'c', role: 'admin' } })).status, 400);

    const added = await app.call('POST', `/recipes/${pid(1)}/collaborators`, { token: OWNER_TOKEN, body: { username: 'c', role: 'viewer' } });
    assert.equal(added.status, 201);
    assert.equal(added.body.data.role, 'viewer');
    assert.ok(collaborators.has('1:20'));

    assert.equal((await app.call('POST', `/recipes/${pid(1)}/collaborators`, { token: OWNER_TOKEN, body: { username: 'c' } })).status, 409);
    collaborators.delete('1:20');
});

test('見るだけのメンバーは非公開レシピとメンバーを見られるが、編集はできない', async () => {
    const viewer = await app.call('GET', `/recipes/${pid(6)}`, { token: OTHER_TOKEN });
    assert.equal(viewer.status, 200);
    assert.deepEqual(viewer.body.data.permissions, { admin: false, push: false, pull: true });
    assert.equal((await app.call('PATCH', `/recipes/${pid(6)}`, { token: OTHER_TOKEN, body: { description: 'x' } })).status, 403);
    assert.equal((await app.call('GET', `/recipes/${pid(6)}/collaborators`, { token: OTHER_TOKEN })).status, 200);
});

test('メンバーの役割を変えられるのはオーナーだけで、役割は editor か viewer', async () => {
    const path = `/recipes/${pid(6)}/collaborators/20`;
    assert.equal((await app.call('PATCH', path, { token: OTHER_TOKEN, body: { role: 'editor' } })).status, 403);
    assert.equal((await app.call('PATCH', path, { token: OWNER_TOKEN, body: { role: 'admin' } })).status, 400);
    assert.equal((await app.call('PATCH', `/recipes/${pid(6)}/collaborators/99`, { token: OWNER_TOKEN, body: { role: 'editor' } })).status, 404);

    const changed = await app.call('PATCH', path, { token: OWNER_TOKEN, body: { role: 'editor' } });
    assert.equal(changed.status, 200);
    assert.deepEqual(state.roles.at(-1), { recipeId: 6, userId: 20, role: 'editor' });
});

test('共同編集者は自分で抜けられるが、他のメンバーは外せない', async () => {
    assert.equal((await app.call('DELETE', `/recipes/${pid(4)}/collaborators/40`, { token: OTHER_TOKEN })).status, 403);

    const left = await app.call('DELETE', `/recipes/${pid(4)}/collaborators/20`, { token: OTHER_TOKEN });
    assert.equal(left.status, 200);
    assert.ok(!collaborators.has('4:20'));
});

test('検索は検索語か絞り込みのどちらかが必要', async () => {
    assert.equal((await app.call('GET', '/recipes/search?q=')).status, 400);
});

test('500 では内部のエラー内容を返さない', async (t) => {
    t.mock.method(console, 'error', () => {});
    assert.equal((await app.call('GET', '/recipes/abc')).status, 400);

    const recipeDb = require('../src/db/recipeDb');
    t.mock.method(recipeDb, 'getRecipeRow', async () => {
        throw new Error('ER_SECRET internal detail');
    });
    const failed = await app.call('GET', `/recipes/${pid(1)}`);
    assert.equal(failed.status, 500);
    assert.doesNotMatch(failed.body.error, /ER_SECRET/);
});

test('作ってみた報告は、作った版（既定は最新）と味の感想を残す', async () => {
    const res = await app.call('POST', `/recipes/${pid(1)}/issues`, {
        token: OTHER_TOKEN, body: { saltiness: 'strong', content: 'しょっぱかった', servings: 2 }
    });
    assert.equal(res.status, 201);
    assert.deepEqual(
        [res.body.data.commit.sha, res.body.data.is_latest, res.body.data.saltiness, res.body.data.recipe_id],
        ['head', true, 'strong', pid(1)]
    );
    assert.equal((await app.call('POST', `/recipes/${pid(1)}/issues`, { token: OTHER_TOKEN, body: {} })).status, 400);
    assert.equal((await app.call('POST', `/recipes/${pid(1)}/issues`, {
        token: OTHER_TOKEN, body: { commit: 'unknown', saltiness: 'right' }
    })).status, 404);

    const list = await app.call('GET', `/recipes/${pid(1)}/issues`);
    assert.deepEqual(list.body.data.summary, {
        commit: 'head', count: 1, saltiness: { light: 0, right: 0, strong: 1 }, sweetness: { light: 0, right: 0, strong: 0 }
    });
});

test('報告を閉じられるのは書いた人とレシピを編集できる人だけ', async () => {
    const created = await app.call('POST', `/recipes/${pid(1)}/issues`, { token: OWNER_TOKEN, body: { sweetness: 'light' } });
    const path = `/recipes/${pid(1)}/issues/${created.body.data.id}/close`;
    assert.equal((await app.call('POST', path, { token: OTHER_TOKEN })).status, 403);
    assert.equal((await app.call('POST', path, { token: OWNER_TOKEN })).status, 200);
    assert.equal((await app.call('POST', path, { token: OWNER_TOKEN })).status, 409);
});

test('提案には元のレシピの報告だけを根拠として付けられ、詳細に載る', async () => {
    const report = await app.call('POST', `/recipes/${pid(1)}/issues`, { token: OTHER_TOKEN, body: { saltiness: 'strong' } });
    const other = await app.call('POST', `/recipes/${pid(5)}/issues`, { token: OTHER_TOKEN, body: { saltiness: 'strong' } });

    const wrong = await app.call('POST', `/recipes/${pid(2)}/pull-request/create`, {
        token: OTHER_TOKEN, body: { title: '減塩', issue_ids: [other.body.data.id] }
    });
    assert.equal(wrong.status, 400);

    const created = await app.call('POST', `/recipes/${pid(2)}/pull-request/create`, {
        token: OTHER_TOKEN, body: { title: '減塩', issue_ids: [report.body.data.id] }
    });
    assert.equal(created.status, 201);
    const detail = await app.call('GET', '/recipes/7/pull-request', { token: OWNER_TOKEN });
    assert.deepEqual(detail.body.data.issues.map((issue) => issue.id), [report.body.data.id]);
});

test('提案へのコメントは提案を見られる人が書け、提案後のアレンジの更新と並べて返す', async () => {
    assert.equal((await app.call('POST', '/recipes/7/pull-request/comments', { body: { body: 'x' } })).status, 401);
    assert.equal((await app.call('POST', '/recipes/7/pull-request/comments', { token: OWNER_TOKEN, body: { body: ' ' } })).status, 400);

    const posted = await app.call('POST', '/recipes/7/pull-request/comments', {
        token: OWNER_TOKEN, body: { body: '砂糖はそのままなら取り込みます' }
    });
    assert.equal(posted.status, 201);
    assert.equal(posted.body.data.author.user_id, 10);

    const thread = await app.call('GET', '/recipes/7/pull-request/comments', { token: OTHER_TOKEN });
    assert.deepEqual(thread.body.data.comments.map((comment) => comment.body), ['砂糖はそのままなら取り込みます']);
    assert.deepEqual(thread.body.data.updates.map((update) => update.sha), ['head']);
    assert.equal((await app.call('GET', '/recipes/7/pull-request/comments')).status, 403);
});
