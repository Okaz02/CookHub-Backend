const v = require('valibot');
const { pool } = require('../db/pool');
const recipeDb = require('../db/recipeDb');
const recipeContentDb = require('../db/recipeContentDb');
const accountDb = require('../db/accountDb');
const setupTagDb = require('../db/setupTagDb');
const ingredientDb = require('../db/ingredientDb');
const numbers = require('./recipeNumbers');
const { findFood, searchFoodNames, parseAmountText, formatAmountText } = require('./foodTable');
const { toChangeSections } = require('./recipeChanges');
const {
    MAX_LINES,
    editableAmountsSchema,
    savedRecipeIdSchema,
    createRecipeSchema,
    updateRecipeSchema,
    forkSchema,
    portQuerySchema,
    searchQuerySchema,
    setupTagQuerySchema,
    ingredientQuerySchema,
    pullRequestSchema,
    issueSchema,
    commentSchema,
    collaboratorSchema,
    collaboratorRoleSchema,
    commitMessageSchema,
    mergeSchema,
    ownerRecipesQuerySchema
} = require('../schemas/recipeSchemas');
const { getProfile, searchUsers } = require('./accountService');
const { prefectureOfNetwork } = require('./prefectureOfNetwork');
const { uploadedImageOrNull } = require('../utils/imageUrl');
const { httpError, isDuplicateEntry } = require('../utils/httpError');

const MAX_FAMILY_NODES = 2000;
const MAX_FAMILY_NODES_IN_DETAIL = 500;
const LIST_LIMIT = 100;
const MAX_RECIPES_PER_ACCOUNT = 1000;
const MAX_COLLABORATORS = 100;

function isMember(ownerId, collaboratorIds, viewerId) {
    return viewerId != null && (ownerId === viewerId || (collaboratorIds ?? []).includes(viewerId));
}

function canView(ownerId, collaboratorIds, isPublic, viewerId) {
    return Boolean(isPublic) || isMember(ownerId, collaboratorIds, viewerId);
}

// push = edit, pull = view, admin = delete / change visibility / manage members.
// Viewers are members who can only pull. member tells them apart from other readers of a public recipe.
function toPermissions(row, viewerId) {
    const member = isMember(row.user_id, row.collaborator_ids, viewerId);
    return {
        admin: viewerId != null && row.user_id === viewerId,
        push: isMember(row.user_id, row.editor_ids, viewerId),
        pull: member || Boolean(row.is_public),
        member
    };
}

// Recipes the viewer cannot see answer 404, so private recipes look the same as missing ones.
async function requireVisibleRow(recipeId, viewerId) {
    const row = await recipeDb.getRecipeRow(recipeId);
    if (!row || !toPermissions(row, viewerId).pull) {
        throw httpError(404, 'レシピが見つかりません');
    }
    return row;
}

async function requireMember(recipeId, viewerId, action) {
    const row = await requireVisibleRow(recipeId, viewerId);
    if (!isMember(row.user_id, row.collaborator_ids, viewerId)) {
        throw httpError(403, `このレシピを${action}する権限がありません`);
    }
    return row;
}

function canViewParent(row, viewerId) {
    return row.parent_public_id != null
        && canView(row.parent_owner_id, row.parent_collaborator_ids, row.parent_is_public, viewerId);
}

const FORK_MESSAGE_PREFIX = '元のレシピ: 「';

function withoutHiddenParent(message, parentIsVisible) {
    return !parentIsVisible && message?.startsWith(FORK_MESSAGE_PREFIX) ? 'アレンジを作成' : message;
}

function toOwner(row) {
    return { user_id: row.user_id, username: row.username, avatar_url: uploadedImageOrNull(row.avatar_url) };
}

function toRecipe(row, viewerId = null) {
    const parentIsVisible = canViewParent(row, viewerId);
    return {
        id: row.public_id,
        title: row.title,
        description: row.description,
        thumbnail: uploadedImageOrNull(row.thumbnail),
        servings: row.servings,
        visibility: row.visibility,
        owner: toOwner(row),
        permissions: toPermissions(row, viewerId),
        is_fork: row.parent_recipe_id != null,
        parent_recipe_id: parentIsVisible ? row.parent_public_id : null,
        stars_count: Number(row.stars_count),
        changes_count: Number(row.changes_count ?? 0),
        arrangements_count: Number(row.arrangements_count ?? 0),
        last_change: withoutHiddenParent(row.last_change ?? null, parentIsVisible),
        created_at: row.created_at,
        updated_at: row.updated_at
    };
}

function toRecipeList(rows, viewerId) {
    return { ok: true, data: rows.map((row) => toRecipe(row, viewerId)) };
}

function toCommit(row, parentIsVisible) {
    return {
        sha: row.commit_hash,
        message: withoutHiddenParent(row.message, parentIsVisible),
        author: { username: row.committer },
        date: row.date
    };
}

function sameSet(a, b) {
    return a.length === b.length && a.every((item) => b.includes(item));
}

// A fork that changes servings or tools is labelled a "port"; anything else is an arrangement.
function toVariant(row, setup, parentRow, parentSetup) {
    if (row.parent_recipe_id == null) {
        return 'original';
    }
    if (!parentRow) {
        return 'arrange';
    }
    const changed = row.servings !== parentRow.servings
        || !sameSet(setup.tools, parentSetup.tools);
    return changed ? 'port' : 'arrange';
}

