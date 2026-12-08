# abe（Cloudflare Worker + KV の土台・Step 4）

abehiroshi-cheap の Cloudflare 側の土台。Workers で動く小さな API と、
設定・キャッシュを保存する KV 名前空間 2 つで構成する。

このステップでは土台だけを作る。Render へのプロキシやストリーム中継は
後のステップで追加する。

## ファイル構成

| ファイル | 内容 |
| --- | --- |
| `wrangler.toml` | Worker 名・KV バインドの設定 |
| `src/index.js` | Worker のエントリ（ルート 3 つだけ） |
| `README.md` | このファイル |

## 実装済みのルート

| メソッド・パス | 動作 |
| --- | --- |
| `GET /health` | `{ok:true, service:"abehiroshi-cheap-api"}` を返す |
| `POST /api/vip/upgrade` | JSON `{passphrase}` を受け取り、KV の `vip_passphrase_hash` または `owner_passphrase_hash`（SHA-256 の16進文字列）と照合する。VIP 合言葉なら role `vip`、owner 合言葉なら role `owner` のトークン（ランダム文字列・有効期限 30 日）を発行し、KV に `vip_tokens:<token>` として保存して返す。不一致は 403。同一 IP から 10 分間に 5 回失敗すると 429 を返す |
| `GET /api/vip/verify` | クエリ `?token=...` または `Authorization: Bearer ...` でトークンの有効性と role を確認する（Step 5 追加、owner 対応で role 返却を追加）。有効なら `{ok:true, role}`、無効・未指定は 403 |
| `POST /api/vip/set-passphrase` | owner 専用。JSON `{token, role, hash}` でその role の合言葉ハッシュを変更する（v1.14 追加）。同時にその role のトークンをすべて無効化する |
| `POST /api/auth/check-login` | JSON `{password}` でログインパスワードを照合する（v1.14 追加）。KV の `login_password_hash` があればそちらが正で `{ok, configured:true}`、なければ `{ok:false, configured:false}`。失敗は IP 単位で 10 分に 20 回まで |
| `POST /api/auth/set-login-hash` | owner 専用。JSON `{token, hash}` でログインパスワードのハッシュを変更する（v1.14 追加）。同時にセッション世代を +1 して全員ログアウトさせる |
| `GET /api/cache/videoinfo/:video_id` | 動画情報の KV キャッシュ（Step 6・仕様 8.2 追加）。新鮮さ 24 時間、KV 保存は 7 日。ヒットは `X-Cache: HIT` で Render に触らず即返す。ミスは Render の `/api/videoinfo` へ問い合わせ、結果を KV に保存して `X-Cache: MISS` で返す。Render 障害時は期限切れキャッシュがあれば `X-Cache: STALE` で返す。IP 単位で 60 秒に 100 回までのレートリミットつき。返すのは公開の動画メタデータのみ |
| `GET /api/session/generation` | KV の `session_generation`（数値。未設定なら 0）を返す。owner の一括強制ログアウトで使う土台 |
| `POST /api/session/bump` | owner 専用。owner トークン（JSON `{token}` または Bearer）を確認してから `session_generation` を +1 する。アプリはログイン Cookie に世代番号を埋め込んでいるため、世代が上がると古い Cookie がすべて無効になる（ログイン中の全員が強制ログアウト。owner 自身も含む） |
| `GET /api/site-settings` | サイト全体の設定と累計アクセス数を返す（v1.14 追加・公開）。`{ok, bandwidth_mode, wallpaper, total_access, login_configured}`。v1.15 で `thumb_quality`（サムネイル画質）を追加 |
| `POST /api/owner/site-config` | owner 専用。JSON `{token, bandwidth_mode?, wallpaper?}` で帯域モード・固定壁紙を変更する（v1.14 追加）。v1.15 で `thumb_quality`（`high` / `standard` / `economy`）を追加 |
| `GET /api/thumb/:video_id` | サムネイルの Cloudflare Cache 配信（v1.15・仕様 8.4 追加）。owner の画質設定で取りに行くファイルを変える（高画質 hqdefault 480×360、標準 mqdefault 320×180、節約 default 120×90）。一度取得した画像は Cloudflare のエッジキャッシュに保存し、一覧表示の再取得を防ぐ（`Cache-Control: public, max-age=86400, immutable`）。ヒットは `X-Cache: HIT`、ミスは `X-Cache: MISS`。ファイルがない場合は下の画質へフォールバックする。IP 単位で 60 秒に 100 回までのレートリミットつき |
| `POST /api/stats/access` | JSON `{delta}` で累計アクセス数を増やす（v1.14 追加）。ログイン時にアプリが呼ぶ。IP 単位で 60 秒に 100 回まで |
| それ以外 | 404 を返す |

