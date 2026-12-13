# Webプロキシ別サービス（Scramjet + Bare v3 / HTTPのみ）

ブラウザ内で任意サイトを閲覧できるWebプロキシを、本体サイト
（abehiroshi-cheap）とは**別サービス**として動かすための独立アプリ。
帯域を本体のRender無料枠（月5GB）から切り離すのが目的。

- フロント: Scramjet（`static/vendor/` にバージョン固定で同梱、NOTICE.md参照）
- バックエンド: Bare v3 サーバーの自前実装（`bare.py`、HTTPのみ）。
  学校iPad環境ではWebSocketが使えないため、Wisp方式ではなく
  HTTPリクエスト/レスポンスだけで完結するBare方式を採用している。
  宛先はDNS解決後のIP検証＋検証済みIPへ直接接続し、プライベート/
  ループバック等への到達（SSRF）を防ぐ
- 認証: 本体が発行する短寿命の署名付きトークン（HMAC-SHA256）。
  トークンなし・期限切れ・レベル不足（プレミアム/owner以外）は
  閲覧ページ・静的ファイル・`/bare/v3/` の全てで拒否する。
  `PROXY_TOKEN_SECRET` 未設定時は認証が一切通らない（休眠）。

## 別Renderアカウントへのデプロイ手順

1. 別Renderアカウントで Web Service を新規作成し、このリポジトリを接続する
2. Root Directory: `chocotube-plus/proxy-service`
3. Build Command: `pip install -r requirements.txt`
4. Start Command: `uvicorn app:app --host 0.0.0.0 --port $PORT --proxy-headers`
5. 環境変数を設定する（下表）。`PROXY_TOKEN_SECRET` はランダムな長い文字列を
   自分で決めて、本体側にも同じ値を設定する（チャット等に貼らない）
6. デプロイ後、`https://<別サービスのURL>/healthz` が
   `{"ok":true,"configured":true,"mode":"bare"}` を返すことを確認する
7. 本体側（abehiroshi-cheap）の環境変数に
   `WEB_PROXY_SERVICE_URL=https://<別サービスのURL>` と
   `WEB_PROXY_TOKEN_SECRET=<同じ値>` を設定して再デプロイする
8. 本体の管理パネル（設定→管理→Webプロキシ）でオンにする。
   プレミアム/ownerのサイドバーに入口が出る

`render.yaml` をBlueprintとして読ませてもよい（Root Directory設定済み）。

## 環境変数

| 名前 | 必須 | 既定 | 説明 |
|---|---|---|---|
| `PROXY_TOKEN_SECRET` | ○ | なし | 本体と共通の共有シークレット。未設定時は休眠（全拒否） |
| `MAIN_SITE_URL` | | `https://abehiroshi-cheap.onrender.com` | 「本体サイトへ戻る」リンク先 |
| `BARE_BANDWIDTH_KBPS` | | `1024` | 速度制限 KB/s（全利用者合算、0で無制限） |
| `BARE_CONCURRENCY` | | `32` | 同時接続数上限 |
| `BARE_MAX_RESPONSE_MB` | | `100` | 1レスポンスのサイズ上限 MB |
| `BARE_MONTHLY_MAX_MB` | | `4000` | 月間転送量上限 MB（プロセス内集計。再起動でリセット） |

本体側の環境変数: `WEB_PROXY_SERVICE_URL`、`WEB_PROXY_TOKEN_SECRET`。
未設定の間は入口リンクが出ず、本体は従来通り動く。

## Orange Pi での常駐（移行時）

Pi移行後はこのサービスをPi上で常駐させ、本体側の
`WEB_PROXY_SERVICE_URL` を差し替えるだけでよい。

```bash
cd chocotube-plus/proxy-service
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

systemd ユニット例（`/etc/systemd/system/abehiroshi-web-proxy.service`）:

```ini
[Unit]
Description=abehiroshi web proxy (Scramjet + Bare)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/path/to/chocotube-plus/proxy-service
EnvironmentFile=/path/to/chocotube-plus/proxy-service/.env
ExecStart=/path/to/chocotube-plus/proxy-service/.venv/bin/uvicorn app:app --host 127.0.0.1 --port 8010 --proxy-headers
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

`.env` には `PROXY_TOKEN_SECRET` と `MAIN_SITE_URL` を書く（chmod 600）。
公開経路は本体と同じ玄関構成に寄せ、このサービス自体はLAN内待受にする。
Bareサーバーはアプリ内蔵（別プロセス不要）のため、ユニットはこの1つでよい。

## セキュリティ上の前提

- 認証必須（プレミアム/owner限定）。オープンプロキシにはしない
- 宛先はDNS解決し、全IPがグローバルであることを検証してから
  検証済みIPへ直接接続する（DNSリバインディング対策）。プライベート/
  ループバック/リンクローカル/CGNAT等は遮断し、LAN・NAS・ルーター
  への到達を防ぐ。リダイレクトは追従せずクライアントへ返す
- 速度制限・同時接続数・1レスポンス上限・月間転送量上限で無料枠を守る。
  本体側トグルをオフにすれば新規入場は即止まる
  （発行済みセッションは最大60分で自然失効）
- 動画サイトのブロックリストは入れていない。帯域制限＋プレミアム
  限定＋トグルで守る設計のため
- WebSocketを使うサイト機能（チャット等のリアルタイム通信）は
  Bare方式では動かない（HTTPのみ）。学校iPadでWebSocketが使えない
  制約への割り切り
