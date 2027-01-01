const crypto = require('crypto');
const { pool, createDedicatedConnection, retryLostWrites, databaseName } = require('./pool');
const { inTransaction, lockRecipe } = require('./transaction');
const { MAX_LINES, MAX_TOOLS } = require('../schemas/recipeSchemas');
const { uploadedImageOrNull } = require('../utils/imageUrl');
const { concurrencyGate } = require('../utils/concurrencyGate');
const { commitAuthor, commitAs, isAutoCommitEnabled } = require('../clients/doltClient');

const INFO_COLUMNS = ['title', 'description', 'thumbnail', 'servings'];
// A fork's title names the fork, so it is never proposed back to the parent.
const MERGEABLE_INFO_COLUMNS = ['description', 'thumbnail', 'servings'];

const LINE_TABLES = {
    ingredients: { table: 'recipe_ingredients', columns: ['name', 'amount', 'unit'] },
    steps: { table: 'recipe_steps', columns: ['body', 'image_url'] }
};

const VERSIONED_TABLES = {
    info: {
        table: 'recipe_contents',
        columns: INFO_COLUMNS,
        diffOrder: ''
    },
    tools: {
        table: 'recipe_tools',
        columns: ['kind', 'name'],
        diffOrder: 'ORDER BY to_kind, to_name, from_kind, from_name'
    },
    ingredients: {
        table: 'recipe_ingredients',
        columns: ['line_id', 'sort_order', ...LINE_TABLES.ingredients.columns],
        diffOrder: 'ORDER BY to_sort_order, from_sort_order'
    },
    steps: {
        table: 'recipe_steps',
        columns: ['line_id', 'sort_order', ...LINE_TABLES.steps.columns],
        diffOrder: 'ORDER BY to_sort_order, from_sort_order'
    }
};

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
    if (content.ingredients) {
        await writeIngredients(connection, recipeId, content.ingredients);
    }
    if (content.steps) {
        await writeLines(connection, recipeId, LINE_TABLES.steps, content.steps);
    }
}

async function writeIngredients(connection, recipeId, ingredients) {
    await writeLines(connection, recipeId, LINE_TABLES.ingredients, ingredients);
}

async function copyContent(connection, fromRecipeId, toRecipeId) {
    await Promise.all(Object.values(VERSIONED_TABLES).map(({ table, columns }) => connection.query(
        `INSERT INTO ${table} (recipe_id, ${columns.join(', ')}) SELECT ?, ${columns.join(', ')} FROM ${table} WHERE recipe_id = ?`,
        [toRecipeId, fromRecipeId]
    )));
    await clearExternalImages(connection, toRecipeId);
}

async function deleteContent(connection, recipeId) {
    await Promise.all(Object.values(VERSIONED_TABLES).map(({ table }) => connection.query(`DELETE FROM ${table} WHERE recipe_id = ?`, [recipeId])));
}

function diffColumns(columns) {
    return ['diff_type', ...columns.flatMap((column) => [`from_${column}`, `to_${column}`])].join(', ');
}

