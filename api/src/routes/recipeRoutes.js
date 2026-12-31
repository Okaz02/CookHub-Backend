const express = require('express');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const validateParams = require('../middleware/validateParams');
const {
    recipeParamsSchema,
    pullRequestParamsSchema,
    commitParamsSchema,
    collaboratorParamsSchema
} = require('../schemas/recipeSchemas');
const recipeDb = require('../db/recipeDb');
const { httpError } = require('../utils/httpError');
const { byAccount, byAccountOrNetwork } = require('../utils/rateLimitKeys');
const service = require('../services/recipeService');

const router = express.Router();

// Turns the public :id into the internal recipe_id the services work with.
async function resolveRecipe(req, res, next) {
    const recipeId = await recipeDb.getRecipeIdByPublicId(req.params.id);
    if (recipeId == null) {
        throw httpError(404, 'レシピが見つかりません');
    }
    req.params = { ...req.params, id: recipeId };
    next();
}

const ONE_MINUTE = 60 * 1000;
const ONE_HOUR = 60 * ONE_MINUTE;
const recipeWriteLimit = rateLimit({ name: 'recipe-write', windowMs: ONE_HOUR, max: 300, key: byAccount });
const recipePostLimit = rateLimit({ name: 'recipe-post', windowMs: ONE_HOUR, max: 120, key: byAccount });
const recipeReadLimit = rateLimit({ name: 'recipe-read', windowMs: ONE_MINUTE, max: 60, key: byAccountOrNetwork });
const recipeSearchLimit = rateLimit({ name: 'recipe-search', windowMs: ONE_MINUTE, max: 60, key: byAccountOrNetwork });
const recipeSuggestLimit = rateLimit({ name: 'recipe-suggest', windowMs: ONE_MINUTE, max: 120, key: byAccountOrNetwork });
const recipeListLimit = rateLimit({ name: 'recipe-list', windowMs: ONE_MINUTE, max: 60, key: byAccountOrNetwork });

const byId = [validateParams(recipeParamsSchema), resolveRecipe];
const byCommit = [validateParams(commitParamsSchema), resolveRecipe];
const byCollaborator = [validateParams(collaboratorParamsSchema), resolveRecipe];
const byPullRequest = validateParams(pullRequestParamsSchema);

function respond(status, handler) {
    return async (req, res) => {
        res.status(status).json(await handler(req, req.account?.user_id ?? null));
    };
}

router.put('/', requireAuth, recipeWriteLimit, respond(200, (req, userId) => service.saveRecipe(userId, req.body)));
router.get('/home', optionalAuth, recipeListLimit, respond(200, (req, userId) => service.getHomeSections(userId, req.ip)));
router.get('/popular', optionalAuth, recipeListLimit, respond(200, (req, userId) => service.listPopularRecipes(userId)));
router.get('/active', optionalAuth, recipeListLimit, respond(200, (req, userId) => service.listActiveRecipes(userId)));
router.get('/search', optionalAuth, recipeSearchLimit, respond(200, (req, userId) => service.searchRecipes(req.query, userId)));
router.get('/setup-tags', optionalAuth, recipeSuggestLimit, respond(200, (req) => service.listSetupTags(req.query)));
router.get('/ingredients', optionalAuth, recipeSuggestLimit, respond(200, (req) => service.listIngredients(req.query)));
router.get('/feed', requireAuth, recipeListLimit, respond(200, (req, userId) => service.listFeed(userId)));
router.get('/mine', requireAuth, recipeListLimit, respond(200, (req, userId) => service.listMyRecipes(userId)));
router.get('/shared', requireAuth, recipeListLimit, respond(200, (req, userId) => service.listSharedRecipes(userId)));
router.get('/pull-requests/mine', requireAuth, recipeListLimit, respond(200, (req, userId) => service.listPullRequestsByCurrentUser(userId)));
router.get('/pull-requests/received', requireAuth, recipeListLimit, respond(200, (req, userId) => service.listPullRequestsReceived(userId)));

