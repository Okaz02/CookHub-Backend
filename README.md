# cookhub

Dolt（MySQL互換のバージョン管理データベース）を基盤とした、レシピのバージョン管理サービス。
レシピ1件を git のリポジトリのように扱い、作成・編集・フォーク・プルリクエストの
たびに Dolt のコミットとして履歴が残る。扱う対象はどの層でも一貫して**レシピ**と呼び、
DBのテーブル名からAPIのパス・レスポンスのキー名まで `recipe` で統一している。

## 構成

```
cookhub/
├── docker-compose.yml   # Dolt / Adminer
├── dolt/data/           # Dolt のデータ (docker volume)
└── api/                 # Node.js (Express) API サーバー
    ├── server.js         # エントリポイント
    └── src/
        ├── app.js            # Express アプリ定義・エラーハンドラ
        ├── routes/           # HTTPルーティング
        ├── middleware/       # 認証・パラメータ検証・非同期ラッパー
        ├── schemas/          # ArkType による入力スキーマ（型・必須・上限の定義）
        ├── services/         # ビジネスロジック（権限判定・レスポンス整形）
        ├── clients/          # Dolt のバージョン管理操作
        └── db/               # Dolt への接続・クエリ・スキーマ定義
```

### レイヤーごとの役割と語彙

主役のエンティティは**レシピ**の1語で通す。DBの `recipes` / `recipe_id`、APIの
`/api/recipes`、コード上の `recipeDb` / `recipeService` / `toRecipe()` / `recipeId` まで
すべて同じ呼び方で、`repo` / `repository` という別名は使わない。
APIのレスポンスのキー名もDBの列名に合わせてあるので、service層がやる変換は
ネスト構造化（`owner`）・Boolean化・権限計算・派生値（`is_fork`）だけになる。

一方 `commit` / `fork` / `branch` / `pull request` / `permissions.push` / `permissions.pull` は
git の概念をそのまま借りた名前で、これは意図的に残している（レシピ管理をgitになぞらえる、
というサービスの設計そのものなので、言い換えるとかえって分かりにくくなる）。

| 層 | 責務 |
| --- | --- |
| `db/` | 生の永続化操作のみ。権限チェックもレスポンス整形もしない |
| `schemas/` | 受け付ける入力の型・必須・上限の定義。ArkType のスキーマだけを置く |
| `services/` | 権限判定、スキーマによる入力検証、DB行→APIレスポンスへの変換 |
| `routes/` | HTTPの入出力のみ。`req.account?.user_id` を service に渡すだけ |

service層の関数名は、内部で権限チェックを行うものだけ `Checked` を含む
（`getCheckedRecipeDetail` / `updateCheckedRecipe` など）。`require*`（`requireViewableRecipe`,
`requireAdministrableRecipe`）は「権限が無ければ例外を投げる」という意味で統一している。

### 選択肢が決まっている値

取りうる値があらかじめ決まっている列は、番号ではなくDBの `ENUM` で名前のまま持つ。
番号で持つと `fork_type = 2` が何を指すのか列を見ても分からず、範囲外の値もDBが
受け付けてしまうため。名前はDB・スキーマ・APIのレスポンスで共通で、層をまたいでも
読み替えない（レシピを1語で通すのと同じ方針）。

| 列 | 値 |
| --- | --- |
| `recipes.fork_type` | `original`（フォークではない）/ `arrange`（アレンジ）/ `port`（移植） |
| `recipe_pull_requests.status` | `open`（提案中）/ `merged`（取り込み済み）/ `closed`（見送り） |

レシピの公開状態は `recipe_status` の `ENUM` で持つ。値は `public` / `private` /
`public_draft` / `private_draft`。`private` と下書き（`*_draft`）は**メンバー**
（オーナーと `recipe_collaborators` の共同編集者）にだけ見える。単独の真偽値は `is_active` のような `is_` で始まる
`BOOLEAN` の列にする（`mysql2` の `typeCast` がこの名前を見て `true` / `false` に直す）。

### 入力の検証

外から来る値はすべて `api/src/schemas/` の ArkType スキーマを通してから処理に入る。スキーマは
DBの列定義（型・NOT NULL・`VARCHAR` の長さ）をそのまま写したもので、既定値の補完も兼ねる。
db層はこのスキーマを通った値しか受け取らないので、型の整形や既定値の補完をしない。

| 対象 | 検証する場所 |
| --- | --- |
| パスパラメータ | `middleware/validateParams.js`。検証後の `req.params.id` は数値になる |
| ボディ | service層（`recipeSchema` / `pullRequestSchema` など） |
| アクセストークン | `middleware/auth.js`。40文字の16進文字列でなければDBを引かずに `401` |

スキーマに合わない値は `400` になり、どの項目が駄目だったのかが `error` に入る。