const NO_SETUP = { tools: [] };

async function requireRecipe(recipeId, viewerId, permission, action) {
    const row = await requireVisibleRow(recipeId, viewerId);
    if (!toPermissions(row, viewerId)[permission]) {
        throw httpError(403, `このレシピを${action}する権限がありません`);
    }
    return row;
}

const requireViewable = (recipeId, viewerId) => requireRecipe(recipeId, viewerId, 'pull', '閲覧');
const requireEditable = (recipeId, userId, action) => requireRecipe(recipeId, userId, 'push', action);
const requireAdmin = (recipeId, userId, action) => requireRecipe(recipeId, userId, 'admin', action);

const PULL_REQUEST_NOT_FOUND = 'プルリクエストが見つかりません';

async function requirePullRequest(prId) {
    const pullRequest = await recipeDb.getPullRequest(prId);
    if (!pullRequest) {
        throw httpError(404, PULL_REQUEST_NOT_FOUND);
    }
    return pullRequest;
}

async function getRecipeDetail(recipeId, viewerId = null) {
    const detail = await recipeDb.getRecipeDetail(recipeId);
    if (!detail) {
        throw httpError(404, 'レシピが見つかりません');
    }
    const visibleParent = canViewParent(detail, viewerId) ? await recipeDb.getRecipeRow(detail.parent_recipe_id) : null;
    const parentSetup = visibleParent
        ? (await recipeContentDb.listToolsByRecipeIds([visibleParent.recipe_id])).get(visibleParent.recipe_id)
        : NO_SETUP;
    const starred = viewerId != null && await recipeDb.isRecipeStarred(recipeId, viewerId);

    return {
        ...toRecipe(detail, viewerId),
        tools: detail.tools,
        ingredients: numbers.describeIngredients(detail.ingredients),
        nutrition: numbers.nutritionFor(detail),
        steps: detail.steps,
        variant: toVariant(detail, detail, visibleParent, parentSetup),
        parent: visibleParent
            ? { id: visibleParent.public_id, title: visibleParent.title, owner: toOwner(visibleParent) }
            : null,
        latest_commit: detail.latest_commit ? toCommit(detail.latest_commit, visibleParent !== null) : null,
        starred
    };
}

const RECENT_COMMITS_COUNT = 5;

function hasSameSetup(left, right) {
    return left.servings === right.servings && sameSet(left.tools, right.tools);
}

// The most liked version of each other serving size, fewest servings first.
function mostLikedPerOtherServings(nodes, current) {
    const bestByServings = new Map();
    nodes.forEach((node) => {
        if (node.id === current.id || node.servings == null || node.servings === current.servings) {
            return;
        }
        const bestSoFar = bestByServings.get(node.servings);
        if (!bestSoFar || node.stars_count > bestSoFar.stars_count) {
            bestByServings.set(node.servings, node);
        }
    });
    return [...bestByServings.values()].sort((a, b) => a.servings - b.servings);
}

// Everything the recipe screen shows, so it needs a single request.
async function getCheckedRecipeDetail(recipeId, viewerId = null) {
    const current = await requireViewable(recipeId, viewerId);
    const [detail, family, pullRequestRows, openPullRequestsCount, commitRows] = await Promise.all([
        getRecipeDetail(recipeId, viewerId),
        buildVisibleFamily(current, viewerId, MAX_FAMILY_NODES_IN_DETAIL),
        recipeDb.listPullRequestsByTarget(recipeId),
        recipeDb.countOpenPullRequests(recipeId),
        recipeContentDb.listCommits(recipeId, LIST_LIMIT),
        viewerId != null && recipeDb.recordRecipeView(viewerId, recipeId)
    ]);
    const pullRequests = await withProposerStats(pullRequestRows.map((row) => toPullRequest(row, viewerId)));
    const arrangements = family.nodes.filter((node) => node.tree_parent_id === detail.id);

    return {
        ok: true,
        data: {
            ...detail,
            arrangements,
            other_setup_recipes: family.nodes.filter((node) => (
                node.id !== detail.id && node.tree_parent_id !== detail.id && !hasSameSetup(node, detail)
            )),
            serving_variants: mostLikedPerOtherServings(family.nodes, detail),
            pull_requests: pullRequests,
            open_pull_requests_count: openPullRequestsCount,
            recent_commits: commitRows.slice(0, RECENT_COMMITS_COUNT).map((row) => toCommit(row, canViewParent(current, viewerId))),
            commits_count: commitRows.length
        }
    };
}

async function getCheckedEditableRecipe(recipeId, userId) {
    const existing = await requireEditable(recipeId, userId, '編集');
    const content = await recipeContentDb.readContent(pool, recipeId);
    return {
        ok: true,
        data: {
            id: existing.public_id,
            title: content.title,
            description: content.description ?? '',
            thumbnail: content.thumbnail,
            servings: content.servings,
            tools: content.tools,
            ingredients: content.ingredients.map((ingredient) => ({
                id: ingredient.id,
                name: ingredient.name,
                amount: formatAmountText(ingredient),
                registered: findFood(ingredient.name)?.exact ?? false
            })),
            steps: content.steps,
            visibility: existing.user_id === userId ? existing.visibility : null,
            commit_message: ''
        }
    };
}

