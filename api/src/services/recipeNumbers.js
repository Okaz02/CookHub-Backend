// Grams and salt / 糖質 for recipe contents, their versions and proposals.
const { findFood, gramsPerMl, toGrams, nutritionOf, nutritionDelta, scaleIngredient } = require('./foodTable');

const roundGrams = (value) => (value == null ? null : Math.round(value * 10) / 10);

function describeIngredient(item) {
    const match = findFood(item.name);
    return {
        ...item,
        amount: item.amount == null ? null : Number(item.amount),
        grams: roundGrams(toGrams(item)),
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

function lineFromDiff(row, prefix) {
    return { name: row[`${prefix}_name`], amount: row[`${prefix}_amount`], unit: row[`${prefix}_unit`] };
}

// Lets "大さじ1 → 15g" read as the same amount and "150g → 120g" as 30 g less.
function annotateChanges(changes) {
    if (!changes) {
        return changes;
    }
    return {
        ...changes,
        ingredients: changes.ingredients.map((row) => ({
            ...row,
            from_grams: row.diff_type === 'added' ? null : roundGrams(toGrams(lineFromDiff(row, 'from'))),
            to_grams: row.diff_type === 'removed' ? null : roundGrams(toGrams(lineFromDiff(row, 'to')))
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

function proposalNumbers(before, changes) {
    if (!before || !changes) {
        return null;
    }
    const from = nutritionFor(before);
    const to = nutritionFor(applyChangesToContent(before, changes));
    return { before: from, after: to, delta: nutritionDelta(from, to) };
}

/**
 * The recipe's ingredients for another number of people. A recipe without servings keeps its amounts.
 * With grams, every amount whose weight is known is written in g.
 */
function portContent(content, { servings = null, grams = false }) {
    const target = servings ?? content.servings;
    const ratio = content.servings && target ? target / content.servings : 1;
    const ingredients = content.ingredients.map((item) => scaleIngredient(item, ratio, { grams }));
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