```json
{ "error": "ingredients[0].amount must be a number (was \"abc\")" }
```

### インフラ (docker-compose.yml)

| サービス  | 役割                                  | 公開ポート |
| --------- | ------------------------------------- | ---------- |
| `dolt`    | Dolt SQL Server (MySQL互換, DB名 `cookhub`) | 3306       |
| `adminer` | DB管理用Web UI                        | 8084       |

`api/src/db/sql/` は `/docker-entrypoint-initdb.d` としてマウントされており、**初回起動時に
一度だけ**実行される。

| テーブル               | 役割                                                             |
| ---------------------- | ---------------------------------------------------------------- |
| `accounts`             | アカウント本体（ユーザー名・メールアドレス）                     |
| `auth_tokens`          | アクセストークン。SHA-256 ハッシュと有効期限を保存する（履歴対象外） |
| `recipes`              | レシピ本体（`title`, `recipe_status`, `parent_recipe_id` など） |
| `recipe_environment`   | 必須環境（調理器具・人数など）の key/value                       |
| `recipe_ingredients`   | 材料                                                             |
| `recipe_steps`         | 手順                                                             |
| `recipe_pull_requests` | プルリクエスト（`source_recipe_id` → `target_recipe_id`）        |
| `recipe_issues`        | レシピへの Issue（`status` は `open` / `closed`）                |
| `recipe_stars`         | いいね（`recipe_id` と `user_id` の組）。`stars_count` はここから数える |
| `recipe_collaborators` | 共同編集者（`recipe_id` と `user_id` の組）。オーナー本人は入れない |
| `account_credentials`  | パスワードの bcrypt ハッシュ（履歴対象外）                       |
| `rate_limit_hits`      | ログイン・登録の回数制限の記録（履歴対象外）                     |

「履歴対象外」のテーブルは `dolt_ignore` に登録してあり、`DOLT_COMMIT('-A')` でもコミットされない。
パスワードやトークンのハッシュを Dolt の履歴に永久に残さないための分離で、これらのテーブルは
外部キーを張らず、アプリ側で `user_id` をそろえる。

初期化スクリプトは外部キーの依存順に番号が振られており、上の表と同じ順で実行される。

```
00_reset_tables.sql                   既存テーブルを依存の逆順で落とす
01_init_accounts_table.sql            accounts
02_init_auth_tokens_table.sql         auth_tokens
03_init_recipes_table.sql             recipes
04_init_recipe_environment.sql        recipe_environment
05_init_recipe_ingredients.sql        recipe_ingredients
06_init_recipe_steps.sql              recipe_steps
07_init_recipe_pull_requests.sql      recipe_pull_requests
08_init_recipe_issues.sql             recipe_issues
09_init_recipe_stars.sql              recipe_stars
10_init_account_credentials.sql       account_credentials
11_init_rate_limit_hits.sql           rate_limit_hits
12_init_dolt_ignore.sql               履歴対象外のテーブルを dolt_ignore に登録する
13_init_recipe_collaborators.sql      recipe_collaborators
99_dolt_commit.sql                    初期スキーマを Dolt にコミットする
```

`api/src/db/migrations/` は初回起動時には実行されない、手で流すためのスクリプト置き場。
既にデータが入っているDBを作り直さずに移行するときだけ、番号順に流す。

| ファイル | 内容 |
| --- | --- |
| `01_rename_repos_information_to_recipes.sql` | `recipes` テーブルの旧名 `repos_information` からの改名 |
| `02_trim_existing_text_values.sql` | 既存データの前後の空白を除去（`01` のあとに流す） |
| `03_empty_text_to_null.sql` | 空文字で入っていた「値なし」を `NULL` にそろえる（`02` のあとに流す） |
| `04_fork_type_and_pr_status_to_enum.sql` | `recipes.fork_type` と `recipe_pull_requests.status` を番号から `ENUM` に変更 |
| `05_recipe_status_to_enum.sql` | `recipes.is_private` と `recipes.is_draft` を `recipe_status` の `ENUM` に統合 |
| `06_recreate_recipe_issues.sql` | `recipe_issues` を正しい定義で作り直す（行が無い前提） |
| `07_pull_request_close_and_stars.sql` | プルリクエストの `closed`・`closed_at` を追加、`recipe_stars` を作成し `recipes.stars_count` を削除、`parent_recipe_id` に索引を追加 |
| `08_move_secrets_out_of_history.sql` | パスワードハッシュを `account_credentials` に、トークンを `auth_tokens` に移して履歴対象外にする。既存のトークンはすべて無効になる |
| `09_clear_invalid_image_urls.sql` | `http(s)` 以外の `thumbnail` / `image_url` を `NULL` にする |
| `10_add_recipe_collaborators.sql` | 共同編集者の `recipe_collaborators` を作成する |

