function containsPattern(text) {
    const literalText = text.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`);
    return `%${literalText}%`;
}

module.exports = { containsPattern };
