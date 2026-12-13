# 同梱サードパーティ製ファイル（vendoring）

Webプロキシ別サービスは、以下の Mercury Workshop 製オープンソースを
バージョン固定で同梱しています。いずれも AGPL-3.0-only ライセンスで、
ライセンス全文は `LICENSE-AGPL-3.0.txt`（bare-transport は LGPL-3.0 で
`LICENSE-bare-transport.txt`）を参照してください。本リポジトリは
公開されており、対応ソースはこのリポジトリ自体で入手できます。

| ファイル | パッケージ | バージョン | 入手元 |
|---|---|---|---|
| `scramjet/scramjet.js`, `scramjet/scramjet.wasm` | @mercuryworkshop/scramjet | 2.0.67-alpha.2 | https://www.npmjs.com/package/@mercuryworkshop/scramjet |
| `controller/controller.api.js`, `controller/controller.sw.js`, `controller/controller.inject.js` | @mercuryworkshop/scramjet-controller | 0.0.14 | https://www.npmjs.com/package/@mercuryworkshop/scramjet-controller |
| `utils/scramjet-utils.js` | @mercuryworkshop/scramjet-utils | 0.0.3 | https://www.npmjs.com/package/@mercuryworkshop/scramjet-utils |
| `bare/index.mjs` | @mercuryworkshop/bare-transport | 1.0.0 | https://www.npmjs.com/package/@mercuryworkshop/bare-transport |

バックエンドの Bare v3 サーバーは自前実装（`bare.py`）です。
学校iPad環境ではWebSocketが使えないため、HTTPのみのBare方式を
採用しています。

改変点は以下の通りです（いずれも `bare/index.mjs`）:

1. Bare リクエストの `credentials: "omit"` を `"same-origin"` に変更。
   本サービスのBareエンドポイントはセッションCookie認証のため、
   Cookieを送らないと全リクエストが401になり閲覧できません（v1.65）。
2. `createBareHeaders` が `splitHeaders()` の戻り値を捨てていた不具合を
   修正し、分割結果を返すよう変更。3072バイト超のヘッダーが未分割の
   まま送られ、サーバーに拒否される場合がありました（v1.66）。
3. `duplex: "half"` をストリーミングボディの場合だけ付けるよう変更。
   無条件に付けるとブラウザによっては TypeError になります（v1.66）。

バージョンを上げるときは
core / controller / transport の世代（2.x系）を揃え、controller が
要求する core バージョンと一致させてください（混ぜると動きません）。
