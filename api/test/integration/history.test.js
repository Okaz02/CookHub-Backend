const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('変更履歴', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const tanaka = await app.register('tanaka');
    const impostor = await app.register('x)tanaka');
    const commitsOf = async (recipeId, user = tanaka) => (
        (await app.call('GET', `/recipes/${recipeId}/commits`, { token: user.token })).body.data
    );

    await t.test('ほかの人の名前を含むユーザー名でも、作者は本人になる', async () => {
        const recipe = await app.save(impostor, { title: '偽装' });
        assert.deepEqual((await commitsOf(recipe.id)).map((commit) => commit.author.username), ['x)tanaka']);
        const { body } = await app.call('GET', `/recipes/${recipe.id}/commits/${recipe.latest_commit.sha}`);
        assert.equal(body.data.author.username, 'x)tanaka');
        assert.equal(recipe.latest_commit.author.username, 'x)tanaka');
    });

    await t.test('作成・編集・取り込みの履歴が新しい順に並び、ほかのレシピの変更は混ざらない', async () => {
        const recipe = await app.save(tanaka, { title: '肉じゃが', description: 'a', commit_message: 'はじめて作った' });
        await app.save(tanaka, { id: recipe.id, title: '肉じゃが', description: 'b', commit_message: '説明を直す' });
        const fork = await app.fork(impostor, recipe.id, { visibility: 'public' });
        await app.save(impostor, { id: fork.id, title: '肉じゃが', servings: 4, commit_message: '4人分' });
        const proposal = await app.propose(impostor, fork.id, { title: '4人分に' });
        const { body: detail } = await app.call('GET', `/recipes/${proposal.id}/pull-request`, { token: tanaka.token });
        const merge = await app.call('POST', `/recipes/${proposal.id}/pull-request/merge`, {
            token: tanaka.token, body: { expected_head: detail.data.source_head }
        });
        assert.equal(merge.status, 200);

        assert.deepEqual(
            (await commitsOf(recipe.id)).map((commit) => [commit.message, commit.author.username]),
            [
                ['提案を取り込み: 4人分に（x)tanakaさん）', 'tanaka'],
                ['提案: 4人分に', 'x)tanaka'],
                ['説明を直す', 'tanaka'],
                ['はじめて作った', 'tanaka']
            ]
        );
        assert.deepEqual((await commitsOf(fork.id)).map((commit) => commit.author.username), ['x)tanaka', 'x)tanaka']);

        const [, otherCommit] = await commitsOf(fork.id);
        const foreign = await app.call('GET', `/recipes/${recipe.id}/commits/${otherCommit.sha}`);
        assert.equal(foreign.status, 404);
    });
});
