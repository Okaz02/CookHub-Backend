const { pool } = require('./pool');
const { httpError } = require('../utils/httpError');
const { withTransaction, withVersionedTransaction } = require('./transaction');
const content = require('./recipeContentDb');
const { generatePublicId } = require('../utils/publicId');
const { containsPattern } = require('../utils/containsPattern');

function collaboratorIdsColumn(recipeAlias, role = null) {
    const roleFilter = role ? ` AND c.role = '${role}'` : '';
    return `(SELECT JSON_ARRAYAGG(c.user_id) FROM recipe_collaborators c WHERE c.recipe_id = ${recipeAlias}.recipe_id${roleFilter})`;
}

function isPublic(recipeAlias, ownerAlias) {
    return `(${recipeAlias}.visibility = 'public' AND ${ownerAlias}.is_active)`;
}

const PARENT_COLUMNS = `
           pr.public_id AS parent_public_id,
           pr.owner_id AS parent_owner_id,
           ${isPublic('pr', 'pa')} AS parent_is_public,
           ${collaboratorIdsColumn('pr')} AS parent_collaborator_ids`;

const PARENT_JOINS = `
    LEFT JOIN recipes pr ON pr.recipe_id = r.parent_recipe_id
    LEFT JOIN accounts pa ON pa.user_id = pr.owner_id`;

const EXCERPT_LENGTH = 200;

const recipeSelect = (description) => `
    SELECT r.recipe_id,
           r.public_id,
           r.parent_recipe_id,
           ${PARENT_COLUMNS},
           r.visibility,
           ${isPublic('r', 'a')} AS is_public,
           r.base_commit,
           r.created_at,
           r.updated_at,
           rc.title,
           ${description} AS description,
           rc.thumbnail,
           rc.servings,
           a.user_id,
           a.username,
           a.avatar_url,
           (SELECT COUNT(*) FROM recipe_stars st WHERE st.recipe_id = r.recipe_id) AS stars_count,
           (SELECT COUNT(*) FROM recipe_events ev WHERE ev.recipe_id = r.recipe_id) AS changes_count,
           (SELECT COUNT(*) FROM recipes ch WHERE ch.parent_recipe_id = r.recipe_id AND ch.visibility = 'public'
            AND (SELECT ca.is_active FROM accounts ca WHERE ca.user_id = ch.owner_id)) AS arrangements_count,
           (SELECT ev.message FROM recipe_events ev WHERE ev.recipe_id = r.recipe_id ORDER BY ev.id DESC LIMIT 1) AS last_change,
           ${collaboratorIdsColumn('r')} AS collaborator_ids,
           ${collaboratorIdsColumn('r', 'editor')} AS editor_ids
    FROM recipes r
    JOIN recipe_contents rc ON rc.recipe_id = r.recipe_id
    JOIN accounts a ON a.user_id = r.owner_id${PARENT_JOINS}`;

const RECIPE_SELECT = recipeSelect('rc.description');
const RECIPE_LIST_SELECT = recipeSelect(`LEFT(rc.description, ${EXCERPT_LENGTH})`);

const MAX_LISTED_COMMENTS = 200;

const VISIBLE_TO = `(${isPublic('r', 'a')} OR r.owner_id = ?
    OR EXISTS (SELECT 1 FROM recipe_collaborators vc WHERE vc.recipe_id = r.recipe_id AND vc.user_id = ?))`;

function visibleParams(viewerId) {
    return [viewerId ?? 0, viewerId ?? 0];
}

async function getRecipeRow(recipeId) {
    const [rows] = await pool.query(`${RECIPE_SELECT} WHERE r.recipe_id = ?`, [recipeId]);
    return rows[0] || null;
}

async function getRecipeIdByPublicId(publicId) {
    const [rows] = await pool.query('SELECT recipe_id FROM recipes WHERE public_id = ?', [publicId]);
    return rows[0]?.recipe_id ?? null;
}

