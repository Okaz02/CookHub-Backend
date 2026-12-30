const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers');

const { clientNetwork } = loadModule('utils/clientNetwork.js');

test('IPv6 は /64 ごと、IPv4 は1つずつにまとめる', () => {
    const networks = {
        '2001:db8:1:2:3:4:5:6': '2001:db8:1:2::/64',
        '2001:DB8:1:2::9': '2001:db8:1:2::/64',
        '2001:db8:1:3::9': '2001:db8:1:3::/64',
        '2001:db8::1': '2001:db8:0:0::/64',
        'fe80::1%eth0': 'fe80:0:0:0::/64',
        '::1': '0:0:0:0::/64',
        '::ffff:192.0.2.1': '192.0.2.1',
        '192.0.2.1': '192.0.2.1'
    };
    for (const [ip, network] of Object.entries(networks)) {
        assert.equal(clientNetwork(ip), network, ip);
    }
    assert.equal(clientNetwork(undefined), '');
});
