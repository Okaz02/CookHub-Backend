const express = require('express');
const { requireAuth } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const { registerAccount, loginAccount, logoutAccount } = require('../services/accountService');
const { clientNetwork } = require('../utils/clientNetwork');
const { isWebClient, setSessionCookie, clearSessionCookie } = require('../utils/sessionCookie');

const FIFTEEN_MINUTES = 15 * 60 * 1000;

const byNetwork = (req) => `ip:${clientNetwork(req.ip)}`;

const loginNetworkLimit = rateLimit({ name: 'login', windowMs: FIFTEEN_MINUTES, max: 10, key: byNetwork });

const loginAccountLimit = rateLimit({
    name: 'login-account',
    windowMs: FIFTEEN_MINUTES,
    max: 100,
    key: (req) => (typeof req.body?.username === 'string' ? `user:${req.body.username.trim()}` : null),
    onlyFailures: true
});

const registerLimit = rateLimit({ name: 'register', windowMs: FIFTEEN_MINUTES, max: 5, key: byNetwork });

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

router.get('/session', requireAuth, async (req, res) => {
    res.status(200).json(req.account);
});

router.post('/logout', requireAuth, async (req, res) => {
    const result = await logoutAccount(req.accessToken);
    clearSessionCookie(res);
    res.status(200).json(result);
});

module.exports = router;
