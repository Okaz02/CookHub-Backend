# cookhub

Dolt（MySQL互換のバージョン管理データベース）を基盤とした、レシピのバージョン管理サービス。
レシピ1件を git のリポジトリのように扱い、作成・編集・フォーク・提案（プルリクエスト）の取り込みの
たびに、レシピの中身が Dolt のコミットとして履歴に残る。扱う対象はどの層でも一貫して**レシピ**と呼び、
DBのテーブル名からAPIのパス・レスポンスのキー名まで `recipe` で統一している。

## 構成

```
cookhub/
├── docker-compose.yml   # Dolt / Adminer
├── dolt/data/           # Dolt のデータ (docker volume)
└── api/                 # Node.js (Express) API サーバー
    ├── server.js         # エントリポイント（起動時に残った merge-* ブランチの掃除・バケット準備）
    ├── openapi.yaml      # API の仕様（テストでレスポンスと照らし合わせる）
    ├── test/             # node:test の自動テスト（integration/ は実際の Dolt に対して動かす）
    └── src/
        ├── app.js            # Express アプリ定義・エラーハンドラ
        ├── config.js         # 環境変数の読み込み
        ├── routes/           # HTTPルーティング
        ├── middleware/       # 認証・回数制限・パラメータ検証
        ├── schemas/          # Valibot による入力スキーマ（型・必須・上限の定義）
        ├── services/         # ビジネスロジック（権限判定・レスポンス整形）
        ├── clients/          # Dolt のコミット操作（doltClient）・画像の保存先（objectStorage）
        └── db/               # Dolt への接続・クエリ・スキーマ定義
```

### レイヤーごとの役割と語彙

主役のエンティティは**レシピ**の1語で通す。DBの `recipes` / `recipe_id`、APIの
`/api/recipes`、コード上の `recipeDb` / `recipeService` / `toRecipe()` / `recipeId` まで
すべて同じ呼び方で、`repo` / `repository` という別名は使わない。
APIのレスポンスのキー名もDBの列名に合わせてあるので、service層がやる変換は
ネスト構造化（`owner`）・権限計算・派生値（`is_fork` / `variant`）だけになる。

一方 `commit` / `fork` / `branch` / `pull request` / `permissions.push` / `permissions.pull` は
git の概念をそのまま借りた名前で、これは意図的に残している（レシピ管理をgitになぞらえる、
というサービスの設計そのものなので、言い換えるとかえって分かりにくくなる）。

| 層 | 責務 |
| --- | --- |
| `db/` | 生の永続化操作のみ。権限チェックもレスポンス整形もしない。`recipeContentDb.js` がバージョン管理するレシピの中身、`recipeDb.js` がそれ以外（レシピの登録・メンバー・いいね・提案・コメント）を扱う |
| `schemas/` | 受け付ける入力の型・必須・上限の定義。Valibot のスキーマだけを置く |
| `services/` | 権限判定、スキーマによる入力検証、DB行→APIレスポンスへの変換 |
| `routes/` | HTTPの入出力のみ。`req.account?.user_id` を service に渡すだけ |

service層の関数名は、内部で権限チェックを行うものだけ `Checked` を含む
（`getCheckedRecipeDetail` / `updateCheckedRecipe` など）。`require*`（`requireViewable` /
`requireEditable` / `requireAdmin`）は「権限が無ければ例外を投げる」という意味で統一している。

### 選択肢が決まっている値

取りうる値があらかじめ決まっている列は、番号ではなくDBの `ENUM` で名前のまま持つ。
名前はDB・スキーマ・APIのレスポンスで共通で、層をまたいでも読み替えない。

| 列 | 値 |
| --- | --- |
| `recipes.visibility` | `public`（公開）/ `private`（非公開） |
| `recipe_pull_requests.status` | `open`（提案中）/ `merged`（取り込み済み）/ `closed`（見送り） |
| `recipe_issues.status` | `open` / `closed` |
| `recipe_tools.kind` | `tool`（器具）。`heat` は器具にまとめる前に保存された版にだけ残る |
| `recipe_events.kind` | `create`（作成）/ `arrange`（アレンジ）/ `update`（編集）/ `restore`（復元）/ `merge`（提案の取り込み） |
| `recipe_ingredients.unit` | `api/src/data/units.json` の単位（`g` / `kg` / `大さじ` / `小さじ` / `カップ` / `mL` / `L` / `合` / `個` / `本` / `枚` などの数え方 / `つまみ` / `少々` / `適量` / `適宜`）か `NULL`。`ml` や `cc` は `mL` に読み替える。`少々` / `適量` / `適宜` の `amount` は `NULL` |

`private` のレシピは**メンバー**（オーナーと `recipe_collaborators` の共同編集者）にだけ見える。
下書きの状態は無い。単独の真偽値は `is_active` のような `is_` で始まる `BOOLEAN` の列にする
（`mysql2` の `typeCast` が `TINYINT(1)` を `true` / `false` に直す）。

### 入力の検証

外から来る値はすべて `api/src/schemas/` の Valibot スキーマを通してから処理に入る。スキーマは
DBの列定義（型・NOT NULL・`VARCHAR` の長さ）をそのまま写したもので、既定値の補完も兼ねる。
db層はこのスキーマを通った値しか受け取らないので、型の整形や既定値の補完をしない。

| 対象 | 検証する場所 |
| --- | --- |
| パスパラメータ | `middleware/validateParams.js`。検証後の `req.params.id` は数値になる |
| クエリ・ボディ | service層（`createRecipeSchema` / `searchQuerySchema` / `pullRequestSchema` など） |
| アクセストークン | `middleware/auth.js`。40文字の16進文字列でなければDBを引かずに `401` |

エラーの `error` はそのまま画面に出せる日本語にする。スキーマに合わない値は `400` になり、
`error` は決まった文言、どの項目が駄目だったのかは `issues` に入る。

```json
{ "error": "送った内容に誤りがあります", "issues": "ingredients.0.amount: Invalid type: Expected number but received \"abc\"" }
```

### インフラ (docker-compose.yml)

| サービス  | 役割                                  | 公開ポート |
| --------- | ------------------------------------- | ---------- |
| `dolt`    | Dolt SQL Server (MySQL互換, DB名 `cookhub`) | 3306       |
| `adminer` | DB管理用Web UI                        | 8084       |

画像の保存先（S3互換のオブジェクトストレージ。RustFS など）は compose に含まれていないので、
画像アップロードを使う場合は別に用意して `S3_*` の環境変数で指定する。

`api/src/db/sql/` は `/docker-entrypoint-initdb.d` としてマウントされており、**初回起動時に
一度だけ**ファイル名の順に実行される。

```
00_reset_tables.sql           既存テーブルを落とす
01_init_accounts.sql          accounts / account_credentials / pending_registrations / password_resets / auth_tokens / account_follows / account_kitchens / rate_limit_hits / uploads
02_init_recipes.sql           recipes / recipe_collaborators / recipe_stars / recipe_views / local_recipes / recipe_pull_requests / recipe_events / recipe_commits / recipe_issues /
                              recipe_pull_request_comments
03_init_recipe_contents.sql   recipe_contents / recipe_tools / recipe_ingredients / recipe_steps（履歴対象）
04_init_setup_tags.sql        setup_tags（器具名の候補）
98_init_dolt_ignore.sql       履歴対象外のテーブルを dolt_ignore に登録する
99_dolt_commit.sql            初期スキーマを Dolt にコミットする
```

#### 履歴対象のテーブル（レシピの中身）

Dolt のコミットに入るのは、この4つのテーブルだけ。

| テーブル | 役割 |
| --- | --- |
| `recipe_contents` | `title` / `description` / `thumbnail` / `servings`（人数。整数） |
| `recipe_tools` | そのレシピに必要な器具（`recipe_id` / `kind` / `name` の組が主キー）。熱源（IH・ガスなど）も名前はそのままで器具として扱う。`kind` は常に `tool`（`heat` は以前の版にだけ残り、読み出すときは器具として扱う） |
| `recipe_ingredients` | 材料（`line_id` / `sort_order` / `name` / `amount` / `unit`） |
| `recipe_steps` | 手順（`line_id` / `sort_order` / `body` / `image_url`） |

材料・手順の各行の主キーは `(recipe_id, line_id)` で、`line_id` は UUID。フォークは元レシピの
`line_id` をそのまま引き継ぐので、提案を取り込むときに「元レシピのどの行に当たる変更か」を
行単位で突き合わせられる。

#### 履歴対象外のテーブル

残りのテーブルはすべて `dolt_ignore` に登録してあり、`DOLT_COMMIT('-A')` でもコミットされない。
いいね・メンバーの追加・提案の作成や見送り・コメント・アカウント登録などはコミットを作らない。

