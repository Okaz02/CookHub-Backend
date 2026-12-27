const { pool } = require('../db/pool');

async function commitDolt(message, userId) {
    if (process.env.DOLT_AUTO_COMMIT === 'false') {
        return null;
    }

    const [[account]] = await pool.query('SELECT username, email FROM accounts WHERE user_id = ?', [userId]);

    try {
        const [rows] = await pool.query('CALL DOLT_COMMIT(?, ?, ?, ?, ?, ?)', [
            '-A',
            '--skip-empty',
            '--author',
            `${account.username} <${account.email}>`,
            '-m',
            message
        ]);
        // CALL は結果セットの配列で返ることがある
        const row = Array.isArray(rows[0]) ? rows[0][0] : rows[0];
        return row ? row.hash : null;
    } catch (error) {
        console.error(`Dolt コミットに失敗しました (${message}):`, error.message);
        return null;
    }
}

module.exports = {
    commitDolt
};
