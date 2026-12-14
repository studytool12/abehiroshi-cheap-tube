# abehiroshi-cheap

![version](https://img.shields.io/badge/version-2.11-blue)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.136-009688?logo=fastapi&logoColor=white)

プライバシーに配慮した YouTube フロントエンド。複数の取得経路
（自前 Innertube / Cloudflare Worker / Vercel / GAS / Invidious
インスタンスなど）を自動で切り替えながら、高速で安定した動画視聴を
目指す個人開発プロジェクトです。

> 旧称は ChocoTube Plus。現在は **abehiroshi-cheap** に統一しています。
> サイトはログイン制で、利用者ごとにレベル（一般 / VIP / SVIP / owner）
> が設定されます。

## 目次

- [主な機能](#主な機能)
- [構成](#構成)
- [再生経路](#再生経路)
- [レベル仕様](#レベル仕様)
- [テーマ](#テーマ)
- [ページ一覧](#ページ一覧)
- [ディレクトリ構成](#ディレクトリ構成)
- [セットアップ概要](#セットアップ概要)
- [開発・運用ルール](#開発運用ルール)
- [クレジット](#クレジット)

## 主な機能

### 動画視聴

- 複数の取得経路による自動フェイルオーバー再生（詳細は
  [再生経路](#再生経路)）
- 映像・音声を別ストリームで同期再生する高画質再生
- カスタムプレイヤー（画質選択・再生速度・ループ・自動で次の動画へ）
- シアターモード、キーボードショートカット、字幕表示
- 音声のみ / 映像のみ再生、途中からの再生、再生時間指定

### ショート

- 縦スクロール型ショートプレーヤー（↑↓キー対応）
- コメント・メタ情報のオーバーレイ表示
- 検索結果へのショート専用棚の自動表示

### 検索・発見

- 検索候補サジェスト（履歴保存・クリア対応）
- フィルター（並び順・投稿日・動画長・種別・機能・地域）
- トレンド（カテゴリー別）、ハッシュタグ、ミックスプレイリスト
- チャンネルページ（動画・ショート・プレイリスト・コミュニティ・概要の
  タブ切り替え、チャンネル内検索）

### ライブラリ（ブラウザ内に保存）

- チャンネル登録、視聴履歴、お気に入り、カスタムプレイリスト
- JSON 形式のインポート / エクスポート

### ダウンロード

- `/dl` で URL を解析し、映像+音声 / 映像のみ / 音声のみ /
  サムネイルなどの形式へのリンクを提供
- 利用可否と回数上限はレベル仕様に従う

### その他

- **チャット**：外部チャットと、サーバー内蔵のチャットルーム
  （`/chat/room`。内容はメモリのみに保持し、再起動で消える。
  テキスト / JSON 書き出し対応）
- **簡易ブラウジング / Web プロキシ**：サイト内ブラウザと、
  別サービスとして動く Web プロキシ（SVIP / owner 向け）
- **ツール**：ゲーム、プログラミング用エディタ類、各種ユーティリティ
  （`/tool` 以下）
- **リンク集**（`/links`）：ミラーサイトのオンライン状態・バージョン確認
- **owner 管理パネル**：利用者管理、サイト設定、帯域モード、
  アクセス制御、要望（フィードバック）対応など
- **帯域管理**：月間転送量の予算に合わせた帯域モード
  （normal / limited / relaxed）と自動ガード

## 構成

本体（FastAPI）を中心に、取得・キャッシュ・認証の一部をエッジ側へ
逃がし、本体の転送量を抑える構成です。

```text
ブラウザ
   │
   ▼
FastAPI 本体（Render） ──────► Invidious インスタンス群
   │  ├─ 自前 Innertube（直結）
   │  ├─ Cloudflare Worker「abe」+ KV（認証・設定・キャッシュ・チャット等）
   │  ├─ Vercel Edge（予備ルート：プレイヤー / 検索）
   │  ├─ GAS 中継
   │  └─ companion（Invidious companion / 自宅 PC 中継）
   │
   └─ Web プロキシ別サービス（Scramjet + Bare v3、HTTP のみ）
```

| コンポーネント | 役割 |
| --- | --- |
| FastAPI 本体（`main.py` / `core.py` / `routers/`） | ページ配信、検索・動画情報・ストリーム取得の統括、レベル制限の適用、owner 管理 |
| Cloudflare Worker「abe」（`cloudflare-worker/`） | 個人ユーザー認証とレベル管理、サイト設定・セッション世代、動画情報 / サムネイルのキャッシュ、チャット、視聴・DL 回数カウント。KV は設定用 `ABE_CONFIG` とキャッシュ用 `ABE_CACHE` の 2 つ |
| Vercel Edge（`vercel-edge/`） | Worker の予備ルート。プレイヤー取得と検索を Edge Functions で提供 |
| Web プロキシ別サービス（`proxy-service/`） | Scramjet + Bare v3（HTTP のみ、WebSocket 不使用）の独立アプリ。本体が発行する短寿命の署名付きトークンで認証し、帯域を本体から切り離す |
| companion | Invidious companion によるストリーム取得。本体サービス内での起動と、外部ホスト（自宅 PC 等）への中継の両方に対応。外部 companion が止まっていても通常運転できる設計 |
| 玄関プロキシ（`gateway.py`） | 将来の自宅サーバー移行に備えた任意機能。転送先が落ちたら本体自身が応答し、復旧したら自動で戻る。環境変数未設定時は無効 |
| NAS 保存層（`nas_storage.py`） | 任意機能。保存先ディレクトリが設定された場合のみ有効で、未設定時は安全に無効化される |

## 再生経路

再生・動画情報の取得は、経路を**直列フェイルオーバー**で試します
（並列レースはしません）。

- **auto（既定）**：自前 Innertube（直結）→ Vercel → Cloudflare
  Worker → GAS の順に試し、成功した経路で再生する
- **単一選択**：SVIP / owner は経路を 1 つだけ選んで固定できる
  （一般 / VIP は auto 固定）
- **Invidious インスタンス**：動画情報・検索などの取得先として
  複数インスタンスを順に試す。失敗したインスタンスは一定時間
  自動で後回しにし、成功すれば即復帰する（健全性記録）
- **companion / その他の取得元**：状況に応じてフォールバックとして
  使う。単一の取得元が失敗した場合は auto 経路へ逃げる

検索も同様に、Worker → Vercel → GAS などの複数経路で
フォールバックします。

## レベル仕様

利用者は owner が個人ごとに発行するアカウントでログインし、
人ごとにレベルが設定されます（共有合言葉方式は移行期間として併存）。

| 項目 | 一般 | VIP | SVIP | owner |
| --- | --- | --- | --- | --- |
| 視聴回数 | 5回/日 | 50回/日 | 無制限 | 無制限 |
| 画質上限 | 144p | 720p | 無制限 | 無制限 |
| 音質 | 最低のみ | 無制限 | 無制限 | 無制限 |
| ダウンロード | 不可 | 10回/日 | 30回/日 | 無制限 |
| 通信制限 | あり（再生開始に遅延） | なし | なし | なし |
| 経路の単一選択 | 不可（auto 固定） | 不可（auto 固定） | 可 | 可 |
| Web プロキシ | 不可 | 不可 | 可 | 可 |
| サイト管理 | 不可 | 不可 | 不可 | 可 |

- 一般レベルは意図的に強く制限する方針です。
- 上限の定義は `routers/users.py` の `LEVELS` が正で、
  実際のカウントは Cloudflare Worker の KV が担います。
  値を変える場合は両側を必ず揃えてください。

## テーマ

ダークテーマ 4 種から選べます（設定画面で切替、カスタム背景にも対応）。

| テーマ | 色味 |
| --- | --- |
| Pro | ティール |
| Midnight | 紺 |
| Graphite | スレートグレー |
| Ember | アンバー |

## ページ一覧

| パス | 説明 |
| --- | --- |
| `/` | トップ |
| `/trending` | トレンド動画 |
| `/watch?v=...` | 動画視聴 |
| `/shorts/{id}` | ショートプレーヤー |
| `/search?q=...` | 検索結果 |
| `/channel?id=...` | チャンネル |
| `/playlist?list=...` | プレイリスト |
| `/hashtag?tag=...` | ハッシュタグ検索 |
| `/mix?id=...` | ミックスプレイリスト |
| `/subscriptions` | 登録チャンネル |
| `/library` | ライブラリ |
| `/dl` | ダウンローダー |
| `/browse` | 簡易ブラウジング |
| `/web-proxy` | Web プロキシ入口 |
| `/chat` / `/chat/room` | チャット / 内蔵チャットルーム |
| `/tool` | ツール集（ゲーム・エディタ等） |
| `/links` | ミラーサイト一覧 |
| `/settings` | 設定（owner 管理パネルを含む） |
| `/about` | サイト概要・更新履歴 |
| `/login` | ログイン |

## ディレクトリ構成

```text
.
├── main.py               # FastAPI アプリ本体（ミドルウェア・認証ゲート）
├── core.py               # 共通基盤（バージョン、設定取得、インスタンス管理等）
├── gateway.py            # 玄関プロキシ（任意機能・既定は無効）
├── nas_storage.py        # NAS 保存層（任意機能・既定は無効）
├── storage_backup.py     # 保存データのバックアップ関連
├── routers/              # 機能別ルーター
│   ├── pages.py          #   ページ配信
│   ├── videos/           #   視聴・検索・チャンネル・ショート・ダウンロード
│   ├── users.py          #   個人ユーザーとレベル仕様の定義
│   ├── vip.py            #   VIP / owner 認証まわり
│   ├── owner.py          #   owner 管理 API
│   ├── chat.py           #   チャット中継
│   ├── chatroom.py       #   内蔵チャットルーム
│   ├── browse.py         #   簡易ブラウジング
│   ├── web_proxy.py      #   Web プロキシ入口・トークン発行
│   ├── proxy/            #   ストリーム / サムネイルのプロキシ
│   ├── tool/             #   ツール集
│   └── health.py         #   ヘルスチェック
├── templates/            # HTML テンプレートと静的ファイル（CSS / JS）
├── cloudflare-worker/    # Cloudflare Worker「abe」と KV の定義
├── vercel-edge/          # Vercel Edge の予備ルート
├── proxy-service/        # Web プロキシ別サービス（Scramjet + Bare v3）
├── test/                 # テスト（Python / Node.js）
├── version.json          # バージョン定義（3か所一致のうちの1つ）
├── requirements.txt      # Python 依存パッケージ
└── render.yaml           # Render デプロイ設定
```

## セットアップ概要

本体だけなら、依存パッケージを入れて uvicorn で起動できます。

```bash
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 5000
```

- Python 3.12 系を想定しています（`render.yaml` 参照）。
- Worker / Vercel / Web プロキシ別サービスは、それぞれのフォルダ内の
  README に手順があります。未設定のコンポーネントは無効化され、
  本体は単体でも動作します。

### 環境変数（名前のみ）

値は各自の環境で設定してください。秘密情報はコードやリポジトリに
書かず、デプロイ先の環境変数として渡します。

| 名前 | 用途 |
| --- | --- |
| `LOGIN_PASSWORD` | 共有ログインのパスワード（移行期間用） |
| `SESSION_COOKIE_SECRET` | ログイン Cookie の署名鍵 |
| `WORKER_API_BASE_URL` / `VIP_WORKER_URL` | Cloudflare Worker の接続先 |
| `VERCEL_API_BASE_URL` | Vercel 予備ルートの接続先 |
| `GAS_INNERTUBE_URL` | GAS 中継の接続先 |
| `COMPANION_BASE_URL` / `COMPANION_BASE_URL2` / `COMPANION_SECRET` | 外部 companion の接続先と共有シークレット |
| `WEB_PROXY_SERVICE_URL` / `WEB_PROXY_TOKEN_SECRET` | Web プロキシ別サービスの接続先と共有シークレット |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET` | ログイン画面の Turnstile（任意） |
| `PROXY_TARGET_URL` / `PROXY_SHARED_SECRET` / `PROXY_REQUIRE_SECRET` | 玄関プロキシ（任意） |
| `STORAGE_DIR` | NAS 保存層の保存先（任意） |
| `PORT` | 待ち受けポート（デプロイ先が設定） |

Web プロキシ別サービス側の環境変数（`PROXY_TOKEN_SECRET` など）は
[`proxy-service/README.md`](proxy-service/README.md) を参照してください。

## 開発・運用ルール

- **バージョン**：1 回のデプロイで **+0.1** だけ上げる。
  `version.json`・`core.py` の `APP_VERSION`・
  `templates/about.html` の **3 か所を必ず一致**させる。
- **更新履歴**：変更内容はサイト内 About（`/about`）の更新履歴に
  記載する。README には履歴を溜め込まない。
- **優先順位**：安定感 ＞ 高速化 ＞ 帯域節約。
  本体の転送量を増やす変更は、エッジ側へ逃がせないか先に検討する。
- **改悪禁止**：改良のつもりが改悪になる変更は入れない。
  判断に迷う場合は検証してから入れる。
- **テスト**：`test/` に Python / Node.js のテストがある。
  変更時は関連テストを実行し、バージョン 3 か所の一致も確認する。

  ```bash
  python test/test_levels_spec.py   # 例：レベル仕様のテスト
  node test/test_chat_worker.mjs    # 例：Worker チャットのテスト
  ```

- **秘密情報**：合言葉・パスワード・API キー・内部 URL は
  コードにもドキュメントにも書かない。環境変数と KV のハッシュで
  管理する。

## クレジット

サポートしてくださった皆様に感謝します。

- [@2A_exe 様](https://github.com/c00lkimx01-creator) — UI 切り替え時の CSS 開発
- [@siawaseok 様](https://github.com/ajgpw) — しあtube 開発
- [@soranous 様](https://github.com/xerox-pro) — xerox / xerox-api 開発
- [@woolisbest 様](https://github.com/woolisbest) — Wista 開発

---

個人開発プロジェクトです。利用する各サービスの規約の範囲で
運用してください。
