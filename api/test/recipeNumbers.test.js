const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule, loadModule } = require('./helpers');

mockModule('db/ingredientDb.js', { densitiesOf: async () => new Map() });
const { applyChangesToContent } = loadModule('services/recipeNumbers.js');

test('提案の差分を元のレシピに当てると、取り込んだ後の材料と人数になる', () => {
    const before = {
        servings: 2,
        ingredients: [
            { id: 'a', name: '醤油', amount: 2, unit: '大さじ' },
            { id: 'b', name: '砂糖', amount: 1, unit: '大さじ' }
        ]
    };
    const after = applyChangesToContent(before, {
        info: [{ diff_type: 'modified', from_servings: 2, to_servings: 4 }],
        ingredients: [
            { diff_type: 'modified', to_line_id: 'a', to_name: '醤油', to_amount: 1.5, to_unit: '大さじ' },
            { diff_type: 'removed', from_line_id: 'b' },
            { diff_type: 'added', to_line_id: 'c', to_name: 'みりん', to_amount: 1, to_unit: '大さじ' }
        ]
    });
    assert.equal(after.servings, 4);
    assert.deepEqual(after.ingredients.map((item) => [item.name, item.amount]), [['醤油', 1.5], ['みりん', 1]]);
});

test('人数を変えていない提案は、元のレシピの今の人数を残す', () => {
    const after = applyChangesToContent(
        { servings: 3, ingredients: [] },
        { info: [{ diff_type: 'modified', from_servings: 2, to_servings: 2, from_description: 'a', to_description: 'b' }], ingredients: [] }
    );
    assert.equal(after.servings, 3);
});
