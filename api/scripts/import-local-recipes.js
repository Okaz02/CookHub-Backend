//   node scripts/import-local-recipes.js [郷土料理の JSON。省くと src/data/local-recipes.json]
// 郷土料理を、「全国の郷土料理」というアカウントのレシピとして登録する。
// 登録済みのもの（source_url が同じもの）は飛ばすので、何度動かしてもよい。
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const v = require('valibot');
const { pool } = require('../src/db/pool');
const { withVersionedTransaction } = require('../src/db/transaction');
const recipeContentDb = require('../src/db/recipeContentDb');
const { createRecipeSchema } = require('../src/schemas/recipeSchemas');
const { parseAmountText } = require('../src/services/foodTable');
const { comparableUsername } = require('../src/utils/comparableUsername');
const { generatePublicId } = require('../src/utils/publicId');

const ACCOUNT = { username: '全国の郷土料理', email: 'local-recipes@cookhub.invalid' };
const RECIPES_PER_COMMIT = 100;

function toRecipeContent({ title, prefecture, history, provider, source_url: sourceUrl, servings, ingredients, steps }) {
    const description = [
        `${prefecture}の郷土料理。`,
        history,
        provider && `レシピ提供元: ${provider}`,
        `出典: 農林水産省「うちの郷土料理」（${sourceUrl}）を加工して作成`
    ].filter(Boolean).join('\n\n');
    const { visibility, commit_message, ...content } = v.parse(createRecipeSchema, {
        title,
        description,
        servings,
        ingredients: ingredients.map(({ name, amount }) => ({ name, ...parseAmountText(amount) })),
        steps: steps.map((body) => ({ body }))
    });
    return content;
}

async function requireLocalRecipeAccountId() {
    const findAccount = () => pool.query('SELECT user_id FROM accounts WHERE email = ?', [ACCOUNT.email]);
    const [existing] = await findAccount();
    if (existing.length > 0) {
        return existing[0].user_id;
    }
    await pool.query(
        'INSERT INTO accounts (username, comparable_username, email, bio) VALUES (?, ?, ?, ?)',
        [ACCOUNT.username, comparableUsername(ACCOUNT.username), ACCOUNT.email, '農林水産省「うちの郷土料理」をもとに、CookHub が加工して載せている郷土料理です。']
    );
    const [created] = await findAccount();
    return created[0].user_id;
}

async function importRecipes(ownerId, recipes) {
    await withVersionedTransaction(ownerId, `郷土料理を${recipes.length}件登録`, async (connection) => {
        const recipeIds = [];
        for (const recipe of recipes) {
            const [inserted] = await connection.query('INSERT INTO recipes (public_id, owner_id) VALUES (?, ?)', [generatePublicId(), ownerId]);
            await recipeContentDb.createContent(connection, inserted.insertId, toRecipeContent(recipe));
            await connection.query(
                'INSERT INTO local_recipes (recipe_id, prefecture, source_url) VALUES (?, ?, ?)',
                [inserted.insertId, recipe.prefecture, recipe.source_url]
            );
            recipeIds.push(inserted.insertId);
        }
        return recipeIds;
    }, {
        afterCommit: async (connection, recipeIds, commit) => {
            for (const recipeId of commit ? recipeIds : []) {
                await recipeContentDb.recordCommit(connection, recipeId, commit, ownerId);
            }
        }
    });
}

async function importNewLocalRecipes() {
    const localRecipes = require(path.resolve(process.argv[2] ?? path.join(__dirname, '../src/data/local-recipes.json')));
    const [imported] = await pool.query('SELECT source_url FROM local_recipes');
    const importedUrls = new Set(imported.map((row) => row.source_url));
    const newRecipes = localRecipes.filter((recipe) => !importedUrls.has(recipe.source_url));
    const ownerId = await requireLocalRecipeAccountId();
    for (let start = 0; start < newRecipes.length; start += RECIPES_PER_COMMIT) {
        await importRecipes(ownerId, newRecipes.slice(start, start + RECIPES_PER_COMMIT));
    }
    console.log(`登録した郷土料理: ${newRecipes.length}件（登録済み: ${importedUrls.size}件）`);
}

if (require.main === module) {
    importNewLocalRecipes().finally(() => pool.end());
}

module.exports = { toRecipeContent };