function fromEditable(editable) {
    const { ingredients, steps, visibility, ...recipe } = v.parse(editableAmountsSchema, editable);
    return {
        ...recipe,
        visibility: visibility ?? undefined,
        ingredients: ingredients
            ?.filter((ingredient) => String(ingredient?.name ?? '').trim())
            .map(({ id, name, amount }) => ({ id, name, ...parseAmountText(amount) })),
        steps: Array.isArray(steps) ? steps.filter((step) => String(step?.body ?? '').trim()) : steps
    };
}

async function saveRecipe(userId, payload = {}) {
    const { id, ...editable } = payload ?? {};
    const publicId = v.parse(savedRecipeIdSchema, id);
    if (publicId === null) {
        return createRecipe(userId, fromEditable(editable));
    }
    const recipeId = await recipeDb.getRecipeIdByPublicId(publicId);
    if (recipeId == null) {
        throw httpError(404, 'レシピが見つかりません');
    }
    return updateCheckedRecipe(userId, recipeId, fromEditable(editable));
}

async function requireRoomForRecipe(ownerId) {
    if (await recipeDb.countRecipesByOwner(ownerId) >= MAX_RECIPES_PER_ACCOUNT) {
        throw httpError(409, `レシピは${MAX_RECIPES_PER_ACCOUNT}件まで登録できます`);
    }
}

async function createRecipe(ownerId, payload) {
    const { commit_message, ...recipe } = v.parse(createRecipeSchema, payload ?? {});
    await requireRoomForRecipe(ownerId);
    const { recipeId, commit } = await recipeDb.createRecipe(
        ownerId, recipe, commit_message || `レシピを作成: ${recipe.title}`, commit_message || null
    );
    await setupTagDb.registerSetupTags(recipe);
    return { ok: true, commit, data: await getRecipeDetail(recipeId, ownerId) };
}

function portNote(from, to, grams) {
    const people = from && to && from !== to ? `${from}人分から${to}人分に換算` : null;
    return [people, grams ? '分量をgにそろえた' : null].filter(Boolean).join('、');
}

async function forkCheckedRecipe(userId, recipeId, payload = {}) {
    const parent = await requireViewable(recipeId, userId);
    const input = v.parse(forkSchema, payload ?? {});
    await requireRoomForRecipe(userId);
    const visibility = parent.visibility === 'private' ? 'private' : input.visibility;

    let port = {};
    if (input.servings != null || input.grams) {
        const ported = numbers.portContent(await recipeContentDb.readContent(pool, parent.recipe_id), input);
        port = { servings: ported.servings, ingredients: ported.ingredients };
    }
    const note = portNote(parent.servings, port.servings, input.grams);
    const { recipeId: forkId, commit } = await recipeDb.forkRecipe(
        userId, parent.recipe_id, { title: input.title, visibility, ...port },
        `${FORK_MESSAGE_PREFIX}${parent.title}」（${parent.username}さん）${note ? `を${note}` : ''}`
    );
    return { ok: true, commit, data: await getRecipeDetail(forkId, userId) };
}

// What a port would look like, without making it.
async function previewCheckedPort(recipeId, query, viewerId = null) {
    await requireViewable(recipeId, viewerId);
    const options = v.parse(portQuerySchema, query ?? {});
    const content = await recipeContentDb.readContent(pool, recipeId);
    const ported = numbers.portContent(content, options);
    return {
        ok: true,
        data: {
            servings: ported.servings,
            ratio: ported.ratio,
            ingredients: numbers.describeIngredients(ported.ingredients),
            nutrition: numbers.nutritionFor({ ...content, ...ported })
        }
    };
}

async function applyUpdate(userId, recipeId, existing, payload, defaultMessage, eventKind = 'update') {
    const { commit_message, ...recipe } = v.parse(updateRecipeSchema, {
        title: existing.title,
        description: existing.description,
        thumbnail: uploadedImageOrNull(existing.thumbnail),
        servings: existing.servings,
        ...payload
    });
    const changes = Object.fromEntries(Object.entries(recipe).filter(([key, value]) => value !== existing[key]));
    // Only a message the editor wrote goes to the feed; the generated one would just repeat the card.
    const { commit } = await recipeDb.updateRecipe(
        recipeId, userId, changes, commit_message || defaultMessage(recipe), eventKind, commit_message || null
    );
    await setupTagDb.registerSetupTags(recipe);
    return { ok: true, commit, data: await getRecipeDetail(recipeId, userId) };
}

async function withoutStoredExternalImages(recipeId, payload) {
    const stored = await recipeContentDb.listExternalImages(pool, recipeId);
    const urls = new Set([stored.thumbnail, ...stored.steps.map((step) => step.image_url)]);
    const keep = (url) => (urls.has(url) ? null : url);
    return {
        ...payload,
        ...(payload.thumbnail != null && { thumbnail: keep(payload.thumbnail) }),
        ...(Array.isArray(payload.steps) && { steps: payload.steps.map((step) => ({ ...step, image_url: keep(step.image_url) })) })
    };
}

async function updateCheckedRecipe(userId, recipeId, payload = {}) {
    const existing = await requireEditable(recipeId, userId, '編集');
    const input = payload ?? {};
    if (input.visibility !== undefined && input.visibility !== existing.visibility && existing.user_id !== userId) {
        throw httpError(403, '公開・非公開の切り替えはオーナーだけができます');
    }
    if (input.visibility === 'public' && existing.visibility === 'private'
        && await recipeDb.descendsFromPrivateRecipeOfOthers(recipeId, userId)) {
        throw httpError(403, '元のレシピが非公開のあいだは公開にできません');
    }
    const kept = await withoutStoredExternalImages(recipeId, input);
    return applyUpdate(userId, recipeId, existing, kept, (recipe) => `レシピを更新: ${recipe.title}`);
}

