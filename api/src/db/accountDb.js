const { pool } = require('./pool');
const { withTransaction } = require('./transaction');

const ACCOUNT_COLUMNS = ['user_id', 'username', 'email', 'avatar_url', 'bio', 'is_active', 'created_at', 'updated_at'];

const TOKEN_TOUCH_INTERVAL_HOURS = 1;

function accountColumns(alias) {
    return ACCOUNT_COLUMNS.map((column) => `${alias}.${column}`).join(', ');
}

async function createAccount(username, email, passwordHash) {
    const userId = await withTransaction(async (connection) => {
        const [result] = await connection.execute(
            'INSERT INTO accounts (username, email) VALUES (?, ?)',
            [username, email]
        );
        await connection.execute(
            'INSERT INTO account_credentials (user_id, password_hash) VALUES (?, ?)',
            [result.insertId, passwordHash]
        );
        return result.insertId;
    });
    return await getAccountById(userId);
}

async function getAccountById(userId) {
    const [rows] = await pool.execute(
        `SELECT ${accountColumns('a')} FROM accounts a WHERE a.user_id = ?`,
        [userId]
    );
    return rows[0] || null;
}

async function getAccountByUsername(username) {
    const [rows] = await pool.execute(
        `SELECT ${accountColumns('a')} FROM accounts a WHERE a.username = ?`,
        [username]
    );
    return rows[0] || null;
}

async function getAccountCredentialsByUsername(username) {
    const [rows] = await pool.execute(
        `SELECT ${accountColumns('a')}, c.password_hash
         FROM accounts a
         JOIN account_credentials c ON c.user_id = a.user_id
         WHERE a.username = ?`,
        [username]
    );
    return rows[0] || null;
}

async function insertAccessToken(userId, name, tokenHash, ttlDays) {
    await pool.execute(
        `INSERT INTO auth_tokens (user_id, name, token_hash, expires_at)
         VALUES (?, ?, ?, NOW() + INTERVAL ? DAY)`,
        [userId, name, tokenHash, ttlDays]
    );
}

async function deleteAccessToken(tokenHash) {
    await pool.execute('DELETE FROM auth_tokens WHERE token_hash = ?', [tokenHash]);
}

async function deleteExpiredAccessTokens(userId) {
    await pool.execute('DELETE FROM auth_tokens WHERE user_id = ? AND expires_at <= NOW()', [userId]);
}

async function getAccountByTokenHash(tokenHash) {
    const [rows] = await pool.execute(
        `SELECT ${accountColumns('a')}
         FROM auth_tokens t
         JOIN accounts a ON a.user_id = t.user_id
         WHERE t.token_hash = ? AND t.expires_at > NOW()`,
        [tokenHash]
    );
    return rows[0] || null;
}

async function touchAccessToken(tokenHash) {
    await pool.execute(
        `UPDATE auth_tokens
         SET last_used_at = NOW()
         WHERE token_hash = ?
           AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL ${TOKEN_TOUCH_INTERVAL_HOURS} HOUR)`,
        [tokenHash]
    );
}

const PROFILE_FIELDS = ['avatar_url', 'bio'];

async function updateProfileFields(userId, fields) {
    const entries = PROFILE_FIELDS.filter((key) => key in fields).map((key) => [key, fields[key]]);
    if (entries.length > 0) {
        await pool.query(
            `UPDATE accounts SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE user_id = ?`,
            [...entries.map(([, value]) => value), userId]
        );
    }
    return getAccountById(userId);
}

async function getAccountStats(userId, viewerId = null) {
    const [rows] = await pool.query(
        `SELECT
            (SELECT COUNT(*) FROM recipes WHERE owner_id = ? AND visibility = 'public' AND parent_recipe_id IS NULL) AS recipes_count,
            (SELECT COUNT(*) FROM recipes WHERE owner_id = ? AND visibility = 'public' AND parent_recipe_id IS NOT NULL) AS arrangements_count,
            (SELECT COUNT(*) FROM recipe_stars s JOIN recipes r ON r.recipe_id = s.recipe_id
              WHERE r.owner_id = ? AND r.visibility = 'public') AS stars_received,
            (SELECT COUNT(*) FROM account_follows WHERE followee_id = ?) AS followers_count,
            (SELECT COUNT(*) FROM account_follows WHERE follower_id = ?) AS following_count,
            (SELECT COUNT(*) FROM recipe_pull_requests WHERE user_id = ? AND status = 'merged') AS proposals_merged,
            (SELECT COUNT(*) FROM recipe_pull_requests WHERE user_id = ? AND status = 'closed') AS proposals_closed,
            (SELECT COUNT(*) FROM recipe_pull_requests WHERE user_id = ? AND status = 'open') AS proposals_open,
            EXISTS (SELECT 1 FROM account_follows WHERE follower_id = ? AND followee_id = ?) AS followed_by_viewer`,
        [userId, userId, userId, userId, userId, userId, userId, userId, viewerId ?? 0, userId]
    );
    const row = rows[0];
    return Object.fromEntries(Object.entries(row).map(([key, value]) => (
        [key, key === 'followed_by_viewer' ? Boolean(Number(value)) : Number(value)]
    )));
}

