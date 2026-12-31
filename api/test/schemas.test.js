const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('valibot');
const { loadModule } = require('./helpers');

const { registerSchema, loginSchema } = loadModule('schemas/accountSchemas.js');
const { createRecipeSchema, ingredientQuerySchema, pullRequestSchema, searchQuerySchema } = loadModule('schemas/recipeSchemas.js');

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

test('提案の説明文も TEXT 列に入る長さまで', () => {
    assert.ok(v.is(pullRequestSchema, { title: 'a', content: LONGEST_TEXT }));
    assert.ok(!v.is(pullRequestSchema, { title: 'a', content: TOO_LONG_TEXT }));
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

test('材料名の問い合わせは、レシピに書ける長さまで受け付ける', () => {
    assert.ok(v.is(ingredientQuerySchema, { q: 'a'.repeat(255) }));
    assert.ok(!v.is(ingredientQuerySchema, { q: 'a'.repeat(256) }));
});

test('見えない文字や決まった名前は、ユーザー名に使えない', () => {
    const accepts = (username) => v.is(registerSchema, { username, email: 'tanaka@example.com', password: 'password1' });
    for (const username of ['tanaka', '田中　太郎', 'm%69ka', 'x)tanaka', 'José', 'mika👩‍🍳', '🇯🇵❤️', 'メ', 'men', '...', 'ジョン・スミス']) {
        assert.ok(accepts(username), username);
    }
    for (const username of [
        'me', 'ME', ' me ', '.', '..', 'tanaka\u200b', '\u202eakanat', 'ta\u00adnaka', 'ta\u2060naka', 'ta\u3164naka', 'ta\u2800naka',
        'ta\u00a0naka', 'ta\u2003naka', 'ta\u2028naka', 'tanaka\ufe0f', 'ta\u200dnaka', 'ta\u{e0041}naka', 'ta\u0085naka', '\ud800'
    ]) {
        assert.ok(!accepts(username), JSON.stringify(username));
    }
    const startedAt = performance.now();
    accepts('👩‍'.repeat(20_000));
    assert.ok(performance.now() - startedAt < 500);
});

test('器具名のカンマを、検索の tool では区切りとして読まない', () => {
    const toolsOf = (query) => v.parse(searchQuerySchema, query).tools;
    assert.deepEqual(toolsOf({ tools: '鍋, IH' }), ['鍋', 'IH']);
    assert.deepEqual(toolsOf({ tool: '鍋,大' }), ['鍋,大']);
    assert.deepEqual(toolsOf({ tool: ['鍋,大', 'IH'], tools: 'IH,オーブン' }), ['IH', 'オーブン', '鍋,大']);
    assert.ok(!v.is(searchQuerySchema, { tool: Array.from({ length: 31 }, (_, index) => `t${index}`) }));
    assert.ok(!v.is(searchQuerySchema, { tool: ['  '] }));
});
