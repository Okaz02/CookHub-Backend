const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers');

const { toRecipeContent } = loadModule('services/localRecipeContent.js');
const localRecipes = loadModule('data/local-recipes.json');

test('郷土料理は、提供元がすべて冊子の大分県を除く46都道府県にあり、そのままレシピとして登録できる', () => {
    assert.equal(new Set(localRecipes.map(({ prefecture }) => prefecture)).size, 46);
    assert.equal(new Set(localRecipes.map(({ source_url: sourceUrl }) => sourceUrl)).size, localRecipes.length);
    for (const recipe of localRecipes) {
        const content = toRecipeContent(recipe);
        assert.ok(content.description.endsWith(`出典: 農林水産省「うちの郷土料理」（${recipe.source_url}）を加工して作成`), recipe.title);
        assert.equal(content.ingredients.length, recipe.ingredients.length, recipe.title);
    }
});

test('本や冊子が提供元のレシピは入れない', () => {
    assert.deepEqual(localRecipes.filter(({ provider }) => /[「『]|出版/.test(provider)).map(({ title }) => title), []);
});
