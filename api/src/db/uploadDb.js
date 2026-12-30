const { pool } = require('./pool');

async function insertUpload(objectKey, userId, bytes) {
    await pool.query('INSERT INTO uploads (object_key, user_id, bytes) VALUES (?, ?, ?)', [objectKey, userId, bytes]);
}

async function deleteUpload(objectKey) {
    await pool.query('DELETE FROM uploads WHERE object_key = ?', [objectKey]);
}

async function sumUploadedBytes(userId) {
    const [rows] = await pool.query('SELECT COALESCE(SUM(bytes), 0) AS total FROM uploads WHERE user_id = ?', [userId]);
    return Number(rows[0].total);
}

module.exports = { insertUpload, deleteUpload, sumUploadedBytes };