| テーブル | 役割 |
| --- | --- |
| `accounts` | アカウント本体（ユーザー名・メールアドレス・`avatar_url`） |
| `account_credentials` | パスワードの bcrypt ハッシュ |
| `pending_registrations` | メールアドレスの確認が済んでいない登録（ID と確認コードはハッシュで持つ）。確認が済むと `accounts` に移る |
| `password_resets` | パスワード再設定の確認コード（ID とコードはハッシュで持つ）。1人1件 |
| `auth_tokens` | アクセストークンの SHA-256 ハッシュと有効期限 |
| `account_follows` | フォロー関係（`follower_id` と `followee_id` の組） |
| `account_kitchens` | ユーザーが登録した「マイキッチン」（名前・人数・器具）。検索の絞り込みに使う |
| `setup_tags` | これまでに使われた器具名。検索と入力の候補に使う |
| `rate_limit_hits` | 回数制限の記録（1回の操作が1行） |
| `uploads` | アップロードした画像の記録（保存先のキー・送った人・大きさ）。1人あたりの合計の上限に使う |
| `recipes` | レシピの登録簿（`owner_id` / `parent_recipe_id` / `visibility` / `base_commit`） |
| `recipe_collaborators` | 共同編集者（`recipe_id` と `user_id` の組）。オーナー本人は入れない |
| `recipe_stars` | いいね。`stars_count` はここから数える |
| `recipe_views` | ログイン中の人がレシピを最後に開いた日時（1人1レシピにつき1行）。「アレンジしよう」で昔見たレシピを出すのに使う |
| `local_recipes` | 郷土料理として登録したレシピと、その都道府県・出典のページ |
| `recipe_pull_requests` | 提案（`source_recipe_id` → `target_recipe_id`） |
| `recipe_issues` | レシピへの Issue の記録。作るAPIはもう無く、以前の行だけが残る |
| `recipe_pull_request_comments` | 提案へのコメント |
| `recipe_events` | レシピの変更の記録（`recipe_id` / `actor_id` / `kind` / `message` / `feed_note` / `commit_hash`）。フォローのフィード・`changes_count` / `last_change`・「活発なレシピ」の集計に使う |
| `recipe_commits` | レシピごとのコミットの一覧（`recipe_id` / `commit_hash` / `author_id`）。変更履歴と作者の表示に使う |

`recipes.base_commit` は、フォークが最後に元レシピと一致していたコミット（フォークした時点、
または最後に提案が取り込まれた時点）。提案の差分はここを起点に計算する。
どのテーブルにも外部キーは張らず、アプリ側で `user_id` / `recipe_id` をそろえる。

#### 旧スキーマからの移行

スキーマは以前の版と互換性が無い。既存のDBは `docker compose down -v`（または `dolt/data` の削除）で
作り直し、初期化スクリプトから起動し直すこと。`api/src/db/migrations/` の 01〜19 は
以前のスキーマ向けのもので、今のスキーマへの移行には使えない。20 以降は、19 までのスキーマの DB を
今のスキーマにするためのもので、API を止め、バックアップを取ってから番号順に1回ずつ流す。
`.js` のものは、API と同じ環境変数を付けて `node` で動かす。26 は保存済みの外部の画像の URL を空にするもので、
先に `--count` を付けて動かすと、何も変えずに場所ごとの件数だけを出す。

### Dolt のバージョン管理

レシピの中身を書き換える操作（作成・編集・復元・フォーク・削除）は、書き込みと同じ SQL
トランザクションの中で `CALL DOLT_COMMIT('-A', '--skip-empty', ...)` を実行する。Dolt は
そのセッションの変更だけをコミットするので、同時に来たリクエストの変更が別のリクエストの
コミットに混ざることはない。同じレシピへの編集・復元・削除・取り込み・見送りは、レシピごとのロック（`GET_LOCK`）で
1つずつ順番に行う（10秒待っても空かなければ `409`。順番待ちが20件を超えると `429`）。ほかの書き込みとぶつかって Dolt に断られたときは、
トランザクションごと最大8回までやり直す。

作成・アレンジ・編集・復元・取り込みでは、`recipe_events` にも1行書く。`DOLT_COMMIT` はトランザクションを終わらせるので、
これはすぐあとの別のトランザクションになる（あいだでプロセスが落ちると、中身は残り、この行とフォークの `base_commit` が欠ける）
（`message` はコミットメッセージ、`commit_hash` はできたコミット、`feed_note` はフィードで
イベントの下に出す一言。書かれたメッセージ、取り込んだ提案、アレンジ元のどれかで、自動のメッセージなら NULL）。中身が変わらずコミットができなかった
編集・復元では書かない。削除ではそのレシピの行を消す。

コミットの author は `user-<user_id> <user-<user_id>@users.cookhub.local>` で、ユーザー名とメールアドレスは入れない。
画面に出す作者は `recipe_commits.author_id` のアカウントから引く。
履歴は SQL から参照できる。

```sql
SELECT commit_hash, committer, message FROM dolt_log ORDER BY commit_order DESC;
SELECT * FROM dolt_status;        -- 未コミットの変更
SELECT * FROM dolt_diff('HEAD~1', 'HEAD', 'recipe_ingredients');
```

コミットが不要な場合は `api/.env` で `DOLT_AUTO_COMMIT=false` にする（レスポンスの `commit` が `null` になる）。
ただし提案の取り込みはコミットを前提にしているので、この設定では使えない。

#### 提案の取り込み（マージ）

1. 両方のレシピをロックし、フォークの直近のコミットが `expected_head` と同じことを確かめる。
   `DOLT_DIFF(base_commit, expected_head, ...)` で、フォークが `base_commit` 以降に変えた行を Dolt に計算させる
   （タイトルはフォーク自身の名前なので対象外）。変更は `base_commit` の時点の元レシピの行に対するものに直す。
   元レシピに無い行は、中身ごとの追加として扱う。元レシピから消えた行の場所が変わっただけなら、変更に入れない
2. その変更を元レシピの今の中身に当てる。同じ行の同じ列を両方が違う値に変えていれば衝突とみなし、何も書かずに `409` を返す。
   行の順番は数字としては突き合わせない（上に1行足すだけで、後ろの行の数字がすべて変わるため）。フォークが足した行と動かした行は、
   フォークで前にある行のうしろに入れ、ほかの行は元レシピの順のままにする
3. 一時ブランチ `merge-<時刻>-pr-<ID>-<乱数>` を切り、できあがった中身を、提案者を author としてコミットする
4. main で `DOLT_MERGE('--no-ff', '--no-commit')` を実行し、同じトランザクションで提案を `merged` にできた場合だけ
   `DOLT_COMMIT` で取り込んだ人が author のマージコミットを作る（同時に見送られていたらロールバックし、レシピは変わらない）

一時ブランチは成否にかかわらず削除する。プロセスが途中で落ちて残った `merge-*` ブランチは、
10分たっていれば APIサーバーの起動時に削除する（新しいものは、ほかのプロセスが取り込んでいる途中かもしれない）。取り込みが済むとフォークの `base_commit` はマージコミットに進み、
次の提案にはそれ以降の変更だけが載る。取り込みは1人1件ずつ、全体で同時に4件まで行う（残りは順番を待つ）。

## セットアップ

### 1. インフラの起動

プロジェクト直下に `.env` を用意する。

```env
DOLT_ROOT_PASSWORD=xxxxx     # Dolt の root ユーザー (コンテナ内からのみ接続可)
DOLT_PASSWORD=xxxxx          # API が使う cookhub ユーザーのパスワード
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
DOLT_PASSWORD=xxxxx          # プロジェクト直下の .env の DOLT_PASSWORD と同じ値
DOLT_DATABASE=cookhub
DOLT_AUTO_COMMIT=true        # レシピの中身を書き換えるたびにDoltコミットを作る
DOLT_COMMIT_AUTHOR="cookhub-api <api@cookhub.local>"   # 任意。利用者の操作でないコミットの作者 (デフォルト: 左の値)
PORT=3001                    # 任意 (デフォルト: 3001)
HOST=127.0.0.1               # 任意。待ち受けるアドレス。未指定なら全アドレス。同じマシンのリバースプロキシだけから受けるなら 127.0.0.1（コンテナで動かすときは書かない）
CORS_ORIGINS=https://cookhub.example.com   # Web版を使うなら必須。カンマ区切り。未指定なら全オリジン許可（Cookieは送られない）
TRUST_PROXY=loopback         # リバースプロキシ配下なら必須。プロキシのアドレスか範囲（10.0.0.0/8 など）。無いと全員が1つのIPとして回数制限にかかる。
                             # 段数（1 など）でも書けるが、API に直接つなげる場合は X-Forwarded-For を偽れるので、アドレスで書く
RATE_LIMIT_DISABLED=false    # 任意。true で回数制限を止める。自動テスト用なので、本番では書かない
TOKEN_TTL_DAYS=30            # 任意。トークンの有効期限（日）
COOKIE_SECURE=true           # 任意。http で開発するときだけ false
COOKIE_SAMESITE=lax          # 任意。strict / lax / none。Web版とAPIが別サイトなら none

# 画像アップロード（S3互換ストレージ）。ENDPOINT / BUCKET / ACCESS_KEY / SECRET_KEY が
# そろっていないとアップロードは 503 になる
S3_ENDPOINT=http://127.0.0.1:9000
S3_BUCKET=cookhub-images
S3_ACCESS_KEY=xxxxx
S3_SECRET_KEY=xxxxx
S3_REGION=us-east-1          # 任意 (デフォルト: us-east-1)
S3_PUBLIC_URL=https://img.example.com   # 任意。返すURLの先頭。デフォルトは <S3_ENDPOINT>/<S3_BUCKET>
S3_CREATE_BUCKET=true        # 任意。起動時にバケットが無ければ作り、公開読み取りのポリシーを付ける
UPLOAD_MAX_BYTES=5242880     # 任意。画像1枚の上限（バイト。デフォルト 5MB）
UPLOAD_ACCOUNT_BYTES=2147483648   # 任意。1人が保存できる画像の合計（バイト。デフォルト 2GB）

# 確認コードのメール（SMTP）。SMTP_HOST と MAIL_FROM がそろっていないと、登録は 503 になり、
# パスワード再設定のメールは送られない
SMTP_HOST=smtp.example.com
SMTP_PORT=587                # 任意 (デフォルト: 587)。465 なら最初から TLS でつなぐ
SMTP_USER=xxxxx              # 任意。認証の要らないサーバーなら書かない。書いたときは、TLS でつなげないサーバーには送らない
SMTP_PASSWORD=xxxxx
MAIL_FROM="CookHub <no-reply@example.com>"
```

