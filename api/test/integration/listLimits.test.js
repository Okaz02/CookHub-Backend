const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

const MINUTE = 60 * 1000;

test('一覧・プロフィール・候補の読み取りの上限', { skip }, async (t) => {
    process.env.TRUST_PROXY = '1';
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, other] = [await app.register('owner'), await app.register('other')];
    const recipe = await app.save(owner, {});
    process.env.RATE_LIMIT_DISABLED = 'false';
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    const read = async (path, { ip, token }) => (
        (await app.call('GET', path, { token, headers: { 'X-Forwarded-For': ip } })).status
    );
    const useUp = async (name, key, hits) => {
        const bucketKey = crypto.createHash('sha256').update(`${name}:${key}`).digest('hex');
        const windowStart = Math.floor(Date.now() / MINUTE) * MINUTE;
        await app.admin.query('DELETE FROM rate_limit_hits');
        await app.admin.query('INSERT INTO rate_limit_hits (hit_id, bucket_key, window_start, expires_at) VALUES ?', [
            Array.from({ length: hits }, () => [crypto.randomUUID(), bucketKey, windowStart, windowStart + MINUTE])
        ]);
    };

    const limits = [
        {
            name: 'recipe-list',
            max: 60,
            open: ['/recipes/home', '/recipes/popular', '/recipes/active'],
            signedIn: [
                '/recipes/feed', '/recipes/mine', '/recipes/shared', '/recipes/pull-requests/mine',
                '/recipes/pull-requests/received', `/recipes/${recipe.id}/edit`
            ]
        },
        {
            name: 'user-read',
            max: 60,
            open: ['/users/owner', '/users/owner/recipes', '/users/owner/followers', '/users/owner/following'],
            signedIn: ['/users/me', '/users/me/kitchens']
        },
        { name: 'session-read', max: 60, open: [], signedIn: ['/accounts/session'] },
        { name: 'recipe-suggest', max: 120, open: ['/recipes/setup-tags?q=a', '/recipes/ingredients?q=a'], signedIn: [] },
        { name: 'user-search', max: 120, open: ['/users?q=own'], signedIn: [] }
    ];

    for (const { name, max, open, signedIn } of limits) {
        for (const path of open) {
            await t.test(`${path} は、未ログインなら1つの IP で1分${max}回まで`, async () => {
                await useUp(name, 'ip:192.0.2.1', max - 1);
                assert.deepEqual([
                    await read(path, { ip: '192.0.2.1' }),
                    await read(path, { ip: '192.0.2.1' }),
                    await read(path, { ip: '192.0.2.2' }),
                    await read(path, { ip: '192.0.2.1', token: owner.token })
                ], [200, 429, 200, 200]);
            });
        }
        for (const path of [...open, ...signedIn]) {
            await t.test(`${path} は、ログイン中なら1人1分${max}回まで`, async () => {
                await useUp(name, `user:${owner.user_id}`, max - 1);
                assert.deepEqual([
                    await read(path, { ip: '192.0.2.1', token: owner.token }),
                    await read(path, { ip: '192.0.2.2', token: owner.token }),
                    await read(path, { ip: '192.0.2.1', token: other.token })
                ], [200, 429, path.endsWith('/edit') ? 403 : 200]);
            });
        }
    }
});
