const { pool } = require('./pool');
const { httpError } = require('../utils/httpError');
const { withTransaction, withVersionedTransaction } = require('./transaction');
const content = require('./recipeContentDb');
const { generatePublicId } = require('../utils/publicId');

function collaboratorIdsColumn(recipeAlias, role = null) {
    const roleFilter = role ? ` AND c.role = '${role}'` : '';
    return `(SELECT GROUP_CONCAT(c.user_id) FROM recipe_collaborators c WHERE c.recipe_id = ${recipeAlias}.recipe_id${roleFilter})`;
}

const RECIPE_SELECT = `
    SELECT r.recipe_id,
           r.public_id,
           r.parent_recipe_id,
           (SELECT pr.public_id FROM recipes pr WHERE pr.recipe_id = r.parent_recipe_id) AS parent_public_id,
           r.visibility,
           r.base_commit,
           r.created_at,
           r.updated_at,
           rc.title,
           rc.description,
           rc.thumbnail,
           rc.servings,
           a.user_id,
           a.username,
           a.avatar_url,
           (SELECT COUNT(*) FROM recipe_stars st WHERE st.recipe_id = r.recipe_id) AS stars_count,
           (SELECT COUNT(*) FROM recipe_events ev WHERE ev.recipe_id = r.recipe_id) AS changes_count,
           (SELECT COUNT(*) FROM recipes ch WHERE ch.parent_recipe_id = r.recipe_id AND ch.visibility = 'public') AS arrangements_count,
           (SELECT ev.message FROM recipe_events ev WHERE ev.recipe_id = r.recipe_id ORDER BY ev.id DESC LIMIT 1) AS last_change,
           ${collaboratorIdsColumn('r')} AS collaborator_ids,
           ${collaboratorIdsColumn('r', 'editor')} AS editor_ids
    FROM recipes r
    JOIN recipe_contents rc ON rc.recipe_id = r.recipe_id
    JOIN accounts a ON a.user_id = r.owner_id`;

