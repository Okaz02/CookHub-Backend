const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

const HOUR = 60 * 60 * 1000;

test('書き込みの上限', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, other] = [await app.register('owner'), await app.register('other')];
    const recipe = await app.save(owner, {});
    const fork = await app.fork(other, recipe.id, { visibility: 'public' });
    await app.save(other, { id: fork.id, servings: 5 });
    const proposal = await app.propose(other, fork.id);

    const useUp = async (name, user, hits) => {
        const bucketKey = crypto.createHash('sha256').update(`${name}:user:${user.user_id}`).digest('hex');
        const windowStart = Math.floor(Date.now() / HOUR) * HOUR;
        await app.admin.query('INSERT INTO rate_limit_hits (hit_id, bucket_key, window_start, expires_at) VALUES ?', [
            Array.from({ length: hits }, () => [crypto.randomUUID(), bucketKey, windowStart, windowStart + HOUR])
        ]);
    };
    const statusesOf = async (user, calls) => {
        const statuses = [];
        for (const [method, path, body] of calls) {
            statuses.push((await app.call(method, path, { token: user.token, body })).status);
        }
        return statuses;
    };

    await t.test('履歴に残る書き込みは、1人1時間300回まで', async () => {
        await useUp('recipe-write', owner, 299);
        process.env.RATE_LIMIT_DISABLED = 'false';
        t.after(() => { process.env.RATE_LIMIT_DISABLED = 'true'; });
        const statuses = await statusesOf(owner, [
            ['PUT', '/recipes', { title: '最後', commit_message: '保存' }],
            ['PUT', '/recipes', { title: '超過', commit_message: '保存' }],
            ['POST', `/recipes/${recipe.id}/fork`, {}],
            ['POST', `/recipes/${recipe.id}/commits/${recipe.latest_commit.sha}/restore`, {}],
            ['POST', `/recipes/${proposal.id}/pull-request/merge`, { expected_head: 'a' }],
            ['DELETE', `/recipes/${recipe.id}`]
        ]);
        assert.deepEqual(statuses, [200, 429, 429, 429, 429, 429]);
        assert.deepEqual(await statusesOf(other, [['PUT', '/recipes', { title: 'ほかの人', commit_message: '保存' }]]), [200]);
    });

    await t.test('提案・コメント・メンバーの追加は、合わせて1人1時間120回まで', async () => {
        await useUp('recipe-post', other, 119);
        process.env.RATE_LIMIT_DISABLED = 'false';
        const statuses = await statusesOf(other, [
            ['POST', `/recipes/${proposal.id}/pull-request/comments`, { body: '最後' }],
            ['POST', `/recipes/${proposal.id}/pull-request/comments`, { body: '超過' }],
            ['POST', `/recipes/${fork.id}/pull-request/create`, { title: '超過' }],
            ['POST', `/recipes/${fork.id}/collaborators`, { username: 'owner', role: 'editor' }]
        ]);
        assert.deepEqual(statuses, [201, 429, 429, 429]);
    });

    await t.test('いいねやプロフィールなどの小さな書き込みも、それぞれ1人1時間600回まで', async () => {
        process.env.RATE_LIMIT_DISABLED = 'false';
        const kitchen = { name: '台所', servings: 2, tools: [] };
        for (const [name, calls] of Object.entries({
            'recipe-mark': [
                ['POST', `/recipes/${recipe.id}/star`],
                ['DELETE', `/recipes/${recipe.id}/star`],
                ['PATCH', `/recipes/${recipe.id}/collaborators/${other.user_id}`, { role: 'editor' }],
                ['DELETE', `/recipes/${recipe.id}/collaborators/${other.user_id}`],
                ['POST', `/recipes/${proposal.id}/pull-request/close`]
            ],
            'user-write': [
                ['PATCH', '/users/me', { bio: '最後' }],
                ['POST', '/users/me/kitchens', kitchen],
                ['PUT', '/users/me/kitchens/1', kitchen],
                ['DELETE', '/users/me/kitchens/1'],
                ['POST', '/users/other/follow'],
                ['DELETE', '/users/other/follow'],
                ['PATCH', '/users/me', { bio: '超過' }]
            ]
        })) {
            await useUp(name, owner, 599);
            assert.deepEqual(await statusesOf(owner, calls), calls.map((_, index) => (index === 0 ? 200 : 429)), name);
        }
    });

    await t.test('レシピは1人1000件、メンバーは1つのレシピに100人まで', async () => {
        process.env.RATE_LIMIT_DISABLED = 'true';
        const collector = await app.register('collector');
        const own = await app.save(collector, {});
        const [[{ recipe_id: ownId }]] = await app.admin.query('SELECT recipe_id FROM recipes WHERE public_id = ?', [own.id]);
        await app.admin.query('INSERT INTO recipe_collaborators (recipe_id, user_id) VALUES ?', [Array.from({ length: 99 }, (_, index) => [ownId, 90_000 + index])]);
        await app.admin.query('INSERT INTO recipes (public_id, owner_id) VALUES ?', [
            Array.from({ length: 998 }, (_, index) => [String(index).padStart(12, '0'), collector.user_id])
        ]);
        assert.deepEqual(await statusesOf(collector, [
            ['PUT', '/recipes', { title: '1000件目', commit_message: '保存' }],
            ['PUT', '/recipes', { title: '1001件目', commit_message: '保存' }],
            ['POST', `/recipes/${recipe.id}/fork`, {}],
            ['PUT', '/recipes', { id: own.id, title: '編集はできる', commit_message: '保存' }],
            ['POST', `/recipes/${own.id}/collaborators`, { username: 'owner', role: 'editor' }],
            ['POST', `/recipes/${own.id}/collaborators`, { username: 'other', role: 'editor' }]
        ]), [200, 409, 409, 200, 201, 409]);
    });
});
