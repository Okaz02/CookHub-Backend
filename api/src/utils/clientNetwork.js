const net = require('net');

function ipv6Groups(address) {
    const canonical = new URL(`http://[${address.replace(/%.*$/, '')}]`).hostname.slice(1, -1);
    const [head, tail = null] = canonical.split('::').map((part) => (part ? part.split(':') : []));
    return tail === null ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
}

function clientNetwork(ip) {
    const address = String(ip ?? '');
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) {
        return mapped[1];
    }
    return net.isIPv6(address) ? `${ipv6Groups(address).slice(0, 4).join(':')}::/64` : address;
}

module.exports = { clientNetwork, ipv6Groups };
