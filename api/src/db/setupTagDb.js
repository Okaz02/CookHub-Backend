const { pool } = require('./pool');

function escapeLike(value) {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

const DEFAULT_TOOLS = [
    'IH', 'ガス', '電子レンジ', 'オーブン', '火を使わない', 'フライパン', '鍋', '炊飯器', 'トースター', 'ミキサー', '蒸し器', '圧力鍋', 'ホットプレート'
];

// Adds any tool names not seen before.
async function registerSetupTags({ tools = [] }) {
    if (tools.length === 0) {
        return;
    }
    await pool.query('INSERT IGNORE INTO setup_tags (kind, name) VALUES ?', [tools.map((name) => ['tool', name])]);
}

// Most used by public recipes first; ties keep the order the tags were added in.
async function listSetupTags(q, limit) {
    const [rows] = await pool.query(
        `SELECT s.name, COUNT(a.user_id) AS count
         FROM setup_tags s
         LEFT JOIN recipe_tools t ON t.kind = s.kind AND t.name = s.name
         LEFT JOIN recipes r ON r.recipe_id = t.recipe_id AND r.visibility = 'public'
         LEFT JOIN accounts a ON a.user_id = r.owner_id AND a.is_active
         WHERE s.kind = 'tool' AND s.name LIKE ?
         GROUP BY s.id, s.name
         HAVING count > 0 OR s.name IN (?)
         ORDER BY count DESC, s.id
         LIMIT ?`,
        [`%${escapeLike(q)}%`, DEFAULT_TOOLS, limit]
    );
    return rows.map((row) => ({ name: row.name, count: Number(row.count) }));
}

module.exports = { registerSetupTags, listSetupTags };