const VISIBLE_TO = `(r.visibility = 'public' OR r.owner_id = ?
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

async function getRecipeDetail(recipeId) {
    const row = await getRecipeRow(recipeId);
    if (!row) {
        return null;
    }
    const [recipeContent, commits] = await Promise.all([
        content.readContent(pool, recipeId),
        content.listCommits(recipeId, 1)
    ]);
    return { ...row, ...recipeContent, latest_commit: commits[0] || null };
}

async function listPopularRecipes(limit) {
    const [rows] = await pool.query(
        `${RECIPE_SELECT}
         WHERE r.visibility = 'public'
         ORDER BY stars_count DESC, r.updated_at DESC
         LIMIT ?`,
        [limit]
    );
    return rows;
}

function escapeLike(value) {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// heat: works with any of these heat sources.
// tools: lists tools, all of them in this set; recipes with no tools listed are left out (empty = no filter).
async function searchRecipes({ q, heat, tools, servings = null }, viewerId, limit) {
    const conditions = [VISIBLE_TO];
    const params = [...visibleParams(viewerId)];

    if (q) {
        const pattern = `%${escapeLike(q)}%`;
        conditions.push(`(rc.title LIKE ? OR rc.description LIKE ? OR a.username LIKE ?
            OR EXISTS (SELECT 1 FROM recipe_ingredients i WHERE i.recipe_id = r.recipe_id AND i.name LIKE ?))`);
        params.push(pattern, pattern, pattern, pattern);
    }
    if (heat.length > 0) {
        conditions.push("EXISTS (SELECT 1 FROM recipe_tools t WHERE t.recipe_id = r.recipe_id AND t.kind = 'heat' AND t.name IN (?))");
        params.push(heat);
    }
    if (tools.length > 0) {
        conditions.push("EXISTS (SELECT 1 FROM recipe_tools t WHERE t.recipe_id = r.recipe_id AND t.kind = 'tool')");
        conditions.push("NOT EXISTS (SELECT 1 FROM recipe_tools t WHERE t.recipe_id = r.recipe_id AND t.kind = 'tool' AND t.name NOT IN (?))");
        params.push(tools);
    }
    if (servings !== null) {
        conditions.push('rc.servings = ?');
        params.push(servings);
    }

    const [rows] = await pool.query(
        `${RECIPE_SELECT}
         WHERE ${conditions.join(' AND ')}
         ORDER BY stars_count DESC, r.updated_at DESC
         LIMIT ?`,
        [...params, limit]
    );
    return rows;
}


const RECENT_ACTIVITY = `(
    (SELECT COUNT(*) FROM recipe_events ae WHERE ae.recipe_id = r.recipe_id AND ae.created_at > NOW() - INTERVAL ? DAY)
    + (SELECT COUNT(*) FROM recipes ac WHERE ac.parent_recipe_id = r.recipe_id AND ac.visibility = 'public'
       AND ac.created_at > NOW() - INTERVAL ? DAY))`;

async function listActiveRecipes(days, limit) {
    const [rows] = await pool.query(
        `${RECIPE_SELECT}
         WHERE r.visibility = 'public' AND ${RECENT_ACTIVITY} > 0
         ORDER BY ${RECENT_ACTIVITY} DESC, r.updated_at DESC
         LIMIT ?`,
        [days, days, days, days, limit]
    );
    return rows;
}

async function listFeed(userId, limit) {
    const [rows] = await pool.query(
        `SELECT e.id, r.public_id, e.kind, e.message, e.commit_hash, e.created_at,
                a.user_id, a.username, a.avatar_url,
                rc.title, rc.thumbnail
         FROM recipe_events e
         JOIN account_follows f ON f.followee_id = e.actor_id AND f.follower_id = ?
         JOIN accounts a ON a.user_id = e.actor_id
         JOIN recipes r ON r.recipe_id = e.recipe_id
         JOIN recipe_contents rc ON rc.recipe_id = e.recipe_id
         WHERE r.visibility = 'public'
         ORDER BY e.id DESC
         LIMIT ?`,
        [userId, limit]
    );
    return rows;
}

async function recordEvent(connection, { recipeId, actorId, kind, message, commit }) {
    await connection.query(
        'INSERT INTO recipe_events (recipe_id, actor_id, kind, message, commit_hash) VALUES (?, ?, ?, ?, ?)',
        [recipeId, actorId, kind, message.slice(0, 255), commit]
    );
}

async function listRecipesByOwner(ownerId, viewerId) {
    const [rows] = await pool.query(
        `${RECIPE_SELECT}
         WHERE r.owner_id = ? AND ${VISIBLE_TO}
         ORDER BY r.updated_at DESC`,
        [ownerId, ...visibleParams(viewerId)]
    );
    return rows;
}

async function listRecipesSharedWith(userId) {
    const [rows] = await pool.query(
        `${RECIPE_SELECT}
         JOIN recipe_collaborators m ON m.recipe_id = r.recipe_id AND m.user_id = ?
         ORDER BY r.updated_at DESC`,
        [userId]
    );
    return rows;
}

async function listRecipesByParentIds(parentIds) {
    if (parentIds.length === 0) {
        return [];
    }
    const [rows] = await pool.query(
        `${RECIPE_SELECT} WHERE r.parent_recipe_id IN (?) ORDER BY r.created_at`,
        [parentIds]
    );
    return rows;
}

async function createRecipe(ownerId, { visibility, ...recipeContent }, message) {
    const { result: recipeId, commit } = await withVersionedTransaction(ownerId, message, async (connection) => {
        const [result] = await connection.query(
            'INSERT INTO recipes (public_id, owner_id, visibility) VALUES (?, ?, ?)',
            [generatePublicId(), ownerId, visibility]
        );
        await content.writeContent(connection, result.insertId, recipeContent);
        return result.insertId;
    }, (connection, id, created) => recordEvent(connection, { recipeId: id, actorId: ownerId, kind: 'create', message, commit: created }));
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
    }, async (connection, forkId, forkCommit) => {
        await connection.query(
            'UPDATE recipes SET base_commit = ? WHERE recipe_id = ?',
            [forkCommit ?? await content.headCommit(connection), forkId]
        );
        await recordEvent(connection, { recipeId: forkId, actorId: ownerId, kind: 'arrange', message, commit: forkCommit });
    });
    return { recipeId, commit };
}

async function updateRecipe(recipeId, actorId, { visibility, ...recipeContent }, message, eventKind = 'update') {
    const { commit } = await withVersionedTransaction(actorId, message, async (connection) => {
        await connection.query(
            'UPDATE recipes SET visibility = COALESCE(?, visibility), updated_at = NOW() WHERE recipe_id = ?',
            [visibility ?? null, recipeId]
        );
        await content.writeContent(connection, recipeId, recipeContent);
    }, async (connection, result, updated) => {
        if (updated) {
            await recordEvent(connection, { recipeId, actorId, kind: eventKind, message, commit: updated });
        }
    });
    return { commit };
}

async function deleteRecipe(recipeId, actorId, message) {
    const { commit } = await withVersionedTransaction(actorId, message, async (connection) => {
        await content.deleteContent(connection, recipeId);
        const proposals = `SELECT id FROM recipe_pull_requests WHERE target_recipe_id = ? OR source_recipe_id = ?`;
        await connection.query(`DELETE FROM recipe_pull_request_comments WHERE pull_request_id IN (${proposals})`, [recipeId, recipeId]);
        await connection.query(`DELETE FROM recipe_pull_request_issues WHERE pull_request_id IN (${proposals})`, [recipeId, recipeId]);
        await connection.query(
            'DELETE FROM recipe_pull_request_issues WHERE issue_id IN (SELECT id FROM recipe_issues WHERE recipe_id = ?)',
            [recipeId]
        );
        for (const table of ['recipe_issues', 'recipe_stars', 'recipe_collaborators', 'recipe_events']) {
            await connection.query(`DELETE FROM ${table} WHERE recipe_id = ?`, [recipeId]);
        }
        await connection.query(
            'DELETE FROM recipe_pull_requests WHERE target_recipe_id = ? OR source_recipe_id = ?',
            [recipeId, recipeId]
        );
        await connection.query('DELETE FROM recipes WHERE recipe_id = ?', [recipeId]);
        await connection.query(
            'UPDATE recipes SET parent_recipe_id = NULL, base_commit = NULL WHERE parent_recipe_id = ?',
            [recipeId]
        );
    });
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

const PULL_REQUEST_SELECT = `
    SELECT p.*,
           a.username,
           a.avatar_url,
           s.public_id AS source_public_id,
           sc.title AS source_title,
           s.owner_id AS source_owner_id,
           s.visibility AS source_visibility,
           s.base_commit AS source_base_commit,
           ${collaboratorIdsColumn('s')} AS source_collaborator_ids,
           t.public_id AS target_public_id,
           tc.title AS target_title,
           t.owner_id AS target_owner_id,
           t.visibility AS target_visibility,
           ${collaboratorIdsColumn('t')} AS target_collaborator_ids
    FROM recipe_pull_requests p
    JOIN accounts a ON a.user_id = p.user_id
    JOIN recipes s ON s.recipe_id = p.source_recipe_id
    JOIN recipe_contents sc ON sc.recipe_id = p.source_recipe_id
    JOIN recipes t ON t.recipe_id = p.target_recipe_id
    JOIN recipe_contents tc ON tc.recipe_id = p.target_recipe_id`;

async function getPullRequest(prId) {
    const [rows] = await pool.query(`${PULL_REQUEST_SELECT} WHERE p.id = ?`, [prId]);
    return rows[0] || null;
}

async function listPullRequestsByTarget(recipeId) {
    const [rows] = await pool.query(`${PULL_REQUEST_SELECT} WHERE p.target_recipe_id = ? ORDER BY p.created_at DESC`, [recipeId]);
    return rows;
}

async function listPullRequestsByUser(userId) {
    const [rows] = await pool.query(`${PULL_REQUEST_SELECT} WHERE p.user_id = ? ORDER BY p.created_at DESC`, [userId]);
    return rows;
}

async function listPullRequestsReceived(userId) {
    const [rows] = await pool.query(
        `${PULL_REQUEST_SELECT} WHERE t.owner_id = ? ORDER BY p.status = 'open' DESC, p.created_at DESC`,
        [userId]
    );
    return rows;
}

async function createPullRequest(sourceRecipeId, targetRecipeId, userId, { title, content: body }) {
    const [result] = await pool.query(
        `INSERT INTO recipe_pull_requests (source_recipe_id, target_recipe_id, user_id, title, content)
         VALUES (?, ?, ?, ?, ?)`,
        [sourceRecipeId, targetRecipeId, userId, title, body]
    );
    return getPullRequest(result.insertId);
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

async function mergePullRequest(pullRequest, mergerId, message) {
    return content.mergeFork({
        label: `pr-${pullRequest.id}`,
        forkRecipeId: pullRequest.source_recipe_id,
        parentRecipeId: pullRequest.target_recipe_id,
        baseCommit: pullRequest.source_base_commit,
        proposerId: pullRequest.user_id,
        mergerId,
        proposalMessage: `提案: ${pullRequest.title}`,
        message,
        beforeCommit: async (connection) => {
            if (!await finishPullRequest(connection, pullRequest.id, 'merged')) {
                throw httpError(409, 'このプルリクエストは既に対応済みです');
            }
        },
        afterCommit: async (connection, commit) => {
            await connection.query('UPDATE recipe_pull_requests SET merged_commit_hash = ? WHERE id = ?', [commit, pullRequest.id]);
            await connection.query('UPDATE recipes SET base_commit = ? WHERE recipe_id = ?', [commit, pullRequest.source_recipe_id]);
            await connection.query('UPDATE recipes SET updated_at = NOW() WHERE recipe_id = ?', [pullRequest.target_recipe_id]);
            await recordEvent(connection, { recipeId: pullRequest.target_recipe_id, actorId: mergerId, kind: 'merge', message, commit });
            await connection.query(
                `UPDATE recipe_issues SET status = 'closed', closed_at = NOW()
                 WHERE status = 'open' AND id IN (SELECT issue_id FROM recipe_pull_request_issues WHERE pull_request_id = ?)`,
                [pullRequest.id]
            );
        }
    });
}

async function closePullRequest(prId) {
    return withTransaction((connection) => finishPullRequest(connection, prId, 'closed'));
}

const ISSUE_SELECT = `
    SELECT i.id, i.recipe_id, i.commit_hash, i.servings, i.saltiness, i.sweetness, i.content,
           i.status, i.created_at, i.closed_at, a.user_id, a.username, a.avatar_url
    FROM recipe_issues i
    JOIN accounts a ON a.user_id = i.user_id`;

async function getIssue(issueId) {
    const [rows] = await pool.query(`${ISSUE_SELECT} WHERE i.id = ?`, [issueId]);
    return rows[0] || null;
}

async function createIssue(recipeId, userId, { commit_hash, servings, saltiness, sweetness, content: body }) {
    const [result] = await pool.query(
        `INSERT INTO recipe_issues (recipe_id, user_id, commit_hash, servings, saltiness, sweetness, content)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [recipeId, userId, commit_hash, servings, saltiness, sweetness, body]
    );
    return getIssue(result.insertId);
}

