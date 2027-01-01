const crypto = require('crypto');
const { pool } = require('./pool');

async function countRateLimitHits(bucketKey, windowStart) {
    const [rows] = await pool.execute(
        'SELECT COUNT(*) AS hits FROM rate_limit_hits WHERE bucket_key = ? AND window_start = ?',
        [bucketKey, windowStart]
    );
    return Number(rows[0].hits);
}

async function insertRateLimitHit(bucketKey, windowStart, expiresAt) {
    const hitId = crypto.randomUUID();
    await pool.execute(
        'INSERT INTO rate_limit_hits (hit_id, bucket_key, window_start, expires_at) VALUES (?, ?, ?, ?)',
        [hitId, bucketKey, windowStart, expiresAt]
    );
    return hitId;
}

async function deleteRateLimitHit(hitId) {
    await pool.execute('DELETE FROM rate_limit_hits WHERE hit_id = ?', [hitId]);
}

async function deleteExpiredRateLimitHits(now) {
    await pool.execute('DELETE FROM rate_limit_hits WHERE expires_at < ?', [now]);
}

module.exports = {
    countRateLimitHits,
    insertRateLimitHit,
    deleteRateLimitHit,
    deleteExpiredRateLimitHits
};
