const crypto = require('crypto');
const rateLimitDb = require('../db/rateLimitDb');
const { httpError } = require('../utils/httpError');

function toBucketKey(name, key) {
    return crypto.createHash('sha256').update(`${name}:${key}`).digest('hex');
}

function rateLimit({ name, windowMs, max, key, onlyFailures = false }) {
    let lastCleanupAt = 0;

    async function cleanup(now) {
        if (now - lastCleanupAt < windowMs) {
            return;
        }
        lastCleanupAt = now;
        await rateLimitDb.deleteExpiredRateLimitHits(now);
    }

    return async (req, res, next) => {
        const limitedKey = key(req);
        if (process.env.RATE_LIMIT_DISABLED === 'true' || limitedKey == null) {
            next();
            return;
        }
        const now = Date.now();
        const windowStart = Math.floor(now / windowMs) * windowMs;
        const resetAt = windowStart + windowMs;
        const bucketKey = toBucketKey(name, limitedKey);

        await cleanup(now);

        const refuse = () => {
            res.set('Retry-After', String(Math.ceil((resetAt - now) / 1000)));
            throw httpError(429, '試行回数が多すぎます。しばらく待ってから再度お試しください');
        };
        if (await rateLimitDb.countRateLimitHits(bucketKey, windowStart) >= max) {
            refuse();
        }
        const hitId = await rateLimitDb.insertRateLimitHit(bucketKey, windowStart, resetAt);
        if (await rateLimitDb.countRateLimitHits(bucketKey, windowStart) > max) {
            refuse();
        }

        if (onlyFailures) {
            res.on('finish', () => {
                if (res.statusCode < 400) {
                    rateLimitDb.deleteRateLimitHit(hitId).catch((error) => {
                        console.error('Failed to delete a rate limit hit:', error.message);
                    });
                }
            });
        }
        next();
    };
}

module.exports = rateLimit;