router.get('/:id', optionalAuth, recipeReadLimit, byId, respond(200, (req, userId) => service.getCheckedRecipeDetail(req.params.id, userId)));
router.get('/:id/edit', requireAuth, recipeListLimit, byId, respond(200, (req, userId) => service.getCheckedEditableRecipe(req.params.id, userId)));
router.delete('/:id', requireAuth, recipeWriteLimit, byId, respond(200, (req, userId) => service.deleteCheckedRecipe(userId, req.params.id)));

router.get('/:id/commits', optionalAuth, recipeReadLimit, byId, respond(200, (req, userId) => service.getCheckedRecipeCommits(req.params.id, userId)));
router.get('/:id/commits/:commitId', optionalAuth, recipeReadLimit, byCommit, respond(200, (req, userId) => (
    service.getCheckedRecipeCommit(req.params.id, req.params.commitId, userId)
)));
router.post('/:id/commits/:commitId/restore', requireAuth, recipeWriteLimit, byCommit, respond(200, (req, userId) => (
    service.restoreCheckedRecipe(userId, req.params.id, req.params.commitId, req.body)
)));

router.get('/:id/family', optionalAuth, recipeReadLimit, byId, respond(200, (req, userId) => service.getCheckedRecipeFamily(req.params.id, userId)));
router.post('/:id/star', requireAuth, byId, respond(200, (req, userId) => service.setCheckedRecipeStar(userId, req.params.id, true)));
router.delete('/:id/star', requireAuth, byId, respond(200, (req, userId) => service.setCheckedRecipeStar(userId, req.params.id, false)));

router.get('/:id/collaborators', optionalAuth, recipeReadLimit, byId, respond(200, (req, userId) => service.listCheckedCollaborators(req.params.id, userId)));
router.post('/:id/collaborators', requireAuth, recipePostLimit, byId, respond(201, (req, userId) => service.addCheckedCollaborator(userId, req.params.id, req.body)));
router.patch('/:id/collaborators/:userId', requireAuth, byCollaborator, respond(200, (req, userId) => (
    service.setCheckedCollaboratorRole(userId, req.params.id, req.params.userId, req.body)
)));
router.delete('/:id/collaborators/:userId', requireAuth, byCollaborator, respond(200, (req, userId) => (
    service.removeCheckedCollaborator(userId, req.params.id, req.params.userId)
)));

router.get('/:id/port', optionalAuth, recipeReadLimit, byId, respond(200, (req, userId) => service.previewCheckedPort(req.params.id, req.query, userId)));
router.post('/:id/fork', requireAuth, recipeWriteLimit, byId, respond(201, (req, userId) => service.forkCheckedRecipe(userId, req.params.id, req.body)));
router.post('/:id/issue/create', requireAuth, recipePostLimit, byId, respond(201, (req, userId) => service.createCheckedIssue(userId, req.params.id, req.body)));

router.get('/:id/pull-requests', optionalAuth, recipeReadLimit, byId, respond(200, (req, userId) => service.listCheckedPullRequests(req.params.id, userId)));
router.post('/:id/pull-request/create', requireAuth, recipePostLimit, byId, respond(201, (req, userId) => service.createCheckedPullRequest(userId, req.params.id, req.body)));
router.get('/:id/pull-request', optionalAuth, recipeReadLimit, byPullRequest, respond(200, (req, userId) => service.getCheckedPullRequest(req.params.id, userId)));
router.post('/:id/pull-request/merge', requireAuth, recipeWriteLimit, byPullRequest, respond(200, (req, userId) => service.mergeCheckedPullRequest(userId, req.params.id, req.body)));
router.get('/:id/pull-request/comments', optionalAuth, recipeReadLimit, byPullRequest, respond(200, (req, userId) => (
    service.listCheckedComments(req.params.id, userId)
)));
router.post('/:id/pull-request/comments', requireAuth, recipePostLimit, byPullRequest, respond(201, (req, userId) => (
    service.createCheckedComment(userId, req.params.id, req.body)
)));
router.post('/:id/pull-request/close', requireAuth, byPullRequest, respond(200, (req, userId) => service.closeCheckedPullRequest(userId, req.params.id)));

module.exports = router;
