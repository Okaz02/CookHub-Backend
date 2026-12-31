const { pool } = require('./pool');
const { withTransaction } = require('./transaction');
const { uploadedImageOrNull } = require('../utils/imageUrl');
const { comparableUsername } = require('../utils/comparableUsername');
const { escapeLike } = require('../utils/escapeLike');

const ACCOUNT_COLUMNS = 'a.user_id, a.username, a.email, a.avatar_url, a.bio, a.is_active, a.created_at, a.updated_at';

const TOKEN_TOUCH_INTERVAL_HOURS = 1;

function withoutExternalAvatar(row) {
    return { ...row, avatar_url: uploadedImageOrNull(row.avatar_url) };
}

async function createAccount(username, email, passwordHash) {
    const userId = await withTransaction(async (connection) => {
        const [result] = await connection.execute(
            'INSERT INTO accounts (username, comparable_username, email) VALUES (?, ?, ?)',
            [username, comparableUsername(username), email]
        );
        await connection.execute(
            'INSERT INTO account_credentials (user_id, password_hash) VALUES (?, ?)',
            [result.insertId, passwordHash]
        );
        return result.insertId;
    });
    return getAccountById(userId);
}

async function isUsernameOrEmailTaken(username, email) {
    const [rows] = await pool.execute(
        'SELECT 1 FROM accounts WHERE username = ? OR comparable_username = ? OR email = ? LIMIT 1',
        [username, comparableUsername(username), email]
    );
    return rows.length > 0;
}

async function getAccountById(userId) {
    const [rows] = await pool.execute(
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts a WHERE a.user_id = ?`,
        [userId]
    );
    return rows[0] ? withoutExternalAvatar(rows[0]) : null;
}

async function getAccountByUsername(username) {
    const [rows] = await pool.execute(
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts a WHERE a.username = ?`,
        [username]
    );
    return rows[0] ? withoutExternalAvatar(rows[0]) : null;
}

async function getAccountCredentialsByUsername(username) {
    const [rows] = await pool.execute(
        `SELECT ${ACCOUNT_COLUMNS}, c.password_hash
         FROM accounts a
         JOIN account_credentials c ON c.user_id = a.user_id
         WHERE a.username = ?`,
        [username]
    );
    return rows[0] ? withoutExternalAvatar(rows[0]) : null;
}

async function getLoginAccountByEmail(email) {
    const [rows] = await pool.execute(
        `SELECT a.user_id, a.username, a.email
         FROM accounts a
         JOIN account_credentials c ON c.user_id = a.user_id
         WHERE LOWER(a.email) = LOWER(?) AND a.is_active
         ORDER BY a.email = ? DESC, a.user_id
         LIMIT 1`,
        [email, email]
    );
    return rows[0] ?? null;
}

async function replacePassword(connection, userId, passwordHash) {
    await connection.execute('UPDATE account_credentials SET password_hash = ? WHERE user_id = ?', [passwordHash, userId]);
    await connection.execute('DELETE FROM auth_tokens WHERE user_id = ?', [userId]);
}

async function insertPendingRegistration({ registrationIdHash, codeHash, username, email, passwordHash, ttlMinutes }) {
    await pool.execute('DELETE FROM pending_registrations WHERE expires_at <= NOW()');
    await pool.execute(
        `INSERT INTO pending_registrations (registration_id_hash, code_hash, username, email, password_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, NOW() + INTERVAL ? MINUTE)`,
        [registrationIdHash, codeHash, username, email, passwordHash, ttlMinutes]
    );
}

async function getPendingRegistration(registrationIdHash, codeHash) {
    const [rows] = await pool.execute(
        `SELECT username, email, password_hash
         FROM pending_registrations
         WHERE registration_id_hash = ? AND code_hash = ? AND expires_at > NOW()`,
        [registrationIdHash, codeHash]
    );
    return rows[0] ?? null;
}