async function descendsFromPrivateRecipeOfOthers(recipeId, userId) {
    const [rows] = await pool.query(
        `WITH RECURSIVE ancestors AS (
             SELECT p.recipe_id, COALESCE(p.parent_recipe_id, p.remaining_ancestor_id) AS next_ancestor_id, p.owner_id
             FROM recipes r JOIN recipes p ON p.recipe_id = COALESCE(r.parent_recipe_id, r.remaining_ancestor_id)
             WHERE r.recipe_id = ? AND p.visibility = 'private'
             UNION ALL
             SELECT p.recipe_id, COALESCE(p.parent_recipe_id, p.remaining_ancestor_id), p.owner_id
             FROM ancestors a JOIN recipes p ON p.recipe_id = a.next_ancestor_id
             WHERE p.visibility = 'private'
         )
         SELECT 1 FROM ancestors WHERE owner_id <> ? LIMIT 1`,
        [recipeId, userId]
    );
    return rows.length > 0;
}

const STARS_COUNT = '(SELECT COUNT(*) FROM recipe_stars st WHERE st.recipe_id = r.recipe_id)';
const ALL_STARS_JOIN = `LEFT JOIN (SELECT recipe_id, COUNT(*) AS stars_count FROM recipe_stars GROUP BY recipe_id) liked
    ON liked.recipe_id = r.recipe_id`;

async function listRecipesSelectedBy(idQuery, params) {
    const [rows] = await pool.query(idQuery, params);
    return listRecipesByIds(rows.map((row) => row.recipe_id));
}

const MAX_RANKED_PER_OWNER = 3;

function rankedWithinOwner(scoredRecipes) {
    return `SELECT recipe_id
         FROM (
             SELECT recipe_id, score, updated_at,
                    ROW_NUMBER() OVER (PARTITION BY owner_id ORDER BY score DESC, updated_at DESC, recipe_id DESC) AS rank_within_owner
             FROM (${scoredRecipes}) scored
         ) ranked
         WHERE rank_within_owner <= ${MAX_RANKED_PER_OWNER}
         ORDER BY score DESC, updated_at DESC, recipe_id DESC
         LIMIT ? OFFSET ?`;
}

async function listPopularRecipes({ offset, limit }) {
    return listRecipesSelectedBy(
        rankedWithinOwner(
            `SELECT r.recipe_id, r.owner_id, r.updated_at, COALESCE(liked.stars_count, 0) AS score
             FROM recipes r
             JOIN accounts a ON a.user_id = r.owner_id
             ${ALL_STARS_JOIN}
             WHERE ${isPublic('r', 'a')}`
        ),
        [limit, offset]
    );
}

const TOOL_MATCH = `JOIN (
    SELECT recipe_id, SUM(name IN (?)) AS matched_count, COUNT(*) AS tool_count
    FROM recipe_tools
    WHERE kind = 'tool'
    GROUP BY recipe_id
    HAVING matched_count > 0
) tool_match ON tool_match.recipe_id = r.recipe_id`;

// tools: recipes that use at least one of them, most matches first, then fewest other tools (empty = no filter).
async function searchRecipes({ q, tools, servings = null }, viewerId, { offset, limit }) {
    const conditions = [VISIBLE_TO];
    const params = [...visibleParams(viewerId)];
    const hasTools = tools.length > 0;

    if (q) {
        const pattern = containsPattern(q);
        conditions.push(`(LOWER(rc.title) LIKE ? OR LOWER(rc.description) LIKE ? OR LOWER(a.username) LIKE ?
            OR r.recipe_id IN (SELECT i.recipe_id FROM recipe_ingredients i WHERE LOWER(i.name) LIKE ?))`);
        params.push(pattern, pattern, pattern, pattern);
    }
    if (servings !== null) {
        conditions.push('rc.servings = ?');
        params.push(servings);
    }

    return listRecipesSelectedBy(
        `SELECT r.recipe_id
         FROM recipes r
         JOIN recipe_contents rc ON rc.recipe_id = r.recipe_id
         JOIN accounts a ON a.user_id = r.owner_id
         ${ALL_STARS_JOIN}
         ${hasTools ? TOOL_MATCH : ''}
         WHERE ${conditions.join(' AND ')}
         ORDER BY ${hasTools ? 'tool_match.matched_count DESC, tool_match.tool_count,' : ''} COALESCE(liked.stars_count, 0) DESC, r.updated_at DESC, r.recipe_id DESC
         LIMIT ? OFFSET ?`,
        [...(hasTools ? [tools] : []), ...params, limit, offset]
    );
}

