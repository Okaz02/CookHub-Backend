require('dotenv').config({ path: require('path').join(__dirname, '../../../.env') });
const config = require('../../config');
const { pool } = require('../pool');
const { isUploadedImageUrl } = require('../../utils/imageUrl');

const IMAGE_COLUMNS = [
    { table: 'accounts', column: 'avatar_url', keepOtherColumns: ', updated_at = updated_at' },
    { table: 'recipe_contents', column: 'thumbnail', keepOtherColumns: '' },
    { table: 'recipe_steps', column: 'image_url', keepOtherColumns: '' }
];

async function clearExternalImageUrls(countOnly) {
    if (!config.storage) {
        throw new Error('S3_* が設定されていないので、アップロードした画像と外部の画像を見分けられません');
    }
    for (const { table, column, keepOtherColumns } of IMAGE_COLUMNS) {
        const [rows] = await pool.query(`SELECT ${column} AS url FROM ${table} WHERE ${column} IS NOT NULL`);
        const external = rows.map((row) => row.url).filter((url) => !isUploadedImageUrl(url));
        console.log(`${table}.${column}: ${external.length}件（画像のある行は${rows.length}件）`);
        if (!countOnly && external.length > 0) {
            await pool.query(`UPDATE ${table} SET ${column} = NULL${keepOtherColumns} WHERE ${column} IN (?)`, [[...new Set(external)]]);
        }
    }
    if (!countOnly) {
        await pool.query(
            "CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', '外部の画像の URL を削除')"
        );
    }
}

clearExternalImageUrls(process.argv.includes('--count')).finally(() => pool.end());
