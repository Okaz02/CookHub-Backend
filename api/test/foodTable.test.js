const test = require('node:test');
const assert = require('node:assert/strict');
const {
    normalizeUnit, findFood, toGrams, nutritionOf, nutritionDelta, scaleIngredient
} = require('../src/services/foodTable');

test('単位は表記ゆれを mL や 大さじ にそろえる', () => {
    assert.equal(normalizeUnit('ml'), 'mL');
    assert.equal(normalizeUnit('ｍｌ'), 'mL');
    assert.equal(normalizeUnit('cc'), 'mL');
    assert.equal(normalizeUnit('大匙'), '大さじ');
    assert.equal(normalizeUnit(' g '), 'g');
    assert.equal(normalizeUnit(''), null);
    assert.equal(normalizeUnit('房'), '房');
});

test('材料名はカタカナ・括弧書き・部分一致でも成分表の食品に結びつく', () => {
    assert.equal(findFood('醤油').food.code, '17007');
    assert.equal(findFood('タマネギ').food.code, '06153');
    assert.equal(findFood('玉ねぎ（みじん切り）').food.code, '06153');
    assert.deepEqual(
        { code: findFood('新玉ねぎ').food.code, exact: findFood('新玉ねぎ').exact },
        { code: '06153', exact: false }
    );
    assert.equal(findFood('塩こしょう').food.code, '17012');
    assert.equal(findFood('謎のスパイス'), null);
});

test('大さじ・カップは日本の計量（大さじ15mL・カップ200mL）と食材ごとの重さで g にする', () => {
    assert.equal(toGrams({ name: '醤油', amount: 1, unit: '大さじ' }), 18);
    assert.equal(toGrams({ name: '砂糖', amount: 1, unit: '大さじ' }), 9);
    assert.equal(toGrams({ name: '塩', amount: 1, unit: '小さじ' }), 6);
    assert.equal(toGrams({ name: '牛乳', amount: 1, unit: 'カップ' }), 200);
    assert.equal(toGrams({ name: '卵', amount: 2, unit: '個' }), 100);
    assert.equal(toGrams({ name: '豚バラ肉', amount: 0.2, unit: 'kg' }), 200);
    assert.equal(toGrams({ name: '塩', amount: null, unit: '少々' }), null);
    assert.equal(toGrams({ name: '謎の粉', amount: 1, unit: '大さじ' }), null);
    assert.equal(toGrams({ name: '謎の粉', amount: 1, unit: '大さじ' }, 0.5), 7.5);
});

test('塩分と糖質は1人分あたりで出し、数えられなかった材料を分けて返す', () => {
    const nutrition = nutritionOf([
        { name: '醤油', amount: 2, unit: '大さじ' },
        { name: '砂糖', amount: 1, unit: '大さじ' },
        { name: 'こしょう', amount: null, unit: '少々' },
        { name: '謎のスパイス', amount: 1, unit: '小さじ' }
    ], 2);
    // 醤油36g × 14.5% = 5.22g, 砂糖9g × 99.3% + 醤油36g × 1.6%
    assert.equal(nutrition.per_serving, true);
    assert.equal(nutrition.salt, 2.6);
    assert.equal(nutrition.sugar, 4.8);
    assert.deepEqual(nutrition.counted, ['醤油', '砂糖']);
    assert.deepEqual(nutrition.unmeasured, ['こしょう']);
    assert.deepEqual(nutrition.unknown, ['謎のスパイス']);
});

test('改良前後の差は、表示する丸めた値どうしの差にする', () => {
    const before = nutritionOf([{ name: '醤油', amount: 2, unit: '大さじ' }], 2);
    const after = nutritionOf([{ name: '醤油', amount: 1.5, unit: '大さじ' }], 2);
    assert.deepEqual(nutritionDelta(before, after), { salt: -0.6, sugar: -0.1 });
});

test('人数の換算は単位ごとに読みやすい量に丸める', () => {
    assert.deepEqual(scaleIngredient({ name: '醤油', amount: 1, unit: '大さじ' }, 2), { name: '醤油', amount: 2, unit: '大さじ' });
    assert.deepEqual(scaleIngredient({ name: '醤油', amount: 1, unit: '大さじ' }, 0.5), { name: '醤油', amount: 1.5, unit: '小さじ' });
    assert.deepEqual(scaleIngredient({ name: '塩', amount: 2, unit: '小さじ' }, 1.5), { name: '塩', amount: 1, unit: '大さじ' });
    assert.deepEqual(scaleIngredient({ name: '豚肉', amount: 150, unit: 'g' }, 1.5), { name: '豚肉', amount: 225, unit: 'g' });
    assert.deepEqual(scaleIngredient({ name: '玉ねぎ', amount: 1, unit: '個' }, 0.5), { name: '玉ねぎ', amount: 0.5, unit: '個' });
    assert.deepEqual(scaleIngredient({ name: '卵', amount: 3, unit: '個' }, 1.5), { name: '卵', amount: 4.5, unit: '個' });
    assert.deepEqual(scaleIngredient({ name: 'こしょう', amount: null, unit: '少々' }, 2), { name: 'こしょう', amount: null, unit: '少々' });
    assert.deepEqual(scaleIngredient({ name: '水', amount: 300, unit: 'ml' }, 2), { name: '水', amount: 600, unit: 'mL' });
});

test('g にそろえる換算では、重さの分かる材料だけ g にする', () => {
    assert.deepEqual(scaleIngredient({ name: '醤油', amount: 2, unit: '大さじ' }, 1, { grams: true }), { name: '醤油', amount: 36, unit: 'g' });
    assert.deepEqual(scaleIngredient({ name: '卵', amount: 2, unit: '個' }, 2, { grams: true }), { name: '卵', amount: 200, unit: 'g' });
    assert.deepEqual(scaleIngredient({ name: '謎の粉', amount: 1, unit: '大さじ' }, 1, { grams: true }), { name: '謎の粉', amount: 1, unit: '大さじ' });
});
