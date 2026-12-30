const app = require('./src/app');
const { deleteStaleMergeBranches } = require('./src/db/recipeContentDb');
const { ensurePublicBucket } = require('./src/clients/objectStorage');
const { pool } = require('./src/db/pool');

const PORT = process.env.PORT ?? 3001;

const server = app.listen(PORT, process.env.HOST, (error) => {
    if (error) {
        throw error;
    }
    console.log(`cookhub api listening on port ${server.address().port}`);
});

process.once('SIGTERM', () => {
    server.keepAliveTimeout = 1;
    server.close(() => pool.end());
});

deleteStaleMergeBranches().catch((error) => {
    console.error('Failed to delete stale merge branches:', error.message);
});

if (process.env.S3_CREATE_BUCKET === 'true') {
    ensurePublicBucket().catch((error) => {
        console.error('Failed to prepare the image bucket:', error.message);
    });
}