async function listActiveRecipes(days, { offset, limit }) {
    return listRecipesSelectedBy(
        rankedWithinOwner(
            `SELECT r.recipe_id, r.owner_id, r.updated_at, COUNT(*) AS score
             FROM (
                 SELECT recipe_id FROM recipe_events WHERE created_at > NOW() - INTERVAL ? DAY
                 UNION ALL
                 SELECT f.parent_recipe_id FROM recipes f JOIN accounts fa ON fa.user_id = f.owner_id
                 WHERE f.parent_recipe_id IS NOT NULL AND ${isPublic('f', 'fa')} AND f.created_at > NOW() - INTERVAL ? DAY
             ) activity
             JOIN recipes r ON r.recipe_id = activity.recipe_id
             JOIN accounts a ON a.user_id = r.owner_id
             WHERE ${isPublic('r', 'a')}
             GROUP BY r.recipe_id, r.owner_id, r.updated_at`
        ),
        [days, days, limit, offset]
    );
}

async function recordRecipeView(userId, recipeId) {
    await pool.query(
        'INSERT INTO recipe_views (user_id, recipe_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE last_viewed_at = CURRENT_TIMESTAMP',
        [userId, recipeId]
    );
}

async function pickRecipesSeenLongAgo(userId, days, limit) {
    const [rows] = await pool.query(
        `SELECT r.recipe_id, v.last_viewed_at
         FROM recipe_views v
         JOIN recipes r ON r.recipe_id = v.recipe_id
         JOIN accounts a ON a.user_id = r.owner_id
         WHERE v.user_id = ? AND v.last_viewed_at < NOW() - INTERVAL ? DAY AND ${VISIBLE_TO}
         ORDER BY RAND()
         LIMIT ?`,
        [userId, days, ...visibleParams(userId), limit]
    );
    return rows;
}

async function pickLocalRecipes({ prefecture = null, exceptRecipeIds }, limit) {
    const [rows] = await pool.query(
        `SELECT recipe_id, prefecture
         FROM local_recipes
         WHERE (? IS NULL OR prefecture = ?) AND recipe_id NOT IN (?)
         ORDER BY RAND()
         LIMIT ?`,
        [prefecture, prefecture, [0, ...exceptRecipeIds], limit]
    );
    return rows;
}

async function listLatestArrangements(ownerId, parentRecipeIds) {
    if (parentRecipeIds.length === 0) {
        return new Map();
    }
    const [rows] = await pool.query(
        `SELECT r.parent_recipe_id, r.public_id, rc.title
         FROM recipes r
         JOIN recipe_contents rc ON rc.recipe_id = r.recipe_id
         WHERE r.owner_id = ? AND r.parent_recipe_id IN (?)
         ORDER BY r.recipe_id`,
        [ownerId, parentRecipeIds]
    );
    return new Map(rows.map((row) => [row.parent_recipe_id, { id: row.public_id, title: row.title }]));
}

async function listFeed(userId, { offset, limit }) {
    const [rows] = await pool.query(
        `SELECT e.id, r.public_id, e.kind, e.message, e.feed_note, e.commit_hash, e.created_at,
                a.user_id, a.username, a.avatar_url,
                rc.title, rc.thumbnail,
                ${PARENT_COLUMNS}
         FROM recipe_events e
         JOIN account_follows f ON f.followee_id = e.actor_id AND f.follower_id = ?
         JOIN accounts a ON a.user_id = e.actor_id
         JOIN recipes r ON r.recipe_id = e.recipe_id
         JOIN accounts ra ON ra.user_id = r.owner_id
         JOIN recipe_contents rc ON rc.recipe_id = e.recipe_id${PARENT_JOINS}
         WHERE ${isPublic('r', 'ra')}
         ORDER BY e.id DESC
         LIMIT ? OFFSET ?`,
        [userId, limit, offset]
    );
    return rows;
}

// feedNote is the line the feed shows under the event, or null when there is nothing to add to it.
async function recordEvent(connection, { recipeId, actorId, kind, message, feedNote, commit }) {
    await connection.query(
        'INSERT INTO recipe_events (recipe_id, actor_id, kind, message, feed_note, commit_hash) VALUES (?, ?, ?, ?, ?, ?)',
        [recipeId, actorId, kind, message.slice(0, 255), feedNote ? feedNote.slice(0, 255) : null, commit]
    );
    if (commit) {
        await content.recordCommit(connection, recipeId, commit, actorId);
    }
}

