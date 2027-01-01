const v = require('valibot');
const { getAccountBySession } = require('../services/accountService');
const { accessTokenSchema } = require('../schemas/accountSchemas');
const { httpError } = require('../utils/httpError');
const { readSessionCookie, isWebClient } = require('../utils/sessionCookie');

function extractCredential(req) {
    const [scheme, token] = (req.headers.authorization || '').split(' ');
    if (scheme === 'Bearer' && token) {
        return { token, viaCookie: false };
    }

    const cookieToken = readSessionCookie(req);
    return cookieToken ? { token: cookieToken, viaCookie: true } : null;
}

async function authenticate(req, { token, viaCookie }) {
    if (!v.is(accessTokenSchema, token)) {
        throw httpError(401, 'トークンが無効です');
    }
    if (viaCookie && !isWebClient(req)) {
        throw httpError(403, '不正なリクエストです');
    }

    req.account = await getAccountBySession(token);
    req.accessToken = token;
}

async function requireAuth(req, res, next) {
    const credential = extractCredential(req);
    if (!credential) {
        throw httpError(401, '認証が必要です');
    }

    await authenticate(req, credential);
    next();
}

async function optionalAuth(req, res, next) {
    const credential = extractCredential(req);
    if (credential) {
        await authenticate(req, credential);
    }
    next();
}

module.exports = { requireAuth, optionalAuth };
