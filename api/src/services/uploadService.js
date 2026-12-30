const crypto = require('crypto');
const { putObject } = require('../clients/objectStorage');
const { insertUpload, deleteUpload, sumUploadedBytes } = require('../db/uploadDb');
const config = require('../config');
const { httpError } = require('../utils/httpError');

// Detect the format from magic bytes; the client-supplied Content-Type is not trusted.
const FORMATS = [
    { ext: 'jpg', type: 'image/jpeg', matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { ext: 'png', type: 'image/png', matches: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
    { ext: 'gif', type: 'image/gif', matches: (b) => b.subarray(0, 4).toString('latin1') === 'GIF8' },
    { ext: 'webp', type: 'image/webp', matches: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' }
];

async function uploadImage(userId, body) {
    if (!Buffer.isBuffer(body) || body.length === 0) {
        throw httpError(400, '画像が送られていません');
    }
    const format = FORMATS.find((candidate) => candidate.matches(body));
    if (!format) {
        throw httpError(415, 'JPEG / PNG / GIF / WebP の画像を選んでください');
    }

    const yearAndMonth = new Date().toISOString().slice(0, 7).replace('-', '');
    const key = `images/${yearAndMonth}/${crypto.randomUUID()}.${format.ext}`;
    await insertUpload(key, userId, body.length);
    try {
        if (await sumUploadedBytes(userId) > config.uploadAccountBytes) {
            throw httpError(409, '保存できる画像の合計を超えています');
        }
        return { ok: true, data: { url: await putObject(key, body, format.type) } };
    } catch (error) {
        await deleteUpload(key);
        throw error;
    }
}

module.exports = { uploadImage };