async function setFollow(followerId, followeeId, following) {
    if (following) {
        await pool.execute('INSERT IGNORE INTO account_follows (follower_id, followee_id) VALUES (?, ?)', [followerId, followeeId]);
    } else {
        await pool.execute('DELETE FROM account_follows WHERE follower_id = ? AND followee_id = ?', [followerId, followeeId]);
    }
}

async function searchAccounts(query, limit) {
    const pattern = `%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    const [rows] = await pool.query(
        `SELECT a.user_id, a.username, a.avatar_url
         FROM accounts a
         WHERE a.is_active AND a.username LIKE ?
         ORDER BY a.username = ? DESC, a.username
         LIMIT ?`,
        [pattern, query, limit]
    );
    return rows;
}

function toKitchen(row) {
    const parse = (value) => (typeof value === 'string' ? JSON.parse(value) : value);
    return {
        id: row.id,
        name: row.name,
        servings: row.servings,
        heat_sources: parse(row.heat_sources),
        tools: parse(row.tools)
    };
}

async function listKitchens(userId) {
    const [rows] = await pool.query('SELECT * FROM account_kitchens WHERE user_id = ? ORDER BY id', [userId]);
    return rows.map(toKitchen);
}

async function countKitchens(userId) {
    const [rows] = await pool.query('SELECT COUNT(*) AS count FROM account_kitchens WHERE user_id = ?', [userId]);
    return Number(rows[0].count);
}

async function createKitchen(userId, { name, servings, heat_sources, tools }) {
    const [result] = await pool.query(
        'INSERT INTO account_kitchens (user_id, name, servings, heat_sources, tools) VALUES (?, ?, ?, ?, ?)',
        [userId, name, servings, JSON.stringify(heat_sources), JSON.stringify(tools)]
    );
    const [rows] = await pool.query('SELECT * FROM account_kitchens WHERE id = ?', [result.insertId]);
    return toKitchen(rows[0]);
}

async function updateKitchen(userId, kitchenId, { name, servings, heat_sources, tools }) {
    const [result] = await pool.query(
        `UPDATE account_kitchens SET name = ?, servings = ?, heat_sources = ?, tools = ?
         WHERE id = ? AND user_id = ?`,
        [name, servings, JSON.stringify(heat_sources), JSON.stringify(tools), kitchenId, userId]
    );
    if (result.affectedRows === 0) {
        return null;
    }
    const [rows] = await pool.query('SELECT * FROM account_kitchens WHERE id = ?', [kitchenId]);
    return toKitchen(rows[0]);
}

async function deleteKitchen(userId, kitchenId) {
    const [result] = await pool.query('DELETE FROM account_kitchens WHERE id = ? AND user_id = ?', [kitchenId, userId]);
    return result.affectedRows > 0;
}

async function listFollowing(userId) {
    const [rows] = await pool.query(
        `SELECT a.user_id, a.username, a.avatar_url, a.bio
         FROM account_follows f JOIN accounts a ON a.user_id = f.followee_id
         WHERE f.follower_id = ? AND a.is_active
         ORDER BY f.created_at DESC`,
        [userId]
    );
    return rows;
}

async function listFollowers(userId) {
    const [rows] = await pool.query(
        `SELECT a.user_id, a.username, a.avatar_url, a.bio
         FROM account_follows f JOIN accounts a ON a.user_id = f.follower_id
         WHERE f.followee_id = ? AND a.is_active
         ORDER BY f.created_at DESC`,
        [userId]
    );
    return rows;
}

module.exports = {
    createAccount,
    getAccountById,
    updateProfileFields,
    getAccountStats,
    setFollow,
    listFollowing,
    listFollowers,
    listKitchens,
    countKitchens,
    createKitchen,
    updateKitchen,
    deleteKitchen,
    searchAccounts,
    getAccountByUsername,
    getAccountCredentialsByUsername,
    insertAccessToken,
    deleteAccessToken,
    deleteExpiredAccessTokens,
    getAccountByTokenHash,
    touchAccessToken
};
