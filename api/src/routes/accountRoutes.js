const express = require('express');
const { requireAuth } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const { registerAccount, loginAccount, logoutAccount } = require('../services/accountService');
const { byAccountOrNetwork, byNetwork } = require('../utils/rateLimitKeys');
const { isWebClient, setSessionCookie, clearSessionCookie } = require('../utils/sessionCookie');

const ONE_MINUTE = 60 * 1000;
const FIFTEEN_MINUTES = 15 * ONE_MINUTE;

const loginNetworkLimit = rateLimit({ name: 'login', windowMs: FIFTEEN_MINUTES, max: 10, key: byNetwork });

const loginAccountLimit = rateLimit({
    name: 'login-account',
    windowMs: FIFTEEN_MINUTES,
    max: 100,
    key: (req) => (typeof req.body?.username === 'string' ? `user:${req.body.username.trim()}` : null),
    onlyFailures: true
});

const registerLimit = rateLimit({ name: 'register', windowMs: FIFTEEN_MINUTES, max: 5, key: byNetwork });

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

router.post('/register', registerLimit, async (req, res) => {
    respondWithSession(req, res, 201, await registerAccount(req.body));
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