async function listIssues(recipeId) {
    const [rows] = await pool.query(`${ISSUE_SELECT} WHERE i.recipe_id = ? ORDER BY i.id DESC`, [recipeId]);
    return rows;
}

async function closeIssue(issueId) {
    const [result] = await pool.query(
        "UPDATE recipe_issues SET status = 'closed', closed_at = NOW() WHERE id = ? AND status = 'open'",
        [issueId]
    );
    return result.affectedRows > 0;
}

async function linkIssues(pullRequestId, issueIds) {
    if (issueIds.length > 0) {
        await pool.query(
            'INSERT IGNORE INTO recipe_pull_request_issues (pull_request_id, issue_id) VALUES ?',
            [issueIds.map((issueId) => [pullRequestId, issueId])]
        );
    }
}

async function listLinkedIssues(pullRequestId) {
    const [rows] = await pool.query(
        `${ISSUE_SELECT}
         JOIN recipe_pull_request_issues l ON l.issue_id = i.id
         WHERE l.pull_request_id = ?
         ORDER BY i.id`,
        [pullRequestId]
    );
    return rows;
}

const COMMENT_SELECT = `
    SELECT c.id, c.body, c.created_at, a.user_id, a.username, a.avatar_url
    FROM recipe_pull_request_comments c
    JOIN accounts a ON a.user_id = c.user_id`;

async function listComments(pullRequestId) {
    const [rows] = await pool.query(`${COMMENT_SELECT} WHERE c.pull_request_id = ? ORDER BY c.id`, [pullRequestId]);
    return rows;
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
    getRecipeDetail,
    listPopularRecipes,
    listActiveRecipes,
    searchRecipes,
    listFeed,
    listRecipesByOwner,
    listRecipesSharedWith,
    listRecipesByParentIds,
    createRecipe,
    forkRecipe,
    updateRecipe,
    deleteRecipe,
    listCollaborators,
    addCollaborator,
    setCollaboratorRole,
    removeCollaborator,
    isRecipeStarred,
    setRecipeStar,
    getPullRequest,
    listPullRequestsByTarget,
    listPullRequestsByUser,
    listPullRequestsReceived,
    createPullRequest,
    mergePullRequest,
    closePullRequest,
    createIssue,
    getIssue,
    listIssues,
    closeIssue,
    linkIssues,
    listLinkedIssues,
    listComments,
    createComment
};
