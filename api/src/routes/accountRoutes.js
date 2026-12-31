const express = require('express');
const { requireAuth } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const { loginAccount, logoutAccount } = require('../services/accountService');
const {
    requestRegistration,
    verifyRegistration,
    requestPasswordReset,
    resetPassword
} = require('../services/emailVerificationService');
const { byAccountOrNetwork, byNetwork } = require('../utils/rateLimitKeys');
const { isWebClient, setSessionCookie, clearSessionCookie } = require('../utils/sessionCookie');

const ONE_MINUTE = 60 * 1000;
const FIFTEEN_MINUTES = 15 * ONE_MINUTE;
const ONE_HOUR = 60 * ONE_MINUTE;
const ONE_DAY = 24 * ONE_HOUR;

const byBodyField = (field) => (req) => (typeof req.body?.[field] === 'string' ? `${field}:${req.body[field].trim().toLowerCase()}` : null);

const loginNetworkLimit = rateLimit({ name: 'login', windowMs: FIFTEEN_MINUTES, max: 10, key: byNetwork });

const loginAccountLimit = rateLimit({
    name: 'login-account',
    windowMs: FIFTEEN_MINUTES,
    max: 100,
    key: (req) => (typeof req.body?.username === 'string' ? `user:${req.body.username.trim()}` : null),
    onlyFailures: true
});

const registerLimit = rateLimit({ name: 'register', windowMs: FIFTEEN_MINUTES, max: 5, key: byNetwork });
const registerEmailLimit = rateLimit({ name: 'register-email', windowMs: ONE_HOUR, max: 5, key: byBodyField('email') });
const passwordResetRequestLimit = rateLimit({ name: 'password-reset-request', windowMs: FIFTEEN_MINUTES, max: 5, key: byNetwork });
const passwordResetEmailLimit = rateLimit({ name: 'password-reset-email', windowMs: ONE_DAY, max: 10, key: byBodyField('email') });
const codeNetworkLimit = rateLimit({ name: 'email-code', windowMs: FIFTEEN_MINUTES, max: 30, key: byNetwork });
const registrationCodeLimit = rateLimit({ name: 'registration-code', windowMs: ONE_HOUR, max: 5, key: byBodyField('registration_id') });
const passwordResetCodeLimit = rateLimit({ name: 'password-reset-code', windowMs: ONE_HOUR, max: 5, key: byBodyField('reset_id') });

const sessionReadLimit = rateLimit({ name: 'session-read', windowMs: ONE_MINUTE, max: 60, key: byAccountOrNetwork });

function respondWithSession(req, res, status, { token, ...account }) {
    if (isWebClient(req)) {
        setSessionCookie(res, token);
        res.status(status).json(account);
        return;
    }
    res.status(status).json({ ...account, token });
}

const router = express.Router();

router.post('/register', registerLimit, registerEmailLimit, async (req, res) => {
    res.status(202).json(await requestRegistration(req.body));
});

router.post('/register/verify', codeNetworkLimit, registrationCodeLimit, async (req, res) => {
    respondWithSession(req, res, 201, await verifyRegistration(req.body));
});

router.post('/password-reset', passwordResetRequestLimit, passwordResetEmailLimit, (req, res) => {
    res.status(202).json(requestPasswordReset(req.body));
});

router.post('/password-reset/confirm', codeNetworkLimit, passwordResetCodeLimit, async (req, res) => {
    res.status(200).json(await resetPassword(req.body));
});

router.post('/login', loginNetworkLimit, loginAccountLimit, async (req, res) => {
    respondWithSession(req, res, 200, await loginAccount(req.body));
});

router.get('/session', requireAuth, sessionReadLimit, async (req, res) => {
    res.status(200).json(req.account);
});

router.post('/logout', requireAuth, async (req, res) => {
    const result = await logoutAccount(req.accessToken);
    clearSessionCookie(res);
    res.status(200).json(result);
});

module.exports = router;
