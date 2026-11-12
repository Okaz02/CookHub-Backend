const crypto = require('crypto');
const recipeDb = require('../db/recipeDb');
const accountDb = require('../db/accountDb');
const {
    recipeSchema,
    forkTypeSchema,
    pullRequestSchema,
    issueSchema,
    collaboratorSchema,
    commitMessageSchema,
    mergeSchema
} = require('../schemas/recipeSchemas');
const { httpError, isDuplicateEntry } = require('../utils/httpError');

const MAX_FAMILY_NODES = 2000;

// db 層は GROUP_CONCAT の結果（"3,5" / null）を返す
function toCollaboratorIds(value) {
    if (Array.isArray(value)) {
        return value.map(Number);
    }
    if (value == null || value === '') {
        return [];
    }
    return String(value).split(',').map(Number);
}

// メンバー = オーナーと共同編集者。private と下書きはメンバーにだけ見える
function isRecipeMember(ownerId, collaboratorIds, viewerId) {
    return viewerId != null
        && (ownerId === viewerId || toCollaboratorIds(collaboratorIds).includes(viewerId));
}

// push / pull は git から借りた名前で、push = 書き換え可、pull = 閲覧可。
// admin（削除・公開範囲の変更・メンバー管理）はオーナーだけ
function toPermissions(row, viewerId) {
    const admin = viewerId != null && row.user_id === viewerId;
    const member = isRecipeMember(row.user_id, row.collaborator_ids, viewerId);

    return {
        admin,
        push: member,
        pull: member || row.recipe_status === 'public'
    };
}

function toRecipe(row, viewerId = null) {
    const recipe = {
        id: row.recipe_id,
        title: row.title,
        description: row.description,
        owner: {
            user_id: row.user_id,
            username: row.username
        },
        recipe_status: row.recipe_status,
        thumbnail: row.thumbnail,
        permissions: toPermissions(row, viewerId),
        default_branch: row.default_branch,
        is_fork: row.parent_recipe_id != null,
        fork_type: row.fork_type,
        parent_recipe_id: row.parent_recipe_id ?? null,
        stars_count: row.stars_count,
        created_at: row.created_at,
        updated_at: row.updated_at
    };

    // getRecipeById のときだけ付いてくる
    if (row.environment !== undefined) {
        recipe.environment = row.environment;
    }
    if (row.ingredients !== undefined) {
        recipe.ingredients = row.ingredients;
    }
    if (row.steps !== undefined) {
        recipe.steps = row.steps;
    }
    if (row.latest_commit !== undefined) {
        recipe.latest_commit = row.latest_commit ? toCommit(row.latest_commit) : null;
    }

    return recipe;
}

// Gitea のコミット表現に合わせる
function toCommit(row) {
    return {
        sha: row.commit_hash,
        message: row.message,
        author: {
            username: row.committer,
            email: row.email
        },
        date: row.date
    };
}

function toRecipeContent(row) {
    return {
        title: row.title,
        description: row.description,
        thumbnail: row.thumbnail,
        recipe_status: row.recipe_status,
        environment: row.environment,
        ingredients: row.ingredients,
        steps: row.steps
    };
}

function canViewByStatus(ownerId, collaboratorIds, recipeStatus, viewerId) {
    return isRecipeMember(ownerId, collaboratorIds, viewerId) || recipeStatus === 'public';
}

function toPullRequest(row, viewerId = null) {
    const canViewSource = canViewByStatus(row.source_owner_id, row.source_collaborator_ids, row.source_recipe_status, viewerId)
        || row.target_owner_id === viewerId;
    const canViewTarget = canViewByStatus(row.target_owner_id, row.target_collaborator_ids, row.target_recipe_status, viewerId)
        || row.user_id === viewerId;

    return {
        id: row.id,
        target_recipe_id: row.target_recipe_id,
        source_recipe_id: row.source_recipe_id,
        user_id: row.user_id,
        title: row.title,
        content: row.content,
        status: row.status,
        merged_commit_hash: row.merged_commit_hash,
        created_at: row.created_at,
        updated_at: row.updated_at,
        merged_at: row.merged_at,
        closed_at: row.closed_at,
        proposer: {
            user_id: row.user_id,
            username: row.username
        },
        source_title: canViewSource ? row.source_title : null,
        target_title: canViewTarget ? row.target_title : null
    };
}

