const crypto = require('crypto');
const sharp = require('sharp');
const { putObject } = require('../clients/objectStorage');
const { insertUpload, deleteUpload, sumUploadedBytes } = require('../db/uploadDb');
const config = require('../config');
const { concurrencyGate } = require('../utils/concurrencyGate');
const { httpError } = require('../utils/httpError');

const MAX_PIXELS = 50_000_000;
const ENCODE_TIMEOUT_SECONDS = 60;
const USES = {
    icon: { longestSide: 256, namePrefix: 'icon-' },
    photo: { longestSide: 1600, namePrefix: '' }
};
const enterEncoding = concurrencyGate({ total: 2, perKey: 1, waitingPerKey: 4 });

// Detect the format from magic bytes; the client-supplied Content-Type is not trusted.
const FORMATS = [
    { ext: 'jpg', type: 'image/jpeg', matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, encode: (image) => image.jpeg({ quality: 90 }) },
    { ext: 'png', type: 'image/png', matches: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), encode: (image) => image.png() },
    { ext: 'gif', type: 'image/gif', matches: (b) => b.subarray(0, 4).toString('latin1') === 'GIF8', encode: (image) => image.gif() },
    { ext: 'webp', type: 'image/webp', matches: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP', encode: (image) => image.webp({ quality: 90 }) }
];

async function encodeWithoutMetadata(body, format, longestSide) {
    const unreadable = () => { throw httpError(400, '画像を読み込めませんでした'); };
    const image = sharp(body, { animated: true, failOn: 'error', limitInputPixels: false });
    const { width, height, pages = 1 } = await image.metadata().catch(unreadable);
    if (width * height > MAX_PIXELS) {
        throw httpError(413, '画像が大きすぎます。縦横を小さくしてからもう一度お試しください');
    }
    const upright = pages > 1 ? image : image.autoOrient();
    const shrunk = upright.resize({ width: longestSide, height: longestSide, fit: 'inside', withoutEnlargement: true });
    return format.encode(shrunk).timeout({ seconds: ENCODE_TIMEOUT_SECONDS }).toBuffer().catch(unreadable);
}

async function uploadImage(userId, body, use = 'photo') {
    if (!Object.hasOwn(USES, use)) {
        throw httpError(400, 'use には icon か photo を指定してください');
    }
    const { longestSide, namePrefix } = USES[use];
    if (!Buffer.isBuffer(body) || body.length === 0) {
        throw httpError(400, '画像が送られていません');
    }
    const format = FORMATS.find((candidate) => candidate.matches(body));
    if (!format) {
        throw httpError(415, 'JPEG / PNG / GIF / WebP の画像を選んでください');
    }
    const leave = await enterEncoding(userId);
    const image = await encodeWithoutMetadata(body, format, longestSide).finally(leave);

    const yearAndMonth = new Date().toISOString().slice(0, 7).replace('-', '');
    const key = `images/${yearAndMonth}/${namePrefix}${crypto.randomUUID()}.${format.ext}`;
    await insertUpload(key, userId, image.length);
    try {
        if (await sumUploadedBytes(userId) > config.uploadAccountBytes) {
            throw httpError(409, '保存できる画像の合計を超えています');
        }
        return { ok: true, data: { url: await putObject(key, image, format.type) } };
    } catch (error) {
        await deleteUpload(key);
        throw error;
    }
}

module.exports = { uploadImage };
