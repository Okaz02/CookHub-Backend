const express = require('express');
const asyncHandler = require('../middleware/asyncHandler');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const validateParams = require('../middleware/validateParams');
const { kitchenParamsSchema } = require('../schemas/accountSchemas');
const {
    updateProfile,
    followAccount,
    searchUsers,
    listConnections,
    listMyKitchens,
    addKitchen,
    editKitchen,
    removeKitchen
} = require('../services/accountService');
const { listRecipesOfUser, getUserPage, getOwnPage } = require('../services/recipeService');

const router = express.Router();

router.get('/', asyncHandler(async (req, res) => {
    res.status(200).json(await searchUsers(req.query));
}));

router.get('/me', requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await getOwnPage(req.account.user_id));
}));

router.patch('/me', requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await updateProfile(req.account.user_id, req.body));
}));

router.get('/me/kitchens', requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await listMyKitchens(req.account.user_id));
}));

router.post('/me/kitchens', requireAuth, asyncHandler(async (req, res) => {
    res.status(201).json(await addKitchen(req.account.user_id, req.body));
}));

router.put('/me/kitchens/:kitchenId', validateParams(kitchenParamsSchema), requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await editKitchen(req.account.user_id, req.params.kitchenId, req.body));
}));

router.delete('/me/kitchens/:kitchenId', validateParams(kitchenParamsSchema), requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await removeKitchen(req.account.user_id, req.params.kitchenId));
}));

router.get('/:username', optionalAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await getUserPage(req.params.username, req.account?.user_id ?? null));
}));

router.get('/:username/recipes', optionalAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await listRecipesOfUser(req.params.username, req.account?.user_id ?? null, req.query));
}));

router.get('/:username/followers', asyncHandler(async (req, res) => {
    res.status(200).json(await listConnections(req.params.username, 'followers'));
}));

router.get('/:username/following', asyncHandler(async (req, res) => {
    res.status(200).json(await listConnections(req.params.username, 'following'));
}));

router.post('/:username/follow', requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await followAccount(req.account.user_id, req.params.username, true));
}));

router.delete('/:username/follow', requireAuth, asyncHandler(async (req, res) => {
    res.status(200).json(await followAccount(req.account.user_id, req.params.username, false));
}));

module.exports = router;
