const express = require('express');
const asyncHandler = require('../middleware/asyncHandler');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { getProfile, updateProfile, followAccount, searchUsers } = require('../services/accountService');
const { listRecipesOfUser } = require('../services/recipeService');

const router = express.Router();

router.get('/', asyncHandler(async (req, res) => {
    res.status(200).json(await searchUsers(req.query));
}));

router.patch('/me', requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await updateProfile(req.account.user_id, req.body));
}));

router.get('/:username', optionalAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await getProfile(req.params.username, req.account?.user_id ?? null));
}));

router.get('/:username/recipes', optionalAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await listRecipesOfUser(req.params.username, req.account?.user_id ?? null));
}));

router.post('/:username/follow', requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await followAccount(req.account.user_id, req.params.username, true));
}));

router.delete('/:username/follow', requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await followAccount(req.account.user_id, req.params.username, false));
}));

module.exports = router;
