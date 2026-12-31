function escapeLike(value) {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

module.exports = { escapeLike };
