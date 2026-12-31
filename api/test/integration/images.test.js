const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
    S3_ENDPOINT: 'http://storage.test', S3_BUCKET: 'cookhub', S3_ACCESS_KEY: 'test', S3_SECRET_KEY: 'test', S3_PUBLIC_URL: 'https://images.test/cookhub/'
});

const { skip, startIntegrationApp } = require('./helpers');

const uploaded = () => `https://images.test/cookhub/images/202612/${crypto.randomUUID()}.jpg`;
const EXTERNAL = 'https://tracker.example/pixel.png';

test('画像の URL', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [owner, other] = [await app.register('owner'), await app.register('other')];
    const put = (user, body) => app.putRecipe(user, { title: '写真', ...body });
    const get = async (path, user = owner) => (await app.call('GET', path, { token: user.token })).body.data;
    const idOf = async (recipe) => (await app.admin.query('SELECT recipe_id FROM recipes WHERE public_id = ?', [recipe.id]))[0][0].recipe_id;

    const saveExternalImagesAsBefore = async (user, recipe) => {
        const recipeId = await idOf(recipe);
        await app.admin.query('UPDATE recipe_contents SET thumbnail = ? WHERE recipe_id = ?', [`${EXTERNAL}?thumbnail`, recipeId]);
        await app.admin.query('UPDATE recipe_steps SET image_url = ? WHERE recipe_id = ?', [`${EXTERNAL}?step`, recipeId]);
        const [result] = await app.admin.query("CALL DOLT_COMMIT('-A', '-m', '昔の保存')");
        const { hash } = [result].flat(2)[0];
        await app.admin.query('INSERT INTO recipe_commits (recipe_id, commit_hash, author_id) VALUES (?, ?, ?)', [recipeId, hash, user.user_id]);
        return hash;
    };
    const storedImages = async (recipe) => {
        const recipeId = await idOf(recipe);
        const [rows] = await app.admin.query(
            'SELECT thumbnail AS url FROM recipe_contents WHERE recipe_id = ? UNION ALL SELECT image_url FROM recipe_steps WHERE recipe_id = ?',
            [recipeId, recipeId]
        );
        return rows.map((row) => row.url);
    };
    const withSteps = { steps: [{ body: '切る' }, { body: '煮る' }] };

    await t.test('アップロードした画像だけを受け付ける', async () => {
        const image = uploaded();
        const saved = await put(owner, { thumbnail: image, steps: [{ body: '切る', image_url: image }] });
        assert.deepEqual([saved.status, saved.body.data.thumbnail, saved.body.data.steps[0].image_url], [200, image, image]);
        const avatar = (url) => app.call('PATCH', '/users/me', { token: owner.token, body: { avatar_url: url } });
        const asIcon = (url) => url.replace('/images/202612/', '/images/202612/icon-');
        assert.equal((await avatar(asIcon(image))).status, 200);
        assert.equal((await avatar(image)).status, 400);
        for (const url of [
            EXTERNAL,
            image.replace('images.test', 'images.test.evil.example'),
            image.replace('https:', 'http:'),
            image.replace('/images/202612/', '/images/202612/../'),
            `${image}?next=${EXTERNAL}`,
            image.replace('.jpg', '.svg'),
            `https://user@images.test/cookhub/images/1/${crypto.randomUUID()}.jpg`
        ]) {
            const statuses = [await put(owner, { thumbnail: url }), await put(owner, { steps: [{ body: 'a', image_url: url }] }), await avatar(asIcon(url))].map(({ status }) => status);
            assert.deepEqual(statuses, [400, 400, 400], url);
        }
        assert.equal((await avatar(null)).status, 200);
    });

    await t.test('昔の外部 URL を持つレシピも編集でき、外部 URL は消える', async () => {
        const recipe = (await put(owner, withSteps)).body.data;
        await saveExternalImagesAsBefore(owner, recipe);
        const editable = await get(`/recipes/${recipe.id}/edit`);
        assert.deepEqual([editable.thumbnail, ...editable.steps.map((step) => step.image_url)], [null, null, null]);
        assert.ok(!JSON.stringify(await get(`/recipes/${recipe.id}`)).includes(EXTERNAL));

        assert.equal((await put(owner, { id: recipe.id, description: '説明だけ' })).status, 200);
        assert.deepEqual(await storedImages(recipe), [null, null, null]);

        await saveExternalImagesAsBefore(owner, recipe);
        const resent = await put(owner, {
            id: recipe.id, thumbnail: `${EXTERNAL}?thumbnail`, steps: recipe.steps.map((step) => ({ ...step, image_url: `${EXTERNAL}?step` }))
        });
        assert.equal(resent.status, 200);
        assert.deepEqual(await storedImages(recipe), [null, null, null]);
        assert.equal((await put(owner, { id: recipe.id, thumbnail: `${EXTERNAL}?new` })).status, 400);
    });

    await t.test('昔の版を見ても復元しても、外部 URL は戻らない', async () => {
        const recipe = (await put(owner, withSteps)).body.data;
        const oldVersion = await saveExternalImagesAsBefore(owner, recipe);
        await put(owner, { id: recipe.id, description: '新しい', steps: [{ body: '別' }] });
        for (const { sha } of await get(`/recipes/${recipe.id}/commits`)) {
            const commit = JSON.stringify(await get(`/recipes/${recipe.id}/commits/${sha}`));
            assert.ok(!commit.includes(EXTERNAL), commit);
            assert.ok(!commit.includes('"fields":[]'), commit);
        }
        const restored = await app.call('POST', `/recipes/${recipe.id}/commits/${oldVersion}/restore`, { token: owner.token, body: {} });
        assert.equal(restored.status, 200);
        assert.match(restored.body.data.latest_commit.message, /^以前の作り方に戻す: /);
        assert.deepEqual(restored.body.data.steps.map((step) => step.body), ['切る', '煮る']);
        assert.deepEqual(await storedImages(recipe), [null, null, null]);
    });

    await t.test('フォークには外部 URL を写さない', async () => {
        const recipe = (await put(owner, withSteps)).body.data;
        await saveExternalImagesAsBefore(owner, recipe);
        for (const options of [{}, { servings: 3 }]) {
            assert.deepEqual(await storedImages(await app.fork(other, recipe.id, options)), [null, null, null]);
        }
    });

    await t.test('提案の取り込みでも、外部 URL は元のレシピに入らず、残っていれば消える', async () => {
        const target = (await put(owner, withSteps)).body.data;
        const fork = await app.fork(other, target.id, { visibility: 'public' });
        await put(other, { id: fork.id, description: '良くした', steps: [...fork.steps, { body: '盛る' }] });
        await saveExternalImagesAsBefore(other, fork);
        const targetId = await idOf(target);
        await app.admin.query('UPDATE recipe_steps SET image_url = ? WHERE recipe_id = ?', [EXTERNAL, targetId]);
        await app.admin.query("CALL DOLT_COMMIT('-A', '-m', '昔の保存')");

        const proposal = await app.propose(other, fork.id);
        const reviewed = await get(`/recipes/${proposal.id}/pull-request`);
        assert.ok(!JSON.stringify(reviewed).includes(EXTERNAL));
        assert.deepEqual(reviewed.changes.map(({ section, rows }) => [section, rows.map((row) => row.diff_type)]), [['info', ['modified']], ['steps', ['added']]]);
        const merged = await app.call('POST', `/recipes/${proposal.id}/pull-request/merge`, { token: owner.token, body: { expected_head: reviewed.source_head } });
        assert.equal(merged.status, 200);
        const images = await storedImages(target);
        assert.deepEqual(images, [null, null, null, null]);
        assert.equal((await get(`/recipes/${target.id}`)).description, '良くした');
    });

    await t.test('一覧・フィード・プロフィールにも、昔の外部 URL を出さない', async () => {
        const recipe = (await put(owner, { title: '一覧の写真', visibility: 'public' })).body.data;
        await saveExternalImagesAsBefore(owner, recipe);
        await app.admin.query('UPDATE accounts SET avatar_url = ?', [EXTERNAL]);
        await app.call('POST', '/users/owner/follow', { token: other.token });
        await app.call('POST', '/users/other/follow', { token: owner.token });
        const fork = await app.fork(other, recipe.id, { visibility: 'public' });
        await put(other, { id: fork.id, description: '提案' });
        const proposal = await app.propose(other, fork.id);
        await app.call('POST', `/recipes/${proposal.id}/pull-request/comments`, { token: other.token, body: { body: 'どうぞ' } });
        await app.call('POST', `/recipes/${recipe.id}/collaborators`, { token: owner.token, body: { username: 'other', role: 'editor' } });
        const search = `q=${encodeURIComponent('一覧の写真')}`;
        for (const [path, user] of [
            ['/recipes/home', other], [`/recipes/search?${search}`, other],
            ['/recipes/mine', owner], ['/recipes/mine', other], [`/recipes/${recipe.id}`, owner], [`/recipes/${fork.id}`, other], [`/recipes/${recipe.id}/family`, owner],
            [`/recipes/${recipe.id}/collaborators`, owner], [`/recipes/${proposal.id}/pull-request`, owner],
            ['/users?q=owner', owner], ['/users/me', owner], ['/users/me', other], ['/users/owner', other],
            ['/users/owner/recipes', other], ['/users/owner/followers', owner], ['/users/other/following', owner]
        ]) {
            const { status, body } = await app.call('GET', path, { token: user.token });
            assert.equal(status, 200, path);
            assert.ok(!JSON.stringify(body).includes(EXTERNAL), path);
        }
        const session = await app.call('GET', '/accounts/session', { token: owner.token });
        const login = await app.call('POST', '/accounts/login', { body: { username: 'owner', password: 'password1' } });
        const renamed = await app.call('PATCH', '/users/me', { token: owner.token, body: { bio: '料理' } });
        assert.deepEqual([session.body.avatar_url, login.body.avatar_url, renamed.body.data.avatar_url], [null, null, null]);
    });

    await t.test('外部 URL だけの違いは、提案できる変更に数えない', async () => {
        const target = (await put(owner, withSteps)).body.data;
        const fork = await app.fork(other, target.id, { visibility: 'public' });
        await saveExternalImagesAsBefore(other, fork);
        const refused = await app.call('POST', `/recipes/${fork.id}/pull-request/create`, { token: other.token, body: { title: '画像' } });
        assert.equal(refused.status, 400);
    });
});