const OWNER_RECIPE_KINDS = {
    original: 'r.parent_recipe_id IS NULL',
    arrangement: 'r.parent_recipe_id IS NOT NULL',
    public: "r.visibility = 'public'",
    private: "r.visibility = 'private'"
};

async function listRecipesByOwner(ownerId, viewerId, { kind = null, sort = 'updated', offset, limit }) {
    return listRecipesSelectedBy(
        `SELECT r.recipe_id
         FROM recipes r
         JOIN accounts a ON a.user_id = r.owner_id
         WHERE r.owner_id = ? AND ${VISIBLE_TO} ${kind ? `AND ${OWNER_RECIPE_KINDS[kind]}` : ''}
         ORDER BY ${sort === 'stars' ? `${STARS_COUNT} DESC,` : ''} r.updated_at DESC, r.recipe_id DESC
         LIMIT ? OFFSET ?`,
        [ownerId, ...visibleParams(viewerId), limit, offset]
    );
}

async function listRecipesSharedWith(userId, { offset, limit }) {
    return listRecipesSelectedBy(
        `SELECT r.recipe_id
         FROM recipe_collaborators m
         JOIN recipes r ON r.recipe_id = m.recipe_id
         WHERE m.user_id = ?
         ORDER BY r.updated_at DESC, r.recipe_id DESC
         LIMIT ? OFFSET ?`,
        [userId, limit, offset]
    );
}

async function countOwnAndSharedRecipes(userId) {
    const [rows] = await pool.query(
        `SELECT (SELECT COUNT(*) FROM recipes WHERE owner_id = ? AND visibility = 'public') AS public_count,
                (SELECT COUNT(*) FROM recipes WHERE owner_id = ? AND visibility = 'private') AS private_count,
                (SELECT COUNT(*) FROM recipe_collaborators WHERE user_id = ?) AS shared_count`,
        [userId, userId, userId]
    );
    return { public: Number(rows[0].public_count), private: Number(rows[0].private_count), shared: Number(rows[0].shared_count) };
}

async function listFamilyIds(recipeId, limit) {
    const [ancestors] = await pool.query(
        `WITH RECURSIVE ancestors AS (
             SELECT recipe_id, parent_recipe_id, 0 AS depth FROM recipes WHERE recipe_id = ?
             UNION ALL
             SELECT p.recipe_id, p.parent_recipe_id, a.depth + 1
             FROM ancestors a JOIN recipes p ON p.recipe_id = a.parent_recipe_id
             WHERE a.depth < ?
         )
         SELECT recipe_id FROM ancestors ORDER BY depth`,
        [recipeId, limit]
    );
    const ids = new Set(ancestors.map((row) => row.recipe_id));
    if (ids.size <= limit) {
        const [descendants] = await pool.query(
            `WITH RECURSIVE descendants AS (
                 SELECT recipe_id FROM recipes WHERE recipe_id = ?
                 UNION ALL
                 SELECT c.recipe_id FROM descendants d JOIN recipes c ON c.parent_recipe_id = d.recipe_id
             )
             SELECT recipe_id FROM descendants LIMIT ?`,
            [ancestors.at(-1).recipe_id, limit + 1]
        );
        descendants.forEach((row) => ids.add(row.recipe_id));
    }
    return { recipeIds: [...ids].slice(0, limit), truncated: ids.size > limit };
}

async function listFamilyMembers(recipeIds, viewerId) {
    const [rows] = await pool.query(
        `SELECT r.recipe_id, r.public_id, r.parent_recipe_id, rc.servings,
                COALESCE(liked.stars_count, 0) AS stars_count, ${VISIBLE_TO} AS is_visible
         FROM recipes r
         JOIN recipe_contents rc ON rc.recipe_id = r.recipe_id
         JOIN accounts a ON a.user_id = r.owner_id
         LEFT JOIN (SELECT recipe_id, COUNT(*) AS stars_count FROM recipe_stars WHERE recipe_id IN (?) GROUP BY recipe_id) liked
             ON liked.recipe_id = r.recipe_id
         WHERE r.recipe_id IN (?)
         ORDER BY r.recipe_id`,
        [...visibleParams(viewerId), recipeIds, recipeIds]
    );
    return rows;
}

