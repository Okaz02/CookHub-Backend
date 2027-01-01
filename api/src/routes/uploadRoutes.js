const express = require('express');
const { requireAuth } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const { concurrencyGate } = require('../utils/concurrencyGate');
const { uploadImage } = require('../services/uploadService');
const config = require('../config');

const router = express.Router();

const uploadLimit = rateLimit({
    name: 'upload',
    windowMs: 60 * 60 * 1000,
    max: 100,
    key: (req) => `user:${req.account.user_id}`
});

const UPLOAD_TIMEOUT_MS = 2 * 60 * 1000;
const enterUpload = concurrencyGate({ total: 40, perKey: 4, waitingPerKey: 40 });

async function waitForUploadTurn(req, res, next) {
    const leave = await enterUpload(req.account.user_id);
    if (res.closed) {
        leave();
        return;
    }
    const timer = setTimeout(() => req.destroy(), UPLOAD_TIMEOUT_MS);
    res.once('close', () => {
        clearTimeout(timer);
        leave();
    });
    next();
}

router.post(
    '/images',
    requireAuth,
    uploadLimit,
    waitForUploadTurn,
    express.raw({ type: () => true, limit: config.uploadMaxBytes, inflate: false }),
    async (req, res) => {
        res.status(201).json(await uploadImage(req.account.user_id, req.body, req.query.use));
    }
);

module.exports = router;
