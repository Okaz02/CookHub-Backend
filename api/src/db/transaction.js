const { pool, retryLostWrites, databaseName } = require('./pool');
const { commitInTransaction } = require('../clients/doltClient');
const { httpError } = require('../utils/httpError');

const LOCK_WAIT_SECONDS = 10;

async function lockRecipes(connection, recipeIds) {
    for (const recipeId of recipeIds.toSorted((a, b) => a - b)) {
        const [rows] = await connection.query(
            'SELECT GET_LOCK(?, ?) AS locked',
            [`${databaseName}.recipe.${recipeId}`, LOCK_WAIT_SECONDS]
        );
        if (Number(rows[0].locked) !== 1) {
            throw httpError(409, 'ほかの保存が終わっていません。少し待ってからもう一度お試しください');
        }
    }
}

async function withRecipesLocked(recipeIds, work) {
    const connection = await pool.getConnection();
    try {
        await lockRecipes(connection, recipeIds);
        return await work(connection);
    } finally {
        if (recipeIds.length > 0) {
            await connection.query('SELECT RELEASE_ALL_LOCKS()').catch(() => connection.destroy());
        }
        connection.release();
    }
}

async function withTransaction(work, lockedRecipeIds = []) {
    return withRecipesLocked(lockedRecipeIds, (connection) => retryLostWrites(async () => {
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

async function withVersionedTransaction(userId, message, work, { afterCommit = null, lockedRecipeIds = [] } = {}) {
    return withTransaction(async (connection) => {
        const result = await work(connection);
        const commit = await commitInTransaction(connection, message, userId);
        if (afterCommit) {
            await afterCommit(connection, result, commit);
        }
        return { result, commit };
    }, lockedRecipeIds);
}

module.exports = { lockRecipes, withTransaction, withVersionedTransaction };
