const net = require('net');
const v = require('valibot');
const { pool } = require('../db/pool');
const recipeDb = require('../db/recipeDb');
const recipeContentDb = require('../db/recipeContentDb');
const accountDb = require('../db/accountDb');
const setupTagDb = require('../db/setupTagDb');
const numbers = require('./recipeNumbers');
const { findFood, parseAmountText, formatAmountText } = require('./foodTable');
const { toChangeSections } = require('./recipeChanges');
const {
    MAX_LINES,
    MAX_TOOLS,
    editableAmountsSchema,
    savedRecipeIdSchema,
    saveSchema,
    createRecipeSchema,
    updateRecipeSchema,
    forkSchema,
    searchQuerySchema,
    suggestionQuerySchema,
    ingredientQuerySchema,
    pullRequestSchema,
    commentSchema,
    collaboratorSchema,
    collaboratorRoleSchema,
    commitMessageSchema,
    mergeSchema,
    ownerRecipesQuerySchema,
    listRangeSchema,
    homeListsSchema,
    userListsSchema,
    ownListsSchema,
    myRecipeListsSchema,
    recipeListsSchema
} = require('../schemas/recipeSchemas');
const { requireAccount, describeProfile, searchUsers } = require('./accountService');
const { ipv6Groups } = require('../utils/clientNetwork');
const { uploadedImageOrNull } = require('../utils/imageUrl');
const { httpError, isDuplicateEntry } = require('../utils/httpError');
const { readListPart, readScreenLists } = require('../utils/listPart');
const jpNetworks = require('../data/jp-networks.json');

