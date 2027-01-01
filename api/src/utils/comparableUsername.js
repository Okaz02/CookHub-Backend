function comparableUsername(username) {
    return username.normalize('NFKC').toUpperCase().toLowerCase();
}

module.exports = { comparableUsername };
