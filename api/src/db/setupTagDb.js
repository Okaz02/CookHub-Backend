const { pool } = require('./pool');

function escapeLike(value) {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// Adds any heat source or tool names not seen before.
async function registerSetupTags({ heat_sources = [], tools = [] }) {
    const rows = [
        ...heat_sources.map((name) => ['heat', name]),
        ...tools.map((name) => ['tool', name])
    ];
    if (rows.length === 0) {
        return;
    }
    await pool.query('INSERT IGNORE INTO setup_tags (kind, name) VALUES ?', [rows]);
}

// Most used by public recipes first; ties keep the order the tags were added in.
async function listSetupTags(kind, q, limit) {
    const [rows] = await pool.query(
        `SELECT s.name, COUNT(r.recipe_id) AS count
         FROM setup_tags s
         LEFT JOIN recipe_tools t ON t.kind = s.kind AND t.name = s.name
         LEFT JOIN recipes r ON r.recipe_id = t.recipe_id AND r.visibility = 'public'
         WHERE s.kind = ? AND s.name LIKE ?
         GROUP BY s.id, s.name
         ORDER BY count DESC, s.id
         LIMIT ?`,
        [kind, `%${escapeLike(q)}%`, limit]
    );
    return rows.map((row) => ({ name: row.name, count: Number(row.count) }));
}

module.exports = { registerSetupTags, listSetupTags };
