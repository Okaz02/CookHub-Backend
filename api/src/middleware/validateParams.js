const v = require('valibot');

function validateParams(schema) {
    return (req, res, next) => {
        req.params = v.parse(schema, req.params);
        next();
    };
}

module.exports = validateParams;
