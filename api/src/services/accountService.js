const v = require('valibot');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const {
    createAccount,
    isUsernameOrEmailTaken,
    getLoginAccountByEmail,
    replacePassword,
    insertPendingRegistration,
    getPendingRegistration,
    deletePendingRegistration,
    replacePasswordReset,
    takePasswordResetUserId,
    getAccountCredentialsByUsername,
    insertAccessToken,
    deleteAccessToken,
    deleteExpiredAccessTokens,
    getAccountByTokenHash,
    touchAccessToken,
    getAccountByUsername,
    updateProfileFields,
    getAccountStats,
    setFollow,
    listFollowing,
    listFollowers,
    searchAccounts,
    listKitchens,
    countKitchens,
    createKitchen,
    updateKitchen,
    deleteKitchen
} = require('../db/accountDb');
const { withTransaction } = require('../db/transaction');
const { sendMail } = require('../clients/mailer');
const {
    registerSchema,
    registrationVerificationSchema,
    passwordResetRequestSchema,
    passwordResetSchema,
    loginSchema,
    profileUpdateSchema,
    kitchenSchema
} = require('../schemas/accountSchemas');
const { userSearchSchema, listRangeSchema } = require('../schemas/recipeSchemas');
const { httpError, isDuplicateEntry } = require('../utils/httpError');
const { readListPart } = require('../utils/listPart');
const config = require('../config');

const BCRYPT_ROUNDS = 10;
// bcrypt ignores everything after 72 bytes, so a longer password would match its own beginning.
const MAX_PASSWORD_LENGTH = 72;
const VERIFICATION_CODE_TTL_MINUTES = 15;
const NAME_OR_EMAIL_TAKEN = 'そのユーザー名またはメールアドレスは既に使われています';
const WRONG_VERIFICATION_CODE = '確認コードが正しくないか、期限が切れています';
const MAX_KITCHENS = 100;
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), BCRYPT_ROUNDS);

function sha256(text) {
    return crypto.createHash('sha256').update(text).digest('hex');
}

function generateAccessToken() {
    return crypto.randomBytes(20).toString('hex');
}

async function issueAccessToken(account) {
    const token = generateAccessToken();
    await deleteExpiredAccessTokens(account.user_id);
    await insertAccessToken(account.user_id, `cookhub-${Date.now()}`, sha256(token), config.tokenTtlDays);
    return token;
}

function hashVerificationCode(requestId, code) {
    return sha256(`${requestId}:${code}`);
}

function createVerification() {
    const requestId = crypto.randomUUID();
    const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
    return { requestId, code, requestIdHash: sha256(requestId), codeHash: hashVerificationCode(requestId, code) };
}

async function requestRegistration(payload) {
    const { username, email, password } = v.parse(registerSchema, payload);
    if (await isUsernameOrEmailTaken(username, email)) {
        throw httpError(409, NAME_OR_EMAIL_TAKEN);
    }
    const { requestId, code, requestIdHash, codeHash } = createVerification();
    await insertPendingRegistration({
        registrationIdHash: requestIdHash,
        codeHash,
        username,
        email,
        passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
        ttlMinutes: VERIFICATION_CODE_TTL_MINUTES
    });
    await sendMail({
        to: email,
        subject: `CookHub の確認コード: ${code}`,
        text: [
            'CookHub に登録いただきありがとうございます。',
            `確認コード: ${code}`,
            `登録の画面にこのコードを入力してください。コードは${VERIFICATION_CODE_TTL_MINUTES}分間使えます。`,
            '心当たりがない場合は、このメールを無視してください。アカウントは作られません。'
        ].join('\n\n')
    });
    return { registration_id: requestId };
}

async function verifyRegistration(payload) {
    const { registration_id: registrationId, code } = v.parse(registrationVerificationSchema, payload);
    const registrationIdHash = sha256(registrationId);
    const pending = await getPendingRegistration(registrationIdHash, hashVerificationCode(registrationId, code));
    if (!pending) {
        throw httpError(400, WRONG_VERIFICATION_CODE);
    }
    let account;
    try {
        account = await createAccount(pending.username, pending.email, pending.password_hash);
    } catch (error) {
        if (isDuplicateEntry(error)) {
            throw httpError(409, NAME_OR_EMAIL_TAKEN);
        }
        throw error;
    }
    await deletePendingRegistration(registrationIdHash);
    return { ...account, token: await issueAccessToken(account) };
}

async function sendPasswordResetCode(email, { requestIdHash, codeHash, code }) {
    const account = await getLoginAccountByEmail(email);
    if (!account) {
        return;
    }
    await replacePasswordReset({
        resetIdHash: requestIdHash,
        codeHash,
        userId: account.user_id,
        ttlMinutes: VERIFICATION_CODE_TTL_MINUTES
    });
    await sendMail({
        to: account.email,
        subject: `CookHub のパスワード再設定コード: ${code}`,
        text: [
            `${account.username} さんのパスワードを再設定します。`,
            `確認コード: ${code}`,
            `パスワード再設定の画面にこのコードを入力してください。コードは${VERIFICATION_CODE_TTL_MINUTES}分間使えます。`,
            '心当たりがない場合は、このメールを無視してください。パスワードは変わりません。'
        ].join('\n\n')
    });
}

