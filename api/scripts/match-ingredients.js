// Prints the seed rows for src/db/sql/05_init_ingredients.sql: node scripts/match-ingredients.js > rows.sql
const { matchIngredient } = require('../src/services/ingredientMatcher');

const COMMON_NAMES = [
    '水', '酒', '料理酒', '酢', '米酢', '牛乳', '豆乳', '生クリーム', 'ヨーグルト', 'ケチャップ', 'だし汁',
    '醤油', 'しょうゆ', '濃口醤油', '薄口醤油', 'みりん', '味噌', 'みそ', '塩', 'ウスターソース', 'オイスターソース',
    'はちみつ', '蜂蜜', 'メープルシロップ', '砂糖', '上白糖', '三温糖', 'グラニュー糖', '粉砂糖', '黒砂糖', 'きび砂糖',
    '小麦粉', '薄力粉', '強力粉', '片栗粉', 'コーンスターチ', 'ベーキングパウダー', '重曹', 'パン粉', '白ごま', '黒ごま', 'きな粉',
    'サラダ油', '油', 'ごま油', 'オリーブオイル', 'バター', 'マーガリン', 'ラード', 'マヨネーズ', '粉チーズ', 'ココアパウダー',
    'カレー粉', 'こしょう', '黒こしょう', 'シナモン', '米', 'もち米', 'オートミール', 'レーズン', 'ワイン', '白ワイン', '赤ワイン',
    'ビール', 'ジャム', 'レモン汁', '練乳', 'ゼラチン', 'ピーナッツバター', 'トマトピューレ', 'ココナッツミルク', 'アーモンド', 'くるみ'
];

(async () => {
    const rows = [];
    for (const name of COMMON_NAMES) {
        const match = await matchIngredient(name);
        if (match) rows.push(`('${name}', ${match.fdc_id}, ${match.grams_per_ml})`);
    }
    console.log(`INSERT INTO ingredients (name, fdc_id, grams_per_ml) VALUES\n    ${rows.join(',\n    ')};`);
})();
