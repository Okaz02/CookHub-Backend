const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers');

const { prefectureOfNetwork } = loadModule('services/prefectureOfNetwork.js');
const jpNetworks = loadModule('data/jp-networks.json');

const toIpv4 = (key) => key.match(/../g).map((byte) => parseInt(byte, 16)).join('.');
const toIpv6 = (key) => `${key.match(/..../g).join(':')}::1`;

test('範囲の最初と最後のアドレスから、その都道府県が分かる', () => {
    for (const prefecture of ['香川県', '北海道', '沖縄県']) {
        const [first, last] = jpNetworks.ipv4.find((network) => network[2] === prefecture);
        assert.deepEqual([first, last].map((key) => prefectureOfNetwork(toIpv4(key))), [prefecture, prefecture]);
        assert.equal(prefectureOfNetwork(`::ffff:${toIpv4(first)}`), prefecture);
        const [firstIpv6] = jpNetworks.ipv6.find((network) => network[2] === prefecture);
        assert.equal(prefectureOfNetwork(toIpv6(firstIpv6)), prefecture);
    }
});

test('国外・家庭内・場所の分からないアドレスでは、県を答えない', () => {
    for (const ip of ['8.8.8.8', '192.168.0.2', '127.0.0.1', '::1', '2001:db8::1', '133.92.0.1', '', undefined]) {
        assert.equal(prefectureOfNetwork(ip), null, String(ip));
    }
});
