const app = require('./src/app');
const { deleteStaleMergeBranches } = require('./src/db/recipeContentDb');
const { ensurePublicBucket } = require('./src/clients/objectStorage');

const PORT = process.env.PORT ?? 3001;

app.listen(PORT, process.env.HOST, () => {
    console.log(`cookhub api listening on port ${PORT}`);
});

deleteStaleMergeBranches().catch((error) => {
    console.error('Failed to delete stale merge branches:', error.message);
});

if (process.env.S3_CREATE_BUCKET === 'true') {
    ensurePublicBucket().catch((error) => {
        console.error('Failed to prepare the image bucket:', error.message);
    });
}
