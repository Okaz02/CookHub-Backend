const { type } = require('arktype');

const usernameSchema = type('string.trim').to(
    type('1 <= string <= 255').and(/^[^<>\u0000-\u001f\u007f]+$/)
);

const registerSchema = type({
    username: usernameSchema,
    email: type('string.email <= 255'),
    // bcrypt ignores bytes past 72.
    password: type('8 <= string <= 72')
});

const loginSchema = type({
    username: type('string.trim').to('1 <= string <= 255'),
    password: type('1 <= string <= 72')
});

const blankToNull = (value) => (typeof value === 'string' && value.trim() === '' ? null : value?.trim() ?? null);

const profileUpdateSchema = type({
    'avatar_url?': type('string | null')
        .pipe(blankToNull)
        .to('string <= 512 | null')
        .narrow((value, ctx) => value === null || /^https?:\/\//i.test(value) || ctx.mustBe('an http(s) URL')),
    'bio?': type('string | null').pipe(blankToNull).to('string <= 300 | null')
});

const setupList = (maxItems) => type('string.trim').to('1 <= string <= 100').array().atMostLength(maxItems).default(() => []);

const kitchenSchema = type({
    name: type('string.trim').to('1 <= string <= 50'),
    servings: type('number.integer | null').to('1 <= number <= 99 | null').default(null),
    heat_sources: setupList(10),
    tools: setupList(30)
});

const kitchenParamsSchema = type({
    kitchenId: type('string').pipe((value, ctx) => (/^\d+$/.test(value) ? Number(value) : ctx.error('an id'))).to('number.integer >= 1')
});

const accessTokenSchema = type(/^[0-9a-f]{40}$/);

module.exports = {
    registerSchema,
    loginSchema,
    profileUpdateSchema,
    kitchenSchema,
    kitchenParamsSchema,
    accessTokenSchema
};
