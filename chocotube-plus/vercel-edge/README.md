# Vercel 予備ルート（Cloudflare Worker の予備）

Cloudflare Worker（`abe.abehiroshi-cheap.workers.dev`）が死んだ／学校で
ブロックされたときの予備として、同じ自作 API を Vercel Edge Functions
でも動かすための準備。Cloudflare が主、Vercel は予備の位置づけは変えない。

## 現状（v1.48 時点・2026-12-11 確認）

- **再生チェーンに v1.48 で復帰**（ユーザー指示）。auto の直列
  フェイルオーバー「自前Innertube（直結）→ Vercel → Cloudflare →
  GAS」の2番目として、アプリ側 `_fetch_via_vercel` が
  `/api/yt/player/:video_id` を使う。2026-12-11 に実測：
  `dQw4w9WgXcQ` は 200・streamingData あり（formats 1件＋
  adaptive 29件）、`GRPxOrTUGDM` は 502（bot 判定）で、動画に
  よって通る・通らないが混在する。通らなければ次の Cloudflare
  へ進むだけなので、2番目に置いても害はない。
  （v1.46 で一度除外したのは、1番目相当で使っていた当時は
  bot 判定の失敗が目立ったため。）
- **検索の予備ルートとしては現役**：`/api/selfsearch` の
  Worker → Vercel → GAS の2番手として配線されたまま。
  2026-12-11 に `abehiroshi-search.vercel.app/api/yt/search` を実測し、
  実データが正常に返ることを確認した（複数クエリ・絞り込み付きとも 200）。
- **このフォルダは削除しない**：新 Vercel アカウントへ移行する際の
  デプロイ元ソースになるため残置している。

## 無料枠の条件（2026-12-10 再確認）

- Hobby（$0）：個人・非商用のみ。クレカ不要。
- 毎月 100GB 転送・Edge/CDN リクエスト 100万回・Function 100万回・
  Active CPU 4時間・Provisioned Memory 360GB時間。
- `*.vercel.app` ドメインが使える。Edge Functions は無料枠に含まれる。
- 上限超過時は課金されずデプロイが一時停止する（30日待ちの場合あり）。

## 構成

- `api/yt/player/[videoId].js` — `GET /api/yt/player/:video_id`
  を Edge Function で実装（v1.43）。Worker の `/api/yt/player` と同じ形を返す
  （`{playabilityStatus, streamingData, videoDetails, _source:"vercel"}`。
  streamingData は Worker と同じ絞り込み）。Innertube へ ANDROID で直結し、
  2ホスト並列レース＋1回だけ再試行。キャッシュは Edge の Cache-Control
  （`public, max-age=300, s-maxage=3600` を付与。ただし Vercel の CDN が
  応答ヘッダから `s-maxage` を除去する挙動を確認済み。検索も同じ）。
  KV はまだ無い。注意：Vercel のファイルシステムルーティングでは
  `:video_id` 付きのパスを受けるために `[videoId].js` という動的ルート名が
  必要（`api/yt/player.js` だけでは `/api/yt/player/:video_id` は 404）。
  2026-12-10 確認：`dQw4w9WgXcQ` は 200・streamingData あり。ただし
  YouTube 側の bot 判定が Vercel の出口 IP に厳しく、他の動画
  （`GRPxOrTUGDM` 等）は `LOGIN_REQUIRED` で 502 になることが多い。
  Cloudflare（主）が通る動画でも Vercel では通らない場合がある。
  Vercel はあくまで予備で、ダメならアプリ側が GAS／直結へ進む。

## デプロイ手順（ユーザーがやる）

1. Vercel のアカウントを作る（ちゃまるは勝手にアカウントを作れない）。
2. Vercel で新規プロジェクトを作り、この `vercel-edge/` フォルダを
   デプロイする（ルートディレクトリを `vercel-edge` にする）。
3. 発行された `https://<プロジェクト名>.vercel.app` を確認する。
4. Render の環境変数 `VERCEL_API_BASE_URL` にその URL を設定する。
5. アプリ側は Worker → Vercel → GAS の順にフォールバックする
   （`routers/videos/search.py` の `/api/selfsearch` に配線済み。
   環境変数が未設定の間は動作は変わらない）。

## 残り（アカウント取得後）

- プレイヤー（`GET /api/yt/player/:video_id`）の Edge Function 化は
  v1.43 で完了（`api/yt/player/[videoId].js`、デプロイ済み・動作確認済み）。
  `routers/videos/watch.py` の `_fetch_self_innertube` も Worker → Vercel →
  GAS／直結の順に対応済み。残る課題は Vercel の出口 IP に対する
  YouTube 側の bot 判定が厳しく、通る動画が限られること（上記参照）。
  改善案（未決定）：別クライアント世代の追加等。勝手に決めず要相談。
- KV（キャッシュ・レート制限・設定）の代替は未定。候補は Vercel KV
  （Redis）または Edge Config。検索はキャッシュ無しでも動くため、
  まずはキャッシュ無しで予備として成立させる。レート制限は
  Vercel 側の Edge Config／KV が使えるようになってから検討する。
- 動作確認：デプロイ後に `https://<プロジェクト名>.vercel.app/api/yt/search?q=ずんだもん`
  が 200・20件前後を返すこと、Render の `/api/selfsearch` が Worker 停止時に
  Vercel 経由で結果を返すことを確認する。

## 注意

- ルートの `vercel.json`（Python アプリ全体のデプロイ設定）とは別物。
  このフォルダは Worker 予備ルート専用の独立プロジェクトとして扱う。
- Hobby は個人・非商用のみ（abehiroshi-cheap は個人の非商用プロジェクトのため問題なし）。
