const { pool, retryLostWrites, databaseName } = require('./pool');
const { commitInTransaction } = require('../clients/doltClient');
const { httpError } = require('../utils/httpError');
const { concurrencyGate } = require('../utils/concurrencyGate');

const LOCK_WAIT_SECONDS = 10;
const enterRecipe = concurrencyGate({ total: 5, perKey: 1, waitingPerKey: 20 });

async function lockRecipe(connection, recipeId) {
    const [rows] = await connection.query(
        'SELECT GET_LOCK(?, ?) AS locked',
        [`${databaseName}.recipe.${recipeId}`, LOCK_WAIT_SECONDS]
    );
    if (Number(rows[0].locked) !== 1) {
        throw httpError(409, 'ほかの保存が終わっていません。少し待ってからもう一度お試しください');
    }
}

async function withConnection(work) {
    const connection = await pool.getConnection();
    try {
        return await work(connection);
    } finally {
        connection.release();
    }
}

async function withRecipeLocked(recipeId, work) {
    if (recipeId === null) {
        return withConnection(work);
    }
    const leaveRecipe = await enterRecipe(recipeId);
    try {
        return await withConnection(async (connection) => {
            try {
                await lockRecipe(connection, recipeId);
                return await work(connection);
            } finally {
                await connection.query('SELECT RELEASE_ALL_LOCKS()').catch(() => connection.destroy());
            }
        });
    } finally {
        leaveRecipe();
    }
}

async function inTransaction(connection, work) {
    return retryLostWrites(async () => {
        try {
            await connection.beginTransaction();
            const result = await work(connection);
            await connection.commit();
            return result;
        } catch (error) {
            await connection.rollback();
            throw error;
        }
    });
}

async function withTransaction(work, lockedRecipeId = null) {
    return withRecipeLocked(lockedRecipeId, (connection) => inTransaction(connection, work));
}

async function withVersionedTransaction(userId, message, work, { afterCommit = null, lockedRecipeId = null } = {}) {
    return withRecipeLocked(lockedRecipeId, async (connection) => {
        const saved = await inTransaction(connection, async () => {
            const result = await work(connection);
            return { result, commit: await commitInTransaction(connection, message, userId) };
        });
        if (afterCommit) {
            await inTransaction(connection, () => afterCommit(connection, saved.result, saved.commit));
        }
        return saved;
    });
}

module.exports = { lockRecipe, inTransaction, withTransaction, withVersionedTransaction };
