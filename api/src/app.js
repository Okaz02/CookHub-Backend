require('dotenv').config();
const express = require('express');
const cors = require('cors');
const v = require('valibot');

const config = require('./config');
const accountRoutes = require('./routes/accountRoutes');
const recipeRoutes = require('./routes/recipeRoutes');
const uploadRoutes = require('./routes/uploadRoutes');
const userRoutes = require('./routes/userRoutes');

const PREFLIGHT_CACHE_SECONDS = 2 * 60 * 60;

function warnOnceAboutProxy() {
    let warned = false;
    return (req, res, next) => {
        if (!warned && req.headers['x-forwarded-for'] !== undefined) {
            warned = true;
            console.warn('X-Forwarded-For was sent but TRUST_PROXY is not set: behind a proxy, all clients share one rate limit');
        }
        next();
    };
}

const app = express();
if (config.trustProxy !== null) {
    app.set('trust proxy', config.trustProxy);
} else {
    app.use(warnOnceAboutProxy());
}
app.disable('x-powered-by');
app.use(cors({ maxAge: PREFLIGHT_CACHE_SECONDS, ...(config.corsOrigins && { origin: config.corsOrigins, credentials: true }) }));
// Uploads read the raw body, so they must be routed before the JSON parser.
app.use('/api/uploads', uploadRoutes);
app.use(express.json({ limit: '200kb' }));

app.use('/api/accounts', accountRoutes);
app.use('/api/recipes', recipeRoutes);
app.use('/api/users', userRoutes);

// "ingredients.0.unit: a unit from the list", one line per problem, for whoever is debugging the request.
function summarizeIssues(issues) {
    return issues
        .map((issue) => {
            const path = v.getDotPath(issue);
            return path ? `${path}: ${issue.message}` : issue.message;
        })
        .join('\n');
}

const MESSAGE_BY_STATUS = {
    413: '送った内容が大きすぎます。写真や文章を小さくしてください',
    415: 'この形式の内容は受け取れません'
};

app.use((error, req, res, next) => {
    if (v.isValiError(error)) {
        // error is shown to people as is, so it stays in Japanese; issues says what exactly was wrong.
        res.status(400).json({ error: '送った内容に誤りがあります', issues: summarizeIssues(error.issues) });
        return;
    }

    const status = error.status || 500;
    if (status >= 500) {
        console.error(error);
    }
    if (status >= 500 && !error.isForPeople) {
        res.status(status).json({ error: 'サーバーでエラーが発生しました' });
        return;
    }
    const message = error.isForPeople ? error.message : MESSAGE_BY_STATUS[status] ?? '送った内容を読み取れませんでした';
    res.status(status).json({ error: message, ...(error.details ?? {}) });
});

module.exports = app;
