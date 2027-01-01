const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers');

const { findFood, formatAmountText, nutritionOf, parseAmountText, scaleIngredient } = loadModule('services/foodTable.js');

const LONGEST_BODY = 200_000;

function millisecondsFor(work) {
    const startedAt = performance.now();
    work();
    return performance.now() - startedAt;
}

test('長い空白をはさんだ分量でも、読み取りの時間は長さに比例する', () => {
    const spaces = ' '.repeat(LONGEST_BODY);
    for (const text of [`a${spaces}a`, `1${spaces}1`, `大さじ${spaces}a`, `1${spaces}½`]) {
        assert.ok(millisecondsFor(() => parseAmountText(text)) < 500, `${text.slice(0, 3).trim()} …`);
    }
});

test('1文字が何文字にも広がる名前は、広げたあとの255文字だけで探す', () => {
    const letterOf18 = '\uFDFA';
    assert.equal(findFood(`${letterOf18.repeat(2)}砂糖`).food.names.includes('砂糖'), true);
    assert.equal(findFood(`${letterOf18.repeat(15)}砂糖`), null);
});

test('分量の読み取り方は変わらない', () => {
    const expected = {
        '200g': { amount: 200, unit: 'g' },
        '200  g': { amount: 200, unit: 'g' },
        '大さじ1と1/2': { amount: 1.5, unit: '大さじ' },
        '大さじ  1': { amount: 1, unit: '大さじ' },
        '1/2個': { amount: 0.5, unit: '個' },
        '½カップ': { amount: 0.5, unit: 'カップ' },
        '大さじ1½': { amount: 1.5, unit: '大さじ' },
        '１ ¾個': { amount: 1.75, unit: '個' },
        '小さじ11⁄2': { amount: 1.5, unit: '小さじ' },
        '103⁄4カップ': { amount: 10.75, unit: 'カップ' },
        '3': { amount: 3, unit: null },
        '1〜2個': { amount: null, unit: '1〜2個' },
        '1 〜個': { amount: 1, unit: '〜個' },
        '1〜個': { amount: null, unit: '1〜個' },
        '約 3 個': { amount: null, unit: '約 3 個' },
        '少々': { amount: null, unit: '少々' },
        '  ': { amount: null, unit: null }
    };
    for (const [text, parsed] of Object.entries(expected)) {
        assert.deepEqual(parseAmountText(text), parsed, text);
    }
});

test('分数で書いた分量は、小数第2位で保存しても同じ分数に戻る', () => {
    for (const text of ['1/8個', '1/6個', '大さじ1/3', 'カップ3/8', '5/8本', '1と5/6枚', '小さじ2と7/8']) {
        const { amount, unit } = parseAmountText(text);
        assert.equal(formatAmountText({ amount: Number(amount.toFixed(2)), unit }), text);
    }
    assert.equal(formatAmountText({ amount: 0.13, unit: 'kg' }), '0.13kg');
});

test('塩分と糖質は、量の分かる材料だけを足し、数えなかったものと推測したものを教える', () => {
    const ingredients = [
        { name: '砂糖', amount: 100, unit: 'g' },
        { name: '塩', amount: 1, unit: '小さじ' },
        { name: '玉ねぎ（みじん切り）', amount: 1, unit: '個' },
        { name: '国産の上白糖', amount: 10, unit: 'g' },
        { name: 'ふしぎな粉', amount: 10, unit: 'g' },
        { name: '醤油', amount: null, unit: '少々' }
    ];
    assert.deepEqual(nutritionOf(ingredients, 2), {
        per_serving: true,
        salt: 3,
        sugar: 61.2,
        counted: ['砂糖', '塩', '玉ねぎ（みじん切り）', '国産の上白糖'],
        unknown: ['ふしぎな粉'],
        unmeasured: ['醤油'],
        guessed: [{ name: '国産の上白糖', food: '車糖 上白糖' }]
    });
    const { per_serving, salt, sugar } = nutritionOf(ingredients, null);
    assert.deepEqual([per_serving, salt, sugar], [false, 6, 122.3]);
});

test('人数を変えた分量は、量りやすい単位と数に丸める', () => {
    const scaled = (amount, unit, ratio, options) => {
        const line = scaleIngredient({ name: '砂糖', amount, unit }, ratio, options);
        return [line.amount, line.unit];
    };
    assert.deepEqual(
        [scaled(1, 'kg', 0.5), scaled(1, 'kg', 1.5), scaled(333, 'g', 1), scaled(1, '小さじ', 3), scaled(1, '大さじ', 1 / 3), scaled(3, '個', 0.5)],
        [[500, 'g'], [1.5, 'kg'], [335, 'g'], [1, '大さじ'], [1, '小さじ'], [1.5, '個']]
    );
    assert.deepEqual([scaled(null, '少々', 2), scaled(1, '大さじ', 2, { grams: true })], [[null, '少々'], [18, 'g']]);
});