```bash
cd api
npm install
npm start
npm run lint                 # 条件分岐の入れ子と、ループの中の await を見つける（ESLint）
npm test                     # DBを使わない自動テスト（node:test）
```

郷土料理を登録する（登録済みのものは飛ばすので、何度動かしてもよい）。

```bash
node scripts/import-local-recipes.js
```

Dolt のデータ層（マージ・衝突・コミットの分離）の結合テストは、実際の Dolt サーバーに対して動かす。
`cookhub_test_<時刻>` というDBを作って終わったら消すので、DBを作成できるユーザーで接続する。

```bash
DOLT_INTEGRATION=1 DOLT_HOST=127.0.0.1 DOLT_PORT=3306 DOLT_USER=xxxxx DOLT_PASSWORD=xxxxx npm test
```

## アレンジしよう（ホーム）

`GET /api/recipes/home` の `arrange_suggestions` は、次のものをまとめてランダムな順に返す。開くたびに変わる。

| `reason` | 内容 | 件数 |
| --- | --- | --- |
| `seen_long_ago` | 30日より前に見たきりのレシピ（ログイン中だけ）。自分のアレンジも含む | 3件まで |
| `nearby` | 接続元の IP から分かる都道府県の郷土料理 | 3件まで |
| `nationwide` | 全国の郷土料理。県が分からないときは、すべてここから出す | `nearby` と合わせて6件 |

すでにアレンジしたレシピには、いちばん新しい自分のアレンジが `latest_arrangement` に入る。
IP アドレスは都道府県を引くのに使うだけで、保存も外部への送信もしない。リバースプロキシ配下では `TRUST_PROXY` が要る。