async function restoreCheckedRecipe(userId, recipeId, commitId, payload = {}) {
    const existing = await requireEditable(recipeId, userId, '復元');
    const { commit_message } = v.parse(commitMessageSchema, payload ?? {});

    const commitRow = await recipeContentDb.getCommit(recipeId, commitId);
    const snapshot = commitRow ? await recipeContentDb.readContent(pool, recipeId, commitId) : null;
    if (!snapshot) {
        throw httpError(404, 'その時点のレシピが見つかりません');
    }
    const { title, description, thumbnail, servings, tools, ingredients, steps } = snapshot;

    return applyUpdate(
        userId, recipeId, existing,
        { title, description, thumbnail, servings, tools, ingredients, steps, commit_message },
        (recipe) => `以前の作り方に戻す: ${recipe.title}（${commitId.slice(0, 7)}）`,
        'restore'
    );
}

async function deleteCheckedRecipe(userId, recipeId) {
    const existing = await requireAdmin(recipeId, userId, '削除');
    const { commit } = await recipeDb.deleteRecipe(recipeId, userId, `レシピを削除: ${existing.title}`);
    return { ok: true, commit, data: { id: existing.public_id } };
}

async function listPopularRecipes(viewerId = null) {
    return toRecipeList(await recipeDb.listPopularRecipes(LIST_LIMIT), viewerId);
}

// Recipes matching the keyword and setup, and users matching the keyword, in one request.
async function searchRecipes(query, viewerId = null) {
    const { q, tools, servings, limit } = v.parse(searchQuerySchema, query ?? {});
    const [recipeRows, userSearch] = await Promise.all([
        recipeDb.searchRecipes({ q, tools, servings: servings ?? null }, viewerId, limit),
        q ? searchUsers({ q }) : { data: [] }
    ]);
    return {
        ok: true,
        data: {
            recipes: recipeRows.map((row) => toRecipe(row, viewerId)),
            users: userSearch.data
        }
    };
}

async function listSetupTags(query) {
    const { q, limit } = v.parse(setupTagQuerySchema, query ?? {});
    return { ok: true, data: await setupTagDb.listSetupTags(q, limit) };
}

async function listIngredients(query) {
    const { q, limit } = v.parse(ingredientQuerySchema, query ?? {});
    const used = await ingredientDb.listUsedNames(q, limit);
    const counts = new Map(used.map((item) => [item.name, item.count]));
    const names = [...new Set([...searchFoodNames(q), ...used.map((item) => item.name)])];
    const data = names
        .map((name) => ({ name, registered: findFood(name)?.exact === true, count: counts.get(name) ?? 0 }))
        .sort((a, b) => (b.name === q) - (a.name === q) || b.count - a.count || b.registered - a.registered)
        .slice(0, limit);
    return { ok: true, data };
}

const ACTIVE_DAYS = 30;

async function listActiveRecipes(viewerId = null) {
    return toRecipeList(await recipeDb.listActiveRecipes(ACTIVE_DAYS, LIST_LIMIT), viewerId);
}

function toEvent(row, viewerId) {
    const parentIsVisible = canViewParent(row, viewerId);
    return {
        id: row.id,
        kind: row.kind,
        message: withoutHiddenParent(row.message, parentIsVisible),
        feed_note: withoutHiddenParent(row.feed_note ?? null, parentIsVisible),
        commit: row.commit_hash,
        created_at: row.created_at,
        actor: { user_id: row.user_id, username: row.username, avatar_url: uploadedImageOrNull(row.avatar_url) },
        recipe: { id: row.public_id, title: row.title, thumbnail: uploadedImageOrNull(row.thumbnail) }
    };
}

async function listFeed(userId) {
    const rows = await recipeDb.listFeed(userId, LIST_LIMIT);
    return { ok: true, data: rows.map((row) => toEvent(row, userId)) };
}

const LONG_AGO_DAYS = 30;
const SUGGESTIONS_PER_KIND = 3;
const LOCAL_SUGGESTIONS = 2 * SUGGESTIONS_PER_KIND;

function shuffled(items) {
    return items
        .map((item) => ({ item, position: Math.random() }))
        .sort((a, b) => a.position - b.position)
        .map(({ item }) => item);
}

