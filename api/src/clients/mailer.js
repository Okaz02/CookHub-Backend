const nodemailer = require('nodemailer');
const config = require('../config');
const { httpError } = require('../utils/httpError');

const transport = config.mail && nodemailer.createTransport(config.mail.smtp);

async function sendMail({ to, subject, text }) {
    if (!transport) {
        throw httpError(503, 'メールを送る設定がされていません');
    }
    await transport.sendMail({ from: config.mail.from, to, subject, text });
}

module.exports = { sendMail };
