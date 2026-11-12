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

const pool = mysql.createPool({
    ...connectionConfig,
    waitForConnections: true,
    connectionLimit: 10
});

pool.on('error', (error) => {
    console.error('Unexpected Dolt connection error:', error);
});

// Branch switching (USE db/branch) must not leak into pooled connections.
function createDedicatedConnection() {
    return mysql.createConnection(connectionConfig);
}

module.exports = { pool, createDedicatedConnection, databaseName: connectionConfig.database };
