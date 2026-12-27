const { type } = require('arktype');

// Number('') は 0 になるので、数値に読み替えるより先に通す
const trimToNull = (value) => {
    if (typeof value !== 'string') {
        return value;
    }

    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
};

// max は DB の列幅に合わせる（超えると Dolt が黙って切り捨てる）
const requiredText = (max) => {
    return type('string.trim').to(`1 <= string <= ${max}`);
};

const optionalText = (max) => {
    return type('string | null').pipe(trimToNull).to(`string <= ${max} | null`).default(null);
};

// TEXT 列の幅は文字数ではなくバイト数で決まる
const TEXT_COLUMN_BYTES = 65535;

const fitsTextColumn = (value, ctx) => {
    const bytes = Buffer.byteLength(value ?? '');
    return bytes <= TEXT_COLUMN_BYTES
        || ctx.reject({ expected: `at most ${TEXT_COLUMN_BYTES} bytes`, actual: `${bytes} bytes` });
};

const requiredLongText = () => {
    return type('string.trim').to('string >= 1').narrow(fitsTextColumn);
};

const optionalLongText = () => {
    return type('string | null').pipe(trimToNull).narrow(fitsTextColumn).default(null);
};

const optionalUrl = (max) => {
    return type('string | null')
        .pipe(trimToNull)
        .to(`string <= ${max} | null`)
        .narrow((value, ctx) => value === null || /^https?:\/\//i.test(value) || ctx.mustBe('an http(s) URL'))
        .default(null);
};

const toNumber = (value, ctx) => {
    if (typeof value !== 'string') {
        return value;
    }

    const number = Number(value);
    return Number.isNaN(number) ? ctx.error('a number') : number;
};

const optionalNumber = (max) => {
    return type('string | number | null')
        .pipe(trimToNull, toNumber)
        .to(`0 <= number <= ${max} | null`)
        .default(null);
};

// 更新時に残す既存行の ID。新しく足す行は null
const optionalId = () => {
    return type('string | number | null')
        .pipe(trimToNull, toNumber)
        .to('number.integer >= 1 | null')
        .default(null);
};

// 省略は現状維持、[] は全削除として db 層が扱う
const rows = (rowSchema) => {
    return rowSchema.array().optional();
};

const environmentSchema = type({
    id: optionalId(),
    key_name: requiredText(255),
    value: requiredText(255)
});

const ingredientSchema = type({
    id: optionalId(),
    name: requiredText(255),
    amount: optionalNumber(99999999.99), // DECIMAL(10, 2)
    unit: optionalText(50)
});

const stepSchema = type({
    id: optionalId(),
    body: requiredLongText(),
    image_url: optionalUrl(255)
});

// parent_recipe_id は service 層が :id から決める
const recipeSchema = type({
    title: requiredText(255),
    description: optionalLongText(),
    default_branch: requiredText(255).default('main'),
    thumbnail: optionalUrl(255),
    recipe_status: type.enumerated('public', 'private', 'public_draft', 'private_draft').default('public'),
    fork_type: type.enumerated('original', 'arrange', 'port').default('original'), // port = 別の環境・人数に作り直したもの
    environment: rows(environmentSchema),
    ingredients: rows(ingredientSchema),
    steps: rows(stepSchema),
    commit_message: optionalText(255)
});

// .default() はオブジェクトの項目にしか効かない
const forkTypeSchema = type('undefined').pipe(() => 'arrange').or(type.enumerated('arrange', 'port'));

const pullRequestSchema = type({
    title: requiredText(255),
    content: optionalLongText(),
    commit_message: optionalText(255)
});

const issueSchema = type({
    title: requiredText(255),
    content: optionalLongText(),
    commit_message: optionalText(255)
});

const commitMessageSchema = type({
    commit_message: optionalText(255)
});

const mergeSchema = commitMessageSchema.merge({
    expected_digest: type(/^[0-9a-f]{64}$/).or('null').default(null)
});

// :id は /pull-request 系だけプルリクエスト ID
const recipeParamsSchema = type({
    id: type('string | number').pipe(toNumber).to('number.integer >= 1')
});

const commitParamsSchema = recipeParamsSchema.merge({
    commitId: type(/^[0-9a-zA-Z]{1,64}$/)
});

module.exports = {
    recipeSchema,
    forkTypeSchema,
    pullRequestSchema,
    issueSchema,
    commitMessageSchema,
    mergeSchema,
    recipeParamsSchema,
    commitParamsSchema
};
