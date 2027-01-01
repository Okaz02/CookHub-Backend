const v = require('valibot');
const { PUBLIC_ID_PATTERN } = require('../utils/publicId');
const { isUploadedImageUrl } = require('../utils/imageUrl');
const { normalizeUnit } = require('../services/foodTable');

const TEXT_COLUMN_BYTES = 65535;
const MAX_LINES = 200;
const MAX_TOOLS = 30;
const MAX_EDITED_LINES = 1000;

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

const toNumber = (value) => (typeof value === 'string' ? Number(value) : value);

// NaN from a non-numeric string fails v.number().
const numeric = (...checks) => v.pipe(v.number('a number'), ...checks);

// Limits mirror the column widths; Dolt silently truncates longer values.
const requiredText = (max) => {
    const limit = max === undefined ? v.maxBytes(TEXT_COLUMN_BYTES) : v.maxLength(max);
    return v.pipe(v.string(), v.trim(), v.minLength(1), limit);
};

const optionalText = (max) => {
    const text = v.pipe(v.string(), max === undefined ? v.maxBytes(TEXT_COLUMN_BYTES) : v.maxLength(max));
    return v.optional(v.pipe(v.nullable(v.string()), v.transform(trimToNull), v.nullable(text)), null);
};

const optionalImageUrl = () => v.optional(
    v.pipe(
        v.nullable(v.string()),
        v.transform(trimToNull),
        v.nullable(v.pipe(v.string(), v.maxLength(512), v.check(isUploadedImageUrl, 'the URL of an uploaded image')))
    ),
    null
);

const requiredId = () => v.pipe(v.union([v.string(), v.number()]), v.transform(toNumber), numeric(v.integer(), v.minValue(1)));

const lineId = () => v.optional(v.nullable(v.string()), null);

const visibility = () => v.picklist(['public', 'private']);

// "ml" and "cc" read as "mL". A unit outside the list ("1〜2個") is kept as written; it is only
// left out of conversions and 塩分・糖質.
const unit = () => v.optional(
    v.pipe(
        v.nullable(v.string()),
        v.transform(normalizeUnit),
        v.nullable(v.pipe(v.string(), v.maxLength(50)))
    ),
    null
);

const ingredientSchema = v.pipe(
    v.object({
        id: lineId(),
        name: requiredText(255),
        amount: v.optional(
            v.pipe(
                v.nullable(v.union([v.string(), v.number()])),
                v.transform((value) => toNumber(trimToNull(value))),
                v.nullable(numeric(v.minValue(0), v.maxValue(99999999.99)))
            ),
            null
        ),
        unit: unit()
    }),
    v.transform((item) => (WORD_UNITS.has(item.unit) ? { ...item, amount: null } : item))
);

const stepSchema = v.object({
    id: lineId(),
    body: requiredText(),
    image_url: optionalImageUrl()
});

const servings = () => v.optional(
    v.pipe(
        v.nullable(v.union([v.string(), v.number()])),
        v.transform((value) => toNumber(trimToNull(value))),
        v.nullable(numeric(v.integer(), v.minValue(1), v.maxValue(99)))
    ),
    null
);

const textList = (maxItems) => v.pipe(v.array(requiredText(100)), v.maxLength(maxItems));

const recipeFields = {
    title: requiredText(255),
    description: optionalText(),
    thumbnail: optionalImageUrl(),
    servings: servings(),
    tools: v.optional(textList(MAX_TOOLS)),
    ingredients: v.optional(v.pipe(v.array(ingredientSchema), v.maxLength(MAX_LINES))),
    steps: v.optional(v.pipe(v.array(stepSchema), v.maxLength(MAX_LINES)))
};

const editableAmountsSchema = v.looseObject({
    ingredients: v.optional(v.pipe(
        v.array(v.nullish(v.looseObject({
            amount: v.nullish(v.union([v.number(), v.pipe(v.string(), v.maxLength(100))]))
        }))),
        v.maxLength(MAX_EDITED_LINES)
    ))
});

const saveSchema = v.object({ commit_message: requiredText(255), expected_head: optionalText(64) });

const savedRecipeIdSchema = v.optional(v.nullable(v.pipe(v.string(), v.regex(PUBLIC_ID_PATTERN))), null);

const createRecipeSchema = v.object({
    ...recipeFields,
    visibility: v.optional(visibility(), 'public')
});

const updateRecipeSchema = v.object({
    ...recipeFields,
    visibility: v.optional(visibility())
});

// servings ports the recipe to that many people; grams also writes every weighable amount in g.
const forkSchema = v.object({
    title: optionalText(255),
    visibility: v.optional(visibility(), 'private'),
    servings: servings(),
    grams: v.optional(v.boolean(), false)
});

const csv = () => v.optional(
    v.pipe(
        v.string(),
        v.transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean)),
        v.array(v.pipe(v.string(), v.maxLength(100))),
        v.maxLength(30)
    ),
    ''
);

