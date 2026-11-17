const { type } = require('arktype');
const { PUBLIC_ID_PATTERN } = require('../utils/publicId');
const { normalizeUnit, isKnownUnit } = require('../services/foodTable');

// "少々" and "適量" are amounts in themselves.
const WORD_UNITS = new Set(['少々', '適量', '適宜']);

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

const requiredId = () => {
    return type('string | number').pipe(toNumber).to('number.integer >= 1');
};

const lineId = () => type('string | null').default(null);

const visibility = () => type.enumerated('public', 'private');

// Units come from a fixed list so amounts can be compared and converted; "ml" and "cc" read as "mL".
const unit = () => type('string | null')
    .pipe(normalizeUnit)
    .narrow((value, ctx) => value === null || isKnownUnit(value) || ctx.mustBe('a unit from the list'))
    .default(null);

const ingredientSchema = type({
    id: lineId(),
    name: requiredText(255),
    amount: type('string | number | null').pipe(trimToNull, toNumber).to('0 <= number <= 99999999.99 | null').default(null),
    unit: unit()
}).pipe((item) => (WORD_UNITS.has(item.unit) ? { ...item, amount: null } : item));

const stepSchema = type({
    id: lineId(),
    body: requiredText(),
    image_url: optionalUrl(512)
});

const servings = () => type('string | number | null').pipe(trimToNull, toNumber).to('1 <= number.integer <= 99 | null');

const recipeFields = {
    title: requiredText(255),
    description: optionalText(),
    thumbnail: optionalUrl(512),
    servings: servings().default(null),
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

// servings ports the recipe to that many people; grams also writes every weighable amount in g.
const forkSchema = type({
    title: optionalText(255),
    visibility: visibility().default('private'),
    servings: servings().default(null),
    grams: type('boolean').default(false)
});

const portQuerySchema = type({
    servings: servings().default(null),
    grams: type("'true' | 'false' | '1' | '0' | boolean").pipe((value) => value === true || value === 'true' || value === '1').default(false)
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

// issue_ids: reports on the original recipe that this proposal answers.
const pullRequestSchema = type({
    title: requiredText(255),
    content: optionalText(),
    issue_ids: requiredId().array().atMostLength(20).default(() => [])
});

const taste = () => type("'light' | 'right' | 'strong' | null").default(null);

// commit: the version that was cooked, the latest when omitted.
const issueSchema = type({
    commit: type('string | null').pipe(trimToNull).to(type(/^[0-9a-zA-Z]{1,64}$/).or('null')).default(null),
    servings: servings().default(null),
    saltiness: taste(),
    sweetness: taste(),
    content: optionalText(2000)
}).narrow((issue, ctx) => issue.saltiness !== null || issue.sweetness !== null
    || issue.content !== null || ctx.mustBe('a report with a taste or a comment'));

const commentSchema = type({
    body: requiredText(2000)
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

const issueParamsSchema = recipeParamsSchema.merge({
    issueId: requiredId()
});

const collaboratorParamsSchema = recipeParamsSchema.merge({
    userId: requiredId()
});

module.exports = {
    createRecipeSchema,
    updateRecipeSchema,
    forkSchema,
    portQuerySchema,
    searchQuerySchema,
    setupTagQuerySchema,
    ingredientQuerySchema,
    userSearchSchema,
    pullRequestSchema,
    issueSchema,
    commentSchema,
    collaboratorSchema,
    collaboratorRoleSchema,
    commitMessageSchema,
    mergeSchema,
    recipeParamsSchema,
    pullRequestParamsSchema,
    commitParamsSchema,
    issueParamsSchema,
    collaboratorParamsSchema
};