async function pickArrangeSuggestions(viewerId, ip) {
    const prefecture = prefectureOfNetwork(ip);
    const seenLongAgo = viewerId != null
        ? await recipeDb.pickRecipesSeenLongAgo(viewerId, LONG_AGO_DAYS, SUGGESTIONS_PER_KIND)
        : [];
    const pickedIds = seenLongAgo.map((row) => row.recipe_id);
    const nearby = prefecture
        ? await recipeDb.pickLocalRecipes({ prefecture, exceptRecipeIds: pickedIds }, SUGGESTIONS_PER_KIND)
        : [];
    pickedIds.push(...nearby.map((row) => row.recipe_id));
    const nationwide = await recipeDb.pickLocalRecipes({ exceptRecipeIds: pickedIds }, LOCAL_SUGGESTIONS - nearby.length);
    pickedIds.push(...nationwide.map((row) => row.recipe_id));

    const [recipeRows, latestArrangements] = await Promise.all([
        recipeDb.listRecipesByIds(pickedIds),
        viewerId != null ? recipeDb.listLatestArrangements(viewerId, pickedIds) : new Map()
    ]);
    const recipeRowById = new Map(recipeRows.map((row) => [row.recipe_id, row]));
    const suggestions = [
        ...seenLongAgo.map((row) => ({ ...row, reason: 'seen_long_ago' })),
        ...nearby.map((row) => ({ ...row, reason: 'nearby' })),
        ...nationwide.map((row) => ({ ...row, reason: 'nationwide' }))
    ];
    return shuffled(suggestions)
        .filter((suggestion) => recipeRowById.has(suggestion.recipe_id))
        .map((suggestion) => ({
            recipe: toRecipe(recipeRowById.get(suggestion.recipe_id), viewerId),
            reason: suggestion.reason,
            prefecture: suggestion.prefecture ?? null,
            last_viewed_at: suggestion.last_viewed_at ?? null,
            latest_arrangement: latestArrangements.get(suggestion.recipe_id) ?? null
        }));
}

// Everything the home screen shows, so it needs a single request. Signed-out viewers get no feed.
async function getHomeSections(viewerId = null, ip = null) {
    const [arrangeSuggestions, feedRows, activeRows, popularRows] = await Promise.all([
        pickArrangeSuggestions(viewerId, ip),
        viewerId != null ? recipeDb.listFeed(viewerId, LIST_LIMIT) : [],
        recipeDb.listActiveRecipes(ACTIVE_DAYS, LIST_LIMIT),
        recipeDb.listPopularRecipes(LIST_LIMIT)
    ]);
    return {
        ok: true,
        data: {
            arrange_suggestions: arrangeSuggestions,
            feed_events: feedRows.map((row) => toEvent(row, viewerId)),
            active_recipes: activeRows.map((row) => toRecipe(row, viewerId)),
            popular_recipes: popularRows.map((row) => toRecipe(row, viewerId))
        }
    };
}

async function requireActiveAccount(username) {
    const account = await accountDb.getAccountByUsername(username);
    if (!account || !account.is_active) {
        throw httpError(404, 'ユーザーが見つかりません');
    }
    return account;
}

async function listRecipesOfUser(username, viewerId = null, query = {}) {
    const { sort } = v.parse(ownerRecipesQuerySchema, query ?? {});
    const account = await requireActiveAccount(username);
    const recipes = (await recipeDb.listRecipesByOwner(account.user_id, viewerId)).map((row) => toRecipe(row, viewerId));
    if (sort === 'stars') {
        recipes.sort((a, b) => b.stars_count - a.stars_count);
    }
    return { ok: true, data: recipes };
}

// The owner's recipes the viewer can see, split the way profile screens show them.
async function listRecipesByKind(ownerId, viewerId) {
    const recipes = (await recipeDb.listRecipesByOwner(ownerId, viewerId)).map((row) => toRecipe(row, viewerId));
    return {
        original_recipes: recipes.filter((recipe) => !recipe.is_fork),
        arrangements: recipes.filter((recipe) => recipe.is_fork)
    };
}

// A user's page: the profile and their recipes, so it needs a single request.
async function getUserPage(username, viewerId = null) {
    const { data: profile } = await getProfile(username, viewerId);
    return { ok: true, data: { ...profile, ...await listRecipesByKind(profile.user_id, viewerId) } };
}

// Your own page: the same as getUserPage plus the proposals you received and sent.
async function getOwnPage(userId) {
    const account = await accountDb.getAccountById(userId);
    const [page, receivedRows, sentRows] = await Promise.all([
        getUserPage(account.username, userId),
        recipeDb.listPullRequestsReceived(userId),
        recipeDb.listPullRequestsByUser(userId)
    ]);
    return {
        ok: true,
        data: {
            ...page.data,
            received_pull_requests: await withProposerStats(receivedRows.map((row) => toPullRequest(row, userId))),
            sent_pull_requests: sentRows.map((row) => toPullRequest(row, userId))
        }
    };
}

// Your recipes grouped the way the post tab shows them: public, private, and others' recipes you co-edit.
async function listMyRecipes(userId) {
    const [ownRows, sharedRows] = await Promise.all([
        recipeDb.listRecipesByOwner(userId, userId),
        recipeDb.listRecipesSharedWith(userId)
    ]);
    const ownRecipes = ownRows.map((row) => toRecipe(row, userId));
    return {
        ok: true,
        data: {
            public_recipes: ownRecipes.filter((recipe) => recipe.visibility === 'public'),
            private_recipes: ownRecipes.filter((recipe) => recipe.visibility === 'private'),
            shared_recipes: sharedRows.map((row) => toRecipe(row, userId))
        }
    };
}

async function listSharedRecipes(userId) {
    return toRecipeList(await recipeDb.listRecipesSharedWith(userId), userId);
}

function toCollaborator(row) {
    return {
        user_id: row.user_id,
        username: row.username,
        avatar_url: uploadedImageOrNull(row.avatar_url),
        role: row.role,
        created_at: row.created_at
    };
}

