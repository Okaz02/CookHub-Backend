// Ingredient names → 日本食品標準成分表（八訂）増補2023 foods, for grams, salt and 糖質.
// Spoon weights are the usual Japanese kitchen weights (大さじ = 15 mL, カップ = 200 mL),
// not US cups or USDA portions.
const jpFoods = require('../data/jp-foods.json');
const { units } = require('../data/units.json');

const UNIT_ALIASES = {
    ml: 'mL', cc: 'mL', l: 'L', グラム: 'g', キロ: 'kg',
    大匙: '大さじ', 小匙: '小さじ', カップ: 'カップ', cup: 'カップ', ケ: '個', コ: '個'
};

const unitByName = new Map(units.map((unit) => [unit.name, unit]));
const UNIT_NAMES = units.map((unit) => unit.name);

function normalizeUnit(unit) {
    if (unit == null) {
        return null;
    }
    const value = String(unit).normalize('NFKC').trim();
    if (value === '') {
        return null;
    }
    return unitByName.has(value) ? value : (UNIT_ALIASES[value] ?? UNIT_ALIASES[value.toLowerCase()] ?? value);
}

function isKnownUnit(unit) {
    return unitByName.has(unit);
}

function toHiragana(text) {
    return text.replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60));
}

// "玉ねぎ（みじん切り）" and "タマネギ" both become "玉ねぎ"-like keys.
function nameKey(name) {
    return toHiragana(String(name).normalize('NFKC'))
        .replace(/\([^)]*\)|【[^】]*】|\[[^\]]*\]/g, '')
        .replace(/[\s・]/g, '');
}

function shortFoodName(food) {
    return food.replace(/＜[^＞]*＞|（[^）]*）|［[^］]*］/g, ' ').replace(/\s+/g, ' ').trim();
}

const foods = jpFoods.map((food) => ({ ...food, label: shortFoodName(food.food) }));
const foodByKey = new Map();
foods.forEach((food) => food.names.forEach((name) => foodByKey.set(nameKey(name), food)));
// Longest first, so "豚バラ薄切り肉" wins over "豚肉" inside "国産豚バラ薄切り肉".
const containedKeys = [...foodByKey.keys()].filter((key) => key.length >= 2).sort((a, b) => b.length - a.length);

/**
 * @returns {{ food: object, exact: boolean } | null} exact is false when only part of the name matched.
 */
function findFood(name) {
    const key = nameKey(name ?? '');
    if (!key) {
        return null;
    }
    const food = foodByKey.get(key);
    if (food) {
        return { food, exact: true };
    }
    const contained = containedKeys.find((candidate) => key.includes(candidate));
    return contained ? { food: foodByKey.get(contained), exact: false } : null;
}

function gramsPerMl(food, fallbackGramsPerMl = null) {
    if (food?.tbsp) {
        return food.tbsp / 15;
    }
    return fallbackGramsPerMl;
}

/**
 * Grams of one ingredient line, or null when it cannot be weighed (少々, unknown pieces, ...).
 * fallbackGramsPerMl is the USDA weight per volume for names outside the Japanese table.
 */
function toGrams({ name, amount, unit }, fallbackGramsPerMl = null) {
    const value = amount == null ? null : Number(amount);
    if (value == null || !Number.isFinite(value)) {
        return null;
    }
    const definition = unitByName.get(normalizeUnit(unit));
    const food = findFood(name)?.food ?? null;
    if (definition?.group === 'weight') {
        return value * definition.factor;
    }
    if (definition?.group === 'volume') {
        const density = gramsPerMl(food, fallbackGramsPerMl);
        return density == null ? null : value * definition.factor * density;
    }
    const perPiece = food?.pieces?.[definition?.name ?? ''];
    return perPiece ? value * perPiece : null;
}

function round(value, digits = 1) {
    const scale = 10 ** digits;
    return Math.round(value * scale) / scale;
}

/**
 * Salt (食塩相当量) and 糖質 (利用可能炭水化物) for a whole recipe, per serving when servings is set.
 * Lines that cannot be counted are listed so the total is never mistaken for complete.
 */
