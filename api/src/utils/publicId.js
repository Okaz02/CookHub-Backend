const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const LENGTH = 12;
// Largest multiple of the alphabet size below 256, so every character is equally likely.
const LIMIT = 256 - (256 % ALPHABET.length);

// Random, URL-safe id shown in place of the sequential recipe_id.
function generatePublicId() {
    let id = '';
    while (id.length < LENGTH) {
        for (const byte of crypto.randomBytes(LENGTH * 2)) {
            if (byte < LIMIT && id.length < LENGTH) {
                id += ALPHABET[byte % ALPHABET.length];
            }
        }
    }
    return id;
}

const PUBLIC_ID_PATTERN = /^[0-9A-Za-z]{12}$/;

module.exports = { generatePublicId, PUBLIC_ID_PATTERN };
