const express = require('express');
const asyncHandler = require('../middleware/asyncHandler');
const { requireAuth } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const { uploadImage } = require('../services/uploadService');
const config = require('../config');

const router = express.Router();

const uploadLimit = rateLimit({
    name: 'upload',
    windowMs: 60 * 60 * 1000,
    max: 100,
    keys: (req) => [`user:${req.account.user_id}`]
});

router.post(
    '/images',
    requireAuth,
    uploadLimit,
    express.raw({ type: () => true, limit: config.uploadMaxBytes }),
    asyncHandler(async (req, res) => {
        res.status(201).json(await uploadImage(req.account.user_id, req.body));
    })
);

module.exports = router;
