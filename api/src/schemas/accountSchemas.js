const { type } = require('arktype');

// bcrypt はこれより後ろを見ない
const BCRYPT_MAX_BYTES = 72;

const usernameSchema = type('string.trim').to(
    type('1 <= string <= 255').and(/^[^<>\u0000-\u001f\u007f]+$/)
);

const registerSchema = type({
    username: usernameSchema,
    email: type('string.email <= 255'),
    password: type('string >= 8').narrow((value, ctx) => {
        const bytes = Buffer.byteLength(value);
        return bytes <= BCRYPT_MAX_BYTES
            || ctx.reject({ expected: `at most ${BCRYPT_MAX_BYTES} bytes`, actual: `${bytes} bytes` });
    })
});

const loginSchema = type({
    username: type('string.trim').to('1 <= string <= 255'),
    // バイト数で見ると、上限を直す前に登録した人がログインできなくなる
    password: type('1 <= string <= 72')
});

const accessTokenSchema = type(/^[0-9a-f]{40}$/);

module.exports = {
    registerSchema,
    loginSchema,
    accessTokenSchema
};