const MAX_FAMILY_NODES = 2000;
const MAX_THREAD_COMMITS = 100;
const MAX_RECIPES_PER_ACCOUNT = 1000;
const MAX_COLLABORATORS = 100;
const SUGGESTED_COLLABORATORS = 20;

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
async function requireViewable(recipeId, viewerId) {
    const row = await recipeDb.getRecipeRow(recipeId);
    if (!row || !toPermissions(row, viewerId).pull) {
        throw httpError(404, 'レシピが見つかりません');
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

function toPerson(row) {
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
        owner: toPerson(row),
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

function toRecipes(rows, viewerId) {
    return rows.map((row) => toRecipe(row, viewerId));
}

function toCommit(row, parentIsVisible) {
    return {
        sha: row.commit_hash,
        message: withoutHiddenParent(row.message, parentIsVisible),
        author: { username: row.committer },
        date: row.date
    };
}

function hasSameSetup(left, right) {
    return left.servings === right.servings
        && left.tools.length === right.tools.length
        && left.tools.every((tool) => right.tools.includes(tool));
}

// A fork that changes servings or tools is labelled a "port"; anything else is an arrangement.
function toVariant(row, setup, parentRow, parentSetup) {
    if (row.parent_recipe_id == null) {
        return 'original';
    }
    if (!parentRow) {
        return 'arrange';
    }
    const isUnchanged = hasSameSetup({ servings: row.servings, tools: setup.tools }, { servings: parentRow.servings, tools: parentSetup.tools });
    return isUnchanged ? 'arrange' : 'port';
}

async function requireRecipe(recipeId, viewerId, permission, action) {
    const row = await requireViewable(recipeId, viewerId);
    if (!toPermissions(row, viewerId)[permission]) {
        throw httpError(403, `このレシピ${action}権限がありません`);
    }
    return row;
}

const requireEditable = (recipeId, userId, action) => requireRecipe(recipeId, userId, 'push', action);
const requireMember = (recipeId, userId, action) => requireRecipe(recipeId, userId, 'member', action);
const requireAdmin = (recipeId, userId, action) => requireRecipe(recipeId, userId, 'admin', action);

const PULL_REQUEST_NOT_FOUND = 'プルリクエストが見つかりません';

async function requirePullRequest(prId) {
    const pullRequest = await recipeDb.getPullRequest(prId);
    if (!pullRequest) {
        throw httpError(404, PULL_REQUEST_NOT_FOUND);
    }
    return pullRequest;
}

async function describeRecipe(row, viewerId) {
    const parentId = canViewParent(row, viewerId) ? row.parent_recipe_id : null;
    const [content, parent, toolsById, starred] = await Promise.all([
        recipeContentDb.readContent(pool, row.recipe_id),
        parentId !== null ? recipeDb.getRecipeRow(parentId) : null,
        recipeContentDb.listToolsByRecipeIds(parentId !== null ? [parentId] : []),
        viewerId != null && recipeDb.isRecipeStarred(row.recipe_id, viewerId)
    ]);
    if (!content) {
        throw httpError(404, 'レシピが見つかりません');
    }
    return {
        ...toRecipe({ ...row, ...content }, viewerId),
        tools: content.tools,
        ingredients: numbers.describeIngredients(content.ingredients),
        nutrition: numbers.nutritionFor(content),
        steps: content.steps,
        variant: toVariant(row, content, parent, toolsById.get(parentId)),
        parent: parent && { id: parent.public_id, title: parent.title, owner: toPerson(parent) },
        starred
    };
}

async function getSavedRecipe(recipeId, viewerId) {
    const row = await recipeDb.getRecipeRow(recipeId);
    if (!row) {
        throw httpError(404, 'レシピが見つかりません');
    }
    const [detail, [latestCommit]] = await Promise.all([
        describeRecipe(row, viewerId),
        recipeContentDb.listCommits(recipeId, { limit: 1 })
    ]);
    return { ...detail, latest_commit: latestCommit ? toCommit(latestCommit, canViewParent(row, viewerId)) : null };
}

const RECENT_COMMITS_COUNT = 5;

// The most liked version of each other serving size, fewest servings first.
function mostLikedPerOtherServings(members, current) {
    const bestByServings = new Map();
    members.forEach((member) => {
        if (member.recipe_id === current.recipe_id || member.servings == null || member.servings === current.servings) {
            return;
        }
        const bestSoFar = bestByServings.get(member.servings);
        if (!bestSoFar || member.stars_count > bestSoFar.stars_count) {
            bestByServings.set(member.servings, member);
        }
    });
    return [...bestByServings.values()].sort((a, b) => a.servings - b.servings);
}

async function readRelatives(recipeId, viewerId) {
    const { members } = await readVisibleFamily(recipeId, viewerId);
    const current = members.find((member) => member.recipe_id === recipeId);
    if (!current) {
        throw httpError(404, 'レシピが見つかりません');
    }
    const isArrangement = (member) => member.tree_parent_id === current.public_id;
    return {
        arrangements: members.filter(isArrangement),
        otherSetups: members.filter((member) => member !== current && !isArrangement(member) && !hasSameSetup(member, current)),
        servingVariants: mostLikedPerOtherServings(members, current)
    };
}

// Everything the recipe screen shows, so it needs a single request.
async function getCheckedRecipeDetail(recipeId, viewerId = null, query = {}) {
    const range = v.parse(recipeListsSchema, query ?? {});
    const current = await requireViewable(recipeId, viewerId);
    let relativesRead = null;
    const relatives = () => (relativesRead ??= readRelatives(recipeId, viewerId));
    const relativesReader = (kind) => async ({ offset, limit }) => (
        describeFamilyMembers((await relatives())[kind].slice(offset, offset + limit), viewerId)
    );
    const listReaders = {
        arrangements: relativesReader('arrangements'),
        other_setup_recipes: relativesReader('otherSetups'),
        pull_requests: async (part) => withProposerStats(
            (await recipeDb.listPullRequestsByTarget(recipeId, part)).map((row) => toPullRequest(row, viewerId))
        )
    };
    if (range.list) {
        return { ok: true, ...await readScreenLists(listReaders, range) };
    }

    const [
        detail, lists, { arrangements, otherSetups }, servingVariants, pullRequestsCount, pendingProposal, commitRows, commitsCount
    ] = await Promise.all([
        describeRecipe(current, viewerId),
        readScreenLists(listReaders, range),
        relatives(),
        relatives().then((read) => describeFamilyMembers(read.servingVariants, viewerId)),
        recipeDb.countPullRequestsByTarget(recipeId),
        toPermissions(current, viewerId).admin ? recipeDb.getOpenPullRequestFrom(recipeId) : null,
        recipeContentDb.listCommits(recipeId, { limit: RECENT_COMMITS_COUNT }),
        recipeContentDb.countCommits(recipeId),
        viewerId != null && recipeDb.recordRecipeView(viewerId, recipeId)
    ]);
    const recentCommits = commitRows.map((row) => toCommit(row, canViewParent(current, viewerId)));

    return {
        ok: true,
        data: {
            ...detail,
            ...lists.data,
            latest_commit: recentCommits[0] ?? null,
            serving_variants: servingVariants,
            open_pull_requests_count: pullRequestsCount.open,
            pending_proposal: pendingProposal && toPullRequest(pendingProposal, viewerId),
            recent_commits: recentCommits,
            commits_count: commitsCount
        },
        has_more: lists.has_more,
        totals: {
            arrangements: arrangements.length,
            other_setup_recipes: otherSetups.length,
            pull_requests: pullRequestsCount.all
        }
    };
}

async function getCheckedEditableRecipe(recipeId, userId) {
    const existing = await requireEditable(recipeId, userId, 'を編集する');
    const head = await recipeDb.readHead(pool, recipeId);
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
            commit_message: '',
            expected_head: head
        }
    };
}

const hasAnyText = (...values) => values.some((value) => String(value ?? '').trim());

function fromEditable(editable) {
    const { ingredients, steps, visibility, ...recipe } = v.parse(editableAmountsSchema, editable);
    return {
        ...recipe,
        visibility: visibility ?? undefined,
        ingredients: ingredients
            ?.filter((ingredient) => hasAnyText(ingredient?.name, ingredient?.amount))
            .map(({ id, name, amount }) => ({ id, name, ...parseAmountText(amount) })),
        steps: Array.isArray(steps) ? steps.filter((step) => hasAnyText(step?.body, step?.image_url)) : steps
    };
}

async function saveRecipe(userId, payload = {}) {
    const { id, ...editable } = payload ?? {};
    const publicId = v.parse(savedRecipeIdSchema, id);
    const { commit_message: changeNote, expected_head: expectedHead } = v.parse(saveSchema, editable);
    if (publicId === null) {
        return createRecipe(userId, fromEditable(editable), changeNote);
    }
    const recipeId = await recipeDb.getRecipeIdByPublicId(publicId);
    if (recipeId == null) {
        throw httpError(404, 'レシピが見つかりません');
    }
    return updateCheckedRecipe(userId, recipeId, fromEditable(editable), { changeNote, expectedHead });
}

async function requireRoomForRecipe(ownerId) {
    if (await recipeDb.countRecipesByOwner(ownerId) >= MAX_RECIPES_PER_ACCOUNT) {
        throw httpError(409, `レシピは${MAX_RECIPES_PER_ACCOUNT}件まで登録できます`);
    }
}

async function createRecipe(ownerId, payload, changeNote) {
    const recipe = v.parse(createRecipeSchema, payload);
    await requireRoomForRecipe(ownerId);
    await setupTagDb.registerSetupTags(recipe);
    const { recipeId, commit } = await recipeDb.createRecipe(ownerId, recipe, changeNote);
    return { ok: true, commit, data: await getSavedRecipe(recipeId, ownerId) };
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
    return { ok: true, commit, data: await getSavedRecipe(forkId, userId) };
}

async function applyUpdate(userId, recipeId, existing, payload, event) {
    const recipe = v.parse(updateRecipeSchema, {
        title: existing.title,
        description: existing.description,
        thumbnail: uploadedImageOrNull(existing.thumbnail),
        servings: existing.servings,
        ...payload
    });
    const changes = Object.fromEntries(Object.entries(recipe).filter(([key, value]) => value !== existing[key]));
    await setupTagDb.registerSetupTags(recipe);
    const { commit } = await recipeDb.updateRecipe(recipeId, userId, changes, event);
    return { ok: true, commit, data: await getSavedRecipe(recipeId, userId) };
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

async function updateCheckedRecipe(userId, recipeId, input, { changeNote, expectedHead }) {
    const existing = await requireEditable(recipeId, userId, 'を編集する');
    if (input.visibility !== undefined && input.visibility !== existing.visibility && existing.user_id !== userId) {
        throw httpError(403, '公開・非公開の切り替えはオーナーだけができます');
    }
    if (input.visibility === 'public' && existing.visibility === 'private'
        && await recipeDb.descendsFromPrivateRecipeOfOthers(recipeId, userId)) {
        throw httpError(403, '元のレシピが非公開のあいだは公開にできません');
    }
    const kept = await withoutStoredExternalImages(recipeId, input);
    return applyUpdate(userId, recipeId, existing, kept, { message: changeNote, feedNote: changeNote, eventKind: 'update', expectedHead });
}

async function restoreCheckedRecipe(userId, recipeId, commitId, payload = {}) {
    const existing = await requireEditable(recipeId, userId, 'を復元する');
    const { commit_message } = v.parse(commitMessageSchema, payload ?? {});

    const commitRow = await recipeContentDb.getCommit(recipeId, commitId);
    const snapshot = commitRow ? await recipeContentDb.readContent(pool, recipeId, commitId) : null;
    if (!snapshot) {
        throw httpError(404, 'その時点のレシピが見つかりません');
    }
    const { title, description, thumbnail, servings, tools, ingredients, steps } = snapshot;

    // Only a message the editor wrote goes to the feed; the generated one would just repeat the card.
    return applyUpdate(
        userId, recipeId, existing, { title, description, thumbnail, servings, tools, ingredients, steps },
        { message: commit_message || `以前の作り方に戻す: ${title}（${commitId.slice(0, 7)}）`, feedNote: commit_message, eventKind: 'restore' }
    );
}

async function deleteCheckedRecipe(userId, recipeId) {
    const existing = await requireAdmin(recipeId, userId, 'を削除する');
    const { commit } = await recipeDb.deleteRecipe(recipeId, userId, `レシピを削除: ${existing.title}`);
    return { ok: true, commit, data: { id: existing.public_id } };
}

// Recipes matching the keyword and setup, and users matching the keyword, in one request.
async function searchRecipes(query, viewerId = null) {
    const { q, tools, servings, offset, limit } = v.parse(searchQuerySchema, query ?? {});
    const [found, userSearch] = await Promise.all([
        readListPart((part) => recipeDb.searchRecipes({ q, tools, servings: servings ?? null }, viewerId, part), { offset, limit }),
        q && offset === 0 ? searchUsers({ q }) : { data: [] }
    ]);
    const toolsById = await recipeContentDb.listToolsByRecipeIds(tools.length > 0 ? found.data.map((row) => row.recipe_id) : []);
    return {
        ok: true,
        data: {
            recipes: found.data.map((row) => ({
                ...toRecipe(row, viewerId),
                missing_tools: tools.filter((tool) => !toolsById.get(row.recipe_id).tools.includes(tool))
            })),
            users: userSearch.data
        },
        has_more: { recipes: found.has_more }
    };
}

async function listSetupTags(query) {
    const { q, limit } = v.parse(suggestionQuerySchema, query ?? {});
    return { ok: true, data: await setupTagDb.listSetupTags(q, limit) };
}

function recognizeIngredient(query) {
    const { q } = v.parse(ingredientQuerySchema, query ?? {});
    return { ok: true, data: { registered: findFood(q)?.exact ?? false } };
}

const ACTIVE_DAYS = 30;

function toEvent(row, viewerId) {
    const parentIsVisible = canViewParent(row, viewerId);
    return {
        id: row.id,
        kind: row.kind,
        message: withoutHiddenParent(row.message, parentIsVisible),
        feed_note: withoutHiddenParent(row.feed_note ?? null, parentIsVisible),
        commit: row.commit_hash,
        created_at: row.created_at,
        actor: toPerson(row),
        recipe: { id: row.public_id, title: row.title, thumbnail: uploadedImageOrNull(row.thumbnail) }
    };
}

const LONG_AGO_DAYS = 30;
const SUGGESTIONS_PER_KIND = 3;
const LOCAL_SUGGESTIONS = 2 * SUGGESTIONS_PER_KIND;

function sortableAddress(ip) {
    const ipv4 = ip.replace(/^::ffff:(?=\d+\.)/i, '');
    if (net.isIPv4(ipv4)) {
        return { networks: jpNetworks.ipv4, address: ipv4.split('.').map((byte) => Number(byte).toString(16).padStart(2, '0')).join('') };
    }
    return { networks: jpNetworks.ipv6, address: ipv6Groups(ip).slice(0, 4).map((group) => group.padStart(4, '0')).join('') };
}

function prefectureOfNetwork(ip) {
    if (!net.isIP(ip ?? '')) {
        return null;
    }
    const { networks, address } = sortableAddress(ip);
    const nearest = networks.findLast(([firstAddress]) => firstAddress <= address);
    return nearest && address <= nearest[1] ? nearest[2] : null;
}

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
async function getHomeSections(viewerId = null, ip = null, query = {}) {
    const range = v.parse(homeListsSchema, query ?? {});
    const [lists, arrangeSuggestions] = await Promise.all([
        readScreenLists({
            feed_events: async (part) => (viewerId != null ? await recipeDb.listFeed(viewerId, part) : []).map((row) => toEvent(row, viewerId)),
            active_recipes: async (part) => toRecipes(await recipeDb.listActiveRecipes(ACTIVE_DAYS, part), viewerId),
            popular_recipes: async (part) => toRecipes(await recipeDb.listPopularRecipes(part), viewerId)
        }, range),
        range.list ? null : pickArrangeSuggestions(viewerId, ip)
    ]);
    return {
        ok: true,
        data: { ...lists.data, ...(arrangeSuggestions && { arrange_suggestions: arrangeSuggestions }) },
        has_more: lists.has_more
    };
}

async function listRecipesOfUser(username, viewerId = null, query = {}) {
    const { sort, ...range } = v.parse(ownerRecipesQuerySchema, query ?? {});
    const account = await requireAccount(username);
    const readRecipes = async (part) => (
        toRecipes(await recipeDb.listRecipesByOwner(account.user_id, viewerId, { sort, ...part }), viewerId)
    );
    return { ok: true, ...await readListPart(readRecipes, range) };
}

// The owner's recipes the viewer can see, split the way profile screens show them.
function profileRecipeReaders(ownerId, viewerId) {
    const readerOf = (kind) => async (part) => (
        toRecipes(await recipeDb.listRecipesByOwner(ownerId, viewerId, { kind, ...part }), viewerId)
    );
    return { original_recipes: readerOf('original'), arrangements: readerOf('arrangement') };
}

async function getUserPage(username, viewerId = null, query = {}) {
    const range = v.parse(userListsSchema, query ?? {});
    const account = await requireAccount(username);
    const [profile, lists] = await Promise.all([
        range.list ? null : describeProfile(account, viewerId),
        readScreenLists(profileRecipeReaders(account.user_id, viewerId), range)
    ]);
    return { ok: true, data: { ...profile, ...lists.data }, has_more: lists.has_more };
}

async function getOwnPage(account, query = {}) {
    const range = v.parse(ownListsSchema, query ?? {});
    const userId = account.user_id;
    const lists = readScreenLists({
        ...profileRecipeReaders(userId, userId),
        received_pull_requests: async (part) => withProposerStats(
            (await recipeDb.listPullRequestsReceived(userId, part)).map((row) => toPullRequest(row, userId))
        ),
        sent_pull_requests: async (part) => (await recipeDb.listPullRequestsByUser(userId, part)).map((row) => toPullRequest(row, userId))
    }, range);
    if (range.list) {
        return { ok: true, ...await lists };
    }
    const [profile, { data, has_more }, receivedCount] = await Promise.all([
        describeProfile(account, userId),
        lists,
        recipeDb.countPullRequestsReceived(userId)
    ]);
    return {
        ok: true,
        data: { ...profile, ...data },
        has_more,
        totals: {
            received_pull_requests: receivedCount,
            sent_pull_requests: profile.proposals_open + profile.proposals_merged + profile.proposals_closed
        }
    };
}

// Your recipes grouped the way the post tab shows them: public, private, and others' recipes you co-edit.
async function listMyRecipes(userId, query = {}) {
    const range = v.parse(myRecipeListsSchema, query ?? {});
    const ownReader = (kind) => async (part) => (
        toRecipes(await recipeDb.listRecipesByOwner(userId, userId, { kind, ...part }), userId)
    );
    const [lists, counts] = await Promise.all([
        readScreenLists({
            public_recipes: ownReader('public'),
            private_recipes: ownReader('private'),
            shared_recipes: async (part) => toRecipes(await recipeDb.listRecipesSharedWith(userId, part), userId)
        }, range),
        range.list ? null : recipeDb.countOwnAndSharedRecipes(userId)
    ]);
    return {
        ok: true,
        ...lists,
        ...(counts && { totals: { public_recipes: counts.public, private_recipes: counts.private, shared_recipes: counts.shared } })
    };
}

function toCollaborator(row) {
    return {
        ...toPerson(row),
        role: row.role,
        created_at: row.created_at
    };
}

// Members are listed only to members, even for public recipes.
// The owner also gets the people they follow, to pick new members from.
async function listCheckedCollaborators(recipeId, viewerId = null) {
    const recipe = await requireMember(recipeId, viewerId, 'のメンバーを見る');
    const [rows, followedUsers] = await Promise.all([
        recipeDb.listCollaborators(recipeId),
        toPermissions(recipe, viewerId).admin
            ? accountDb.listFollowing(viewerId, { offset: 0, limit: MAX_COLLABORATORS + SUGGESTED_COLLABORATORS })
            : []
    ]);
    return { ok: true, data: { owner: toPerson(recipe), collaborators: rows.map(toCollaborator), followed_users: followedUsers } };
}

async function addCheckedCollaborator(userId, recipeId, payload = {}) {
    const recipe = await requireAdmin(recipeId, userId, 'のメンバーを追加する');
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
    await requireAdmin(recipeId, userId, 'のメンバーを変更する');
    const { role } = v.parse(collaboratorRoleSchema, payload ?? {});
    if (!await recipeDb.setCollaboratorRole(recipeId, collaboratorId, role)) {
        throw httpError(404, 'メンバーが見つかりません');
    }
    return { ok: true, data: { user_id: collaboratorId, role } };
}

// The owner can remove anyone; members can remove themselves.
async function removeCheckedCollaborator(userId, recipeId, collaboratorId) {
    const recipe = await requireMember(recipeId, userId, 'のメンバーを変更する');
    if (recipe.user_id !== userId && collaboratorId !== userId) {
        throw httpError(403, '他のメンバーを外せるのはオーナーだけです');
    }
    if (!await recipeDb.removeCollaborator(recipeId, collaboratorId)) {
        throw httpError(404, '共同編集者が見つかりません');
    }
    return { ok: true, data: { user_id: collaboratorId } };
}

async function getCheckedRecipeCommits(recipeId, viewerId = null, query = {}) {
    const range = v.parse(listRangeSchema, query ?? {});
    const current = await requireViewable(recipeId, viewerId);
    const readCommits = async (part) => (
        (await recipeContentDb.listCommits(recipeId, part)).map((row) => toCommit(row, canViewParent(current, viewerId)))
    );
    return { ok: true, ...await readListPart(readCommits, range) };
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
async function readVisibleFamily(recipeId, viewerId) {
    const { recipeIds, truncated } = await recipeDb.listFamilyIds(recipeId, MAX_FAMILY_NODES);
    const [rows, toolsById] = await Promise.all([
        recipeDb.listFamilyMembers(recipeIds, viewerId),
        recipeContentDb.listToolsByRecipeIds(recipeIds)
    ]);
    const rowsById = new Map(rows.map((row) => [row.recipe_id, row]));

    const nearestVisibleAncestorId = (row) => {
        const visited = new Set();
        let parentId = row.parent_recipe_id;
        while (parentId != null && rowsById.has(parentId) && !visited.has(parentId)) {
            visited.add(parentId);
            const parent = rowsById.get(parentId);
            if (parent.is_visible) {
                return parentId;
            }
            parentId = parent.parent_recipe_id;
        }
        return null;
    };

    const members = rows.filter((row) => row.is_visible).map((row) => {
        const parentRow = rowsById.get(row.parent_recipe_id);
        const parent = parentRow?.is_visible ? parentRow : null;
        const setup = toolsById.get(row.recipe_id);
        return {
            ...row,
            ...setup,
            variant: toVariant(row, setup, parent, toolsById.get(parent?.recipe_id)),
            tree_parent_id: rowsById.get(nearestVisibleAncestorId(row))?.public_id ?? null
        };
    });

    return { members, truncated };
}

async function describeFamilyMembers(members, viewerId) {
    const membersById = new Map(members.map((member) => [member.recipe_id, member]));
    const rows = await recipeDb.listRecipesByIds([...membersById.keys()]);
    return rows.map((row) => {
        const { tools, variant, tree_parent_id } = membersById.get(row.recipe_id);
        return { ...toRecipe(row, viewerId), tools, variant, tree_parent_id };
    });
}

async function getCheckedRecipeFamily(recipeId, viewerId = null) {
    const current = await requireViewable(recipeId, viewerId);
    const { members, truncated } = await readVisibleFamily(recipeId, viewerId);
    return { ok: true, data: { current_id: current.public_id, nodes: await describeFamilyMembers(members, viewerId), truncated } };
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
        proposer: toPerson(row),
        source_title: canViewSource ? row.source_title : null,
        target_title: canViewTarget ? row.target_title : null
    };
}

async function withProposerStats(pullRequests) {
    const ids = [...new Set(pullRequests.map((pr) => pr.proposer.user_id))];
    const stats = await accountDb.listAccountStats(ids);
    return pullRequests.map((pr) => ({ ...pr, proposer: { ...pr.proposer, stats: stats.get(pr.proposer.user_id) } }));
}

function readProposedChanges(source, target, head) {
    return recipeContentDb.readForkChanges(pool, {
        forkRecipeId: source.recipe_id,
        parentRecipeId: target.recipe_id,
        baseCommit: source.base_commit,
        headCommit: head ?? 'HEAD'
    });
}

async function createCheckedPullRequest(userId, recipeId, payload = {}) {
    const source = await requireAdmin(recipeId, userId, 'を提案する');
    if (!source.parent_recipe_id) {
        throw httpError(400, 'アレンジではないレシピは提案できません');
    }
    const parent = await recipeDb.getRecipeRow(source.parent_recipe_id);
    if (!parent || !toPermissions(parent, userId).pull) {
        throw httpError(403, '元のレシピが非公開か削除されているため提案できません');
    }

    const [latestCommit] = await recipeContentDb.listCommits(recipeId, { limit: 1 });
    if (!source.base_commit || !recipeContentDb.hasChanges(await readProposedChanges(source, parent, latestCommit?.commit_hash))) {
        throw httpError(400, '元のレシピから変えたところがありません');
    }

    const input = v.parse(pullRequestSchema, payload ?? {});
    const pullRequest = await recipeDb.createPullRequest(recipeId, source.parent_recipe_id, userId, input);
    return { ok: true, data: toPullRequest(pullRequest, userId) };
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
    const commitRows = await recipeContentDb.listCommits(source.recipe_id, { limit: MAX_THREAD_COMMITS });
    const head = isOpen ? commitRows[0]?.commit_hash ?? null : null;
    const [targetContent, changes, commentRows, [proposal]] = await Promise.all([
        toPermissions(target, viewerId).pull ? recipeContentDb.readContent(pool, target.recipe_id) : null,
        isOpen ? readProposedChanges(source, target, head) : null,
        recipeDb.listComments(prId),
        withProposerStats([toPullRequest(pullRequest, viewerId)])
    ]);

    return {
        ok: true,
        data: {
            ...proposal,
            changes: toChangeSections(changes),
            nutrition: targetContent && changes
                ? numbers.proposalNumbers(targetContent, recipeContentDb.withForkChanges(targetContent, changes))
                : null,
            source_head: head,
            thread: toProposalThread(pullRequest, source, commentRows, commitRows, viewerId),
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
        author: toPerson(row)
    };
}

// Comments, and the proposer's edits to the arrangement since the proposal was sent, in time order,
// so "change this part" and the change that answered it read as one conversation.
function toProposalThread(pullRequest, source, commentRows, commitRows, viewerId) {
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

async function createCheckedComment(userId, prId, payload = {}) {
    const { pullRequest } = await requireViewablePullRequest(prId, userId);
    const { body } = v.parse(commentSchema, payload ?? {});
    return { ok: true, data: toComment(await recipeDb.createComment(pullRequest.id, userId, body)) };
}

async function mergeCheckedPullRequest(userId, prId, payload = {}) {
    const { commit_message, expected_head } = v.parse(mergeSchema, payload ?? {});
    const { pullRequest } = await requireViewablePullRequest(prId, userId);
    await requireAdmin(pullRequest.target_recipe_id, userId, 'に提案を取り込む');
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
    if (result.status === 'too-many-tools') {
        throw httpError(409, `取り込むと器具が${MAX_TOOLS}個を超えます。器具を減らしてから取り込んでください`);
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

module.exports = {
    getCheckedRecipeDetail,
    prefectureOfNetwork,
    getHomeSections,
    getCheckedEditableRecipe,
    saveRecipe,
    forkCheckedRecipe,
    restoreCheckedRecipe,
    deleteCheckedRecipe,
    searchRecipes,
    listSetupTags,
    recognizeIngredient,
    listRecipesOfUser,
    getUserPage,
    getOwnPage,
    listMyRecipes,
    listCheckedCollaborators,
    addCheckedCollaborator,
    setCheckedCollaboratorRole,
    removeCheckedCollaborator,
    getCheckedRecipeCommits,
    getCheckedRecipeCommit,
    getCheckedRecipeFamily,
    setCheckedRecipeStar,
    createCheckedPullRequest,
    getCheckedPullRequest,
    mergeCheckedPullRequest,
    closeCheckedPullRequest,
    createCheckedComment
};
