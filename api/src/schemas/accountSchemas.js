const v = require('valibot');
const { isUploadedIconUrl } = require('../utils/imageUrl');
const { comparableUsername } = require('../utils/comparableUsername');

const EMOJI = /\p{RGI_Emoji}/gv;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800[\p{Z}--[ \u3000]]]/v;
const RESERVED_NAMES = new Set(['me', '.', '..']);

const usernameSchema = v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1),
    v.maxLength(255),
    v.regex(/^[^<>]+$/, 'no "<" or ">"'),
    v.check((name) => !INVISIBLE.test(name.replace(EMOJI, '')), 'no control or invisible characters'),
    v.check((name) => !RESERVED_NAMES.has(comparableUsername(name)), 'a name that is not reserved'),
    v.check((name) => comparableUsername(name).length <= 255, 'at most 255 characters once full-width and combined characters are expanded')
);

const emailSchema = v.pipe(v.string(), v.maxLength(255), v.email());

// bcrypt ignores bytes past 72.
const newPasswordSchema = v.pipe(v.string(), v.minLength(8), v.maxBytes(72));

const registerSchema = v.object({
    username: usernameSchema,
    email: emailSchema,
    password: newPasswordSchema
});

const verificationCodeSchema = v.pipe(v.string(), v.trim(), v.regex(/^\d{6}$/, 'a 6-digit code'));

const registrationVerificationSchema = v.object({
    registration_id: v.pipe(v.string(), v.uuid()),
    code: verificationCodeSchema
});

const passwordResetRequestSchema = v.object({ email: emailSchema });

const passwordResetSchema = v.object({
    reset_id: v.pipe(v.string(), v.uuid()),
    code: verificationCodeSchema,
    password: newPasswordSchema
});

const loginSchema = v.object({
    username: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(255)),
    password: v.pipe(v.string(), v.minLength(1), v.maxLength(72))
});

const blankToNull = (value) => (typeof value === 'string' && value.trim() === '' ? null : value?.trim() ?? null);

const profileUpdateSchema = v.object({
    avatar_url: v.optional(
        v.pipe(
            v.nullable(v.string()),
            v.transform(blankToNull),
            v.nullable(v.pipe(v.string(), v.maxLength(512), v.check(isUploadedIconUrl, 'the URL of an image uploaded with ?use=icon')))
        )
    ),
    bio: v.optional(v.pipe(v.nullable(v.string()), v.transform(blankToNull), v.nullable(v.pipe(v.string(), v.maxLength(300)))))
});

const setupList = (maxItems) => v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100))), v.maxLength(maxItems)),
    () => []
);

const kitchenSchema = v.object({
    name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
    servings: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(99))), null),
    tools: setupList(30)
});

const kitchenParamsSchema = v.object({
    kitchenId: v.pipe(v.string(), v.regex(/^\d+$/, 'an id'), v.transform(Number), v.integer(), v.minValue(1))
});

const accessTokenSchema = v.pipe(v.string(), v.regex(/^[0-9a-f]{40}$/));

module.exports = {
    registerSchema,
    registrationVerificationSchema,
    passwordResetRequestSchema,
    passwordResetSchema,
    loginSchema,
    profileUpdateSchema,
    kitchenSchema,
    kitchenParamsSchema,
    accessTokenSchema
};
