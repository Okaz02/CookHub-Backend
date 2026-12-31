// Grams and salt / 糖質 for recipe contents, their versions and proposals.
const { findFood, gramsPerMl, toRoundedGrams, nutritionOf, nutritionDelta, scaleIngredient } = require('./foodTable');

function describeIngredient(item) {
    const match = findFood(item.name);
    return {
        ...item,
        amount: item.amount == null ? null : Number(item.amount),
        grams: toRoundedGrams(item, match?.food ?? null),
        grams_per_ml: gramsPerMl(match?.food),
        grams_per_piece: match?.food.pieces?.[item.unit] ?? null,
        food: match ? { code: match.food.code, name: match.food.label, exact: match.exact } : null
    };
}

function describeIngredients(ingredients) {
    return ingredients.map(describeIngredient);
}

function nutritionFor(content) {
    return content ? nutritionOf(content.ingredients, content.servings) : null;
}

function proposalNumbers(contentBefore, contentAfter) {
    const [before, after] = [contentBefore, contentAfter].map(nutritionFor);
    return { before, after, delta: nutritionDelta(before, after) };
}

/**
 * The recipe's ingredients for another number of people. A recipe without servings keeps its amounts.
 * With grams, every amount whose weight is known is written in g.
 */
function portContent(content, { servings = null, grams = false }) {
    const target = servings ?? content.servings;
    const ratio = content.servings && target ? target / content.servings : 1;
    const ingredients = content.ingredients.map((item) => scaleIngredient(item, ratio, { grams }));
    return { servings: target ?? null, ingredients };
}

module.exports = {
    portContent,
    describeIngredients,
    nutritionFor,
    proposalNumbers
};