const queryNumber = (max, fallback, min = 1) => {
    const schema = v.pipe(v.union([v.string(), v.number()]), v.transform(toNumber), numeric(v.integer(), v.minValue(min), v.maxValue(max)));
    return fallback === undefined ? v.optional(schema) : v.optional(schema, fallback);
};

const LIST_PART_SIZE = 30;
const MAX_SEARCH_LIMIT = 100;
// A screen that comes back into view asks for every row it already shows, so its place in the list is kept.
const MAX_LIST_LIMIT = 1000;
const MAX_LIST_OFFSET = 1_000_000;

const listRangeEntries = (maxLimit = MAX_LIST_LIMIT) => ({
    offset: queryNumber(MAX_LIST_OFFSET, 0, 0),
    limit: queryNumber(maxLimit, LIST_PART_SIZE)
});

const listRangeSchema = v.object(listRangeEntries());

const screenListsSchema = (listNames) => v.object({ ...listRangeEntries(), list: v.optional(v.picklist(listNames)) });

const homeListsSchema = screenListsSchema(['feed_events', 'active_recipes', 'popular_recipes']);
const userListsSchema = screenListsSchema(['original_recipes', 'arrangements']);
const ownListsSchema = screenListsSchema(['original_recipes', 'arrangements', 'received_pull_requests', 'sent_pull_requests']);
const myRecipeListsSchema = screenListsSchema(['public_recipes', 'private_recipes', 'shared_recipes']);
const recipeListsSchema = screenListsSchema(['arrangements', 'other_setup_recipes', 'pull_requests']);

const queryText = (max = 100) => v.optional(v.pipe(v.string(), v.trim(), v.maxLength(max)), '');

// tools (comma separated) and tool (repeated, commas kept) are read as one list; an empty list does not filter.
const searchQuerySchema = v.pipe(
    v.object({
        q: queryText(),
        tools: csv(),
        tool: v.optional(
            v.pipe(
                v.union([v.string(), v.array(v.string())]),
                v.transform((value) => [value].flat()),
                textList(MAX_TOOLS)
            ),
            () => []
        ),
        servings: queryNumber(99),
        ...listRangeEntries(MAX_SEARCH_LIMIT)
    }),
    v.transform(({ tool, ...query }) => ({ ...query, tools: [...new Set([...query.tools, ...tool])] })),
    v.check(
        (query) => query.q !== '' || query.tools.length > 0 || query.servings !== undefined,
        'a search with a keyword or a filter'
    )
);

const suggestionQuerySchema = v.object({
    q: queryText(),
    limit: queryNumber(50, 20)
});

const ingredientQuerySchema = v.object({ q: queryText(255) });

const userSearchSchema = v.object({
    q: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
    limit: queryNumber(50, 20)
});

// sort=stars lists the most liked first; otherwise the most recently updated first.
const ownerRecipesQuerySchema = v.object({
    ...listRangeEntries(),
    sort: v.optional(v.picklist(['updated', 'stars']), 'updated')
});

const pullRequestSchema = v.object({
    title: requiredText(255),
    content: optionalText()
});

const commentSchema = v.object({
    body: requiredText(2000)
});

const collaboratorRole = v.picklist(['editor', 'viewer']);

const collaboratorSchema = v.object({
    username: requiredText(255),
    role: collaboratorRole
});

const collaboratorRoleSchema = v.object({
    role: collaboratorRole
});

const commitMessageEntries = {
    commit_message: optionalText(255)
};

const commitMessageSchema = v.object(commitMessageEntries);

const mergeSchema = v.object({
    ...commitMessageEntries,
    expected_head: v.pipe(v.string(), v.minLength(1), v.maxLength(64))
});

const recipeParamsEntries = {
    id: v.pipe(v.string(), v.regex(PUBLIC_ID_PATTERN))
};

const recipeParamsSchema = v.object(recipeParamsEntries);

// :id is a pull request id on the /pull-request routes.
const pullRequestParamsSchema = v.object({
    id: requiredId()
});

const commitParamsSchema = v.object({
    ...recipeParamsEntries,
    commitId: v.pipe(v.string(), v.regex(/^[0-9a-zA-Z]{1,64}$/))
});

const collaboratorParamsSchema = v.object({
    ...recipeParamsEntries,
    userId: requiredId()
});

module.exports = {
    MAX_LINES,
    MAX_TOOLS,
    editableAmountsSchema,
    savedRecipeIdSchema,
    saveSchema,
    createRecipeSchema,
    updateRecipeSchema,
    forkSchema,
    listRangeSchema,
    homeListsSchema,
    userListsSchema,
    ownListsSchema,
    myRecipeListsSchema,
    recipeListsSchema,
    searchQuerySchema,
    suggestionQuerySchema,
    ingredientQuerySchema,
    userSearchSchema,
    ownerRecipesQuerySchema,
    pullRequestSchema,
    commentSchema,
    collaboratorSchema,
    collaboratorRoleSchema,
    commitMessageSchema,
    mergeSchema,
    recipeParamsSchema,
    pullRequestParamsSchema,
    commitParamsSchema,
    collaboratorParamsSchema
};
