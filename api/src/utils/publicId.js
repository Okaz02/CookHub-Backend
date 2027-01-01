const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const LENGTH = 12;

// Random, URL-safe id shown in place of the sequential recipe_id.
function generatePublicId() {
    return Array.from({ length: LENGTH }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
}

const PUBLIC_ID_PATTERN = /^[0-9A-Za-z]{12}$/;

module.exports = { generatePublicId, PUBLIC_ID_PATTERN };
