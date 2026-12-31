const crypto = require('crypto');
const { pool, createDedicatedConnection, retryLostWrites, databaseName } = require('./pool');
const { lockRecipes } = require('./transaction');
const { MAX_LINES } = require('../schemas/recipeSchemas');
const { uploadedImageOrNull } = require('../utils/imageUrl');
const { concurrencyGate } = require('../utils/concurrencyGate');
const { commitAuthor, commitAs, firstRow, isAutoCommitEnabled } = require('../clients/doltClient');

const INFO_COLUMNS = ['title', 'description', 'thumbnail', 'servings'];
// A fork's title names the fork, so it is never proposed back to the parent.
const MERGEABLE_INFO_COLUMNS = ['description', 'thumbnail', 'servings'];

const LINE_TABLES = {
    ingredients: { table: 'recipe_ingredients', columns: ['name', 'amount', 'unit'] },
    steps: { table: 'recipe_steps', columns: ['body', 'image_url'] }
};

const VERSIONED_TABLES = ['recipe_contents', 'recipe_tools', 'recipe_ingredients', 'recipe_steps'];

// Heat sources were folded into tools; versions saved before that still hold 'heat' rows,
// which read as tools too.
const TOOL_KIND = 'tool';

function toTools(rows) {
    return { tools: [...new Set(rows.map((row) => row.name))] };
}

const IMAGE_COLUMNS = ['thumbnail', 'image_url'];

function withoutExternalImages(row) {
    return Object.fromEntries(Object.entries(row).map(([column, value]) => [
        column,
        IMAGE_COLUMNS.includes(column.replace(/^(?:from|to)_/, '')) ? uploadedImageOrNull(value) : value
    ]));
}

const LINE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function asOf(commitHash) {
    return commitHash ? ' AS OF ?' : '';
}

function withAsOf(commitHash, params) {
    return commitHash ? [commitHash, ...params] : params;
}

async function readContent(executor, recipeId, commitHash = null) {
    const params = withAsOf(commitHash, [recipeId]);
    const [info] = await executor.query(
        `SELECT ${INFO_COLUMNS.join(', ')} FROM recipe_contents${asOf(commitHash)} WHERE recipe_id = ?`,
        params
    );
    if (!info[0]) {
        return null;
    }

    const [[tools], [ingredients], [steps]] = await Promise.all([
        executor.query(`SELECT kind, name FROM recipe_tools${asOf(commitHash)} WHERE recipe_id = ? ORDER BY name`, params),
        executor.query(
            `SELECT line_id AS id, name, amount, unit FROM recipe_ingredients${asOf(commitHash)}
             WHERE recipe_id = ? ORDER BY sort_order, line_id`,
            params
        ),
        executor.query(
            `SELECT line_id AS id, body, image_url FROM recipe_steps${asOf(commitHash)}
             WHERE recipe_id = ? ORDER BY sort_order, line_id`,
            params
        )
    ]);

    return { ...withoutExternalImages(info[0]), ...toTools(tools), ingredients, steps: steps.map(withoutExternalImages) };
}

async function listToolsByRecipeIds(recipeIds) {
    if (recipeIds.length === 0) {
        return new Map();
    }
    const [rows] = await pool.query(
        'SELECT recipe_id, kind, name FROM recipe_tools WHERE recipe_id IN (?) ORDER BY name',
        [recipeIds]
    );
    const rowsById = new Map(recipeIds.map((id) => [id, []]));
    rows.forEach((row) => rowsById.get(row.recipe_id).push(row));
    return new Map(recipeIds.map((id) => [id, toTools(rowsById.get(id))]));
}

function assignLineIds(rows) {
    const seen = new Set();
    return rows.map((row) => {
        const id = typeof row.id === 'string' && LINE_ID_PATTERN.test(row.id) && !seen.has(row.id)
            ? row.id
            : crypto.randomUUID();
        seen.add(id);
        return { ...row, id };
    });
}

