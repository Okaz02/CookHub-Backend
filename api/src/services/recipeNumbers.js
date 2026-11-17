// Grams and salt / 糖質 for recipe contents, their versions and proposals.
const ingredientDb = require('../db/ingredientDb');
const { findFood, gramsPerMl, toGrams, nutritionOf, nutritionDelta, scaleIngredient } = require('./foodTable');

const roundGrams = (value) => (value == null ? null : Math.round(value * 10) / 10);

// USDA weight per volume, used only for names outside the Japanese table.
async function usdaDensities(names) {
    return ingredientDb.densitiesOf([...new Set(names.filter(Boolean))]);
}

function describeIngredient(item, usda) {
    const match = findFood(item.name);
    const fallback = usda.get(item.name) ?? null;
    const japanese = gramsPerMl(match?.food);
    return {
        ...item,
        amount: item.amount == null ? null : Number(item.amount),
        grams: roundGrams(toGrams(item, fallback?.grams_per_ml ?? null)),
        grams_per_ml: japanese ?? fallback?.grams_per_ml ?? null,
        grams_per_piece: match?.food.pieces?.[item.unit] ?? null,
        weight_basis: japanese != null ? 'jp' : (fallback ? 'usda' : null),
        food: match ? { code: match.food.code, name: match.food.label, exact: match.exact } : null,
        matched_food: fallback?.food ?? null
    };
}

async function describeIngredients(ingredients) {
    const usda = await usdaDensities(ingredients.map((item) => item.name));
    return ingredients.map((item) => describeIngredient(item, usda));
}

async function nutritionFor(content) {
    if (!content) {
        return null;
    }
    const usda = await usdaDensities(content.ingredients.map((item) => item.name));
    const densities = new Map([...usda].map(([name, value]) => [name, value.grams_per_ml]));
    return nutritionOf(content.ingredients, content.servings, densities);
}

function lineFromDiff(row, prefix) {
    return { name: row[`${prefix}_name`], amount: row[`${prefix}_amount`], unit: row[`${prefix}_unit`] };
}

// Lets "大さじ1 → 15g" read as the same amount and "150g → 120g" as 30 g less.
async function annotateChanges(changes) {
    if (!changes) {
        return changes;
    }
    const names = changes.ingredients.flatMap((row) => [row.from_name, row.to_name]);
    const usda = await usdaDensities(names);
    const gramsOf = (line) => roundGrams(toGrams(line, usda.get(line.name)?.grams_per_ml ?? null));
    return {
        ...changes,
        ingredients: changes.ingredients.map((row) => ({
            ...row,
            from_grams: row.diff_type === 'added' ? null : gramsOf(lineFromDiff(row, 'from')),
            to_grams: row.diff_type === 'removed' ? null : gramsOf(lineFromDiff(row, 'to'))
        }))
    };
}

/**
 * The target recipe as it would read after a proposal: the proposal's line changes replayed onto it.
 * Used for numbers only; the real merge is Dolt's three-way merge.
 */
function applyChangesToContent(before, changes) {
    const info = { ...before };
    for (const row of changes.info) {
        if (row.diff_type !== 'removed' && String(row.from_servings) !== String(row.to_servings)) {
            info.servings = row.to_servings;
        }
    }
    const lines = new Map(before.ingredients.map((item) => [item.id, item]));
    for (const row of changes.ingredients) {
        if (row.diff_type === 'removed') {
            lines.delete(row.from_line_id);
        } else {
            lines.set(row.to_line_id, { id: row.to_line_id, ...lineFromDiff(row, 'to') });
        }
    }
    return { ...info, ingredients: [...lines.values()] };
}

async function proposalNumbers(before, changes) {
    if (!before || !changes) {
        return null;
    }
    const [from, to] = await Promise.all([nutritionFor(before), nutritionFor(applyChangesToContent(before, changes))]);
    return { before: from, after: to, delta: nutritionDelta(from, to) };
}

/**
 * The recipe's ingredients for another number of people. A recipe without servings keeps its amounts.
 * With grams, every amount whose weight is known is written in g.
 */
async function portContent(content, { servings = null, grams = false }) {
    const usda = await usdaDensities(content.ingredients.map((item) => item.name));
    const target = servings ?? content.servings;
    const ratio = content.servings && target ? target / content.servings : 1;
    const ingredients = content.ingredients.map((item) => scaleIngredient(item, ratio, {
        grams,
        fallbackGramsPerMl: usda.get(item.name)?.grams_per_ml ?? null
    }));
    return { servings: target ?? null, ratio, ingredients };
}

module.exports = {
    portContent,
    describeIngredients,
    nutritionFor,
    annotateChanges,
    applyChangesToContent,
    proposalNumbers
};
