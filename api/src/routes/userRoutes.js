const express = require('express');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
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
const { byAccount, byAccountOrNetwork } = require('../utils/rateLimitKeys');

const ONE_MINUTE = 60 * 1000;
const ONE_HOUR = 60 * ONE_MINUTE;

const userReadLimit = rateLimit({ name: 'user-read', windowMs: ONE_MINUTE, max: 60, key: byAccountOrNetwork });
const userSearchLimit = rateLimit({ name: 'user-search', windowMs: ONE_MINUTE, max: 120, key: byAccountOrNetwork });
const userWriteLimit = rateLimit({ name: 'user-write', windowMs: ONE_HOUR, max: 600, key: byAccount });

const router = express.Router();

router.get('/', optionalAuth, userSearchLimit, async (req, res) => {
    res.status(200).json(await searchUsers(req.query));
});

router.get('/me', requireAuth, userReadLimit, async (req, res) => {
    res.status(200).json(await getOwnPage(req.account, req.query));
});

router.patch('/me', requireAuth, userWriteLimit, async (req, res) => {
    res.status(200).json(await updateProfile(req.account.user_id, req.body));
});

router.get('/me/kitchens', requireAuth, userReadLimit, async (req, res) => {
    res.status(200).json(await listMyKitchens(req.account.user_id));
});

router.post('/me/kitchens', requireAuth, userWriteLimit, async (req, res) => {
    res.status(201).json(await addKitchen(req.account.user_id, req.body));
});

router.put('/me/kitchens/:kitchenId', validateParams(kitchenParamsSchema), requireAuth, userWriteLimit, async (req, res) => {
    res.status(200).json(await editKitchen(req.account.user_id, req.params.kitchenId, req.body));
});

router.delete('/me/kitchens/:kitchenId', validateParams(kitchenParamsSchema), requireAuth, userWriteLimit, async (req, res) => {
    res.status(200).json(await removeKitchen(req.account.user_id, req.params.kitchenId));
});

router.get('/:username', optionalAuth, userReadLimit, async (req, res) => {
    res.status(200).json(await getUserPage(req.params.username, req.account?.user_id ?? null, req.query));
});

router.get('/:username/recipes', optionalAuth, userReadLimit, async (req, res) => {
    res.status(200).json(await listRecipesOfUser(req.params.username, req.account?.user_id ?? null, req.query));
});

router.get('/:username/followers', optionalAuth, userReadLimit, async (req, res) => {
    res.status(200).json(await listConnections(req.params.username, 'followers', req.query));
});

router.get('/:username/following', optionalAuth, userReadLimit, async (req, res) => {
    res.status(200).json(await listConnections(req.params.username, 'following', req.query));
});

router.post('/:username/follow', requireAuth, userWriteLimit, async (req, res) => {
    res.status(200).json(await followAccount(req.account.user_id, req.params.username, true));
});

router.delete('/:username/follow', requireAuth, userWriteLimit, async (req, res) => {
    res.status(200).json(await followAccount(req.account.user_id, req.params.username, false));
});

module.exports = router;