async function writeLines(connection, recipeId, { table, columns }, rows) {
    const lines = assignLineIds(rows);
    const keepIds = lines.map((line) => line.id);

    if (keepIds.length === 0) {
        await connection.query(`DELETE FROM ${table} WHERE recipe_id = ?`, [recipeId]);
        return;
    }
    await connection.query(`DELETE FROM ${table} WHERE recipe_id = ? AND line_id NOT IN (?)`, [recipeId, keepIds]);
    await connection.query(
        `INSERT INTO ${table} (recipe_id, line_id, sort_order, ${columns.join(', ')})
         VALUES ?
         ON DUPLICATE KEY UPDATE ${['sort_order', ...columns].map((column) => `${column} = VALUES(${column})`).join(', ')}`,
        [lines.map((line, index) => [recipeId, line.id, index, ...columns.map((column) => line[column] ?? null)])]
    );
}

// Rows of any kind not in the list are removed, so leftover 'heat' rows go on the next save.
async function writeTools(connection, recipeId, values) {
    const names = [...new Set(values)];
    if (names.length > 0) {
        await connection.query(
            "DELETE FROM recipe_tools WHERE recipe_id = ? AND (kind <> ? OR name NOT IN (?))",
            [recipeId, TOOL_KIND, names]
        );
        await connection.query(
            'INSERT IGNORE INTO recipe_tools (recipe_id, kind, name) VALUES ?',
            [names.map((name) => [recipeId, TOOL_KIND, name])]
        );
    } else {
        await connection.query('DELETE FROM recipe_tools WHERE recipe_id = ?', [recipeId]);
    }
}

async function listExternalImages(executor, recipeId) {
    const [[contents], [steps]] = await Promise.all([
        executor.query('SELECT thumbnail FROM recipe_contents WHERE recipe_id = ? AND thumbnail IS NOT NULL', [recipeId]),
        executor.query('SELECT line_id, image_url FROM recipe_steps WHERE recipe_id = ? AND image_url IS NOT NULL', [recipeId])
    ]);
    return {
        thumbnail: contents.map((row) => row.thumbnail).find((url) => !uploadedImageOrNull(url)) ?? null,
        steps: steps.filter((row) => !uploadedImageOrNull(row.image_url))
    };
}

async function clearExternalImages(connection, recipeId) {
    const { thumbnail, steps } = await listExternalImages(connection, recipeId);
    if (thumbnail !== null) {
        await connection.query('UPDATE recipe_contents SET thumbnail = NULL WHERE recipe_id = ?', [recipeId]);
    }
    if (steps.length > 0) {
        await connection.query(
            'UPDATE recipe_steps SET image_url = NULL WHERE recipe_id = ? AND line_id IN (?)',
            [recipeId, steps.map((step) => step.line_id)]
        );
    }
}

async function createContent(connection, recipeId, content) {
    await connection.query(
        `INSERT INTO recipe_contents (recipe_id, ${INFO_COLUMNS.join(', ')})
         VALUES (?, ${INFO_COLUMNS.map(() => '?').join(', ')})`,
        [recipeId, ...INFO_COLUMNS.map((column) => content[column] ?? null)]
    );
    await writeLists(connection, recipeId, content);
}

async function updateContent(connection, recipeId, content) {
    const columns = INFO_COLUMNS.filter((column) => content[column] !== undefined);
    if (columns.length > 0) {
        await connection.query(
            `UPDATE recipe_contents SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE recipe_id = ?`,
            [...columns.map((column) => content[column]), recipeId]
        );
    }
    await writeLists(connection, recipeId, content);
    await clearExternalImages(connection, recipeId);
}

// Omitted list fields keep their current rows.
async function writeLists(connection, recipeId, content) {
    if (content.tools) {
        await writeTools(connection, recipeId, content.tools);
    }
    for (const [key, spec] of Object.entries(LINE_TABLES)) {
        if (content[key]) {
            await writeLines(connection, recipeId, spec, content[key]);
        }
    }
}

async function writeIngredients(connection, recipeId, ingredients) {
    await writeLines(connection, recipeId, LINE_TABLES.ingredients, ingredients);
}