`08` を流しても、それ以前のコミットに残っているパスワードハッシュとトークンのハッシュは消えない。
過去の履歴からも消したい場合は、DBを作り直して（`dolt/data` を消して初期化スクリプトから起動し直す）
データを入れ直すこと。トークンは `08` で全件無効になるので、過去のハッシュが漏れても使えない。

Dolt のイメージには `mysql` クライアントが入っていないので、コンテナ内の `dolt` CLI に
標準入力から流し込む。

```bash
for f in api/src/db/migrations/*.sql; do
  podman exec -i -w /var/lib/dolt dolt dolt sql < "$f"
done
```

流したあとはAPIサーバーの再起動が要る。起動中のプロセスは改名前のコードを読み込んだ
ままなので、SQLを流しただけでは新しいテーブル名を見に行かない。

### Dolt のバージョン管理

書き込みのあとに `CALL DOLT_COMMIT` を実行し、データの変更履歴を Dolt のコミットとして残す。
コミットの author には操作したユーザーの username / email が入る。履歴は SQL から参照できる。

```sql
SELECT commit_hash, author, message FROM dolt_log ORDER BY commit_order DESC;
SELECT * FROM dolt_status;        -- 未コミットの変更
SELECT * FROM dolt_diff('HEAD~1', 'HEAD', 'recipes');
```

コミットが不要な場合は `api/.env` で `DOLT_AUTO_COMMIT=false` にする。コミットに失敗しても
APIのレスポンスは成功のまま（`commit` が `null` になる）、エラーはログにのみ出力する。

## セットアップ

### 1. インフラの起動

プロジェクト直下に `.env` を用意する。

```env
DOLT_ROOT_PASSWORD=xxxxx     # Dolt の root ユーザー (コンテナ内からのみ接続可)
COOKHUB_DB_PASSWORD=xxxxx    # API が使う cookhub ユーザーのパスワード
```

```bash
docker compose up -d
```

### 2. APIサーバーの起動

`api/.env` を用意する。

```env
DOLT_HOST=127.0.0.1
DOLT_PORT=3306
DOLT_USER=cookhub
DOLT_PASSWORD=xxxxx          # COOKHUB_DB_PASSWORD と同じ値
DOLT_DATABASE=cookhub
DOLT_AUTO_COMMIT=true        # 書き込みのたびにDoltコミットを作る
PORT=3001                    # 任意 (デフォルト: 3001)
CORS_ORIGINS=https://cookhub.example.com   # Web版を使うなら必須。カンマ区切り。未指定なら全オリジン許可（Cookieは送られない）
TRUST_PROXY=1                # 任意。リバースプロキシ配下なら段数を指定（ログイン回数制限が実際のIPで効くようにする）
TOKEN_TTL_DAYS=30            # 任意。トークンの有効期限（日）
COOKIE_SECURE=true           # 任意。http で開発するときだけ false
COOKIE_SAMESITE=lax          # 任意。strict / lax / none。Web版とAPIが別サイトなら none
```

```bash
cd api
npm install
npm start
npm test                     # DBを使わない自動テスト（node:test）
```

## 認証

`register` / `login` で発行されたトークンを `Authorization` ヘッダーに載せる。

```
Authorization: Bearer <token>
```

Web版は XSS でトークンを盗まれないよう、トークンを JavaScript から読めない Cookie で扱う。
`register` / `login` に `X-CookHub-Client: web` ヘッダーを付けると、トークンはボディに入らず
`cookhub_session`（`HttpOnly` / `Secure` / `SameSite`、`Path=/api`）として返る。
Cookie で認証するリクエストには毎回 `X-CookHub-Client: web` が必要で、無ければ `403` になる
（他サイトからはこのヘッダーを付けたリクエストを CORS の許可無しに送れないため、CSRF を防げる）。

アクセストークンは40文字の16進文字列で、有効期限は `TOKEN_TTL_DAYS`（既定30日）。DBには
SHA-256 ハッシュしか保存しないため、発行時のレスポンス以外で値を確認することはできない。
ログインのたびに新しいトークンが発行され、`POST /api/accounts/logout` でそのトークンを
無効にできる（Cookie も消える）。期限切れのトークンは次のログイン時に削除する。
`last_used_at` は書き込みを減らすため1時間に1回だけ更新する。

`register` / `login` には回数制限があり、超えると `429`（`Retry-After` ヘッダー付き）を返す。

| エンドポイント | 制限 |
| --- | --- |
| `login` | 15分あたり、IPごと・ユーザー名ごとにそれぞれ10回 |
| `register` | 15分あたり、IPごとに5回 |

制限の記録は `rate_limit_hits` テーブルに持つので、APIを複数台で動かしても合算して数える。
キーは SHA-256 でハッシュ化して保存し、期限切れの行は窓の長さごとに削除する。

