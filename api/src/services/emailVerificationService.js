const v = require('valibot');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const accountDb = require('../db/accountDb');
const emailVerificationDb = require('../db/emailVerificationDb');
const { withTransaction } = require('../db/transaction');
const { sendMail } = require('../clients/mailer');
const { issueAccessToken, BCRYPT_ROUNDS } = require('./accountService');
const {
    registerSchema,
    registrationVerificationSchema,
    passwordResetRequestSchema,
    passwordResetSchema
} = require('../schemas/accountSchemas');
const { httpError, isDuplicateEntry } = require('../utils/httpError');

const CODE_TTL_MINUTES = 15;
const NAME_OR_EMAIL_TAKEN = 'そのユーザー名またはメールアドレスは既に使われています';
const WRONG_CODE = '確認コードが正しくないか、期限が切れています';

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const hashCode = (requestId, code) => sha256(`${requestId}:${code}`);

function createVerification() {
    const requestId = crypto.randomUUID();
    const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
    return { requestId, code, requestIdHash: sha256(requestId), codeHash: hashCode(requestId, code) };
}

async function requestRegistration(payload) {
    const { username, email, password } = v.parse(registerSchema, payload);
    if (await accountDb.isUsernameOrEmailTaken(username, email)) {
        throw httpError(409, NAME_OR_EMAIL_TAKEN);
    }
    const { requestId, code, requestIdHash, codeHash } = createVerification();
    await emailVerificationDb.insertPendingRegistration({
        registrationIdHash: requestIdHash,
        codeHash,
        username,
        email,
        passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
        ttlMinutes: CODE_TTL_MINUTES
    });
    await sendMail({
        to: email,
        subject: `CookHub の確認コード: ${code}`,
        text: [
            'CookHub に登録いただきありがとうございます。',
            `確認コード: ${code}`,
            `登録の画面にこのコードを入力してください。コードは${CODE_TTL_MINUTES}分間使えます。`,
            '心当たりがない場合は、このメールを無視してください。アカウントは作られません。'
        ].join('\n\n')
    });
    return { registration_id: requestId };
}

async function verifyRegistration(payload) {
    const { registration_id: registrationId, code } = v.parse(registrationVerificationSchema, payload);
    const registrationIdHash = sha256(registrationId);
    const pending = await emailVerificationDb.getPendingRegistration(registrationIdHash, hashCode(registrationId, code));
    if (!pending) {
        throw httpError(400, WRONG_CODE);
    }
    let account;
    try {
        account = await accountDb.createAccount(pending.username, pending.email, pending.password_hash);
    } catch (error) {
        if (isDuplicateEntry(error)) {
            throw httpError(409, NAME_OR_EMAIL_TAKEN);
        }
        throw error;
    }
    await emailVerificationDb.deletePendingRegistration(registrationIdHash);
    return { ...account, token: await issueAccessToken(account) };
}

async function sendPasswordResetCode(email, { requestIdHash, codeHash, code }) {
    const account = await accountDb.getLoginAccountByEmail(email);
    if (!account) {
        return;
    }
    await emailVerificationDb.replacePasswordReset({
        resetIdHash: requestIdHash,
        codeHash,
        userId: account.user_id,
        ttlMinutes: CODE_TTL_MINUTES
    });
    await sendMail({
        to: account.email,
        subject: `CookHub のパスワード再設定コード: ${code}`,
        text: [
            `${account.username} さんのパスワードを再設定します。`,
            `確認コード: ${code}`,
            `パスワード再設定の画面にこのコードを入力してください。コードは${CODE_TTL_MINUTES}分間使えます。`,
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
        const userId = await emailVerificationDb.takePasswordResetUserId(connection, sha256(resetId), hashCode(resetId, code));
        if (userId === null) {
            throw httpError(400, WRONG_CODE);
        }
        await accountDb.replacePassword(connection, userId, passwordHash);
    });
    return { ok: true };
}

module.exports = { requestRegistration, verifyRegistration, requestPasswordReset, resetPassword };