async function listRecipesByIds(recipeIds) {
    if (recipeIds.length === 0) {
        return [];
    }
    const [rows] = await pool.query(`${RECIPE_LIST_SELECT} WHERE r.recipe_id IN (?)`, [recipeIds]);
    const rowsById = new Map(rows.map((row) => [row.recipe_id, row]));
    return recipeIds.map((id) => rowsById.get(id)).filter(Boolean);
}

async function countRecipesByOwner(ownerId) {
    const [rows] = await pool.query('SELECT COUNT(*) AS recipe_count FROM recipes WHERE owner_id = ?', [ownerId]);
    return Number(rows[0].recipe_count);
}

async function createRecipe(ownerId, { visibility, ...recipeContent }, message) {
    const { result: recipeId, commit } = await withVersionedTransaction(ownerId, message, async (connection) => {
        const [result] = await connection.query(
            'INSERT INTO recipes (public_id, owner_id, visibility) VALUES (?, ?, ?)',
            [generatePublicId(), ownerId, visibility]
        );
        await content.createContent(connection, result.insertId, recipeContent);
        return result.insertId;
    }, {
        afterCommit: (connection, id, created) => recordEvent(
            connection, { recipeId: id, actorId: ownerId, kind: 'create', message, feedNote: message, commit: created }
        )
    });
    return { recipeId, commit };
}

// servings and ingredients, when given, replace the copied ones (a port to another number of people).
async function forkRecipe(ownerId, parentRecipeId, { title, visibility, servings = null, ingredients = null }, message) {
    const { result: recipeId, commit } = await withVersionedTransaction(ownerId, message, async (connection) => {
        const [result] = await connection.query(
            'INSERT INTO recipes (public_id, owner_id, parent_recipe_id, visibility) VALUES (?, ?, ?, ?)',
            [generatePublicId(), ownerId, parentRecipeId, visibility]
        );
        await content.copyContent(connection, parentRecipeId, result.insertId);
        if (title) {
            await connection.query('UPDATE recipe_contents SET title = ? WHERE recipe_id = ?', [title, result.insertId]);
        }
        if (servings != null) {
            await connection.query('UPDATE recipe_contents SET servings = ? WHERE recipe_id = ?', [servings, result.insertId]);
        }
        if (ingredients) {
            await content.writeIngredients(connection, result.insertId, ingredients);
        }
        return result.insertId;
    }, {
        afterCommit: async (connection, forkId, forkCommit) => {
            await connection.query(
                'UPDATE recipes SET base_commit = ? WHERE recipe_id = ?',
                [forkCommit ?? await content.headCommit(connection), forkId]
            );
            await recordEvent(connection, { recipeId: forkId, actorId: ownerId, kind: 'arrange', message, feedNote: message, commit: forkCommit });
        }
    });
    return { recipeId, commit };
}

function requireAffected(result) {
    if (result.affectedRows === 0) {
        throw httpError(404, 'レシピが見つかりません');
    }
}

async function readHead(executor, recipeId) {
    const [rows] = await executor.query(
        'SELECT commit_hash FROM recipe_events WHERE recipe_id = ? AND commit_hash IS NOT NULL ORDER BY id DESC LIMIT 1',
        [recipeId]
    );
    return rows[0]?.commit_hash ?? null;
}

async function updateRecipe(recipeId, actorId, { visibility, ...recipeContent }, { message, eventKind, feedNote, expectedHead = null }) {
    const { commit } = await withVersionedTransaction(actorId, message, async (connection) => {
        if (expectedHead !== null && await readHead(connection, recipeId) !== expectedHead) {
            throw httpError(409, 'このレシピは、開いたあとに変更されています。最新の内容を確かめてから、もう一度保存してください');
        }
        const [result] = await connection.query(
            'UPDATE recipes SET visibility = COALESCE(?, visibility), updated_at = NOW() WHERE recipe_id = ?',
            [visibility ?? null, recipeId]
        );
        requireAffected(result);
        await content.updateContent(connection, recipeId, recipeContent);
    }, {
        lockedRecipeId: recipeId,
        afterCommit: async (connection, result, updated) => {
            if (updated) {
                await recordEvent(connection, { recipeId, actorId, kind: eventKind, message, feedNote, commit: updated });
            }
        }
    });
    return { commit };
}

