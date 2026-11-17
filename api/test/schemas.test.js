const test = require('node:test');
const assert = require('node:assert/strict');
const { ArkErrors } = require('arktype');
require('arktype/config').configure({ onUndeclaredKey: 'delete' });
const { loadModule } = require('./helpers');

const { createRecipeSchema: recipeSchema, searchQuerySchema } = loadModule('schemas/recipeSchemas.js');
const { registerSchema, profileUpdateSchema } = loadModule('schemas/accountSchemas.js');

test('画像URLは http(s) だけを受け付ける', () => {
    assert.ok(recipeSchema({ title: 'a', thumbnail: 'javascript:alert(1)' }) instanceof ArkErrors);
    assert.ok(recipeSchema({ title: 'a', steps: [{ body: 'b', image_url: 'data:text/html,x' }] }) instanceof ArkErrors);

    const recipe = recipeSchema({ title: 'a', thumbnail: ' HTTPS://example.com/a.png ', steps: [{ body: 'b', image_url: '' }] });
    assert.equal(recipe.thumbnail, 'HTTPS://example.com/a.png');
    assert.equal(recipe.steps[0].image_url, null);
});

test('ユーザー名に < > や制御文字は使えず、パスワードは8文字以上', () => {
    const valid = { username: 'tanaka', email: 'tanaka@example.com', password: 'password1' };
    assert.ok(!(registerSchema(valid) instanceof ArkErrors));
    assert.ok(registerSchema({ ...valid, username: 'a<b>' }) instanceof ArkErrors);
    assert.ok(registerSchema({ ...valid, username: 'a\nb' }) instanceof ArkErrors);
    assert.ok(registerSchema({ ...valid, password: 'short' }) instanceof ArkErrors);
});

test('人数は1〜99の整数か空、公開範囲は public / private だけ', () => {
    assert.equal(recipeSchema({ title: 'a', servings: '' }).servings, null);
    assert.equal(recipeSchema({ title: 'a', servings: '4' }).servings, 4);
    assert.ok(recipeSchema({ title: 'a', servings: 0 }) instanceof ArkErrors);
    assert.ok(recipeSchema({ title: 'a', visibility: 'public_draft' }) instanceof ArkErrors);
});

test('検索の件数は既定50件で、100件まで', () => {
    assert.equal(searchQuerySchema({ q: ' 肉 ' }).q, '肉');
    assert.equal(searchQuerySchema({ q: '肉' }).limit, 50);
    assert.ok(searchQuerySchema({ q: '肉', limit: '1000' }) instanceof ArkErrors);
});

test('人数だけでも検索でき、人数は1〜99', () => {
    assert.equal(searchQuerySchema({ servings: '4' }).servings, 4);
    assert.ok(searchQuerySchema({ servings: '0' }) instanceof ArkErrors);
});

test('自己紹介は300文字までで、空にすると消える', () => {
    assert.equal(profileUpdateSchema({ bio: ' 煮込み好き ' }).bio, '煮込み好き');
    assert.equal(profileUpdateSchema({ bio: '  ' }).bio, null);
    assert.ok(!('avatar_url' in profileUpdateSchema({ bio: 'a' })));
    assert.ok(profileUpdateSchema({ bio: 'a'.repeat(301) }) instanceof ArkErrors);
});

test('材料の単位は一覧から選んだものだけで、表記ゆれはそろえる', () => {
    const recipe = recipeSchema({
        title: 'a',
        ingredients: [
            { name: '水', amount: '200', unit: 'ml' },
            { name: '塩', amount: 1, unit: '少々' },
            { name: '卵', amount: 2, unit: '' }
        ]
    });
    assert.deepEqual(recipe.ingredients.map(({ amount, unit }) => ({ amount, unit })), [
        { amount: 200, unit: 'mL' },
        { amount: null, unit: '少々' },
        { amount: 2, unit: null }
    ]);
    assert.ok(recipeSchema({ title: 'a', ingredients: [{ name: '卵', amount: '1〜2', unit: '個' }] }) instanceof ArkErrors);
    assert.ok(recipeSchema({ title: 'a', ingredients: [{ name: '卵', amount: 1, unit: 'ダース' }] }) instanceof ArkErrors);
    assert.ok(recipeSchema({ title: 'a', ingredients: [{ name: '卵', amount: -1, unit: '個' }] }) instanceof ArkErrors);
});
