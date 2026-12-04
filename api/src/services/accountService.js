const v = require('valibot');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const {
    createAccount,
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
const setupTagDb = require('../db/setupTagDb');
const { registerSchema, loginSchema, profileUpdateSchema, kitchenSchema } = require('../schemas/accountSchemas');
const { userSearchSchema } = require('../schemas/recipeSchemas');
const { httpError, isDuplicateEntry } = require('../utils/httpError');
const config = require('../config');

const BCRYPT_ROUNDS = 10;
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), BCRYPT_ROUNDS);

function generateAccessToken() {
    return crypto.randomBytes(20).toString('hex');
}

function hashAccessToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

async function issueAccessToken(account) {
    const token = generateAccessToken();
    await deleteExpiredAccessTokens(account.user_id);
    await insertAccessToken(account.user_id, `cookhub-${Date.now()}`, hashAccessToken(token), config.tokenTtlDays);
    return token;
}

async function registerAccount(payload) {
    const { username, email, password } = v.parse(registerSchema, payload);

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    let account;
    try {
        account = await createAccount(username, email, passwordHash);
    } catch (error) {
        if (isDuplicateEntry(error)) {
            throw httpError(409, 'username または email は既に使われています');
        }
        throw error;
    }

    const token = await issueAccessToken(account);
    return { ...account, token };
}

async function loginAccount(payload) {
    const { username, password } = v.parse(loginSchema, payload);

    const credentials = await getAccountCredentialsByUsername(username);
    const passwordMatched = await bcrypt.compare(password, credentials?.password_hash ?? DUMMY_PASSWORD_HASH);

    if (!credentials || !passwordMatched || !credentials.is_active) {
        throw httpError(401, 'ユーザー名またはパスワードが正しくありません');
    }

    const { password_hash, ...account } = credentials;
    const token = await issueAccessToken(account);

    return { ...account, token };
}

async function getAccountBySession(token) {
    const tokenHash = hashAccessToken(token);
    const account = await getAccountByTokenHash(tokenHash);

    if (!account || !account.is_active) {
        throw httpError(401, 'トークンが無効です');
    }

    await touchAccessToken(tokenHash);
    return account;
}

async function logoutAccount(token) {
    await deleteAccessToken(hashAccessToken(token));
    return { ok: true };
}

async function requireAccount(username) {
    const account = await getAccountByUsername(username);
    if (!account || !account.is_active) {
        throw httpError(404, 'ユーザーが見つかりません');
    }
    return account;
}

async function getProfile(username, viewerId = null) {
    const account = await requireAccount(username);
    const stats = await getAccountStats(account.user_id, viewerId);
    return {
        ok: true,
        data: {
            user_id: account.user_id,
            username: account.username,
            avatar_url: account.avatar_url,
            bio: account.bio,
            ...stats
        }
    };
}

async function updateProfile(userId, payload) {
    return { ok: true, data: await updateProfileFields(userId, v.parse(profileUpdateSchema, payload ?? {})) };
}

async function listConnections(username, direction) {
    const account = await requireAccount(username);
    const rows = direction === 'followers' ? await listFollowers(account.user_id) : await listFollowing(account.user_id);
    return { ok: true, data: rows };
}

async function followAccount(userId, username, following) {
    const account = await requireAccount(username);
    if (account.user_id === userId) {
        throw httpError(400, '自分自身はフォローできません');
    }
    await setFollow(userId, account.user_id, following);
    return { ok: true, data: { following } };
}

const MAX_KITCHENS = 5;

async function listMyKitchens(userId) {
    return { ok: true, data: await listKitchens(userId) };
}

async function addKitchen(userId, payload) {
    const kitchen = v.parse(kitchenSchema, payload ?? {});
    if (await countKitchens(userId) >= MAX_KITCHENS) {
        throw httpError(409, `キッチンは${MAX_KITCHENS}つまで登録できます`);
    }
    const created = await createKitchen(userId, kitchen);
    await setupTagDb.registerSetupTags(kitchen);
    return { ok: true, data: created };
}

async function editKitchen(userId, kitchenId, payload) {
    const kitchen = v.parse(kitchenSchema, payload ?? {});
    const updated = await updateKitchen(userId, kitchenId, kitchen);
    if (!updated) {
        throw httpError(404, 'キッチンが見つかりません');
    }
    await setupTagDb.registerSetupTags(kitchen);
    return { ok: true, data: updated };
}

async function removeKitchen(userId, kitchenId) {
    if (!await deleteKitchen(userId, kitchenId)) {
        throw httpError(404, 'キッチンが見つかりません');
    }
    return { ok: true, data: { id: kitchenId } };
}

async function searchUsers(query) {
    const { q, limit } = v.parse(userSearchSchema, query ?? {});
    return { ok: true, data: await searchAccounts(q, limit) };
}

module.exports = {
    listMyKitchens,
    addKitchen,
    editKitchen,
    removeKitchen,
    searchUsers,
    getProfile,
    listConnections,
    updateProfile,
    followAccount,
    registerAccount,
    loginAccount,
    getAccountBySession,
    logoutAccount
};
