// Turns Dolt diff rows (from_xxx / to_xxx columns side by side) into the sections and fields a screen shows.
// Only sections with changes are returned, and in each row only the fields that matter:
// for "modified" the ones whose value changed, for "added" / "removed" the ones with a value.
const { toGrams } = require('./foodTable');

const CHANGE_SECTIONS = ['info', 'tools', 'ingredients', 'steps'];

// unit and grams are shown as part of the amount; line_id and kind are bookkeeping.
const COLUMNS_SHOWN_INSIDE_OTHERS = new Set(['line_id', 'kind', 'unit', 'grams']);

const roundGrams = (value) => (value == null ? null : Math.round(value * 10) / 10);

function columnNamesOf(diffRow) {
    return Object.keys(diffRow)
        .filter((column) => column.startsWith('to_'))
        .map((column) => column.slice('to_'.length))
        .filter((name) => !COLUMNS_SHOWN_INSIDE_OTHERS.has(name));
}

function amountSide(diffRow, side) {
    const amount = diffRow[`${side}_amount`];
    const unit = diffRow[`${side}_unit`] ?? null;
    if (amount == null && unit == null) {
        return null;
    }
    const grams = roundGrams(toGrams({ name: diffRow[`${side}_name`], amount, unit }));
    return { amount: amount == null ? null : Number(amount), unit, grams };
}

function sideValue(diffRow, name, side) {
    if (name === 'amount') {
        return amountSide(diffRow, side);
    }
    const value = diffRow[`${side}_${name}`];
    return value === undefined || value === '' ? null : value;
}

function isSameValue(name, fromValue, toValue) {
    if (name === 'amount') {
        return (fromValue?.amount ?? null) === (toValue?.amount ?? null) && (fromValue?.unit ?? null) === (toValue?.unit ?? null);
    }
    return String(fromValue ?? '') === String(toValue ?? '');
}

// "大さじ1 → 15g" is the same amount; "150g → 120g" is 30 g less.
function gramsDelta(fromValue, toValue) {
    if (fromValue?.grams == null || toValue?.grams == null) {
        return null;
    }
    return roundGrams(toValue.grams - fromValue.grams);
}

// Which ingredient or step a modified row is about.
function subjectOf(section, diffRow) {
    if (diffRow.diff_type !== 'modified') {
        return null;
    }
    if (section === 'ingredients') {
        return { kind: 'ingredient', name: diffRow.to_name ?? diffRow.from_name ?? '' };
    }
    if (section === 'steps') {
        return { kind: 'step', number: Number(diffRow.to_sort_order ?? diffRow.from_sort_order) + 1 };
    }
    return null;
}

function toChangedFields(diffRow) {
    return columnNamesOf(diffRow)
        .map((name) => {
            const from = diffRow.diff_type === 'added' ? null : sideValue(diffRow, name, 'from');
            const to = diffRow.diff_type === 'removed' ? null : sideValue(diffRow, name, 'to');
            return { name, from, to };
        })
        .filter(({ name, from, to }) => {
            if (diffRow.diff_type === 'modified') {
                return !isSameValue(name, from, to);
            }
            return name !== 'sort_order' && (diffRow.diff_type === 'removed' ? from : to) !== null;
        })
        .map((field) => (
            field.name === 'amount' && diffRow.diff_type === 'modified'
                ? { ...field, grams_delta: gramsDelta(field.from, field.to) }
                : field
        ));
}

function toChangeSections(changes) {
    if (!changes) {
        return null;
    }
    return CHANGE_SECTIONS
        .map((section) => ({
            section,
            rows: (changes[section] ?? []).map((diffRow) => ({
                diff_type: diffRow.diff_type,
                subject: subjectOf(section, diffRow),
                fields: toChangedFields(diffRow)
            })).filter((row) => row.diff_type !== 'modified' || row.fields.length > 0)
        }))
        .filter(({ rows }) => rows.length > 0);
}

module.exports = { toChangeSections };
