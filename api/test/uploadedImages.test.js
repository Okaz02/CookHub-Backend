const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { mockModule, startApp } = require('./helpers');

const stored = [];
const recorded = [];

mockModule('db/pool.js', { pool: {}, databaseName: 'test' });
mockModule('db/uploadDb.js', {
    insertUpload: async (key, userId, bytes) => { recorded.push(bytes); },
    deleteUpload: async () => {},
    sumUploadedBytes: async () => 0
});
mockModule('services/accountService.js', { getAccountBySession: async () => ({ user_id: 1, username: 'u' }) });
mockModule('clients/objectStorage.js', {
    putObject: async (key, body, type) => {
        stored.push({ key, body, type });
        return `http://images.test/${key}`;
    }
});

let app;
test.before(async () => { app = await startApp(); });
test.after(() => app.close());

async function upload(body, query = '') {
    const response = await fetch(`${app.url}/uploads/images${query}`, {
        method: 'POST', headers: { Authorization: `Bearer ${'a'.repeat(40)}` }, body
    });
    return { status: response.status, body: await response.json(), stored: stored.at(-1)?.body, key: stored.at(-1)?.key };
}

const RED = { r: 230, g: 20, b: 20 };
const BLUE = { r: 20, g: 20, b: 230 };
const GPS = { IFD0: { Model: 'SecretCamera' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '35/1 39/1 31/1', GPSLongitudeRef: 'E', GPSLongitude: '139/1 44/1 43/1' } };
const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="35,39.5N"/></rdf:RDF></x:xmpmeta>';

const redLeftBlueRight = () => sharp({ create: { width: 40, height: 20, channels: 3, background: RED } })
    .composite([{ input: { create: { width: 20, height: 20, channels: 3, background: BLUE } }, left: 20, top: 0 }]);

async function colorAt(image, left, top) {
    const { data } = await sharp(image).extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return data[0] > data[2] ? 'red' : 'blue';
}

const frames = (count) => Promise.all(Array.from({ length: count }, (_, index) => (
    sharp({ create: { width: 24, height: 16, channels: 3, background: { r: 60 * index, g: 255 - 60 * index, b: 40 } } }).png().toBuffer()
)));

test('写真の撮影場所や機種の情報を消してから保存する', async () => {
    for (const format of ['jpeg', 'png', 'webp']) {
        const image = await redLeftBlueRight().withExif(GPS).withXmp(XMP).toFormat(format).toBuffer();
        const before = await sharp(image).metadata();
        assert.ok(before.exif && before.xmp, format);
        const result = await upload(image);
        assert.equal(result.status, 201, format);
        const after = await sharp(result.stored).metadata();
        assert.deepEqual([after.format, after.width, after.height], [format, 40, 20]);
        assert.deepEqual([after.exif, after.xmp, after.iptc, after.icc], [undefined, undefined, undefined, undefined], format);
        assert.ok(!result.stored.includes('SecretCamera') && !result.stored.includes('GPSLatitude'), format);
        assert.equal(recorded.at(-1), result.stored.length);
    }
});

test('画像の後ろに付いた、ほかのデータも残さない', async () => {
    const image = Buffer.concat([await redLeftBlueRight().jpeg().toBuffer(), Buffer.from('MotionPhoto 35.6586,139.7454')]);
    const result = await upload(image);
    assert.equal(result.status, 201);
    assert.ok(!result.stored.includes('MotionPhoto'));
});

test('写真の向きは、見た目を保ったまま画素に反映する', async () => {
    const image = await redLeftBlueRight().withMetadata({ orientation: 6 }).jpeg({ quality: 100 }).toBuffer();
    const { stored: saved } = await upload(image);
    const { width, height, orientation } = await sharp(saved).metadata();
    assert.deepEqual([width, height, orientation], [20, 40, undefined]);
    assert.deepEqual([await colorAt(saved, 10, 5), await colorAt(saved, 10, 35)], ['red', 'blue']);
});

test('動く GIF と WebP は、動くまま保存する', async () => {
    for (const format of ['gif', 'webp']) {
        const options = { delay: [100, 200, 300, 400], loop: 2 };
        const image = await sharp(await frames(4), { join: { animated: true } }).toFormat(format, options).toBuffer();
        const result = await upload(image);
        assert.equal(result.status, 201, format);
        const { pages, delay, loop, width, pageHeight } = await sharp(result.stored, { animated: true }).metadata();
        assert.deepEqual({ pages, delay, loop, width, pageHeight }, { pages: 4, ...options, width: 24, pageHeight: 16 }, format);
    }
});

test('向きの情報が付いた動く WebP も、動くまま受け取る', async () => {
    const image = await sharp(await frames(3), { join: { animated: true } }).withMetadata({ orientation: 6 }).webp().toBuffer();
    const result = await upload(image);
    assert.equal(result.status, 201);
    const { pages, orientation, exif } = await sharp(result.stored, { animated: true }).metadata();
    assert.deepEqual([pages, orientation, exif], [3, undefined, undefined]);
});

test('画素数が多すぎる画像は断り、そのあとも画像を受け取れる', async () => {
    const huge = await sharp({ create: { width: 10000, height: 10000, channels: 3, background: RED } }).png().toBuffer();
    const animation = await sharp(await frames(2), { join: { animated: true } }).gif().toBuffer();
    const smallSize = Buffer.from([24, 0, 16, 0]);
    const largeSize = Buffer.from([0x70, 0x17, 0x70, 0x17]);
    for (let at = animation.indexOf(smallSize); at !== -1; at = animation.indexOf(smallSize, at)) {
        largeSize.copy(animation, at);
    }
    assert.equal((await sharp(animation, { animated: true, limitInputPixels: false }).metadata()).height, 12000);
    const before = stored.length;
    for (const image of [huge, animation]) {
        assert.ok(image.length < 5 * 1024 * 1024);
        const results = await Promise.all(Array.from({ length: 4 }, () => upload(image)));
        assert.deepEqual(results.map(({ status }) => status), [413, 413, 413, 413]);
        assert.match(results[0].body.error, /画像が大きすぎます/);
    }
    assert.equal(stored.length, before);
    assert.equal((await upload(await redLeftBlueRight().jpeg().toBuffer())).status, 201);
});

test('スマートフォンの4800万画素の写真は保存できる', async () => {
    const image = await sharp({ create: { width: 8064, height: 6048, channels: 3, background: BLUE } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    assert.equal((await upload(image)).status, 201);
});

test('料理の写真は1600、アイコンは256に収まるように縮め、小さい写真は大きくしない', async () => {
    const sizeAfterUpload = async (image, query) => {
        const { width, height } = await sharp((await upload(image, query)).stored).metadata();
        return [width, height];
    };
    const photo = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: BLUE } }).jpeg().toBuffer();
    assert.deepEqual(await sizeAfterUpload(photo), [1600, 800]);
    assert.deepEqual(await sizeAfterUpload(photo, '?use=icon'), [256, 128]);
    assert.deepEqual(await sizeAfterUpload(await redLeftBlueRight().jpeg().toBuffer(), '?use=icon'), [40, 20]);
    assert.match((await upload(photo, '?use=icon')).key, /^images\/\d{6}\/icon-/);
    assert.equal((await upload(photo, '?use=toString')).status, 400);
});

test('画像として読めないファイルは断る', async () => {
    const png = await redLeftBlueRight().png().toBuffer();
    for (const broken of [png.subarray(0, 20), Buffer.concat([png.subarray(0, 8), Buffer.alloc(100)]), Buffer.from('GIF89a')]) {
        assert.equal((await upload(broken)).status, 400);
    }
    assert.equal((await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 415);
});
