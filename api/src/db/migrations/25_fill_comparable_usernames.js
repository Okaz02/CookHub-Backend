require('dotenv').config({ path: require('path').join(__dirname, '../../../.env') });
const { pool } = require('../pool');
const { comparableUsername } = require('../../utils/comparableUsername');

const MAX_LENGTH = 255;

async function fillComparableUsernames() {
    const [accounts] = await pool.query('SELECT user_id, username, comparable_username FROM accounts ORDER BY user_id');
    const taken = new Set(accounts.map((account) => account.comparable_username).filter(Boolean));
    let filled = 0;
    let left = 0;
    for (const account of accounts.filter((candidate) => candidate.comparable_username === null)) {
        const comparable = comparableUsername(account.username);
        if (taken.has(comparable) || comparable.length > MAX_LENGTH) {
            left += 1;
            continue;
        }
        await pool.query('UPDATE accounts SET comparable_username = ?, updated_at = updated_at WHERE user_id = ?', [comparable, account.user_id]);
        taken.add(comparable);
        filled += 1;
    }
    console.log(`比べる形の名前を入れたアカウント: ${filled}件`);
    console.log(`ほかの人と重なるか長すぎるため、空のままにしたアカウント: ${left}件`);
}

fillComparableUsernames().finally(() => pool.end());
