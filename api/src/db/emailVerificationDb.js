const { pool } = require('./pool');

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

module.exports = {
    insertPendingRegistration,
    getPendingRegistration,
    deletePendingRegistration,
    replacePasswordReset,
    takePasswordResetUserId
};
