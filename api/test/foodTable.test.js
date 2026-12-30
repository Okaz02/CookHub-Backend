const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers');

const { parseAmountText } = loadModule('services/foodTable.js');

const LONGEST_BODY = 200_000;

function millisecondsFor(work) {
    const startedAt = performance.now();
    work();
    return performance.now() - startedAt;
}

test('長い空白をはさんだ分量でも、読み取りの時間は長さに比例する', () => {
    const spaces = ' '.repeat(LONGEST_BODY);
    for (const text of [`a${spaces}a`, `1${spaces}1`, `大さじ${spaces}a`]) {
        assert.ok(millisecondsFor(() => parseAmountText(text)) < 500, `${text.slice(0, 3).trim()} …`);
    }
});

test('分量の読み取り方は変わらない', () => {
    const expected = {
        '200g': { amount: 200, unit: 'g' },
        '200  g': { amount: 200, unit: 'g' },
        '大さじ1と1/2': { amount: 1.5, unit: '大さじ' },
        '大さじ  1': { amount: 1, unit: '大さじ' },
        '1/2個': { amount: 0.5, unit: '個' },
        '3': { amount: 3, unit: null },
        '1〜2個': { amount: null, unit: '1〜2個' },
        '1 〜個': { amount: 1, unit: '〜個' },
        '1〜個': { amount: null, unit: '1〜個' },
        '約 3 個': { amount: null, unit: '約 3 個' },
        '少々': { amount: null, unit: '少々' },
        '  ': { amount: null, unit: null }
    };
    for (const [text, parsed] of Object.entries(expected)) {
        assert.deepEqual(parseAmountText(text), parsed, text);
    }
});
