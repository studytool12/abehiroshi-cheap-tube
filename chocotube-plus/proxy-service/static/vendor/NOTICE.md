# 同梱サードパーティ製ファイル（vendoring）

Webプロキシ別サービスは、以下の Mercury Workshop 製オープンソースを
バージョン固定で同梱しています。いずれも AGPL-3.0-only ライセンスで、
ライセンス全文は `LICENSE-AGPL-3.0.txt`（libcurl-transport 同梱分は
`LICENSE-libcurl-transport.txt`）を参照してください。本リポジトリは
公開されており、対応ソースはこのリポジトリ自体で入手できます。

| ファイル | パッケージ | バージョン | 入手元 |
|---|---|---|---|
| `scramjet/scramjet.js`, `scramjet/scramjet.wasm` | @mercuryworkshop/scramjet | 2.0.67-alpha.2 | https://www.npmjs.com/package/@mercuryworkshop/scramjet |
| `controller/controller.api.js`, `controller/controller.sw.js`, `controller/controller.inject.js` | @mercuryworkshop/scramjet-controller | 0.0.14 | https://www.npmjs.com/package/@mercuryworkshop/scramjet-controller |
| `utils/scramjet-utils.js` | @mercuryworkshop/scramjet-utils | 0.0.3 | https://www.npmjs.com/package/@mercuryworkshop/scramjet-utils |
| `libcurl/index.mjs` | @mercuryworkshop/libcurl-transport | 2.0.5 | https://www.npmjs.com/package/@mercuryworkshop/libcurl-transport |
| `epoxy/index.mjs` | @mercuryworkshop/epoxy-transport | 3.0.1 | https://www.npmjs.com/package/@mercuryworkshop/epoxy-transport |

バックエンドの Wisp サーバーは PyPI `wisp-python` 0.11.0
（https://pypi.org/project/wisp-python/ 、AGPL-3.0）を
`requirements.txt` で固定しています。

上記ファイルは無改変で同梱しています。バージョンを上げるときは
core / controller / transport の世代（2.x系）を揃え、controller が
要求する core バージョンと一致させてください（混ぜると動きません）。