| データ | 出典 | 作り直し方 |
| --- | --- | --- |
| `api/src/data/local-recipes.json` | 農林水産省「うちの郷土料理」（公共データ利用規約 第1.0版）。写真と、提供元が本や冊子のレシピは、第三者に権利があるので入れない | `scripts/build-local-recipes.py` |
| `api/src/data/jp-networks.json` | [DB-IP](https://db-ip.com) の IP to City Lite（CC BY 4.0）。`nearby` を出す画面には DB-IP.com へのリンクが要る。日本の IPv4 の半分近くが集まっている `千代田区` は、住んでいる場所の手がかりにならないので入れない | `scripts/build-jp-networks.py` |

## 認証

`register/verify` / `login` で発行されたトークンを `Authorization` ヘッダーに載せる。

```
Authorization: Bearer <token>
```

Web版は XSS でトークンを盗まれないよう、トークンを JavaScript から読めない Cookie で扱う。
`register/verify` / `login` に `X-CookHub-Client: web` ヘッダーを付けると、トークンはボディに入らず
`cookhub_session`（`HttpOnly` / `Secure` / `SameSite`、`Path=/api`）として返る。
Cookie で認証するリクエストには毎回 `X-CookHub-Client: web` が必要で、無ければ `403` になる
（他サイトからはこのヘッダーを付けたリクエストを CORS の許可無しに送れないため、CSRF を防げる）。

アクセストークンは40文字の16進文字列で、有効期限は `TOKEN_TTL_DAYS`（既定30日）。DBには
SHA-256 ハッシュしか保存しないため、発行時のレスポンス以外で値を確認することはできない。
ログインのたびに新しいトークンが発行され、`POST /api/accounts/logout` でそのトークンを
無効にできる（Cookie も消える）。期限切れのトークンは次のログイン時に削除する。
`last_used_at` は書き込みを減らすため1時間に1回だけ更新する。

一部のエンドポイントには回数制限があり、超えると `429`（`Retry-After` ヘッダー付き）を返す。

| エンドポイント | 制限 |
| --- | --- |
| `login` | 15分あたり、IPごとに10回。ほかに、ユーザー名ごとに失敗100回 |
| `register` | 15分あたり、IPごとに5回。ほかに、1時間あたり、メールアドレスごとに5回 |
| `password-reset` | 15分あたり、IPごとに5回。ほかに、1日あたり、メールアドレスごとに10回 |
| `register/verify`・`password-reset/confirm` | 15分あたり、IPごとに合わせて30回。ほかに、1時間あたり、1つの確認コードにつき5回 |
| `uploads/images` | 1時間あたり、ユーザーごとに100回 |
| レシピの保存・フォーク・復元・削除・提案の取り込み | 1時間あたり、ユーザーごとに合わせて300回 |
| 提案・コメントの作成、共同編集者の追加 | 1時間あたり、ユーザーごとに合わせて120回 |
| いいね・提案の見送り・共同編集者の権限変更と削除 | 1時間あたり、ユーザーごとに合わせて600回 |
| プロフィール・マイキッチン・フォローの変更 | 1時間あたり、ユーザーごとに合わせて600回 |
| レシピの詳細・家系図・履歴・提案・共同編集者の読み取り | 1分あたり、合わせて60回（ログイン中はユーザーごと、未ログインはIPごと） |
| `recipes/search` | 1分あたり60回（ログイン中はユーザーごと、未ログインはIPごと） |
| `recipes/setup-tags`・`recipes/ingredients` | 1分あたり、合わせて120回（ログイン中はユーザーごと、未ログインはIPごと） |
| `users?q=` | 1分あたり120回（ログイン中はユーザーごと、未ログインはIPごと） |
| ホーム・自分のレシピの一覧、`recipes/:id/edit` | 1分あたり、合わせて60回（ログイン中はユーザーごと、未ログインはIPごと） |
| `users/me`・`users/me/kitchens`・`users/:username` 以下の読み取り | 1分あたり、合わせて60回（ログイン中はユーザーごと、未ログインはIPごと） |
| `accounts/session` | 1分あたり、ユーザーごとに60回 |

IPv6 は /64 を1つのIPとして数える。

件数と大きさにも上限がある。

| 対象 | 上限 |
| --- | --- |
| 1つのレシピの材料・手順 | それぞれ200行（取り込みで超えるときは `409`） |
| 1つのレシピの器具 | 30個（取り込みで超えるときは `409`） |
| 1人のレシピ | 1000件（超えると `409`） |
| 1つのレシピの共同編集者 | 100人（超えると `409`） |
| 1つのフォークから同時に出せる提案 | 1件（超えると `409`） |
| 1人のマイキッチン | 100件（超えると `409`） |
| 1人の画像の合計 | `UPLOAD_ACCOUNT_BYTES`（超えると `409`） |
| 同時に受け取る画像 | 1人4枚、全体で40枚。残りは順番を待ち、1人の待ちが40枚を超えると `429` |
| ホームの人気・活発の一覧 | 1人のレシピは3件まで |
| 一度に返す一覧の件数 | 30件。続きは[一覧の続き](#一覧の続き)のとおり。提案のコメントは新しい200件 |
| 一覧で返す長い文 | `description` と提案の `content` は先頭の200文字。全部は詳細で返す |

制限の記録は `rate_limit_hits` テーブルに持つので、APIを複数台で動かしても合算して数える。
キーは SHA-256 でハッシュ化して保存し、期限切れの行は窓の長さごとに削除する。

`500` のレスポンスの `error` は固定の文言で、内部のエラー内容はサーバーのログにだけ出す。

`SIGTERM` を受けると新しい接続を断り、受け付け中の要求に答え終えてから、データベースとの接続を閉じて止まる。

エンドポイントは認証の要否で3種類に分かれる。

| 種別 | 挙動 |
| --- | --- |
| 必須 | トークンが無い／無効なら `401` を返し、処理に入らない（レシピや提案があるかどうかも調べない） |
| 任意 | トークンがあれば閲覧者として扱う。無ければ未ログイン扱いで続行する（トークンを渡したのに無効な場合は `401`） |
| 不要 | `register` / `register/verify` / `login` / `password-reset` / `password-reset/confirm` のみ |

## API一覧

「ボディ」の **必須** は送らないとエラーになるもの、**任意** は送っても送らなくてもよいもの、
**なし** は送っても一切読まれないもの。

| メソッド | パス | 認証 | ボディ | 概要 |
| --- | --- | --- | --- | --- |
| POST | `/api/accounts/register` | 不要 | 必須 `username` `email` `password` | 登録の受け付け + 確認コードのメール |
| POST | `/api/accounts/register/verify` | 不要 | 必須 `registration_id` `code` | アカウント作成 + トークン発行 |
| POST | `/api/accounts/password-reset` | 不要 | 必須 `email` | パスワード再設定の確認コードのメール |
| POST | `/api/accounts/password-reset/confirm` | 不要 | 必須 `reset_id` `code` `password` | パスワードの再設定 |
| POST | `/api/accounts/login` | 不要 | 必須 `username` `password` | ログイン + トークン発行 |
| GET | `/api/accounts/session` | 必須 | なし | ログイン状態の確認 |
| POST | `/api/accounts/logout` | 必須 | なし | 使っているトークンを無効にする |
| GET | `/api/users/me` | 必須 | なし | 自分のプロフィール・レシピ・提案 |
| PATCH | `/api/users/me` | 必須 | 任意 `avatar_url` `bio` | アイコン画像と自己紹介の変更 |
| GET | `/api/users?q=&limit=` | 任意 | なし | ユーザー名で検索（大文字と小文字は区別しない） |
| GET | `/api/users/me/kitchens` | 必須 | なし | 自分のマイキッチン一覧 |
| POST | `/api/users/me/kitchens` | 必須 | 必須 `name` | マイキッチンを登録 |
| PUT | `/api/users/me/kitchens/:kitchenId` | 必須 | 必須 `name` | マイキッチンを更新 |
| DELETE | `/api/users/me/kitchens/:kitchenId` | 必須 | なし | マイキッチンを削除 |
| GET | `/api/users/:username?list=&offset=&limit=` | 任意 | なし | プロフィール・集計値・レシピ |
| GET | `/api/users/:username/recipes?sort=&offset=&limit=` | 任意 | なし | そのユーザーのレシピ一覧 |
| GET | `/api/users/:username/followers?offset=&limit=` | 任意 | なし | フォロワーの一覧 |
| GET | `/api/users/:username/following?offset=&limit=` | 任意 | なし | フォロー中のユーザーの一覧 |
| POST | `/api/users/:username/follow` | 必須 | なし | フォロー |
| DELETE | `/api/users/:username/follow` | 必須 | なし | フォロー解除 |
| POST | `/api/uploads/images` | 必須 | 必須 画像のバイナリ | 画像アップロード（URLを返す） |
| PUT | `/api/recipes` | 必須 | `GET /api/recipes/:id/edit` と同じ形（`id` が null なら作成。`commit_message` は必須） | レシピの保存。`id` が無ければ作成、あれば更新（更新は編集できるメンバーのみ。`visibility` の変更はオーナーのみ） |
| GET | `/api/recipes/home?list=&offset=&limit=` | 任意 | なし | ホーム（フィード・活発なレシピ・人気のレシピ） |
| GET | `/api/recipes/search?q=&tools=&tool=&servings=&offset=&limit=` | 任意 | なし | レシピ検索（キーワード・器具・人数）。キーワードの大文字と小文字は区別しない |
| GET | `/api/recipes/setup-tags?q=&limit=` | 任意 | なし | 器具名の候補 |
| GET | `/api/recipes/ingredients?q=` | 任意 | なし | 材料名が食品の辞書にあるか |
| GET | `/api/recipes/mine?list=&offset=&limit=` | 必須 | なし | 自分のレシピ（公開・非公開・共有されたもの） |
| GET | `/api/recipes/:id?list=&offset=&limit=` | 任意 | なし | レシピ詳細 |
| GET | `/api/recipes/:id/edit` | 必須 | なし | 編集フォームの形のレシピ（分量は `"200g"` のような1つの文字列。`visibility` はオーナー以外には null） |
| DELETE | `/api/recipes/:id` | 必須 | なし | レシピ削除（オーナーのみ） |
| GET | `/api/recipes/:id/commits?offset=&limit=` | 任意 | なし | 変更履歴の一覧 |
| GET | `/api/recipes/:id/commits/:commitId` | 任意 | なし | 変更履歴1件の詳細（その時点のレシピを含む） |
| POST | `/api/recipes/:id/commits/:commitId/restore` | 必須 | 任意 `commit_message` のみ | その時点の内容に戻す（編集できるメンバーのみ） |
| GET | `/api/recipes/:id/family` | 任意 | なし | 派生ツリー（家系図） |
| POST | `/api/recipes/:id/star` | 必須 | なし | いいね |
| DELETE | `/api/recipes/:id/star` | 必須 | なし | いいねの取り消し |
| GET | `/api/recipes/:id/collaborators` | 任意 | なし | オーナーと共同編集者の一覧（メンバーのみ） |
| POST | `/api/recipes/:id/collaborators` | 必須 | 必須 `username` `role` | 共同編集者を追加（オーナーのみ） |
| PATCH | `/api/recipes/:id/collaborators/:userId` | 必須 | 必須 `role` | 共同編集者の役割の変更（オーナーのみ） |
| DELETE | `/api/recipes/:id/collaborators/:userId` | 必須 | なし | 共同編集者を外す（オーナー、または本人が抜ける） |
| POST | `/api/recipes/:id/fork` | 必須 | 任意 `title` `visibility` `servings` `grams` | レシピを複製（アレンジ。`servings` で移植） |
| POST | `/api/recipes/:id/pull-request/create` | 必須 | 必須 `title` | 提案の作成（`:id` = 自分のフォーク） |
| GET | `/api/recipes/:id/pull-request` | 任意 | なし | 提案の詳細と差分（`:id` = **提案のID**） |
| POST | `/api/recipes/:id/pull-request/merge` | 必須 | 必須 `expected_head` 任意 `commit_message` | 提案の取り込み（`:id` = **提案のID**） |
| POST | `/api/recipes/:id/pull-request/close` | 必須 | なし | 提案を見送る（`:id` = **提案のID**） |
| POST | `/api/recipes/:id/pull-request/comments` | 必須 | 必須 `body` | 提案にコメントする（`:id` = **提案のID**） |

`Content-Type: application/json` を付けてボディを送る場合、JSONとして壊れていると
`400` になる（ボディを送らないときはヘッダーごと省略してよい）。

`/api/recipes/:id` の `:id` はレシピの公開ID（英数字12文字）で、形が違えば `400` を返す。`pull-request` で終わるか
その下のパス（`create` を除く）では提案のID（整数）で、整数でなければ `400` を返す。`:commitId` は Dolt のコミットハッシュなので数値ではなく、
英数字以外が混ざっていれば `400`、形は正しいが存在しなければ `404` になる。

## API仕様

リクエストとレスポンスの形は `api/openapi.yaml`（OpenAPI 3.1）にもまとめてある。自動テストは返ってきたレスポンスを
このファイルと照らし合わせ、書いていないパスや合わない形があれば失敗する。アプリの型もこのファイルから作る。

### POST /api/accounts/register

必要なもの: **ボディのみ**。トークンは要らない。

```json
{ "username": "string", "email": "string", "password": "string" }
```

`username` は255文字までで、`<` `>`、制御文字、見えない文字は使えない（絵文字と全角スペースは使える）。
`me` / `.` / `..` は URL とぶつかるので使えない。大文字小文字・全角半角だけが違う名前は同じ名前とみなし、先に使われていれば `409` になる
（`accounts.comparable_username` に比べるための形を入れる）。書いたままの形で保存し、ログインも書いたままの名前で行う。
`email` はメールアドレスの形式で255文字まで、`password` は8文字以上72バイトまで
（日本語は1文字3バイト。bcrypt が73バイト目以降を見ないため、黙って切り捨てずに弾く）。

この時点ではアカウントを作らず、6桁の確認コードを `email` に送る。

- `202`: `registration_id`（確認のときに送り返す。コードは15分間使える）
- `400`: 必須項目不足・形式違い
- `409`: username/email が既に使われている
- `503`: メールを送る設定がされていない

### POST /api/accounts/register/verify

```json
{ "registration_id": "string", "code": "123456" }
```

コードはその `registration_id` に送ったものだけが通る。同じメールアドレスへの別の登録のコードは使えない。

- `201`: 作成されたアカウント情報 + `token`
- `400`: コードが違う・期限切れ・確認済み
- `409`: 確認までの間に username/email が使われた

### POST /api/accounts/password-reset

```json
{ "email": "string" }
```

登録の無いメールアドレスでも同じ返事をする（登録の有無を外から調べられないようにするため）。
メールは返事のあとに送り、失敗はサーバーのログに出す。

- `202`: `reset_id`（再設定のときに送り返す。コードは15分間使え、新しいコードを送ると前のものは使えない）

### POST /api/accounts/password-reset/confirm

```json
{ "reset_id": "string", "code": "123456", "password": "string" }
```

パスワードを変え、そのアカウントのトークンをすべて無効にする（ほかの端末もログアウトされる）。

- `200`: `{ "ok": true }`
- `400`: コードが違う・期限切れ・使用済み、`password` の形式違い

### POST /api/accounts/login

必要なもの: **ボディのみ**。トークンは要らない。

```json
{ "username": "string", "password": "string" }
```

- `200`: アカウント情報 + `token`
- `400`: 必須項目不足
- `401`: ユーザー名かパスワードが違う、または無効にしたアカウント

### GET /api/accounts/session

必要なもの: **トークンのみ**。ボディは読まれない。

- `200`: アカウント情報（`user_id` / `username` / `email` / `avatar_url` / `bio` / `is_active` / `created_at` / `updated_at`）
- `401`: トークンが未指定または無効

### GET /api/users/me

必要なもの: **トークンのみ**。`GET /api/users/:username` の自分の値（非公開のレシピも含む）に、次のキーが加わる。

- `received_pull_requests`: 自分のレシピに届いた提案。提案中（`open`）を先にして、新しい順
- `sent_pull_requests`: 自分が送った提案。新しい順

### PATCH /api/users/me

必要なもの: **トークン** ＋ **ボディ** `{ "avatar_url": "https://...", "bio": "煮物が好き" }`。送った項目だけを書き換える。
`avatar_url` は `POST /api/uploads/images?use=icon` が返したURLか `null`。空文字は `null` として扱い、アイコンを外す。
`bio` は自己紹介で、300文字までか `null`。

- `200`: `{ "ok": true, "data": <アカウント情報> }`
- `400`: アップロードした画像のURLでない / `bio` が長すぎる

### /api/users/me/kitchens

「マイキッチン」は自分の調理環境を登録しておくカード。フロントはカードを押すと
`tools`（持っている器具と一致する順）と `servings` を付けて `/api/recipes/search` を呼ぶ。
Dolt にはコミットしない（`dolt_ignore`）。

ボディ（POST / PUT 共通）:

```json
{ "name": "自宅", "servings": 2, "tools": ["IH", "フライパン", "鍋"] }
```

`name` は1〜50文字、`servings` は 1〜99 か `null`、`tools` は30件まで（省略時は空）。

- `GET 200`: `{ "ok": true, "data": [{ "id": 1, "name": "自宅", "servings": 2, "tools": ["IH", "鍋"] }] }`
- `POST 201` / `PUT 200`: `{ "ok": true, "data": <キッチン> }`
- `DELETE 200`: `{ "ok": true, "data": { "id": 1 } }`
- `404`: 自分のキッチンではない / 存在しない
- `409`: 既に100件登録している（POST）

### GET /api/users

必要なもの: **なし**。`q`（必須。1〜100文字）を `username` に含むユーザーを、完全一致を先頭にして
ユーザー名順に返す。`limit` は 1〜50（デフォルト20）。無効化されたアカウントは出てこない。

- `200`: `{ "ok": true, "data": [{ "user_id": 1, "username": "tanaka", "avatar_url": null }] }`
- `400`: `q` が無い

### GET /api/users/:username

必要なもの: **なし**。トークンは任意で、付けると `followed_by_viewer` が閲覧者から見た値になる。

```json
{
  "ok": true,
  "data": {
    "user_id": 1,
    "username": "tanaka",
    "avatar_url": null,
    "bio": null,
    "recipes_count": 3,
    "arrangements_count": 1,
    "stars_received": 12,
    "followers_count": 4,
    "following_count": 2,
    "proposals_merged": 1,
    "proposals_closed": 0,
    "proposals_open": 2,
    "followed_by_viewer": false,
    "original_recipes": [],
    "arrangements": []
  }
}
```

`recipes_count` / `arrangements_count` / `stars_received` は公開レシピだけを数える
（`arrangements_count` はフォーク、`recipes_count` はそれ以外）。`proposals_*` はそのユーザーが送った提案の数。
`original_recipes`（フォークではない）と `arrangements`（フォーク）は、閲覧者が見られるレシピを
[一覧の形](#レシピ一覧の形)で、更新日時の新しい順に入れる。

- `404`: ユーザーが無い（無効化されたアカウントを含む）

### GET /api/users/:username/recipes

必要なもの: **なし**。そのユーザーのレシピのうち、閲覧者が見られるもの（公開レシピと、
閲覧者がメンバーのレシピ）を更新日時の新しい順に返す。`sort=stars` ならいいねの多い順。形は一覧と同じ。

- `404`: ユーザーが無い

### GET /api/users/:username/followers / GET /api/users/:username/following

必要なもの: **なし**。フォロワーか、フォロー中のユーザーを、フォローした日時の新しい順に返す。無効化されたアカウントは出てこない。

- `200`: `{ "ok": true, "data": [{ "user_id": 1, "username": "tanaka", "avatar_url": null, "bio": null }] }`
- `404`: ユーザーが無い

### POST /api/users/:username/follow / DELETE /api/users/:username/follow

必要なもの: **トークンのみ**。何度送っても結果は同じ。

- `200`: `{ "ok": true, "data": { "following": true } }`
- `400`: 自分自身を指定した
- `404`: ユーザーが無い

### POST /api/uploads/images

必要なもの: **トークン** ＋ **画像のバイナリそのもの**をボディに入れる（multipart や JSON にはしない）。
`Content-Type` は見ず、先頭のバイト列で JPEG / PNG / GIF / WebP かを判定する。
`images/<年月>/<UUID>.<拡張子>` として S3互換ストレージに保存し、公開URLを返す。圧縮（`Content-Encoding`）は受け付けない。
返ったURLをレシピの `thumbnail` / `steps[].image_url` やアイコンの `avatar_url` に使う。

保存する前に `sharp` で作り直し、撮影場所・機種・日時などの付いた情報（EXIF・XMP・IPTC・ICC）を消す。写真の向きは画素に反映し、
動く GIF / WebP は動くまま残す（動く PNG は最初の1枚だけになる）。縦横は1600に収まるように縮め、
`?use=icon` を付けるとアイコン用に256に収める（小さい画像は大きくしない）。`avatar_url` には `?use=icon` で送った画像だけを設定できる。作り直しは全体で同時に2枚まで。

- `201`: `{ "ok": true, "data": { "url": "https://img.example.com/images/202612/....png" } }`
- `400`: ボディが空 / 画像として読めない / `use` が `icon` でも `photo` でもない
- `409`: 1人が保存できる合計を超えた
- `413`: `UPLOAD_MAX_BYTES` を超えた / 5000万画素を超えた（動く画像は全コマの合計）
- `415`: 対応していない形式
- `429`: 回数制限を超えた
- `503`: 保存先が設定されていない
- `507`: 保存先（RustFS）のバケットの容量の上限に達した。ほかの理由で保存先に断られたときは `500`

### PUT /api/recipes

必要なもの: **トークン** ＋ **ボディ**。`id` が無いか `null` なら新しく作り、あればそのレシピを書き換える。
ボディは `GET /api/recipes/:id/edit` が返す形で、必須項目は `commit_message`（変更メモ）と、作るときの `title`。他はすべて任意。

```json
{
  "id": null,
  "title": "肉じゃが",
  "description": "定番の肉じゃが",
  "visibility": "public",
  "thumbnail": "https://img.example.com/images/202612/3f2b8c1e-5a47-4d0e-9b66-0c1d2e3f4a5b.png",
  "servings": 2,
  "tools": ["IH", "鍋"],
  "ingredients": [{ "id": null, "name": "じゃがいも", "amount": "3個" }],
  "steps": [{ "id": null, "body": "じゃがいもを切る", "image_url": null }],
  "commit_message": "はじめて作った"
}
```

`visibility` は `public`（デフォルト）/ `private`。`servings` は 1〜99 の整数か `null`、
`tools` は必要な器具名の配列で30個まで（熱源も器具として書く。1つ100文字まで。重複は1つにまとめる）。
`ingredients[].amount` は量と単位をまとめた100文字までの文字列（`"200g"` / `"大さじ1と1/2"` / `"少々"`）で、量と単位に分けて保存する。
`½` のような文字は `1/2` と同じに読む。単位は一覧（[選択肢が決まっている値](#選択肢が決まっている値)）の名前にそろえる（`ml` / `cc` は `mL` など）。
読み取れない書き方（`"1〜2個"` など、50文字まで）も書いたまま単位として保存し、換算と塩分・糖質の計算にだけ使わない。
名前も分量も空の材料と、本文も写真も無い手順は捨てる。分量だけの材料と、写真だけの手順は `400` になる。
`thumbnail` / `steps[].image_url` は `POST /api/uploads/images` が返したURLのみ。ほかのURLは `400` になる。
以前に保存された外部のURLは、どのAPIでも `null` として返し、そのレシピの編集・復元・フォーク・取り込みのときに消す。
どれがアップロードした画像かは `S3_PUBLIC_URL` で見分けるので、保存先の設定が無いか、`S3_PUBLIC_URL` を変えたときは、以前の画像も `null` になる。
文字列の長さはDBの列に合わせて、`title` / 材料名が255文字、`commit_message` が255文字まで、
`description` / `steps[].body` は65535バイトまで。同じ名前のレシピがあっても作成できる。

**書き換えるとき**は、送られてきた項目だけが変わり、省略した項目は現状維持になる（`title` も省略できる）。
`tools` / `ingredients` / `steps` は**配列を渡したときだけ**丸ごと差し替えられる（省略すれば現状維持、`[]` を渡せば全削除）。
メンバーのうち、オーナーか編集できる共同編集者だけが書き換えられる。`visibility` を今と違う値にできるのはオーナーだけで、
`null` は現状維持になる。

`expected_head` には `GET /api/recipes/:id/edit` が返した値をそのまま送る。そのあとに別の保存・復元・取り込みがあれば `409` になり、
ほかの人の変更を気づかずに消すのを防ぐ。省略か `null` なら確かめない。公開・非公開だけの変更は、確かめる対象に入らない。

材料・手順の各行には `GET /api/recipes/:id/edit` で返る `id` を付けて送る。付けた行はその既存行の
書き換えになり、`id` が無い（または UUID の形でない・重複している）行は新しい行として追加される。
配列に入っていない既存行は削除され、並び順は配列の順になる。中身が変わっていない行は
変更履歴の差分に出てこない。

- `200`: `{ "ok": true, "commit": "<コミットハッシュ>", "data": <レシピ詳細> }`（中身が変わらなければ `commit` は `null`）
- `400`: `title` が無い / 型・長さがスキーマに合わない
- `401`: トークンが未指定または無効
- `403`: 編集できるメンバーではない / 共同編集者が `visibility` を変えようとした / 元のレシピが非公開なのに公開にしようとした
- `404`: レシピが無い、または閲覧できない
- `409`: 既に1000件ある / `expected_head` のあとに変更されている

### GET /api/recipes/:id/edit

必要なもの: **編集できるメンバーのトークン**。編集フォームの形のレシピを返す。空で返る `commit_message` に変更メモを入れると、そのまま `PUT /api/recipes` に送れる。
`expected_head` は、返した中身のコミット。

- `200`: `PUT /api/recipes` のボディと同じ形。材料の各行には、名前が食品の辞書にあるかを示す読み取り専用の `registered` が付く
- `403`: 編集できるメンバーではない
- `404`: レシピが無い、または閲覧できない

### 一覧の続き

長くなる一覧は30件ずつ返す。続きがあるかは、`data` の横の `has_more` で分かる。

| クエリ | 意味 |
| --- | --- |
| `offset` | 何件目のあとから返すか（デフォルト0）。続きを取るときは、受け取った件数を送る |
| `limit` | 何件返すか（1〜1000、デフォルト30）。`GET /api/recipes/search` は100まで |
| `list` | 一覧をいくつも返すAPIで、返してほしい一覧の名前。付けると、その一覧だけを返す |

一覧を1つ返すAPIの `has_more` は真偽値、いくつも返すAPIの `has_more` は一覧の名前ごとの真偽値になる。
決まりから外れた値は `400`。

| API | `list` に書ける名前 |
| --- | --- |
| `GET /api/recipes/home` | `feed_events` `active_recipes` `popular_recipes` |
| `GET /api/recipes/mine` | `public_recipes` `private_recipes` `shared_recipes` |
| `GET /api/recipes/:id` | `arrangements` `other_setup_recipes` `pull_requests` |
| `GET /api/users/me` | `original_recipes` `arrangements` `received_pull_requests` `sent_pull_requests` |
| `GET /api/users/:username` | `original_recipes` `arrangements` |
| `GET /api/recipes/search` | なし。`offset` が0のときだけ `users` も返す |
| `GET /api/recipes/:id/commits`、`GET /api/users/:username/recipes`・`followers`・`following` | なし（一覧は1つ） |

`GET /api/recipes/home?list=popular_recipes&offset=30` の応答はこの形。

```json
{ "ok": true, "data": { "popular_recipes": [] }, "has_more": { "popular_recipes": false } }
```

`GET /api/recipes/mine`・`GET /api/recipes/:id`・`GET /api/users/me` は、`list` を付けなければ `totals` に
一覧の名前ごとの全部の件数も入れる（`GET /api/users/me` は提案の2つだけ）。

### レシピ一覧の形

レシピを並べて返すAPIの各要素はこの形。

```json
{
  "id": "AbCdEfGh1234",
  "title": "肉じゃが",
  "description": "定番の肉じゃが",
  "thumbnail": null,
  "servings": 2,
  "visibility": "public",
  "owner": { "user_id": 1, "username": "tanaka", "avatar_url": null },
  "permissions": { "admin": false, "push": false, "pull": true, "member": false },
  "is_fork": false,
  "parent_recipe_id": null,
  "stars_count": 0,
  "changes_count": 3,
  "arrangements_count": 1,
  "last_change": "みりんを減らした",
  "created_at": "2026-09-13T06:33:10.000Z",
  "updated_at": "2026-09-13T06:33:10.000Z"
}
```

計算した値は `is_fork`（`parent_recipe_id` があるか）、`stars_count`（`recipe_stars` の行数）、
`changes_count`（`recipe_events` の行数）、`arrangements_count`（このレシピを直接フォークした公開レシピの数）、
`last_change`（直近の `recipe_events` の `message`。無ければ `null`）。
`description` は先頭の200文字。
`permissions` は閲覧者から見た権限で、`admin`（オーナーか。削除・公開範囲の変更・メンバー管理ができる）、
`push`（オーナーか、編集できる共同編集者か。書き換えてよいか）、`pull`（公開レシピか、メンバー。
中身を見てよいか）、`member`（オーナーか共同編集者か。見るだけの人も含む）を持つ。
`parent_recipe_id` は、閲覧者が元レシピを見られなければ `null` になる。そのとき、アレンジしたときの
コミットメッセージ（元レシピの名前とオーナーが入る）は、`last_change` や変更履歴、フィードで「アレンジを作成」に置き換える。

無効にしたアカウント（`accounts.is_active` が `FALSE`）の公開レシピは、メンバーのほかには見えない（一覧・検索・候補・件数に入らず、
開くと `404`）。そのレシピのアレンジは残り、元レシピは上と同じく見られないものとして扱う。有効に戻せば元どおり見える。

| 一覧 | 対象と並び順 |
| --- | --- |
| `GET /api/recipes/home` の `popular_recipes` | 公開レシピを `stars_count` の多い順（同数なら更新日時の新しい順） |
| `GET /api/recipes/home` の `active_recipes` | 公開レシピのうち、直近30日の `recipe_events` の数と新しくできたフォークの数の合計が1以上のものを、合計の多い順（同数なら更新日時の新しい順） |
| `GET /api/recipes/search` の `recipes` | 閲覧者が見られるレシピのうち、下の条件にすべて合うものを、いいねの多い順（同数なら更新日時の新しい順）。`tools` を付けたときは、一致した器具の多い順、次にほかの器具の少ない順が先 |
| `GET /api/recipes/mine` | `public_recipes` / `private_recipes`（自分がオーナーのもの）と `shared_recipes`（共同編集者になっているもの）。それぞれ更新日時の新しい順 |

`GET /api/recipes/search` は `{ "ok": true, "data": { "recipes": [...], "users": [...] } }` で、`users` には `q` を名前に含む
ユーザーが `GET /api/users` と同じ形で入る（`q` が無ければ空）。クエリはどれも任意だが、`q` / `tools` / `servings` のどれか1つは要る（無いと `400`）。

| クエリ | 条件 |
| --- | --- |
| `q` | タイトル・説明・オーナーのユーザー名・材料名のどれかに含む（100文字まで） |
| `tools` | カンマ区切りの器具名。1つでも使うレシピを、一致した数の多い順に出す。この中でレシピが使わないものは、各レシピの `missing_tools` に入る。器具を書いていないレシピは出てこない |
| `tool` | 器具名を1つ。繰り返して書ける（`tool=鍋&tool=IH`）。名前にカンマが入っていても区切らない。`tools` と合わせて使う |
| `servings` | 人数（1〜99）がちょうど同じ |

`tools` は1つ100文字まで、30個まで。

### GET /api/recipes/setup-tags

必要なもの: **なし**。`q`（任意。100文字まで）を含む器具名の候補を、公開レシピで多く使われている順に返す。
`limit` は 1〜50（デフォルト20）。`count` は使っている公開レシピの数。

- `200`: `{ "ok": true, "data": [{ "name": "鍋", "count": 3 }] }`

### GET /api/recipes/home

必要なもの: **なし**。ホーム画面に出す一覧をまとめて返す。未ログインなら `feed_events` は空になる。

- `popular_recipes` / `active_recipes`: 上の表のレシピ
- `feed_events`: フォロー中のユーザーが公開レシピに加えた変更（`recipe_events`）を、新しい順に。
  他人のレシピへの編集・取り込みも、そのユーザーの操作として入る

`feed_events` の1件はこの形。

```json
{
  "id": 42,
  "kind": "update",
  "message": "みりんを減らした",
  "feed_note": "みりんを減らした",
  "commit": "vs1l2rrki3msk3vcbgn5pmcltab7kc7i",
  "created_at": "2026-09-17T10:41:58.000Z",
  "actor": { "user_id": 1, "username": "tanaka", "avatar_url": null },
  "recipe": { "id": "AbCdEfGh1234", "title": "肉じゃが", "thumbnail": null }
}
```

`kind` と `feed_note` は `recipe_events` の列と同じ。`commit` は `DOLT_AUTO_COMMIT=false` のとき `null` になる。

### GET /api/recipes/:id

必要なもの: 公開レシピなら**なし**。非公開のレシピはメンバー（オーナーか共同編集者）の
トークンが要る（無いと、レシピが無いときと同じ `404`）。

- `200`: レシピ詳細。一覧の形に加えて次のキーが入る
  - `tools` / `ingredients` / `steps`。材料・手順の各行の `id` は `line_id`（UUID）で、編集時に送り返す
  - 材料の各行には、送り返さない読み取り専用のキーが付く
    - `food`: 日本食品標準成分表の食品 `{ code, name, exact }`（`code` は食品番号）。材料名が辞書に無ければ `null`。
      `exact` が `false` なら名前の一部（「新玉ねぎ」の「玉ねぎ」など）で結びつけた
    - `grams`: この行の重さ（g）。量が無い・重さの分からない単位なら `null`
    - `grams_per_ml`: 1 mL あたりの重さ。日本の計量（大さじ = 15 mL、カップ = 200 mL）での食材ごとの重さ
      （しょうゆ大さじ1 = 18 g など）から出す。辞書に無い材料は推測せず `null`
    - `grams_per_piece`: この行の単位（`個` / `枚` / `かけ` など）1つあたりの重さ。分からなければ `null`
  - `nutrition`: 材料から計算した塩分と糖質（[塩分と糖質](#塩分と糖質)）
  - `variant`: `original`（フォークではない）/ `arrange`（アレンジ）/ `port`（移植）。保存はせず、
    元レシピの今の `servings` / `tools` と比べてどれかが違えば `port`、同じなら `arrange` とする
    （元レシピが閲覧できない・削除済みなら `arrange`）
  - `parent`: 元レシピ `{ id, title, owner }`。閲覧できない場合は `null`
  - `latest_commit`: このレシピの中身に触れた直近のコミット
  - `starred`: 閲覧者がいいね済みか
  - `arrangements` / `other_setup_recipes` / `serving_variants`: 家系図の近いレシピから選んだ、直接のアレンジ / 人数や器具の違うもの /
    ほかの人数ごとに一番いいねの多いもの
  - `pull_requests`: 届いた[提案](#提案プルリクエストの形)。新しい順。`open_pull_requests_count` は提案中の数
  - `pending_proposal`: このレシピから出していて、まだ提案中の提案。無いか、オーナー以外が見たときは `null`
  - `recent_commits`: 新しい5件のコミット。`commits_count` は全部の件数
- `400`: `:id` の形が違う
- `404`: レシピが無い、または閲覧できない

### 塩分と糖質

材料を g に直し、日本食品標準成分表（八訂）増補2023 の100 gあたりの値を掛けて足す。

- `salt`: 食塩相当量（g）
- `sugar`: 糖質。利用可能炭水化物（質量計。無い食品は差引き法）（g）
- `per_serving`: `servings` があれば `true` で、`salt` / `sugar` は1人分。無ければレシピ全体の値
- `counted`: 計算に入った材料名
- `unknown`: 辞書に無く、計算に入らなかった材料名
- `unmeasured`: 辞書にはあるが、量が無い（少々など）か重さの分からない単位で、計算に入らなかった材料名
- `guessed`: 名前の一部で結びつけた材料 `{ name, food }`

材料名と食品番号の辞書は `api/src/data/jp-foods.json`。`api/scripts/build-jp-foods.py` が文部科学省の
成分表（第2章 本表の Excel）から値を取り出して作る。辞書に名前を足すときはスクリプトの一覧に足して作り直す。

### DELETE /api/recipes/:id

必要なもの: **オーナーのトークンのみ**（他人のレシピは `403`、見られなければ `404`）。ボディは読まれない。
レシピの中身（履歴に「削除」のコミットとして残る）と、いいね・共同編集者・Issue・
そのレシピが関わる提案も一緒に削除される。そのレシピのフォークは残る。

- `200`: `{ "ok": true, "commit": "...", "data": { "id": "AbCdEfGh1234" } }`
- `403`: 自分のレシピではない
- `404`: レシピが無い

### GET /api/recipes/:id/commits

必要なもの: `GET /api/recipes/:id` と同じ。

- `200`: そのレシピの中身（タイトル・説明・人数・器具・材料・手順のどれか）に触れたコミットを
  新しい順に。いいねやメンバーの変更はコミットにならないので出てこない
- `400` / `404`: `GET /api/recipes/:id` と同じ

コミット1件はこの形。`GET /api/recipes/:id` の `latest_commit` も同じ。
日時のキーはレシピ本体の `created_at` ではなく `date`。メールアドレスは返さない。

```json
{
  "sha": "vs1l2rrki3msk3vcbgn5pmcltab7kc7i",
  "message": "みりんを減らした",
  "author": { "username": "tanaka" },
  "date": "2026-09-17T10:41:58.000Z"
}
```

提案を取り込んだレシピには、提案者が author のコミットと、取り込んだ人が author の
マージコミットの両方が並ぶ。

### GET /api/recipes/:id/commits/:commitId

必要なもの: `GET /api/recipes/:id` と同じ。`:commitId` は `GET /api/recipes/:id/commits` の `sha`。

- `200`: コミット1件の詳細。`changes` は、変わったところのある `info` / `tools` / `ingredients` / `steps` だけを並べた
  `[{ "section": "ingredients", "rows": [{ "diff_type", "subject", "fields" }] }]`。`diff_type` は `added` / `modified` / `removed`、
  `subject` は変わった材料の名前か手順の番号（`modified` の材料・手順だけ）、`fields` は変わった列の `{ name, from, to }`。
  材料の量は `{ amount, unit, grams }` で、両方の重さが分かれば差が `grams_delta` に入る
  `snapshot` にはそのコミット時点のレシピの中身（`title` / `description` / `thumbnail` /
  `servings` / `tools` / `ingredients` / `steps`）が入る（その時点でレシピが無ければ `null`）。
  ほかに、その時点の[塩分と糖質](#塩分と糖質) `nutrition` と、閲覧者の今の `permissions` が付く
- `404`: レシピまたはコミットが無い、または閲覧できない（そのレシピに触れていないコミットも `404`）

### POST /api/recipes/:id/commits/:commitId/restore

必要なもの: **編集できるメンバー（オーナーか、役割が `editor` の共同編集者）のトークン**。ボディは**任意**で、読まれるのは `commit_message` だけ
（省略時は `以前の作り方に戻す: <title>（<sha の先頭7文字>）`）。

そのコミット時点の中身（`title` / `description` / `thumbnail` / `servings` / `tools` / `ingredients` / `steps`）で
レシピを上書きする。公開状態（`visibility`）は今のまま変えない。戻した操作も新しいコミットとして残る。

- `200`: `PUT /api/recipes` と同じ形
- `403`: 編集できるメンバーではない
- `404`: レシピ・コミットが無い、またはその時点にレシピが存在しない

### GET /api/recipes/:id/family

必要なもの: `GET /api/recipes/:id` と同じ。

`:id` から `parent_recipe_id` を根までさかのぼり、根から下の派生をすべて集めて返す。

```json
{
  "ok": true,
  "data": {
    "current_id": "WxYz5678AbCd",
    "nodes": [
      { "id": "AbCdEfGh1234", "title": "肉じゃが", "...": "一覧と同じ形", "tools": ["IH", "鍋"], "variant": "original", "tree_parent_id": null }
    ],
    "truncated": false
  }
}
```

一度に返すのは最大2000件で、超えた場合は `truncated` が `true` になる。
閲覧者が見られないレシピ（他人の非公開）は `nodes` に入らない。`tree_parent_id` は
見えている中で一番近い祖先の ID で、間の非公開レシピは飛ばしてつなぐ。
`variant` の決め方は `GET /api/recipes/:id` と同じ。レシピ詳細に付く `arrangements` などは、この2000件までから選ぶ。

### POST /api/recipes/:id/star / DELETE /api/recipes/:id/star

必要なもの: **トークンのみ**。閲覧できるレシピならだれでもいいねできる。コミットは作らない。

- `200`: `{ "ok": true, "data": { "starred": true, "stars_count": 3 } }`
- `404`: `GET /api/recipes/:id` と同じ

### GET /api/recipes/:id/collaborators

必要なもの: **メンバー（オーナーか共同編集者）のトークン**。公開レシピでも、誰と共有しているかは
メンバー以外には見せない。

- `200`: `{ "ok": true, "data": { "owner": { "user_id": 1, "username": "tanaka", "avatar_url": null }, "collaborators": [{ "user_id": 2, "username": "sato", "avatar_url": null, "role": "editor", "created_at": "..." }], "followed_users": [] } }`。
  `followed_users` はオーナーが見たときだけ、フォロー中の人（`GET /api/users/:username/following` と同じ形）が新しい順に120人まで入る
- `403`: メンバーではない
- `404`: レシピが無い

### POST /api/recipes/:id/collaborators

必要なもの: **オーナーのトークン** ＋ **ボディ** `{ "username": "sato", "role": "viewer" }`。
`role` は `viewer`（閲覧だけ）か `editor`（閲覧と編集）。どちらも `private` のレシピが見えるようになる。

- `201`: `{ "ok": true, "data": { "user_id", "username", "avatar_url", "role", "created_at" } }`
- `400`: `username` か `role` が無い / `role` が `viewer` でも `editor` でもない / オーナー本人を指定した
- `403`: 自分のレシピではない
- `404`: レシピ、またはそのユーザー名のアカウントが無い（無効化されたアカウントを含む）
- `409`: 既に共同編集者になっている / 既に100人いる

### PATCH /api/recipes/:id/collaborators/:userId

必要なもの: **オーナーのトークン** ＋ **ボディ** `{ "role": "editor" }`。

- `200`: `{ "ok": true, "data": { "user_id": 2, "role": "editor" } }`
- `400`: `role` が `viewer` でも `editor` でもない
- `403`: 自分のレシピではない
- `404`: レシピが無い / その人は共同編集者ではない

### DELETE /api/recipes/:id/collaborators/:userId

必要なもの: **オーナーのトークン**（誰でも外せる）か、**`:userId` 本人のトークン**（自分で抜ける）。

- `200`: `{ "ok": true, "data": { "user_id": 2 } }`
- `403`: メンバーではない / 共同編集者が他のメンバーを外そうとした
- `404`: レシピが無い / その人は共同編集者ではない

### POST /api/recipes/:id/fork

必要なもの: **トークン**（複製したレシピのオーナーになる）。ボディは**任意**で丸ごと省略できる。
`:id` は**複製したい元レシピ**のID。

```json
{ "title": "肉じゃが（4人分）", "visibility": "public", "servings": 4, "grams": false }
```

元レシピの中身（タイトル・説明・サムネイル・人数・器具・材料・手順）を `line_id` ごと引き継いで作る。
`title` を送らなければ元レシピと同じ名前になる。`visibility` のデフォルトは `private` で、
元レシピが `private` なら常に `private` になり、元をたどった先にほかの人の非公開レシピがあるあいだは公開に変えられない（`403`。途中の非公開のアレンジが消されていても、残っている元をたどる）。元レシピは `parent_recipe_id` に、
複製した時点のコミットは `base_commit` に残る。コミットメッセージは `元のレシピ: 「<title>」（<owner>さん）`。

`servings`（1〜99）を送ると**移植**になる。材料の量を `servings / 元の人数` 倍にして人数も書き換える
（元レシピに人数が無ければ量はそのまま）。`grams: true` なら、重さの分かる材料（[塩分と糖質](#塩分と糖質)と同じ辞書）を
すべて g で書く。量は単位ごとに読みやすく丸める。

| 単位 | 丸め方 |
| --- | --- |
| `大さじ` / `小さじ` | 15 mL 以上は大さじの1/2刻み、それ未満は小さじの1/4刻み（小さじ3は大さじ1になる） |
| `カップ` | 1/4刻み。50 mL 未満は大さじ・小さじにする |
| `g` / `mL` | 100以上は5刻み、10以上は整数、10未満は0.5刻み（mL は1刻み） |
| `個` などの数え方 | 1未満は1/4刻み、5未満は1/2刻み、それ以上は整数 |
| `少々` / `適量` / `つまみ` | 変えない |

コミットメッセージには `を2人分から4人分に換算` のように何をしたかが付く。
作ったあとに人数・器具を変えても `variant` は `port` になる。

- `201`: `{ "ok": true, "commit": "...", "data": <複製されたレシピの詳細> }`
- `400`: 型・長さがスキーマに合わない
- `401`: トークンが未指定または無効
- `404`: 元レシピが無い、または閲覧できない
- `409`: 既に1000件ある

### 提案（プルリクエスト）の形

提案を返すAPIはすべてこの形。

```json
{
  "id": 7,
  "target_recipe_id": "AbCdEfGh1234",
  "source_recipe_id": "WxYz5678AbCd",
  "title": "砂糖を減らしたい",
  "content": "10g だと甘すぎたので 5g にしました",
  "status": "open",
  "merged_commit_hash": null,
  "created_at": "2026-09-17T10:41:58.000Z",
  "updated_at": "2026-09-17T10:41:58.000Z",
  "merged_at": null,
  "closed_at": null,
  "proposer": { "user_id": 5, "username": "c", "avatar_url": null },
  "source_title": "甘さ控えめ肉じゃが",
  "target_title": "肉じゃが"
}
```

`source_title` / `source_recipe_id` / `target_title` は、閲覧者がそのレシピを見られない場合は `null` になる。
提案中のあいだだけ、取り込み先のオーナーは非公開の提案元の `source_title` / `source_recipe_id` を見られる。
`GET /api/recipes/:id` の `pull_requests`、`GET /api/users/me` の `received_pull_requests`、
`GET /api/recipes/:id/pull-request` では、`proposer` に
`GET /api/users/:username` と同じ集計値の `stats` が付く（提案者の実績を見て判断できるように）。

### POST /api/recipes/:id/pull-request/create

`:id` は**自分のフォーク**（提案元）のレシピID。取り込み先はそのフォーク元
（`parent_recipe_id`）が自動的に使われるので、ボディで指定する必要は無い。

必要なもの: **トークン**（`:id` のフォークのオーナーであること）＋ **ボディ**。
`title` のみ必須項目で、`content` は説明文。コミットは作らない。

```json
{
  "title": "砂糖を減らしたい",
  "content": "10g だと甘すぎたので 5g にしました"
}
```

- `201`: `{ "ok": true, "data": <提案> }`。**この `data.id` が取り込みに使うID**
- `400`: `title` が無い / フォークではないレシピか、フォーク元が削除されたレシピを指定した / `base_commit` 以降に変えたところが無い（タイトルの変更だけも含む）
- `401`: トークンが未指定または無効
- `403`: 指定したレシピが自分のものではない / 取り込み先を閲覧できない
- `404`: レシピが無い
- `409`: 同じフォークからの提案がまだ提案中。取り込まれるか見送るかすれば、次を出せる

### GET /api/recipes/:id/pull-request

`:id` は**提案のID**。提案の形に加えて次のキーが入る。

- `changes`: 提案元が `base_commit` 以降に変えた内容。形は `GET /api/recipes/:id/commits/:commitId` の
  `changes` と同じで、`info` からタイトルは除かれる。提案中でなければ `null`
- `nutrition`: `{ before, after, delta }`。取り込む前と後の[塩分と糖質](#塩分と糖質)と、その差 `{ salt, sugar }`
  （表示する丸めた値どうしの差）。後の値は `changes` を取り込み先の今の中身に当てて計算する。提案中でないか、
  閲覧者が取り込み先を見られなければ `null`
- `source_head`: `changes` を計算した提案元のコミット。取り込むときに `expected_head` として送り返す。提案中でなければ `null`
- `thread`: コメントと、提案を送ったあとに提案元に入ったコミット。古い順の
  `{ kind: "comment", occurred_at, comment }` か `{ kind: "update", occurred_at, commit }`
- `permissions`: `merge`（取り込み先のオーナーで提案中）、`close`（取り込み先のオーナーか提案者で提案中）、
  `comment`（ログインしている）

必要なもの: 取り込み先のオーナーか提案者のトークン。それ以外は両方のレシピが閲覧できるときだけ見られる。

- `404`: 提案が無い / 閲覧できない

### POST /api/recipes/:id/pull-request/merge

`:id` は**提案のID**（レシピIDではない）。

必要なもの: **取り込み先レシピのオーナーのトークン** ＋ **ボディ**。
`expected_head` は必須で、`commit_message` は任意（省略時は `提案を取り込み: <提案のtitle>（<提案者>さん）`）。
提案者が author になるコミットのメッセージは `提案: <提案のtitle>`。

`expected_head` には `GET /api/recipes/:id/pull-request` の `source_head` を渡す。確認してから
取り込むまでの間に提案元が編集されていると `409` になり、確認していない内容が取り込まれるのを防ぐ。

取り込みは「Dolt のバージョン管理」の節の手順で行う。提案元が変えた**説明・サムネイル・人数・
器具・材料・手順**の行だけが取り込み先に入り、取り込み先がその後に入れた別の行・別の列の変更はそのまま残る。
タイトル・公開設定は変わらない。提案元のレシピはそのまま残り、`base_commit` がマージコミットに進む。

- `200`: `{ "ok": true, "commit": "<マージコミット>", "data": <提案> }`。`status` が `"merged"`、
  `merged_at` と `merged_commit_hash` が埋まる
- `400`: `:id` が整数でない / `expected_head` が無い
- `401`: トークンが未指定または無効
- `403`: 取り込み先のオーナーではない
- `404`: 提案が無い / 閲覧できない
- `409`: 既に取り込み済み・見送り済み / `expected_head` が今の提案元と違う / 取り込む変更が無い / 200行か器具30個を超える /
  衝突した。衝突のときはどのテーブルで何件ぶつかったかが `conflicts` に入り、何も変更されない

```json
{
  "error": "提案とあなたの変更が同じ箇所でぶつかっています。レシピを編集して調整してください",
  "conflicts": [{ "table": "recipe_ingredients", "count": 1 }]
}
```

### POST /api/recipes/:id/pull-request/close

`:id` は**提案のID**。取り込まずに見送る。`status` が `"closed"` になり `closed_at` が埋まる。
ボディは読まれず、コミットも作らない。

必要なもの: **取り込み先のオーナーか提案者のトークン**。

- `200`: `{ "ok": true, "data": <提案> }`
- `403`: 取り込み先のオーナーでも提案者でもない
- `404`: 提案が無い / 閲覧できない
- `409`: 既に取り込み済み・見送り済み

### POST /api/recipes/:id/pull-request/comments

必要なもの: **トークン**。提案を見られる人なら誰でも書ける。ボディは `{ "body": "砂糖はそのままなら取り込みます" }`（2000文字まで）。

- `201`: 作成されたコメント
- `400`: `body` が空
- `401`: トークンが未指定または無効
- `404`: 提案が無い / 閲覧できない