`500` のレスポンスの `error` は固定の文言で、内部のエラー内容はサーバーのログにだけ出す。

エンドポイントは認証の要否で3種類に分かれる。

| 種別 | 挙動 |
| --- | --- |
| 必須 | トークンが無い／無効なら `401` を返し、処理に入らない |
| 任意 | トークンがあれば閲覧者として扱う。無ければ未ログイン扱いで続行する（トークンを渡したのに無効な場合は `401`） |
| 不要 | `register` / `login` のみ |

## API一覧

「ボディ」の **必須** は送らないとエラーになるもの、**任意** は送っても送らなくてもよいもの、
**なし** は送っても一切読まれないもの。

| メソッド | パス | 認証 | ボディ | 概要 |
| --- | --- | --- | --- | --- |
| POST | `/api/accounts/register` | 不要 | 必須 `username` `email` `password` | アカウント作成 + トークン発行 |
| POST | `/api/accounts/login` | 不要 | 必須 `username` `password` | ログイン + トークン発行 |
| GET | `/api/accounts/session` | 必須 | なし | ログイン状態の確認 |
| POST | `/api/accounts/logout` | 必須 | なし | 使っているトークンを無効にする |
| POST | `/api/recipes` | 必須 | 必須 `title` | レシピ作成 |
| GET | `/api/recipes/mine` | 必須 | なし | 自分のレシピ一覧 |
| GET | `/api/recipes/shared` | 必須 | なし | 共同編集者として招待されているレシピ一覧 |
| GET | `/api/recipes/trend` | 任意 | なし | 公開レシピ一覧 |
| GET | `/api/recipes/pull-requests/mine` | 必須 | なし | 自分が送ったプルリクエスト一覧 |
| GET | `/api/recipes/:id` | 任意 | なし | レシピ詳細 |
| GET | `/api/recipes/:id/commits` | 任意 | なし | 変更履歴の一覧 |
| GET | `/api/recipes/:id/commits/:commitId` | 任意 | なし | 変更履歴1件の詳細（その時点のレシピを含む） |
| POST | `/api/recipes/:id/commits/:commitId/restore` | 必須 | 任意 `commit_message` のみ | その時点の内容に戻す（メンバーのみ） |
| GET | `/api/recipes/:id/family` | 任意 | なし | 派生ツリー（家系図） |
| POST | `/api/recipes/:id/star` | 必須 | なし | いいね |
| DELETE | `/api/recipes/:id/star` | 必須 | なし | いいねの取り消し |
| POST | `/api/recipes/:id/fork` | 必須 | 任意（全項目） | レシピを複製（アレンジ / 移植） |
| PATCH | `/api/recipes/:id` | 必須 | 任意（送った項目だけ更新） | レシピ編集（メンバーのみ。`recipe_status` の変更はオーナーのみ） |
| DELETE | `/api/recipes/:id` | 必須 | なし | レシピ削除（オーナーのみ） |
| GET | `/api/recipes/:id/collaborators` | 任意 | なし | オーナーと共同編集者の一覧（メンバーのみ） |
| POST | `/api/recipes/:id/collaborators` | 必須 | 必須 `username` | 共同編集者を追加（オーナーのみ） |
| DELETE | `/api/recipes/:id/collaborators/:userId` | 必須 | なし | 共同編集者を外す（オーナー、または本人が抜ける） |
| GET | `/api/recipes/:id/pull-requests` | 任意 | なし | そのレシピに届いたプルリクエスト一覧 |
| POST | `/api/recipes/:id/pull-request/create` | 必須 | 必須 `title` | プルリクエスト作成（`:id` = 自分のフォーク） |
| GET | `/api/recipes/:id/pull-request` | 任意 | なし | プルリクエスト詳細と Before/After（`:id` = **プルリクエストのID**） |
| POST | `/api/recipes/:id/pull-request/merge` | 必須 | 任意 `commit_message` のみ | プルリクエストのマージ（`:id` = **プルリクエストのID**） |
| POST | `/api/recipes/:id/pull-request/close` | 必須 | 任意 `commit_message` のみ | プルリクエストを見送る（`:id` = **プルリクエストのID**） |
| POST | `/api/recipes/:id/issue/create` | 必須 | 必須 `title` | Issue 作成 |

`Content-Type: application/json` を付けてボディを送る場合、JSONとして壊れていると
`400` になる（ボディを送らないときはヘッダーごと省略してよい）。

`:id` は数値でなければ `400` を返す。`:commitId` は Dolt のコミットハッシュなので数値ではなく、
英数字以外が混ざっていれば `400`、形は正しいが存在しなければ `404` になる。

## API仕様

### POST /api/accounts/register

必要なもの: **ボディのみ**。トークンは要らない。

```json
{ "username": "string", "email": "string", "password": "string" }
```

