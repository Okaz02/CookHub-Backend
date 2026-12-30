const { clientNetwork } = require('./clientNetwork');

const byAccount = (req) => `user:${req.account.user_id}`;
const byNetwork = (req) => `ip:${clientNetwork(req.ip)}`;
const byAccountOrNetwork = (req) => (req.account ? byAccount(req) : byNetwork(req));

module.exports = { byAccount, byNetwork, byAccountOrNetwork };
