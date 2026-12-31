const net = require('net');
const { ipv6Groups } = require('../utils/clientNetwork');
const jpNetworks = require('../data/jp-networks.json');

const hex = (number, digits) => Number(number).toString(16).padStart(digits, '0');

function sortedAddress(ip) {
    const ipv4 = ip.replace(/^::ffff:(?=\d+\.)/i, '');
    if (net.isIPv4(ipv4)) {
        return { networks: jpNetworks.ipv4, address: ipv4.split('.').map((byte) => hex(byte, 2)).join('') };
    }
    return { networks: jpNetworks.ipv6, address: ipv6Groups(ip).slice(0, 4).map((group) => group.padStart(4, '0')).join('') };
}

function prefectureOfNetwork(ip) {
    if (!net.isIP(ip ?? '')) {
        return null;
    }
    const { networks, address } = sortedAddress(ip);
    const nearest = networks.findLast(([firstAddress]) => firstAddress <= address);
    return nearest && address <= nearest[1] ? nearest[2] : null;
}

module.exports = { prefectureOfNetwork };
