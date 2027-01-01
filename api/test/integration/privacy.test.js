const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

const nextSecond = () => new Promise((resolve) => { setTimeout(resolve, 1100); });

test('非公開のレシピの情報', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [tanaka, sato, suzuki] = [await app.register('tanaka'), await app.register('sato'), await app.register('suzuki')];
    const get = async (path, user = null) => app.call('GET', path, { token: user?.token });
    const setVisibility = (user, id, visibility, title) => app.putRecipe(user, { id, title, visibility });

    await t.test('非公開になった元レシピの名前・オーナー・ID は、アレンジのどこにも出ない', async () => {
        const secret = await app.save(tanaka, { title: 'ひみつの煮物' });
        const fork = await app.fork(sato, secret.id);
        await app.save(sato, { id: fork.id, title: '別の名前', visibility: 'public', servings: 4 });
        await app.call('POST', '/users/sato/follow', { token: suzuki.token });

        const before = await get(`/recipes/${fork.id}`);
        assert.equal(before.body.data.parent_recipe_id, secret.id);
        assert.match(before.body.data.recent_commits.at(-1).message, /^元のレシピ: 「ひみつの煮物」（tanakaさん）/);

        await setVisibility(tanaka, secret.id, 'private', 'ひみつの煮物');
        const pages = [
            `/recipes/${fork.id}`,
            `/recipes/${fork.id}/commits`,
            `/recipes/${fork.id}/family`,
            '/recipes/home#popular_recipes',
            '/recipes/home#active_recipes',
            '/recipes/home#feed_events',
            '/recipes/search?q=別の',
            '/users/sato',
            '/users/sato/recipes'
        ];
        for (const page of pages) {
            const { status, body } = await get(page, suzuki);
            assert.equal(status, 200, page);
            const section = page.split('#')[1];
            const text = JSON.stringify(section ? body.data[section] : body);
            assert.ok(text.includes('別の名前') || text.includes('アレンジを作成'), page);
            assert.ok(!text.includes('ひみつの煮物') && !text.includes(secret.id), `${page}: ${text.slice(0, 600)}`);
        }
        const firstVersion = (await get(`/recipes/${fork.id}/commits/${fork.latest_commit.sha}`, suzuki)).body;
        assert.equal(firstVersion.data.message, 'アレンジを作成');
        assert.ok(!JSON.stringify(firstVersion).includes(secret.id));
        const family = await get(`/recipes/${fork.id}/family`, suzuki);
        assert.deepEqual(family.body.data.nodes.map((node) => node.variant), ['arrange']);
        const owner = await get(`/recipes/${fork.id}/commits`, tanaka);
        assert.match(owner.body.data.at(-1).message, /ひみつの煮物/);
    });

    await t.test('削除された元レシピの名前も、アレンジに残さない', async () => {
        const base = await app.save(tanaka, { title: '消したレシピ' });
        const fork = await app.fork(sato, base.id, { title: '残るほう', visibility: 'public' });
        await app.call('DELETE', `/recipes/${base.id}`, { token: tanaka.token });
        assert.ok(!JSON.stringify((await get(`/recipes/${fork.id}`)).body).includes('消したレシピ'));
        assert.ok(!JSON.stringify((await get(`/recipes/${fork.id}/commits`)).body).includes('消したレシピ'));
    });

    await t.test('元レシピが非公開のあいだ、アレンジは公開にできない', async () => {
        const secret = await app.save(tanaka, { title: '門外不出', visibility: 'private' });
        await app.call('POST', `/recipes/${secret.id}/collaborators`, { token: tanaka.token, body: { username: 'sato', role: 'viewer' } });
        const fork = await app.fork(sato, secret.id);
        assert.equal(fork.visibility, 'private');
        const refused = await setVisibility(sato, fork.id, 'public', '門外不出');
        assert.equal(refused.status, 403);
        assert.equal((await get(`/recipes/${fork.id}`)).status, 404);

        const secondFork = await app.fork(sato, fork.id, {});
        assert.equal((await setVisibility(sato, secondFork.id, 'public', '孫')).status, 403);

        const ownFork = await app.fork(tanaka, secret.id, {});
        assert.equal((await setVisibility(tanaka, ownFork.id, 'public', '自分のもの')).status, 200);
        await setVisibility(tanaka, secret.id, 'public', '門外不出');
        assert.equal((await setVisibility(sato, fork.id, 'public', '公開')).status, 200);
    });

    await t.test('途中のアレンジを消しても、元が非公開のあいだは公開にできない', async () => {
        const shareWith = (owner, id, username) => app.call('POST', `/recipes/${id}/collaborators`, { token: owner.token, body: { username, role: 'viewer' } });
        const remove = (user, id) => app.call('DELETE', `/recipes/${id}`, { token: user.token });
        const publish = async (user, id) => (await setVisibility(user, id, 'public', '公開したい')).status;

        const secret = await app.save(tanaka, { title: '秘伝', visibility: 'private' });
        await shareWith(tanaka, secret.id, 'sato');
        const first = await app.fork(sato, secret.id, {});
        const second = await app.fork(sato, first.id, {});
        const third = await app.fork(sato, second.id, {});
        await shareWith(sato, third.id, 'suzuki');
        const last = await app.fork(suzuki, third.id, {});

        await remove(sato, second.id);
        assert.deepEqual([await publish(sato, third.id), await publish(suzuki, last.id)], [403, 403]);
        await remove(sato, first.id);
        assert.equal(await publish(sato, third.id), 403);
        await remove(sato, third.id);
        assert.equal(await publish(suzuki, last.id), 403);
        const shown = (await get(`/recipes/${last.id}`, suzuki)).body.data;
        assert.deepEqual([shown.is_fork, shown.parent, shown.variant], [false, null, 'original']);

        await setVisibility(tanaka, secret.id, 'public', '秘伝');
        assert.equal(await publish(suzuki, last.id), 200);
    });

    await t.test('公開のアレンジを消しても、その先のアレンジの公開は妨げない', async () => {
        const base = await app.save(tanaka, { title: '元' });
        const middle = await app.fork(sato, base.id, { visibility: 'public' });
        const last = await app.fork(suzuki, middle.id, {});
        await setVisibility(tanaka, base.id, 'private', '元');
        await app.call('DELETE', `/recipes/${middle.id}`, { token: sato.token });
        assert.equal((await setVisibility(suzuki, last.id, 'public', '公開')).status, 200);
    });

    await t.test('見られなくなったレシピの今の中身は、提案した人にも見せない', async () => {
        const target = await app.save(tanaka, { title: '改良前', description: '公開中の説明' });
        const fork = await app.fork(sato, target.id, { visibility: 'public' });
        await app.save(sato, { id: fork.id, title: '改良', servings: 3 });
        const proposal = await app.propose(sato, fork.id);
        const open = await get(`/recipes/${proposal.id}/pull-request`, sato);
        assert.equal(open.body.data.nutrition.before.per_serving, false);

        await app.putRecipe(tanaka, { id: target.id, title: '秘密の新名', description: '秘密の説明', visibility: 'private' });
        const { status, body } = await get(`/recipes/${proposal.id}/pull-request`, sato);
        assert.equal(status, 200);
        assert.equal(body.data.title, '改良');
        assert.ok(body.data.changes.length > 0);
        assert.deepEqual([body.data.nutrition, body.data.target_title], [null, null]);
        for (const page of [`/recipes/${proposal.id}/pull-request`, `/recipes/${fork.id}`, '/users/me']) {
            assert.ok(!JSON.stringify((await get(page, sato)).body).includes('秘密の'), page);
        }
        const seenByOwner = (await get(`/recipes/${proposal.id}/pull-request`, tanaka)).body.data;
        assert.deepEqual([seenByOwner.target_title, seenByOwner.nutrition.before.per_serving], ['秘密の新名', false]);
    });

    await t.test('提案が終わったあとの非公開アレンジの変更は、相手に見せない', async () => {
        const target = await app.save(tanaka, { title: '元' });
        const fork = await app.fork(sato, target.id, {});
        await app.save(sato, { id: fork.id, title: '提案中の名前', servings: 3 });
        await nextSecond();
        const proposal = await app.propose(sato, fork.id);
        await nextSecond();
        await app.save(sato, { id: fork.id, title: '提案中の名前', servings: 4, commit_message: '相談して4人分に' });
        const open = (await get(`/recipes/${proposal.id}/pull-request`, tanaka)).body.data;
        assert.equal(open.source_title, '提案中の名前');
        assert.deepEqual(open.thread.map((entry) => entry.commit.message), ['相談して4人分に']);

        await nextSecond();
        await app.call('POST', `/recipes/${proposal.id}/pull-request/close`, { token: tanaka.token });
        await nextSecond();
        await app.save(sato, { id: fork.id, title: '見送り後の名前', commit_message: '見送り後の変更' });

        for (const page of [`/recipes/${proposal.id}/pull-request`, `/recipes/${target.id}`, '/users/me']) {
            assert.ok(!JSON.stringify((await get(page, tanaka)).body).includes('見送り後の'), page);
        }
        const closed = (await get(`/recipes/${proposal.id}/pull-request`, tanaka)).body.data;
        assert.deepEqual(closed.thread.map((entry) => entry.commit.message), ['相談して4人分に']);
        assert.deepEqual([closed.source_title, closed.source_head], [null, null]);
        const own = (await get(`/recipes/${proposal.id}/pull-request`, sato)).body.data;
        assert.equal(own.source_title, '見送り後の名前');
        assert.equal(own.thread.length, 2);
        assert.equal((await get(`/recipes/${target.id}`)).body.data.pull_requests[0].source_recipe_id, null);
    });

    await t.test('ログインが要る操作は、レシピの有無を教えない', async () => {
        const secret = await app.save(tanaka, { title: '非公開', visibility: 'private' });
        const calls = [
            ['GET', '/edit'], ['DELETE', ''], ['POST', `/commits/${'a'.repeat(32)}/restore`], ['POST', '/star'], ['DELETE', '/star'],
            ['POST', '/collaborators'], ['PATCH', '/collaborators/1'], ['DELETE', '/collaborators/1'],
            ['POST', '/fork'], ['POST', '/pull-request/create']
        ];
        for (const [method, path] of calls) {
            const existing = await app.call(method, `/recipes/${secret.id}${path}`);
            const missing = await app.call(method, `/recipes/AAAAAAAAAAAA${path}`);
            assert.deepEqual([existing.status, missing.status], [401, 401], `${method} ${path}`);
        }
    });

    await t.test('見られない提案は、無い提案と同じ答えにする', async () => {
        const target = await app.save(tanaka, { title: '共同', visibility: 'private' });
        const fork = await app.fork(tanaka, target.id, {});
        await app.save(tanaka, { id: fork.id, title: '共同', servings: 5 });
        const proposal = await app.propose(tanaka, fork.id);
        for (const [method, path, body] of [
            ['GET', '/pull-request'], ['POST', '/pull-request/comments', { body: 'a' }],
            ['POST', '/pull-request/close'], ['POST', '/pull-request/merge', { expected_head: 'a' }]
        ]) {
            const hidden = await app.call(method, `/recipes/${proposal.id}${path}`, { token: suzuki.token, body });
            const missing = await app.call(method, `/recipes/999999${path}`, { token: suzuki.token, body });
            assert.deepEqual([hidden.status, hidden.body], [missing.status, missing.body], `${method} ${path}`);
            assert.equal(hidden.status, 404);
        }
    });

    await t.test('器具の候補には、公開レシピで使われている名前と既定の名前だけを出す', async () => {
        await app.save(tanaka, { title: '内緒', visibility: 'private', tools: ['秘伝の壺'] });
        await app.save(tanaka, { title: '公開', tools: ['銅の鍋'] });
        await app.call('POST', '/users/me/kitchens', { token: tanaka.token, body: { name: '自宅', tools: ['祖母の壺'] } });
        const names = async (q) => (await get(`/recipes/setup-tags?q=${encodeURIComponent(q)}&limit=50`)).body.data.map((tag) => tag.name);
        assert.deepEqual(await names('壺'), []);
        assert.deepEqual(await names('銅の'), ['銅の鍋']);
        const seed = fs.readFileSync(path.join(__dirname, '../../src/db/sql/04_init_setup_tags.sql'), 'utf8');
        const defaults = [...seed.matchAll(/\('tool', '(.+?)'\)/g)].map((match) => match[1]);
        assert.deepEqual((await names('')).toSorted(), ['銅の鍋', ...defaults].toSorted());
    });

    await t.test('無効になったアカウントは、共同編集者に追加するときも無い人と同じ', async () => {
        const recipe = await app.save(tanaka, {});
        await app.register('left');
        await app.admin.query("UPDATE accounts SET is_active = FALSE WHERE username = 'left'");
        const add = (username) => app.call('POST', `/recipes/${recipe.id}/collaborators`, { token: tanaka.token, body: { username, role: 'editor' } });
        assert.deepEqual([(await add('left')).status, (await add('nobody')).status], [404, 404]);
    });
});