async function deleteRecipe(recipeId, actorId, message) {
    const { commit } = await withVersionedTransaction(actorId, message, async (connection) => {
        await content.deleteContent(connection, recipeId);
        const proposals = `SELECT id FROM recipe_pull_requests WHERE target_recipe_id = ? OR source_recipe_id = ?`;
        await connection.query(`DELETE FROM recipe_pull_request_comments WHERE pull_request_id IN (${proposals})`, [recipeId, recipeId]);
        await Promise.all(
            ['recipe_issues', 'recipe_stars', 'recipe_views', 'local_recipes', 'recipe_collaborators', 'recipe_events', 'recipe_commits']
                .map((table) => connection.query(`DELETE FROM ${table} WHERE recipe_id = ?`, [recipeId]))
        );
        await connection.query(
            'DELETE FROM recipe_pull_requests WHERE target_recipe_id = ? OR source_recipe_id = ?',
            [recipeId, recipeId]
        );
        const [rows] = await connection.query(
            "SELECT IF(visibility = 'private', COALESCE(parent_recipe_id, remaining_ancestor_id), NULL) AS ancestor_id FROM recipes WHERE recipe_id = ?",
            [recipeId]
        );
        const [result] = await connection.query('DELETE FROM recipes WHERE recipe_id = ?', [recipeId]);
        requireAffected(result);
        const ancestorId = rows[0].ancestor_id;
        await connection.query(
            'UPDATE recipes SET parent_recipe_id = NULL, base_commit = NULL, remaining_ancestor_id = ? WHERE parent_recipe_id = ?',
            [ancestorId, recipeId]
        );
        await connection.query('UPDATE recipes SET remaining_ancestor_id = ? WHERE remaining_ancestor_id = ?', [ancestorId, recipeId]);
    }, { lockedRecipeId: recipeId });
    return { commit };
}

async function listCollaborators(recipeId) {
    const [rows] = await pool.query(
        `SELECT a.user_id, a.username, a.avatar_url, c.role, c.created_at
         FROM recipe_collaborators c
         JOIN accounts a ON a.user_id = c.user_id
         WHERE c.recipe_id = ?
         ORDER BY c.created_at, a.user_id`,
        [recipeId]
    );
    return rows;
}

async function countCollaborators(recipeId) {
    const [rows] = await pool.query('SELECT COUNT(*) AS member_count FROM recipe_collaborators WHERE recipe_id = ?', [recipeId]);
    return Number(rows[0].member_count);
}

async function addCollaborator(recipeId, userId, role) {
    await pool.query('INSERT INTO recipe_collaborators (recipe_id, user_id, role) VALUES (?, ?, ?)', [recipeId, userId, role]);
}

async function setCollaboratorRole(recipeId, userId, role) {
    const [result] = await pool.query(
        'UPDATE recipe_collaborators SET role = ? WHERE recipe_id = ? AND user_id = ?',
        [role, recipeId, userId]
    );
    return result.affectedRows > 0;
}

async function removeCollaborator(recipeId, userId) {
    const [result] = await pool.query(
        'DELETE FROM recipe_collaborators WHERE recipe_id = ? AND user_id = ?',
        [recipeId, userId]
    );
    return result.affectedRows > 0;
}

async function isRecipeStarred(recipeId, userId) {
    const [rows] = await pool.query('SELECT 1 FROM recipe_stars WHERE recipe_id = ? AND user_id = ?', [recipeId, userId]);
    return rows.length > 0;
}

async function setRecipeStar(recipeId, userId, starred) {
    if (starred) {
        await pool.query('INSERT IGNORE INTO recipe_stars (recipe_id, user_id) VALUES (?, ?)', [recipeId, userId]);
    } else {
        await pool.query('DELETE FROM recipe_stars WHERE recipe_id = ? AND user_id = ?', [recipeId, userId]);
    }
    const [rows] = await pool.query('SELECT COUNT(*) AS stars_count FROM recipe_stars WHERE recipe_id = ?', [recipeId]);
    return { starred, stars_count: Number(rows[0].stars_count) };
}

