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

const profileUpdateSchema = type({
    avatar_url: type('string | null')
        .pipe((value) => (typeof value === 'string' && value.trim() === '' ? null : value?.trim() ?? null))
        .to('string <= 512 | null')
        .narrow((value, ctx) => value === null || /^https?:\/\//i.test(value) || ctx.mustBe('an http(s) URL'))
});

const accessTokenSchema = type(/^[0-9a-f]{40}$/);

module.exports = {
    registerSchema,
    loginSchema,
    profileUpdateSchema,
    accessTokenSchema
};