function requestPasswordReset(payload) {
    const { email } = v.parse(passwordResetRequestSchema, payload);
    const verification = createVerification();
    sendPasswordResetCode(email, verification).catch((error) => {
        console.error('Failed to send a password reset code:', error.message);
    });
    return { reset_id: verification.requestId };
}

async function resetPassword(payload) {
    const { reset_id: resetId, code, password } = v.parse(passwordResetSchema, payload);
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await withTransaction(async (connection) => {
        const userId = await takePasswordResetUserId(connection, sha256(resetId), hashVerificationCode(resetId, code));
        if (userId === null) {
            throw httpError(400, WRONG_VERIFICATION_CODE);
        }
        await replacePassword(connection, userId, passwordHash);
    });
    return { ok: true };
}

async function loginAccount(payload) {
    const { username, password } = v.parse(loginSchema, payload);

    const credentials = await getAccountCredentialsByUsername(username);
    const passwordMatched = await bcrypt.compare(password, credentials?.password_hash ?? DUMMY_PASSWORD_HASH)
        && password.length <= MAX_PASSWORD_LENGTH;

    if (!credentials || !passwordMatched || !credentials.is_active) {
        throw httpError(401, 'ユーザー名またはパスワードが正しくありません');
    }

    const { password_hash, ...account } = credentials;
    const token = await issueAccessToken(account);

    return { ...account, token };
}

async function getAccountBySession(token) {
    const tokenHash = sha256(token);
    const session = await getAccountByTokenHash(tokenHash);

    if (!session?.account.is_active) {
        throw httpError(401, 'トークンが無効です');
    }

    if (session.isTouchDue) {
        await touchAccessToken(tokenHash);
    }
    return session.account;
}

async function logoutAccount(token) {
    await deleteAccessToken(sha256(token));
    return { ok: true };
}

async function requireAccount(username) {
    const account = await getAccountByUsername(username);
    if (!account || !account.is_active) {
        throw httpError(404, 'ユーザーが見つかりません');
    }
    return account;
}

async function describeProfile({ user_id, username, avatar_url, bio }, viewerId) {
    return { user_id, username, avatar_url, bio, ...await getAccountStats(user_id, viewerId) };
}

async function updateProfile(userId, payload = {}) {
    return { ok: true, data: await updateProfileFields(userId, v.parse(profileUpdateSchema, payload)) };
}

async function listConnections(username, direction, query) {
    const range = v.parse(listRangeSchema, query);
    const account = await requireAccount(username);
    const listAccounts = direction === 'followers' ? listFollowers : listFollowing;
    return { ok: true, ...await readListPart((part) => listAccounts(account.user_id, part), range) };
}

async function followAccount(userId, username, following) {
    const account = await requireAccount(username);
    if (account.user_id === userId) {
        throw httpError(400, '自分自身はフォローできません');
    }
    await setFollow(userId, account.user_id, following);
    return { ok: true, data: { following } };
}

async function listMyKitchens(userId) {
    return { ok: true, data: await listKitchens(userId) };
}

async function addKitchen(userId, payload) {
    const kitchen = v.parse(kitchenSchema, payload);
    if (await countKitchens(userId) >= MAX_KITCHENS) {
        throw httpError(409, `キッチンは${MAX_KITCHENS}件まで登録できます`);
    }
    const created = await createKitchen(userId, kitchen);
    return { ok: true, data: created };
}

async function editKitchen(userId, kitchenId, payload) {
    const kitchen = v.parse(kitchenSchema, payload);
    const updated = await updateKitchen(userId, kitchenId, kitchen);
    if (!updated) {
        throw httpError(404, 'キッチンが見つかりません');
    }
    return { ok: true, data: updated };
}

async function removeKitchen(userId, kitchenId) {
    if (!await deleteKitchen(userId, kitchenId)) {
        throw httpError(404, 'キッチンが見つかりません');
    }
    return { ok: true, data: { id: kitchenId } };
}

async function searchUsers(query) {
    const { q, limit } = v.parse(userSearchSchema, query);
    return { ok: true, data: await searchAccounts(q, limit) };
}

module.exports = {
    listMyKitchens,
    addKitchen,
    editKitchen,
    removeKitchen,
    searchUsers,
    requireAccount,
    describeProfile,
    listConnections,
    updateProfile,
    followAccount,
    requestRegistration,
    verifyRegistration,
    requestPasswordReset,
    resetPassword,
    loginAccount,
    getAccountBySession,
    logoutAccount
};
