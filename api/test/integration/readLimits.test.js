const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

const MINUTE = 60 * 1000;

test('読み取りの上限', { skip }, async (t) => {
    process.env.TRUST_PROXY = '1';
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, other] = [await app.register('owner'), await app.register('other')];
    const recipe = await app.save(owner, {});
    const fork = await app.fork(other, recipe.id, { visibility: 'public' });
    await app.save(other, { id: fork.id, servings: 5 });
    const proposal = await app.propose(other, fork.id);
    process.env.RATE_LIMIT_DISABLED = 'false';
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    const readPaths = [
        `/recipes/${recipe.id}`,
        `/recipes/${recipe.id}/family`,
        `/recipes/${recipe.id}/commits`,
        `/recipes/${recipe.id}/commits/${recipe.latest_commit.sha}`,
        `/recipes/${recipe.id}/port`,
        `/recipes/${recipe.id}/pull-requests`,
        `/recipes/${proposal.id}/pull-request`,
        `/recipes/${proposal.id}/pull-request/comments`,
        `/recipes/${recipe.id}/collaborators`
    ];
    const searchPath = `/recipes/search?q=${encodeURIComponent('肉')}`;
    const read = (path, { ip = '192.0.2.1', token } = {}) => app.call('GET', path, { token, headers: { 'X-Forwarded-For': ip } });
    const statusesOf = async (paths, client) => {
        const statuses = [];
        for (const path of paths) {
            statuses.push((await read(path, client)).status);
        }
        return statuses;
    };
    const useUp = async (name, key, hits) => {
        const bucketKey = crypto.createHash('sha256').update(`${name}:${key}`).digest('hex');
        const windowStart = Math.floor(Date.now() / MINUTE) * MINUTE;
        await app.admin.query('INSERT INTO rate_limit_hits (hit_id, bucket_key, window_start, expires_at) VALUES ?', [
            Array.from({ length: hits }, () => [crypto.randomUUID(), bucketKey, windowStart, windowStart + MINUTE])
        ]);
    };

    await t.test('未ログインの読み取りは、1つの IP で1分60回まで', async () => {
        const ip = '192.0.2.10';
        await useUp('recipe-read', `ip:${ip}`, 59);
        assert.equal((await read(readPaths[0], { ip })).status, 200);
        const refused = await fetch(app.url + readPaths[0], { headers: { 'X-Forwarded-For': ip } });
        assert.equal(refused.status, 429);
        assert.ok(Number(refused.headers.get('Retry-After')) <= 60);
        assert.deepEqual(await statusesOf(readPaths, { ip }), readPaths.map(() => 429));
        assert.equal((await read(readPaths[0], { ip: '192.0.2.11' })).status, 200);
    });

    await t.test('無いレシピの読み取りも数える', async () => {
        const ip = '192.0.2.20';
        await useUp('recipe-read', `ip:${ip}`, 59);
        assert.deepEqual(await statusesOf(['/recipes/AAAAAAAAAAAA', '/recipes/AAAAAAAAAAAA'], { ip }), [404, 429]);
    });

    await t.test('ログイン中の読み取りは、IP を変えてもアカウントで数え、同じ IP のほかの人は止めない', async () => {
        await useUp('recipe-read', `user:${owner.user_id}`, 59);
        const ip = '192.0.2.30';
        assert.equal((await read(readPaths[0], { ip, token: owner.token })).status, 200);
        assert.deepEqual(await statusesOf(readPaths, { ip: '192.0.2.31', token: owner.token }), readPaths.map(() => 429));
        assert.equal((await read(readPaths[0], { ip, token: other.token })).status, 200);
        assert.equal((await read(readPaths[0], { ip })).status, 200);
    });

    await t.test('検索は1分60回まで。ほかの読み取りとは別に数える', async () => {
        const ip = '192.0.2.40';
        await useUp('recipe-search', `ip:${ip}`, 59);
        assert.deepEqual(await statusesOf([searchPath, searchPath, readPaths[0]], { ip }), [200, 429, 200]);
        await useUp('recipe-search', `user:${other.user_id}`, 59);
        assert.deepEqual(await statusesOf([searchPath, searchPath], { ip, token: other.token }), [200, 429]);
    });

    await t.test('画面をいくつか続けて開いても止まらない', async () => {
        const ip = '192.0.2.50';
        const publicPaths = readPaths.slice(0, -1);
        const paths = Array.from({ length: 5 }, () => publicPaths).flat();
        assert.deepEqual(await statusesOf(paths, { ip }), paths.map(() => 200));
    });
});