`username` は255文字までで `<` `>` と制御文字は使えない（Dolt コミットの author に入るため）。
`email` はメールアドレスの形式で255文字まで、`password` は8〜72文字
（bcrypt が73文字目以降を見ないため、黙って切り捨てずに弾く）。

- `201`: 作成されたアカウント情報 + `token`
- `400`: 必須項目不足・形式違い
- `409`: username/email が既に使われている

### POST /api/accounts/login

必要なもの: **ボディのみ**。トークンは要らない。

```json
{ "username": "string", "password": "string" }
```

- `200`: アカウント情報 + `token`
- `400`: 必須項目不足
- `401`: 認証失敗（トークンの形式が違う場合もここに含む）

### GET /api/accounts/session

必要なもの: **トークンのみ**。ボディは読まれない。

- `200`: アカウント情報
- `401`: トークンが未指定または無効

### POST /api/recipes

必要なもの: **トークン**（作成者になる）＋ **ボディ**。
ボディの必須項目は `title` だけで、他はすべて任意。

```json
{
  "title": "肉じゃが",
  "description": "定番の肉じゃが",
  "recipe_status": "public",
  "thumbnail": "https://example.com/a.png",
  "environment": [{ "key_name": "人数", "value": "2人分" }],
  "ingredients": [{ "name": "じゃがいも", "amount": 3, "unit": "個" }],
  "steps": [{ "body": "じゃがいもを切る", "image_url": null }],
  "commit_message": "任意。省略時は「レシピ作成: <title>」"
}
```

`recipe_status` は `public` / `private` / `public_draft` / `private_draft` のいずれか、
`ingredients[].amount` は数値（`"3"` のような数字の文字列も
受け付ける）。「少々」のように数量が無い材料は `amount` / `unit` を省略するか `null` にする。
`thumbnail` / `steps[].image_url` は `http://` か `https://` で始まるURLのみ。
文字列の長さはDBの列に合わせて、`title` / `thumbnail` / `key_name` / `value` / 材料名が255文字、
`unit` が50文字まで。`commit_message` は送るなら空文字以外。
`fork_type` は送っても無視され、常に `original` で作られる（`arrange` / `port` はフォークでのみ付く）。

- `201`: `{ "ok": true, "commit": "<コミットハッシュ>", "data": {...} }`
- `400`: `title` が無い / 型・長さがスキーマに合わない
- `401`: トークンが未指定または無効
- `409`: 同じ名前のレシピを既に持っている

### GET /api/recipes/mine

必要なもの: **トークンのみ**（そのトークンの持ち主のレシピを返す）。ボディは読まれない。

- `200`: `{ "ok": true, "data": [...] }` — 自分のレシピを作成日時の新しい順に返す（非公開も含む）。
  共同編集者として招待されたレシピは含まない（`GET /api/recipes/shared` で取る）

### GET /api/recipes/shared

必要なもの: **トークンのみ**。ボディは読まれない。

- `200`: `{ "ok": true, "data": [...] }` — 共同編集者になっているレシピを更新日時の新しい順に返す
  （メンバーのみ・下書きも含む。各レシピの `permissions` は `admin: false, push: true`）

### GET /api/recipes/trend

必要なもの: **なし**。トークンは任意で、付けると自分のレシピの
`permissions.admin` が `true` になる（返る件数は変わらない）。

- `200`: `{ "ok": true, "data": [...] }` — 公開レシピを作成日時の新しい順に最大100件取得し、
  `stars_count`（いいねの数）の降順に並べ替えたもの

```json
{
  "id": 1,
  "title": "肉じゃが",
  "description": "定番の肉じゃが",
  "owner": { "user_id": 1, "username": "tanaka" },
  "recipe_status": "public",
  "thumbnail": null,
  "permissions": { "admin": false, "push": false, "pull": true },
  "default_branch": "main",
  "is_fork": false,
  "fork_type": "original",
  "parent_recipe_id": null,
  "stars_count": 0,
  "created_at": "2026-09-13T06:33:10.000Z",
  "updated_at": "2026-09-13T06:33:10.000Z"
}
```

キー名はDBの列名と同じで、`is_fork`（`parent_recipe_id` があるか）と
`stars_count`（`recipe_stars` の行数）だけが計算した値。
「tanaka/肉じゃが」のような表示名を出したい場合は `owner.username` と `title` から
クライアント側で組み立てる。

`permissions` は閲覧者から見た権限で、`admin`（オーナーか。削除・公開範囲の変更・メンバー管理ができる）、
`push`（メンバー＝オーナーか共同編集者か。書き換えてよいか）、`pull`（公開レシピか、メンバー。
中身を見てよいか）を持つ。

### GET /api/recipes/:id

必要なもの: 公開レシピなら**なし**。非公開・下書きのレシピはメンバー（オーナーか共同編集者）の
トークンが要る（無いと `403`）。

