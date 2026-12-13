# Webプロキシ別サービス（Scramjet + wisp-server-python）

ブラウザ内で任意サイトを閲覧できるWebプロキシを、本体サイト
（abehiroshi-cheap）とは**別サービス**として動かすための独立アプリ。
帯域を本体のRender無料枠（月5GB）から切り離すのが目的。

- フロント: Scramjet（`static/vendor/` にバージョン固定で同梱、NOTICE.md参照）
- バックエンド: wisp-server-python（内蔵プロセスとして自動起動・自動再起動。
  127.0.0.1 のみに待ち受け、外部からは認証付き `/wisp/` 中継経由でのみ到達可能）
- 認証: 本体が発行する短寿命の署名付きトークン（HMAC-SHA256）。
  トークンなし・期限切れ・レベル不足（プレミアム/owner以外）は
  閲覧ページ・静的ファイル・`/wisp/` の全てで拒否する。
  `PROXY_TOKEN_SECRET` 未設定時は認証が一切通らず wisp も起動しない（休眠）。

## 別Renderアカウントへのデプロイ手順

1. 別Renderアカウントで Web Service を新規作成し、このリポジトリを接続する
2. Root Directory: `chocotube-plus/proxy-service`
3. Build Command: `pip install -r requirements.txt`
4. Start Command: `uvicorn app:app --host 0.0.0.0 --port $PORT --proxy-headers`
5. 環境変数を設定する（下表）。`PROXY_TOKEN_SECRET` はランダムな長い文字列を
   自分で決めて、本体側にも同じ値を設定する（チャット等に貼らない）
6. デプロイ後、`https://<別サービスのURL>/healthz` が
   `{"ok":true,"configured":true,"wisp_running":true}` を返すことを確認する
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
| `WISP_PORT` | | `6001` | 内蔵wispの待受ポート（127.0.0.1のみ） |
| `WISP_BANDWIDTH_KBPS` | | `1024` | 帯域制限 KB/s（全利用者合算） |
| `WISP_CONNECTIONS` | | `300` | 新規接続数制限 /分（合算） |
| `WISP_SESSION_MAX_MB` | | `500` | WebSocket 1接続あたりの転送量上限 MB |
| `WISP_WS_URL` | | なし | 外部wispを使う場合の接続先（設定時は内蔵wispを起動しない） |
| `WISP_AUTOSTART` | | なし | `0` で内蔵wisp自動起動を止める（テスト用） |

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
Description=abehiroshi web proxy (Scramjet + wisp)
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
wisp は内蔵プロセスとして自動起動するため、別途wisp用ユニットは不要
（分けたい場合は `WISP_WS_URL` で外部wispを指す）。

## セキュリティ上の前提

- 認証必須（プレミアム/owner限定）。オープンプロキシにはしない
- wisp はプライベート/ループバック宛先を既定で遮断
  （`--allow-private` / `--allow-loopback` は付けない）。LAN・NAS・
  ルーターへの到達を防ぐ
- 帯域制限（`--limits`）と1接続あたり転送量上限で無料枠を守る。
  本体側トグルをオフにすれば新規入場は即止まる
  （発行済みセッションは最大60分で自然失効）
- 動画サイトのブロックリストは入れていない。wisp に宛先ドメイン
  制限機能がなく、帯域制限＋プレミアム限定＋トグルで守る設計のため
