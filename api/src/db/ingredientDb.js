const { pool } = require('./pool');
const foods = require('../data/fdc-foods.json');

const foodNames = new Map(foods.map((food) => [food.fdc_id, food.name]));

function escapeLike(value) {
    return value.replace(/[\%_]/g, (char) => `\${char}`);
}

// Every name seen, matched or not; an exact match comes first, then the most used by public recipes.
async function listIngredients(q, limit) {
    const [rows] = await pool.query(
        `SELECT g.name, g.fdc_id, g.grams_per_ml, COUNT(r.recipe_id) AS count
         FROM ingredients g
         LEFT JOIN recipe_ingredients i ON i.name = g.name
         LEFT JOIN recipes r ON r.recipe_id = i.recipe_id AND r.visibility = 'public'
         WHERE g.name LIKE ?
         GROUP BY g.id, g.name, g.fdc_id, g.grams_per_ml
         ORDER BY g.name = ? DESC, count DESC, g.id
         LIMIT ?`,
        [`%${escapeLike(q)}%`, q, limit]
    );
    return rows.map((row) => ({
        name: row.name,
        registered: row.fdc_id != null,
        grams_per_ml: row.grams_per_ml == null ? null : Number(row.grams_per_ml),
        count: Number(row.count)
    }));
}

async function densitiesOf(names) {
    if (names.length === 0) {
        return new Map();
    }
    const [rows] = await pool.query(
        'SELECT name, fdc_id, grams_per_ml FROM ingredients WHERE fdc_id IS NOT NULL AND name IN (?)',
        [names]
    );
    return new Map(rows.map((row) => [
        row.name,
        { grams_per_ml: Number(row.grams_per_ml), food: foodNames.get(row.fdc_id) ?? null }
    ]));
}

// Names never tried yet, matched or not.
async function listUntriedNames(names) {
    if (names.length === 0) {
        return [];
    }
    const [rows] = await pool.query('SELECT name FROM ingredients WHERE name IN (?)', [names]);
    const tried = new Set(rows.map((row) => row.name));
    return names.filter((name) => !tried.has(name));
}

async function saveMatch(name, match) {
    await pool.query(
        'INSERT IGNORE INTO ingredients (name, fdc_id, grams_per_ml) VALUES (?, ?, ?)',
        [name, match?.fdc_id ?? null, match?.grams_per_ml ?? null]
    );
}

module.exports = { listIngredients, densitiesOf, listUntriedNames, saveMatch };
