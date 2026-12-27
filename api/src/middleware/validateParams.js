function validateParams(schema) {
    return (req, res, next) => {
        req.params = schema.assert(req.params);
        next();
    };
}

module.exports = validateParams;
