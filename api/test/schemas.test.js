const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('valibot');
const { loadModule } = require('./helpers');

const { registerSchema, loginSchema } = loadModule('schemas/accountSchemas.js');
const { createRecipeSchema, pullRequestSchema, issueSchema } = loadModule('schemas/recipeSchemas.js');

const LONGEST_TEXT = 'あ'.repeat(21845);
const TOO_LONG_TEXT = 'あ'.repeat(21846);

test('登録のパスワードは72バイトまで', () => {
    const account = { username: 'tanaka', email: 'tanaka@example.com' };
    assert.ok(v.is(registerSchema, { ...account, password: 'あ'.repeat(24) }));
    assert.ok(!v.is(registerSchema, { ...account, password: 'あ'.repeat(25) }));
    assert.ok(v.is(registerSchema, { ...account, password: 'a'.repeat(72) }));
    assert.ok(!v.is(registerSchema, { ...account, password: 'a'.repeat(73) }));
});

test('72バイトを超えるパスワードで登録済みの人もログインできる', () => {
    assert.ok(v.is(loginSchema, { username: 'tanaka', password: 'あ'.repeat(25) }));
});

test('レシピの長文は TEXT 列に入る長さまで', () => {
    assert.ok(v.is(createRecipeSchema, { title: 'a', description: LONGEST_TEXT, steps: [{ body: LONGEST_TEXT }] }));
    assert.ok(!v.is(createRecipeSchema, { title: 'a', description: TOO_LONG_TEXT }));
    assert.ok(!v.is(createRecipeSchema, { title: 'a', steps: [{ body: TOO_LONG_TEXT }] }));
    assert.equal(v.parse(createRecipeSchema, { title: 'a', description: '  ' }).description, null);
});

test('提案と質問の説明文も TEXT 列に入る長さまで', () => {
    for (const schema of [pullRequestSchema, issueSchema]) {
        assert.ok(v.is(schema, { title: 'a', content: LONGEST_TEXT }));
        assert.ok(!v.is(schema, { title: 'a', content: TOO_LONG_TEXT }));
    }
});

test('材料の数量は0以上で DB の列に入る値だけ', () => {
    const withAmount = (amount) => v.is(createRecipeSchema, { title: 'a', ingredients: [{ name: 'b', amount }] });
    assert.ok(withAmount(0));
    assert.ok(withAmount(null));
    assert.ok(withAmount('99999999.99'));
    for (const amount of [-1, '-Infinity', 'Infinity', 100000000, 'abc']) {
        assert.ok(!withAmount(amount), String(amount));
    }
});