async function copyContent(connection, fromRecipeId, toRecipeId) {
    await connection.query(
        `INSERT INTO recipe_contents (recipe_id, ${INFO_COLUMNS.join(', ')})
         SELECT ?, ${INFO_COLUMNS.join(', ')} FROM recipe_contents WHERE recipe_id = ?`,
        [toRecipeId, fromRecipeId]
    );
    await connection.query(
        'INSERT INTO recipe_tools (recipe_id, kind, name) SELECT ?, kind, name FROM recipe_tools WHERE recipe_id = ?',
        [toRecipeId, fromRecipeId]
    );
    for (const { table, columns } of Object.values(LINE_TABLES)) {
        const list = ['line_id', 'sort_order', ...columns].join(', ');
        await connection.query(
            `INSERT INTO ${table} (recipe_id, ${list}) SELECT ?, ${list} FROM ${table} WHERE recipe_id = ?`,
            [toRecipeId, fromRecipeId]
        );
    }
    await clearExternalImages(connection, toRecipeId);
}

async function deleteContent(connection, recipeId) {
    for (const table of VERSIONED_TABLES) {
        await connection.query(`DELETE FROM ${table} WHERE recipe_id = ?`, [recipeId]);
    }
}

const DIFF_SELECTS = {
    info: {
        table: 'recipe_contents',
        columns: INFO_COLUMNS,
        orderBy: ''
    },
    tools: {
        table: 'recipe_tools',
        columns: ['kind', 'name'],
        orderBy: 'ORDER BY to_kind, to_name, from_kind, from_name'
    },
    ingredients: {
        table: 'recipe_ingredients',
        columns: ['line_id', 'sort_order', ...LINE_TABLES.ingredients.columns],
        orderBy: 'ORDER BY to_sort_order, from_sort_order'
    },
    steps: {
        table: 'recipe_steps',
        columns: ['line_id', 'sort_order', ...LINE_TABLES.steps.columns],
        orderBy: 'ORDER BY to_sort_order, from_sort_order'
    }
};

function diffColumns(columns) {
    return ['diff_type', ...columns.flatMap((column) => [`from_${column}`, `to_${column}`])].join(', ');
}

async function readDiff(executor, recipeId, { source, sourceParams = [], where = 'TRUE', whereParams = [] }) {
    const entries = await Promise.all(Object.entries(DIFF_SELECTS).map(async ([key, spec]) => {
        const [rows] = await executor.query(
            `SELECT ${diffColumns(spec.columns)} FROM ${source(spec.table)}
             WHERE (to_recipe_id = ? OR from_recipe_id = ?) AND ${where} ${spec.orderBy}`,
            [...sourceParams, recipeId, recipeId, ...whereParams]
        );
        return [key, rows.map(withoutExternalImages)];
    }));
    return Object.fromEntries(entries);
}

const COMMIT_SELECT = `
    SELECT l.commit_hash, l.message, COALESCE(a.username, l.committer) AS committer, l.date
    FROM recipe_commits c
    JOIN dolt_log l ON l.commit_hash = c.commit_hash
    LEFT JOIN accounts a ON a.user_id = c.author_id`;

async function recordCommit(connection, recipeId, commitHash, authorId) {
    await connection.query(
        'INSERT INTO recipe_commits (recipe_id, commit_hash, author_id) VALUES (?, ?, ?)',
        [recipeId, commitHash, authorId]
    );
}

async function listCommits(recipeId, { offset = 0, limit }) {
    const [rows] = await pool.query(
        `${COMMIT_SELECT} WHERE c.recipe_id = ? ORDER BY l.commit_order DESC, l.commit_hash LIMIT ? OFFSET ?`,
        [recipeId, limit, offset]
    );
    return rows;
}

async function countCommits(recipeId) {
    const [rows] = await pool.query('SELECT COUNT(*) AS commit_count FROM recipe_commits WHERE recipe_id = ?', [recipeId]);
    return Number(rows[0].commit_count);
}