- `200`: レシピ詳細。一覧の形に加えて `environment` / `ingredients` / `steps` と、
  直近のコミット `latest_commit`、閲覧者がいいね済みかどうかの `starred` が入る
- `400`: `:id` が数値でない
- `403`: 非公開・下書きのレシピで、メンバーではない
- `404`: レシピが無い

### GET /api/recipes/:id/commits

必要なもの: `GET /api/recipes/:id` と同じ。

- `200`: そのレシピに触れたコミットを新しい順に最大100件。材料や手順だけの変更も含む
- `400` / `403` / `404`: 上と同じ

コミット1件はこの形。`GET /api/recipes/:id` の `latest_commit` も同じ。
日時のキーはレシピ本体の `created_at` ではなく `date`。

```json
{
  "sha": "vs1l2rrki3msk3vcbgn5pmcltab7kc7i",
  "message": "レシピ更新: 肉じゃが",
  "author": { "username": "tanaka", "email": "tanaka@example.com" },
  "date": "2026-09-17T10:41:58.000Z"
}
```

### GET /api/recipes/:id/commits/:commitId

必要なもの: `GET /api/recipes/:id` と同じ。`:commitId` は `GET /api/recipes/:id/commits` の `sha`。

- `200`: コミット1件の詳細。`changes` にそのコミットで変わった内容が
  `info` / `environment` / `ingredients` / `steps` ごとに入り、各行は `diff_type`
  （`added` / `modified` / `removed`）と変更前 `from_*` / 変更後 `to_*` の値を持つ。
  `snapshot` にはそのコミット時点のレシピ（`title` / `description` / `thumbnail` /
  `recipe_status` / `environment` / `ingredients` / `steps`）が入る（その時点でレシピが無ければ `null`）
- `403`: 非公開・下書きのレシピで、メンバーではない
- `404`: レシピまたはコミットが無い（そのレシピに触れていないコミットも `404`）

### POST /api/recipes/:id/commits/:commitId/restore

必要なもの: **メンバー（オーナーか共同編集者）のトークン**。ボディは**任意**で、読まれるのは `commit_message` だけ。

そのコミット時点の `title` / `description` / `thumbnail` / `environment` / `ingredients` / `steps` で
レシピを上書きする。公開状態（`recipe_status`）は今のまま変えない。戻した操作も新しいコミットとして残る。

- `200`: 戻したあとのレシピ
- `403`: メンバーではない
- `404`: レシピ・コミットが無い、またはその時点にレシピが存在しない
- `409`: その時点のタイトルと同じ名前のレシピを既に持っている

### GET /api/recipes/:id/family

必要なもの: `GET /api/recipes/:id` と同じ。

`:id` から `parent_recipe_id` を根までさかのぼり、根から下の派生をすべて集めて返す。

```json
{
  "ok": true,
  "data": {
    "current_id": 3,
    "nodes": [
      { "id": 1, "title": "肉じゃが", "...": "一覧と同じ形", "environment": [{ "key_name": "人数", "value": "2人分" }], "tree_parent_id": null }
    ]
  }
}
```

一度に返すのは最大2000件で、超えた場合は `truncated` が `true` になる。
閲覧者が見られないレシピ（他人の非公開・下書き）は `nodes` に入らない。`tree_parent_id` は
見えている中で一番近い祖先の ID で、間の非公開レシピは飛ばしてつなぐ。

### POST /api/recipes/:id/star / DELETE /api/recipes/:id/star

必要なもの: **トークンのみ**。閲覧できるレシピならだれでもいいねできる。

- `200`: `{ "ok": true, "commit": "...", "data": { "starred": true, "stars_count": 3 } }`
- `403` / `404`: `GET /api/recipes/:id` と同じ

### POST /api/recipes/:id/fork

必要なもの: **トークン**（複製したレシピのオーナーになる）。ボディは**任意**で丸ごと省略できる。
`:id` は**複製したい元レシピ**のID。材料・手順・必須環境は
元レシピをそのまま引き継ぎ、渡した項目だけが上書きされる。

```json
{
  "fork_type": "arrange",
  "title": "肉じゃが（砂糖ひかえめ）",
  "ingredients": [{ "name": "砂糖", "amount": 10, "unit": "g" }]
}
```

`fork_type` は `"arrange"` = アレンジ（デフォルト）、`"port"` = 移植（別の環境・人数に作り直したもの）。
元レシピは `parent_recipe_id` に残るので、あとから派生をたどれる。`title` を送らなければ
元レシピと同じ名前になる。

- `201`: 複製されたレシピ。`is_fork: true` と派生元の `parent_recipe_id` が入る
- `400`: `fork_type` が `"arrange"` / `"port"` 以外
- `401`: トークンが未指定または無効
- `403`: 非公開・下書きのレシピで、メンバーではない
- `404`: 元レシピが無い
- `409`: 同じ名前のレシピを既に持っている（`title` を指定して複製する）

