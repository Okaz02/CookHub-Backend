const { type } = require('arktype');
const { PUBLIC_ID_PATTERN } = require('../utils/publicId');

// Number('') is 0, so blank strings must become null before numeric parsing.
const trimToNull = (value) => {
    if (typeof value !== 'string') {
        return value;
    }
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
};

// Limits mirror the column widths; Dolt silently truncates longer values.
const requiredText = (max) => {
    const length = max === undefined ? 'string >= 1' : `1 <= string <= ${max}`;
    return type('string.trim').to(length);
};

const optionalText = (max) => {
    const length = max === undefined ? 'string' : `string <= ${max}`;
    return type('string | null').pipe(trimToNull).to(`${length} | null`).default(null);
};

const optionalUrl = (max) => {
    return type('string | null')
        .pipe(trimToNull)
        .to(`string <= ${max} | null`)
        .narrow((value, ctx) => value === null || /^https?:\/\//i.test(value) || ctx.mustBe('an http(s) URL'))
        .default(null);
};

const toNumber = (value, ctx) => {
    if (typeof value !== 'string') {
        return value;
    }
    const number = Number(value);
    return Number.isNaN(number) ? ctx.error('a number') : number;
};

const optionalNumber = (max) => {
    return type('string | number | null')
        .pipe(trimToNull, toNumber)
        .to(`number <= ${max} | null`)
        .default(null);
};

const requiredId = () => {
    return type('string | number').pipe(toNumber).to('number.integer >= 1');
};

const lineId = () => type('string | null').default(null);

const visibility = () => type.enumerated('public', 'private');

const ingredientSchema = type({
    id: lineId(),
    name: requiredText(255),
    amount: optionalNumber(99999999.99),
    unit: optionalText(50)
});

const stepSchema = type({
    id: lineId(),
    body: requiredText(),
    image_url: optionalUrl(512)
});

const recipeFields = {
    title: requiredText(255),
    description: optionalText(),
    thumbnail: optionalUrl(512),
    servings: type('string | number | null').pipe(trimToNull, toNumber).to('1 <= number.integer <= 99 | null').default(null),
    heat_sources: requiredText(100).array().atMostLength(10).optional(),
    tools: requiredText(100).array().atMostLength(30).optional(),
    ingredients: ingredientSchema.array().optional(),
    steps: stepSchema.array().optional(),
    commit_message: optionalText(255)
};

const createRecipeSchema = type({
    ...recipeFields,
    visibility: visibility().default('public')
});

const updateRecipeSchema = type({
    ...recipeFields,
    'visibility?': visibility()
});

const forkSchema = type({
    title: optionalText(255),
    visibility: visibility().default('private')
});

const csv = () => type('string')
    .pipe((value) => value.split(',').map((item) => item.trim()).filter(Boolean))
    .to(type('string <= 100').array().atMostLength(30));

// tools: recipes that list tools, all inside this set; an empty list does not filter.
const searchQuerySchema = type({
    q: type('string.trim').to('string <= 100').default(''),
    heat: csv().default(''),
    tools: csv().default(''),
    'servings?': type('string | number').pipe(toNumber).to('1 <= number.integer <= 99'),
    limit: type('string | number').pipe(toNumber).to('1 <= number.integer <= 100').default(50)
}).narrow((query, ctx) => query.q !== '' || query.heat.length > 0 || query.tools.length > 0
    || query.servings !== undefined || ctx.mustBe('a search with a keyword or a filter'));

const setupTagQuerySchema = type({
    kind: "'heat' | 'tool'",
    q: type('string.trim').to('string <= 100').default(''),
    limit: type('string | number').pipe(toNumber).to('1 <= number.integer <= 50').default(20)
});

const ingredientQuerySchema = type({
    q: type('string.trim').to('string <= 100').default(''),
    limit: type('string | number').pipe(toNumber).to('1 <= number.integer <= 50').default(20)
});

const userSearchSchema = type({
    q: type('string.trim').to('1 <= string <= 100'),
    limit: type('string | number').pipe(toNumber).to('1 <= number.integer <= 50').default(20)
});

const pullRequestSchema = type({
    title: requiredText(255),
    content: optionalText()
});

const issueSchema = type({
    title: requiredText(255),
    content: optionalText()
});

const collaboratorRole = type("'editor' | 'viewer'");

const collaboratorSchema = type({
    username: requiredText(255),
    role: collaboratorRole.default('editor')
});

const collaboratorRoleSchema = type({
    role: collaboratorRole
});

const commitMessageSchema = type({
    commit_message: optionalText(255)
});

const mergeSchema = commitMessageSchema.merge({
    expected_head: type('string | null').default(null)
});

const recipeParamsSchema = type({
    id: PUBLIC_ID_PATTERN
});

// :id is a pull request id on the /pull-request routes.
const pullRequestParamsSchema = type({
    id: requiredId()
});

const commitParamsSchema = recipeParamsSchema.merge({
    commitId: type(/^[0-9a-zA-Z]{1,64}$/)
});

const collaboratorParamsSchema = recipeParamsSchema.merge({
    userId: requiredId()
});

module.exports = {
    createRecipeSchema,
    updateRecipeSchema,
    forkSchema,
    searchQuerySchema,
    setupTagQuerySchema,
    ingredientQuerySchema,
    userSearchSchema,
    pullRequestSchema,
    issueSchema,
    collaboratorSchema,
    collaboratorRoleSchema,
    commitMessageSchema,
    mergeSchema,
    recipeParamsSchema,
    pullRequestParamsSchema,
    commitParamsSchema,
    collaboratorParamsSchema
};