// Members are listed only to members, even for public recipes.
async function listCheckedCollaborators(recipeId, viewerId = null) {
    const recipe = await requireMember(recipeId, viewerId, 'メンバーを閲覧');
    const rows = await recipeDb.listCollaborators(recipeId);
    return { ok: true, data: { owner: toOwner(recipe), collaborators: rows.map(toCollaborator) } };
}

async function addCheckedCollaborator(userId, recipeId, payload = {}) {
    const recipe = await requireAdmin(recipeId, userId, 'メンバーを追加');
    const { username, role } = v.parse(collaboratorSchema, payload ?? {});

    const account = await accountDb.getAccountByUsername(username);
    if (!account || !account.is_active) {
        throw httpError(404, `ユーザー「${username}」が見つかりません`);
    }
    if (account.user_id === recipe.user_id) {
        throw httpError(400, 'オーナーは共同編集者に追加できません');
    }
    if (await recipeDb.countCollaborators(recipeId) >= MAX_COLLABORATORS) {
        throw httpError(409, `メンバーは${MAX_COLLABORATORS}人まで追加できます`);
    }

    try {
        await recipeDb.addCollaborator(recipeId, account.user_id, role);
    } catch (error) {
        if (isDuplicateEntry(error)) {
            throw httpError(409, `${account.username} さんは既にメンバーです`);
        }
        throw error;
    }
    return { ok: true, data: toCollaborator({ ...account, role, created_at: new Date().toISOString() }) };
}

async function setCheckedCollaboratorRole(userId, recipeId, collaboratorId, payload = {}) {
    await requireAdmin(recipeId, userId, 'メンバーを変更');
    const { role } = v.parse(collaboratorRoleSchema, payload ?? {});
    if (!await recipeDb.setCollaboratorRole(recipeId, collaboratorId, role)) {
        throw httpError(404, 'メンバーが見つかりません');
    }
    return { ok: true, data: { user_id: collaboratorId, role } };
}

// The owner can remove anyone; members can remove themselves.
async function removeCheckedCollaborator(userId, recipeId, collaboratorId) {
    const recipe = await requireMember(recipeId, userId, 'メンバーを変更');
    if (recipe.user_id !== userId && collaboratorId !== userId) {
        throw httpError(403, '他のメンバーを外せるのはオーナーだけです');
    }
    if (!await recipeDb.removeCollaborator(recipeId, collaboratorId)) {
        throw httpError(404, '共同編集者が見つかりません');
    }
    return { ok: true, data: { user_id: collaboratorId } };
}

async function getCheckedRecipeCommits(recipeId, viewerId = null) {
    const current = await requireViewable(recipeId, viewerId);
    const rows = await recipeContentDb.listCommits(recipeId, LIST_LIMIT);
    return { ok: true, data: rows.map((row) => toCommit(row, canViewParent(current, viewerId))) };
}

async function getCheckedRecipeCommit(recipeId, commitId, viewerId = null) {
    const current = await requireViewable(recipeId, viewerId);
    const row = await recipeContentDb.getCommit(recipeId, commitId);
    if (!row) {
        throw httpError(404, '変更履歴が見つかりません');
    }
    const snapshot = await recipeContentDb.readContent(pool, recipeId, commitId);
    return {
        ok: true,
        data: {
            ...toCommit(row, canViewParent(current, viewerId)),
            changes: toChangeSections(row.changes),
            snapshot,
            nutrition: numbers.nutritionFor(snapshot),
            // Lets the screen decide on the restore button without loading the recipe again.
            permissions: toPermissions(current, viewerId)
        }
    };
}