### PATCH /api/recipes/:id

必要なもの: **メンバー（オーナーか共同編集者）のトークン**（それ以外は `403`）＋ **ボディ**。
共同編集者は `recipe_status` を今と違う値にできない（`403`）。同じ値を送るのは構わない。
ボディは `POST /api/recipes` と同じ形だが、**送られてきた項目だけ**が書き換わり、
省略した項目は現状維持になる（`title` も省略できる）。
`environment` / `ingredients` / `steps` は**配列を渡したときだけ**丸ごと差し替えられる
（省略すれば現状維持、`[]` を渡せば全削除）。

子テーブルの各行には `GET /api/recipes/:id` で返る `id` を付けて送れる。付けた行は
その既存行の書き換えになり、付けなかった行は**配列の並び順**で既存行に当てはめられる
（余った既存行は削除、足りないぶんは追加）。どちらの送り方でも、中身が変わっていない
行は変更履歴の差分に出てこない。行の並べ替えだけをした場合は、動いた行が
`modified` として差分に並ぶ。

- `200`: 更新後のレシピ
- `400`: 型・長さがスキーマに合わない / `:id` が数値でない
- `403`: メンバーではない / 共同編集者が `recipe_status` を変えようとした
- `404`: レシピが無い
- `409`: 同じ名前のレシピを既に持っている

### DELETE /api/recipes/:id

必要なもの: **オーナーのトークンのみ**（他人のレシピは `403`）。ボディは読まれない。
材料・手順・必須環境・共同編集者・そのレシピが関わるプルリクエストも一緒に削除される。

- `200`: `{ "ok": true, "commit": "...", "data": { "id": 1 } }`
- `403`: 自分のレシピではない
- `404`: レシピが無い

### GET /api/recipes/:id/collaborators

必要なもの: **メンバー（オーナーか共同編集者）のトークン**。公開レシピでも、誰と共有しているかは
メンバー以外には見せない。

- `200`: `{ "ok": true, "data": { "owner": { "user_id": 1, "username": "tanaka" }, "collaborators": [{ "user_id": 2, "username": "sato", "created_at": "..." }] } }`
- `403`: メンバーではない
- `404`: レシピが無い

### POST /api/recipes/:id/collaborators

必要なもの: **オーナーのトークン** ＋ **ボディ** `{ "username": "sato" }`。
追加された人はそのレシピを閲覧・編集できるようになる（`private` や下書きでも見える）。

- `201`: 追加した共同編集者 `{ "user_id", "username", "created_at" }`
- `400`: `username` が無い / オーナー本人を指定した
- `403`: 自分のレシピではない
- `404`: レシピ、またはそのユーザー名のアカウントが無い
- `409`: 既に共同編集者になっている

### DELETE /api/recipes/:id/collaborators/:userId

必要なもの: **オーナーのトークン**（誰でも外せる）か、**`:userId` 本人のトークン**（自分で抜ける）。

- `200`: `{ "ok": true, "commit": "...", "data": { "user_id": 2 } }`
- `403`: メンバーではない / 共同編集者が他のメンバーを外そうとした
- `404`: レシピが無い / その人は共同編集者ではない

### POST /api/recipes/:id/pull-request/create

`:id` は**自分のフォーク**（提案元）のレシピID。取り込み先はそのフォーク元
（`parent_recipe_id`）が自動的に使われるので、ボディで指定する必要は無い。
フォークではないレシピを指定すると `400` になる。

必要なもの: **トークン**（`:id` のフォークのオーナーであること。他人のレシピを指定すると `403`）
＋ **ボディ**。`title` のみ必須項目で、`content` は説明文、`commit_message` の省略時は
`プルリクエスト作成: <title>`。

```json
{
  "title": "砂糖を減らしたい",
  "content": "10g だと甘すぎたので 5g にしました"
}
```

- `201`: 作成されたプルリクエスト。**この `data.id` がマージに使うID**

```json
{
  "ok": true,
  "commit": "vs1l2rrki3msk3vcbgn5pmcltab7kc7i",
  "data": {
    "id": 7,
    "target_recipe_id": 1,
    "source_recipe_id": 2,
    "user_id": 5,
    "title": "砂糖を減らしたい",
    "content": "10g だと甘すぎたので 5g にしました",
    "status": "open",
    "merged_commit_hash": null,
    "created_at": "2026-09-17T10:41:58.000Z",
    "updated_at": "2026-09-17T10:41:58.000Z",
    "merged_at": null,
    "closed_at": null,
    "proposer": { "user_id": 5, "username": "c" },
    "source_title": "肉じゃが",
    "target_title": "肉じゃが"
  }
}
```

