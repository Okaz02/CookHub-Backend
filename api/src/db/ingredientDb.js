const { pool } = require('./pool');

function escapeLike(value) {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// Ingredient names used by public recipes, with how many recipes use each.
async function listUsedNames(q, limit) {
    const [rows] = await pool.query(
        `SELECT i.name, COUNT(DISTINCT i.recipe_id) AS count
         FROM recipe_ingredients i
         JOIN recipes r ON r.recipe_id = i.recipe_id AND r.visibility = 'public'
         JOIN accounts a ON a.user_id = r.owner_id AND a.is_active
         WHERE i.name LIKE ?
         GROUP BY i.name
         ORDER BY count DESC, i.name
         LIMIT ?`,
        [`%${escapeLike(q)}%`, limit]
    );
    return rows.map((row) => ({ name: row.name, count: Number(row.count) }));
}

module.exports = { listUsedNames };