const pullRequestSelect = (content) => `
    SELECT p.id, p.target_recipe_id, p.source_recipe_id, p.user_id, p.title, ${content} AS content, p.status,
           p.merged_commit_hash, p.created_at, p.updated_at, p.merged_at, p.closed_at,
           a.username,
           a.avatar_url,
           s.public_id AS source_public_id,
           sc.title AS source_title,
           s.owner_id AS source_owner_id,
           ${isPublic('s', 'sa')} AS source_is_public,
           ${collaboratorIdsColumn('s')} AS source_collaborator_ids,
           t.public_id AS target_public_id,
           tc.title AS target_title,
           t.owner_id AS target_owner_id,
           ${isPublic('t', 'ta')} AS target_is_public,
           ${collaboratorIdsColumn('t')} AS target_collaborator_ids
    FROM recipe_pull_requests p
    JOIN accounts a ON a.user_id = p.user_id
    JOIN recipes s ON s.recipe_id = p.source_recipe_id
    JOIN accounts sa ON sa.user_id = s.owner_id
    JOIN recipe_contents sc ON sc.recipe_id = p.source_recipe_id
    JOIN recipes t ON t.recipe_id = p.target_recipe_id
    JOIN accounts ta ON ta.user_id = t.owner_id
    JOIN recipe_contents tc ON tc.recipe_id = p.target_recipe_id`;

const PULL_REQUEST_SELECT = pullRequestSelect('p.content');
const PULL_REQUEST_LIST_SELECT = pullRequestSelect(`LEFT(p.content, ${EXCERPT_LENGTH})`);

async function getPullRequest(prId) {
    const [rows] = await pool.query(`${PULL_REQUEST_SELECT} WHERE p.id = ?`, [prId]);
    return rows[0] || null;
}

async function listPullRequestsByTarget(recipeId, { offset, limit }) {
    const [rows] = await pool.query(
        `${PULL_REQUEST_LIST_SELECT} WHERE p.target_recipe_id = ? ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`,
        [recipeId, limit, offset]
    );
    return rows;
}

async function countPullRequestsByTarget(recipeId) {
    const [rows] = await pool.query(
        "SELECT COUNT(*) AS all_count, COALESCE(SUM(status = 'open'), 0) AS open_count FROM recipe_pull_requests WHERE target_recipe_id = ?",
        [recipeId]
    );
    return { all: Number(rows[0].all_count), open: Number(rows[0].open_count) };
}

async function getOpenPullRequestFrom(sourceRecipeId) {
    const [rows] = await pool.query(
        `${PULL_REQUEST_LIST_SELECT} WHERE p.source_recipe_id = ? AND p.status = 'open' ORDER BY p.created_at DESC, p.id DESC LIMIT 1`,
        [sourceRecipeId]
    );
    return rows[0] || null;
}

async function listPullRequestsByUser(userId, { offset, limit }) {
    const [rows] = await pool.query(
        `${PULL_REQUEST_LIST_SELECT} WHERE p.user_id = ? ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`,
        [userId, limit, offset]
    );
    return rows;
}

async function listPullRequestsReceived(userId, { offset, limit }) {
    const [rows] = await pool.query(
        `${PULL_REQUEST_LIST_SELECT} WHERE t.owner_id = ? ORDER BY p.status = 'open' DESC, p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`,
        [userId, limit, offset]
    );
    return rows;
}

async function countPullRequestsReceived(userId) {
    const [rows] = await pool.query(
        `SELECT COUNT(*) AS received_count
         FROM recipe_pull_requests p
         JOIN recipes t ON t.recipe_id = p.target_recipe_id
         WHERE t.owner_id = ?`,
        [userId]
    );
    return Number(rows[0].received_count);
}

async function createPullRequest(sourceRecipeId, targetRecipeId, userId, { title, content: body }) {
    const pullRequestId = await withTransaction(async (connection) => {
        const [open] = await connection.query(
            "SELECT 1 FROM recipe_pull_requests WHERE source_recipe_id = ? AND status = 'open' LIMIT 1",
            [sourceRecipeId]
        );
        if (open.length > 0) {
            throw httpError(409, 'このアレンジからの提案は、もう返事待ちです。見送ると、新しく出せます');
        }
        const [result] = await connection.query(
            `INSERT INTO recipe_pull_requests (source_recipe_id, target_recipe_id, user_id, title, content)
             VALUES (?, ?, ?, ?, ?)`,
            [sourceRecipeId, targetRecipeId, userId, title, body]
        );
        return result.insertId;
    }, sourceRecipeId);
    return getPullRequest(pullRequestId);
}

