const net = require('node:net');
const { once } = require('node:events');
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers');

test('暗号化できないメールサーバーには、パスワードもメールも送らない', async (t) => {
    const received = [];
    const plainServer = net.createServer((socket) => {
        socket.write('220 plain\r\n');
        socket.on('data', (chunk) => {
            const command = chunk.toString();
            received.push(command.split(' ')[0].trim());
            socket.write(command.startsWith('EHLO') ? '250-plain\r\n250 AUTH PLAIN\r\n' : '502 not supported\r\n');
        });
    }).listen(0, '127.0.0.1');
    await once(plainServer, 'listening');
    t.after(() => plainServer.close());
    Object.assign(process.env, {
        SMTP_HOST: '127.0.0.1', SMTP_PORT: String(plainServer.address().port), SMTP_USER: 'cookhub', SMTP_PASSWORD: 'test-password', MAIL_FROM: 'no-reply@example.com'
    });

    const { sendMail } = loadModule('clients/mailer.js');
    await assert.rejects(sendMail({ to: 'cook@example.com', subject: '確認コード', text: '123456' }));
    assert.ok(received.includes('STARTTLS') && !received.includes('AUTH') && !received.includes('MAIL'), received.join());
});