async function readDiff(executor, recipeId, { source, sourceParams = [], where = 'TRUE', whereParams = [] }) {
    const entries = await Promise.all(Object.entries(VERSIONED_TABLES).map(async ([key, { table, columns, diffOrder }]) => {
        const [rows] = await executor.query(
            `SELECT ${diffColumns(columns)} FROM ${source(table)}
             WHERE (to_recipe_id = ? OR from_recipe_id = ?) AND ${where} ${diffOrder}`,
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

async function listCommits(recipeId, { offset = 0, limit, executor = pool }) {
    const [rows] = await executor.query(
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
    const baseLinesById = new Map(baseLines.map((line, index) => [line.id, { ...line, sort_order: index }]));
    const takenIds = new Set([...baseLines, ...currentLines].map((line) => line.id));
    return rows.flatMap((row) => {
        const baseLine = baseLinesById.get(row.from_line_id);
        if (row.diff_type === 'removed') {
            return baseLine ? [onTopOf(baseLine, row, columns)] : [];
        }
        if (row.diff_type === 'modified' && baseLine) {
            const change = onTopOf(baseLine, row, columns);
            return changedColumns(change, columns).length > 0 ? [change] : [];
        }
        const isOnlyMoved = row.diff_type === 'modified' && changedColumns(row, columns).every((column) => column === 'sort_order');
        if (isOnlyMoved) {
            return [];
        }
        const lineId = takenIds.has(row.to_line_id) ? crypto.randomUUID() : row.to_line_id;
        return [{ ...row, diff_type: 'added', to_line_id: lineId, fork_line_id: row.to_line_id }];
    });
}

// What the fork changed since it last matched its parent, as changes to the parent's version of that time.
async function readForkChanges(executor, { forkRecipeId, parentRecipeId, baseCommit, headCommit }) {
    const [changes, parentBefore, parentNow] = await Promise.all([
        readDiff(executor, forkRecipeId, {
            source: (table) => `DOLT_DIFF(?, ?, '${table}')`,
            sourceParams: [baseCommit, headCommit]
        }),
        readContent(executor, parentRecipeId, baseCommit),
        readContent(executor, parentRecipeId)
    ]);
    return {
        info: changes.info
            .map(({ from_title, to_title, ...row }) => onTopOf(parentBefore, row, MERGEABLE_INFO_COLUMNS))
            .filter((row) => changedColumns(row, MERGEABLE_INFO_COLUMNS).length > 0),
        tools: changes.tools.filter((row) => (
            row.diff_type === 'removed' ? parentBefore.tools.includes(row.from_name) : !parentBefore.tools.includes(row.to_name)
        )),
        ...Object.fromEntries(Object.entries(LINE_TABLES).map(([key, { columns }]) => (
            [key, lineChangesOnTopOf(parentBefore[key], parentNow[key], changes[key], ['sort_order', ...columns])]
        )))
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

function changedValues(row, columns) {
    return Object.fromEntries(changedColumns(row, columns).map((column) => [column, row[`to_${column}`]]));
}

function withLineChanges(lines, rows, { columns }) {
    const linesById = new Map(lines.map((line) => [line.id, line]));
    rows.forEach((row) => {
        if (row.diff_type === 'removed') {
            linesById.delete(row.from_line_id);
        } else if (row.diff_type === 'added' || linesById.has(row.to_line_id)) {
            linesById.set(row.to_line_id, { ...linesById.get(row.to_line_id), ...changedValues(row, columns), id: row.to_line_id });
        }
    });
    return [...linesById.values()];
}

function withToolChanges(tools, rows) {
    const removedNames = rows.filter((row) => row.diff_type === 'removed').map((row) => row.from_name);
    const addedNames = rows.filter((row) => row.diff_type === 'added').map((row) => row.to_name);
    return [...new Set([...tools.filter((name) => !removedNames.includes(name)), ...addedNames])];
}

function withForkChanges(content, { info: [infoRow], tools, ingredients, steps }) {
    return {
        ...content,
        ...(infoRow && changedValues(infoRow, MERGEABLE_INFO_COLUMNS)),
        tools: withToolChanges(content.tools, tools),
        ingredients: withLineChanges(content.ingredients, ingredients, LINE_TABLES.ingredients),
        steps: withLineChanges(content.steps, steps, LINE_TABLES.steps)
    };
}

function clashesWith(current, row, columns) {
    const isChangedByOwner = (column) => !sameValue(current[column], row[`from_${column}`]);
    if (row.diff_type === 'added') {
        return false;
    }
    if (row.diff_type === 'removed') {
        return current !== undefined && columns.some(isChangedByOwner);
    }
    const changed = changedColumns(row, columns);
    return changed.length > 0 && (
        current === undefined || changed.some((column) => isChangedByOwner(column) && !sameValue(current[column], row[`to_${column}`]))
    );
}

function listConflicts(content, changes) {
    const clashingLines = Object.entries(LINE_TABLES).map(([key, { table, columns }]) => {
        const linesById = new Map(content[key].map((line) => [line.id, line]));
        return { table, count: changes[key].filter((row) => clashesWith(linesById.get(row.from_line_id), row, columns)).length };
    });
    const clashingInfo = changes.info.filter((row) => clashesWith(content, row, MERGEABLE_INFO_COLUMNS));
    return [{ table: VERSIONED_TABLES.info.table, count: clashingInfo.length }, ...clashingLines].filter(({ count }) => count > 0);
}

function longestSharedOrder(idsBefore, idsAfter) {
    const longest = (lists) => lists.reduce((best, list) => (list.length > best.length ? list : best), []);
    const placesBefore = new Map(idsBefore.map((id, place) => [id, place]));
    const lists = [];
    idsAfter.filter((id) => placesBefore.has(id)).forEach((id) => {
        const listsBeforeId = lists.filter((list) => placesBefore.get(list.at(-1)) < placesBefore.get(id));
        lists.push([...longest(listsBeforeId), id]);
    });
    return longest(lists);
}

function arrangeLikeFork(lines, { parentLines, forkLinesBefore, forkLines, rows }) {
    const idsOf = (rowsWithId) => rowsWithId.map(({ id }) => id);
    const newIds = new Map(rows.filter((row) => row.diff_type === 'added').map((row) => [row.fork_line_id, row.to_line_id]));
    const forkIds = idsOf(forkLines).map((id) => newIds.get(id) ?? id);
    const unmovedIds = longestSharedOrder(idsOf(forkLinesBefore), forkIds);
    const order = idsOf(parentLines).filter((id) => unmovedIds.includes(id) || !forkIds.includes(id));
    forkIds.forEach((id, index) => {
        if (!order.includes(id)) {
            order.splice(order.indexOf(forkIds[index - 1]) + 1, 0, id);
        }
    });
    return lines.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

async function readMergedContent(executor, fork) {
    const [changes, parent, forkBefore, forkNow] = await Promise.all([
        readForkChanges(executor, fork),
        readContent(executor, fork.parentRecipeId),
        readContent(executor, fork.forkRecipeId, fork.baseCommit),
        readContent(executor, fork.forkRecipeId, fork.headCommit)
    ]);
    if (!hasChanges(changes)) {
        return { status: 'empty' };
    }
    const conflicts = listConflicts(parent, changes);
    if (conflicts.length > 0) {
        return { status: 'conflict', conflicts };
    }
    const { tools, ingredients, steps, ...info } = withForkChanges(parent, changes);
    if (Math.max(ingredients.length, steps.length) > MAX_LINES) {
        return { status: 'too-long' };
    }
    if (tools.length > MAX_TOOLS) {
        return { status: 'too-many-tools' };
    }
    const changedLines = Object.entries({ ingredients, steps })
        .filter(([key]) => changes[key].length > 0)
        .map(([key, lines]) => [key, arrangeLikeFork(lines, {
            parentLines: parent[key], forkLinesBefore: forkBefore[key], forkLines: forkNow[key], rows: changes[key]
        })]);
    return { content: { ...info, ...(changes.tools.length > 0 && { tools }), ...Object.fromEntries(changedLines) } };
}

const enterMerge = concurrencyGate({ total: 4, perKey: 1, waitingPerKey: 10 });

/**
 * Merges a fork into its parent with DOLT_MERGE. The fork's changes since baseCommit are
 * applied to the parent's current content on a short-lived branch, which is always deleted.
 * The merge is committed only if beforeCommit succeeds; otherwise it is discarded.
 * Both recipes stay locked meanwhile, and the fork must still be at expectedHead.
 *
 * @returns {Promise<{status: 'empty'} | {status: 'moved'} | {status: 'too-long'} | {status: 'too-many-tools'} | {status: 'conflict', conflicts: object[]} | {status: 'merged', commit: string}>}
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
    const branch = `merge-${Date.now()}-${label}-${crypto.randomBytes(4).toString('hex')}`;
    let branchCreated = false;

    try {
        await lockRecipe(connection, Math.min(forkRecipeId, parentRecipeId));
        await lockRecipe(connection, Math.max(forkRecipeId, parentRecipeId));
        const [[forkHead], [forkRows]] = await Promise.all([
            listCommits(forkRecipeId, { limit: 1, executor: connection }),
            connection.query('SELECT base_commit FROM recipes WHERE recipe_id = ?', [forkRecipeId])
        ]);
        if (!forkRows[0] || forkHead?.commit_hash !== expectedHead) {
            return { status: 'moved' };
        }
        const { content, ...refusal } = await readMergedContent(connection, {
            forkRecipeId, parentRecipeId, baseCommit: forkRows[0].base_commit, headCommit: expectedHead
        });
        if (!content) {
            return refusal;
        }

        await connection.query('CALL DOLT_BRANCH(?)', [branch]);
        branchCreated = true;

        await connection.query(`USE \`${databaseName}/${branch}\``);
        await connection.beginTransaction();
        await updateContent(connection, parentRecipeId, content);
        const proposalCommit = await commitAs(connection, proposalMessage, commitAuthor(proposerId), { isEmptyAllowed: true });
        await connection.commit();
        await connection.query(`USE \`${databaseName}\``);

        // --no-commit keeps the merge inside this transaction so ROLLBACK can still discard it.
        await connection.query('SET autocommit = 0');
        await connection.query("CALL DOLT_MERGE(?, '--no-ff', '--no-commit')", [branch]);
        await beforeCommit(connection);
        const commit = await commitAs(connection, message, commitAuthor(mergerId), { isEmptyAllowed: true });
        await inTransaction(connection, () => afterCommit(connection, commit, proposalCommit));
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

const LONGEST_MERGE_MS = 10 * 60 * 1000;

async function deleteStaleMergeBranches() {
    const [rows] = await pool.query("SELECT name FROM dolt_branches WHERE name LIKE 'merge-%'");
    const isRunning = (name) => Number(name.split('-')[1]) > Date.now() - LONGEST_MERGE_MS;
    const staleNames = rows.map((row) => row.name).filter((name) => !isRunning(name));
    if (staleNames.length > 0) {
        await pool.query("CALL DOLT_BRANCH('-D', ?)", [staleNames]);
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
    withForkChanges,
    mergeFork,
    deleteStaleMergeBranches,
    headCommit
};