async function getCommit(recipeId, commitHash) {
    const [rows] = await pool.query(
        `${COMMIT_SELECT} WHERE c.recipe_id = ? AND c.commit_hash = ?`,
        [recipeId, commitHash]
    );
    if (!rows[0]) {
        return null;
    }
    const changes = await readDiff(pool, recipeId, {
        source: (table) => `dolt_diff_${table}`,
        where: 'to_commit = ?',
        whereParams: [commitHash]
    });
    return { ...rows[0], changes };
}

async function readLines(executor, { table, columns }, recipeId, commitHash) {
    const [rows] = await executor.query(
        `SELECT line_id, sort_order, ${columns.join(', ')} FROM ${table}${asOf(commitHash)} WHERE recipe_id = ?`,
        withAsOf(commitHash, [recipeId])
    );
    return new Map(rows.map((row) => [row.line_id, withoutExternalImages(row)]));
}

function onTopOf(current, row, columns) {
    const changed = changedColumns(row, columns);
    return {
        ...row,
        ...Object.fromEntries(columns.flatMap((column) => [
            [`from_${column}`, current[column]],
            [`to_${column}`, changed.includes(column) ? row[`to_${column}`] : current[column]]
        ]))
    };
}

function lineChangesOnTopOf(baseLines, currentLines, rows, columns) {
    return rows.flatMap((row) => {
        const baseLine = baseLines.get(row.from_line_id);
        if (row.diff_type === 'removed') {
            return baseLine ? [onTopOf(baseLine, row, columns)] : [];
        }
        if (row.diff_type === 'modified' && baseLine) {
            const change = onTopOf(baseLine, row, columns);
            return changedColumns(change, columns).length > 0 ? [change] : [];
        }
        const isTaken = baseLines.has(row.to_line_id) || currentLines.has(row.to_line_id);
        return [{ ...row, diff_type: 'added', to_line_id: isTaken ? crypto.randomUUID() : row.to_line_id }];
    });
}

// What the fork changed since it last matched its parent, as changes to the parent's version of that time.
async function readForkChanges(executor, { forkRecipeId, parentRecipeId, baseCommit, headCommit }) {
    const [changes, parent] = await Promise.all([
        readDiff(executor, forkRecipeId, {
            source: (table) => `DOLT_DIFF(?, ?, '${table}')`,
            sourceParams: [baseCommit, headCommit]
        }),
        readContent(executor, parentRecipeId, baseCommit)
    ]);
    const lineChanges = await Promise.all(Object.entries(LINE_TABLES).map(async ([key, spec]) => {
        const [baseLines, currentLines] = await Promise.all([
            readLines(executor, spec, parentRecipeId, baseCommit),
            readLines(executor, spec, parentRecipeId, null)
        ]);
        return [key, lineChangesOnTopOf(baseLines, currentLines, changes[key], ['sort_order', ...spec.columns])];
    }));
    return {
        info: changes.info
            .map(({ from_title, to_title, ...row }) => onTopOf(parent, row, MERGEABLE_INFO_COLUMNS))
            .filter((row) => changedColumns(row, MERGEABLE_INFO_COLUMNS).length > 0),
        tools: changes.tools.filter((row) => (
            row.diff_type === 'removed' ? parent.tools.includes(row.from_name) : !parent.tools.includes(row.to_name)
        )),
        ...Object.fromEntries(lineChanges)
    };
}

function hasChanges(changes) {
    return Object.values(changes).some((rows) => rows.length > 0);
}

function sameValue(a, b) {
    return (a ?? null) === (b ?? null) || (a != null && b != null && String(a) === String(b));
}

function changedColumns(row, columns) {
    if (row.diff_type === 'added') {
        return columns;
    }
    return columns.filter((column) => !sameValue(row[`from_${column}`], row[`to_${column}`]));
}