async function finishPullRequest(executor, prId, status, mergedCommit = null) {
    const timestampColumn = status === 'merged' ? 'merged_at' : 'closed_at';
    const [result] = await executor.query(
        `UPDATE recipe_pull_requests
         SET status = ?, merged_commit_hash = ?, ${timestampColumn} = NOW()
         WHERE id = ? AND status = 'open'`,
        [status, mergedCommit, prId]
    );
    return result.affectedRows > 0;
}

async function mergePullRequest(pullRequest, expectedHead, mergerId, message, feedNote) {
    return content.mergeFork({
        label: `pr-${pullRequest.id}`,
        forkRecipeId: pullRequest.source_recipe_id,
        parentRecipeId: pullRequest.target_recipe_id,
        expectedHead,
        proposerId: pullRequest.user_id,
        mergerId,
        proposalMessage: `提案: ${pullRequest.title}`,
        message,
        beforeCommit: async (connection) => {
            if (!await finishPullRequest(connection, pullRequest.id, 'merged')) {
                throw httpError(409, 'このプルリクエストは既に対応済みです');
            }
        },
        afterCommit: async (connection, commit, proposalCommit) => {
            await content.recordCommit(connection, pullRequest.target_recipe_id, proposalCommit, pullRequest.user_id);
            await connection.query('UPDATE recipe_pull_requests SET merged_commit_hash = ? WHERE id = ?', [commit, pullRequest.id]);
            await connection.query('UPDATE recipes SET base_commit = ? WHERE recipe_id = ?', [commit, pullRequest.source_recipe_id]);
            await connection.query('UPDATE recipes SET updated_at = NOW() WHERE recipe_id = ?', [pullRequest.target_recipe_id]);
            await recordEvent(connection, { recipeId: pullRequest.target_recipe_id, actorId: mergerId, kind: 'merge', message, feedNote, commit });
        }
    });
}

async function closePullRequest(pullRequest) {
    return withTransaction(
        (connection) => finishPullRequest(connection, pullRequest.id, 'closed'),
        pullRequest.target_recipe_id
    );
}

const COMMENT_SELECT = `
    SELECT c.id, c.body, c.created_at, a.user_id, a.username, a.avatar_url
    FROM recipe_pull_request_comments c
    JOIN accounts a ON a.user_id = c.user_id`;

async function listComments(pullRequestId) {
    const [rows] = await pool.query(
        `${COMMENT_SELECT} WHERE c.pull_request_id = ? ORDER BY c.id DESC LIMIT ?`,
        [pullRequestId, MAX_LISTED_COMMENTS]
    );
    return rows.reverse();
}

async function createComment(pullRequestId, userId, body) {
    const [result] = await pool.query(
        'INSERT INTO recipe_pull_request_comments (pull_request_id, user_id, body) VALUES (?, ?, ?)',
        [pullRequestId, userId, body]
    );
    const [rows] = await pool.query(`${COMMENT_SELECT} WHERE c.id = ?`, [result.insertId]);
    return rows[0];
}

module.exports = {
    getRecipeRow,
    getRecipeIdByPublicId,
    descendsFromPrivateRecipeOfOthers,
    listPopularRecipes,
    listActiveRecipes,
    searchRecipes,
    recordRecipeView,
    pickRecipesSeenLongAgo,
    pickLocalRecipes,
    listLatestArrangements,
    listFeed,
    listRecipesByOwner,
    listRecipesSharedWith,
    countOwnAndSharedRecipes,
    listFamilyIds,
    listFamilyMembers,
    listRecipesByIds,
    countRecipesByOwner,
    createRecipe,
    forkRecipe,
    readHead,
    updateRecipe,
    deleteRecipe,
    listCollaborators,
    countCollaborators,
    addCollaborator,
    setCollaboratorRole,
    removeCollaborator,
    isRecipeStarred,
    setRecipeStar,
    getPullRequest,
    listPullRequestsByTarget,
    countPullRequestsByTarget,
    getOpenPullRequestFrom,
    listPullRequestsByUser,
    listPullRequestsReceived,
    countPullRequestsReceived,
    createPullRequest,
    mergePullRequest,
    closePullRequest,
    listComments,
    createComment
};
