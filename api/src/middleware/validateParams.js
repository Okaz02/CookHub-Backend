const v = require('valibot');

function validateParams(schema) {
    return (req, res, next) => {
        const result = v.safeParse(schema, req.params);
        if (!result.success) {
            next(new v.ValiError(result.issues));
            return;
        }

        req.params = result.output;
        next();
    };
}

module.exports = validateParams;