async function applyLineChanges(connection, recipeId, { table, columns }, rows) {
    const removedIds = rows.filter((row) => row.diff_type === 'removed').map((row) => row.from_line_id);
    if (removedIds.length > 0) {
        await connection.query(`DELETE FROM ${table} WHERE recipe_id = ? AND line_id IN (?)`, [recipeId, removedIds]);
    }
    const allColumns = ['sort_order', ...columns];
    // An unchanged column must keep the parent's own value, so rows are written together only when the same columns changed.
    const rowsByAssignments = Map.groupBy(
        rows.filter((row) => row.diff_type !== 'removed' && changedColumns(row, allColumns).length > 0),
        (row) => changedColumns(row, allColumns).map((column) => `${column} = VALUES(${column})`).join(', ')
    );
    for (const [assignments, changedRows] of rowsByAssignments) {
        await connection.query(
            `INSERT INTO ${table} (recipe_id, line_id, ${allColumns.join(', ')})
             VALUES ?
             ON DUPLICATE KEY UPDATE ${assignments}`,
            [changedRows.map((row) => [recipeId, row.to_line_id, ...allColumns.map((column) => row[`to_${column}`])])]
        );
    }
}

async function applyToolChanges(connection, recipeId, rows) {
    const removedNames = rows.filter((row) => row.diff_type === 'removed').map((row) => row.from_name);
    const addedNames = rows.filter((row) => row.diff_type === 'added').map((row) => row.to_name);
    if (removedNames.length > 0) {
        await connection.query('DELETE FROM recipe_tools WHERE recipe_id = ? AND name IN (?)', [recipeId, removedNames]);
    }
    if (addedNames.length > 0) {
        // A proposal made before the merge may still add a 'heat' row; it lands as a tool.
        await connection.query(
            'INSERT IGNORE INTO recipe_tools (recipe_id, kind, name) VALUES ?',
            [addedNames.map((name) => [recipeId, TOOL_KIND, name])]
        );
    }
}

async function applyInfoChanges(connection, recipeId, [row]) {
    const changed = row && row.diff_type !== 'removed' ? changedColumns(row, MERGEABLE_INFO_COLUMNS) : [];
    if (changed.length > 0) {
        await connection.query(
            `UPDATE recipe_contents SET ${changed.map((column) => `${column} = ?`).join(', ')} WHERE recipe_id = ?`,
            [...changed.map((column) => row[`to_${column}`]), recipeId]
        );
    }
}

async function applyChanges(connection, recipeId, changes) {
    await applyInfoChanges(connection, recipeId, changes.info);
    await applyToolChanges(connection, recipeId, changes.tools);
    await applyLineChanges(connection, recipeId, LINE_TABLES.ingredients, changes.ingredients);
    await applyLineChanges(connection, recipeId, LINE_TABLES.steps, changes.steps);
}

async function hasTooManyLines(connection, recipeId) {
    for (const { table } of Object.values(LINE_TABLES)) {
        const [rows] = await connection.query(`SELECT COUNT(*) AS line_count FROM ${table} WHERE recipe_id = ?`, [recipeId]);
        if (Number(rows[0].line_count) > MAX_LINES) {
            return true;
        }
    }
    return false;
}

async function readConflicts(connection) {
    const [tables] = await connection.query('SELECT `table`, num_conflicts FROM dolt_conflicts');
    return tables.map((row) => ({ table: row.table, count: Number(row.num_conflicts) }));
}

const enterMerge = concurrencyGate({ total: 4, perKey: 1, waitingPerKey: 10 });

/**
 * Merges a fork into its parent with DOLT_MERGE. The fork's changes since baseCommit are
 * replayed onto the parent's rows on a short-lived branch rooted at baseCommit, so Dolt
 * performs the three-way merge against the parent's own edits. The branch is always deleted.
 * The merge is committed only if beforeCommit succeeds; otherwise it is discarded.
 * Both recipes stay locked meanwhile, and the fork must still be at expectedHead.
 *
 * @returns {Promise<{status: 'empty'} | {status: 'moved'} | {status: 'too-long'} | {status: 'conflict', conflicts: object[]} | {status: 'merged', commit: string}>}
 */
async function mergeFork(merge) {
    const leave = await enterMerge(merge.mergerId);
    try {
        return await retryLostWrites(() => mergeForkOnce(merge));
    } finally {
        leave();
    }
}

