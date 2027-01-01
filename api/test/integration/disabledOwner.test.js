const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startIntegrationApp } = require('./helpers');

test('無効にしたアカウントのレシピ', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [leaver, member, reader] = [await app.register('leaver'), await app.register('member'), await app.register('reader')];
    const get = (path, user) => app.call('GET', path, { token: user?.token });
    const setActive = (active) => app.admin.query('UPDATE accounts SET is_active = ? WHERE username = ?', [active, 'leaver']);
    const saved = await app.save(leaver, { title: '去った人の煮物' });
    await app.save(leaver, { title: '器具と材料', tools: ['去った人の鍋'], ingredients: [{ name: '去った人の芋', amount: '1個' }] });
    await app.call('POST', `/recipes/${saved.id}/collaborators`, { token: leaver.token, body: { username: 'member', role: 'editor' } });
    const fork = await app.fork(reader, saved.id, { title: '残る煮物', visibility: 'public' });
    await app.save(reader, { id: fork.id, title: '残る煮物', servings: 3 });
    const proposal = await app.propose(reader, fork.id);
    const target = await app.save(reader, { title: '提案先', visibility: 'public' });
    const leaversFork = await app.fork(leaver, target.id, { title: '去った人のアレンジ', visibility: 'public' });
    await app.save(leaver, { id: leaversFork.id, title: '去った人のアレンジ', servings: 5 });
    const leaversProposal = await app.propose(leaver, leaversFork.id, { title: '味を変えたい' });
    await app.call('POST', '/users/leaver/follow', { token: reader.token });
    await app.call('POST', '/users/reader/follow', { token: leaver.token });
    const lists = [
        '/recipes/home#popular_recipes', '/recipes/home#active_recipes', '/recipes/home#feed_events', `/recipes/search?q=${encodeURIComponent('去った人')}`,
        '/recipes/search?q=leaver', `/recipes/setup-tags?q=${encodeURIComponent('去った人')}`,
        `/recipes/${fork.id}`, `/recipes/${fork.id}/commits`, `/recipes/${fork.id}/family`, `/recipes/${target.id}/family`
    ];
    const shownNames = async (path) => {
        const { status, body } = await get(path, reader);
        assert.equal(status, 200, path);
        const section = path.split('#')[1];
        return JSON.stringify(section ? body.data[section] : body).match(/去った人の(?:煮物|鍋|芋|アレンジ)/g) ?? [];
    };

    await t.test('有効なあいだは、どこにも今までどおり出る', async () => {
        for (const path of lists) {
            assert.ok((await shownNames(path)).length > 0, path);
        }
        const { data } = (await get(`/recipes/${target.id}`)).body;
        assert.deepEqual([data.arrangements_count, data.permissions], [1, { admin: false, push: false, pull: true, member: false }]);
    });

    await setActive(false);

    await t.test('公開レシピは一覧・検索・候補に出ず、直接開いても 404 になる', async () => {
        for (const path of lists) {
            assert.deepEqual(await shownNames(path), [], path);
        }
        // Answers from the food table alone, so it never carries a name out of anyone's recipe.
        assert.deepEqual((await get(`/recipes/ingredients?q=${encodeURIComponent('去った人の芋')}`, reader)).body.data, { registered: false });
        for (const path of ['', '/commits', '/family']) {
            assert.equal((await get(`/recipes/${saved.id}${path}`, reader)).status, 404, path);
        }
        assert.equal((await app.call('POST', `/recipes/${saved.id}/star`, { token: reader.token })).status, 404);
        assert.equal((await app.call('POST', `/recipes/${saved.id}/fork`, { token: reader.token })).status, 404);
        const { data } = (await get(`/recipes/${target.id}`, reader)).body;
        assert.deepEqual([data.arrangements_count, data.arrangements, data.pull_requests[0].source_recipe_id], [0, [], leaversFork.id]);
    });

    await t.test('フォローの人数は、一覧に出る人の数と同じになる', async () => {
        const { data } = (await get('/users/reader')).body;
        assert.deepEqual([data.followers_count, data.following_count], [0, 0]);
        for (const list of ['followers', 'following']) {
            assert.deepEqual((await get(`/users/reader/${list}`)).body.data, [], list);
        }
    });

    await t.test('アレンジは残り、元の名前だけ消える', async () => {
        const { status, body } = await get(`/recipes/${fork.id}`);
        assert.equal(status, 200);
        assert.deepEqual([body.data.is_fork, body.data.parent, body.data.parent_recipe_id], [true, null, null]);
        assert.equal((await get('/recipes/home')).body.data.popular_recipes.some((recipe) => recipe.id === fork.id), true);
        assert.equal((await app.putRecipe(reader, { id: fork.id, title: '残る煮物', description: '続き' })).status, 200);
    });

    await t.test('メンバーは、共有されたレシピを今までどおり見て編集できる', async () => {
        assert.equal((await get(`/recipes/${saved.id}`, member)).body.data.title, '去った人の煮物');
        assert.equal((await get('/recipes/mine', member)).body.data.shared_recipes.length, 1);
        assert.equal((await app.putRecipe(member, { id: saved.id, title: '去った人の煮物', description: '直した' })).status, 200);
    });

    await t.test('提案した人と受け取った人は、提案をたどれる', async () => {
        const own = await get(`/recipes/${proposal.id}/pull-request`, reader);
        assert.deepEqual([own.status, own.body.data.target_title, own.body.data.nutrition], [200, null, null]);
        const received = await get(`/recipes/${leaversProposal.id}/pull-request`, reader);
        assert.deepEqual([received.status, received.body.data.title], [200, '味を変えたい']);
        assert.equal((await get(`/recipes/${leaversProposal.id}/pull-request`, member)).status, 404);
    });

    await t.test('有効に戻すと、また見える', async () => {
        await setActive(true);
        for (const path of lists) {
            assert.ok((await shownNames(path)).length > 0, path);
        }
    });
});
