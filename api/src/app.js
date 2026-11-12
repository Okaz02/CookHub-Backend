require('dotenv').config();
// Must load before arktype. Updates validate DB rows merged with input, so extra columns are dropped.
require('arktype/config').configure({ onUndeclaredKey: 'delete' });
const express = require('express');
const cors = require('cors');
const { ArkErrors } = require('arktype');

const config = require('./config');
const accountRoutes = require('./routes/accountRoutes');
const recipeRoutes = require('./routes/recipeRoutes');
const uploadRoutes = require('./routes/uploadRoutes');
const userRoutes = require('./routes/userRoutes');

const app = express();
if (config.trustProxy !== null) {
    app.set('trust proxy', config.trustProxy);
}
app.disable('x-powered-by');
app.use(cors(config.corsOrigins ? { origin: config.corsOrigins, credentials: true } : undefined));
// Uploads read the raw body, so they must be routed before the JSON parser.
app.use('/api/uploads', uploadRoutes);
app.use(express.json({ limit: '200kb' }));

app.use('/api/accounts', accountRoutes);
app.use('/api/recipes', recipeRoutes);
app.use('/api/users', userRoutes);

// .assert() wraps ArkErrors in a TraversalError.
function toSchemaIssues(error) {
    return error instanceof ArkErrors ? error : error?.arkErrors;
}

// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
    const issues = toSchemaIssues(error);
    if (issues) {
        res.status(400).json({ error: issues.summary });
        return;
    }

    const status = error.status || 500;
    if (status >= 500) {
        console.error(error);
        res.status(status).json({ error: 'サーバーでエラーが発生しました' });
        return;
    }
    res.status(status).json({ error: error.message, ...(error.details ?? {}) });
});

module.exports = app;
