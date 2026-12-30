const { setTimeout } = require('timers/promises');
const mysql = require('mysql2/promise');

const connectionConfig = {
    host: process.env.DOLT_HOST,
    port: process.env.DOLT_PORT,
    user: process.env.DOLT_USER,
    password: process.env.DOLT_PASSWORD,
    database: process.env.DOLT_DATABASE,
    timezone: 'Z',
    decimalNumbers: true,
    typeCast(field, next) {
        if (field.type === 'TINY' && field.length === 1) {
            const value = field.string();
            return value === null ? null : value === '1';
        }
        return next();
    }
};

const SERIALIZATION_FAILURE = 1213;
const MAX_ATTEMPTS = 8;

function lostWriteRace(error) {
    return error.errno === SERIALIZATION_FAILURE || /resulted in a working set with constraint violations/.test(error.message);
}

async function retryLostWrites(work) {
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await work();
        } catch (error) {
            if (!lostWriteRace(error) || attempt === MAX_ATTEMPTS) {
                throw error;
            }
            await setTimeout(Math.random() * 20 * attempt);
        }
    }
}

const connectionPool = mysql.createPool(connectionConfig);

const pool = {
    query: (...args) => retryLostWrites(() => connectionPool.query(...args)),
    execute: (...args) => retryLostWrites(() => connectionPool.execute(...args)),
    getConnection: () => connectionPool.getConnection(),
    end: () => connectionPool.end()
};

// Branch switching (USE db/branch) must not leak into pooled connections.
function createDedicatedConnection() {
    return mysql.createConnection(connectionConfig);
}

module.exports = { pool, retryLostWrites, createDedicatedConnection, databaseName: connectionConfig.database };
