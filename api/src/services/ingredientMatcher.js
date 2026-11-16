// Finds the USDA food an ingredient name refers to, so its weight per volume is known.
// JMdict gives the name's English words; an English embedding model picks the closest food.
const foods = require('../data/fdc-foods.json');
const dictionary = require('../data/jmdict-nouns.json');

const EMBEDDING_MODEL = 'Xenova/bge-small-en-v1.5';
const MIN_SCORE = 0.83;
const BATCH_SIZE = 64;

let ready = null;

function dot(a, b) {
    return a.reduce((sum, x, k) => sum + x * b[k], 0);
}

async function load() {
    const { pipeline } = await import('@huggingface/transformers');
    const embedder = await pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8' });
    async function embed(texts) {
        const out = [];
        for (let i = 0; i < texts.length; i += BATCH_SIZE) {
            out.push(...(await embedder(texts.slice(i, i + BATCH_SIZE), { pooling: 'cls', normalize: true })).tolist());
        }
        return out;
    }
    return { embed, docs: await embed(foods.map((food) => food.name)) };
}

async function matchIngredient(name) {
    const words = dictionary[name] ?? [];
    if (words.length === 0) {
        return null;
    }
    ready ??= load();
    const { embed, docs } = await ready;
    const queries = await embed(words);
    const scores = docs.map((doc) => Math.max(...queries.map((query) => dot(doc, query))));
    const index = scores.indexOf(Math.max(...scores));
    if (scores[index] < MIN_SCORE) {
        return null;
    }
    const food = foods[index];
    return { fdc_id: food.fdc_id, grams_per_ml: food.grams_per_ml, score: scores[index] };
}

module.exports = { matchIngredient };
