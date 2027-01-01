const DEFAULT_AUTHOR = 'cookhub-api <api@cookhub.local>';

function isAutoCommitEnabled() {
    return process.env.DOLT_AUTO_COMMIT !== 'false';
}

function firstRow(result) {
    return Array.isArray(result[0]) ? result[0][0] : result[0];
}

function commitAuthor(userId) {
    if (userId == null) {
        return process.env.DOLT_COMMIT_AUTHOR ?? DEFAULT_AUTHOR;
    }
    const name = `user-${Number(userId)}`;
    return `${name} <${name}@users.cookhub.local>`;
}

async function commitAs(connection, message, author, { isEmptyAllowed = false } = {}) {
    if (!isAutoCommitEnabled()) {
        return null;
    }
    const [result] = await connection.query(
        `CALL DOLT_COMMIT('-A', '${isEmptyAllowed ? '--allow-empty' : '--skip-empty'}', '--author', ?, '-m', ?)`,
        [author, message]
    );
    return firstRow(result)?.hash || null;
}

// Must run inside the caller's transaction: Dolt then records only this session's changes,
// so concurrent requests never end up in each other's commits.
async function commitInTransaction(connection, message, userId) {
    return commitAs(connection, message, commitAuthor(userId));
}

module.exports = { commitAuthor, commitAs, commitInTransaction, isAutoCommitEnabled };
