const test = require('node:test');
const assert = require('node:assert/strict');
const { mockModule } = require('../helpers');

const stored = [];
let storageIsDown = false;
mockModule('clients/objectStorage.js', {
    putObject: async (key) => {
        if (storageIsDown) {
            throw Object.assign(new Error('down'), { status: 503 });
        }
        stored.push(key);
        return `http://images.test/${key}`;
    }
});
process.env.UPLOAD_ACCOUNT_BYTES = '1000';

const { skip, startIntegrationApp } = require('./helpers');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(392)]);

test('画像の合計', { skip }, async (t) => {
    const app = await startIntegrationApp();
    t.after(() => app.close());
    const [user, other] = [await app.register('user'), await app.register('other')];
    const upload = async (account) => {
        const response = await fetch(`${app.url}/uploads/images`, {
            method: 'POST', headers: { Authorization: `Bearer ${account.token}` }, body: PNG
        });
        return { status: response.status, body: await response.json() };
    };

    await t.test('保存に失敗した画像は、合計に数えない', async () => {
        storageIsDown = true;
        assert.deepEqual([(await upload(user)).status, (await upload(user)).status, (await upload(user)).status], [503, 503, 503]);
        storageIsDown = false;
    });

    await t.test('1人が保存できる合計を超えた画像は断る', async () => {
        const first = await upload(user);
        assert.equal(first.status, 201);
        const statuses = (await Promise.all([upload(user), upload(user), upload(user)])).map(({ status }) => status);
        assert.ok(statuses.filter((status) => status === 201).length <= 1, statuses.join());
        assert.equal((await upload(user)).status, statuses.includes(201) ? 409 : 201);
        assert.equal((await upload(other)).status, 201);
        const [rows] = await app.admin.query('SELECT object_key, bytes FROM uploads WHERE user_id = ?', [user.user_id]);
        assert.deepEqual(rows.map((row) => row.bytes), [400, 400]);
        assert.ok(rows.every((row) => stored.includes(row.object_key)));
    });

    await t.test('画像の URL に、送った人の番号を入れない', async () => {
        const { url } = (await upload(other)).body.data;
        assert.match(url, /\/images\/20\d{4}\/[0-9a-f-]{36}\.png$/);
    });
});
