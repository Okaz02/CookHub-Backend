const {
    S3Client,
    PutObjectCommand,
    HeadBucketCommand,
    CreateBucketCommand,
    PutBucketPolicyCommand
} = require('@aws-sdk/client-s3');
const config = require('../config');
const { httpError } = require('../utils/httpError');

let client = null;

function storageClient() {
    if (!config.storage) {
        return null;
    }
    client ??= new S3Client({
        endpoint: config.storage.endpoint,
        region: config.storage.region,
        forcePathStyle: true,
        credentials: {
            accessKeyId: config.storage.accessKey,
            secretAccessKey: config.storage.secretKey
        }
    });
    return client;
}

function isQuotaExceeded(error) {
    return error.name === 'InvalidRequest' && error.message.startsWith('Bucket quota exceeded');
}

async function putObject(key, body, contentType) {
    const s3 = storageClient();
    if (!s3) {
        throw Object.assign(new Error('画像の保存先が設定されていません'), { status: 503 });
    }
    await s3.send(new PutObjectCommand({
        Bucket: config.storage.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable'
    })).catch((error) => {
        throw isQuotaExceeded(error)
            ? Object.assign(httpError(507, '画像の保存先がいっぱいで、今は保存できません'), { cause: error })
            : error;
    });
    return `${config.storage.publicUrl}/${key}`;
}

async function ensurePublicBucket() {
    const s3 = storageClient();
    if (!s3) {
        return;
    }
    const Bucket = config.storage.bucket;
    try {
        await s3.send(new HeadBucketCommand({ Bucket }));
        return;
    } catch {
        await s3.send(new CreateBucketCommand({ Bucket }));
    }
    await s3.send(new PutBucketPolicyCommand({
        Bucket,
        Policy: JSON.stringify({
            Version: '2012-10-17',
            Statement: [{
                Effect: 'Allow',
                Principal: { AWS: ['*'] },
                Action: ['s3:GetObject'],
                Resource: [`arn:aws:s3:::${Bucket}/*`]
            }]
        })
    }));
}

module.exports = { putObject, ensurePublicBucket };
