const express = require('express');
const asyncHandler = require('../middleware/asyncHandler');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const validateParams = require('../middleware/validateParams');
const {
    recipeParamsSchema,
    pullRequestParamsSchema,
    commitParamsSchema,
    issueParamsSchema,
    collaboratorParamsSchema
} = require('../schemas/recipeSchemas');
const recipeDb = require('../db/recipeDb');
const { httpError } = require('../utils/httpError');
const service = require('../services/recipeService');

const router = express.Router();

// Turns the public :id into the internal recipe_id the services work with.
const resolveRecipe = asyncHandler(async (req, res, next) => {
    const recipeId = await recipeDb.getRecipeIdByPublicId(req.params.id);
    if (recipeId == null) {
        throw httpError(404, 'レシピが見つかりません');
    }
    req.params = { ...req.params, id: recipeId };
    next();
});

const byId = [validateParams(recipeParamsSchema), resolveRecipe];
const byCommit = [validateParams(commitParamsSchema), resolveRecipe];
const byCollaborator = [validateParams(collaboratorParamsSchema), resolveRecipe];
const byIssue = [validateParams(issueParamsSchema), resolveRecipe];
const byPullRequest = validateParams(pullRequestParamsSchema);

function respond(status, handler) {
    return asyncHandler(async (req, res) => {
        res.status(status).json(await handler(req, req.account?.user_id ?? null));
    });
}

router.post('/', requireAuth, respond(201, (req, userId) => service.createRecipe(userId, req.body)));
router.get('/popular', optionalAuth, respond(200, (req, userId) => service.listPopularRecipes(userId)));
router.get('/active', optionalAuth, respond(200, (req, userId) => service.listActiveRecipes(userId)));
router.get('/search', optionalAuth, respond(200, (req, userId) => service.searchRecipes(req.query, userId)));
router.get('/setup-tags', respond(200, (req) => service.listSetupTags(req.query)));
router.get('/ingredients', respond(200, (req) => service.listIngredients(req.query)));
router.get('/feed', requireAuth, respond(200, (req, userId) => service.listFeed(userId)));
router.get('/mine', requireAuth, respond(200, (req, userId) => service.listMyRecipes(userId)));
router.get('/shared', requireAuth, respond(200, (req, userId) => service.listSharedRecipes(userId)));
router.get('/pull-requests/mine', requireAuth, respond(200, (req, userId) => service.listPullRequestsByCurrentUser(userId)));
router.get('/pull-requests/received', requireAuth, respond(200, (req, userId) => service.listPullRequestsReceived(userId)));

router.get('/:id', byId, optionalAuth, respond(200, (req, userId) => service.getCheckedRecipeDetail(req.params.id, userId)));
router.patch('/:id', byId, requireAuth, respond(200, (req, userId) => service.updateCheckedRecipe(userId, req.params.id, req.body)));
router.delete('/:id', byId, requireAuth, respond(200, (req, userId) => service.deleteCheckedRecipe(userId, req.params.id)));

router.get('/:id/commits', byId, optionalAuth, respond(200, (req, userId) => service.getCheckedRecipeCommits(req.params.id, userId)));
router.get('/:id/commits/:commitId', byCommit, optionalAuth, respond(200, (req, userId) => (
    service.getCheckedRecipeCommit(req.params.id, req.params.commitId, userId)
)));
router.post('/:id/commits/:commitId/restore', byCommit, requireAuth, respond(200, (req, userId) => (
    service.restoreCheckedRecipe(userId, req.params.id, req.params.commitId, req.body)
)));

router.get('/:id/family', byId, optionalAuth, respond(200, (req, userId) => service.getCheckedRecipeFamily(req.params.id, userId)));
router.post('/:id/star', byId, requireAuth, respond(200, (req, userId) => service.setCheckedRecipeStar(userId, req.params.id, true)));
router.delete('/:id/star', byId, requireAuth, respond(200, (req, userId) => service.setCheckedRecipeStar(userId, req.params.id, false)));

router.get('/:id/collaborators', byId, optionalAuth, respond(200, (req, userId) => service.listCheckedCollaborators(req.params.id, userId)));
router.post('/:id/collaborators', byId, requireAuth, respond(201, (req, userId) => service.addCheckedCollaborator(userId, req.params.id, req.body)));
router.patch('/:id/collaborators/:userId', byCollaborator, requireAuth, respond(200, (req, userId) => (
    service.setCheckedCollaboratorRole(userId, req.params.id, req.params.userId, req.body)
)));
router.delete('/:id/collaborators/:userId', byCollaborator, requireAuth, respond(200, (req, userId) => (
    service.removeCheckedCollaborator(userId, req.params.id, req.params.userId)
)));

router.get('/:id/port', byId, optionalAuth, respond(200, (req, userId) => service.previewCheckedPort(req.params.id, req.query, userId)));
router.post('/:id/fork', byId, requireAuth, respond(201, (req, userId) => service.forkCheckedRecipe(userId, req.params.id, req.body)));
router.get('/:id/issues', byId, optionalAuth, respond(200, (req, userId) => service.listCheckedIssues(req.params.id, userId)));
router.post('/:id/issues', byId, requireAuth, respond(201, (req, userId) => service.createCheckedIssue(userId, req.params.id, req.body)));
router.post('/:id/issues/:issueId/close', byIssue, requireAuth, respond(200, (req, userId) => (
    service.closeCheckedIssue(userId, req.params.id, req.params.issueId)
)));

router.get('/:id/pull-requests', byId, optionalAuth, respond(200, (req, userId) => service.listCheckedPullRequests(req.params.id, userId)));
router.post('/:id/pull-request/create', byId, requireAuth, respond(201, (req, userId) => service.createCheckedPullRequest(userId, req.params.id, req.body)));
router.get('/:id/pull-request', byPullRequest, optionalAuth, respond(200, (req, userId) => service.getCheckedPullRequest(req.params.id, userId)));
router.post('/:id/pull-request/merge', byPullRequest, requireAuth, respond(200, (req, userId) => service.mergeCheckedPullRequest(userId, req.params.id, req.body)));
router.get('/:id/pull-request/comments', byPullRequest, optionalAuth, respond(200, (req, userId) => (
    service.listCheckedComments(req.params.id, userId)
)));
router.post('/:id/pull-request/comments', byPullRequest, requireAuth, respond(201, (req, userId) => (
    service.createCheckedComment(userId, req.params.id, req.body)
)));
router.post('/:id/pull-request/close', byPullRequest, requireAuth, respond(200, (req, userId) => service.closeCheckedPullRequest(userId, req.params.id)));

module.exports = router;