## KV スキーマ

### ABE_CONFIG（設定・パスワード類・セッション世代用）

| キー | 値の形式 | 用途 |
| --- | --- | --- |
| `vip_passphrase_hash` | SHA-256 の16進文字列（64文字） | VIP 合言葉のハッシュ。合言葉そのものは保存しない |
| `vip_tokens:<token>` | JSON `{issuedAt, expiresAt}`（UNIX秒） | 発行済み VIP トークン。有効期限 30 日で自動消滅（expirationTtl） |
| `vip_rate:<IP>` | JSON `{count, firstAt}` | VIP 昇格の失敗回数カウンタ。10 分で自動消滅 |
| `session_generation` | 数値（文字列で保存） | セッション世代番号。未設定なら 0。owner が一括強制ログアウトするときに +1 する（後のステップで実装） |
| `general_password_hash` | SHA-256 の16進文字列（予約） | 一般パスワードのハッシュ置き場（後のステップで使う場合に備えた予約キー） |
| `owner_password_hash` | SHA-256 の16進文字列（予約） | owner パスワードのハッシュ置き場（後のステップで使う場合に備えた予約キー） |

### ABE_CACHE（API応答・動画解析結果のキャッシュ用）

Step 4 では未使用。後のステップで次のようなキーを使う予定。

| キー（予定） | 値の形式 | 用途（予定） |
| --- | --- | --- |
| `api:<ハッシュ>` | JSON | API 応答のキャッシュ |
| `video:<動画ID>` | JSON | 動画解析結果のキャッシュ |

## 手順 1：KV 名前空間を2つ作る（ダッシュボード）

1. Cloudflare ダッシュボード（https://dash.cloudflare.com）にログインする。
2. 左メニューから「Workers & Pages」→「KV」を開く。
3. 「Create namespace」を押し、名前を `ABE_CACHE` にして作成する。
4. 同じ手順で `ABE_CONFIG` も作成する。
5. 作成後、一覧に表示される各名前空間の **ID** を控える（2つは別々の ID になる）。

## 手順 2：wrangler.toml に ID を記入する

`wrangler.toml` の次のプレースホルダを、手順 1 で控えた ID に置き換える。

- `REPLACE_WITH_ABE_CACHE_KV_NAMESPACE_ID` → ABE_CACHE の ID
- `REPLACE_WITH_ABE_CONFIG_KV_NAMESPACE_ID` → ABE_CONFIG の ID

2つの名前空間で同じ ID を使い回さないこと。

## 手順 3：VIP 合言葉のハッシュ化と KV への登録（ユーザーが自分で行う）

合言葉そのものはコードにも KV にも保存しない。SHA-256 のハッシュだけを登録する。

1. 合言葉をハッシュ化する（値はコマンドに直接書くので、画面共有や転送には注意する）。
   - Linux / macOS：`echo -n '合言葉' | sha256sum`
   - Windows（PowerShell）：`'合言葉' | ...` の代わりに次のコマンドを使う。
     ` [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes('合言葉'))).Replace('-','').ToLower()`
   - 出力された 64 文字の16進文字列を控える。
2. 登録方法はどちらか一方でよい。
   - ダッシュボード：KV → `ABE_CONFIG` を開き「Add entry」でキー `vip_passphrase_hash`、値にハッシュ（64文字）を入れて保存する。
   - wrangler：`wrangler kv key put --binding=ABE_CONFIG vip_passphrase_hash "<ハッシュ>"`
3. 確認：`wrangler kv key get --binding=ABE_CONFIG vip_passphrase_hash` で 64 文字のハッシュが返れば登録完了。

## 手順 4：デプロイする

wrangler が未インストールの場合、先にインストールする。

```bash
npm install -g wrangler
```

このフォルダで次を実行する。

```bash
wrangler login
wrangler deploy
```

デプロイが成功すると `https://abe.abehiroshi-cheap.workers.dev` のような
URL が表示される。その URL で `GET /health` が `{ok:true, ...}` を返せば稼働中。

## 注意点

- 合言葉・パスワードの値はこのリポジトリのどこにも書かないこと。
- `wrangler.toml` の ID がプレースホルダのままではデプロイできない。必ず手順 2 を先に行うこと。
- VIP トークンの検証（トークンが有効かどうかを Render 側や Worker 側で確認する処理）は後のステップで実装する。Step 4 は発行と保存まで。
- レートリミットは KV の簡易カウンタによるもの。厳密な分散レートリミットが必要になったら後のステップで見直す。
