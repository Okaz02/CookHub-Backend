function httpError(status, message) {
    const err = new Error(message);
    err.status = status;
    err.isForPeople = true;
    return err;
}

function isDuplicateEntry(error) {
    return error.code === 'ER_DUP_ENTRY';
}

module.exports = { httpError, isDuplicateEntry };