async function deletePendingRegistration(registrationIdHash) {
    await pool.execute('DELETE FROM pending_registrations WHERE registration_id_hash = ?', [registrationIdHash]);
}

async function replacePasswordReset({ resetIdHash, codeHash, userId, ttlMinutes }) {
    await pool.execute('DELETE FROM password_resets WHERE user_id = ? OR expires_at <= NOW()', [userId]);
    await pool.execute(
        `INSERT INTO password_resets (reset_id_hash, code_hash, user_id, expires_at)
         VALUES (?, ?, ?, NOW() + INTERVAL ? MINUTE)`,
        [resetIdHash, codeHash, userId, ttlMinutes]
    );
}

async function takePasswordResetUserId(connection, resetIdHash, codeHash) {
    const [rows] = await connection.execute(
        'SELECT user_id FROM password_resets WHERE reset_id_hash = ? AND code_hash = ? AND expires_at > NOW()',
        [resetIdHash, codeHash]
    );
    if (!rows[0]) {
        return null;
    }
    await connection.execute('DELETE FROM password_resets WHERE user_id = ?', [rows[0].user_id]);
    return rows[0].user_id;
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
        `SELECT ${ACCOUNT_COLUMNS},
                (t.last_used_at IS NULL OR t.last_used_at < NOW() - INTERVAL ${TOKEN_TOUCH_INTERVAL_HOURS} HOUR) AS is_touch_due
         FROM auth_tokens t
         JOIN accounts a ON a.user_id = t.user_id
         WHERE t.token_hash = ? AND t.expires_at > NOW()`,
        [tokenHash]
    );
    if (!rows[0]) {
        return null;
    }
    const { is_touch_due: isTouchDue, ...account } = rows[0];
    return { account: withoutExternalAvatar(account), isTouchDue: Boolean(isTouchDue) };
}