function toMergeDigest(recipe) {
    const content = {
        description: recipe.description,
        environment: recipe.environment.map(({ key_name, value }) => [key_name, value]),
        ingredients: recipe.ingredients.map(({ name, amount, unit }) => [name, amount, unit]),
        steps: recipe.steps.map(({ body, image_url }) => [body, image_url])
    };
    return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

async function requireRecipePermission(recipeId, viewerId, permission, action) {
    const row = await recipeDb.getRecipeById(recipeId);
    if (!row) {
        throw httpError(404, 'レシピが見つかりません');
    }
    if (!toPermissions(row, viewerId)[permission]) {
        throw httpError(403, `このレシピを${action}する権限がありません`);
    }
    return row;
}

function requireViewableRecipe(recipeId, viewerId) {
    return requireRecipePermission(recipeId, viewerId, 'pull', '閲覧');
}

function requireEditableRecipe(recipeId, userId, action) {
    return requireRecipePermission(recipeId, userId, 'push', action);
}

function requireAdministrableRecipe(recipeId, userId, action) {
    return requireRecipePermission(recipeId, userId, 'admin', action);
}

async function requirePullRequest(prId) {
    const pullRequest = await recipeDb.getPullRequestById(prId);
    if (!pullRequest) {
        throw httpError(404, 'プルリクエストが見つかりません');
    }
    return pullRequest;
}

function toDuplicateNameError(error) {
    return isDuplicateEntry(error)
        ? httpError(409, '同じ名前のレシピを既に持っています。別の名前を付けてください')
        : error;
}

async function saveRecipe(userId, recipe, parentRecipeId, message) {
    try {
        const { commit, recipe: created } = await recipeDb.createRecipe(userId, recipe, parentRecipeId, message);
        return { ok: true, commit, data: toRecipe(created, userId) };
    } catch (error) {
        throw toDuplicateNameError(error);
    }
}

async function createRecipe(ownerId, payload) {
    const recipe = recipeSchema.assert({ ...payload, fork_type: 'original' });
    const message = recipe.commit_message || `レシピ作成: ${recipe.title}`;

    return saveRecipe(ownerId, recipe, null, message);
}

async function createCheckedIssue(userId, recipeId, payload = {}) {
    await requireViewableRecipe(recipeId, userId);

    const input = issueSchema.assert(payload);
    const message = input.commit_message || `Issue 作成: ${input.title}`;
    const { commit, issue } = await recipeDb.createIssue(recipeId, userId, input, message);

    return { ok: true, commit, data: issue };
}

async function forkCheckedRecipe(userId, recipeId, payload = {}) {
    const source = await requireViewableRecipe(recipeId, userId);
    const input = payload ?? {};
    const forkType = forkTypeSchema.assert(input.fork_type);

    const recipe = recipeSchema.assert({
        ...source,
        ...input,
        title: input.title ?? source.title,
        fork_type: forkType
    });

    const kind = recipe.fork_type === 'port' ? '移植' : 'アレンジ';
    const message = recipe.commit_message
        || `レシピを${kind}: ${source.username}/${source.title} → ${recipe.title}`;

    return saveRecipe(userId, recipe, source.recipe_id, message);
}

async function searchRecipesByStars(viewerId = null) {
    const rows = await recipeDb.listRecentRecipes(100);
    const data = rows
        .map((row) => toRecipe(row, viewerId))
        .sort((a, b) => b.stars_count - a.stars_count);
    return { ok: true, data };
}

async function searchRecipesByCurrentUser(userId) {
    const rows = await recipeDb.listRecipesByOwnerId(userId);
    const data = rows.map((row) => toRecipe(row, userId));
    return { ok: true, data };
}

async function searchRecipesSharedWithCurrentUser(userId) {
    const rows = await recipeDb.listRecipesSharedWithUserId(userId);
    const data = rows.map((row) => toRecipe(row, userId));
    return { ok: true, data };
}

function toCollaborator(row) {
    return { user_id: row.user_id, username: row.username, created_at: row.created_at };
}

// メンバー一覧はメンバーにだけ見せる（公開レシピでも、誰と共有しているかは伏せる）
async function listCheckedCollaborators(recipeId, viewerId = null) {
    const recipe = await requireEditableRecipe(recipeId, viewerId, 'メンバーを閲覧');
    const rows = await recipeDb.listCollaborators(recipeId);
    return {
        ok: true,
        data: {
            owner: { user_id: recipe.user_id, username: recipe.username },
            collaborators: rows.map(toCollaborator)
        }
    };
}

async function addCheckedCollaborator(userId, recipeId, payload = {}) {
    const recipe = await requireAdministrableRecipe(recipeId, userId, 'メンバーを追加');
    const { username } = collaboratorSchema.assert(payload ?? {});

    const account = await accountDb.getAccountByUsername(username);
    if (!account) {
        throw httpError(404, `ユーザー「${username}」が見つかりません`);
    }
    if (account.user_id === recipe.user_id) {
        throw httpError(400, 'オーナーは共同編集者に追加できません');
    }

    try {
        const { commit } = await recipeDb.addCollaborator(
            recipeId, account.user_id, userId,
            `共同編集者を追加: ${account.username} → ${recipe.username}/${recipe.title}`
        );
        return { ok: true, commit, data: toCollaborator({ ...account, created_at: new Date().toISOString() }) };
    } catch (error) {
        if (isDuplicateEntry(error)) {
            throw httpError(409, `${account.username} さんは既に共同編集者です`);
        }
        throw error;
    }
}

// オーナーは誰でも外せる。共同編集者は自分で抜けられる
async function removeCheckedCollaborator(userId, recipeId, collaboratorId) {
    const recipe = await requireEditableRecipe(recipeId, userId, 'メンバーを変更');
    if (!toPermissions(recipe, userId).admin && collaboratorId !== userId) {
        throw httpError(403, '他のメンバーを外せるのはオーナーだけです');
    }

    const leaving = collaboratorId === userId;
    const { removed, commit } = await recipeDb.removeCollaborator(
        recipeId, collaboratorId, userId,
        `${leaving ? '共同編集から抜ける' : '共同編集者を外す'}: ${recipe.username}/${recipe.title}`
    );
    if (!removed) {
        throw httpError(404, '共同編集者が見つかりません');
    }
    return { ok: true, commit, data: { user_id: collaboratorId } };
}

async function getCheckedRecipeDetail(recipeId, viewerId = null) {
    const row = await requireViewableRecipe(recipeId, viewerId);
    const starred = viewerId != null && await recipeDb.isRecipeStarred(recipeId, viewerId);
    return { ok: true, data: { ...toRecipe(row, viewerId), starred } };
}

async function getCheckedRecipeCommits(recipeId, viewerId = null) {
    await requireViewableRecipe(recipeId, viewerId);
    const rows = await recipeDb.listCommitsByRecipeId(recipeId, 100);
    return { ok: true, data: rows.map(toCommit) };
}

async function getCheckedRecipeCommit(recipeId, commitId, viewerId = null) {
    await requireViewableRecipe(recipeId, viewerId);

    const row = await recipeDb.getCommitByRecipeId(recipeId, commitId);
    if (!row) {
        throw httpError(404, '変更履歴が見つかりません');
    }

    const snapshot = await recipeDb.getRecipeSnapshot(recipeId, commitId);
    return {
        ok: true,
        data: {
            ...toCommit(row),
            changes: row.changes,
            snapshot: snapshot ? toRecipeContent(snapshot) : null
        }
    };
}

function toRecipeInput(row) {
    return {
        title: row.title,
        description: row.description,
        default_branch: row.default_branch,
        thumbnail: row.thumbnail,
        recipe_status: row.recipe_status,
        fork_type: row.fork_type
    };
}

async function applyCheckedRecipeUpdate(userId, recipeId, existing, input, defaultMessage) {
    const recipe = recipeSchema.assert({
        ...toRecipeInput(existing),
        ...input,
        title: input.title ?? existing.title,
        fork_type: existing.fork_type
    });
    const message = recipe.commit_message || defaultMessage(recipe);

    let commit;
    try {
        ({ commit } = await recipeDb.updateRecipeById(recipeId, userId, recipe, message));
    } catch (error) {
        throw toDuplicateNameError(error);
    }

    const updated = await recipeDb.getRecipeById(recipeId);
    return { ok: true, commit, data: toRecipe(updated, userId) };
}

async function updateCheckedRecipe(userId, recipeId, payload = {}) {
    const existing = await requireEditableRecipe(recipeId, userId, '編集');
    const input = payload ?? {};
    const changesStatus = input.recipe_status !== undefined && input.recipe_status !== existing.recipe_status;
    if (changesStatus && !toPermissions(existing, userId).admin) {
        throw httpError(403, '公開範囲と下書きの切り替えはオーナーだけができます');
    }
    return applyCheckedRecipeUpdate(
        userId, recipeId, existing, input,
        (recipe) => `レシピ更新: ${recipe.title}`
    );
}

async function restoreCheckedRecipe(userId, recipeId, commitId, payload = {}) {
    const existing = await requireEditableRecipe(recipeId, userId, '復元');
    const { commit_message } = commitMessageSchema.assert(payload ?? {});

    const commitRow = await recipeDb.getCommitByRecipeId(recipeId, commitId);
    const snapshot = commitRow ? await recipeDb.getRecipeSnapshot(recipeId, commitId) : null;
    if (!snapshot) {
        throw httpError(404, 'その時点のレシピが見つかりません');
    }

    return applyCheckedRecipeUpdate(
        userId, recipeId, existing,
        {
            title: snapshot.title,
            description: snapshot.description,
            thumbnail: snapshot.thumbnail,
            environment: snapshot.environment,
            ingredients: snapshot.ingredients,
            steps: snapshot.steps,
            commit_message
        },
        (recipe) => `以前の作り方に戻す: ${recipe.title}（${commitId.slice(0, 7)}）`
    );
}

async function deleteCheckedRecipe(userId, recipeId) {
    const existing = await requireAdministrableRecipe(recipeId, userId, '削除');
    const { commit } = await recipeDb.deleteRecipeById(recipeId, userId, `レシピ削除: ${existing.title}`);
    return { ok: true, commit, data: { id: existing.recipe_id } };
}

async function getCheckedRecipeFamily(recipeId, viewerId = null) {
    const { environment, ingredients, steps, latest_commit, ...current } = await requireViewableRecipe(recipeId, viewerId);

    const rowsById = new Map([[current.recipe_id, current]]);
    let root = current;
    while (root.parent_recipe_id != null && !rowsById.has(root.parent_recipe_id)) {
        const parent = await recipeDb.getRecipeRowById(root.parent_recipe_id);
        if (!parent) {
            break;
        }
        rowsById.set(parent.recipe_id, parent);
        root = parent;
    }

    let frontier = [root.recipe_id];
    const expanded = new Set();
    let truncated = false;
    while (frontier.length > 0) {
        if (rowsById.size >= MAX_FAMILY_NODES) {
            truncated = true;
            break;
        }
        frontier.forEach((id) => expanded.add(id));
        const children = await recipeDb.listRecipesByParentIds(frontier);
        children.forEach((child) => rowsById.set(child.recipe_id, child));
        frontier = children
            .map((child) => child.recipe_id)
            .filter((id) => !expanded.has(id));
    }

    const isVisible = (row) => toPermissions(row, viewerId).pull;
    const nearestVisibleAncestorId = (row) => {
        let parentId = row.parent_recipe_id;
        const visited = new Set();
        while (parentId != null && rowsById.has(parentId) && !visited.has(parentId)) {
            visited.add(parentId);
            const parent = rowsById.get(parentId);
            if (isVisible(parent)) {
                return parentId;
            }
            parentId = parent.parent_recipe_id;
        }
        return null;
    };

    const visibleRows = [...rowsById.values()].filter(isVisible);
    const environments = await recipeDb.listEnvironmentByRecipeIds(visibleRows.map((row) => row.recipe_id));
    const environmentByRecipeId = new Map(visibleRows.map((row) => [row.recipe_id, []]));
    environments.forEach(({ recipe_id, key_name, value }) => {
        environmentByRecipeId.get(recipe_id).push({ key_name, value });
    });

    const nodes = visibleRows.map((row) => ({
        ...toRecipe(row, viewerId),
        environment: environmentByRecipeId.get(row.recipe_id),
        tree_parent_id: nearestVisibleAncestorId(row)
    }));

    return { ok: true, data: { current_id: current.recipe_id, nodes, truncated } };
}

async function setCheckedRecipeStar(userId, recipeId, starred) {
    const recipe = await requireViewableRecipe(recipeId, userId);
    const message = `${starred ? 'いいね' : 'いいねを取り消し'}: ${recipe.username}/${recipe.title}`;
    const { commit, ...data } = await recipeDb.setRecipeStar(recipeId, userId, starred, message);
    return { ok: true, commit, data };
}

async function createCheckedPullRequest(userId, recipeId, payload = {}) {
    const source = await requireAdministrableRecipe(recipeId, userId, '提案');

    if (!source.parent_recipe_id) {
        throw httpError(400, 'フォーク元が無いレシピはプルリクエストを作成できません');
    }

    await requireViewableRecipe(source.parent_recipe_id, userId);

    const input = pullRequestSchema.assert(payload ?? {});
    const message = input.commit_message || `プルリクエスト作成: ${input.title}`;
    const { commit, pullRequest } = await recipeDb.createPullRequest(
        recipeId, source.parent_recipe_id, userId, input, message
    );

    return { ok: true, commit, data: toPullRequest(pullRequest, userId) };
}

async function listCheckedPullRequests(recipeId, viewerId = null) {
    await requireViewableRecipe(recipeId, viewerId);
    const rows = await recipeDb.listPullRequestsByTargetRecipeId(recipeId);
    return { ok: true, data: rows.map((row) => toPullRequest(row, viewerId)) };
}

async function listPullRequestsByCurrentUser(userId) {
    const rows = await recipeDb.listPullRequestsByUserId(userId);
    return { ok: true, data: rows.map((row) => toPullRequest(row, userId)) };
}

async function getCheckedPullRequest(prId, viewerId = null) {
    const pullRequest = await requirePullRequest(prId);
    const [target, source] = await Promise.all([
        recipeDb.getRecipeById(pullRequest.target_recipe_id),
        recipeDb.getRecipeById(pullRequest.source_recipe_id)
    ]);

    const isTargetOwner = viewerId != null && target.user_id === viewerId;
    const isProposer = viewerId != null && pullRequest.user_id === viewerId;
    const canView = isTargetOwner || isProposer
        || (toPermissions(target, viewerId).pull && toPermissions(source, viewerId).pull);
    if (!canView) {
        throw httpError(403, 'このプルリクエストを閲覧する権限がありません');
    }

    const isOpen = pullRequest.status === 'open';
    return {
        ok: true,
        data: {
            ...toPullRequest(pullRequest, viewerId),
            before: toRecipeContent(target),
            after: toRecipeContent(source),
            after_digest: toMergeDigest(source),
            permissions: {
                merge: isOpen && isTargetOwner,
                close: isOpen && (isTargetOwner || isProposer)
            }
        }
    };
}

async function mergeCheckedPullRequest(userId, prId, payload = {}) {
    const { commit_message, expected_digest } = mergeSchema.assert(payload ?? {});

    const pullRequest = await requirePullRequest(prId);
    const target = await requireAdministrableRecipe(pullRequest.target_recipe_id, userId, 'マージ');
    if (pullRequest.status !== 'open') {
        throw httpError(409, 'このプルリクエストは既に対応済みです');
    }

    const source = await recipeDb.getRecipeById(pullRequest.source_recipe_id);
    if (expected_digest && expected_digest !== toMergeDigest(source)) {
        throw httpError(409, '提案の内容が更新されています。最新の内容を確認してから取り込んでください');
    }

    const message = commit_message || `プルリクエストをマージ: ${pullRequest.title}`;
    const { commit, pullRequest: merged } = await recipeDb.mergePullRequest(prId, source, target, userId, message);

    return { ok: true, commit, data: toPullRequest(merged, userId) };
}

async function closeCheckedPullRequest(userId, prId, payload = {}) {
    const { commit_message } = commitMessageSchema.assert(payload ?? {});

    const pullRequest = await requirePullRequest(prId);
    if (pullRequest.target_owner_id !== userId && pullRequest.user_id !== userId) {
        throw httpError(403, 'このプルリクエストを見送る権限がありません');
    }

    const message = commit_message || `プルリクエストを見送り: ${pullRequest.title}`;
    const { commit, pullRequest: closed } = await recipeDb.closePullRequest(prId, userId, message);

    return { ok: true, commit, data: toPullRequest(closed, userId) };
}

module.exports = {
    searchRecipesByStars,
    createRecipe,
    forkCheckedRecipe,
    searchRecipesByCurrentUser,
    searchRecipesSharedWithCurrentUser,
    listCheckedCollaborators,
    addCheckedCollaborator,
    removeCheckedCollaborator,
    getCheckedRecipeDetail,
    getCheckedRecipeCommits,
    getCheckedRecipeCommit,
    getCheckedRecipeFamily,
    updateCheckedRecipe,
    restoreCheckedRecipe,
    deleteCheckedRecipe,
    setCheckedRecipeStar,
    createCheckedIssue,
    createCheckedPullRequest,
    listCheckedPullRequests,
    listPullRequestsByCurrentUser,
    getCheckedPullRequest,
    mergeCheckedPullRequest,
    closeCheckedPullRequest
};
