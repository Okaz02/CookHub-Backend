const { pool, retryLostWrites, databaseName } = require('./pool');
const { commitInTransaction } = require('../clients/doltClient');
const { httpError } = require('../utils/httpError');

const LOCK_WAIT_SECONDS = 10;

async function lockRecipe(connection, recipeId) {
    const [rows] = await connection.query(
        'SELECT GET_LOCK(?, ?) AS locked',
        [`${databaseName}.recipe.${recipeId}`, LOCK_WAIT_SECONDS]
    );
    if (Number(rows[0].locked) !== 1) {
        throw httpError(409, 'ほかの保存が終わっていません。少し待ってからもう一度お試しください');
    }
}

async function withRecipeLocked(recipeId, work) {
    const connection = await pool.getConnection();
    try {
        if (recipeId !== null) {
            await lockRecipe(connection, recipeId);
        }
        return await work(connection);
    } finally {
        if (recipeId !== null) {
            await connection.query('SELECT RELEASE_ALL_LOCKS()').catch(() => connection.destroy());
        }
        connection.release();
    }
}

async function withTransaction(work, lockedRecipeId = null) {
    return withRecipeLocked(lockedRecipeId, (connection) => retryLostWrites(async () => {
        try {
            await connection.beginTransaction();
            const result = await work(connection);
            await connection.commit();
            return result;
        } catch (error) {
            await connection.rollback();
            throw error;
        }
    }));
}

async function withVersionedTransaction(userId, message, work, { afterCommit = null, lockedRecipeId = null } = {}) {
    return withTransaction(async (connection) => {
        const result = await work(connection);
        const commit = await commitInTransaction(connection, message, userId);
        if (afterCommit) {
            await afterCommit(connection, result, commit);
        }
        return { result, commit };
    }, lockedRecipeId);
}

module.exports = { lockRecipe, withTransaction, withVersionedTransaction };
