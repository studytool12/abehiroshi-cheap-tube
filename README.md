# abehiroshi-cheap

![version](https://img.shields.io/badge/version-2.00-blue)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.136-009688?logo=fastapi&logoColor=white)

プライバシーに配慮した YouTube フロントエンド。複数の取得経路
（自前 Innertube / Cloudflare Worker / Vercel / GAS / Invidious
インスタンスなど）を自動で切り替えながら、高速で安定した動画視聴を
目指す個人開発プロジェクトです。

視聴履歴や検索履歴はサーバーに送られず、あなたの端末の中にだけ
保存されます。

**サイト： https://abehiroshi-cheap.onrender.com**

> 旧称は ChocoTube Plus。現在は **abehiroshi-cheap** に統一しています。
> サイトはログイン制で、利用者ごとにレベル（一般 / VIP / SVIP / owner）
> が設定されます。アプリ本体は [`chocotube-plus/`](chocotube-plus/)
> フォルダにあります。

## 目次

- [主な機能](#主な機能)
- [構成](#構成)
- [再生経路](#再生経路)
- [レベル仕様](#レベル仕様)
- [テーマ](#テーマ)
- [リポジトリ構成](#リポジトリ構成)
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

### ショート・検索・発見

- 縦スクロール型ショートプレーヤー（↑↓キー対応）
- 検索候補サジェスト、フィルター
  （並び順・投稿日・動画長・種別・機能・地域）
- トレンド（カテゴリー別）、ハッシュタグ、ミックスプレイリスト
- チャンネルページ（動画・ショート・プレイリスト・コミュニティ・概要の
  タブ切り替え、チャンネル内検索）

### ライブラリ・ダウンロード

- チャンネル登録、視聴履歴、お気に入り、カスタムプレイリスト
  （ブラウザ内に保存、JSON インポート / エクスポート対応）
- ダウンローダー（`/dl`）：映像+音声 / 映像のみ / 音声のみ /
  サムネイルなどの形式へのリンクを提供。利用可否と回数上限は
  レベル仕様に従う

### その他

- **チャット**：サーバー内蔵のチャットルーム
- **簡易ブラウジング / Web プロキシ**：サイト内ブラウザと、
  別サービスとして動く Web プロキシ（SVIP / owner 向け）
- **ツール集**：ゲーム、プログラミング用エディタ類、
  各種ユーティリティ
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
| FastAPI 本体（`chocotube-plus/`） | ページ配信、検索・動画情報・ストリーム取得の統括、レベル制限の適用、owner 管理 |
| Cloudflare Worker「abe」 | 個人ユーザー認証とレベル管理、サイト設定、動画情報 / サムネイルのキャッシュ、チャット、視聴・DL 回数カウント（KV 2 つ） |
| Vercel Edge | Worker の予備ルート。プレイヤー取得と検索を Edge Functions で提供 |
| Web プロキシ別サービス | Scramjet + Bare v3（HTTP のみ、WebSocket 不使用）の独立アプリ。短寿命の署名付きトークンで認証し、帯域を本体から切り離す |
| companion | Invidious companion によるストリーム取得。外部 companion が止まっていても通常運転できる設計 |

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
- 単一の取得元が失敗した場合は auto 経路へ逃げる

## レベル仕様

利用者は owner が個人ごとに発行するアカウントでログインし、
人ごとにレベルが設定されます。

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
- 上限の定義は `chocotube-plus/routers/users.py` の `LEVELS` が正で、
  実際のカウントは Cloudflare Worker の KV が担います。

## テーマ

ダークテーマ 4 種から選べます（設定画面で切替、カスタム背景にも対応）。

| テーマ | 色味 |
| --- | --- |
| Pro | ティール |
| Midnight | 紺 |
| Graphite | スレートグレー |
| Ember | アンバー |

## リポジトリ構成

```text
.
├── README.md          # このファイル
├── chocotube-plus/    # アプリ本体（FastAPI / Worker / Vercel / プロキシ等）
│   ├── main.py        #   FastAPI アプリ本体
│   ├── core.py        #   共通基盤（バージョン、設定取得、インスタンス管理等）
│   ├── routers/       #   機能別ルーター
│   ├── templates/     #   HTML テンプレートと静的ファイル（CSS / JS）
│   ├── cloudflare-worker/  # Cloudflare Worker「abe」
│   ├── vercel-edge/   #   Vercel Edge の予備ルート
│   ├── proxy-service/ #   Web プロキシ別サービス
│   ├── test/          #   テスト（Python / Node.js）
│   └── README.md      #   本体の詳細（セットアップ・環境変数・ページ一覧）
└── temp-share/        # 一時共有用
```

セットアップ手順・環境変数・ページ一覧などの詳細は
[`chocotube-plus/README.md`](chocotube-plus/README.md) を参照してください。

## 開発・運用ルール

- **バージョン**：1 回のデプロイで **+0.1** だけ上げる。
  バージョン定義の 3 か所を必ず一致させる。
- **更新履歴**：変更内容はサイト内 About（`/about`）の更新履歴に
  記載する。README には履歴を溜め込まない。
- **優先順位**：安定感 ＞ 高速化 ＞ 帯域節約。
  本体の転送量を増やす変更は、エッジ側へ逃がせないか先に検討する。
- **改悪禁止**：改良のつもりが改悪になる変更は入れない。
  判断に迷う場合は検証してから入れる。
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