プルリクエストを返すAPIはすべてこの形。`source_title` / `target_title` は、閲覧者が
そのレシピを見られない場合（他人の非公開・下書きで、取り込み先のオーナーや提案者でもない）は `null` になる。

- `400`: `title` が無い / フォーク元が無いレシピを指定した / `:id` が数値でない
- `401`: トークンが未指定または無効
- `403`: 指定したレシピが自分のものではない
- `404`: レシピが無い

### POST /api/recipes/:id/pull-request/merge

`:id` は**プルリクエストのID**（レシピIDではない）。`GET /api/recipes/:id/pull-requests` や
`pull-request/create` のレスポンスの `id` を使う。

マージできるのは**取り込み先（フォーク元）のオーナー**だけ。提案したユーザー自身は
マージできない（`403`）。

必要なもの: **取り込み先レシピのオーナーのトークンのみ**。ボディは**任意**で、
読まれるのは `commit_message`（省略時は `プルリクエストをマージ: <PRのtitle>`）と `expected_digest`。

`expected_digest` には `GET /api/recipes/:id/pull-request` の `after_digest` を渡す。確認してから
マージするまでの間に提案元の内容が変わっていると `409` になり、確認していない内容が取り込まれるのを防ぐ。
内容の取り込みと `status` の更新は1つのトランザクションで行う。

提案元レシピの**説明・必須環境・材料・手順**が取り込み先に丸ごと書き写される
（取り込み先の既存の材料・手順は置き換えられる）。タイトル・公開設定・サムネイルなど
取り込み先自身の属性は変わらない。提案元のレシピはそのまま残る。

- `200`: マージ後のプルリクエスト。`status` が `"merged"`、`merged_at` と
  `merged_commit_hash` が埋まる
- `400`: `:id` が数値でない
- `401`: トークンが未指定または無効
- `403`: 取り込み先のオーナーではない（提案者自身がマージしようとした場合を含む）
- `404`: プルリクエストが無い
- `409`: 既にマージ済み・見送り済み

### GET /api/recipes/:id/pull-requests

`:id` は**取り込み先のレシピID**。そのレシピに届いたプルリクエストを新しい順に返す。

必要なもの: `GET /api/recipes/:id` と同じ。

### GET /api/recipes/pull-requests/mine

必要なもの: **トークンのみ**。自分が作ったプルリクエストを新しい順に返す。

### GET /api/recipes/:id/pull-request

`:id` は**プルリクエストのID**。プルリクエストの形に加えて、取り込み先の今の内容 `before`、
提案元の今の内容 `after`（どちらも `title` / `description` / `thumbnail` / `recipe_status` /
`environment` / `ingredients` / `steps`）、マージ時に照合する `after_digest`、閲覧者ができる操作 `permissions`
（`merge`: 取り込み先のオーナーで提案中、`close`: 取り込み先のオーナーか提案者で提案中）が入る。

必要なもの: 取り込み先のオーナーか提案者のトークン。それ以外は両方のレシピが閲覧できるときだけ見られる。

- `403`: 閲覧できない
- `404`: プルリクエストが無い

### POST /api/recipes/:id/pull-request/close

`:id` は**プルリクエストのID**。取り込まずに見送る。`status` が `"closed"` になり `closed_at` が埋まる。

必要なもの: **取り込み先のオーナーか提案者のトークン**。ボディは**任意**で、読まれるのは
`commit_message` だけ（省略時は `プルリクエストを見送り: <PRのtitle>`）。

- `200`: 見送ったプルリクエスト
- `403`: 取り込み先のオーナーでも提案者でもない
- `404`: プルリクエストが無い
- `409`: 既にマージ済み・見送り済み

### POST /api/recipes/:id/issue/create

`:id` はIssue を立てるレシピのID。閲覧できるレシピなら誰でも立てられる。

必要なもの: **トークン** ＋ **ボディ**。`title` のみ必須項目で、`content` は説明文、
`commit_message` の省略時は `Issue 作成: <title>`。`status` は常に `open` で作られる。

```json
{
  "title": "塩の量が書いてない",
  "content": "手順 2 で入れる塩の量を教えてください"
}
```

- `201`: 作成された Issue

```json
{
  "ok": true,
  "commit": "vs1l2rrki3msk3vcbgn5pmcltab7kc7i",
  "data": {
    "id": 1,
    "recipe_id": 1,
    "user_id": 5,
    "title": "塩の量が書いてない",
    "content": "手順 2 で入れる塩の量を教えてください",
    "status": "open",
    "created_at": "2026-09-23T10:41:58.000Z",
    "updated_at": "2026-09-23T10:41:58.000Z",
    "closed_at": null
  }
}
```

- `400`: `title` が無い / `:id` が数値でない
- `401`: トークンが未指定または無効
- `403`: 他人の非公開・下書きのレシピを指定した
- `404`: レシピが無い