// Family members the viewer can see, each linked to its nearest visible ancestor.
async function buildVisibleFamily(current, viewerId, maxNodes) {
    const { recipeIds, truncated } = await recipeDb.listFamilyIds(current.recipe_id, maxNodes);
    const [rows, toolsById] = await Promise.all([
        recipeDb.listRecipesByIds(recipeIds),
        recipeContentDb.listToolsByRecipeIds(recipeIds)
    ]);
    const rowsById = new Map(rows.map((row) => [row.recipe_id, row]));

    const isVisible = (row) => toPermissions(row, viewerId).pull;
    const nearestVisibleAncestorId = (row) => {
        const visited = new Set();
        let parentId = row.parent_recipe_id;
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

    const nodes = [...rowsById.values()].filter(isVisible).map((row) => {
        const parentRow = rowsById.get(row.parent_recipe_id);
        const parent = parentRow && isVisible(parentRow) ? parentRow : null;
        const setup = toolsById.get(row.recipe_id);
        return {
            ...toRecipe(row, viewerId),
            ...setup,
            variant: toVariant(row, setup, parent, parent ? toolsById.get(parent.recipe_id) : NO_SETUP),
            tree_parent_id: rowsById.get(nearestVisibleAncestorId(row))?.public_id ?? null
        };
    });

    return { nodes, truncated };
}

async function getCheckedRecipeFamily(recipeId, viewerId = null) {
    const current = await requireViewable(recipeId, viewerId);
    const { nodes, truncated } = await buildVisibleFamily(current, viewerId, MAX_FAMILY_NODES);
    return { ok: true, data: { current_id: current.public_id, nodes, truncated } };
}

async function setCheckedRecipeStar(userId, recipeId, starred) {
    await requireViewable(recipeId, userId);
    return { ok: true, data: await recipeDb.setRecipeStar(recipeId, userId, starred) };
}

function canViewProposedRecipe(row, viewerId) {
    return canView(row.source_owner_id, row.source_collaborator_ids, row.source_is_public, viewerId)
        || (row.status === 'open' && viewerId != null && row.target_owner_id === viewerId);
}

function toPullRequest(row, viewerId = null) {
    const canViewSource = canViewProposedRecipe(row, viewerId);
    const canViewTarget = canView(row.target_owner_id, row.target_collaborator_ids, row.target_is_public, viewerId);

    return {
        id: row.id,
        target_recipe_id: row.target_public_id,
        source_recipe_id: canViewSource ? row.source_public_id : null,
        title: row.title,
        content: row.content,
        status: row.status,
        merged_commit_hash: row.merged_commit_hash,
        created_at: row.created_at,
        updated_at: row.updated_at,
        merged_at: row.merged_at,
        closed_at: row.closed_at,
        proposer: { user_id: row.user_id, username: row.username, avatar_url: uploadedImageOrNull(row.avatar_url) },
        source_title: canViewSource ? row.source_title : null,
        target_title: canViewTarget ? row.target_title : null
    };
}

async function withProposerStats(pullRequests) {
    const ids = [...new Set(pullRequests.map((pr) => pr.proposer.user_id))];
    const stats = await accountDb.listAccountStats(ids);
    return pullRequests.map((pr) => ({ ...pr, proposer: { ...pr.proposer, stats: stats.get(pr.proposer.user_id) } }));
}

async function readProposedVersion(source, target) {
    const [commit] = await recipeContentDb.listCommits(source.recipe_id, 1);
    const head = commit?.commit_hash ?? null;
    const changes = await recipeContentDb.readForkChanges(pool, {
        forkRecipeId: source.recipe_id,
        parentRecipeId: target.recipe_id,
        baseCommit: source.base_commit,
        headCommit: head ?? 'HEAD'
    });
    return { head, changes };
}

async function createCheckedPullRequest(userId, recipeId, payload = {}) {
    const source = await requireAdmin(recipeId, userId, '提案');
    if (!source.parent_recipe_id) {
        throw httpError(400, 'アレンジではないレシピは提案できません');
    }
    const parent = await recipeDb.getRecipeRow(source.parent_recipe_id);
    if (!parent || !toPermissions(parent, userId).pull) {
        throw httpError(403, '元のレシピが非公開か削除されているため提案できません');
    }

    if (!source.base_commit || !recipeContentDb.hasChanges((await readProposedVersion(source, parent)).changes)) {
        throw httpError(400, '元のレシピから変えたところがありません');
    }

    const input = v.parse(pullRequestSchema, payload ?? {});
    const pullRequest = await recipeDb.createPullRequest(recipeId, source.parent_recipe_id, userId, input);
    return { ok: true, data: toPullRequest(pullRequest, userId) };
}

async function listCheckedPullRequests(recipeId, viewerId = null) {
    await requireViewable(recipeId, viewerId);
    const rows = await recipeDb.listPullRequestsByTarget(recipeId);
    return { ok: true, data: await withProposerStats(rows.map((row) => toPullRequest(row, viewerId))) };
}

async function listPullRequestsByCurrentUser(userId) {
    const rows = await recipeDb.listPullRequestsByUser(userId);
    return { ok: true, data: rows.map((row) => toPullRequest(row, userId)) };
}

async function listPullRequestsReceived(userId) {
    const rows = await recipeDb.listPullRequestsReceived(userId);
    return { ok: true, data: await withProposerStats(rows.map((row) => toPullRequest(row, userId))) };
}

// The target's owner and the proposer always see a proposal; others need to see both recipes.
async function requireViewablePullRequest(prId, viewerId) {
    const pullRequest = await requirePullRequest(prId);
    const [target, source] = await Promise.all([
        recipeDb.getRecipeRow(pullRequest.target_recipe_id),
        recipeDb.getRecipeRow(pullRequest.source_recipe_id)
    ]);
    const isTargetOwner = viewerId != null && target.user_id === viewerId;
    const isProposer = viewerId != null && pullRequest.user_id === viewerId;
    if (!isTargetOwner && !isProposer && !(toPermissions(target, viewerId).pull && toPermissions(source, viewerId).pull)) {
        throw httpError(404, PULL_REQUEST_NOT_FOUND);
    }
    return { pullRequest, target, source, isTargetOwner, isProposer };
}

async function getCheckedPullRequest(prId, viewerId = null) {
    const { pullRequest, target, source, isTargetOwner, isProposer } = await requireViewablePullRequest(prId, viewerId);

    const isOpen = pullRequest.status === 'open';
    const [before, { head, changes }, thread] = await Promise.all([
        toPermissions(target, viewerId).pull ? recipeContentDb.readContent(pool, target.recipe_id) : null,
        isOpen ? readProposedVersion(source, target) : { head: null, changes: null },
        buildProposalThread(pullRequest, source, viewerId)
    ]);
    const [proposal] = await withProposerStats([toPullRequest(pullRequest, viewerId)]);

    return {
        ok: true,
        data: {
            ...proposal,
            before,
            changes: toChangeSections(changes),
            nutrition: numbers.proposalNumbers(before, changes),
            source_head: head,
            thread,
            permissions: {
                merge: isOpen && isTargetOwner,
                close: isOpen && (isTargetOwner || isProposer),
                comment: viewerId != null
            }
        }
    };
}

function toComment(row) {
    return {
        id: row.id,
        body: row.body,
        created_at: row.created_at,
        author: { user_id: row.user_id, username: row.username, avatar_url: uploadedImageOrNull(row.avatar_url) }
    };
}

// Comments, and the proposer's edits to the arrangement since the proposal was sent, in time order,
// so "change this part" and the change that answered it read as one conversation.
async function buildProposalThread(pullRequest, source, viewerId) {
    const [commentRows, commitRows] = await Promise.all([
        recipeDb.listComments(pullRequest.id),
        recipeContentDb.listCommits(source.recipe_id, LIST_LIMIT)
    ]);
    const sentAt = new Date(pullRequest.created_at).getTime();
    const visibleUntil = canViewProposedRecipe(pullRequest, viewerId)
        ? Infinity
        : new Date(pullRequest.merged_at ?? pullRequest.closed_at).getTime();
    const entries = [
        ...commentRows.map((row) => ({ kind: 'comment', occurred_at: row.created_at, comment: toComment(row) })),
        ...commitRows
            .filter((row) => new Date(row.date).getTime() > sentAt && new Date(row.date).getTime() <= visibleUntil)
            .map((row) => ({ kind: 'update', occurred_at: row.date, commit: toCommit(row, canViewParent(source, viewerId)) }))
    ];
    return entries.sort((a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime());
}

async function listCheckedComments(prId, viewerId = null) {
    const { pullRequest, source } = await requireViewablePullRequest(prId, viewerId);
    return { ok: true, data: await buildProposalThread(pullRequest, source, viewerId) };
}

async function createCheckedComment(userId, prId, payload = {}) {
    const { pullRequest } = await requireViewablePullRequest(prId, userId);
    const { body } = v.parse(commentSchema, payload ?? {});
    return { ok: true, data: toComment(await recipeDb.createComment(pullRequest.id, userId, body)) };
}

async function mergeCheckedPullRequest(userId, prId, payload = {}) {
    const { commit_message, expected_head } = v.parse(mergeSchema, payload ?? {});
    const { pullRequest } = await requireViewablePullRequest(prId, userId);
    await requireAdmin(pullRequest.target_recipe_id, userId, 'マージ');
    if (pullRequest.status !== 'open') {
        throw httpError(409, 'このプルリクエストは既に対応済みです');
    }

    const mergedProposal = `${pullRequest.title}（${pullRequest.username}さん）`;
    const result = await recipeDb.mergePullRequest(
        pullRequest, expected_head, userId, commit_message || `提案を取り込み: ${mergedProposal}`, commit_message || mergedProposal
    );
    if (result.status === 'moved') {
        throw httpError(409, '提案の内容が更新されています。最新の内容を確認してから取り込んでください');
    }
    if (result.status === 'empty') {
        throw httpError(409, '取り込む変更がありません');
    }
    if (result.status === 'too-long') {
        throw httpError(409, `取り込むと材料か手順が${MAX_LINES}行を超えます。レシピを短くしてから取り込んでください`);
    }
    if (result.status === 'conflict') {
        const error = httpError(409, '提案とあなたの変更が同じ箇所でぶつかっています。レシピを編集して調整してください');
        error.details = { conflicts: result.conflicts };
        throw error;
    }

    return { ok: true, commit: result.commit, data: toPullRequest(await recipeDb.getPullRequest(prId), userId) };
}

async function closeCheckedPullRequest(userId, prId) {
    const { pullRequest } = await requireViewablePullRequest(prId, userId);
    if (pullRequest.target_owner_id !== userId && pullRequest.user_id !== userId) {
        throw httpError(403, 'このプルリクエストを見送る権限がありません');
    }
    if (!await recipeDb.closePullRequest(pullRequest)) {
        throw httpError(409, 'このプルリクエストは既に対応済みです');
    }
    return { ok: true, data: toPullRequest(await recipeDb.getPullRequest(prId), userId) };
}

async function createCheckedIssue(userId, recipeId, payload = {}) {
    const recipe = await requireViewable(recipeId, userId);
    const input = v.parse(issueSchema, payload ?? {});
    const issue = await recipeDb.createIssue(recipeId, userId, input);
    return { ok: true, data: { ...issue, recipe_id: recipe.public_id } };
}

module.exports = {
    getCheckedRecipeDetail,
    getHomeSections,
    getCheckedEditableRecipe,
    saveRecipe,
    forkCheckedRecipe,
    previewCheckedPort,
    restoreCheckedRecipe,
    deleteCheckedRecipe,
    listPopularRecipes,
    listActiveRecipes,
    searchRecipes,
    listSetupTags,
    listIngredients,
    listFeed,
    listRecipesOfUser,
    getUserPage,
    getOwnPage,
    listMyRecipes,
    listSharedRecipes,
    listCheckedCollaborators,
    addCheckedCollaborator,
    setCheckedCollaboratorRole,
    removeCheckedCollaborator,
    getCheckedRecipeCommits,
    getCheckedRecipeCommit,
    getCheckedRecipeFamily,
    setCheckedRecipeStar,
    createCheckedPullRequest,
    listCheckedPullRequests,
    listPullRequestsByCurrentUser,
    listPullRequestsReceived,
    getCheckedPullRequest,
    mergeCheckedPullRequest,
    closeCheckedPullRequest,
    createCheckedIssue,
    listCheckedComments,
    createCheckedComment
};