async function mergeForkOnce({
    label, forkRecipeId, parentRecipeId, expectedHead, proposerId, mergerId, proposalMessage, message, beforeCommit, afterCommit
}) {
    if (!isAutoCommitEnabled()) {
        throw Object.assign(new Error('Merging requires DOLT_AUTO_COMMIT'), { status: 503 });
    }
    const connection = await createDedicatedConnection();
    const branch = `merge-${label}-${crypto.randomBytes(4).toString('hex')}`;
    let branchCreated = false;

    try {
        await lockRecipes(connection, [forkRecipeId, parentRecipeId]);
        const [[forkHead], [forkRows]] = await Promise.all([
            listCommits(forkRecipeId, { limit: 1 }),
            pool.query('SELECT base_commit FROM recipes WHERE recipe_id = ?', [forkRecipeId])
        ]);
        if (!forkRows[0] || forkHead?.commit_hash !== expectedHead) {
            return { status: 'moved' };
        }
        const baseCommit = forkRows[0].base_commit;
        const changes = await readForkChanges(connection, { forkRecipeId, parentRecipeId, baseCommit, headCommit: expectedHead });
        if (!hasChanges(changes)) {
            return { status: 'empty' };
        }
        const proposerAuthor = commitAuthor(proposerId);
        const mergerAuthor = commitAuthor(mergerId);

        await connection.query('CALL DOLT_BRANCH(?, ?)', [branch, baseCommit]);
        branchCreated = true;

        await connection.query(`USE \`${databaseName}/${branch}\``);
        await connection.beginTransaction();
        await applyChanges(connection, parentRecipeId, changes);
        const proposalCommit = await commitAs(connection, proposalMessage, proposerAuthor);
        await connection.commit();
        await connection.query(`USE \`${databaseName}\``);

        // --no-commit keeps the merge inside this transaction so ROLLBACK can still discard it.
        await connection.query('SET autocommit = 0');
        const [mergeResult] = await connection.query("CALL DOLT_MERGE(?, '--no-ff', '--no-commit')", [branch]);
        if (Number(firstRow(mergeResult).conflicts) > 0) {
            const conflicts = await readConflicts(connection);
            await connection.query('ROLLBACK');
            return { status: 'conflict', conflicts };
        }

        if (await hasTooManyLines(connection, parentRecipeId)) {
            await connection.query('ROLLBACK');
            return { status: 'too-long' };
        }

        await clearExternalImages(connection, parentRecipeId);
        await beforeCommit(connection);
        const commit = await commitAs(connection, message, mergerAuthor);
        await afterCommit(connection, commit, proposalCommit);
        await connection.query('COMMIT');
        return { status: 'merged', commit };
    } catch (error) {
        await connection.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        await connection.query('SET autocommit = 1').catch(() => {});
        await connection.query(`USE \`${databaseName}\``).catch(() => {});
        if (branchCreated) {
            await connection.query("CALL DOLT_BRANCH('-D', ?)", [branch]).catch((error) => {
                console.error(`Failed to delete merge branch ${branch}:`, error.message);
            });
        }
        await connection.end();
    }
}

async function deleteStaleMergeBranches() {
    const [rows] = await pool.query("SELECT name FROM dolt_branches WHERE name LIKE 'merge-%'");
    if (rows.length > 0) {
        await pool.query("CALL DOLT_BRANCH('-D', ?)", [rows.map((row) => row.name)]);
    }
}

async function headCommit(executor = pool) {
    const [rows] = await executor.query("SELECT HASHOF('HEAD') AS hash");
    return rows[0].hash;
}

module.exports = {
    readContent,
    listExternalImages,
    listToolsByRecipeIds,
    createContent,
    updateContent,
    writeIngredients,
    copyContent,
    deleteContent,
    recordCommit,
    listCommits,
    countCommits,
    getCommit,
    readForkChanges,
    hasChanges,
    mergeFork,
    deleteStaleMergeBranches,
    headCommit
};
