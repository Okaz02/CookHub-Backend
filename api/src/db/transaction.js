const { pool } = require('./pool');
const { commitInTransaction } = require('../clients/doltClient');

async function withTransaction(work) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function withVersionedTransaction(userId, message, work, afterCommit = null) {
    return withTransaction(async (connection) => {
        const result = await work(connection);
        const commit = await commitInTransaction(connection, message, userId);
        if (afterCommit) {
            await afterCommit(connection, result, commit);
        }
        return { result, commit };
    });
}

module.exports = { withTransaction, withVersionedTransaction };
