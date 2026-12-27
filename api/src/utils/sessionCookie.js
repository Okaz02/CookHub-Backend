const config = require('../config');

const SESSION_COOKIE_NAME = 'cookhub_session';
const CLIENT_HEADER = 'x-cookhub-client';
const WEB_CLIENT = 'web';

function readSessionCookie(req) {
    return req.headers.cookie
        ?.split('; ')
        .find((cookie) => cookie.startsWith(`${SESSION_COOKIE_NAME}=`))
        ?.slice(SESSION_COOKIE_NAME.length + 1);
}

function isWebClient(req) {
    return req.headers[CLIENT_HEADER] === WEB_CLIENT;
}

function baseCookieOptions() {
    return {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: config.cookieSameSite,
        path: '/api'
    };
}

function setSessionCookie(res, token) {
    res.cookie(SESSION_COOKIE_NAME, token, { ...baseCookieOptions(), maxAge: config.tokenTtlMs });
}

function clearSessionCookie(res) {
    res.clearCookie(SESSION_COOKIE_NAME, baseCookieOptions());
}

module.exports = {
    readSessionCookie,
    isWebClient,
    setSessionCookie,
    clearSessionCookie
};
