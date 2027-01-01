function positiveInteger(value, fallback) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : fallback;
}

function list(value) {
    if (!value) {
        return null;
    }
    const items = value.split(',').map((item) => item.trim()).filter(Boolean);
    return items.length > 0 ? items : null;
}

function trustProxy(value) {
    if (!value) {
        return null;
    }
    return /^\d+$/.test(value) ? Number(value) : value;
}

function storage(env) {
    if (!env.S3_ENDPOINT || !env.S3_BUCKET || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) {
        return null;
    }
    return {
        endpoint: env.S3_ENDPOINT,
        bucket: env.S3_BUCKET,
        region: env.S3_REGION ?? 'us-east-1',
        accessKey: env.S3_ACCESS_KEY,
        secretKey: env.S3_SECRET_KEY,
        publicUrl: (env.S3_PUBLIC_URL ?? `${env.S3_ENDPOINT}/${env.S3_BUCKET}`).replace(/\/+$/, '')
    };
}

function mail(env) {
    if (!env.SMTP_HOST || !env.MAIL_FROM) {
        return null;
    }
    const port = positiveInteger(env.SMTP_PORT, 587);
    return {
        from: env.MAIL_FROM,
        smtp: {
            host: env.SMTP_HOST,
            port,
            secure: port === 465,
            requireTLS: Boolean(env.SMTP_USER),
            auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined
        }
    };
}

const tokenTtlDays = positiveInteger(process.env.TOKEN_TTL_DAYS, 30);

const config = {
    tokenTtlDays,
    storage: storage(process.env),
    mail: mail(process.env),
    uploadMaxBytes: positiveInteger(process.env.UPLOAD_MAX_BYTES, 5 * 1024 * 1024),
    uploadAccountBytes: positiveInteger(process.env.UPLOAD_ACCOUNT_BYTES, 2 * 1024 * 1024 * 1024),
    tokenTtlMs: tokenTtlDays * 24 * 60 * 60 * 1000,
    corsOrigins: list(process.env.CORS_ORIGINS),
    trustProxy: trustProxy(process.env.TRUST_PROXY),
    cookieSecure: process.env.COOKIE_SECURE !== 'false',
    cookieSameSite: ['strict', 'lax', 'none'].includes(process.env.COOKIE_SAMESITE)
        ? process.env.COOKIE_SAMESITE
        : 'lax'
};

module.exports = config;
