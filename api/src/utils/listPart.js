async function readListPart(readRows, { offset, limit }) {
    const rows = await readRows({ offset, limit: limit + 1 });
    return { data: rows.slice(0, limit), has_more: rows.length > limit };
}

async function readScreenLists(readRowsByList, { list, ...range }) {
    const names = list ? [list] : Object.keys(readRowsByList);
    const parts = await Promise.all(names.map((name) => readListPart(readRowsByList[name], range)));
    return {
        data: Object.fromEntries(names.map((name, index) => [name, parts[index].data])),
        has_more: Object.fromEntries(names.map((name, index) => [name, parts[index].has_more]))
    };
}

module.exports = { readListPart, readScreenLists };