async function touchAccessToken(tokenHash) {
    await pool.execute('UPDATE auth_tokens SET last_used_at = NOW() WHERE token_hash = ?', [tokenHash]);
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

async function listAccountStats(userIds, viewerId = null) {
    if (userIds.length === 0) {
        return new Map();
    }
    const [rows] = await pool.query(
        `SELECT a.user_id,
            (SELECT COUNT(*) FROM recipes WHERE owner_id = a.user_id AND visibility = 'public' AND parent_recipe_id IS NULL) AS recipes_count,
            (SELECT COUNT(*) FROM recipes WHERE owner_id = a.user_id AND visibility = 'public' AND parent_recipe_id IS NOT NULL) AS arrangements_count,
            (SELECT COUNT(*) FROM recipe_stars s JOIN recipes r ON r.recipe_id = s.recipe_id
              WHERE r.owner_id = a.user_id AND r.visibility = 'public') AS stars_received,
            (SELECT COUNT(*) FROM account_follows f JOIN accounts follower ON follower.user_id = f.follower_id
              WHERE f.followee_id = a.user_id AND follower.is_active) AS followers_count,
            (SELECT COUNT(*) FROM account_follows f JOIN accounts followee ON followee.user_id = f.followee_id
              WHERE f.follower_id = a.user_id AND followee.is_active) AS following_count,
            (SELECT COUNT(*) FROM recipe_pull_requests WHERE user_id = a.user_id AND status = 'merged') AS proposals_merged,
            (SELECT COUNT(*) FROM recipe_pull_requests WHERE user_id = a.user_id AND status = 'closed') AS proposals_closed,
            (SELECT COUNT(*) FROM recipe_pull_requests WHERE user_id = a.user_id AND status = 'open') AS proposals_open,
            EXISTS (SELECT 1 FROM account_follows WHERE follower_id = ? AND followee_id = a.user_id) AS followed_by_viewer
         FROM accounts a
         WHERE a.user_id IN (?)`,
        [viewerId ?? 0, userIds]
    );
    return new Map(rows.map(({ user_id: userId, ...row }) => [
        userId,
        Object.fromEntries(Object.entries(row).map(([key, value]) => (
            [key, key === 'followed_by_viewer' ? Boolean(Number(value)) : Number(value)]
        )))
    ]));
}

async function getAccountStats(userId, viewerId = null) {
    return (await listAccountStats([userId], viewerId)).get(userId);
}

async function setFollow(followerId, followeeId, following) {
    if (following) {
        await pool.execute('INSERT IGNORE INTO account_follows (follower_id, followee_id) VALUES (?, ?)', [followerId, followeeId]);
    } else {
        await pool.execute('DELETE FROM account_follows WHERE follower_id = ? AND followee_id = ?', [followerId, followeeId]);
    }
}

async function searchAccounts(query, limit) {
    const pattern = `%${escapeLike(query)}%`;
    const [rows] = await pool.query(
        `SELECT a.user_id, a.username, a.avatar_url
         FROM accounts a
         WHERE a.is_active AND a.username LIKE ?
         ORDER BY a.username = ? DESC, a.username
         LIMIT ?`,
        [pattern, query, limit]
    );
    return rows.map(withoutExternalAvatar);
}

function toKitchen(row) {
    const parse = (value) => (typeof value === 'string' ? JSON.parse(value) : value);
    return {
        id: row.id,
        name: row.name,
        servings: row.servings,
        tools: [...new Set(parse(row.tools))]
    };
}

async function listKitchens(userId) {
    const [rows] = await pool.query('SELECT * FROM account_kitchens WHERE user_id = ? ORDER BY id', [userId]);
    return rows.map(toKitchen);
}

async function countKitchens(userId) {
    const [rows] = await pool.query('SELECT COUNT(*) AS kitchen_count FROM account_kitchens WHERE user_id = ?', [userId]);
    return Number(rows[0].kitchen_count);
}

async function createKitchen(userId, { name, servings, tools }) {
    const [result] = await pool.query(
        'INSERT INTO account_kitchens (user_id, name, servings, tools) VALUES (?, ?, ?, ?)',
        [userId, name, servings, JSON.stringify(tools)]
    );
    const [rows] = await pool.query('SELECT * FROM account_kitchens WHERE id = ?', [result.insertId]);
    return toKitchen(rows[0]);
}

async function updateKitchen(userId, kitchenId, { name, servings, tools }) {
    const [result] = await pool.query(
        `UPDATE account_kitchens SET name = ?, servings = ?, tools = ?
         WHERE id = ? AND user_id = ?`,
        [name, servings, JSON.stringify(tools), kitchenId, userId]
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

async function listFollowing(userId, { offset, limit }) {
    const [rows] = await pool.query(
        `SELECT a.user_id, a.username, a.avatar_url, a.bio
         FROM account_follows f JOIN accounts a ON a.user_id = f.followee_id
         WHERE f.follower_id = ? AND a.is_active
         ORDER BY f.created_at DESC, a.user_id DESC
         LIMIT ? OFFSET ?`,
        [userId, limit, offset]
    );
    return rows.map(withoutExternalAvatar);
}

async function listFollowers(userId, { offset, limit }) {
    const [rows] = await pool.query(
        `SELECT a.user_id, a.username, a.avatar_url, a.bio
         FROM account_follows f JOIN accounts a ON a.user_id = f.follower_id
         WHERE f.followee_id = ? AND a.is_active
         ORDER BY f.created_at DESC, a.user_id DESC
         LIMIT ? OFFSET ?`,
        [userId, limit, offset]
    );
    return rows.map(withoutExternalAvatar);
}

module.exports = {
    createAccount,
    isUsernameOrEmailTaken,
    getLoginAccountByEmail,
    replacePassword,
    insertPendingRegistration,
    getPendingRegistration,
    deletePendingRegistration,
    replacePasswordReset,
    takePasswordResetUserId,
    updateProfileFields,
    listAccountStats,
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