function nutritionOf(ingredients = [], servings = null, fallbackDensities = new Map()) {
    let salt = 0;
    let sugar = 0;
    const counted = [];
    const unknown = [];
    const unmeasured = [];
    const guessed = [];
    for (const item of ingredients) {
        const match = findFood(item.name);
        if (!match) {
            unknown.push(item.name);
            continue;
        }
        const grams = toGrams(item, fallbackDensities.get(item.name) ?? null);
        if (grams == null) {
            unmeasured.push(item.name);
            continue;
        }
        salt += grams * match.food.salt / 100;
        sugar += grams * match.food.sugar / 100;
        counted.push(item.name);
        if (!match.exact) {
            guessed.push({ name: item.name, food: match.food.label });
        }
    }
    const divisor = servings && servings > 0 ? servings : 1;
    return {
        per_serving: Boolean(servings && servings > 0),
        salt: round(salt / divisor),
        sugar: round(sugar / divisor),
        counted,
        unknown,
        unmeasured,
        guessed
    };
}

function nutritionDelta(before, after) {
    return {
        salt: round(after.salt - before.salt),
        sugar: round(after.sugar - before.sugar)
    };
}

const quarter = (value) => Math.max(0.25, Math.round(value * 4) / 4);
const half = (value) => Math.max(0.5, Math.round(value * 2) / 2);

function roundGrams(value) {
    if (value >= 100) {
        return Math.round(value / 5) * 5;
    }
    return value >= 10 ? Math.round(value) : Math.max(0.5, half(value));
}

function roundCount(value) {
    if (value < 1) {
        return quarter(value);
    }
    return value < 5 ? half(value) : Math.round(value);
}

// Spoons are re-picked from the volume so 小さじ3 reads 大さじ1 and 大さじ1/3 reads 小さじ1.
function roundVolume(ml, unit) {
    if (unit === '大さじ' || unit === '小さじ') {
        return ml >= 15 ? { amount: half(ml / 15), unit: '大さじ' } : { amount: quarter(ml / 5), unit: '小さじ' };
    }
    if (unit === 'カップ') {
        return ml >= 50 ? { amount: quarter(ml / 200), unit: 'カップ' } : roundVolume(ml, '大さじ');
    }
    if (unit === '合') {
        return { amount: half(ml / 180), unit: '合' };
    }
    if (unit === 'L') {
        return { amount: round(ml / 1000, 2), unit: 'L' };
    }
    return { amount: ml >= 100 ? Math.round(ml / 5) * 5 : Math.max(1, Math.round(ml)), unit: 'mL' };
}

/**
 * Scales one ingredient line by ratio. With toGramsToo, anything that can be weighed is written in g.
 * Words like 少々 and lines without an amount are left as they are.
 */
function scaleIngredient(item, ratio, { grams = false, fallbackGramsPerMl = null } = {}) {
    const unit = normalizeUnit(item.unit);
    const value = item.amount == null ? null : Number(item.amount);
    if (value == null || !Number.isFinite(value)) {
        return { ...item, unit };
    }
    const definition = unitByName.get(unit);
    if (grams && definition?.group !== 'weight') {
        const weight = toGrams({ ...item, unit }, fallbackGramsPerMl);
        if (weight != null) {
            return { ...item, amount: roundGrams(weight * ratio), unit: 'g' };
        }
    }
    const scaled = value * ratio;
    if (definition?.group === 'weight') {
        return definition.name === 'kg' && scaled < 1
            ? { ...item, amount: roundGrams(scaled * 1000), unit: 'g' }
            : { ...item, amount: definition.name === 'kg' ? round(scaled, 2) : roundGrams(scaled), unit };
    }
    if (definition?.group === 'volume') {
        return { ...item, ...roundVolume(scaled * definition.factor, unit) };
    }
    if (definition?.group === 'pinch' || definition?.group === 'word') {
        return { ...item, unit };
    }
    return { ...item, amount: roundCount(scaled), unit };
}

module.exports = {
    UNIT_NAMES,
    normalizeUnit,
    isKnownUnit,
    nameKey,
    findFood,
    gramsPerMl,
    toGrams,
    nutritionOf,
    nutritionDelta,
    scaleIngredient
};
