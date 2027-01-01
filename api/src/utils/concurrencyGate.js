const { httpError } = require('./httpError');

function concurrencyGate({ total, perKey, waitingPerKey }) {
    const runningByKey = new Map();
    const waiting = [];
    let running = 0;

    const canStart = (key) => running < total && (runningByKey.get(key) ?? 0) < perKey;

    function start(key) {
        running += 1;
        runningByKey.set(key, (runningByKey.get(key) ?? 0) + 1);
        let isReleased = false;
        return () => {
            if (isReleased) {
                return;
            }
            isReleased = true;
            running -= 1;
            const left = runningByKey.get(key) - 1;
            if (left > 0) {
                runningByKey.set(key, left);
            } else {
                runningByKey.delete(key);
            }
            const nextIndex = waiting.findIndex((entry) => canStart(entry.key));
            if (nextIndex === -1) {
                return;
            }
            const [next] = waiting.splice(nextIndex, 1);
            next.resolve(start(next.key));
        };
    }

    return async function enter(key) {
        if (canStart(key)) {
            return start(key);
        }
        if (waiting.filter((entry) => entry.key === key).length >= waitingPerKey) {
            throw httpError(429, '混み合っています。少し待ってからもう一度お試しください');
        }
        return new Promise((resolve) => { waiting.push({ key, resolve }); });
    };
}

module.exports = { concurrencyGate };
