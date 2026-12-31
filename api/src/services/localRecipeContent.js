const v = require('valibot');
const { parseAmountText } = require('./foodTable');
const { createRecipeSchema } = require('../schemas/recipeSchemas');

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

module.exports = { toRecipeContent };
