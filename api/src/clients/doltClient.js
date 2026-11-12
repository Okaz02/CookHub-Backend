const DEFAULT_AUTHOR = 'cookhub-api <api@cookhub.local>';

function isAutoCommitEnabled() {
    return process.env.DOLT_AUTO_COMMIT !== 'false';
}

function firstRow(result) {
    return Array.isArray(result[0]) ? result[0][0] : result[0];
}

// Emails are not exposed through the commit history API, so authors get a placeholder address.
async function commitAuthor(connection, userId) {
    if (userId == null) {
        return process.env.DOLT_COMMIT_AUTHOR ?? DEFAULT_AUTHOR;
    }
    const [rows] = await connection.query('SELECT username FROM accounts WHERE user_id = ?', [Number(userId)]);
    return rows[0] ? `${rows[0].username} <${rows[0].username}@users.cookhub.local>` : DEFAULT_AUTHOR;
}

async function commitAs(connection, message, author) {
    if (!isAutoCommitEnabled()) {
        return null;
    }
    const [result] = await connection.query(
        "CALL DOLT_COMMIT('-A', '--skip-empty', '--author', ?, '-m', ?)",
        [author, message]
    );
    return firstRow(result)?.hash || null;
}

// Must run inside the caller's transaction: Dolt then records only this session's changes,
// so concurrent requests never end up in each other's commits.
async function commitInTransaction(connection, message, userId) {
    return commitAs(connection, message, await commitAuthor(connection, userId));
}

module.exports = { commitAuthor, commitAs, commitInTransaction, firstRow, isAutoCommitEnabled };
