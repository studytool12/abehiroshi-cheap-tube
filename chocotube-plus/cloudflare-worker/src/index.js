/**
 * abehiroshi-cheap 用 Cloudflare Worker（土台・Step 4）
 * =====================================================
 * 役割：Workers + KV の土台。Render へのプロキシやストリーム中継は
 * このステップでは作らない（後のステップで追加する）。
 *
 * バインドする KV 名前空間（wrangler.toml 参照）：
 *   - ABE_CACHE  : API応答・動画解析結果のキャッシュ用（Step 4 では未使用・予約）
 *   - ABE_CONFIG : 設定・パスワード類・セッション世代用
 *
 * 実装ルート：
 *   - GET  /health                  : 死活確認
 *   - GET  /status                  : 状態ページ（v1.36・公開HTML）。
 *                                     Render の生死を Worker 側で確認して表示する。
 *                                     Render が止まっても Worker は動いているので開ける。
 *   - GET  /api/status              : Render の生死を JSON で返す（v1.36）。
 *                                     /version を5秒で確認するだけの軽いもの。
 *   - POST /api/vip/upgrade         : VIP合言葉または owner 合言葉でトークンを発行
 *                                     （合言葉で role が vip / owner に決まる）
 *   - GET  /api/vip/verify          : トークンの有効確認と role の返却（Step 5＋owner）
 *   - POST /api/vip/set-passphrase  : owner 専用。VIP / owner 合言葉のハッシュを
 *                                     変更する（変更した側のトークンを全て無効化する）
 *   - POST /api/auth/check-login    : ログインパスワードの照合。KV に
 *                                     login_password_hash があればそちらが正
 *                                     （サイトからのパスワード変更用）。なければ
 *                                     configured:false を返し、アプリは環境変数を見る
 *   - POST /api/auth/set-login-hash : owner 専用。ログインパスワードのハッシュを
 *                                     変更する（同時にセッション世代を上げて全員ログアウト）
 *   - GET  /api/session/generation  : セッション世代番号を返す
 *   - POST /api/session/bump        : owner 専用。セッション世代番号を +1 し、
 *                                     ログイン中の全ユーザーを強制ログアウトする
 *   - GET  /api/site-settings       : サイト全体の設定（帯域モード・固定壁紙・
 *                                     お知らせバナー）と累計アクセス数を返す（公開）
 *   - POST /api/owner/site-config   : owner 専用。帯域モード・固定壁紙・
 *                                     サムネイル画質・お知らせバナーを変更する
 *   - GET  /api/owner/access-control: owner 専用。公開状態・IPブロック一覧・
 *                                     個人アカウント例外を返す（v1.51）
 *   - POST /api/owner/access-control: owner 専用。公開／非公開の切替、
 *                                     IPブロックの追加・解除、例外の切替（v1.51）
 *   - POST /api/stats/access        : 累計アクセス数を増やす（ログイン時にアプリが呼ぶ）
 *   - GET  /api/stats/bandwidth     : 帯域の月次累積を返す（v1.47）
 *   - POST /api/stats/bandwidth     : 帯域の月次累積を記録する（v1.47・アプリが定期的に呼ぶ）
 *   - GET  /api/cache/videoinfo/:id : 動画情報の KV キャッシュ（Step 6・8.2）
 *   - GET  /api/thumb/:video_id      : サムネイルの Cloudflare Cache 配信（8.4）
 *                                     owner の画質設定（高画質・標準・節約）で
 *                                     取りに行くファイルを変える。取得した画像
 *                                     は Cloudflare のエッジキャッシュに保存し、
 *                                     一覧表示の再取得を防ぐ
 *   - GET  /api/yt/search?q=...     : 自作 YouTube 検索 API（v1.16 予定）。
 *                                     v1.24：1ページ目の結果を KV に1時間キャッシュ。
 *   - GET  /api/yt/player/:video_id : 自作プレイヤー API（v1.22・Innertube player を Cloudflare から叩く）。
 *                                     v1.24：結果を KV に2時間キャッシュ。
 *                                     Cloudflare から YouTube の Innertube
 *                                     search API へ ANDROID で直結する。
 *                                     Render からは接続層で弾かれるため、
 *                                     Cloudflare 経由が自作検索の本命ルート
 *   - GET  /api/dl/proxy            : ダウンロードのバイト列を Cloudflare
 *                                     経由で届けるプロキシ（v1.50）。
 *                                     googlevideo の URL は解決した出口 IP に
 *                                     紐づく場合があり、ブラウザ直開きでは
 *                                     403 になるため、アプリの /download が
 *                                     カウント後にここへ誘導する。
 *   - POST /api/dl/consume          : ダウンロード回数の消費（v1.18）。
 *                                     共有 VIP は 1 日 10 回まで。個人ユーザーは
 *                                     レベル別（一般 不可／VIP 10 回／
 *                                     プレミアム 30 回）。owner は無制限で
 *                                     数えない。一般はアプリ側でも弾く。
 *                                     （v1.46 レベル確定仕様）
 *   - GET  /api/dl/status?token=... : 今日のダウンロード残り回数（v1.18）。
 *                                     共有 VIP トークンと個人トークンの両対応。
 *   - POST /api/view/consume          : 視聴回数の消費（v1.21）。
 *                                     v1.46 レベル確定仕様：一般は 1 日 5 回
 *                                     まで、VIP（共有・個人とも）は 1 日
 *                                     50 回まで、プレミアム／owner は
 *                                     無制限で数えない。一般の個人は
 *                                     userToken で個人単位、共有 VIP は
 *                                     vipToken でその人の単位、それ以外は
 *                                     原則 IP 単位で数える。
 *   - GET  /api/view/status?ip=...     : 今日の視聴残り回数（v1.21）。
 *                                     トークン無効なら Free として返す。
 *   - POST /api/feedback               : 要望の送信（v1.25・公開）。
 *                                     ブラウザから直接送る。Render は通らない。
 *                                     1件1000文字まで、IP ごとに1時間5件まで。
 *                                     KV（ABE_CONFIG）に feedback: として保存する。
 *   - GET  /api/owner/feedback        : 要望の一覧（v1.25・owner 専用）。
 *                                     owner トークン必須。free／VIP には読めない。
 *   - POST /api/owner/feedback/reply  : 要望への返信（v1.25・owner 専用）。
 *                                     返信も owner だけが読める。
 *   - POST /api/owner/feedback/read   : 要望を既読にする（v1.25・owner 専用）。
 *   - POST /api/users/login           : 個人ログイン（v1.78）。owner が発行した
 *                                     個人パスワードを照合し、個人トークン
 *                                     （30日）を発行する。パスワードは
 *                                     SHA-256 ハッシュだけを KV に保存する。
 *   - GET  /api/users/verify          : 個人トークンの検証（v1.78）。
 *                                     アプリ側が role 判定に使う。
 *   - GET  /api/owner/users           : 個人ユーザーの一覧（v1.78・owner 専用）。
 *                                     今日の視聴・DL 回数つき。ハッシュは出さない。
 *   - POST /api/owner/users           : 個人ユーザーの作成（v1.78・owner 専用）。
 *                                     生成したパスワードはこの応答で一度だけ返す。
 *   - POST /api/owner/users/update    : レベル変更・停止／再開（v1.78・owner 専用）。
 *                                     停止時はその人のトークンも全て無効化する。
 *   - POST /api/owner/users/revoke    : 個別ログアウト（v1.78・owner 専用）。
 *                                     その人のトークンだけを全て削除する。
 *   - POST /api/owner/users/reset-password : パスワード再発行（v1.78・owner 専用）。
 *                                     新パスワードを一度だけ返し、旧トークンは
 *                                     全て無効化する。任意指定可（空欄なら自動生成）。
 *   - POST /api/owner/users/delete    : 個人ユーザーの削除（owner 専用）。
 *                                     レコード・全トークン・回数カウンタを消す。
 *   - GET  /api/chat                  : 独自チャットのメッセージ取得（ログイン必須）。
 *                                     ブラウザから直接読む。Render は通らない。
 *   - POST /api/chat                  : 独自チャットへの投稿（ログイン必須）。
 *                                     VIP／owner は既存トークン、free はアプリが
 *                                     発行する proof（セッション Cookie の
 *                                     SHA-256）で認証する。v1.78：個人トークン
 *                                     でも照合し、レベル1以上は VIP バッジ扱い。
 *                                     メッセージは
 *                                     KV（ABE_CONFIG）に chat:messages として
 *                                     最新200件だけ保存する。IP ごとに
 *                                     3秒の連投制限つき。
 *                                     v2.54：写真投稿（圧縮済み data URL を
 *                                     chat:img:<id> に保存）、表示名固定
 *                                     （owner・個人アカウントはサーバー側で
 *                                     名前を固定）、owner のチャット閉鎖・
 *                                     設定（chat:config）に対応。
 *   - GET  /api/chat/image            : チャット写真の取得（ログイン必須・v2.54）。
 *   - POST /api/chat/read             : チャット既読位置の記録（ログイン必須・v2.55）。
 *                                     一覧取得の応答に reads として含まれる。
 *   - GET  /api/owner/chat            : チャット管理の状態取得（owner 専用・v2.54）。
 *   - POST /api/owner/chat/config     : チャット設定の変更（owner 専用・v2.54）。
 *   - POST /api/owner/chat/delete     : メッセージ1件の削除（owner 専用・v2.54）。
 *   - POST /api/owner/chat/clear      : メッセージ全削除（owner 専用・v2.54）。
 *   - POST /api/owner/chat/pin        : メッセージの固定／解除（owner 専用・v2.58）。
 *   - POST /api/owner/chat/mute       : 表示名の投稿禁止／解除（owner 専用・v2.58）。
 *                                     v2.58：投稿の一時停止（readOnly）・
 *                                     投稿できる最低ロール（postRole）・
 *                                     返信（引用）にも対応。
 *   - GET  /api/stats/cache           : キャッシュの HIT／MISS 数とヒット率
 *                                     （v1.28・owner 専用）。保存中の件数も返す。
 *   - POST /api/owner/cache/clear     : キャッシュを全部削除する（v1.28・owner 専用）。
 *                                     削除するとヒット率の数え直しも最初からになる。
 *   - POST /api/owner/backup/export   : NASバックアップ用。ABE_CONFIG の重要キー
 *                                     だけを JSON でエクスポートする。認証は
 *                                     X-Backup-Secret（env.BACKUP_EXPORT_SECRET
 *                                     設定時のみ有効）か owner トークン
 *                                     （Authorization: Bearer）のどちらか。
 *                                     トークン類・カウンタ類は含めない。
 *   - それ以外                       : 404
 *
 * Step 6 の考え方：
 *   - 動画情報はタイトルやサムネイルなど滅多に変わらないので 24 時間キャッシュする。
 *   - KV には 7 日間残し、「新鮮さ」は cachedAt で判定する。Render が落ちたときは
 *     期限切れのものでも返す（stale on failure）。
 *   - このエンドポイントは公開キャッシュ（返すのは公開の動画メタデータのみ）。
 *     Render への問い合わせ時に送る Cookie 値は、アプリの main.py と同じ
 *     公開の静的マーカー（GitHub の公開リポジトリに書かれている値）で、
 *     これ自体は秘密ではない。IP 単位のレートリミットで乱用を抑える。
 *
 * セキュリティの考え方：
 *   - 合言葉そのものはコードに書かない。KV に保存した SHA-256 ハッシュ
 *     （16進文字列）とだけ比較する。
 *   - VIP トークンはランダム文字列で、KV に有効期限つきで保存する。
 *   - VIP 昇格の連続失敗は同一 IP 単位で数え、短時間に繰り返すと 429 を返す。
 */

const SERVICE_NAME = "abehiroshi-cheap-api";

// VIP トークンの有効期間（30日＝秒数）。KV の expirationTtl にも同じ値を使う。
const VIP_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

// レートリミットの設定：10分間のウィンドウで失敗 5 回まで。6 回目以降は 429。
const RATE_LIMIT_WINDOW_SECONDS = 10 * 60;
const RATE_LIMIT_MAX_FAILURES = 5;

// Step 6（8.2 API レスポンスキャッシュ）の設定。
const RENDER_ORIGIN = "https://abehiroshi-cheap.onrender.com";
// アプリの AuthMiddleware を通すための Cookie 値。main.py の
// AUTH_COOKIE_VALUE と同じ公開の静的マーカー（秘密ではない）。
const RENDER_AUTH_COOKIE_VALUE = "choco_session_ok";
// 動画情報キャッシュの KV への保存期間（30日）。新鮮とみなす時間は
// v1.30 から owner の設定（site_config.ttl.videoinfo_hours、既定24時間）。
// v1.35（仕様 8.3 永続キャッシュ）：保存期間を 7日→30日に延ばし、
// 人気の動画は下のスライド更新で実質ずっと残るようにした。
const VIDEOINFO_STORE_SECONDS = 30 * 24 * 60 * 60;
// v1.35：新鮮なヒット／STALE返却のとき、保存からこの時間が過ぎていたら
// 同じ中身を保存し直して KV の期限を延ばす（スライド式の更新）。
// よく見られる動画だけ期限が延び続け、見られない動画は30日で消える。
// 書き込みは1動画あたり3日に1回までなので、KV の書き込み枠（無料1日1000回）
// を圧迫しない。cachedAt は変えないため、新鮮さの判定（既定24時間）は
// そのままで、古いデータが新鮮扱いされることはない。
const VIDEOINFO_REFRESH_AFTER_SECONDS = 3 * 24 * 60 * 60;
// 共有 VIP の 1 日あたりダウンロード回数の上限（v1.18）。
// v1.46 レベル確定仕様で 10 回（共有 VIP は VIP レベル相当）。owner は無制限。
// 個人ユーザーのレベル別上限は DL_LIMIT_BY_LEVEL（下の個人ユーザー節）で持ち、
// アプリ側 routers/users.py の LEVELS と必ず一致させること。
const DL_DAILY_LIMIT = 10;
// ダウンロード回数カウンタ（KV `dl:<token>:<JST日付>`）の保存期間（2日）。
const DL_COUNT_TTL_SECONDS = 2 * 24 * 60 * 60;

// キャッシュエンドポイントの IP 単位レートリミット：60秒に 100 回まで。
const CACHE_RATE_WINDOW_SECONDS = 60;
const CACHE_RATE_MAX_REQUESTS = 100;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({ ok: true, service: SERVICE_NAME });
    }

    // v1.36（仕様 8.10 Render停止時軽量モード）：Render の生死を
    // Cloudflare 側で確認する状態ページ。/health は Render 上にあるため
    // Render が止まると開けないが、このページは Worker 上にあるので
    // Render が止まっていても開ける。
    if (request.method === "GET" && url.pathname === "/api/status") {
      return handleRenderStatus();
    }

    if (request.method === "GET" && url.pathname === "/status") {
      return new Response(STATUS_PAGE_HTML, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    if (request.method === "POST" && url.pathname === "/api/vip/upgrade") {
      return handleVipUpgrade(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/vip/verify") {
      return handleVipVerify(request, env, url);
    }

    if (request.method === "GET" && url.pathname.startsWith("/api/cache/videoinfo/")) {
      return handleCacheVideoinfo(request, env, url, ctx);
    }

    if (request.method === "POST" && url.pathname === "/api/vip/set-passphrase") {
      return handleSetPassphrase(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/auth/check-login") {
      return handleCheckLogin(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/auth/set-login-hash") {
      return handleSetLoginHash(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/session/generation") {
      return handleSessionGeneration(env);
    }

    if (request.method === "POST" && url.pathname === "/api/session/bump") {
      return handleSessionBump(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/site-settings") {
      return handleSiteSettings(env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/site-config") {
      return handleOwnerSiteConfig(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/owner/access-control") {
      return handleOwnerAccessControlGet(request, env, url);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/access-control") {
      return handleOwnerAccessControl(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/stats/access") {
      return handleStatsAccess(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/stats/bandwidth") {
      return handleStatsBandwidthGet(request, env, url);
    }

    if (request.method === "POST" && url.pathname === "/api/stats/bandwidth") {
      return handleStatsBandwidthPost(request, env);
    }

    const thumbMatch = url.pathname.match(/^\/api\/thumb\/([A-Za-z0-9_-]{11})$/);
    if (request.method === "GET" && thumbMatch) {
      return handleThumb(request, env, thumbMatch[1]).catch((e) => jsonResponse({ ok: false, error: "thumb_error", detail: String((e && e.message) || e) }, 500));
    }

    if (request.method === "GET" && url.pathname === "/api/yt/search") {
      return handleYtSearch(request, env, ctx);
    }

    const playerMatch = url.pathname.match(/^\/api\/yt\/player\/([A-Za-z0-9_-]{11})$/);
    if (request.method === "GET" && playerMatch) {
      return handleYtPlayer(request, env, playerMatch[1], ctx);
    }

    if (request.method === "GET" && url.pathname === "/api/dl/proxy") {
      return handleDlProxy(request, env, url);
    }

    if (request.method === "POST" && url.pathname === "/api/dl/consume") {
      return handleDlConsume(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/dl/status") {
      return handleDlStatus(request, env, url);
    }

    if (request.method === "POST" && url.pathname === "/api/view/consume") {
      return handleViewConsume(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/view/status") {
      return handleViewStatus(request, env, url);
    }

    // v1.78 個人ユーザー：owner が発行する個人パスワード＋レベル制。
    // 仕様と設計は cloudflare-worker/USERS_API_SPEC.md を参照。
    if (request.method === "POST" && url.pathname === "/api/users/login") {
      return handleUserLogin(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/users/verify") {
      return handleUserVerify(request, env, url);
    }

    // v2.19 ライブラリ同期（履歴・お気に入り・登録・プレイリスト等）。
    // 個人トークン／owner トークンだけ。共有VIPは複数人で混ざるため対象外。
    if (request.method === "POST" && url.pathname === "/api/library/pull") {
      return handleLibraryPull(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/library/push") {
      return handleLibraryPush(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/owner/users") {
      return handleOwnerUsersList(request, env, url);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/users") {
      return handleOwnerUsersCreate(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/users/update") {
      return handleOwnerUsersUpdate(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/users/revoke") {
      return handleOwnerUsersRevoke(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/users/reset-password") {
      return handleOwnerUsersResetPassword(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/users/delete") {
      return handleOwnerUsersDelete(request, env);
    }

    // v1.25 要望送信機能：ブラウザから直接送るため CORS（プリフライト）も受ける。
    if (request.method === "OPTIONS" && url.pathname === "/api/feedback") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (request.method === "POST" && url.pathname === "/api/feedback") {
      return handleFeedback(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/owner/feedback") {
      return handleOwnerFeedbackList(request, env, url);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/feedback/reply") {
      return handleOwnerFeedbackReply(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/feedback/read") {
      return handleOwnerFeedbackRead(request, env);
    }

    // 独自チャット：ブラウザから直接読み書きするため CORS（プリフライト）も受ける。
    if (request.method === "OPTIONS"
        && (url.pathname === "/api/chat" || url.pathname === "/api/chat/read")) {
      return new Response(null, { status: 204, headers: chatCorsHeaders() });
    }

    if (request.method === "GET" && url.pathname === "/api/chat") {
      // KV 照合などが例外を投げても CORS なしの素の 500 にしない
      // （ブラウザからは理由不明の接続失敗にしか見えなくなる）。
      return handleChatList(request, env, url).catch(() =>
        chatJsonResponse({ ok: false, error: "chat_error" }, 500));
    }

    if (request.method === "POST" && url.pathname === "/api/chat") {
      return handleChatPost(request, env).catch(() =>
        chatJsonResponse({ ok: false, error: "chat_error" }, 500));
    }

    // v2.55 チャット既読位置の記録（ログイン必須）。失敗しても素の
    // 500 にしない（既読はベストエフォートで、チャット本体を止めない）。
    if (request.method === "POST" && url.pathname === "/api/chat/read") {
      return handleChatRead(request, env).catch(() =>
        chatJsonResponse({ ok: false, error: "chat_error" }, 500));
    }

    // v2.54 チャット写真の取得（ログイン必須）。img タグから直接読むため
    // CORS つき。失敗しても素の 500 にしない。
    if (request.method === "GET" && url.pathname === "/api/chat/image") {
      return handleChatImage(request, env, url).catch(() =>
        chatJsonResponse({ ok: false, error: "chat_error" }, 500));
    }

    // v2.54 チャット管理（owner 専用）。設定・閉鎖・削除。
    if (request.method === "GET" && url.pathname === "/api/owner/chat") {
      return handleOwnerChatGet(request, env, url);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/chat/config") {
      return handleOwnerChatConfig(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/chat/delete") {
      return handleOwnerChatDelete(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/chat/clear") {
      return handleOwnerChatClear(request, env);
    }

    // v2.58 チャット管理（owner 専用）。固定メッセージと投稿禁止。
    if (request.method === "POST" && url.pathname === "/api/owner/chat/pin") {
      return handleOwnerChatPin(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/chat/mute") {
      return handleOwnerChatMute(request, env);
    }

    // v1.28 キャッシュのヒット率と削除（owner 専用）。
    if (request.method === "GET" && url.pathname === "/api/stats/cache") {
      return handleCacheStats(request, env, url);
    }

    if (request.method === "POST" && url.pathname === "/api/owner/cache/clear") {
      return handleOwnerCacheClear(request, env);
    }

    // NASバックアップ用エクスポート。POST 以外はハンドラ側で 405 にする
    // （404 にすると経路の有無が分かりにくく、クライアントの誤りにも気づけない）。
    if (url.pathname === "/api/owner/backup/export") {
      return handleBackupExport(request, env);
    }

    return jsonResponse({ ok: false, error: "not_found" }, 404);
  },
};

/**
 * POST /api/vip/upgrade
 * リクエスト JSON: { "passphrase": "合言葉" }
 * VIP 合言葉なら role "vip"、owner 合言葉なら role "owner" のトークンを発行する。
 * 同じ入力欄から両方の昇格ができる（設定画面の VIP タブ）。
 * 成功: { ok: true, token: "<ランダム文字列>", expiresAt: <UNIX秒>, role: "vip"|"owner" }
 * 合言葉が違う: 403 { ok: false, error: "invalid_passphrase" }
 * 短時間の連続失敗: 429 { ok: false, error: "rate_limited" }
 */
async function handleVipUpgrade(request, env) {
  const clientIp = getClientIp(request);
  const rateKey = `vip_rate:${clientIp}`;

  // レートリミット確認：失敗回数が上限に達していたら 429。
  const rate = await readRateCounter(env, rateKey);
  if (rate.count >= RATE_LIMIT_MAX_FAILURES) {
    return jsonResponse({ ok: false, error: "rate_limited" }, 429);
  }

  let body;
  try {
    body = await request.json();
  } catch (_e) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }

  const passphrase = body && typeof body.passphrase === "string" ? body.passphrase : "";
  if (!passphrase) {
    await recordRateFailure(env, rateKey, rate);
    return jsonResponse({ ok: false, error: "invalid_passphrase" }, 403);
  }

  // KV に保存されたハッシュと照合する。合言葉そのものはここに書かない。
  // VIP と owner の両方のハッシュを見て、どちらに一致するかで role を決める。
  const vipHash = await env.ABE_CONFIG.get("vip_passphrase_hash");
  const ownerHash = await env.ABE_CONFIG.get("owner_passphrase_hash");
  if (!vipHash && !ownerHash) {
    // どちらも未登録＝昇格は受け付けられない状態。
    return jsonResponse({ ok: false, error: "vip_not_configured" }, 503);
  }

  const inputHash = await sha256Hex(passphrase);
  let role = null;
  if (vipHash && timingSafeEqual(inputHash, vipHash.trim().toLowerCase())) {
    role = "vip";
  } else if (ownerHash && timingSafeEqual(inputHash, ownerHash.trim().toLowerCase())) {
    role = "owner";
  }
  if (!role) {
    await recordRateFailure(env, rateKey, rate);
    return jsonResponse({ ok: false, error: "invalid_passphrase" }, 403);
  }

  // 一致：トークンを発行して KV に保存する。成功時は失敗カウンタを消す。
  const token = randomToken(32);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresAt = nowSeconds + VIP_TOKEN_TTL_SECONDS;
  const tokenRecord = JSON.stringify({ issuedAt: nowSeconds, expiresAt, role });
  await env.ABE_CONFIG.put(`vip_tokens:${token}`, tokenRecord, {
    expirationTtl: VIP_TOKEN_TTL_SECONDS,
  });
  await env.ABE_CONFIG.delete(rateKey);

  return jsonResponse({ ok: true, token, expiresAt, role });
}

/**
 * GET /api/vip/verify
 * クエリ ?token=... または Authorization: Bearer ... でトークンを受け取り、
 * KV に有効なトークンとして残っているか確認する。
 * 有効: { ok: true, role: "vip"|"owner" } / 無効・未指定: 403 { ok: false, error: "invalid_token" }
 * アプリ側（Render）が VIP / owner 専用ルートのたびに呼ぶ想定。トークン自体の
 * 有効期限は KV の expirationTtl が管理するため、ここでは存在確認だけ行う。
 * （role のない古いトークンは "vip" として扱う。）
 */
async function handleVipVerify(request, env, url) {
  const auth = request.headers.get("Authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const token = bearer || url.searchParams.get("token") || "";
  if (!token) {
    return jsonResponse({ ok: false, error: "invalid_token" }, 403);
  }
  const record = await env.ABE_CONFIG.get(`vip_tokens:${token}`);
  if (!record) {
    return jsonResponse({ ok: false, error: "invalid_token" }, 403);
  }
  let role = "vip";
  try {
    const parsed = JSON.parse(record);
    if (parsed && (parsed.role === "vip" || parsed.role === "owner")) {
      role = parsed.role;
    }
  } catch (_e) {
    role = "vip";
  }
  return jsonResponse({ ok: true, role });
}

/**
 * JST の今日の日付（YYYY-MM-DD）。ダウンロード回数の区切りは日本時間。
 */
function jstToday() {
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
}

/**
 * トークンの role を KV から読む。"vip" / "owner" / null（無効）。
 */
async function dlTokenRole(env, token) {
  if (!token) return null;
  const record = await env.ABE_CONFIG.get(`vip_tokens:${token}`);
  if (!record) return null;
  try {
    const parsed = JSON.parse(record);
    if (parsed && (parsed.role === "vip" || parsed.role === "owner")) {
      return parsed.role;
    }
  } catch (_e) {
    return "vip";
  }
  return "vip";
}

/**
 * ダウンロード用にトークンの素性を解決する（v1.78 で個人トークン対応）。
 * 共有 owner → { kind: "owner" }（無制限）
 * 共有 VIP   → { kind: "shared", limit: DL_DAILY_LIMIT, key: "dl:<token>:<日付>" }
 * 個人       → { kind: "user", userId, level, limit: DL_LIMIT_BY_LEVEL[level],
 *               key: "dl:u:<userId>:<日付>" }
 * 無効       → null
 * 共有トークンのカウンタキーと応答形式は従来通り維持する。
 */
async function resolveDlIdentity(env, token) {
  if (!token) return null;
  const sharedRole = await dlTokenRole(env, token);
  if (sharedRole === "owner") return { kind: "owner" };
  if (sharedRole === "vip") {
    return { kind: "shared", limit: DL_DAILY_LIMIT, key: `dl:${token}:${jstToday()}` };
  }
  const rec = await resolveUserToken(env, token);
  if (!rec) return null;
  const level = USER_LEVELS.includes(rec.level) ? rec.level : 0;
  return {
    kind: "user",
    userId: rec.id,
    level,
    limit: DL_LIMIT_BY_LEVEL[level],
    key: `dl:u:${rec.id}:${jstToday()}`,
  };
}

/** DL の応答に使う role 名。個人はレベルで出し分ける。 */
function dlRoleName(identity) {
  if (identity.kind === "user") {
    return identity.level >= 2 ? "premium" : identity.level === 1 ? "vip" : "free";
  }
  return "vip";
}

/**
 * GET /api/dl/proxy?u=<googlevideo URL>&f=<ファイル名>（v1.50）
 * ダウンロードのバイト列を Cloudflare 経由で届けるプロキシ。
 *
 * 背景：googlevideo の URL は解決した出口 IP に紐づく場合があり、
 * Worker／Vercel／GAS 等のサーバー側で解決した URL をユーザーの
 * ブラウザが直接開くと 403（権限がない）になることがある（v1.49 で
 * 実測）。そこでアプリの /download が、回数カウントと権限チェックを
 * 済ませたあと、このプロキシへ 302 で誘導する。バイト列は
 * Cloudflare を通るため Render の帯域（月 5GB）は消費しない。
 * プロキシ先は googlevideo.com のホストだけに限定する（オープンプロキシ
 * 化防止）。Range はそのまま上流へ転送する。
 */
const DL_RECEIPT_TTL_SECONDS = 60 * 60;

async function _sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * v2.15 DL領収書: consume 時に発行し、プロキシで上流が失敗したとき
 * だけ1回返金する。領収書は対象URLのハッシュに束縛され、成功時に
 * 消えるため、成功後に壊れたURLで返金を引き出すことはできない。
 * 返金したら true。
 */
async function _dlReceiptSettle(env, receipt, target, success) {
  if (!receipt || !/^[0-9a-f-]{36}$/.test(receipt)) return false;
  const key = `dl:receipt:${receipt}`;
  let rec = null;
  try { rec = JSON.parse((await env.ABE_CONFIG.get(key)) || "null"); } catch (_e) {}
  if (!rec || typeof rec.key !== "string" || typeof rec.targetHash !== "string") return false;
  if ((await _sha256Hex(target)) !== rec.targetHash) return false;
  // 先に消してから処理する（二重返金の窓を最小化。KVは原子的でないため
  // 完全ではないが、並行リプレイでも通常は1回に収まる）。
  await env.ABE_CONFIG.delete(key);
  if (success) return false;
  const raw = await env.ABE_CONFIG.get(rec.key);
  const used = raw === null ? 0 : Number(raw) || 0;
  if (used > 0) {
    await env.ABE_CONFIG.put(rec.key, String(used - 1),
      { expirationTtl: DL_COUNT_TTL_SECONDS });
  }
  return true;
}


// /api/dl/proxy はブラウザ遷移で開くため、エラーはJSONでなく
// charset付きHTMLで返す（JSONだと文字化け／download.json保存になる）。
function dlErrorPage(message, status) {
  const esc = String(message).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
  const body = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>ダウンロードできません</title><style>`
    + `body{font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif;margin:0;padding:48px 20px;background:#f2f2f7;color:#1c1c1e}`
    + `.card{max-width:480px;margin:0 auto;background:#fff;border-radius:20px;padding:28px 24px;box-shadow:0 8px 32px rgba(0,0,0,.08)}`
    + `h1{font-size:20px;margin:0 0 12px}p{font-size:15px;line-height:1.7;margin:0 0 20px;color:#3a3a3c}`
    + `a{display:inline-block;background:#007aff;color:#fff;text-decoration:none;border-radius:12px;padding:12px 20px;font-size:15px;font-weight:600}`
    + `@media(prefers-color-scheme:dark){body{background:#000;color:#fff}.card{background:#1c1c1e}p{color:#d1d1d6}}`
    + `</style></head><body><div class="card"><h1>ダウンロードできません</h1>`
    + `<p>${esc}</p><a href="javascript:history.back()">戻る</a></div></body></html>`;
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}

async function handleDlProxy(request, env, url) {
  const target = url.searchParams.get("u") || "";
  const receipt = url.searchParams.get("r") || "";
  const filename = (url.searchParams.get("f") || "download").slice(0, 200);
  let parsed;
  try {
    parsed = new URL(target);
  } catch (_e) {
    return dlErrorPage("このURLはダウンロードできません。ダウンロードページから解析し直してください。", 400);
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || !(host === "googlevideo.com" || host.endsWith(".googlevideo.com"))) {
    return dlErrorPage("このURLはダウンロードできません。ダウンロードページから解析し直してください。", 400);
  }
  const headers = {};
  const range = request.headers.get("Range");
  if (range) headers["Range"] = range;
  let upstream;
  try {
    upstream = await fetch(parsed.toString(), { headers, redirect: "follow" });
  } catch (_e) {
    const refunded = await _dlReceiptSettle(env, receipt, target, false);
    return dlErrorPage("ダウンロード元に接続できませんでした。ダウンロードページから解析し直してください。" + (refunded ? "（ダウンロード回数は返金しました）" : ""), 502);
  }
  if (!upstream.ok) {
    // 上流エラー（URL期限切れの403等）の本文を attachment で返すと、
    // エラーページが動画ファイルとして保存されてしまう。理由が
    // 分かるJSONエラーにして、本文は読まずに捨てる。
    try { if (upstream.body) await upstream.body.cancel(); } catch (_e) {}
    const refunded = await _dlReceiptSettle(env, receipt, target, false);
    return dlErrorPage(`ダウンロード元がエラー（HTTP ${upstream.status}）を返しました。ストリームの有効期限が切れている可能性があるため、ダウンロードページから解析し直してください。` + (refunded ? "（ダウンロード回数は返金しました）" : ""), 502);
  }
  const upstreamType = (upstream.headers.get("content-type") || "")
    .split(";")[0].trim().toLowerCase();
  if (upstreamType === "text/html" || upstreamType === "application/json"
      || upstreamType === "text/plain") {
    // エラーページ／JSONを動画ファイルとして保存させない。
    try { if (upstream.body) await upstream.body.cancel(); } catch (_e) {}
    const refunded = await _dlReceiptSettle(env, receipt, target, false);
    return dlErrorPage("ダウンロード元が動画ではなくエラーページを返しました。ダウンロードページから解析し直してください。" + (refunded ? "（ダウンロード回数は返金しました）" : ""), 502);
  }
  const respHeaders = new Headers();
  respHeaders.set(
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  for (const name of ["content-type", "content-length", "content-range", "accept-ranges"]) {
    const v = upstream.headers.get(name);
    if (v) respHeaders.set(name, v);
  }
  // 上流成功が確定したので領収書を消す（成功後の返金リプレイ防止）。
  // Range 再要求で失敗しても、アプリ側の10分二重消費防止で再試行は無料。
  await _dlReceiptSettle(env, receipt, target, true);
  respHeaders.set("Cache-Control", "private, no-store");
  return new Response(upstream.body, { status: upstream.status, headers: respHeaders });
}

/**
 * POST /api/dl/consume（v1.18）
 * リクエスト JSON: { "token": "共有 VIP/owner トークン or 個人トークン" }
 * 上限まで 1 回消費して残りを返す。上限到達時は allowed:false。
 * owner は数えずに常に許可。トークン無効は 403。
 * 上限は素性で決まる：共有 VIP は DL_DAILY_LIMIT（10）、
 * 個人はレベル別（一般 0＝常に不可／VIP 10／プレミアム 30）。
 */
async function handleDlConsume(request, env) {
  let body = {};
  try {
    body = await request.json();
  } catch (_e) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const token = String(body.token || "").trim();
  const identity = await resolveDlIdentity(env, token);
  if (!identity) {
    return jsonResponse({ ok: false, error: "invalid_token" }, 403);
  }
  if (identity.kind === "owner") {
    return jsonResponse({ ok: true, allowed: true, unlimited: true, role: "owner" });
  }
  const role = dlRoleName(identity);
  const extra = identity.kind === "user" ? { level: identity.level } : {};
  const raw = await env.ABE_CONFIG.get(identity.key);
  const used = raw === null ? 0 : Number(raw) || 0;
  if (used >= identity.limit) {
    return jsonResponse({ ok: true, allowed: false, used, remaining: 0, limit: identity.limit, role, ...extra });
  }
  await env.ABE_CONFIG.put(identity.key, String(used + 1), { expirationTtl: DL_COUNT_TTL_SECONDS });
  // v2.15: アプリが対象URLハッシュを渡したときだけ領収書を発行する。
  let receipt = null;
  const targetHash = String(body.targetHash || "");
  if (/^[0-9a-f]{64}$/.test(targetHash)) {
    receipt = crypto.randomUUID();
    await env.ABE_CONFIG.put(`dl:receipt:${receipt}`,
      JSON.stringify({ key: identity.key, targetHash }),
      { expirationTtl: DL_RECEIPT_TTL_SECONDS });
  }
  return jsonResponse({ ok: true, allowed: true, used: used + 1, remaining: identity.limit - (used + 1), limit: identity.limit, role, receipt, ...extra });
}

/**
 * GET /api/dl/status?token=...（v1.18）
 * 今日のダウンロード残り回数を返す。トークン無効・未指定は Free として返す。
 * v1.78：個人トークンの場合はその人のレベル別上限で返す。
 */
async function handleDlStatus(request, env, url) {
  const token = (url.searchParams.get("token") || "").trim();
  const identity = await resolveDlIdentity(env, token);
  if (!identity) {
    return jsonResponse({ ok: true, role: "free", used: 0, remaining: 0, limit: 0 });
  }
  if (identity.kind === "owner") {
    return jsonResponse({ ok: true, role: "owner", unlimited: true, used: 0, remaining: null, limit: null });
  }
  const raw = await env.ABE_CONFIG.get(identity.key);
  const used = raw === null ? 0 : Number(raw) || 0;
  const extra = identity.kind === "user" ? { level: identity.level } : {};
  return jsonResponse({ ok: true, role: dlRoleName(identity), used, remaining: Math.max(0, identity.limit - used), limit: identity.limit, ...extra });
}

/**
 * 視聴回数カウンタ（v1.21）
 * v1.46 レベル確定仕様：上限はレベルで決まる。
 *   一般      ：1 日 5 回まで（VIEW_DAILY_LIMIT）
 *   VIP       ：1 日 50 回まで（個人・共有とも。VIEW_LIMIT_BY_LEVEL[1] /
 *               SHARED_VIP_VIEW_DAILY_LIMIT）
 *   プレミアム／owner：無制限（数えない）
 * 数える単位：個人ユーザーは userToken でその人単位
 * （view:u:<userId>:<日付>）、共有 VIP は vipToken でその人の単位
 * （view:s:<token>:<日付>、DL の dl:<token>:<日付> と同じ方式）、
 * それ以外は原則 IP 単位（view:<ip>:<日付>。一般には共有トークンが
 * ないため、アプリがクライアント IP を送る）。
 * アプリ側 routers/users.py の LEVELS と必ず一致させること。
 * アプリ側は Worker に届かないとき通す。
 */
const VIEW_DAILY_LIMIT = 5;
const VIEW_LIMIT_BY_LEVEL = { 0: 5, 1: 50, 2: null };
const SHARED_VIP_VIEW_DAILY_LIMIT = 50;
const VIEW_COUNT_TTL_SECONDS = 2 * 24 * 60 * 60;

function _viewKey(ip) {
  return `view:${ip}:${jstToday()}`;
}

/**
 * 視聴カウントの素性を解決する。
 * 個人       → { kind: "user", userId, level, limit, key }（プレミアムは limit: null）
 * 共有 owner → { kind: "owner" }（無制限）
 * 共有 VIP   → { kind: "shared", limit, key }
 * それ以外   → { kind: "ip", limit: VIEW_DAILY_LIMIT, key }（IP が無ければ null）
 */
async function resolveViewIdentity(env, { ip = "", userToken = "", vipToken = "" } = {}) {
  const uToken = String(userToken || "").trim();
  if (uToken) {
    const rec = await resolveUserToken(env, uToken);
    if (rec) {
      const level = USER_LEVELS.includes(rec.level) ? rec.level : 0;
      return {
        kind: "user",
        userId: rec.id,
        level,
        limit: VIEW_LIMIT_BY_LEVEL[level],
        key: `view:u:${rec.id}:${jstToday()}`,
      };
    }
  }
  const vToken = String(vipToken || "").trim();
  if (vToken) {
    const sharedRole = await dlTokenRole(env, vToken);
    if (sharedRole === "owner") return { kind: "owner", limit: null };
    if (sharedRole === "vip") {
      return {
        kind: "shared",
        limit: SHARED_VIP_VIEW_DAILY_LIMIT,
        key: `view:s:${vToken}:${jstToday()}`,
      };
    }
  }
  const addr = String(ip || "").trim();
  if (!addr) return null;
  return { kind: "ip", limit: VIEW_DAILY_LIMIT, key: _viewKey(addr) };
}

async function handleViewConsume(request, env) {
  let body = {};
  try {
    body = await request.json();
  } catch (_e) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const identity = await resolveViewIdentity(env, {
    ip: body.ip || "",
    userToken: body.userToken || "",
    vipToken: body.vipToken || "",
  });
  if (!identity) {
    return jsonResponse({ ok: false, error: "invalid_ip" }, 400);
  }
  if (identity.limit === null || identity.limit === undefined) {
    // プレミアム／owner は無制限で数えない。
    return jsonResponse({ ok: true, allowed: true, unlimited: true, used: 0, remaining: null, limit: null });
  }
  const raw = await env.ABE_CONFIG.get(identity.key);
  const used = raw === null ? 0 : Number(raw) || 0;
  if (used >= identity.limit) {
    return jsonResponse({ ok: true, allowed: false, used, remaining: 0, limit: identity.limit });
  }
  await env.ABE_CONFIG.put(identity.key, String(used + 1), { expirationTtl: VIEW_COUNT_TTL_SECONDS });
  return jsonResponse({ ok: true, allowed: true, used: used + 1, remaining: identity.limit - (used + 1), limit: identity.limit });
}

async function handleViewStatus(request, env, url) {
  const identity = await resolveViewIdentity(env, {
    ip: url.searchParams.get("ip") || "",
    userToken: url.searchParams.get("userToken") || "",
    vipToken: url.searchParams.get("vipToken") || "",
  });
  if (!identity) {
    return jsonResponse({ ok: true, used: 0, remaining: VIEW_DAILY_LIMIT, limit: VIEW_DAILY_LIMIT });
  }
  if (identity.limit === null || identity.limit === undefined) {
    return jsonResponse({ ok: true, unlimited: true, used: 0, remaining: null, limit: null });
  }
  const raw = await env.ABE_CONFIG.get(identity.key);
  const used = raw === null ? 0 : Number(raw) || 0;
  return jsonResponse({ ok: true, used, remaining: Math.max(0, identity.limit - used), limit: identity.limit });
}

/**
 * 個人ユーザー（v1.78）
 * owner が使う人ごとに個人パスワードを発行し、レベル（0=一般 / 1=VIP /
 * 2=プレミアム）を持たせる。パスワードは SHA-256 ハッシュだけを KV に
 * 保存し、平文は保存しない。生成したパスワードは作成・再発行の応答で
 * 一度だけ返し、それ以外では誰にも見せない（owner の一覧にも出さない）。
 * 仕様は cloudflare-worker/USERS_API_SPEC.md を参照。
 */
const USER_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
// レベルごとの 1 日あたりダウンロード上限。一般は 0（ダウンロード不可）。
// アプリ側 routers/users.py の LEVELS と必ず一致させること。
const DL_LIMIT_BY_LEVEL = { 0: 0, 1: 10, 2: 30 };
const USER_LEVELS = [0, 1, 2];

// owner が任意指定する個人パスワードの長さ（アプリ側 _valid_secret と一致）。
const USER_PASSWORD_MIN_LENGTH = 4;
const USER_PASSWORD_MAX_LENGTH = 64;

/**
 * 個人パスワードを決める（v1.76追記）。
 * body.password が未指定・空欄（前後空白のみ含む）なら従来通り自動生成。
 * 指定があれば前後空白を取り除いて使う（ログイン側も前後空白を除去して
 * 照合するため、扱いを一致させる）。長さは 4〜64 文字。
 * 共有合言葉（VIP / owner）・ログインパスワード・他の個人ユーザーの
 * パスワードと衝突する指定は拒否する（ログイン判定が曖昧になるため）。
 * 衝突チェックはハッシュ比較のみで、平文は保存しない。
 * 戻り値: { password } または { error, status }。
 * excludeUserId: 再発行時に自分自身の現在のパスワードを衝突から外す。
 */
async function resolveUserPassword(env, body, excludeUserId = null) {
  const raw = body ? body.password : undefined;
  if (raw === undefined || raw === null) {
    return { password: generateUserPassword() };
  }
  if (typeof raw !== "string") {
    return { error: "invalid_password", status: 400 };
  }
  const password = raw.trim();
  if (!password) {
    return { password: generateUserPassword() };
  }
  const length = [...password].length;
  if (length < USER_PASSWORD_MIN_LENGTH) {
    return { error: "password_too_short", status: 400 };
  }
  if (length > USER_PASSWORD_MAX_LENGTH) {
    return { error: "password_too_long", status: 400 };
  }
  const inputHash = await sha256Hex(password);
  const sharedKeys = ["vip_passphrase_hash", "owner_passphrase_hash", "login_password_hash"];
  for (const key of sharedKeys) {
    const stored = await env.ABE_CONFIG.get(key);
    if (stored && timingSafeEqual(inputHash, String(stored).trim().toLowerCase())) {
      return { error: "password_conflict", status: 409 };
    }
  }
  const records = await listUserRecords(env);
  for (const rec of records) {
    if (excludeUserId && rec.id === excludeUserId) continue;
    if (timingSafeEqual(inputHash, String(rec.hash).trim().toLowerCase())) {
      return { error: "password_conflict", status: 409 };
    }
  }
  return { password };
}

/** 人が読み間違えにくい文字だけで個人パスワード（12文字）を生成する。 */
function generateUserPassword() {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const out = [];
  while (out.length < 12) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b >= 256 - (256 % alphabet.length)) continue; // 偏り防止の棄却サンプリング
      out.push(alphabet[b % alphabet.length]);
      if (out.length >= 12) break;
    }
  }
  return out.join("");
}

/** 個人ユーザーのレコードを全件読む（数十人規模の想定）。 */
async function listUserRecords(env) {
  const records = [];
  let cursor;
  for (let page = 0; page < 5; page++) {
    const listed = await env.ABE_CONFIG.list({ prefix: "users:", cursor, limit: 100 });
    for (const entry of listed.keys || []) {
      try {
        const raw = await env.ABE_CONFIG.get(entry.name);
        if (!raw) continue;
        const rec = JSON.parse(raw);
        if (rec && typeof rec.id === "string" && typeof rec.hash === "string") {
          records.push(rec);
        }
      } catch (_e) { /* 壊れたレコードは飛ばす */ }
    }
    if (listed.list_complete || !listed.cursor) break;
    cursor = listed.cursor;
  }
  return records;
}

/** IPアドレスとして妥当な文字列か（アプリ側で正規化済みの値の受け入れ検査）。 */
function isPlausibleIp(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return value.split(".").every((part) => Number(part) <= 255);
  }
  // IPv6（圧縮表記を含む）。16進とコロン・ドット（IPv4埋め込み）だけを許す。
  return value.includes(":") && /^[0-9a-fA-F:.]+$/.test(value);
}

function parseIpv4(value) {
  if (typeof value !== "string") return null;
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d*)$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    octets.push(octet);
  }
  return octets;
}

function parseIpv6(value) {
  if (typeof value !== "string" || !value.includes(":") || value.includes("%")) {
    return null;
  }
  let text = value;
  if (text.includes(".")) {
    const lastColon = text.lastIndexOf(":");
    if (lastColon < 0) return null;
    const octets = parseIpv4(text.slice(lastColon + 1));
    if (!octets) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (part) => {
    if (part === "") return [];
    const groups = [];
    for (const group of part.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
      groups.push(parseInt(group, 16));
    }
    return groups;
  };
  if (halves.length === 1) {
    const groups = parseGroups(halves[0]);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = parseGroups(halves[0]);
  const right = parseGroups(halves[1]);
  if (!left || !right || left.length + right.length >= 8) return null;
  return [
    ...left,
    ...Array(8 - left.length - right.length).fill(0),
    ...right,
  ];
}

function formatIpv6(groups) {
  let bestStart = -1;
  let bestLength = 0;
  let currentStart = -1;
  let currentLength = 0;
  groups.forEach((group, index) => {
    if (group === 0) {
      if (currentStart < 0) currentStart = index;
      currentLength++;
      if (currentLength > bestLength) {
        bestStart = currentStart;
        bestLength = currentLength;
      }
    } else {
      currentStart = -1;
      currentLength = 0;
    }
  });
  const hex = groups.map((group) => group.toString(16));
  if (bestLength < 2) return hex.join(":");
  const left = hex.slice(0, bestStart).join(":");
  const right = hex.slice(bestStart + bestLength).join(":");
  return `${left}::${right}`;
}

/**
 * IPブロック対象をアプリ側 core.normalize_block_target と同じ形へ正規化する。
 * 単一IP、CIDR（203.0.113.0/24 / 2001:db8::/32）、IPv4末尾ドット
 * （203.0.113. = /24、203.0. = /16）を受け付ける。広すぎる指定を防ぐため
 * IPv4 は /16〜/32、IPv6 は /32〜/128 だけを許可する。
 */
function normalizeBlockedTarget(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > 80) return null;

  if (text.endsWith(".") && !text.includes(":") && !text.includes("/")) {
    const parts = text.slice(0, -1).split(".");
    if (parts.length !== 2 && parts.length !== 3) return null;
    const octets = [];
    for (const part of parts) {
      if (!/^(0|[1-9]\d*)$/.test(part) || Number(part) > 255) return null;
      octets.push(Number(part));
    }
    while (octets.length < 4) octets.push(0);
    return `${octets.join(".")}/${parts.length * 8}`;
  }

  if (text.includes("/")) {
    const slash = text.lastIndexOf("/");
    const addressText = text.slice(0, slash);
    const prefixText = text.slice(slash + 1);
    if (!/^\d+$/.test(prefixText)) return null;
    const prefixLength = Number(prefixText);
    const ipv4 = parseIpv4(addressText);
    if (ipv4) {
      if (prefixLength < 16 || prefixLength > 32) return null;
      if (prefixLength === 32) return ipv4.join(".");
      const network = ipv4.map((octet, index) => {
        const bits = Math.max(0, Math.min(8, prefixLength - index * 8));
        const mask = bits === 0 ? 0 : (0xff << (8 - bits)) & 0xff;
        return octet & mask;
      });
      return `${network.join(".")}/${prefixLength}`;
    }
    const ipv6 = parseIpv6(addressText);
    if (!ipv6 || prefixLength < 32 || prefixLength > 128) return null;
    if (prefixLength === 128) return formatIpv6(ipv6);
    const network = ipv6.map((group, index) => {
      const bits = Math.max(0, Math.min(16, prefixLength - index * 16));
      const mask = bits === 0 ? 0 : (0xffff << (16 - bits)) & 0xffff;
      return group & mask;
    });
    return `${formatIpv6(network)}/${prefixLength}`;
  }

  const ipv4 = parseIpv4(text);
  if (ipv4) return ipv4.join(".");
  const ipv6 = parseIpv6(text);
  return ipv6 ? formatIpv6(ipv6) : null;
}

/** 接続IP履歴を {ip, at} の配列（直近5件）に整える。 */
function cleanIpHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (item && isPlausibleIp(item.ip) && typeof item.at === "string") {
      out.push({
        ip: item.ip, at: item.at,
        ua: typeof item.ua === "string" ? item.ua.slice(0, 300) : "",
        country: typeof item.country === "string" ? item.country.slice(0, 8) : "",
      });
    }
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * 個人ユーザーの接続IPを記録する（v1.51）。最終接続IPと直近の異なるIP
 * 5件までの履歴を持つ。記録が変わったときだけ true を返す（呼び出し側は
 * true のときだけ KV へ書き戻し、書き込みを増やさない）。
 */
function recordUserIp(rec, ip, ua = "", country = "") {
  // 2026-12-21 owner要望「さらに詳しい情報も取得できるように」:
  // IPに加えて端末情報（User-Agent）と国コードも記録する。
  ua = typeof ua === "string" ? ua.slice(0, 300) : "";
  country = typeof country === "string" ? country.slice(0, 8) : "";
  let dirty = false;
  if (ua && rec.lastUa !== ua) { rec.lastUa = ua; dirty = true; }
  if (country && rec.lastCountry !== country) {
    rec.lastCountry = country; dirty = true;
  }
  if (!isPlausibleIp(ip)) return dirty;
  const nowIso = new Date().toISOString();
  const history = cleanIpHistory(rec.ipHistory);
  const last = history[0];
  const stale = !rec.lastIpAt || Date.now() - Date.parse(rec.lastIpAt) > 60 * 60 * 1000;
  if (rec.lastIp === ip && last && last.ip === ip && !stale) return dirty;
  rec.lastIp = ip;
  rec.lastIpAt = nowIso;
  rec.ipHistory = [{ ip, at: nowIso, ua, country },
    ...history.filter((h) => h.ip !== ip)].slice(0, 5);
  return true;
}

/** owner 向けに返す形（ハッシュは絶対に含めない）。 */
function publicUser(rec, extra = {}) {
  return {
    id: rec.id,
    name: rec.name,
    level: USER_LEVELS.includes(rec.level) ? rec.level : 0,
    disabled: rec.disabled === true,
    createdAt: rec.createdAt || null,
    lastLoginAt: rec.lastLoginAt || null,
    // v2.70: 最終アクセス（トークン検証のたびに最大10分間隔で更新）。
    // ログインは30日クッキーで再入力が滅多にないため、最終ログイン
    // だけでは活動が見えなかった。
    lastSeenAt: typeof rec.lastSeenAt === "string" ? rec.lastSeenAt : null,
    loginCount: rec.loginCount || 0,
    // v1.51: 最終接続IPと直近の接続IP履歴（owner の管理用）。
    lastIp: isPlausibleIp(rec.lastIp) ? rec.lastIp : null,
    lastIpAt: typeof rec.lastIpAt === "string" ? rec.lastIpAt : null,
    lastUa: typeof rec.lastUa === "string" ? rec.lastUa.slice(0, 300) : "",
    lastCountry: typeof rec.lastCountry === "string" ? rec.lastCountry.slice(0, 8) : "",
    ipHistory: cleanIpHistory(rec.ipHistory),
    ...extra,
  };
}

/** 個人トークンを検証し、ユーザーレコードを返す。無効・停止中は null。 */
async function resolveUserToken(env, token) {
  if (!token) return null;
  const raw = await env.ABE_CONFIG.get(`user_tokens:${token}`);
  if (!raw) return null;
  let userId = "";
  try {
    userId = JSON.parse(raw).userId || "";
  } catch (_e) {
    return null;
  }
  if (!userId) return null;
  const recRaw = await env.ABE_CONFIG.get(`users:${userId}`);
  if (!recRaw) return null;
  try {
    const rec = JSON.parse(recRaw);
    if (!rec || rec.disabled === true) return null;
    return rec;
  } catch (_e) {
    return null;
  }
}

/** その人の個人トークンをすべて削除する（個別ログアウト）。削除数を返す。 */
async function revokeUserTokens(env, userId) {
  let revoked = 0;
  let cursor;
  for (let page = 0; page < 5; page++) {
    const listed = await env.ABE_CONFIG.list({ prefix: "user_tokens:", cursor, limit: 100 });
    for (const entry of listed.keys || []) {
      try {
        const raw = await env.ABE_CONFIG.get(entry.name);
        if (!raw) continue;
        if (JSON.parse(raw).userId === userId) {
          await env.ABE_CONFIG.delete(entry.name);
          revoked++;
        }
      } catch (_e) { /* 壊れたトークンは飛ばす */ }
    }
    if (listed.list_complete || !listed.cursor) break;
    cursor = listed.cursor;
  }
  return revoked;
}

/**
 * POST /api/users/login
 * リクエスト JSON: { "passphrase": "個人パスワード" }
 * 成功: { ok: true, token, expiresAt, user: { id, name, level } }
 * 失敗（違う・停止中）: 403 { ok: false, error: "invalid_passphrase" }
 * 短時間の連続失敗: 429 { ok: false, error: "rate_limited" }
 * 最終ログイン日時とログイン回数をレコードに記録する（活動監視用）。
 */
async function handleUserLogin(request, env) {
  const clientIp = getClientIp(request);
  const rateKey = `user_rate:${clientIp}`;
  const rate = await readRateCounter(env, rateKey);
  if (rate.count >= RATE_LIMIT_MAX_FAILURES) {
    return jsonResponse({ ok: false, error: "rate_limited" }, 429);
  }
  let body;
  try {
    body = await request.json();
  } catch (_e) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const passphrase = body && typeof body.passphrase === "string" ? body.passphrase : "";
  if (!passphrase) {
    await recordRateFailure(env, rateKey, rate);
    return jsonResponse({ ok: false, error: "invalid_passphrase" }, 403);
  }
  const inputHash = await sha256Hex(passphrase);
  const records = await listUserRecords(env);
  const rec = records.find((r) => timingSafeEqual(inputHash, String(r.hash).trim().toLowerCase()));
  if (!rec || rec.disabled === true) {
    await recordRateFailure(env, rateKey, rate);
    return jsonResponse({ ok: false, error: "invalid_passphrase" }, 403);
  }
  const token = randomToken(32);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresAt = nowSeconds + USER_TOKEN_TTL_SECONDS;
  await env.ABE_CONFIG.put(
    `user_tokens:${token}`,
    JSON.stringify({ userId: rec.id, issuedAt: nowSeconds, expiresAt }),
    { expirationTtl: USER_TOKEN_TTL_SECONDS },
  );
  rec.lastLoginAt = new Date().toISOString();
  rec.lastSeenAt = rec.lastLoginAt;
  rec.loginCount = (rec.loginCount || 0) + 1;
  // v1.51: アプリが渡した実クライアントIPを最終接続IPとして記録する
  // （このリクエスト自体はアプリサーバー経由のため、接続元では分からない）。
  recordUserIp(rec, body && typeof body.ip === "string" ? body.ip : "",
    body && typeof body.ua === "string" ? body.ua : "",
    body && typeof body.country === "string" ? body.country : "");
  await env.ABE_CONFIG.put(`users:${rec.id}`, JSON.stringify(rec));
  await env.ABE_CONFIG.delete(rateKey);
  return jsonResponse({
    ok: true,
    token,
    expiresAt,
    user: { id: rec.id, name: rec.name, level: USER_LEVELS.includes(rec.level) ? rec.level : 0 },
  });
}

/**
 * GET /api/users/verify?token=...（Authorization: Bearer でも可）
 * 有効: { ok: true, user: { id, name, level } } / 無効: 403。
 */
async function handleUserVerify(request, env, url) {
  const auth = request.headers.get("Authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const token = bearer || url.searchParams.get("token") || "";
  const rec = await resolveUserToken(env, token);
  if (!rec) {
    return jsonResponse({ ok: false, error: "invalid_token" }, 403);
  }
  // v1.51: アプリが接続IPを渡してきたら、変わったとき（または1時間以上
  // 古いとき）だけ最終接続IPを更新する。アプリ側の検証キャッシュにより
  // ここに来るのは最大でも数分ごとなので、KV 書き込みは増えない。
  // v2.70: 最終アクセスも記録する（10分以上古いときだけ書き戻す）。
  let dirty = recordUserIp(rec, url.searchParams.get("ip") || "",
    url.searchParams.get("ua") || "", url.searchParams.get("country") || "");
  const seenAt = Date.parse(rec.lastSeenAt || "");
  if (!seenAt || Date.now() - seenAt > 10 * 60 * 1000) {
    rec.lastSeenAt = new Date().toISOString();
    dirty = true;
  }
  if (dirty) {
    await env.ABE_CONFIG.put(`users:${rec.id}`, JSON.stringify(rec));
  }
  return jsonResponse({
    ok: true,
    user: { id: rec.id, name: rec.name, level: USER_LEVELS.includes(rec.level) ? rec.level : 0 },
  });
}

/**
 * v2.19 ライブラリ同期。
 * POST /api/library/pull { userToken?, token? }
 * POST /api/library/push { userToken?, token?, data, updatedAt, baseUpdatedAt }
 * 保存先は個人ユーザーごと（library:user:<id>）／owner（library:owner）。
 * 共有VIPトークンは複数人で同じ棚になってしまうため受け付けない。
 * push は楽観ロック: baseUpdatedAt が現在の updatedAt と違う場合は
 * 409 で現在の中身を返し、クライアントがマージし直して再送する
 * （別端末の更新を上書きで消さないため）。
 */
const LIBRARY_SYNC_MAX_BYTES = 512 * 1024;

async function librarySyncKey(env, body) {
  if (body && typeof body.userToken === "string" && body.userToken) {
    const rec = await resolveUserToken(env, body.userToken);
    if (rec && rec.id) return `library:user:${rec.id}`;
    return null;
  }
  if (body && typeof body.token === "string" && body.token) {
    const role = await getTokenRole(env, body.token);
    if (role === "owner") return "library:owner";
    return null;
  }
  return null;
}

async function readLibrarySync(env, key) {
  const raw = await env.ABE_CONFIG.get(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.data
        && typeof parsed.data === "object") {
      return { updatedAt: Number(parsed.updatedAt) || 0, data: parsed.data };
    }
  } catch (_e) { /* 壊れた保存は無いものとして扱う */ }
  return null;
}

async function handleLibraryPull(request, env) {
  const body = await readJsonBody(request);
  const key = await librarySyncKey(env, body || {});
  if (!key) return jsonResponse({ ok: false, error: "sync_not_available" }, 403);
  const stored = await readLibrarySync(env, key);
  if (!stored) return jsonResponse({ ok: true, exists: false, updatedAt: 0, data: null });
  return jsonResponse({ ok: true, exists: true, updatedAt: stored.updatedAt, data: stored.data });
}

async function handleLibraryPush(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const key = await librarySyncKey(env, body);
  if (!key) return jsonResponse({ ok: false, error: "sync_not_available" }, 403);
  const data = body.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return jsonResponse({ ok: false, error: "invalid_data" }, 400);
  }
  const updatedAt = Number(body.updatedAt);
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) {
    return jsonResponse({ ok: false, error: "invalid_data" }, 400);
  }
  const serialized = JSON.stringify({ updatedAt, data });
  if (serialized.length > LIBRARY_SYNC_MAX_BYTES) {
    return jsonResponse({ ok: false, error: "too_large" }, 413);
  }
  const stored = await readLibrarySync(env, key);
  const base = Number(body.baseUpdatedAt) || 0;
  if (stored && stored.updatedAt !== base) {
    return jsonResponse(
      { ok: false, error: "stale", updatedAt: stored.updatedAt, data: stored.data },
      409,
    );
  }
  await env.ABE_CONFIG.put(key, serialized);
  return jsonResponse({ ok: true, updatedAt });
}

/**
 * GET /api/owner/users（owner 専用）
 * 個人ユーザーの一覧を、今日の視聴・DL 回数つきで返す。ハッシュは出さない。
 */
async function handleOwnerUsersList(request, env, url) {
  const token = await requireOwnerTokenFromQuery(request, env, url);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const records = await listUserRecords(env);
  const today = jstToday();
  const users = [];
  for (const rec of records) {
    const viewRaw = await env.ABE_CONFIG.get(`view:u:${rec.id}:${today}`);
    const dlRaw = await env.ABE_CONFIG.get(`dl:u:${rec.id}:${today}`);
    users.push(publicUser(rec, {
      viewToday: viewRaw === null ? 0 : Number(viewRaw) || 0,
      dlToday: dlRaw === null ? 0 : Number(dlRaw) || 0,
    }));
  }
  users.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  return jsonResponse({ ok: true, users });
}

/**
 * POST /api/owner/users（owner 専用）
 * リクエスト JSON: { "token": "...", "name": "表示名", "level": 0|1|2,
 *                    "password"?: "任意指定パスワード（空欄なら自動生成）" }
 * パスワードのハッシュだけを保存する。平文はこの応答で一度だけ返す。
 * 成功: { ok: true, user: {...}, password: "<パスワード>" }
 * 指定パスワードが短すぎる・長すぎる: 400 / 既存の合言葉等と衝突: 409。
 */
async function handleOwnerUsersCreate(request, env) {
  const body = await readJsonBody(request);
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const name = body && typeof body.name === "string" ? body.name.trim() : "";
  const level = body ? body.level : null;
  if (!name || name.length > 32 || !USER_LEVELS.includes(level)) {
    return jsonResponse({ ok: false, error: "invalid_user" }, 400);
  }
  const resolved = await resolveUserPassword(env, body);
  if (resolved.error) {
    return jsonResponse({ ok: false, error: resolved.error }, resolved.status);
  }
  const password = resolved.password;
  const rec = {
    id: "u" + randomToken(8),
    name,
    hash: await sha256Hex(password),
    level,
    disabled: false,
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
    lastSeenAt: null,
    loginCount: 0,
    lastIp: null,
    lastIpAt: null,
    ipHistory: [],
  };
  await env.ABE_CONFIG.put(`users:${rec.id}`, JSON.stringify(rec));
  return jsonResponse({ ok: true, user: publicUser(rec), password });
}

/** 対象ユーザーを読む。なければ null。 */
async function findUserRecord(env, userId) {
  if (!userId || typeof userId !== "string") return null;
  try {
    const raw = await env.ABE_CONFIG.get(`users:${userId}`);
    return raw ? JSON.parse(raw) : null;
  } catch (_e) {
    return null;
  }
}

/**
 * POST /api/owner/users/update（owner 専用）
 * リクエスト JSON: { "token": "...", "id": "...", "level"?: 0|1|2, "disabled"?: bool }
 * 停止（disabled: true）にしたら、その人のトークンもすべて無効化する。
 */
async function handleOwnerUsersUpdate(request, env) {
  const body = await readJsonBody(request);
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const rec = await findUserRecord(env, body && body.id);
  if (!rec) {
    return jsonResponse({ ok: false, error: "user_not_found" }, 404);
  }
  if (body.level !== undefined) {
    if (!USER_LEVELS.includes(body.level)) {
      return jsonResponse({ ok: false, error: "invalid_user" }, 400);
    }
    rec.level = body.level;
  }
  if (body.disabled !== undefined) {
    if (typeof body.disabled !== "boolean") {
      return jsonResponse({ ok: false, error: "invalid_user" }, 400);
    }
    rec.disabled = body.disabled;
  }
  await env.ABE_CONFIG.put(`users:${rec.id}`, JSON.stringify(rec));
  if (rec.disabled === true) {
    await revokeUserTokens(env, rec.id);
  }
  return jsonResponse({ ok: true, user: publicUser(rec) });
}

/**
 * POST /api/owner/users/revoke（owner 専用）
 * リクエスト JSON: { "token": "...", "id": "..." }
 * その人のトークンだけをすべて削除する（個別ログアウト）。他の利用者や
 * 共有トークンには影響しない。成功: { ok: true, revoked: <削除数> }
 */
async function handleOwnerUsersRevoke(request, env) {
  const body = await readJsonBody(request);
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const rec = await findUserRecord(env, body && body.id);
  if (!rec) {
    return jsonResponse({ ok: false, error: "user_not_found" }, 404);
  }
  const revoked = await revokeUserTokens(env, rec.id);
  return jsonResponse({ ok: true, revoked });
}

/**
 * POST /api/owner/users/reset-password（owner 専用）
 * リクエスト JSON: { "token": "...", "id": "...",
 *                    "password"?: "任意指定パスワード（空欄なら自動生成）" }
 * 新しいパスワードのハッシュを差し替え、その人のトークンを
 * すべて無効化する。平文はこの応答で一度だけ返す。
 * 成功: { ok: true, password: "<新しいパスワード>" }
 * 指定パスワードが短すぎる・長すぎる: 400 / 既存の合言葉等と衝突: 409。
 */
async function handleOwnerUsersResetPassword(request, env) {
  const body = await readJsonBody(request);
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const rec = await findUserRecord(env, body && body.id);
  if (!rec) {
    return jsonResponse({ ok: false, error: "user_not_found" }, 404);
  }
  const resolved = await resolveUserPassword(env, body, rec.id);
  if (resolved.error) {
    return jsonResponse({ ok: false, error: resolved.error }, resolved.status);
  }
  const password = resolved.password;
  rec.hash = await sha256Hex(password);
  await env.ABE_CONFIG.put(`users:${rec.id}`, JSON.stringify(rec));
  await revokeUserTokens(env, rec.id);
  return jsonResponse({ ok: true, password });
}

/** 指定プレフィックスの KV キーを全て削除し、削除数を返す。 */
async function deleteKvByPrefix(env, prefix) {
  let deleted = 0;
  let cursor;
  for (let page = 0; page < 5; page++) {
    const listed = await env.ABE_CONFIG.list({ prefix, cursor, limit: 100 });
    for (const entry of listed.keys || []) {
      await env.ABE_CONFIG.delete(entry.name);
      deleted++;
    }
    if (listed.list_complete || !listed.cursor) break;
    cursor = listed.cursor;
  }
  return deleted;
}

/**
 * POST /api/owner/users/delete（owner 専用）
 * リクエスト JSON: { "token": "...", "id": "..." }
 * 個人ユーザーを完全に削除する: レコード・その人の全トークン・
 * 視聴／DL 回数カウンタを消す。削除後はログインできず、既存セッション
 * （個人トークン）も無効になる。owner 自身や共有合言葉には影響しない。
 * 成功: { ok: true, deleted: true, revoked: <無効化したトークン数> }
 */
async function handleOwnerUsersDelete(request, env) {
  const body = await readJsonBody(request);
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const rec = await findUserRecord(env, body && body.id);
  if (!rec) {
    return jsonResponse({ ok: false, error: "user_not_found" }, 404);
  }
  const revoked = await revokeUserTokens(env, rec.id);
  await deleteKvByPrefix(env, `view:u:${rec.id}:`);
  await deleteKvByPrefix(env, `dl:u:${rec.id}:`);
  await env.ABE_CONFIG.delete(`users:${rec.id}`);
  return jsonResponse({ ok: true, deleted: true, revoked });
}

// v1.25 要望送信機能の設定：1件1000文字まで・IP ごとに1時間5件まで・90日保存。
const FEEDBACK_MAX_LENGTH = 1000;
const FEEDBACK_RATE_WINDOW_SECONDS = 60 * 60;
const FEEDBACK_RATE_MAX_PER_HOUR = 5;
const FEEDBACK_STORE_SECONDS = 90 * 24 * 60 * 60;
const FEEDBACK_LIST_LIMIT = 100;

/** 要望フォーム用の CORS ヘッダー（ブラウザから直接送るため）。 */
function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

/** 要望フォーム用の JSON レスポンス（CORS つき）。 */
function corsJsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() },
  });
}

/**
 * POST /api/feedback（v1.25・公開）
 * リクエスト JSON: { "text": "要望の文章" }（1〜1000文字）。
 * ブラウザから直接送る（Render を通らないので Render の帯域は使わない）。
 * IP ごとに1時間5件まで。内容は KV（ABE_CONFIG）に `feedback:<時刻>:<乱数>`
 * として保存する（read:false・reply:null の初期状態・90日保存）。
 * 送った人の情報（名前・連絡先など）は送らない。返信は owner だけが読む。
 */
async function handleFeedback(request, env) {
  const clientIp = getClientIp(request);
  const rateKey = `feedback_rate:${clientIp}`;
  const rate = await readRateCounter(env, rateKey);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const inWindow = !!rate.firstAt && nowSeconds - rate.firstAt < FEEDBACK_RATE_WINDOW_SECONDS;
  const effectiveCount = inWindow ? rate.count : 0;
  if (effectiveCount >= FEEDBACK_RATE_MAX_PER_HOUR) {
    return corsJsonResponse({ ok: false, error: "rate_limited" }, 429);
  }
  const body = await readJsonBody(request);
  const text = body && typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > FEEDBACK_MAX_LENGTH) {
    return corsJsonResponse({ ok: false, error: "invalid_text" }, 400);
  }
  await env.ABE_CONFIG.put(
    rateKey,
    JSON.stringify({ count: effectiveCount + 1, firstAt: inWindow ? rate.firstAt : nowSeconds }),
    { expirationTtl: FEEDBACK_RATE_WINDOW_SECONDS },
  );
  const id = `${Date.now()}:${randomToken(4)}`;
  const record = {
    id,
    text,
    createdAt: new Date().toISOString(),
    read: false,
    reply: null,
    repliedAt: null,
  };
  await env.ABE_CONFIG.put(`feedback:${id}`, JSON.stringify(record), {
    expirationTtl: FEEDBACK_STORE_SECONDS,
  });
  return corsJsonResponse({ ok: true });
}

/** owner トークンをクエリ（?token=）または Authorization: Bearer から読む。 */
async function requireOwnerTokenFromQuery(request, env, url) {
  const auth = request.headers.get("Authorization") || "";
  let token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) token = (url.searchParams.get("token") || "").trim();
  if (!token) return null;
  const role = await getTokenRole(env, token);
  return role === "owner" ? token : null;
}

/**
 * GET /api/owner/feedback（v1.25・owner 専用）
 * 要望の一覧を新しい順に返す。owner トークン必須。
 * free／VIP のトークンでは読めない（送った人も自分の要望・返信を読めない）。
 * 返すのは { id, text, createdAt, read, reply, repliedAt } だけ。
 */
async function handleOwnerFeedbackList(request, env, url) {
  const token = await requireOwnerTokenFromQuery(request, env, url);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const items = [];
  let cursor;
  for (let page = 0; page < 5; page++) {
    const listed = await env.ABE_CONFIG.list({ prefix: "feedback:", cursor, limit: 100 });
    for (const entry of listed.keys || []) {
      try {
        const raw = await env.ABE_CONFIG.get(entry.name);
        if (!raw) continue;
        const rec = JSON.parse(raw);
        if (!rec || typeof rec.text !== "string") continue;
        items.push({
          id: rec.id || entry.name.slice("feedback:".length),
          text: rec.text,
          createdAt: rec.createdAt || "",
          read: !!rec.read,
          reply: typeof rec.reply === "string" ? rec.reply : null,
          repliedAt: rec.repliedAt || null,
        });
      } catch (_e) {
        // 壊れたレコードは一覧から飛ばす。
      }
    }
    if (listed.list_complete) break;
    cursor = listed.cursor;
    if (!cursor) break;
  }
  items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return jsonResponse({ ok: true, items: items.slice(0, FEEDBACK_LIST_LIMIT) });
}

/** 要望レコードの id 形式（`<時刻ミリ秒>:<乱数8桁>`）かどうか。 */
function isValidFeedbackId(id) {
  return typeof id === "string" && /^[0-9]+:[0-9a-f]{8}$/.test(id);
}

/**
 * POST /api/owner/feedback/reply（v1.25・owner 専用）
 * リクエスト JSON: { "token": "<owner トークン>", "id": "<要望の id>", "reply": "返信文" }。
 * 返信は 1〜1000文字。書き込むと read:true にもなる。
 * 返信を読むのは owner パネルだけ（送った人には見せない）。
 */
async function handleOwnerFeedbackReply(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const token = await requireOwnerToken(request, env, body);
  if (!token) return jsonResponse({ ok: false, error: "not_owner" }, 403);
  const id = body.id;
  const reply = typeof body.reply === "string" ? body.reply.trim() : "";
  if (!isValidFeedbackId(id) || !reply || reply.length > FEEDBACK_MAX_LENGTH) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const key = `feedback:${id}`;
  const raw = await env.ABE_CONFIG.get(key);
  if (!raw) return jsonResponse({ ok: false, error: "not_found" }, 404);
  let rec;
  try {
    rec = JSON.parse(raw);
  } catch (_e) {
    return jsonResponse({ ok: false, error: "not_found" }, 404);
  }
  rec.reply = reply;
  rec.repliedAt = new Date().toISOString();
  rec.read = true;
  await env.ABE_CONFIG.put(key, JSON.stringify(rec), { expirationTtl: FEEDBACK_STORE_SECONDS });
  return jsonResponse({ ok: true });
}

/**
 * POST /api/owner/feedback/read（v1.25・owner 専用）
 * リクエスト JSON: { "token": "<owner トークン>", "id": "<要望の id>" }。
 * 返信なしで既読だけつける。
 */
async function handleOwnerFeedbackRead(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const token = await requireOwnerToken(request, env, body);
  if (!token) return jsonResponse({ ok: false, error: "not_owner" }, 403);
  if (!isValidFeedbackId(body.id)) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const key = `feedback:${body.id}`;
  const raw = await env.ABE_CONFIG.get(key);
  if (!raw) return jsonResponse({ ok: false, error: "not_found" }, 404);
  let rec;
  try {
    rec = JSON.parse(raw);
  } catch (_e) {
    return jsonResponse({ ok: false, error: "not_found" }, 404);
  }
  rec.read = true;
  await env.ABE_CONFIG.put(key, JSON.stringify(rec), { expirationTtl: FEEDBACK_STORE_SECONDS });
  return jsonResponse({ ok: true });
}

// 独自チャットの設定：1件500文字まで・名前は20文字まで・最新200件を保持。
// 連投制限は同一 IP から3秒に1件まで。
const CHAT_MAX_TEXT_LENGTH = 500;
const CHAT_MAX_NAME_LENGTH = 20;
const CHAT_KEEP_MESSAGES = 200;
const CHAT_RATE_INTERVAL_SECONDS = 3;
const CHAT_MESSAGES_KEY = "chat:messages";
// v2.17: 投稿は配列（chat:messages）とは別に1件1キーでも保存する。
// 別 isolate の同時投稿で配列が後勝ち上書きされても、個別キーが
// 残っていれば次の投稿時に自己修復マージで一覧へ戻せる。
// 一覧取得（ポーリング）では list しない（KV list の無料枠が小さい）。
const CHAT_MSG_PREFIX = "chat:msg:";
const CHAT_MSG_TTL_SECONDS = 7 * 24 * 3600;
// v2.54: 写真投稿。フロントが canvas で長辺1280px・300KB目標に圧縮した
// data URL（jpeg/png/webp）を送る。Worker は形式と大きさを検証して
// chat:img:<メッセージid> に保存し（TTL 7日）、メッセージ本体には
// image:true だけを持たせる（一覧ポーリングに写真本体を含めない）。
// 上限は base64 部分で約560KB（実バイト約420KB）。KV の値上限（25MB）
// には十分収まるが、無料枠の容量（1GB）と帯域を守るため厳しめにする。
const CHAT_IMG_PREFIX = "chat:img:";
const CHAT_IMG_TTL_SECONDS = 7 * 24 * 3600;
const CHAT_IMAGE_MAX_B64_LENGTH = 560 * 1024;
const CHAT_IMAGE_DATA_URL_RE =
  /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/;
// v2.54: チャット設定（owner パネルから変更）。chat:config に JSON で保存。
// closed=true の間は owner 以外は閲覧も投稿もできない（閉鎖）。
// 読み取りはポーリングのたびに KV を叩かないよう isolate 内に30秒
// キャッシュする（owner の変更は最大30秒で全 isolate に行き渡る。
// 変更した isolate 自身は即時反映する）。
// v2.55: 既読機能。chat:reads に [{ name, upTo, at }] を保存する。
// upTo は「その人が読んだ最後のメッセージ id」。表示名は固定制
// （v2.54）なので名前を既読者の識別に使う。書き込みは既読位置が
// 進んだときだけ（フロントも最新 id が変わったときだけ送る）で、
// KV の書き込み枠を圧迫しない。古い記録（14日超）と上限超過分は
// 書き込み時に掃除する。
const CHAT_READS_KEY = "chat:reads";
const CHAT_READS_MAX = 100;
const CHAT_READS_KEEP_MS = 14 * 24 * 3600 * 1000;
const CHAT_CONFIG_KEY = "chat:config";
const CHAT_CONFIG_CACHE_MS = 30000;
// v2.58: owner だけが変えられる制限を増やす。
// - readOnly: 投稿の一時停止（閲覧は可、owner だけ投稿可）
// - postRole: 投稿できる最低ロール（"free" / "vip" / "owner"）
// - mutedNames: 投稿禁止の表示名一覧（owner は対象外）
// - pinned: owner が固定したメッセージ { id, name, text, ts }（無ければ null）
// 変更はすべて owner 専用 API（/api/owner/chat/*）からだけ行える。
const CHAT_MUTED_MAX = 100;
const CHAT_POST_ROLES = ["free", "vip", "owner"];
const CHAT_CONFIG_DEFAULTS = {
  closed: false,
  imagesAllowed: true,
  rateSeconds: CHAT_RATE_INTERVAL_SECONDS,
  keepMessages: CHAT_KEEP_MESSAGES,
  notice: "",
  readOnly: false,
  postRole: "free",
  mutedNames: [],
  pinned: null,
};

/** 表示名をチャット用に正規化する（制御文字除去・20文字まで）。 */
function normalizeChatName(raw) {
  if (typeof raw !== "string") return "";
  return [...raw.replace(/[\u0000-\u001f\u007f]/g, "").trim()]
    .slice(0, CHAT_MAX_NAME_LENGTH).join("").trim();
}

/** 固定メッセージを正規化する。壊れていたら null。 */
function normalizeChatPinned(raw) {
  if (!raw || typeof raw !== "object"
      || typeof raw.id !== "string"
      || !/^[0-9]{1,16}:[A-Za-z0-9_-]{1,32}$/.test(raw.id)
      || typeof raw.name !== "string" || typeof raw.text !== "string"
      || !Number.isFinite(raw.ts)) return null;
  return {
    id: raw.id,
    name: normalizeChatName(raw.name) || "owner",
    text: raw.text.slice(0, CHAT_MAX_TEXT_LENGTH),
    ts: raw.ts,
  };
}
let chatConfigCache = { value: null, at: 0 };

/** 保存済み設定を正規化する。壊れていたら既定値。 */
function normalizeChatConfig(raw) {
  const cfg = { ...CHAT_CONFIG_DEFAULTS };
  if (!raw || typeof raw !== "object") return cfg;
  if (typeof raw.closed === "boolean") cfg.closed = raw.closed;
  if (typeof raw.imagesAllowed === "boolean") cfg.imagesAllowed = raw.imagesAllowed;
  if (Number.isFinite(raw.rateSeconds)) {
    cfg.rateSeconds = Math.min(60, Math.max(0, Math.floor(raw.rateSeconds)));
  }
  if (Number.isFinite(raw.keepMessages)) {
    cfg.keepMessages = Math.min(500, Math.max(10, Math.floor(raw.keepMessages)));
  }
  if (typeof raw.notice === "string") cfg.notice = raw.notice.slice(0, 200);
  if (typeof raw.readOnly === "boolean") cfg.readOnly = raw.readOnly;
  if (CHAT_POST_ROLES.includes(raw.postRole)) cfg.postRole = raw.postRole;
  if (Array.isArray(raw.mutedNames)) {
    const seen = new Set();
    cfg.mutedNames = raw.mutedNames
      .map(normalizeChatName)
      .filter((name) => name && name !== "owner" && !seen.has(name)
        && seen.add(name))
      .slice(0, CHAT_MUTED_MAX);
  }
  cfg.pinned = normalizeChatPinned(raw.pinned);
  return cfg;
}

/** チャット設定を読む（30秒キャッシュつき）。読めなければ既定値。 */
async function readChatConfig(env) {
  const now = Date.now();
  if (chatConfigCache.value && now - chatConfigCache.at < CHAT_CONFIG_CACHE_MS) {
    return chatConfigCache.value;
  }
  let cfg = { ...CHAT_CONFIG_DEFAULTS };
  try {
    const raw = await env.ABE_CONFIG.get(CHAT_CONFIG_KEY);
    if (raw) cfg = normalizeChatConfig(JSON.parse(raw));
  } catch (_e) {
    // 読めないときは既定値（閉鎖されていない扱い）で続行する。
    // 設定取得の障害でチャット全体を止めないため。
    return cfg;
  }
  chatConfigCache = { value: cfg, at: now };
  return cfg;
}

/** チャット設定を保存し、この isolate のキャッシュも即時更新する。 */
async function writeChatConfig(env, cfg) {
  const normalized = normalizeChatConfig(cfg);
  await env.ABE_CONFIG.put(CHAT_CONFIG_KEY, JSON.stringify(normalized));
  chatConfigCache = { value: normalized, at: Date.now() };
  return normalized;
}
// proof2（Render 発行のランダム短寿命トークン "chat2." + 43文字）の
// introspect 結果キャッシュ。isolate 内メモリのみで、キーは
// sha256(proof2)、値は { exp（UNIX秒）, generation }。
// generation が null のエントリは無効応答の短時間キャッシュ
// （不正トークンの連打で Render への照会を増やさないため）。
// 世代チェックはキャッシュ済みでも毎回行うので、owner の一括
// ログアウト（世代上げ）で即時失効する。
const CHAT_PROOF2_CACHE_MAX = 5000;
const CHAT_PROOF2_NEGATIVE_CACHE_SECONDS = 60;
const chatProof2Cache = new Map();

/** チャット用の CORS ヘッダー（ブラウザから直接読み書きするため GET も許可）。 */
function chatCorsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

/** チャット用の JSON レスポンス（CORS つき・キャッシュ禁止）。 */
function chatJsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...chatCorsHeaders(),
    },
  });
}

/**
 * proof2（"chat2." 形式）を照合する。有効で世代も一致すれば "free"。
 * sha256(proof2) をキーに isolate 内キャッシュを見て、無ければ
 * Render の POST /api/chat/introspect へ { proof_hash } を照会する。
 * ハッシュを送る形なので、照会経路やログから漏れても proof としては
 * 使えない。世代はキャッシュ済みでも毎回 KV の現在世代と照合する。
 */
async function chatProof2Role(proof, gen) {
  // Render の発行形式は "chat2." + token_urlsafe(32)（43文字）だけ。
  if (!/^chat2\.[A-Za-z0-9_-]{43}$/.test(proof)) return null;
  const hash = await sha256Hex(proof);
  const nowSeconds = Math.floor(Date.now() / 1000);
  let entry = chatProof2Cache.get(hash);
  if (entry && entry.exp <= nowSeconds) {
    chatProof2Cache.delete(hash);
    entry = undefined;
  }
  if (!entry) {
    entry = { exp: nowSeconds + CHAT_PROOF2_NEGATIVE_CACHE_SECONDS, generation: null };
    try {
      const resp = await fetch(`${RENDER_ORIGIN}/api/chat/introspect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proof_hash: hash }),
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        if (data && data.ok === true
            && Number.isInteger(data.generation) && data.generation >= 0
            && Number.isFinite(data.exp) && data.exp > nowSeconds) {
          entry = { exp: data.exp, generation: data.generation };
        }
      }
    } catch (_e) {
      // Render に届かないときは無効扱い（401）。フロントが bootstrap を
      // 取り直して新しい proof2 で再試行する。無効応答として短時間
      // キャッシュし、障害時に照会を連打しない。
    }
    if (chatProof2Cache.size >= CHAT_PROOF2_CACHE_MAX) {
      for (const [key, value] of chatProof2Cache) {
        if (value.exp <= nowSeconds) chatProof2Cache.delete(key);
      }
      while (chatProof2Cache.size >= CHAT_PROOF2_CACHE_MAX) {
        chatProof2Cache.delete(chatProof2Cache.keys().next().value);
      }
    }
    chatProof2Cache.set(hash, entry);
  }
  if (entry.generation === null || entry.generation !== gen) return null;
  return "free";
}

/**
 * チャットの認証を行う。戻り値は { role, fixedName } か null。
 * role は "owner" / "vip" / "free"。fixedName は v2.54 の表示名固定用で、
 * サーバー側で名前を確定できる場合だけ入る（owner は "owner"、個人
 * アカウントはアカウント名）。共有合言葉の VIP と free は個人を特定
 * できないため fixedName は空で、フロントの端末固定に任せる。
 * - token があれば既存の VIP／owner トークンとして KV で照合する。
 * - token が無ければ proof を見る。proof 欄にはアプリ（Render）の
 *   /api/chat/bootstrap がログイン済みブラウザにだけ返す資格が入る。
 *   "chat2." 形式は proof2（ランダム短寿命トークン）で、上の
 *   chatProof2Role が introspect で照合する。
 * - 旧 proof（sha256("chatproof:choco_session_ok:<世代>")）は世代が
 *   小さい整数で推測可能なため移行中。第1段階では移行互換として
 *   従来通り受理し、第2段階（本番確認後、遅くとも 2026-12-21
 *   週1チェックまで）でこの受理を削除する。
 */
async function chatAuthRole(env, creds) {
  if (creds && typeof creds.token === "string" && creds.token) {
    try {
      const shared = await getTokenRole(env, creds.token);
      if (shared) {
        return { role: shared, fixedName: shared === "owner" ? "owner" : "" };
      }
      // v1.78：個人トークンでも照合する。レベル1以上は VIP バッジ扱い、
      // 一般レベルは free バッジ扱い。停止中・無効な個人トークンは null。
      // v2.54：表示名はアカウント名で固定する（なりすまし防止）。
      const rec = await resolveUserToken(env, creds.token);
      if (rec) {
        const level = USER_LEVELS.includes(rec.level) ? rec.level : 0;
        const fixedName = typeof rec.name === "string" ? rec.name.trim() : "";
        return { role: level >= 1 ? "vip" : "free", fixedName };
      }
    } catch (_e) {
      // KV 照合が例外を投げても 500 で落とさず、下の proof 照合へ
      // 落とす。ログイン済みなら free として使い続けられる
      // （バッジは下がる）。proof も無ければ通常通り 401 になる。
    }
    // トークンが期限切れ・失効していても、ログイン済み proof が
    // 有効なら free として受け付ける（下の proof 照合へ落とす）。
    // バッジは下がるが、チャット自体が 401 で使えなくはならない。
  }
  const proof = creds && typeof creds.proof === "string" ? creds.proof : "";
  // 正規の形式（proof2=49文字／旧proof=64文字）より長いものは見ない。
  if (!proof || proof.length > 128) return null;
  let gen = 0;
  try {
    const raw = await env.ABE_CONFIG.get("session_generation");
    const parsed = raw === null ? 0 : Number(raw);
    if (Number.isFinite(parsed)) gen = parsed;
  } catch (_e) {
    gen = 0;
  }
  if (proof.startsWith("chat2.")) {
    const role = await chatProof2Role(proof, gen);
    return role ? { role, fixedName: "" } : null;
  }
  // 旧 proof（第1段階の移行互換）。照合候補は「世代つき」の値だけに
  // する。世代なしの公開マーカー（RENDER_AUTH_COOKIE_VALUE そのもの）
  // は、公開情報から誰でも
  // proof を計算できてしまうため受理しない。アプリ側のログインも
  // Cookie 値を必ず「マーカー:世代」で発行するので、正規の free
  // ユーザーが締め出されることはない。
  const expected = await sha256Hex(`chatproof:${RENDER_AUTH_COOKIE_VALUE}:${gen}`);
  if (timingSafeEqual(expected, proof)) return { role: "free", fixedName: "" };
  return null;
}

// チャット保存の read-modify-write 直列化（isolate 内）。
// 同時投稿が同じ配列を読んで後勝ち上書きすると片方が消えるため、
// 同一 isolate 内では保存区間を1本ずつ実行する。別 isolate 間の
// 競合は保存後の再読・マージ再試行で緩和する（下記 handleChatPost）。
let chatWriteChain = Promise.resolve();
function withChatWriteLock(fn) {
  const run = chatWriteChain.then(fn, fn);
  chatWriteChain = run.then(() => {}, () => {});
  return run;
}

/** 保存済みメッセージ1件を正規化する。壊れていたら null。 */
function normalizeChatMessage(m) {
  if (!m || typeof m !== "object"
      || (typeof m.id !== "string" && typeof m.id !== "number")
      || typeof m.name !== "string" || typeof m.text !== "string"
      || !Number.isFinite(m.ts)) return null;
  const normalized = {
    id: String(m.id),
    name: m.name,
    role: m.role === "owner" || m.role === "vip" ? m.role : "free",
    text: m.text,
    ts: m.ts,
  };
  // v2.54: 写真つきメッセージ。写真本体は chat:img:<id> にあり、
  // ここには有無だけを持たせる（一覧を軽く保つ）。
  if (m.image === true) normalized.image = true;
  // v2.58: 返信（引用）。引用元は投稿時にサーバー側で実在確認して
  // 名前と本文の抜粋だけを写す（フロントの申告は信用しない）。
  const reply = m.replyTo;
  if (reply && typeof reply === "object"
      && typeof reply.id === "string"
      && /^[0-9]{1,16}:[A-Za-z0-9_-]{1,32}$/.test(reply.id)
      && typeof reply.name === "string" && typeof reply.text === "string") {
    normalized.replyTo = {
      id: reply.id,
      name: normalizeChatName(reply.name),
      text: reply.text.slice(0, 80),
    };
  }
  return normalized;
}

/** ロールの強さ（postRole の最低ロール判定用）。 */
function chatRoleRank(role) {
  return role === "owner" ? 2 : role === "vip" ? 1 : 0;
}

function chatMsgKey(message) {
  const ms = Number(String(message.id).split(":")[0]) || 0;
  return CHAT_MSG_PREFIX + String(ms).padStart(15, "0") + ":" + message.id;
}

/**
 * 個別キーにだけ残っている投稿（配列の競合上書きで消えた分）を拾う。
 * 投稿時にだけ呼ぶ（ポーリングでは呼ばない）。失敗したら空配列。
 */
async function readOrphanChatMessages(env, knownIds) {
  const orphans = [];
  try {
    let cursor;
    for (let page = 0; page < 3; page++) {
      const listed = await env.ABE_CONFIG.list({
        prefix: CHAT_MSG_PREFIX, limit: 1000, cursor,
      });
      const keys = (listed.keys || []).map((k) => k.name)
        .filter((name) => !knownIds.has(name.split(":").slice(3).join(":")));
      const raws = await Promise.all(keys.map(async (name) => {
        try { return await env.ABE_CONFIG.get(name); } catch (_e) { return null; }
      }));
      for (const raw of raws) {
        if (!raw) continue;
        try {
          const m = normalizeChatMessage(JSON.parse(raw));
          if (m && !knownIds.has(m.id)) orphans.push(m);
        } catch (_e) { /* 壊れた個別キーは無視 */ }
      }
      if (listed.list_complete || !listed.cursor) break;
      cursor = listed.cursor;
    }
  } catch (_e) {
    return [];
  }
  return orphans;
}

/** 保存済みメッセージ（古い順の配列）を読む。壊れていたら空配列。 */
async function readChatMessages(env) {
  try {
    const raw = await env.ABE_CONFIG.get(CHAT_MESSAGES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // 壊れたエントリ（null・型違い）が混ざっても一覧全体を落とさない。
    return parsed.map(normalizeChatMessage).filter(Boolean);
  } catch (_e) {
    return [];
  }
}

/** 既読記録（[{ name, upTo, at }]）を読む。壊れていたら空配列。 */
async function readChatReads(env) {
  try {
    const raw = await env.ABE_CONFIG.get(CHAT_READS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((r) => r && typeof r === "object"
      && typeof r.name === "string" && r.name
      && typeof r.upTo === "string"
      && /^[0-9]{1,16}:[A-Za-z0-9_-]{1,32}$/.test(r.upTo)
      && Number.isFinite(r.at));
  } catch (_e) {
    return [];
  }
}

/**
 * GET /api/chat?after=<id>&token=...&proof=...
 * ログイン済みユーザーだけが読める。after より新しいメッセージだけを
 * 古い順で返す（after 無しなら保持している全件）。
 * 成功: { ok: true, role, closed, imagesAllowed, notice,
 *         messages: [{ id, name, role, text, ts, image? }] }
 * 未ログイン: 401 { ok: false, error: "login_required" }
 * 閉鎖中（owner 以外）: 403 { ok: false, error: "chat_closed", notice }
 */
async function handleChatList(request, env, url) {
  const auth = await chatAuthRole(env, {
    token: url.searchParams.get("token") || "",
    proof: url.searchParams.get("proof") || "",
  });
  if (!auth) return chatJsonResponse({ ok: false, error: "login_required" }, 401);
  const cfg = await readChatConfig(env);
  // v2.54: 閉鎖中は owner 以外は閲覧もできない。owner は確認と
  // 告知のために通常通り読める。
  if (cfg.closed && auth.role !== "owner") {
    return chatJsonResponse(
      { ok: false, error: "chat_closed", notice: cfg.notice }, 403);
  }
  const after = url.searchParams.get("after") || "";
  const all = await readChatMessages(env);
  const messages = after ? all.filter((m) => String(m.id) > after) : all;
  // v2.55: 既読位置も毎回返す（新着が無くても既読だけ進むため、
  // 差分取得の応答にも含める）。名前と位置だけの小さな配列。
  const reads = (await readChatReads(env))
    .map((r) => ({ name: r.name, upTo: r.upTo }));
  // v2.58: 投稿禁止の一覧そのものは owner にだけ返す。一般・VIP には
  // 「自分が禁止されているか」だけを返す（?name= の申告と照合。
  // 実際の投稿判定は POST 側でサーバー確定名でも行う）。
  const myName = normalizeChatName(
    auth.fixedName || url.searchParams.get("name") || "");
  return chatJsonResponse({
    ok: true,
    role: auth.role,
    closed: cfg.closed,
    imagesAllowed: cfg.imagesAllowed,
    notice: cfg.notice,
    readOnly: cfg.readOnly,
    postRole: cfg.postRole,
    pinned: cfg.pinned,
    youMuted: auth.role !== "owner" && !!myName
      && cfg.mutedNames.includes(myName),
    messages,
    reads,
  });
}

/**
 * POST /api/chat/read（v2.55）
 * リクエスト JSON: { "name": "表示名", "upTo": "<読んだ最後の id>",
 *   "token": ..., "proof": ... }
 * 既読位置が進んだときだけ KV へ書く（同じ位置の再送では書かない）。
 * 名前は表示名固定制（v2.54）と同じ規則で確定する。名前が無い
 * （まだ表示名を決めていない）場合は記録せず成功として返す。
 */
async function handleChatRead(request, env) {
  const body = await readJsonBody(request);
  if (!body) return chatJsonResponse({ ok: false, error: "invalid_request" }, 400);
  const auth = await chatAuthRole(env, body);
  if (!auth) return chatJsonResponse({ ok: false, error: "login_required" }, 401);
  const cfg = await readChatConfig(env);
  if (cfg.closed && auth.role !== "owner") {
    return chatJsonResponse(
      { ok: false, error: "chat_closed", notice: cfg.notice }, 403);
  }
  const upTo = typeof body.upTo === "string" ? body.upTo : "";
  if (!/^[0-9]{1,16}:[A-Za-z0-9_-]{1,32}$/.test(upTo)) {
    return chatJsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  let name = (auth.fixedName || (typeof body.name === "string" ? body.name : ""))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  name = [...name].slice(0, CHAT_MAX_NAME_LENGTH).join("").trim();
  if (!name) return chatJsonResponse({ ok: true, skipped: true });
  return withChatWriteLock(async () => {
    const now = Date.now();
    const reads = await readChatReads(env);
    const existing = reads.find((r) => r.name === name);
    if (existing && existing.upTo >= upTo) {
      return chatJsonResponse({ ok: true, updated: false });
    }
    const kept = reads
      .filter((r) => r.name !== name && now - r.at < CHAT_READS_KEEP_MS)
      .concat([{ name, upTo, at: now }])
      .sort((a, b) => b.at - a.at)
      .slice(0, CHAT_READS_MAX);
    try {
      await env.ABE_CONFIG.put(CHAT_READS_KEY, JSON.stringify(kept));
    } catch (_e) {
      // 既読はベストエフォート。書けなくてもエラーにしない。
      return chatJsonResponse({ ok: true, updated: false });
    }
    return chatJsonResponse({ ok: true, updated: true });
  });
}

/**
 * POST /api/chat
 * リクエスト JSON: { "name": "表示名", "text": "本文",
 *   "image": "圧縮済み写真の data URL（任意・v2.54）",
 *   "token": "VIP/owner トークン（あれば）", "proof": "free 用 proof（あれば）" }
 * 成功: { ok: true, message: { id, name, role, text, ts, image? } }
 * 未ログイン: 401 / 閉鎖中: 403 chat_closed / 写真禁止中: 403 images_disabled
 * 連投: 429 { ok: false, error: "too_fast" } / 入力不正: 400
 */
async function handleChatPost(request, env) {
  const body = await readJsonBody(request);
  if (!body) return chatJsonResponse({ ok: false, error: "invalid_request" }, 400);
  const auth = await chatAuthRole(env, body);
  if (!auth) return chatJsonResponse({ ok: false, error: "login_required" }, 401);
  const role = auth.role;
  const cfg = await readChatConfig(env);
  // v2.54: 閉鎖中は owner 以外は投稿できない。
  if (cfg.closed && role !== "owner") {
    return chatJsonResponse(
      { ok: false, error: "chat_closed", notice: cfg.notice }, 403);
  }
  // v2.58: 投稿の一時停止（readOnly）と最低ロール制限（postRole）。
  // どちらも owner だけが設定でき、owner 自身は制限を受けない。
  if (cfg.readOnly && role !== "owner") {
    return chatJsonResponse(
      { ok: false, error: "chat_readonly", notice: cfg.notice }, 403);
  }
  if (chatRoleRank(role) < chatRoleRank(cfg.postRole)) {
    return chatJsonResponse(
      { ok: false, error: "chat_post_restricted", postRole: cfg.postRole },
      403);
  }

  // v2.54: 写真（任意）。フロントで圧縮済みの data URL だけを受ける。
  // 形式（jpeg/png/webp）と大きさをここでも検証する（フロントを
  // 信用しない）。写真があるときは本文が空でもよい。
  let imageDataUrl = "";
  if (body.image !== undefined && body.image !== null && body.image !== "") {
    if (!cfg.imagesAllowed && role !== "owner") {
      return chatJsonResponse({ ok: false, error: "images_disabled" }, 403);
    }
    if (typeof body.image !== "string") {
      return chatJsonResponse({ ok: false, error: "invalid_image" }, 400);
    }
    const match = CHAT_IMAGE_DATA_URL_RE.exec(body.image);
    if (!match || match[2].length > CHAT_IMAGE_MAX_B64_LENGTH) {
      return chatJsonResponse({ ok: false, error: "invalid_image" }, 400);
    }
    imageDataUrl = body.image;
  }

  // 改行・タブ以外の制御文字は取り除く（表示崩れ・なりすまし対策。
  // HTML エスケープは表示側でも行う）。
  const text = (typeof body.text === "string" ? body.text : "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if ((!text && !imageDataUrl) || [...text].length > CHAT_MAX_TEXT_LENGTH) {
    return chatJsonResponse({ ok: false, error: "invalid_text" }, 400);
  }
  // v2.54: 表示名は固定。owner・個人アカウントはサーバー側で確定した
  // 名前を使い、入力された名前は無視する（なりすまし防止）。
  // 共有合言葉の VIP と free はフロントの端末固定に任せ、ここでは
  // 従来通り入力名を受ける。名前に改行・制御文字は入れない。
  // 長すぎる名前はエラーにせず20文字で切り捨てる（保存済み表示名が
  // 長いだけで全投稿が失敗する事態を避ける。サロゲートペアを
  // 割らないようコードポイント単位で切る）。
  let name = (auth.fixedName || (typeof body.name === "string" ? body.name : ""))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  name = [...name].slice(0, CHAT_MAX_NAME_LENGTH).join("").trim();
  if (!name) name = role === "owner" ? "owner" : role === "vip" ? "VIP" : "ゲスト";

  // v2.58: owner が投稿禁止にした表示名は投稿できない（owner 除外）。
  // 表示名は固定制なので、個人アカウントはアカウント名で確実に効く。
  // 一般・共有VIPは端末固定名のため、名前を変えれば回避できてしまう
  // 点は残る（その場合は postRole や閉鎖と併用する）。
  if (role !== "owner" && cfg.mutedNames.includes(name)) {
    return chatJsonResponse({ ok: false, error: "chat_muted" }, 403);
  }

  // 連投判定〜保存までを直列化する（同時投稿の競合防止）。
  return withChatWriteLock(async () => {
  // 連投制限：同一 IP の前回投稿から設定間隔（既定3秒）未満なら 429。
  const clientIp = getClientIp(request);
  const rateKey = `chat_rate:${clientIp}`;
  const nowMs = Date.now();
  try {
    const lastRaw = await env.ABE_CONFIG.get(rateKey);
    const last = lastRaw === null ? 0 : Number(lastRaw) || 0;
    if (nowMs - last < cfg.rateSeconds * 1000) {
      return chatJsonResponse({ ok: false, error: "too_fast" }, 429);
    }
  } catch (_e) {
    // 読めないときは通す（制限はベストエフォート）。
  }
  // レート制限の記録はベストエフォート：書けなくても投稿は続行する。
  // 注意：Cloudflare KV の expirationTtl は最小 60 秒。30 秒を指定すると
  // put が例外を投げ、try/catch の外だと CORS なしの素の 500 になって
  // 全ロールの送信が失敗する（実際に起きた障害）。必ず 60 以上にする。
  try {
    await env.ABE_CONFIG.put(rateKey, String(nowMs), {
      expirationTtl: Math.max(60, cfg.rateSeconds * 10),
    });
  } catch (_e) {
    // 記録できなくても投稿は続行する（制限はベストエフォート）。
  }

  const messages = await readChatMessages(env);
  // id は文字列比較で新着判定（after）されるため、保存済みの最後の
  // id より必ず大きくする。同ミリ秒の投稿や Worker 間の時計のずれで
  // id が逆転すると、その投稿がポーリングで永久に飛ばされてしまう。
  // ts は実時刻のまま、id の時刻部だけ必要に応じて繰り上げる。
  let idMs = nowMs;
  for (const m of messages) {
    const ms = Number(String(m.id).split(":")[0]);
    if (Number.isFinite(ms) && idMs <= ms) idMs = ms + 1;
  }
  const message = {
    id: `${idMs}:${randomToken(4)}`,
    name,
    role,
    text,
    ts: nowMs,
  };
  if (imageDataUrl) message.image = true;
  // v2.58: 返信（引用）。引用元の id だけを受け取り、名前と本文の
  // 抜粋は保存済みメッセージから写す（なりすまし引用の防止）。
  // 引用元が保持範囲外・削除済みなら引用なしで通常投稿にする。
  const replyToId = typeof body.replyToId === "string" ? body.replyToId : "";
  if (/^[0-9]{1,16}:[A-Za-z0-9_-]{1,32}$/.test(replyToId)) {
    const target = messages.find((m) => m.id === replyToId);
    if (target) {
      message.replyTo = {
        id: target.id,
        name: target.name,
        text: target.text ? [...target.text].slice(0, 80).join("") : "（写真）",
      };
    }
  }
  // v2.54: 写真本体を先に保存する。失敗したらまだ何も保存していない
  // ので、安全にエラーを返して再送してもらえる（写真の消えた
  // メッセージを残さない）。
  if (imageDataUrl) {
    try {
      await env.ABE_CONFIG.put(CHAT_IMG_PREFIX + message.id, imageDataUrl, {
        expirationTtl: CHAT_IMG_TTL_SECONDS,
      });
    } catch (_e) {
      return chatJsonResponse({ ok: false, error: "store_failed" }, 500);
    }
  }
  // まず1件1キーで保存する（競合で消えない保存）。次に、過去に
  // 配列競合で消えた投稿が個別キーに残っていれば拾ってマージする。
  let msgKeySaved = false;
  try {
    await env.ABE_CONFIG.put(chatMsgKey(message), JSON.stringify(message), {
      expirationTtl: CHAT_MSG_TTL_SECONDS,
    });
    msgKeySaved = true;
  } catch (_e) { /* 配列保存で代替する */ }
  const knownIds = new Set(messages.map((m) => m.id));
  knownIds.add(message.id);
  const orphans = await readOrphanChatMessages(env, knownIds);
  const kept = [...messages, ...orphans, message]
    .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))
    .slice(-cfg.keepMessages);
  try {
    await env.ABE_CONFIG.put(CHAT_MESSAGES_KEY, JSON.stringify(kept));
    // 別 isolate の同時投稿に上書きされていたら、マージして書き直す。
    // KV の結果整合で単に古い値が見えているだけのときは書き直さない
    // （書き込み枠の節約）：知らないメッセージが混ざっているときだけ
    // 競合とみなす。
    const after = await readChatMessages(env);
    const keptIds = new Set(kept.map((m) => m.id));
    if (!after.some((m) => m.id === message.id)
        && after.some((m) => !keptIds.has(m.id))) {
      const merged = [...after, ...kept.filter((m) => !after.some((a) => a.id === m.id))]
        .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))
        .slice(-cfg.keepMessages);
      await env.ABE_CONFIG.put(CHAT_MESSAGES_KEY, JSON.stringify(merged));
    }
  } catch (_e) {
    // 個別キーが保存できていれば、次の投稿時の自己修復で一覧へ戻る。
    // ここで 500 を返すと再送で二重投稿になるため成功として返す。
    if (!msgKeySaved) {
      return chatJsonResponse({ ok: false, error: "store_failed" }, 500);
    }
  }
  return chatJsonResponse({ ok: true, message });
  });
}

/**
 * GET /api/chat/image?id=<メッセージid>&token=...&proof=...（v2.54）
 * チャット写真の取得。ログイン必須で、閉鎖中は owner だけ。
 * 写真は投稿後に変わらないので、ブラウザには private の長期キャッシュを
 * 許す（共有キャッシュには載せない。ログイン必須のため）。
 */
async function handleChatImage(request, env, url) {
  const auth = await chatAuthRole(env, {
    token: url.searchParams.get("token") || "",
    proof: url.searchParams.get("proof") || "",
  });
  if (!auth) return chatJsonResponse({ ok: false, error: "login_required" }, 401);
  const cfg = await readChatConfig(env);
  if (cfg.closed && auth.role !== "owner") {
    return chatJsonResponse({ ok: false, error: "chat_closed" }, 403);
  }
  const id = url.searchParams.get("id") || "";
  // メッセージ id は "<UNIXミリ秒>:<16進>" 形式。それ以外は探さない。
  if (!/^[0-9]{1,16}:[A-Za-z0-9_-]{1,32}$/.test(id)) {
    return chatJsonResponse({ ok: false, error: "not_found" }, 404);
  }
  let raw = null;
  try {
    raw = await env.ABE_CONFIG.get(CHAT_IMG_PREFIX + id);
  } catch (_e) {
    raw = null;
  }
  const match = typeof raw === "string" ? CHAT_IMAGE_DATA_URL_RE.exec(raw) : null;
  if (!match) return chatJsonResponse({ ok: false, error: "not_found" }, 404);
  let bytes;
  try {
    const binary = atob(match[2]);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } catch (_e) {
    return chatJsonResponse({ ok: false, error: "not_found" }, 404);
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": `image/${match[1]}`,
      "Cache-Control": "private, max-age=604800, immutable",
      "X-Content-Type-Options": "nosniff",
      ...chatCorsHeaders(),
    },
  });
}

/**
 * チャット管理（owner 専用・v2.54）。設定の取得・変更、メッセージの
 * 個別削除・全削除。認証は既存の owner トークン照合（requireOwnerToken）。
 * 削除は配列（chat:messages）と個別キー（chat:msg:）と写真
 * （chat:img:）の全部を消す。個別キーが残ると次の投稿時の自己修復で
 * 復活してしまうため。
 */
async function handleOwnerChatGet(request, env, url) {
  const token = await requireOwnerTokenFromQuery(request, env, url);
  if (!token) return jsonResponse({ ok: false, error: "owner_only" }, 403);
  const cfg = await readChatConfig(env);
  const messages = await readChatMessages(env);
  return jsonResponse({
    ok: true,
    config: cfg,
    count: messages.length,
    // 削除対象を選べるよう直近分を新しい順で返す（写真本体は含めない）。
    messages: [...messages].reverse().slice(0, 100),
  });
}

async function handleOwnerChatConfig(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const token = await requireOwnerToken(request, env, body);
  if (!token) return jsonResponse({ ok: false, error: "owner_only" }, 403);
  const current = await readChatConfig(env);
  const next = { ...current };
  if (typeof body.closed === "boolean") next.closed = body.closed;
  if (typeof body.imagesAllowed === "boolean") {
    next.imagesAllowed = body.imagesAllowed;
  }
  if (Number.isFinite(body.rateSeconds)) next.rateSeconds = body.rateSeconds;
  if (Number.isFinite(body.keepMessages)) next.keepMessages = body.keepMessages;
  if (typeof body.notice === "string") {
    next.notice = body.notice
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim()
      .slice(0, 200);
  }
  // v2.58: 投稿の一時停止・最低ロール・投稿禁止一覧・固定解除。
  // 固定の設定は /api/owner/chat/pin（実在確認つき）から行う。
  if (typeof body.readOnly === "boolean") next.readOnly = body.readOnly;
  if (CHAT_POST_ROLES.includes(body.postRole)) next.postRole = body.postRole;
  if (Array.isArray(body.mutedNames)) next.mutedNames = body.mutedNames;
  if (body.pinned === null) next.pinned = null;
  try {
    const saved = await writeChatConfig(env, next);
    return jsonResponse({ ok: true, config: saved });
  } catch (_e) {
    return jsonResponse({ ok: false, error: "store_failed" }, 500);
  }
}

/** 指定 id のメッセージを配列・個別キー・写真から消す。消えたら true。 */
async function deleteChatMessage(env, id) {
  return withChatWriteLock(async () => {
    const messages = await readChatMessages(env);
    const target = messages.find((m) => m.id === id);
    const kept = messages.filter((m) => m.id !== id);
    if (kept.length !== messages.length) {
      await env.ABE_CONFIG.put(CHAT_MESSAGES_KEY, JSON.stringify(kept));
    }
    // 個別キーと写真も消す（残ると自己修復で復活する／容量を食う）。
    // 個別キーの名前は id から一意に決まる（chatMsgKey）。
    try {
      await env.ABE_CONFIG.delete(chatMsgKey({ id }));
    } catch (_e) { /* ベストエフォート */ }
    try {
      await env.ABE_CONFIG.delete(CHAT_IMG_PREFIX + id);
    } catch (_e) { /* ベストエフォート */ }
    // v2.58: 固定中のメッセージを消したら固定も外す（消えた投稿の
    // 内容が固定表示に残り続けないように）。
    try {
      const cfg = await readChatConfig(env);
      if (cfg.pinned && cfg.pinned.id === id) {
        await writeChatConfig(env, { ...cfg, pinned: null });
      }
    } catch (_e) { /* ベストエフォート */ }
    return !!target;
  });
}

async function handleOwnerChatDelete(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const token = await requireOwnerToken(request, env, body);
  if (!token) return jsonResponse({ ok: false, error: "owner_only" }, 403);
  const id = typeof body.id === "string" ? body.id : "";
  if (!/^[0-9]{1,16}:[A-Za-z0-9_-]{1,32}$/.test(id)) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  try {
    const deleted = await deleteChatMessage(env, id);
    return jsonResponse({ ok: true, deleted });
  } catch (_e) {
    return jsonResponse({ ok: false, error: "store_failed" }, 500);
  }
}

async function handleOwnerChatClear(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const token = await requireOwnerToken(request, env, body);
  if (!token) return jsonResponse({ ok: false, error: "owner_only" }, 403);
  try {
    await withChatWriteLock(async () => {
      // 配列を空にし、個別キーと写真も全部消す（残ると自己修復で
      // 復活する）。list は無料枠が小さいので owner の明示操作時だけ。
      await env.ABE_CONFIG.put(CHAT_MESSAGES_KEY, "[]");
      // v2.58: 固定メッセージも一緒に外す。
      try {
        const cfg = await readChatConfig(env);
        if (cfg.pinned) await writeChatConfig(env, { ...cfg, pinned: null });
      } catch (_e) { /* ベストエフォート */ }
      // v2.55: 既読記録も一緒に消す（消えた投稿への既読を残さない）。
      try {
        await env.ABE_CONFIG.put(CHAT_READS_KEY, "[]");
      } catch (_e) { /* ベストエフォート */ }
      for (const prefix of [CHAT_MSG_PREFIX, CHAT_IMG_PREFIX]) {
        let cursor;
        for (let page = 0; page < 5; page++) {
          const listed = await env.ABE_CONFIG.list({ prefix, limit: 1000, cursor });
          const keys = (listed.keys || []).map((k) => k.name);
          await Promise.all(keys.map(async (name) => {
            try { await env.ABE_CONFIG.delete(name); } catch (_e) { /* 続行 */ }
          }));
          if (listed.list_complete || !listed.cursor) break;
          cursor = listed.cursor;
        }
      }
    });
    return jsonResponse({ ok: true });
  } catch (_e) {
    return jsonResponse({ ok: false, error: "store_failed" }, 500);
  }
}

/**
 * POST /api/owner/chat/pin（v2.58・owner 専用）
 * { id: "<メッセージid>" } で固定、{ id: null } で固定解除。
 * 固定内容は保存済みメッセージから写す（実在しない id は 404）。
 * 写真だけの投稿は本文が無いので固定できない（400）。
 */
async function handleOwnerChatPin(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const token = await requireOwnerToken(request, env, body);
  if (!token) return jsonResponse({ ok: false, error: "owner_only" }, 403);
  try {
    const cfg = await readChatConfig(env);
    if (body.id === null) {
      const saved = await writeChatConfig(env, { ...cfg, pinned: null });
      return jsonResponse({ ok: true, config: saved });
    }
    const id = typeof body.id === "string" ? body.id : "";
    if (!/^[0-9]{1,16}:[A-Za-z0-9_-]{1,32}$/.test(id)) {
      return jsonResponse({ ok: false, error: "invalid_request" }, 400);
    }
    const messages = await readChatMessages(env);
    const target = messages.find((m) => m.id === id);
    if (!target) return jsonResponse({ ok: false, error: "not_found" }, 404);
    if (!target.text) {
      return jsonResponse({ ok: false, error: "pin_text_only" }, 400);
    }
    const pinned = {
      id: target.id, name: target.name, text: target.text, ts: target.ts,
    };
    const saved = await writeChatConfig(env, { ...cfg, pinned });
    return jsonResponse({ ok: true, config: saved });
  } catch (_e) {
    return jsonResponse({ ok: false, error: "store_failed" }, 500);
  }
}

/**
 * POST /api/owner/chat/mute（v2.58・owner 専用）
 * { name: "表示名", muted: true/false } で投稿禁止／解除。
 * owner 自身は禁止できない。
 */
async function handleOwnerChatMute(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const token = await requireOwnerToken(request, env, body);
  if (!token) return jsonResponse({ ok: false, error: "owner_only" }, 403);
  const name = normalizeChatName(body.name);
  if (!name || name === "owner" || typeof body.muted !== "boolean") {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  try {
    const cfg = await readChatConfig(env);
    const mutedNames = body.muted
      ? [...new Set([...cfg.mutedNames, name])].slice(0, CHAT_MUTED_MAX)
      : cfg.mutedNames.filter((n) => n !== name);
    const saved = await writeChatConfig(env, { ...cfg, mutedNames });
    return jsonResponse({ ok: true, config: saved });
  } catch (_e) {
    return jsonResponse({ ok: false, error: "store_failed" }, 500);
  }
}

/**
 * GET /api/cache/videoinfo/:video_id（Step 6・仕様 8.2・8.3）
 * 動画情報の KV キャッシュ。流れは仕様書の図の通り：
 *   KV確認 → ヒット（新鮮なうち＝owner設定の時間以内、既定24時間）→ 即時返却（X-Cache: HIT）
 *          → ミス/期限切れ → Render問い合わせ → KV保存 → 返却（X-Cache: MISS）
 *          → Render障害時 → 期限切れキャッシュがあれば返却（X-Cache: STALE）
 * v1.35（仕様 8.3 永続キャッシュ）：保存期間は30日。ヒット／STALE返却のとき
 * 保存から3日以上過ぎていたら同じ中身を保存し直し、よく見られる動画の
 * 期限だけが延び続ける（見られない動画は30日で消える）。cachedAt は変えない
 * ので、新鮮さの判定はそのままで古いデータが新鮮扱いされることはない。
 * 返すのは公開の動画メタデータのみ。ブラウザからの cross-origin fetch のため
 * Access-Control-Allow-Origin: * をつける（認証情報は使わない）。
 */
/**
 * v1.35（仕様 8.3）：動画情報キャッシュのスライド更新。保存から
 * refreshAfterSeconds 以上過ぎたエントリを、同じ中身（cachedAt はそのまま）
 * で保存し直し、KV の期限を30日延ばす。よく見られる動画だけが残り続ける。
 * 応答を遅くしないよう呼び出し側は ctx.waitUntil で回す。失敗しても
 * 返却は止めない。HIT のときは新鮮さの半分（下限12時間・上限3日）を
 * 過ぎたら延ばす。STALE のときは3日を過ぎたら延ばす。
 */
async function refreshVideoinfoCache(env, cacheKey, envelope, nowSeconds, refreshAfterSeconds) {
  const age = nowSeconds - (envelope.cachedAt || 0);
  if (age <= refreshAfterSeconds) return;
  try {
    await env.ABE_CACHE.put(cacheKey, JSON.stringify(envelope), {
      expirationTtl: VIDEOINFO_STORE_SECONDS,
    });
  } catch (_e) {
    // 保存し直しの失敗は返却を止めない。
  }
}

/**
 * videoinfo の公開応答からストリームURL一覧を除く（アプリ側
 * routers/videos/watch.py の _public_videoinfo と同じ扱い）。
 * このエンドポイントは認証なし・CORS 公開・public キャッシュつきのため、
 * formatStreams / adaptiveFormats をそのまま返すと一般ユーザーでも
 * レベル上限超え画質・音質のURLが取れてしまう。フロントはメタデータ
 * 用途でしか使っていない。
 * 資格で出し分ける方法は採らない：chat の proof はログイン済みの
 * 一般ユーザーにも発行されるため proof 必須にしても上限回避は防げず、
 * アプリサーバーだけが持つ共有秘密も存在しない（新規発行はしない）。
 * アプリ側のダウンロード補完（_fetch_worker_videoinfo）は、Render の
 * /api/videoinfo が既に形式を除いて返すため、新規取得分では元々
 * 形式を受け取っていない。ここで除くのは旧キャッシュに残った形式
 * URL（署名つきで期限も短い）だけで、補完の主経路（自前 Innertube・
 * Invidious 代替）には影響しない。
 */
function publicVideoinfo(data) {
  if (!data || typeof data !== "object") return data;
  if (!("formatStreams" in data) && !("adaptiveFormats" in data)) return data;
  const out = { ...data };
  delete out.formatStreams;
  delete out.adaptiveFormats;
  return out;
}

// v1.96: タイトルだけの薄いメタデータか（Render 側 _is_thin_videoinfo と同判定）。
// 旧形式キャッシュが24時間「新鮮」扱いで残ると作者・尺が空の表示が続くため、
// 薄い結果は新鮮扱いせず取り直し、保存・共有キャッシュも短くする。
function isThinVideoinfo(data) {
  if (!data || typeof data !== "object") return true;
  if (!data.title) return true;
  return !data.author && !(Number(data.lengthSeconds) > 0);
}

async function handleCacheVideoinfo(request, env, url, ctx) {
  const t0 = Date.now();
  const videoId = decodeURIComponent(url.pathname.slice("/api/cache/videoinfo/".length));
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
    return cacheResponse({ ok: false, error: "invalid_video_id" }, 400, "NONE", workerMsHeaders(t0));
  }

  // IP 単位のレートリミット（60秒に 100 回まで）。ウィンドウを過ぎたら数え直す。
  // 高速化：レート読み・キャッシュ読み・設定読みを並列化し、レートの書き込みは
  // 応答を待たせず裏側（waitUntil）に回す。
  const clientIp = getClientIp(request);
  const rateKey = `cache_rate:${clientIp}`;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const cacheKey = `api_cache:videoinfo:${videoId}`;
  const [rate, cacheRaw, cfg] = await Promise.all([
    readRateCounter(env, rateKey),
    env.ABE_CACHE.get(cacheKey).catch(() => null),
    readSiteConfig(env),
  ]);
  const inWindow = !!rate.firstAt && nowSeconds - rate.firstAt < CACHE_RATE_WINDOW_SECONDS;
  const effectiveCount = inWindow ? rate.count : 0;
  // レート制限の判定はキャッシュ判定の後。従来は HIT まで 429 に
  // なっていた（学校NAT等の共有IPでは、誰かの MISS 連打で全員の
  // キャッシュ表示まで止まる）。制限はオリジン取得（MISS）だけに
  // かける。書き込み節約：カウントも MISS のときだけ書く。
  let envelope = null;
  try {
    if (cacheRaw) envelope = JSON.parse(cacheRaw);
  } catch (_e) {
    envelope = null;
  }
  // 旧キャッシュに形式URLが残っていても公開応答に出さない。
  // envelope 自体を除去済みにしておくと、スライド更新で保存し直す
  // ときにも形式URLが KV に残り続けない。
  if (envelope && envelope.data) envelope.data = publicVideoinfo(envelope.data);

  // v1.30：新鮮とみなす時間は owner の設定（ttl.videoinfo_hours、既定24時間）。
  const videoinfoFreshSeconds = cfg.ttl.videoinfo_hours * 60 * 60;

  // 新鮮なキャッシュがあれば Render に触らず即返す。
  if (envelope && envelope.data && !isThinVideoinfo(envelope.data) && nowSeconds - (envelope.cachedAt || 0) < videoinfoFreshSeconds) {
    if (ctx) {
      if (Math.random() < 0.1) ctx.waitUntil(recordCacheStat(env, "videoinfo", "hit"));
      // v1.35：新鮮さの半分（下限12時間・上限3日）を過ぎていたら期限を延ばす。
      const refreshAfter = Math.max(
        12 * 60 * 60,
        Math.min(VIDEOINFO_REFRESH_AFTER_SECONDS, videoinfoFreshSeconds / 2),
      );
      ctx.waitUntil(refreshVideoinfoCache(env, cacheKey, envelope, nowSeconds, refreshAfter));
    }
    return cacheResponse(envelope.data, 200, "HIT", workerMsHeaders(t0));
  }

  if (effectiveCount >= CACHE_RATE_MAX_REQUESTS) {
    // 制限中でも期限切れキャッシュがあればそれを返す（stale）。
    if (envelope && envelope.data && envelope.data.title) {
      return cacheResponse(envelope.data, 200, "STALE", workerMsHeaders(t0));
    }
    return cacheResponse({ ok: false, error: "rate_limited" }, 429, "NONE", workerMsHeaders(t0));
  }

  // ミス／期限切れ：Render の /api/videoinfo へ問い合わせる。
  // v1.82: このエンドポイントは公開メタデータ（形式URL除去済み）なので
  // Cookie は送らない。旧・無署名Cookieは移行期限（2026-12-17）後に
  // 拒否されるため依存を切った。X-Abe-Origin で Render 側の
  // Worker フォールバック（循環）も止める。
  let freshData = null;
  try {
    const resp = await fetch(`${RENDER_ORIGIN}/api/videoinfo/${encodeURIComponent(videoId)}`, {
      headers: { "X-Abe-Origin": "worker" },
      signal: AbortSignal.timeout(10000), // アプリ側の見切り（10秒）に合わせ、Render を20秒も待たない
    });
    if (resp.ok) {
      const parsed = publicVideoinfo(await resp.json());
      // タイトルすら無い空メタデータは成功として保存しない
      // （従来は30日保存され、空表示が固定されていた）。
      if (parsed && parsed.title) freshData = parsed;
    }
  } catch (_e) {
    freshData = null;
  }

  if (freshData !== null) {
    // KV 保存は応答を待たせず裏側に回す（保存の失敗は返却を止めない）。
    if (ctx) {
      ctx.waitUntil(
        env.ABE_CACHE.put(
          cacheKey,
          JSON.stringify({ data: freshData, cachedAt: nowSeconds }),
          { expirationTtl: isThinVideoinfo(freshData) ? 300 : VIDEOINFO_STORE_SECONDS },
        ).catch(() => {}),
      );
      ctx.waitUntil(recordRateHit(env, rateKey, effectiveCount + 1, inWindow ? rate.firstAt : nowSeconds));
      if (Math.random() < 0.1) ctx.waitUntil(recordCacheStat(env, "videoinfo", "miss"));
    }
    return cacheResponse(freshData, 200, "MISS", workerMsHeaders(t0));
  }

  // Render 障害時：期限切れでもキャッシュが残っていればそれを返す。
  if (envelope && envelope.data && envelope.data.title) {
    if (ctx) {
      if (Math.random() < 0.1) ctx.waitUntil(recordCacheStat(env, "videoinfo", "stale"));
      // v1.35：障害中も人気の動画の期限を延ばし、復旧までの代替表示を保つ。
      ctx.waitUntil(refreshVideoinfoCache(env, cacheKey, envelope, nowSeconds, VIDEOINFO_REFRESH_AFTER_SECONDS));
    }
    return cacheResponse(envelope.data, 200, "STALE", workerMsHeaders(t0));
  }
  return cacheResponse({ ok: false, error: "origin_unavailable" }, 502, "NONE", workerMsHeaders(t0));
}

/** キャッシュエンドポイント用のレスポンス（CORS と X-Cache つき）。 */
function cacheResponse(obj, status, cacheStatus, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      // エラー応答（429/502等）は共有キャッシュに残さない。
      "Cache-Control": obj && obj.error
        ? "no-store"
        : isThinVideoinfo(obj)
          ? "public, max-age=60, s-maxage=60"
          : "public, max-age=300, s-maxage=3600",
      "X-Cache": cacheStatus,
      ...extraHeaders,
    },
  });
}

/**
 * キャッシュ用レートリミットのカウントを書き込む。ウィンドウ分の TTL つき。
 */
async function recordRateHit(env, rateKey, count, firstAt) {
  // KV 書き込み上限（無料枠 1,000回/日）に達しても応答を止めない。
  try {
    await env.ABE_CONFIG.put(rateKey, JSON.stringify({ count, firstAt }), {
      expirationTtl: CACHE_RATE_WINDOW_SECONDS,
    });
  } catch (_e) {}
}

// v1.28 キャッシュの HIT／MISS を数える。KV（ABE_CACHE）に 1つの JSON として保存する。
// { videoinfo: {hit, miss, stale}, player: {hit, miss}, search: {hit, miss}, since: <UNIX秒> }
// 応答を遅くしないよう、呼び出し側は ctx.waitUntil で裏側に回す。
// 同時に来たリクエストで読み書きが重なると 1回分が消えることがある（おおよその数）。
const CACHE_STATS_KEY = "cache_stats";
const CACHE_STATS_TTL_SECONDS = 30 * 24 * 60 * 60;
const CACHE_CLEAR_PREFIXES = [
  ["videoinfo", "api_cache:videoinfo:"],
  ["player", "ytplayer:"],
  ["search", "ytsearch:"],
];

function emptyCacheStats() {
  return {
    videoinfo: { hit: 0, miss: 0, stale: 0 },
    player: { hit: 0, miss: 0 },
    search: { hit: 0, miss: 0 },
    since: Math.floor(Date.now() / 1000),
  };
}

async function recordCacheStat(env, kind, result) {
  try {
    const raw = await env.ABE_CACHE.get(CACHE_STATS_KEY);
    let stats = null;
    try {
      stats = raw ? JSON.parse(raw) : null;
    } catch (_e) {
      stats = null;
    }
    if (!stats || typeof stats !== "object") stats = emptyCacheStats();
    const bucket = stats[kind];
    if (bucket && typeof bucket[result] === "number") bucket[result] += 1;
    await env.ABE_CACHE.put(CACHE_STATS_KEY, JSON.stringify(stats), {
      expirationTtl: CACHE_STATS_TTL_SECONDS,
    });
  } catch (_e) {
    // 統計の保存失敗は本体の応答を止めない。
  }
}

/**
 * GET /api/stats/cache（v1.28・owner 専用）
 * キャッシュの HIT／MISS 数と保存中の件数を返す。owner トークン必須。
 * 返すのは { stats: {videoinfo:{hit,miss,stale}, player:{hit,miss}, search:{hit,miss}, since},
 *            entries: {videoinfo:{count,complete}, player:{...}, search:{...}} }。
 * entries の count は最大 1000 件まで数え、complete が false ならそれ以上ある。
 */
async function handleCacheStats(request, env, url) {
  const token = await requireOwnerTokenFromQuery(request, env, url);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  let stats = null;
  try {
    const raw = await env.ABE_CACHE.get(CACHE_STATS_KEY);
    if (raw) stats = JSON.parse(raw);
  } catch (_e) {
    stats = null;
  }
  if (!stats || typeof stats !== "object") {
    stats = { videoinfo: { hit: 0, miss: 0, stale: 0 }, player: { hit: 0, miss: 0 }, search: { hit: 0, miss: 0 }, since: null };
  }
  const entries = {};
  for (const [name, prefix] of CACHE_CLEAR_PREFIXES) {
    try {
      const listed = await env.ABE_CACHE.list({ prefix, limit: 1000 });
      entries[name] = { count: (listed.keys || []).length, complete: !!listed.list_complete };
    } catch (_e) {
      entries[name] = { count: 0, complete: false };
    }
  }
  return jsonResponse({ ok: true, stats, entries });
}

/**
 * POST /api/owner/cache/clear（v1.28・owner 専用）
 * リクエスト JSON: { "token": "<owner トークン>" }。
 * 動画情報・プレイヤー・検索のキャッシュ（KV の3つの接頭辞）を全部削除する。
 * 削除した件数を種類ごとに返す。ヒット率の数え直しも最初からにするため、
 * 統計（cache_stats）も一緒に消す。削除は最大 500 件（種類ごとに 5ページ×100件）
 * まで行い、それ以上ある場合は残る（もう一度押せば続きを消せる）。
 */
async function handleOwnerCacheClear(request, env) {
  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  const token = await requireOwnerToken(request, env, body);
  if (!token) return jsonResponse({ ok: false, error: "not_owner" }, 403);
  const deleted = { videoinfo: 0, player: 0, search: 0 };
  for (const [name, prefix] of CACHE_CLEAR_PREFIXES) {
    let cursor;
    for (let page = 0; page < 5; page++) {
      let listed;
      try {
        listed = await env.ABE_CACHE.list({ prefix, cursor, limit: 100 });
      } catch (_e) {
        break;
      }
      for (const entry of listed.keys || []) {
        try {
          await env.ABE_CACHE.delete(entry.name);
          deleted[name] += 1;
        } catch (_e) {
          // 1件の削除失敗は全体を止めない。
        }
      }
      if (listed.list_complete) break;
      cursor = listed.cursor;
      if (!cursor) break;
    }
  }
  try {
    await env.ABE_CACHE.delete(CACHE_STATS_KEY);
  } catch (_e) {
    // 統計の削除失敗は結果を止めない。
  }
  const total = deleted.videoinfo + deleted.player + deleted.search;
  return jsonResponse({ ok: true, deleted, total });
}

/**
 * NASバックアップ用エクスポート（POST /api/owner/backup/export）
 * ABE_CONFIG のうち復旧に必要な重要キーだけを生文字列のまま返す。
 * トークン類（user_tokens: / vip_tokens:）・回数カウンタ（dl: / view:）・
 * レート制限系は絶対に含めない（許可リスト方式なので、列挙していない
 * キーは将来増えても自動では出ない）。
 *
 * 認証は次のどちらか必須：
 *   1. ヘッダー X-Backup-Secret が env.BACKUP_EXPORT_SECRET と一致
 *      （env 未設定・空ならこの経路は無効＝休眠。NAS の定期取得用）
 *   2. owner トークン（Authorization: Bearer <owner token>）
 * どちらも満たさなければ 403。POST 以外は 405。
 *
 * 上限：キー 10000 件・値の合計 16MB。超えたら truncated:true で打ち切る
 * （500 にはしない。途中までの分はそのまま返す）。
 * 応答に秘密値（ハッシュ含む）が入るため Cache-Control: no-store を付け、
 * 値やシークレットを console.log しない。
 */
const BACKUP_EXPORT_EXACT_KEYS = [
  "site_config",
  "session_generation",
  "total_access",
  "login_password_hash",
  "vip_passphrase_hash",
  "owner_passphrase_hash",
  "chat:messages",
];
const BACKUP_EXPORT_PREFIXES = ["users:", "feedback:", "bandwidth_usage:"];
const BACKUP_EXPORT_MAX_KEYS = 10000;
const BACKUP_EXPORT_MAX_VALUE_BYTES = 16 * 1024 * 1024;

/**
 * シークレット同士の定数時間比較。長さ（バイト数）が違う場合は即 false。
 * crypto.subtle.timingSafeEqual が使える環境（Cloudflare Workers）では
 * それを使い、無ければバイト単位の自前比較に落とす。
 */
function backupSecretMatches(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || !expected) {
    return false;
  }
  const encoder = new TextEncoder();
  const a = encoder.encode(provided);
  const b = encoder.encode(expected);
  if (a.length !== b.length) return false;
  try {
    if (crypto && crypto.subtle && typeof crypto.subtle.timingSafeEqual === "function") {
      return crypto.subtle.timingSafeEqual(a, b);
    }
  } catch (_e) {
    // 使えない環境では下の自前比較に落とす。
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function handleBackupExport(request, env) {
  if (request.method !== "POST") {
    return jsonResponse(
      { ok: false, error: "method_not_allowed" },
      405,
      { "Cache-Control": "no-store", Allow: "POST" },
    );
  }

  // 認証1：バックアップ用シークレット（env 未設定なら無効）。
  const secretOk = backupSecretMatches(
    request.headers.get("X-Backup-Secret") || "",
    typeof env.BACKUP_EXPORT_SECRET === "string" ? env.BACKUP_EXPORT_SECRET : "",
  );
  // 認証2：owner トークン（Authorization: Bearer のみ。ボディの token は
  // 受け付けないため、空オブジェクトを渡してボディ読みをさせない）。
  let ownerOk = false;
  if (!secretOk) {
    try {
      ownerOk = !!(await requireOwnerToken(request, env, {}));
    } catch (_e) {
      ownerOk = false; // KV 照合に失敗したら通さない（fail closed）。
    }
  }
  if (!secretOk && !ownerOk) {
    return jsonResponse(
      { ok: false, error: "forbidden" },
      403,
      { "Cache-Control": "no-store" },
    );
  }

  const entries = {};
  let count = 0;
  let totalValueBytes = 0;
  let truncated = false;
  const encoder = new TextEncoder();

  // 1件追加する。上限を超える場合は追加せず truncated を立てて false を返す
  // （呼び出し側はそこで全体を打ち切る）。
  const addEntry = (key, value) => {
    if (value === null || value === undefined) return true;
    const text = String(value);
    const size = encoder.encode(text).length;
    if (count >= BACKUP_EXPORT_MAX_KEYS
      || totalValueBytes + size > BACKUP_EXPORT_MAX_VALUE_BYTES) {
      truncated = true;
      return false;
    }
    entries[key] = text;
    count += 1;
    totalValueBytes += size;
    return true;
  };

  try {
    // 完全一致キー（存在するものだけ）。
    for (const key of BACKUP_EXPORT_EXACT_KEYS) {
      const value = await env.ABE_CONFIG.get(key);
      if (!addEntry(key, value)) break;
    }

    // 前方一致キー（cursor でページネーション）。
    if (!truncated) {
      for (const prefix of BACKUP_EXPORT_PREFIXES) {
        let cursor;
        let done = false;
        while (!done) {
          const listed = await env.ABE_CONFIG.list({ prefix, cursor, limit: 1000 });
          for (const entry of listed.keys || []) {
            // 許可リストの前方一致で引いたキーだけだが、念のため再確認する。
            if (!entry || typeof entry.name !== "string"
              || !entry.name.startsWith(prefix)) {
              continue;
            }
            const value = await env.ABE_CONFIG.get(entry.name);
            if (!addEntry(entry.name, value)) {
              done = true;
              break;
            }
          }
          if (done || listed.list_complete || !listed.cursor
            || listed.cursor === cursor) {
            break;
          }
          cursor = listed.cursor;
        }
        if (truncated) break;
      }
    }
  } catch (_e) {
    // 値やシークレットはログに出さない。理由不明の汎用エラーだけ返す。
    return jsonResponse(
      { ok: false, error: "backup_export_failed" },
      500,
      { "Cache-Control": "no-store" },
    );
  }

  return jsonResponse(
    {
      ok: true,
      exported_at: new Date().toISOString(),
      count,
      truncated,
      entries,
    },
    200,
    { "Cache-Control": "no-store" },
  );
}

/**
 * GET /api/session/generation
 * KV の session_generation（数値。未設定なら 0）を返す。
 * owner の一括強制ログアウトで世代番号を上げる土台。
 */
async function handleSessionGeneration(env) {
  const raw = await env.ABE_CONFIG.get("session_generation");
  const generation = raw === null ? 0 : Number(raw);
  return jsonResponse({
    ok: true,
    generation: Number.isFinite(generation) ? generation : 0,
  });
}

/**
 * POST /api/session/bump（owner 専用）
 * リクエスト JSON: { "token": "<owner トークン>" }（Authorization: Bearer でも可）。
 * owner トークンであることを確認してから session_generation を +1 する。
 * アプリ側はログイン Cookie に世代番号を埋め込んでおり、世代が上がると
 * 古い Cookie がすべて無効になる＝ログイン中の全員が強制ログアウトされる。
 * owner 自身の Cookie も古くなるため、owner もログアウトされる。
 * 成功: { ok: true, generation: <新しい世代番号> }
 * トークンが違う・owner でない: 403。
 */
async function handleSessionBump(request, env) {
  let token = "";
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) token = auth.slice(7).trim();
  if (!token) {
    try {
      const body = await request.json();
      if (body && typeof body.token === "string") token = body.token;
    } catch (_e) {
      token = "";
    }
  }
  if (!token) {
    return jsonResponse({ ok: false, error: "invalid_token" }, 403);
  }
  const record = await env.ABE_CONFIG.get(`vip_tokens:${token}`);
  if (!record) {
    return jsonResponse({ ok: false, error: "invalid_token" }, 403);
  }
  let role = "vip";
  try {
    const parsed = JSON.parse(record);
    if (parsed && parsed.role) role = parsed.role;
  } catch (_e) {
    role = "vip";
  }
  if (role !== "owner") {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const raw = await env.ABE_CONFIG.get("session_generation");
  const current = raw === null ? 0 : Number(raw);
  const next = (Number.isFinite(current) ? current : 0) + 1;
  await env.ABE_CONFIG.put("session_generation", String(next));
  return jsonResponse({ ok: true, generation: next });
}

/**
 * トークンの role を返す。"vip" / "owner" / null（存在しない・壊れている）。
 */
async function getTokenRole(env, token) {
  if (!token) return null;
  const record = await env.ABE_CONFIG.get(`vip_tokens:${token}`);
  if (!record) return null;
  try {
    const parsed = JSON.parse(record);
    if (parsed && (parsed.role === "vip" || parsed.role === "owner")) {
      return parsed.role;
    }
    return "vip";
  } catch (_e) {
    return "vip";
  }
}

/**
 * owner トークンを取り出す（Authorization: Bearer か、渡された JSON ボディの token）。
 * 有効な owner トークンならそのトークン文字列、違えば null を返す。
 * ボディは呼び出し側で一度だけ読む（Workers ではボディは二度読めないため、
 * ここでは渡された body を使い、未指定のときだけ自分で読む）。
 */
async function requireOwnerToken(request, env, body) {
  let token = "";
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) token = auth.slice(7).trim();
  if (!token) {
    const parsed = body !== undefined ? body : await readJsonBody(request);
    if (parsed && typeof parsed.token === "string") token = parsed.token;
  }
  if (!token) return null;
  const role = await getTokenRole(env, token);
  return role === "owner" ? token : null;
}

/** JSON ボディを安全に読む。読めなければ null。 */
async function readJsonBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : null;
  } catch (_e) {
    return null;
  }
}

/**
 * POST /api/auth/check-login
 * リクエスト JSON: { "password": "パスワード" }
 * KV の login_password_hash があればそちらと照合する。
 *   あれば { ok: 照合結果, configured: true }
 *   なければ { ok: false, configured: false }（アプリは環境変数で照合する）
 * パスワードそのものは保存しない。失敗は IP 単位で数え、10分に 20 回で 429。
 * （本当の回数制限はアプリ側のクライアント IP 単位で行う。ここは直接叩き
 * への備え。Render 経由では全ユーザーが同じ送信元 IP になるため緩めにする。）
 */
async function handleCheckLogin(request, env) {
  const clientIp = getClientIp(request);
  const rateKey = `login_rate:${clientIp}`;
  const rate = await readRateCounter(env, rateKey);
  if (rate.count >= 20) {
    return jsonResponse({ ok: false, error: "rate_limited" }, 429);
  }
  const body = await readJsonBody(request);
  const password = body && typeof body.password === "string" ? body.password : "";
  const storedHash = await env.ABE_CONFIG.get("login_password_hash");
  if (!storedHash) {
    return jsonResponse({ ok: false, configured: false });
  }
  if (!password) {
    await recordRateFailure(env, rateKey, rate);
    return jsonResponse({ ok: false, configured: true });
  }
  const inputHash = await sha256Hex(password);
  if (!timingSafeEqual(inputHash, storedHash.trim().toLowerCase())) {
    await recordRateFailure(env, rateKey, rate);
    return jsonResponse({ ok: false, configured: true });
  }
  await env.ABE_CONFIG.delete(rateKey);
  return jsonResponse({ ok: true, configured: true });
}

/**
 * POST /api/auth/set-login-hash（owner 専用）
 * リクエスト JSON: { "token": "<owner トークン>", "hash": "<SHA-256 16進 64文字>" }
 * ログインパスワードのハッシュを置き換える。以後のログインはこのハッシュが正
 * （環境変数の古いパスワードは使えなくなる）。同時に session_generation を
 * +1 して全員ログアウトさせる（変えた直後のなりすまし防止）。
 */
async function handleSetLoginHash(request, env) {
  const body = await readJsonBody(request);
  if (!body || typeof body.hash !== "string" || !/^[0-9a-f]{64}$/.test(body.hash)) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  await env.ABE_CONFIG.put("login_password_hash", body.hash.toLowerCase());
  const raw = await env.ABE_CONFIG.get("session_generation");
  const current = raw === null ? 0 : Number(raw);
  const next = (Number.isFinite(current) ? current : 0) + 1;
  await env.ABE_CONFIG.put("session_generation", String(next));
  return jsonResponse({ ok: true, generation: next });
}

/**
 * POST /api/vip/set-passphrase（owner 専用）
 * リクエスト JSON: { "token": "<owner トークン>", "role": "vip"|"owner",
 *                   "hash": "<SHA-256 16進 64文字>" }
 * その role の合言葉ハッシュを置き換える。同時にその role のトークンを
 * すべて無効化する（古い合言葉で入ったままのブラウザも使えなくなる）。
 */
async function handleSetPassphrase(request, env) {
  const body = await readJsonBody(request);
  if (
    !body ||
    (body.role !== "vip" && body.role !== "owner") ||
    typeof body.hash !== "string" ||
    !/^[0-9a-f]{64}$/.test(body.hash)
  ) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const key = body.role === "vip" ? "vip_passphrase_hash" : "owner_passphrase_hash";
  await env.ABE_CONFIG.put(key, body.hash.toLowerCase());
  // その role のトークンをすべて削除する。
  let cursor;
  let deleted = 0;
  for (let page = 0; page < 10; page++) {
    const listed = await env.ABE_CONFIG.list({ prefix: "vip_tokens:", cursor });
    for (const entry of listed.keys || []) {
      const role = await getTokenRole(env, entry.name.slice("vip_tokens:".length));
      if (role === body.role) {
        await env.ABE_CONFIG.delete(entry.name);
        deleted++;
      }
    }
    if (listed.list_complete) break;
    cursor = listed.cursor;
    if (!cursor) break;
  }
  return jsonResponse({ ok: true, role: body.role, revoked: deleted });
}

/** サイト全体の設定（KV site_config）。既定は {bandwidth_mode:"normal", wallpaper:null, thumb_quality:"standard", announcement:{text:"", enabled:false}, search_priority:["self","worker"], emergency:false, ttl:{videoinfo_hours:24, search_hours:1, thumb_max_age:86400}, bandwidth_guard:{enabled:false, monthly_budget_mb:4608}}。 */
// v1.46 経路再設計：Piped を削除し、検索バックエンドは self / worker の2つ。
const SEARCH_BACKENDS = ["self", "worker"];
const DEFAULT_SEARCH_PRIORITY = ["self", "worker"];

// v1.30 APIごとのTTL設定（仕様 8.2）：owner がキャッシュの保持時間を変えられる。
// 動画情報＝新鮮とみなす時間（時間）、検索＝新鮮とみなす時間（時間）、
// サムネイル＝エッジキャッシュの max-age（秒）。範囲外は既定に戻す。
const DEFAULT_TTL = { videoinfo_hours: 24, search_hours: 1, thumb_max_age: 86400 };

function cleanTtl(raw) {
  const out = { ...DEFAULT_TTL };
  if (!raw || typeof raw !== "object") return out;
  const vh = raw.videoinfo_hours;
  if (Number.isInteger(vh) && vh >= 1 && vh <= 72) out.videoinfo_hours = vh;
  const sh = raw.search_hours;
  if (Number.isInteger(sh) && sh >= 1 && sh <= 24) out.search_hours = sh;
  const ta = raw.thumb_max_age;
  // v1.59 (n5): サムネイルのキャッシュ上限 300 秒（キャッシュヘッダーの
  // ルール max-age=300）に合わせ、下限を 3600 から 300 に下げる。
  if (Number.isInteger(ta) && ta >= 300 && ta <= 604800) out.thumb_max_age = ta;
  return out;
}

// v1.46 自動帯域ガード：アプリ側が送信ペースから月間使用量を推定し、
// 予算を超えそうなら帯域モードを自動で節約に倒すための設定。
// 判定はアプリ側（core.py）が行い、ここは設定の保存と配布だけを担う。
const DEFAULT_BANDWIDTH_GUARD = { enabled: false, monthly_budget_mb: 4608 };

function cleanBandwidthGuard(raw) {
  const out = { ...DEFAULT_BANDWIDTH_GUARD };
  if (!raw || typeof raw !== "object") return out;
  if (raw.enabled === true) out.enabled = true;
  const mb = raw.monthly_budget_mb;
  if (Number.isInteger(mb) && mb >= 256 && mb <= 5120) out.monthly_budget_mb = mb;
  return out;
}

// v1.51 アクセス制限：公開／非公開（site_public、既定は公開）、IPブロック
// リスト（blocked_ips）、個人アカウント例外（ip_block_personal_exempt、
// 既定オフ）。ブロック対象IP・範囲の平文は owner 専用APIでだけ返し、公開の
// /api/site-settings には SHA-256 ハッシュだけを載せる（アプリは
// クライアントIPを正規化してハッシュで照合する）。前方一致は CIDR として
// 保存し、公開設定にはプレフィックス長とネットワークのハッシュだけを載せる。
const BLOCKED_IPS_MAX = 200;

function cleanBlockedIps(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const target = normalizeBlockedTarget(item.ip);
    if (!target || seen.has(target)) continue;
    seen.add(target);
    out.push({
      ip: target,
      note: typeof item.note === "string" ? item.note.slice(0, 100) : "",
      added_at: typeof item.added_at === "string" ? item.added_at : null,
    });
    if (out.length >= BLOCKED_IPS_MAX) break;
  }
  return out;
}

function cleanSearchPriority(raw) {
  if (!Array.isArray(raw) || raw.length !== SEARCH_BACKENDS.length) return [...DEFAULT_SEARCH_PRIORITY];
  const seen = new Set();
  for (const name of raw) {
    if (!SEARCH_BACKENDS.includes(name) || seen.has(name)) return [...DEFAULT_SEARCH_PRIORITY];
    seen.add(name);
  }
  return [...raw];
}

// é«éåï¼site_config ã¯æ»ãã«å¤ãããªãã®ã§ãã¡ã¢ãªåã«60ç§ã­ã£ãã·ã¥ããã
// ï¼Worker ã® isolate ã¯ãªã¯ã¨ã¹ãéã§åå©ç¨ããããowner ãå¤ããç´å¾ã¯
// writeSiteConfig ã§ãã®ã­ã£ãã·ã¥ãæ¶ãã®ã§ãæå¤§60ç§ã®å¤ãã§åã¾ããï¼
let _siteConfigMemCache = null;
let _siteConfigMemCacheAt = 0;
const SITE_CONFIG_MEM_TTL_MS = 60 * 1000;

/** Worker åã®å¦çæéï¼msï¼ãè¿ãããããéåº¦ã®è¨æ¸¬ç¨ã§ãç§å¯æå ±ã¯å«ã¾ãªãã */
function workerMsHeaders(t0) {
  return { "X-Worker-Ms": String(Date.now() - t0) };
}

// v2.32 動画配信ブロックリスト。null=未設定（本体・プロキシ側の既定が
// 有効）、配列=owner設定の有効リスト。形式検証の正は本体側で、ここでも
// 件数・形だけは守る（壊れた値で全開通・全遮断にならないように）。
function cleanBlockedDomains(value) {
  if (!Array.isArray(value) || value.length > 200) return null;
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== "string") return null;
    const domain = item.trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)) return null;
    if (!seen.has(domain)) { seen.add(domain); out.push(domain); }
  }
  return out;
}

async function readSiteConfig(env) {
  const defaults = { bandwidth_mode: "normal", wallpaper: null, thumb_quality: "standard", announcement: { text: "", enabled: false }, search_priority: [...DEFAULT_SEARCH_PRIORITY], emergency: false, ttl: { ...DEFAULT_TTL }, bandwidth_guard: { ...DEFAULT_BANDWIDTH_GUARD }, site_public: true, blocked_ips: [], ip_block_personal_exempt: false, web_proxy_enabled: false, web_proxy_blocked_domains: null };
  // 高速化：60秒以内の再読ならメモリ内の値を返す（KV 読みを省く）。
  if (_siteConfigMemCache && Date.now() - _siteConfigMemCacheAt < SITE_CONFIG_MEM_TTL_MS) {
    return _siteConfigMemCache;
  }
  try {
    const raw = await env.ABE_CONFIG.get("site_config");
    if (!raw) {
      _siteConfigMemCache = defaults;
      _siteConfigMemCacheAt = Date.now();
      return defaults;
    }
    const parsed = JSON.parse(raw);
    const mode = parsed.bandwidth_mode;
    const quality = parsed.thumb_quality;
    const ann = parsed.announcement;
    const cfg = {
      bandwidth_mode:
        mode === "limited" || mode === "relaxed" ? mode : "normal",
      wallpaper:
        parsed.wallpaper && typeof parsed.wallpaper === "object"
          ? parsed.wallpaper
          : null,
      thumb_quality:
        quality === "high" || quality === "economy" ? quality : "standard",
      announcement:
        ann && typeof ann === "object" && typeof ann.text === "string" && ann.text.length <= 200
          ? { text: ann.text, enabled: ann.enabled === true }
          : { text: "", enabled: false },
      search_priority: cleanSearchPriority(parsed.search_priority),
      // v1.29 緊急帯域保護モード：on のとき全員が最低画質・free のダウンロード停止・プリフェッチ停止。
      emergency: parsed.emergency === true,
      // v1.30 APIごとのTTL設定：動画情報・検索・サムネイルのキャッシュ保持時間。
      ttl: cleanTtl(parsed.ttl),
      // v1.46 自動帯域ガードの設定（判定はアプリ側）。
      bandwidth_guard: cleanBandwidthGuard(parsed.bandwidth_guard),
      // v1.51 アクセス制限。非公開は明示的に false のときだけ。
      site_public: parsed.site_public !== false,
      blocked_ips: cleanBlockedIps(parsed.blocked_ips),
      ip_block_personal_exempt: parsed.ip_block_personal_exempt === true,
      // v1.63 Webプロキシ別サービスの有効化トグル（既定オフ）。
      web_proxy_enabled: parsed.web_proxy_enabled === true,
      // v2.32 動画配信ブロックリスト（null=既定）。
      web_proxy_blocked_domains: cleanBlockedDomains(parsed.web_proxy_blocked_domains),
    };
    _siteConfigMemCache = cfg;
    _siteConfigMemCacheAt = Date.now();
    return cfg;
  } catch (_e) {
    return defaults;
  }
}

async function writeSiteConfig(env, cfg) {
  // メモリ内のキャッシュを消し、次回の読みで KV の新しい値を読むようにする。
  _siteConfigMemCache = null;
  await env.ABE_CONFIG.put("site_config", JSON.stringify(cfg));
}

/**
 * GET /api/site-settings（公開）
 * { ok, bandwidth_mode, wallpaper, thumb_quality, announcement, search_priority, emergency, ttl, total_access } を返す。
 * 帯域モード・固定壁紙・お知らせバナー・検索APIの優先順位・緊急帯域保護モード・キャッシュの保持時間・累計アクセス数は全員が読むものなので認証なし。
 */
async function handleSiteSettings(env) {
  const cfg = await readSiteConfig(env);
  const raw = await env.ABE_CONFIG.get("total_access");
  const total = raw === null ? 0 : Number(raw);
  const loginHash = await env.ABE_CONFIG.get("login_password_hash");
  // v1.51: ブロック対象IP・範囲は平文を出さず、照合用ハッシュだけを返す。
  // 前方一致はプレフィックス長だけを添え、ネットワーク自体はハッシュ化する。
  const blockedEntries = cfg.blocked_ips || [];
  const blockedIpHashes = await Promise.all(
    blockedEntries
      .filter((entry) => !entry.ip.includes("/"))
      .map((entry) => sha256Hex(entry.ip)),
  );
  const blockedIpPrefixHashes = await Promise.all(
    blockedEntries
      .filter((entry) => entry.ip.includes("/"))
      .map(async (entry) => ({
        prefix_length: Number(entry.ip.slice(entry.ip.lastIndexOf("/") + 1)),
        hash: await sha256Hex(`prefix:${entry.ip}`),
      })),
  );
  return jsonResponse({
    ok: true,
    bandwidth_mode: cfg.bandwidth_mode,
    wallpaper: cfg.wallpaper,
    thumb_quality: cfg.thumb_quality,
    announcement: cfg.announcement,
    search_priority: cfg.search_priority,
    emergency: cfg.emergency,
    ttl: cfg.ttl,
    bandwidth_guard: cfg.bandwidth_guard,
    site_public: cfg.site_public !== false,
    blocked_ip_hashes: blockedIpHashes,
    blocked_ip_prefix_hashes: blockedIpPrefixHashes,
    ip_block_personal_exempt: cfg.ip_block_personal_exempt === true,
    web_proxy_enabled: cfg.web_proxy_enabled === true,
    web_proxy_blocked_domains: cfg.web_proxy_blocked_domains,
    total_access: Number.isFinite(total) ? total : 0,
    // ログインパスワードがサイトから変更済みかどうか（ハッシュ自体は出さない）。
    // アプリはこれを見て、KV パスワードと環境変数のどちらを正とするか決める。
    login_configured: !!loginHash,
  });
}

/**
 * POST /api/owner/site-config（owner 専用）
 * リクエスト JSON: { "token": "<owner トークン>",
 *                   "bandwidth_mode": "normal"|"limited"|"relaxed"（省略可）,
 *                   "wallpaper": null | {type:"color"|"image", value:"..."}（省略可）,
 *                   "thumb_quality": "high"|"standard"|"economy"（省略可）,
 *                   "announcement": null | {text:"...", enabled:true|false}（省略可）,
 *                   "search_priority": ["self","worker"] の並べ替え（省略可。
 *                     2つとも1回ずつ、重複なし。検索で使う API の優先順位）,
 *                   "emergency": true|false（省略可。緊急帯域保護モード。
 *                     on のとき全員が最低画質・free のダウンロード停止・プリフェッチ停止）,
 *                   "ttl": { "videoinfo_hours": 1〜72, "search_hours": 1〜24,
 *                     "thumb_max_age": 300〜604800（秒） }（省略可。v1.30 APIごとの
 *                     キャッシュ保持時間。入っていない項目は今の値のまま）,
 *                   "bandwidth_guard": { "enabled": true|false,
 *                     "monthly_budget_mb": 256〜5120 }（省略可。v1.46 自動帯域
 *                     ガード。入っていない項目は今の値のまま） }
 * 帯域モード・固定壁紙・サムネイル画質・お知らせバナー・検索APIの優先順位・緊急帯域保護モード・キャッシュの保持時間を変更する。変更した項目だけを更新する。
 * お知らせバナーの文面は200文字まで。null を送ると文面を空にして非表示に戻す。
 */
async function handleOwnerSiteConfig(request, env) {
  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const cfg = await readSiteConfig(env);
  if (body.bandwidth_mode !== undefined) {
    if (!["normal", "limited", "relaxed"].includes(body.bandwidth_mode)) {
      return jsonResponse({ ok: false, error: "invalid_mode" }, 400);
    }
    cfg.bandwidth_mode = body.bandwidth_mode;
  }
  if (body.wallpaper !== undefined) {
    const wp = body.wallpaper;
    if (wp === null) {
      cfg.wallpaper = null;
    } else if (
      wp &&
      typeof wp === "object" &&
      (wp.type === "color" || wp.type === "image") &&
      typeof wp.value === "string" &&
      wp.value.length > 0 &&
      wp.value.length <= 500 &&
      (wp.type === "color" || /^https?:\/\//.test(wp.value))
    ) {
      cfg.wallpaper = { type: wp.type, value: wp.value };
    } else {
      return jsonResponse({ ok: false, error: "invalid_wallpaper" }, 400);
    }
  }
  if (body.thumb_quality !== undefined) {
    if (!["high", "standard", "economy"].includes(body.thumb_quality)) {
      return jsonResponse({ ok: false, error: "invalid_thumb_quality" }, 400);
    }
    cfg.thumb_quality = body.thumb_quality;
  }
  if (body.announcement !== undefined) {
    const ann = body.announcement;
    if (ann === null) {
      cfg.announcement = { text: "", enabled: false };
    } else if (
      ann &&
      typeof ann === "object" &&
      typeof ann.text === "string" &&
      ann.text.length <= 200 &&
      (ann.enabled === true || ann.enabled === false)
    ) {
      cfg.announcement = { text: ann.text, enabled: ann.enabled };
    } else {
      return jsonResponse({ ok: false, error: "invalid_announcement" }, 400);
    }
  }
  if (body.search_priority !== undefined) {
    const prio = body.search_priority;
    if (
      !Array.isArray(prio) ||
      prio.length !== SEARCH_BACKENDS.length ||
      new Set(prio).size !== SEARCH_BACKENDS.length ||
      prio.some((name) => !SEARCH_BACKENDS.includes(name))
    ) {
      return jsonResponse({ ok: false, error: "invalid_search_priority" }, 400);
    }
    cfg.search_priority = [...prio];
  }
  if (body.emergency !== undefined) {
    if (body.emergency !== true && body.emergency !== false) {
      return jsonResponse({ ok: false, error: "invalid_emergency" }, 400);
    }
    cfg.emergency = body.emergency;
  }
  if (body.web_proxy_enabled !== undefined) {
    if (body.web_proxy_enabled !== true && body.web_proxy_enabled !== false) {
      return jsonResponse({ ok: false, error: "invalid_web_proxy_enabled" }, 400);
    }
    cfg.web_proxy_enabled = body.web_proxy_enabled;
  }
  if (body.web_proxy_blocked_domains !== undefined) {
    if (body.web_proxy_blocked_domains === null) {
      cfg.web_proxy_blocked_domains = null; // 既定に戻す
    } else {
      const cleaned = cleanBlockedDomains(body.web_proxy_blocked_domains);
      if (cleaned === null) {
        return jsonResponse({ ok: false, error: "invalid_web_proxy_blocked_domains" }, 400);
      }
      cfg.web_proxy_blocked_domains = cleaned;
    }
  }
  if (body.bandwidth_guard !== undefined) {
    const g = body.bandwidth_guard;
    if (!g || typeof g !== "object" || Array.isArray(g)) {
      return jsonResponse({ ok: false, error: "invalid_bandwidth_guard" }, 400);
    }
    const next = { ...cfg.bandwidth_guard };
    if (g.enabled !== undefined) {
      if (g.enabled !== true && g.enabled !== false) {
        return jsonResponse({ ok: false, error: "invalid_bandwidth_guard" }, 400);
      }
      next.enabled = g.enabled;
    }
    if (g.monthly_budget_mb !== undefined) {
      if (!Number.isInteger(g.monthly_budget_mb) || g.monthly_budget_mb < 256 || g.monthly_budget_mb > 5120) {
        return jsonResponse({ ok: false, error: "invalid_bandwidth_guard" }, 400);
      }
      next.monthly_budget_mb = g.monthly_budget_mb;
    }
    cfg.bandwidth_guard = next;
  }
  if (body.ttl !== undefined) {
    const t = body.ttl;
    if (!t || typeof t !== "object" || Array.isArray(t)) {
      return jsonResponse({ ok: false, error: "invalid_ttl" }, 400);
    }
    const next = { ...cfg.ttl };
    if (t.videoinfo_hours !== undefined) {
      if (!Number.isInteger(t.videoinfo_hours) || t.videoinfo_hours < 1 || t.videoinfo_hours > 72) {
        return jsonResponse({ ok: false, error: "invalid_ttl" }, 400);
      }
      next.videoinfo_hours = t.videoinfo_hours;
    }
    if (t.search_hours !== undefined) {
      if (!Number.isInteger(t.search_hours) || t.search_hours < 1 || t.search_hours > 24) {
        return jsonResponse({ ok: false, error: "invalid_ttl" }, 400);
      }
      next.search_hours = t.search_hours;
    }
    if (t.thumb_max_age !== undefined) {
      // v1.59 (n5): 下限を 3600 から 300 に下げる（cleanTtl と同じ）。
      if (!Number.isInteger(t.thumb_max_age) || t.thumb_max_age < 300 || t.thumb_max_age > 604800) {
        return jsonResponse({ ok: false, error: "invalid_ttl" }, 400);
      }
      next.thumb_max_age = t.thumb_max_age;
    }
    cfg.ttl = next;
  }
  await writeSiteConfig(env, cfg);
  return jsonResponse({ ok: true, bandwidth_mode: cfg.bandwidth_mode, wallpaper: cfg.wallpaper, thumb_quality: cfg.thumb_quality, announcement: cfg.announcement, search_priority: cfg.search_priority, emergency: cfg.emergency, ttl: cfg.ttl, bandwidth_guard: cfg.bandwidth_guard, web_proxy_enabled: cfg.web_proxy_enabled === true, web_proxy_blocked_domains: cfg.web_proxy_blocked_domains });
}

/**
 * GET /api/owner/access-control（owner 専用・v1.51）
 * 公開状態・ブロック中IP一覧（平文）・個人アカウント例外を返す。
 * 平文を返すのはこの owner 専用経路だけ。
 */
async function handleOwnerAccessControlGet(request, env, url) {
  const token = await requireOwnerTokenFromQuery(request, env, url);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const cfg = await readSiteConfig(env);
  return jsonResponse({
    ok: true,
    site_public: cfg.site_public !== false,
    blocked_ips: cfg.blocked_ips || [],
    ip_block_personal_exempt: cfg.ip_block_personal_exempt === true,
  });
}

/**
 * POST /api/owner/access-control（owner 専用・v1.51）
 * リクエスト JSON: { "token": "...",
 *   "site_public"?: true|false,
 *   "ip_block_personal_exempt"?: true|false,
 *   "add_blocked_ip"?: { "ip": "203.0.113.10" | "203.0.113.0/24", "note": "メモ" },
 *   "remove_blocked_ip"?: "203.0.113.10" | "203.0.113.0/24" }
 * 変更した項目だけを更新する。自動で誰かをブロックする挙動はなく手動のみ。
 */
async function handleOwnerAccessControl(request, env) {
  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, error: "invalid_request" }, 400);
  }
  const token = await requireOwnerToken(request, env, body);
  if (!token) {
    return jsonResponse({ ok: false, error: "not_owner" }, 403);
  }
  const cfg = await readSiteConfig(env);
  if (body.site_public !== undefined) {
    if (body.site_public !== true && body.site_public !== false) {
      return jsonResponse({ ok: false, error: "公開状態の設定が正しくありません" }, 400);
    }
    cfg.site_public = body.site_public;
  }
  if (body.ip_block_personal_exempt !== undefined) {
    if (body.ip_block_personal_exempt !== true && body.ip_block_personal_exempt !== false) {
      return jsonResponse({ ok: false, error: "個人アカウント例外の設定が正しくありません" }, 400);
    }
    cfg.ip_block_personal_exempt = body.ip_block_personal_exempt;
  }
  if (body.add_blocked_ip !== undefined) {
    const add = body.add_blocked_ip;
    const target = add && typeof add === "object"
      ? normalizeBlockedTarget(add.ip)
      : null;
    if (!target) {
      return jsonResponse({ ok: false, error: "IPアドレス／範囲の形式が正しくありません" }, 400);
    }
    const note = typeof add.note === "string" ? add.note.slice(0, 100) : "";
    const list = cleanBlockedIps(cfg.blocked_ips);
    const existing = list.find((entry) => entry.ip === target);
    if (existing) {
      existing.note = note;
    } else {
      if (list.length >= BLOCKED_IPS_MAX) {
        return jsonResponse({ ok: false, error: "ブロックできるIP・範囲の上限に達しています" }, 400);
      }
      list.push({ ip: target, note, added_at: new Date().toISOString() });
    }
    cfg.blocked_ips = list;
  }
  if (body.remove_blocked_ip !== undefined) {
    const target = normalizeBlockedTarget(body.remove_blocked_ip);
    if (!target) {
      return jsonResponse({ ok: false, error: "IPアドレス／範囲の形式が正しくありません" }, 400);
    }
    cfg.blocked_ips = cleanBlockedIps(cfg.blocked_ips).filter(
      (entry) => entry.ip !== target,
    );
  }
  await writeSiteConfig(env, cfg);
  return jsonResponse({
    ok: true,
    site_public: cfg.site_public !== false,
    blocked_ips: cfg.blocked_ips || [],
    ip_block_personal_exempt: cfg.ip_block_personal_exempt === true,
  });
}

/**
 * POST /api/stats/access
 * リクエスト JSON: { "delta": 増やす数（1〜100） }。累計アクセス数を増やす。
 * ログイン時にアプリが呼ぶ。IP 単位で 60 秒に 100 回までのレートリミットつき。
 * （KV に原子加算はないため読み書きの競合で多少の誤差が出る。目安の数値。）
 */
async function handleStatsAccess(request, env) {
  const clientIp = getClientIp(request);
  const rateKey = `stats_rate:${clientIp}`;
  const rate = await readRateCounter(env, rateKey);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const inWindow = !!rate.firstAt && nowSeconds - rate.firstAt < 60;
  const effectiveCount = inWindow ? rate.count : 0;
  if (effectiveCount >= 100) {
    return jsonResponse({ ok: false, error: "rate_limited" }, 429);
  }
  await recordRateHit(env, rateKey, effectiveCount + 1, inWindow ? rate.firstAt : nowSeconds);
  const body = await readJsonBody(request);
  const delta = body && Number.isInteger(body.delta) ? body.delta : 1;
  if (delta < 1 || delta > 100) {
    return jsonResponse({ ok: false, error: "invalid_delta" }, 400);
  }
  const raw = await env.ABE_CONFIG.get("total_access");
  const current = raw === null ? 0 : Number(raw);
  const next = (Number.isFinite(current) ? current : 0) + delta;
  await env.ABE_CONFIG.put("total_access", String(next));
  return jsonResponse({ ok: true, total_access: next });
}

/**
 * 帯域の月次累積（v1.47）：アプリが送った量の当月累積を KV に永続化する。
 * キーは bandwidth_usage:<YYYY-MM>（JST の月）で、値は
 * {bytes, requests, by_path:{<group>:{bytes,requests}}, updated_at} の JSON。
 * アプリは「KV 記録済み分＋自プロセスの未記録分」の絶対値スナップショットを
 * POST してくるので、Worker は項目ごとの最大値を残す（再起動直後で古い
 * base しか知らないプロセスが、新しい累積を巻き戻さないため）。
 * アプリ側のプロセス内カウンタは再起動で 0 に戻るが、この記録は残るため、
 * 自動帯域ガードが月を通した実績で判定できるようになる。
 */
const BANDWIDTH_USAGE_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const BANDWIDTH_USAGE_MAX_GROUPS = 64;
const BANDWIDTH_USAGE_RATE_MAX = 120;

function jstMonth() {
  return jstToday().slice(0, 7);
}

function cleanBandwidthUsageValue(v) {
  return Number.isSafeInteger(v) && v > 0 ? v : 0;
}

function cleanBandwidthUsageByPath(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [group, v] of Object.entries(raw)) {
    if (typeof group !== "string" || group.length === 0 || group.length > 64) continue;
    if (!v || typeof v !== "object") continue;
    out[group] = {
      bytes: cleanBandwidthUsageValue(v.bytes),
      requests: cleanBandwidthUsageValue(v.requests),
    };
    if (Object.keys(out).length >= BANDWIDTH_USAGE_MAX_GROUPS) break;
  }
  return out;
}

function cleanBandwidthUsageRecord(raw) {
  if (!raw || typeof raw !== "object") return { bytes: 0, requests: 0, by_path: {} };
  return {
    bytes: cleanBandwidthUsageValue(raw.bytes),
    requests: cleanBandwidthUsageValue(raw.requests),
    by_path: cleanBandwidthUsageByPath(raw.by_path),
  };
}

async function readBandwidthUsage(env, month) {
  try {
    const raw = await env.ABE_CONFIG.get(`bandwidth_usage:${month}`);
    if (!raw) return { bytes: 0, requests: 0, by_path: {}, updated_at: null };
    const parsed = JSON.parse(raw);
    const rec = cleanBandwidthUsageRecord(parsed);
    rec.updated_at =
      parsed && typeof parsed.updated_at === "string" ? parsed.updated_at : null;
    return rec;
  } catch (_e) {
    return { bytes: 0, requests: 0, by_path: {}, updated_at: null };
  }
}

function bandwidthUsageResponse(month, rec) {
  return jsonResponse({
    ok: true,
    month,
    bytes: rec.bytes,
    requests: rec.requests,
    by_path: rec.by_path,
    updated_at: rec.updated_at || null,
  });
}

/**
 * GET /api/stats/bandwidth?month=YYYY-MM
 * 当月（JST）の累積送信量を返す。month 省略時は今月。
 * アプリが起動時に読み戻して、再起動前の累積を引き継ぐために使う。
 */
async function handleStatsBandwidthGet(request, env, url) {
  const monthParam = url.searchParams.get("month");
  const month =
    monthParam && BANDWIDTH_USAGE_MONTH_RE.test(monthParam) ? monthParam : jstMonth();
  const rec = await readBandwidthUsage(env, month);
  return bandwidthUsageResponse(month, rec);
}

/**
 * POST /api/stats/bandwidth
 * リクエスト JSON: { "month": "YYYY-MM", "bytes": 累積バイト数,
 *                    "requests": 累積リクエスト数,
 *                    "by_path": { "<group>": {"bytes":n, "requests":n} } }。
 * アプリが定期的に当月累積の絶対値を送り、KV に項目ごとの最大値を残す。
 * IP 単位で 60 秒に 120 回までのレートリミットつき。
 * （KV に原子加算はないため読み書きの競合で多少の誤差が出る。目安の数値。）
 */
async function handleStatsBandwidthPost(request, env) {
  const clientIp = getClientIp(request);
  const rateKey = `stats_rate:bw:${clientIp}`;
  const rate = await readRateCounter(env, rateKey);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const inWindow = !!rate.firstAt && nowSeconds - rate.firstAt < 60;
  const effectiveCount = inWindow ? rate.count : 0;
  if (effectiveCount >= BANDWIDTH_USAGE_RATE_MAX) {
    return jsonResponse({ ok: false, error: "rate_limited" }, 429);
  }
  await recordRateHit(env, rateKey, effectiveCount + 1, inWindow ? rate.firstAt : nowSeconds);
  const body = await readJsonBody(request);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, error: "invalid_body" }, 400);
  }
  const month =
    typeof body.month === "string" && BANDWIDTH_USAGE_MONTH_RE.test(body.month)
      ? body.month
      : null;
  if (!month) {
    return jsonResponse({ ok: false, error: "invalid_month" }, 400);
  }
  const incoming = cleanBandwidthUsageRecord(body);
  const current = await readBandwidthUsage(env, month);
  const mergedByPath = {};
  for (const group of new Set([
    ...Object.keys(current.by_path),
    ...Object.keys(incoming.by_path),
  ])) {
    const c = current.by_path[group] || { bytes: 0, requests: 0 };
    const i = incoming.by_path[group] || { bytes: 0, requests: 0 };
    mergedByPath[group] = {
      bytes: Math.max(c.bytes, i.bytes),
      requests: Math.max(c.requests, i.requests),
    };
  }
  const merged = {
    bytes: Math.max(current.bytes, incoming.bytes),
    requests: Math.max(current.requests, incoming.requests),
    by_path: mergedByPath,
    updated_at: new Date().toISOString(),
  };
  await env.ABE_CONFIG.put(`bandwidth_usage:${month}`, JSON.stringify(merged));
  return bandwidthUsageResponse(month, merged);
}

/**
 * GET /api/yt/search?q=...&nextpage=...（自作 YouTube 検索 API）
 * Cloudflare から YouTube の Innertube search API へ ANDROID クライアントで
 * 直結する。Render から youtubei へは接続層で弾かれるため、Cloudflare 経由が
 * 自作検索の本命ルート。通らなければ GAS 中継がフォールバックになる。
 * 公開の埋め込みキー（yt-dlp も使う公開キー。秘密情報ではない）を使う。
 * 検索結果は abehiroshi-cheap の検索結果と同じ形に整えて返す。
 * IP 単位で 60 秒に 30 回までのレートリミットつき。
 */
const YT_SEARCH_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const YT_SEARCH_HOSTS = [
  "https://www.youtube.com/youtubei/v1/search",
  "https://youtubei.googleapis.com/youtubei/v1/search",
];
const YT_SEARCH_UA =
  "com.google.android.youtube/20.10.38 (Linux; U; Android 11; Pixel 5) gzip";
// v1.57：WEB クライアントでヘッジするときの識別子。
const YT_WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const YT_WEB_CLIENT_VERSION = "2.20241201.00.00";

/**
 * v1.56：検索の絞り込み（並び順／投稿時期／長さ／種類）を YouTube の
 * search params（sp）に protobuf varint で自前エンコードする。
 * 構造：sort = field 1 varint、filter = field 2（length-delim）。
 * filter の内側：date = field 1 varint、type = field 2 varint、
 * duration = field 3 varint。値は全て 128 未満なので varint は1バイト。
 * sort: date=1, views=2（view_count も 2 として受ける）, rating=3。
 * relevance=0 は省略。date: hour=1, today=2, week=3, month=4, year=5。
 * type: video=1, channel=2, playlist=3, movie=4。
 * duration: short=1, medium=2, long=3。無効値は無視し、
 * 絞り込みが無ければ null を返す。結果は標準 base64（パディング付き）。
 */
function buildSearchParams(sort, date, duration, type) {
  const sortMap = { date: 1, views: 2, view_count: 2, rating: 3 };
  const dateMap = { hour: 1, today: 2, week: 3, month: 4, year: 5 };
  const typeMap = { video: 1, channel: 2, playlist: 3, movie: 4 };
  const durationMap = { short: 1, medium: 2, long: 3 };
  const sortVal = sortMap[sort] || 0;
  const dateVal = dateMap[date] || 0;
  const typeVal = typeMap[type] || 0;
  const durationVal = durationMap[duration] || 0;
  // field 2（filter）の内側を組み立てる。
  const filter = [];
  if (dateVal) filter.push(0x08, dateVal); // field 1, varint
  if (typeVal) filter.push(0x10, typeVal); // field 2, varint
  if (durationVal) filter.push(0x18, durationVal); // field 3, varint
  const outer = [];
  if (sortVal) outer.push(0x08, sortVal); // field 1, varint
  if (filter.length) outer.push(0x12, filter.length, ...filter); // field 2, length-delim
  if (!outer.length) return null;
  let binary = "";
  for (const b of outer) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * v1.57：続きページのトークンを正規化する。
 * 二重エンコード（%25 を含む）だけ1回 decodeURIComponent する。
 * 通常トークン・空・null は不変。1回だけのエンコードはそのままにする。
 */
function normalizeContinuationToken(token) {
  if (!token) return "";
  if (token.indexOf("%25") === -1) return token;
  try {
    return decodeURIComponent(token);
  } catch (_e) {
    return token;
  }
}

// v1.57：応答が検索結果の形をしているかの最低限の検査。
// ANDROID（sectionListRenderer）、WEB（twoColumnSearchResultsRenderer）、
// 続きページ（sectionListContinuation／appendContinuationItemsAction）の
// いずれかを持てば有効とする。
function hasSearchShape(d) {
  if (!d || typeof d !== "object") return false;
  const contents = d.contents || {};
  if (contents.sectionListRenderer) return true;
  if (contents.twoColumnSearchResultsRenderer) return true;
  if ((d.continuationContents || {}).sectionListContinuation) return true;
  const cmds = d.onResponseReceivedCommands || [];
  for (const c of cmds) {
    if (c && c.appendContinuationItemsAction) return true;
  }
  return false;
}

// v1.57：1クライアント分の Innertube search 取得（2ホストを並列レース）。
// raceYtHosts は ANDROID 専用ヘッダー固定のため流用せず、
// クライアントごとのヘッダーで自前で叩く。1回あたり 5秒で切る。
// 返すのは { data, controller }。data が null ならそのクライアントは失敗。
async function fetchYtSearchClient(clientName, body, controller) {
  const isWeb = clientName === "WEB";
  const clientBody = JSON.parse(JSON.stringify(body));
  clientBody.context = clientBody.context || {};
  clientBody.context.client = {
    clientName,
    clientVersion: isWeb ? YT_WEB_CLIENT_VERSION : "20.10.38",
    hl: "ja",
    gl: "JP",
  };
  if (!isWeb) clientBody.context.client.androidSdkVersion = 30;
  const headers = {
    "Content-Type": "application/json",
    "User-Agent": isWeb ? YT_WEB_UA : YT_SEARCH_UA,
    "X-YouTube-Client-Name": isWeb ? "1" : "3",
    "X-YouTube-Client-Version": isWeb ? YT_WEB_CLIENT_VERSION : "20.10.38",
  };
  const runRace = () =>
    Promise.any(
      YT_SEARCH_HOSTS.map((host) =>
        fetch(`${host}?key=${YT_SEARCH_KEY}`, {
          method: "POST",
          headers,
          body: JSON.stringify(clientBody),
          signal: AbortSignal.any
            ? AbortSignal.any([AbortSignal.timeout(YT_UPSTREAM_TIMEOUT_MS), controller.signal])
            : AbortSignal.timeout(YT_UPSTREAM_TIMEOUT_MS),
        }).then(async (resp) => {
          if (!resp.ok) throw new Error(`http_${resp.status}`);
          const d = await resp.json();
          if (!hasSearchShape(d)) throw new Error("no_search_shape");
          return d;
        })
      )
    );
  try {
    return { data: await runRace(), controller };
  } catch (_e) {
    return { data: null, controller };
  }
}

/**
 * v1.57：ANDROID／WEB の並列ヘッジで Innertube search を取る。
 * preferred を先行させ、猶予（ANDROID先行なら400ms、WEB先行なら600ms）
 * を過ぎても返らなければもう一方をヘッジ開始する。最初に有効な検索形
 * （hasSearchShape）を返した方を採用し、負けた方は中断する。
 * 両方失敗時は2秒待って1回だけ再試行する。visitorData は最初から
 * 使わず、待つこともしない（Innertube は visitorData なしで動く）。
 * 返すのは { data, retried, error }。data が null なら上流失敗。
 */
async function hedgedYtSearch(body, preferred) {
  const first = preferred === "WEB" ? "WEB" : "ANDROID";
  const second = first === "WEB" ? "ANDROID" : "WEB";
  const hedgeDelayMs = first === "WEB" ? 600 : 400;
  const runHedge = async () => {
    const ctrlFirst = new AbortController();
    const ctrlSecond = new AbortController();
    const firstP = fetchYtSearchClient(first, body, ctrlFirst);
    // 後発は猶予を過ぎたら開始する。開始は1回だけにし、同じ Promise を
    // 全員で待つ（二重に走らせない）。先行が猶予前に速く失敗したら
    // 猶予を待たずにその場で後発を開始する。
    let secondP = null;
    const startSecond = () => {
      if (!secondP) secondP = fetchYtSearchClient(second, body, ctrlSecond);
      return secondP;
    };
    let hedgeTimer = null;
    const secondTaggedP = new Promise((resolve) => {
      hedgeTimer = setTimeout(() => {
        startSecond().then((r) => resolve({ ...r, winner: second }));
      }, hedgeDelayMs);
    });
    const raced = await Promise.race([
      firstP.then((r) => ({ ...r, winner: first })),
      secondTaggedP,
    ]);
    if (hedgeTimer) clearTimeout(hedgeTimer);
    if (raced.data) {
      // 中断は成功した勝者が決まった後だけ。負けた方（走っていれば）を止める。
      if (raced.winner === first) ctrlSecond.abort();
      else ctrlFirst.abort();
      return { data: raced.data, error: "" };
    }
    // 先に返った方が失敗していたら、相手は中断せずに結果を待つ。
    // 先行の速い失敗では後発がまだ始まっていないことがあるため、
    // ここで開始する（開始済みなら同じ Promise を待つだけ）。
    const other =
      raced.winner === first
        ? await startSecond().catch(() => ({ data: null }))
        : await firstP.catch(() => ({ data: null }));
    if (other && other.data) return { data: other.data, error: "" };
    return { data: null, error: "both_clients_failed" };
  };
  try {
    const r = await runHedge();
    if (r.data) return { data: r.data, retried: false, error: "" };
  } catch (_e1) {
    // 下の再試行へ。
  }
  // 両方失敗時は2秒待って1回だけ再試行する。
  await new Promise((resolve) => setTimeout(resolve, 2000));
  try {
    const r2 = await runHedge();
    if (r2.data) return { data: r2.data, retried: true, error: "" };
    return { data: null, retried: true, error: r2.error || "both_clients_failed" };
  } catch (e2) {
    return { data: null, retried: true, error: String((e2 && e2.message) || e2) };
  }
}

/**
 * GET /api/yt/player/:video_id（v1.22 自作APIの安定化）
 * Innertube player API を Cloudflare から叩いて生の応答を返す。
 * Render からは YouTube へ直結できないため、アプリの自前ストリーム取得は
 * まずここを試す。検索と同じ公開キー・ANDROID クライアント。
 * 外部 API（Piped／Invidious／ねむの Worker）に頼らず自前で取るための軸。
 */
const YT_PLAYER_HOSTS = [
  "https://www.youtube.com/youtubei/v1/player",
  "https://youtubei.googleapis.com/youtubei/v1/player",
];

// v1.24 自作APIの高速化：プレイヤー取得と検索結果を KV（ABE_CACHE）にキャッシュする。
// ストリームURLの有効期限は約6時間なので、プレイヤーは保存6時間。
// 新鮮さは v1.89 で2時間→3時間に延ばした（URL期限まで3時間の余裕が
// あり、未キャッシュ取得の bot 判定失敗に当たる頻度を下げるため）。
// 検索結果の保存期間は2時間（新鮮とみなす時間は v1.30 から owner の設定
// site_config.ttl.search_hours、既定1時間。保存期間は新鮮さの2倍以上になる）。
// 同じ動画・同じ検索語の2回目以降は YouTube へ行かず即返す。1回あたりの
// タイムアウトは 8秒→5秒に短縮し、遅いホストを早く見切る。
const YT_PLAYER_FRESH_SECONDS = 3 * 60 * 60;
const YT_PLAYER_STORE_SECONDS = 6 * 60 * 60;
const YT_SEARCH_STORE_SECONDS = 2 * 60 * 60;
const YT_UPSTREAM_TIMEOUT_MS = 5000;

/**
 * 安定化：Innertube の2ホストを並列レースで叩く共通処理。
 * 両ホストとも失敗（一時的な上流障害・タイムアウト）したら1回だけ
 * やり直す。成功パスには何も足さない（遅くならない）。
 * validate は応答の最低限の検査（不正な応答は失敗扱いにして再試行する）。
 * 返すのは { data, retried, error }。data が null なら上流失敗。
 * 再試行の最悪時間は 5秒+3秒=8秒で、アプリ側のタイムアウト
 * （player 12秒・検索 15秒）には収まる。2回目は短めに切る。
 */
async function raceYtHosts(hosts, body, validate, timeoutMs, plan, clientHeaders) {
  const runRace = (timeoutOverride) =>
    Promise.any(
      hosts.map((host) =>
        fetch(`${host}?key=${YT_SEARCH_KEY}`, {
          method: "POST",
          headers: clientHeaders || {
            "Content-Type": "application/json",
            "User-Agent": YT_SEARCH_UA,
            "X-YouTube-Client-Name": "3",
            "X-YouTube-Client-Version": "20.10.38",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutOverride || timeoutMs || YT_UPSTREAM_TIMEOUT_MS),
        }).then(async (resp) => {
          if (!resp.ok) throw new Error(`http_${resp.status}`);
          const d = await resp.json();
          validate(d);
          return d;
        })
      )
    );
  // 再試行は直列に行う（ラウンド制）。plan 未指定時は従来通り
  // 「初回 → 2秒待って1回再試行」。player は v1.46 で3ラウンドに
  // 強化した plan を渡す（下記 handleYtPlayer 参照）。上流が一瞬だけ
  // 劣化した応答（streamingData なし等）を返すことがあり、間を置かずに
  // 叩き直しても同じ劣化応答が返るため、ラウンド間には待ちを入れる。
  // 成功パスには影響しない（失敗したときだけの待ち）。
  const rounds = plan && plan.length
    ? plan
    : [
        { timeout: timeoutMs || YT_UPSTREAM_TIMEOUT_MS, wait: 0 },
        { timeout: 3000, wait: 2000 },
      ];
  let lastErrs = [];
  for (let i = 0; i < rounds.length; i++) {
    if (rounds[i].wait) {
      await new Promise((resolve) => setTimeout(resolve, rounds[i].wait));
    }
    try {
      const data = await runRace(rounds[i].timeout);
      return { data, retried: i > 0, error: "" };
    } catch (e) {
      lastErrs = e && e.errors ? e.errors : [e];
      // v1.59 (n2): 存在しない動画は全ホストが同じ fatal_not_found を
      // 返す。再試行しても結果は変わらないので残りのラウンドを打切る。
      if (lastErrs.length > 0 && lastErrs.every((x) => x && (x.fatalNotFound || x.message === "fatal_not_found"))) {
        break;
      }
    }
  }
  return {
    data: null,
    retried: rounds.length > 1,
    error: lastErrs.map((x) => String(x && x.message ? x.message : x)).join("; "),
  };
}

/**
 * player 応答の軽量化：アプリが使う項目だけを残す。
 * 生の Innertube 応答（約197KB）から frameworkUpdates・endscreen・
 * playbackTracking・playerConfig・captions 等の未使用部分を落とし、
 * 約55KB 程度にする。KV 保存・転送・JSON解析が軽くなる。
 * 唯一の利用者（アプリの _fetch_self_innertube）が読む項目は全て残す。
 */
function trimPlayerData(d) {
  const sd = d.streamingData || {};
  const trimFmt = (f) => ({
    url: f.url || "",
    itag: f.itag,
    mimeType: f.mimeType || "",
    quality: f.quality || "",
    qualityLabel: f.qualityLabel || "",
    fps: f.fps || 0,
    width: f.width || 0,
    height: f.height || 0,
    bitrate: f.bitrate || 0,
  });
  return {
    playabilityStatus: d.playabilityStatus || {},
    streamingData: {
      expiresInSeconds: sd.expiresInSeconds,
      formats: (sd.formats || []).map(trimFmt),
      adaptiveFormats: (sd.adaptiveFormats || []).map(trimFmt),
      // v1.59 (N-Major): ライブ動画は formats/adaptiveFormats が空で
      // マニフェストだけを返すことがある。アプリ側がマニフェストを
      // 形式1本として合成できるよう残す。
      hlsManifestUrl: sd.hlsManifestUrl || "",
      dashManifestUrl: sd.dashManifestUrl || "",
    },
    // v1.59 (N-Major): ライブ判定に使う（KV キャッシュの可否）。
    // v1.94: Invidious 全滅時の動画情報フォールバック（アプリ側
    // _fetch_player_metadata）が作者・尺・再生数・サムネを表示できるよう
    // メタデータも残す。説明文は帯域のため2000文字で切る。
    videoDetails: (() => {
      const vd = d.videoDetails || {};
      return {
        title: vd.title || "",
        isLiveContent: !!vd.isLiveContent,
        author: vd.author || "",
        channelId: vd.channelId || "",
        lengthSeconds: vd.lengthSeconds || "0",
        viewCount: vd.viewCount || "0",
        shortDescription: String(vd.shortDescription || "").slice(0, 2000),
        thumbnail: {
          thumbnails: (((vd.thumbnail || {}).thumbnails) || [])
            .filter((t) => t && t.url)
            .slice(0, 4)
            .map((t) => ({ url: t.url, width: t.width || 0, height: t.height || 0 })),
        },
      };
    })(),
  };
}


// v1.98：visitorData の取得（KVに1時間キャッシュ）。失敗したら空文字を
// 返し、呼び出し側は通常の502／STALE 経路に進む（劣化させない）。
async function fetchYtVisitorData(env) {
  const cached = await env.ABE_CACHE.get("yt_visitor_data").catch(() => null);
  if (cached) return cached;
  const resp = await fetch(`https://www.youtube.com/youtubei/v1/visitor_id?key=${YT_SEARCH_KEY}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0",
      "X-YouTube-Client-Name": "1",
      "X-YouTube-Client-Version": "2.20240726.00.00",
    },
    body: JSON.stringify({
      context: { client: { clientName: "WEB", clientVersion: "2.20240726.00.00", hl: "ja", gl: "JP" } },
    }),
    signal: AbortSignal.timeout(1200),
  });
  if (!resp.ok) return "";
  const d = await resp.json().catch(() => null);
  const vd = (d && d.responseContext && d.responseContext.visitorData) || "";
  if (vd) {
    await env.ABE_CACHE.put("yt_visitor_data", vd, { expirationTtl: 3600 }).catch(() => {});
  }
  return vd;
}

async function handleYtPlayer(request, env, videoId, ctx) {
  const t0 = Date.now();
  const clientIp = getClientIp(request);
  const rateKey = `ytplayer_rate:${clientIp}`;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const cacheKey = `ytplayer:${videoId}`;
  // 高速化：レート読みとキャッシュ読みを並列化する。レートの書き込みは
  // 応答を待たせず裏側（waitUntil）に回す。KV 書き込みは読みより遅いため、
  // 毎リクエスト await していると HIT でも遅くなる。
  const [rate, cacheRaw] = await Promise.all([
    readRateCounter(env, rateKey),
    env.ABE_CACHE.get(cacheKey).catch(() => null),
  ]);
  const inWindow = !!rate.firstAt && nowSeconds - rate.firstAt < 60;
  const effectiveCount = inWindow ? rate.count : 0;
  // レート制限はキャッシュ判定の後（HIT は除外。共有IPで全員429に
  // なるのを防ぐ）。カウントも MISS のときだけ書く。

  // v1.24：新鮮なキャッシュがあれば YouTube へ行かず即返す。
  let envelope = null;
  try {
    if (cacheRaw) envelope = JSON.parse(cacheRaw);
  } catch (_e) {
    envelope = null;
  }
  // v1.89：IOS フォールバックで取れた応答は鮮度を短く保存する
  // （形式の種類が ANDROID より少ないため、ANDROID が復旧したら
  // 早めに取り直す）。envelope.freshSeconds があればそれを使う。
  const freshSeconds = (envelope && envelope.freshSeconds) || YT_PLAYER_FRESH_SECONDS;
  // URL入りの形式かマニフェストがある応答だけを HIT にする
  // （旧判定で保存された劣化応答を新鮮扱いで返し続けない）。
  const cachedUsable = (() => {
    if (!envelope || !envelope.data) return false;
    const sd = envelope.data.streamingData || {};
    const fmts = [...(sd.formats || []), ...(sd.adaptiveFormats || [])];
    return fmts.some((f) => f && f.url) || !!sd.hlsManifestUrl;
  })();
  if (cachedUsable && nowSeconds - (envelope.cachedAt || 0) < freshSeconds) {
    envelope.data._cache = "HIT";
    if (ctx && Math.random() < 0.1) ctx.waitUntil(recordCacheStat(env, "player", "hit"));
    return jsonResponse(envelope.data, 200, { "X-Cache": "HIT", "Cache-Control": "public, max-age=300, s-maxage=3600", ...workerMsHeaders(t0) });
  }
  if (effectiveCount >= 60) {
    // 制限中でも、URL期限内の前回応答があれば STALE で返す。
    if (cachedUsable) {
      const age = nowSeconds - (envelope.cachedAt || 0);
      const sd = envelope.data.streamingData || {};
      const urlLife = (sd.expiresInSeconds || YT_PLAYER_STORE_SECONDS) - 600;
      if (age < Math.min(YT_PLAYER_STORE_SECONDS, urlLife)) {
        envelope.data._cache = "STALE";
        return jsonResponse(envelope.data, 200, { "X-Cache": "STALE", "Cache-Control": "public, max-age=60, s-maxage=300", ...workerMsHeaders(t0) });
      }
    }
    return jsonResponse({ ok: false, error: "rate_limited" }, 429, workerMsHeaders(t0));
  }

  const androidBody = {
    context: {
      client: {
        clientName: "ANDROID",
        clientVersion: "20.10.38",
        androidSdkVersion: 30,
        hl: "ja",
        gl: "JP",
      },
    },
    videoId,
    contentCheckOk: true,
    racyCheckOk: true,
  };
  // v1.89 Innertube安定化：未キャッシュ取得は Cloudflare 出口 IP の
  // bot 判定の揺れで no_streaming_data が間欠的に返る（2026-12-14
  // 実測：未キャッシュ3本中2本が502、同じ動画は別経路では取得可）。
  // 同じ ANDROID クライアントの再試行だけでは抜けられないことが
  // あるため、ANDROID で取れなければ IOS クライアントでも試す
  // （IOS は形式の種類が少し少ないが URL 入りで返る。見れることが
  // 最優先）。あわせて成功判定を「URL入りの形式かマニフェストが
  // あること」まで厳しくし、劣化応答を成功としてキャッシュしない。
  // 最悪時間は ANDROID 3.5+1.2+2.5秒、IOS 0.8+2.5+1.5+2.5秒で
  // 合計約14.5秒（従来の3ラウンドと同じ上限、アプリ側16秒以内）。
  // v1.59 (n2): 存在しない動画は 502 ではなく 404 を返す。YouTube は
  // 存在しない動画に playabilityStatus=ERROR かつ videoDetails 空
  // （タイトルなし）を返す。LOGIN_REQUIRED / UNPLAYABLE は実在する
  // 動画なので 404 にしない（あくまで ERROR＋タイトルなしのときだけ）。
  let notFoundSeen = false;
  const validatePlayer = (d) => {
    const sd = (d && d.streamingData) || {};
    const fmts = [...(sd.formats || []), ...(sd.adaptiveFormats || [])];
    if (fmts.some((f) => f && f.url) || sd.hlsManifestUrl) return;
    const ps = (d && d.playabilityStatus) || {};
    const title = ((d && d.videoDetails) || {}).title || "";
    if (ps.status === "ERROR" && !title) {
      notFoundSeen = true;
      const e = new Error("fatal_not_found");
      e.fatalNotFound = true;
      throw e;
    }
    throw new Error(sd.formats || sd.adaptiveFormats ? "no_stream_url" : "no_streaming_data");
  };
  let attempt = await raceYtHosts(YT_PLAYER_HOSTS, androidBody, validatePlayer, undefined, [
    { timeout: 3000, wait: 0 },
    { timeout: 2500, wait: 1200 },
  ]);
  let source = "self-worker";
  let retried = attempt.retried;
  if (!attempt.data && !notFoundSeen) {
    const iosBody = {
      context: {
        client: {
          clientName: "IOS",
          clientVersion: "20.10.4",
          deviceModel: "iPhone16,2",
          hl: "ja",
          gl: "JP",
        },
      },
      videoId,
      contentCheckOk: true,
      racyCheckOk: true,
    };
    const iosAttempt = await raceYtHosts(YT_PLAYER_HOSTS, iosBody, validatePlayer, undefined, [
      { timeout: 2000, wait: 500 },
      { timeout: 2000, wait: 1000 },
    ], {
      "Content-Type": "application/json",
      "User-Agent": "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
      "X-YouTube-Client-Name": "5",
      "X-YouTube-Client-Version": "20.10.4",
    });
    if (iosAttempt.data) {
      attempt = iosAttempt;
      source = "self-worker-ios";
      retried = true;
    }
  }
  // v1.98 Innertube安定化その2（項目86）：ANDROID・IOS とも取れない
  // ときは visitorData を付けて ANDROID をもう1回だけ試す。出口IPの
  // bot判定は「素性の分からない新規クライアント」に対して厳しく
  // なることがあり、visitor_id で発行された識別子を付けると通る
  // 場合がある（2026-12-14 実測：visitor_id 取得可、付与しても
  // ANDROID 応答は通常通り URL 入り30形式）。第3クライアント
  // （ANDROID_VR／WEB_EMBEDDED_PLAYER／TVHTML5系／MUSIC系）は
  // 同日実測で全て LOGIN_REQUIRED／UNPLAYABLE／ERROR のため不採用。
  // visitorData は KV に1時間キャッシュし、失敗経路でしか使わない
  // ので通常時の遅さ・帯域には影響しない。最悪時間は
  // ANDROID 3+1.2+2.5、IOS 0.5+2+1+2、visitor取得1.2+再試行2.5で
  // 合計約15.9秒（アプリ側16秒以内）。
  if (!attempt.data && !notFoundSeen) {
    const visitorData = await fetchYtVisitorData(env).catch(() => "");
    if (visitorData) {
      const visitorBody = {
        context: {
          client: {
            clientName: "ANDROID",
            clientVersion: "20.10.38",
            androidSdkVersion: 30,
            hl: "ja",
            gl: "JP",
            visitorData,
          },
        },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      };
      const visitorAttempt = await raceYtHosts(YT_PLAYER_HOSTS, visitorBody, validatePlayer, undefined, [
        { timeout: 2500, wait: 0 },
      ], {
        "Content-Type": "application/json",
        "User-Agent": YT_SEARCH_UA,
        "X-YouTube-Client-Name": "3",
        "X-YouTube-Client-Version": "20.10.38",
        "X-Goog-Visitor-Id": visitorData,
      });
      if (visitorAttempt.data) {
        attempt = visitorAttempt;
        source = "self-worker-visitor";
        retried = true;
      }
    }
  }
  const { data, error: lastError } = attempt;
  if (!data) {
    if (notFoundSeen) {
      return jsonResponse({ ok: false, error: "not_found" }, 404, workerMsHeaders(t0));
    }
    // v1.89：再取得に失敗しても、KV に残っている前回の応答の
    // ストリームURLがまだ有効ならそれを返す（stale-on-error）。
    // 新鮮さ（3時間）を過ぎただけの応答を捨てて502にするより、
    // URL期限（約6時間）内は再生できる方が安定する。劣化応答が
    // 旧判定でキャッシュされていた場合に備え、URLの有無も確かめる。
    if (envelope && envelope.data) {
      const age = nowSeconds - (envelope.cachedAt || 0);
      const sd = envelope.data.streamingData || {};
      const fmts = [...(sd.formats || []), ...(sd.adaptiveFormats || [])];
      const usable = fmts.some((f) => f && f.url) || sd.hlsManifestUrl;
      const urlLife = (sd.expiresInSeconds || YT_PLAYER_STORE_SECONDS) - 600;
      if (usable && age < Math.min(YT_PLAYER_STORE_SECONDS, urlLife)) {
        envelope.data._cache = "STALE";
        return jsonResponse(envelope.data, 200, { "X-Cache": "STALE", "Cache-Control": "public, max-age=60, s-maxage=300", ...workerMsHeaders(t0) });
      }
    }
    return jsonResponse({ ok: false, error: "upstream_failed", detail: lastError }, 502, workerMsHeaders(t0));
  }
  const slim = trimPlayerData(data);
  slim._source = source;
  slim._cache = "MISS";
  if (ctx && Math.random() < 0.1) ctx.waitUntil(recordCacheStat(env, "player", "miss"));
  // v1.24：取得した結果を KV に保存する。保存を await せず裏側に回し、
  // 応答を遅らせない（保存の失敗は返却を止めない）。
  // MISS のときだけレートを数える。
  if (ctx) ctx.waitUntil(recordRateHit(env, rateKey, effectiveCount + 1, inWindow ? rate.firstAt : nowSeconds));
  if (ctx) {
    // v1.59 (N-Major): ライブの応答は KV に保存しない。マニフェストには
    // 有効期限があり、配信が終わることもあるため。
    if (!slim.videoDetails.isLiveContent) {
      ctx.waitUntil(
        env.ABE_CACHE.put(
          cacheKey,
          JSON.stringify({
            data: slim,
            cachedAt: nowSeconds,
            // v1.89：IOS 経由は鮮度30分（ANDROID 復旧後に取り直す）。
            ...(source === "self-worker-ios" || source === "self-worker-visitor" ? { freshSeconds: 30 * 60 } : {}),
          }),
          { expirationTtl: YT_PLAYER_STORE_SECONDS },
        ).catch(() => {}),
      );
    }
  }
  return jsonResponse(slim, 200, { "X-Cache": "MISS", "Cache-Control": "public, max-age=300, s-maxage=3600", ...(retried ? { "X-Retried": "1" } : {}), ...workerMsHeaders(t0) });
}

async function handleYtSearch(request, env, ctx) {
  const t0 = Date.now();
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  // v1.57：続きトークンは正規化してから使う（二重エンコードを1回戻す）。
  const nextpage = normalizeContinuationToken(url.searchParams.get("nextpage") || "");
  // v1.56：絞り込み（sort/date/duration/type）から sp を作る。無効値は無視。
  const sp = buildSearchParams(
    url.searchParams.get("sort") || "",
    url.searchParams.get("date") || "",
    url.searchParams.get("duration") || "",
    url.searchParams.get("type") || "",
  );
  if (!q || q.length > 200) {
    return jsonResponse({ ok: false, error: "invalid_query" }, 400, workerMsHeaders(t0));
  }
  const clientIp = getClientIp(request);
  const rateKey = `ytsearch_rate:${clientIp}`;
  const nowSeconds = Math.floor(Date.now() / 1000);
  // 高速化：レート読み・site_config 読み・キャッシュ読みを並列化する。
  // レートの書き込みとキャッシュの保存は応答を待たせず裏側（waitUntil）に回す。
  // 続きページもキャッシュする（トークンのハッシュをキーにする）。
  // これまで続きページは毎回上流へ行って約1.5秒かかっていた。
  const contHash = nextpage ? (await sha256Hex(nextpage)).slice(0, 16) : "";
  // v1.56：絞り込みがあるときだけ sp をキャッシュキーに含める。
  // 絞り込み無しのキーは従来通り（ytsearch:<q> / ytsearch:cont:<hash>）。
  const searchCacheKey = nextpage
    ? `ytsearch:cont:${contHash}${sp ? ":" + sp : ""}`
    : `ytsearch:${q.toLowerCase()}${sp ? ":" + sp : ""}`;
  const [rate, cfg, cacheRaw] = await Promise.all([
    readRateCounter(env, rateKey),
    readSiteConfig(env),
    env.ABE_CACHE.get(searchCacheKey).catch(() => null),
  ]);
  const searchFreshSeconds = cfg.ttl.search_hours * 60 * 60;
  const inWindow = !!rate.firstAt && nowSeconds - rate.firstAt < 60;
  const effectiveCount = inWindow ? rate.count : 0;
  // レート制限はキャッシュ判定の後（HIT は除外。共有IPで全員429に
  // なるのを防ぐ）。カウントも MISS のときだけ書く。

  // v1.30：1ページ目の検索結果は KV にキャッシュする。
  // 同じ検索語の2回目以降は YouTube へ行かず即返す。
  // 続きページも同じくキャッシュする（同じ続きトークンの再取得が速くなる）。
  // 新鮮とみなす時間は owner の設定（ttl.search_hours、既定1時間）。
  let staleEnvelope = null;
  if (cacheRaw) {
    try {
      const envelope = JSON.parse(cacheRaw);
      if (envelope && envelope.data && Array.isArray(envelope.data.results)
          && envelope.data.results.length > 0) {
        staleEnvelope = envelope;
        if (nowSeconds - (envelope.cachedAt || 0) < searchFreshSeconds) {
          envelope.data._cache = "HIT";
          if (ctx && Math.random() < 0.1) ctx.waitUntil(recordCacheStat(env, "search", "hit"));
          return jsonResponse(envelope.data, 200, { "X-Cache": "HIT", "Cache-Control": "public, max-age=300, s-maxage=3600", ...workerMsHeaders(t0) });
        }
      }
    } catch (_e) {
      // キャッシュ読み込みの失敗は検索を止めない。
    }
  }
  if (effectiveCount >= 30) {
    if (staleEnvelope) {
      staleEnvelope.data._cache = "STALE";
      return jsonResponse(staleEnvelope.data, 200, { "X-Cache": "STALE", "Cache-Control": "private, max-age=30", ...workerMsHeaders(t0) });
    }
    return jsonResponse({ ok: false, error: "rate_limited" }, 429, workerMsHeaders(t0));
  }

  const body = {
    context: {
      client: {
        clientName: "ANDROID",
        clientVersion: "20.10.38",
        androidSdkVersion: 30,
        hl: "ja",
        gl: "JP",
      },
    },
    query: q,
  };
  // v1.56：sp は ANDROID／WEB 両方の body に付ける（hedgedYtSearch 内で複製される）。
  if (sp) body.params = sp;
  if (nextpage) body.continuation = nextpage;

  // v1.22 安定化：2つのホストを同時に叩き、先に返ってきた方を使う。
  // 順番に待つと片方が遅いだけで全体が遅くなり、失敗も増えるため。
  // v1.24：タイムアウトを 8秒→5秒に短縮し、遅いホストを早く見切る。
  // v1.57：ANDROID先行・400msでWEBヘッジする hedgedYtSearch に置き換え。
  // 安定化：両方失敗時は1回だけ再試行する（hedgedYtSearch 内）。
  const { data, retried, error: lastError } = await hedgedYtSearch(body, "ANDROID");
  if (!data) {
    // stale-if-error：期限切れでも前回結果があればそれを返す。
    if (staleEnvelope) {
      staleEnvelope.data._cache = "STALE";
      return jsonResponse(staleEnvelope.data, 200, { "X-Cache": "STALE", "Cache-Control": "private, max-age=30", ...workerMsHeaders(t0) });
    }
    return jsonResponse({ ok: false, error: "upstream_failed", detail: lastError }, 502, workerMsHeaders(t0));
  }

  const results = [];
  let next = null;
  try {
    // ANDROID の応答は contents.sectionListRenderer 直下。
    // WEB の形（twoColumnSearchResultsRenderer.primaryContents）も受ける。
    // 続きページ（continuation）の応答は
    // continuationContents.sectionListContinuation に入る。
    const contents = data.contents || {};
    const sections =
      contents.sectionListRenderer ||
      ((contents.twoColumnSearchResultsRenderer || {}).primaryContents || {})
        .sectionListRenderer ||
      (data.continuationContents || {}).sectionListContinuation ||
      {};
    const items = sections.contents || [];
    const conts = sections.continuations || [];
    for (const c of conts) {
      // v1.57：nextContinuationData を優先する。reloadContinuationData は
      // 同じページを返し直す再読み込み用トークンのため、ページ送りには
      // 使わない（従来は後勝ちで reload が選ばれ、続きが1ページ目を
      // 返していた）。reload は next が他に無いときだけの予備とする。
      const tok = (((c || {}).nextContinuationData || {}).continuation) || "";
      if (tok) next = tok;
    }
    if (!next) {
      for (const c of conts) {
        const tok = (((c || {}).reloadContinuationData || {}).continuation) || "";
        if (tok) { next = tok; break; }
      }
    }
    for (const sec of items) {
      if (sec.continuationItemRenderer) {
        const tok =
          (((sec.continuationItemRenderer || {}).continuationEndpoint || {})
            .continuationCommand || {}).token || "";
        if (tok) next = tok;
        continue;
      }
      const contents2 = ((sec.itemSectionRenderer || {}).contents) || [];
      for (const item of contents2) {
        const norm = normalizeYtSearchItem(item);
        if (norm) results.push(norm);
      }
    }
    // v1.57（追加のみ）：WEB の続きページ応答は
    // onResponseReceivedCommands[].appendContinuationItemsAction.continuationItems
    // に入る。既存のパース結果に追加する形で拾う。
    const cmds = data.onResponseReceivedCommands || [];
    for (const cmd of cmds) {
      const action = (cmd || {}).appendContinuationItemsAction;
      if (!action) continue;
      for (const item of action.continuationItems || []) {
        if (item.continuationItemRenderer) {
          const tok =
            ((((item.continuationItemRenderer || {}).continuationEndpoint || {})
              .continuationCommand || {}).token) || "";
          if (tok && !next) next = tok;
          continue;
        }
        const norm = normalizeYtSearchItem(item);
        if (norm) results.push(norm);
      }
    }
  } catch (_e) {
    return jsonResponse({ ok: false, error: "parse_failed" }, 502, workerMsHeaders(t0));
  }
  // v1.57：返す続きトークンも正規化する（二重エンコードを1回戻す）。
  // v1.59 (n3): 結果が 0 件のときは続きトークンを返さない（同じトークンで
  // 延々と 0 件が返る無限ループを防ぐ）。
  const payload = { results, nextpage: results.length === 0 ? null : (next ? normalizeContinuationToken(next) : null), _source: "self", _cache: "MISS" };
  // v1.28：取得は MISS として数える（続きページも含む）。
  if (ctx && Math.random() < 0.1) ctx.waitUntil(recordCacheStat(env, "search", "miss"));
  // v1.24：結果を KV に保存する。保存を await せず裏側に回し、
  // 応答を遅らせない（保存の失敗は返却を止めない）。
  // v1.30：保存期間は新鮮さの2倍以上にする（owner が長くしたときに KV の期限で切れないように）。
  // MISS のときだけレートを数える。
  if (ctx) ctx.waitUntil(recordRateHit(env, rateKey, effectiveCount + 1, inWindow ? rate.firstAt : nowSeconds));
  // 結果0件は一時的な取得失敗の可能性があるため保存しない
  // （従来は最大24時間「0件」が固定されていた）。
  if (ctx && results.length > 0) {
    ctx.waitUntil(
      env.ABE_CACHE.put(
        searchCacheKey,
        JSON.stringify({ data: payload, cachedAt: nowSeconds }),
        { expirationTtl: Math.max(YT_SEARCH_STORE_SECONDS, searchFreshSeconds * 2) },
      ).catch(() => {}),
    );
  }
  return jsonResponse(payload, 200, { "X-Cache": "MISS", "Cache-Control": results.length > 0 ? "public, max-age=300, s-maxage=3600" : "private, max-age=30", ...(retried ? { "X-Retried": "1" } : {}), ...workerMsHeaders(t0) });
}

function normalizeYtSearchItem(item) {
  // ANDROID の検索結果は compactVideoRenderer。WEB は videoRenderer。
  const v = item.compactVideoRenderer || item.videoRenderer;
  if (v) {
    const thumbs = ((v.thumbnail || {}).thumbnails) || [];
    const thumb = thumbs.length ? thumbs[thumbs.length - 1].url : "";
    const byline = (((v.longBylineText || {}).runs) || [])[0] || {};
    const channelId =
      (((byline.navigationEndpoint || {}).browseEndpoint || {}).browseId) || "";
    return {
      type: "video",
      videoId: v.videoId || "",
      title: runsText(v.title),
      // 投稿者名は longBylineText の最初の run だけ（全部つなぐと別チャンネル名まで混ざる）。
      author: byline.text || runsText(v.ownerText),
      authorId: channelId,
      authorUrl: channelId ? "/channel/" + channelId : "",
      // compactVideoRenderer は lengthText 等が runs 形なので runsText で読む。
      lengthSeconds: parseLength(runsText(v.lengthText)),
      viewCount: parseCount(runsText(v.viewCountText)),
      publishedText: runsText(v.publishedTimeText),
      videoThumbnails: thumb ? [{ quality: "medium", url: thumb }] : [],
      description: runsText(v.descriptionSnippet),
      _source: "self",
    };
  }
  // WEB の playlistRenderer／ANDROID の compactPlaylistRenderer。
  // 以前は未対応で検索結果のプレイリストが丸ごと落ちていた。
  // アプリ側の受け口（_normalize_self_item）と同じ形に正規化する。
  const p = item.playlistRenderer || item.compactPlaylistRenderer;
  if (p) {
    if (!p.playlistId) return null;
    // サムネイルは thumbnail.thumbnails か thumbnails[].thumbnails のどちらか。
    let thumbs = ((p.thumbnail || {}).thumbnails) || [];
    if (!thumbs.length && Array.isArray(p.thumbnails)) {
      for (const t of p.thumbnails) {
        if (t && Array.isArray(t.thumbnails) && t.thumbnails.length) {
          thumbs = t.thumbnails;
          break;
        }
      }
    }
    const thumb = thumbs.length ? thumbs[thumbs.length - 1].url : "";
    const byline =
      (((p.longBylineText || {}).runs) || [])[0] ||
      (((p.shortBylineText || {}).runs) || [])[0] ||
      {};
    const channelId =
      (((byline.navigationEndpoint || {}).browseEndpoint || {}).browseId) || "";
    return {
      type: "playlist",
      playlistId: p.playlistId,
      title: runsText(p.title),
      author: byline.text || runsText(p.longBylineText) || runsText(p.shortBylineText),
      authorId: channelId,
      // videoCountText は「12 本の動画」等の表示文。数値が直接あればそちら。
      videoCount:
        typeof p.videoCount === "number"
          ? p.videoCount
          : parseCount(runsText(p.videoCountText)),
      playlistThumbnail: thumb || "",
      _source: "self",
    };
  }
  if (item.channelRenderer) {
    const c = item.channelRenderer;
    const thumbs = ((c.thumbnail || {}).thumbnails) || [];
    const thumb = thumbs.length ? thumbs[thumbs.length - 1].url : "";
    return {
      type: "channel",
      authorId: c.channelId || "",
      author: runsText(c.title),
      description: runsText(c.descriptionSnippet),
      authorThumbnails: thumb ? [{ quality: "medium", url: thumb }] : [],
      subCount: parseCount((c.subscriberCountText || {}).simpleText || ""),
      _source: "self",
    };
  }
  return null;
}

function runsText(obj) {
  if (!obj) return "";
  if (obj.simpleText) return obj.simpleText;
  const runs = obj.runs || [];
  let s = "";
  for (const run of runs) s += run.text || "";
  return s;
}

function parseLength(text) {
  // "12:34" や "1:02:03" を秒数に変換する。ライブ表示などは 0。
  if (!text || text.indexOf(":") < 0) return 0;
  const parts = text.split(":");
  let sec = 0;
  for (const part of parts) {
    const n = parseInt(part, 10);
    if (isNaN(n)) return 0;
    sec = sec * 60 + n;
  }
  return sec;
}

function parseCount(text) {
  // "1,234 回視聴" / "1.2万 回視聴" / "1234 views" から数字だけを拾う。
  if (!text) return 0;
  let m = text.match(/([\d,.]+)\s*万/);
  if (m) return Math.round(parseFloat(m[1].replace(/,/g, "")) * 10000);
  m = text.match(/([\d,.]+)\s*億/);
  if (m) return Math.round(parseFloat(m[1].replace(/,/g, "")) * 100000000);
  m = text.match(/([\d,]+)/);
  if (m) return parseInt(m[1].replace(/,/g, ""), 10) || 0;
  return 0;
}

/**
 * GET /api/thumb/:video_id（仕様 8.4 サムネイルキャッシュ最適化）
 * サムネイル画像を Cloudflare のエッジキャッシュ（Cache API）から配信する。
 * 画質は owner の設定（site_config.thumb_quality）で決まる：
 *   high     → hqdefault.jpg（480×360）
 *   standard → mqdefault.jpg（320×180）
 *   economy  → default.jpg（120×90）
 * 一度取得した画像はエッジキャッシュに保存し、同じ動画の一覧表示では
 * 再取得しない（Cache-Control: public, max-age=<owner設定・既定86400>, immutable）。
 * 取りに行くファイルがない場合（404）は下の画質へフォールバックする。
 * 画像の再エンコード（WebP 化など）は無料枠の Workers ではできないため、
 * 「圧縮配信」は小さいファイルを選ぶことで実現する。WebP が要る場合は
 * 従来の wsrv.nl 経由がブラウザ側のフォールバックとして残る。
 * IP 単位で 60 秒に 100 回までのレートリミットつき。
 */
const THUMB_FILES = {
  high: ["hqdefault.jpg", "mqdefault.jpg", "default.jpg"],
  standard: ["mqdefault.jpg", "hqdefault.jpg", "default.jpg"],
  economy: ["default.jpg", "mqdefault.jpg", "hqdefault.jpg"],
};

async function handleThumb(request, env, videoId) {
  const clientIp = getClientIp(request);
  const rateKey = `thumb_rate:${clientIp}`;
  const rate = await readRateCounter(env, rateKey);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const inWindow = !!rate.firstAt && nowSeconds - rate.firstAt < 60;
  const effectiveCount = inWindow ? rate.count : 0;
  // レート制限はエッジキャッシュ判定の後（HIT は除外。一覧表示で
  // サムネを大量に読む共有IPが、キャッシュ済み分まで429にならない）。
  // カウントも MISS のときだけ書く（下で実行）。
  const cfg = await readSiteConfig(env);
  // ?q= があればそちらを優先（free ユーザーは標準画質に固定される）。
  const reqUrl = new URL(request.url);
  const qParam = reqUrl.searchParams.get("q");
  const quality = (qParam === "high" || qParam === "standard" || qParam === "economy")
    ? qParam
    : (cfg.thumb_quality || "standard");
  const files = THUMB_FILES[quality] || THUMB_FILES.standard;

  // 画質を含むキャッシュキーにする（画質を変えたときに古い画質が残らない）。
  const cache = caches.default;
  const cacheUrl = new URL(request.url);
  cacheUrl.searchParams.set("q", quality);
  const cacheKey = new Request(cacheUrl.toString(), request);
  const cached = await cache.match(cacheKey);
  if (cached) {
    const hit = new Response(cached.body, cached);
    hit.headers.set("X-Cache", "HIT");
    return hit;
  }
  if (effectiveCount >= 100) {
    return new Response("rate_limited", { status: 429 });
  }
  // MISS のときだけレートを数える（HIT は書き込みを省く）。
  await recordRateHit(env, rateKey, effectiveCount + 1, inWindow ? rate.firstAt : nowSeconds);

  for (const file of files) {
    try {
      const upstream = await fetch(`https://i.ytimg.com/vi/${videoId}/${file}`, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(10000),
      });
      if (!upstream.ok) continue;
      const contentType = upstream.headers.get("content-type") || "";
      // 非画像200（HTMLエラー等）・空ボディを immutable で1日
      // キャッシュしない。画像で中身があるときだけ成功にする。
      if (!contentType.toLowerCase().startsWith("image/")) continue;
      const body = await upstream.arrayBuffer();
      if (!body || body.byteLength === 0) continue;
      const headers = new Headers({
        "content-type": contentType.split(";")[0].trim(),
        // v1.30：エッジキャッシュの保持時間は owner の設定（ttl.thumb_max_age、既定86400秒＝24時間）。
        // v1.55：s-maxage=3600 を足す（ユーザー指示の検索・動画メタデータ・サムネイル共通ルール）。
        "cache-control": `public, max-age=${cfg.ttl.thumb_max_age}, s-maxage=3600, immutable`,
        "access-control-allow-origin": "*",
        "X-Cache": "MISS",
        "X-Thumb-Quality": quality,
        "X-Thumb-File": file,
      });
      const response = new Response(body, { status: 200, headers });
      // キャッシュへ保存する（失敗しても配信は止めない）。
      try {
        await cache.put(cacheKey, response.clone());
      } catch (_e) {}
      return response;
    } catch (_e) {
      continue;
    }
  }
  return jsonResponse({ ok: false, error: "thumb_not_found" }, 404);
}

/**
 * レートリミット用カウンタを読む。
 * KV には { count, firstAt } の JSON を、ウィンドウ分の TTL つきで保存する。
 */
async function readRateCounter(env, rateKey) {
  try {
    const raw = await env.ABE_CONFIG.get(rateKey);
    if (!raw) return { count: 0, firstAt: 0 };
    const parsed = JSON.parse(raw);
    if (typeof parsed.count !== "number") return { count: 0, firstAt: 0 };
    return { count: parsed.count, firstAt: parsed.firstAt || 0 };
  } catch (_e) {
    return { count: 0, firstAt: 0 };
  }
}

/**
 * 失敗を1回記録する。初回はウィンドウ分の TTL つきで新規作成し、
 * 2回目以降は回数だけ増やして同じ TTL で上書きする。
 */
async function recordRateFailure(env, rateKey, rate) {
  const next = {
    count: rate.count + 1,
    firstAt: rate.firstAt || Math.floor(Date.now() / 1000),
  };
  await env.ABE_CONFIG.put(rateKey, JSON.stringify(next), {
    expirationTtl: RATE_LIMIT_WINDOW_SECONDS,
  });
}

/** 文字列の SHA-256 を16進文字列で返す。 */
async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** 暗号学的に安全なランダム文字列（16進・指定バイト数分）を生成する。 */
function randomToken(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * タイミング攻撃を避けるための定数時間比較。
 * 長さが違う場合は即 false（長さ自体はハッシュの固定長なので漏れても問題ない）。
 */
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** クライアント IP を取得する（Cloudflare 経由時は CF-Connecting-IP を優先）。 */
function getClientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

/**
 * v1.36（仕様 8.10 Render停止時軽量モード）：
 * GET /api/status — Render の生死を JSON で返す。
 * /version は公開エンドポイント（ログイン不要）なので Cookie は不要。
 * 5秒で確認するだけの軽いもので、Render が止まっていても Worker は
 * 200 を返して render.ok=false と伝える（Worker 自体は生きている証拠）。
 */
async function handleRenderStatus() {
  const t0 = Date.now();
  let render = { ok: false, detail: "応答なし" };
  // 1回だけやり直す：Worker→Render の1回目の取得が遅いことがあるため、
  // 1回の遅延だけで「停止中」と誤って出さないようにする（最大で約10秒）。
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(`${RENDER_ORIGIN}/version`, {
        signal: AbortSignal.timeout(5000),
      });
      const ms = Date.now() - t0;
      if (resp.status === 200) {
        let version = "";
        try {
          const data = await resp.json();
          version = data.ver || data.version || "";
        } catch (_e) {
          // バージョンが読めなくても稼働中とみなす。
        }
        render = { ok: true, version, ms, detail: "稼働中" };
        break;
      }
      render = { ok: false, ms, detail: `HTTP ${resp.status}` };
    } catch (_e) {
      render = { ok: false, ms: Date.now() - t0, detail: "応答なし（停止中かスリープ中）" };
    }
  }
  return jsonResponse({
    ok: render.ok,
    checked_at: new Date().toISOString(),
    worker: { ok: true, detail: "稼働中" },
    render,
  });
}

// v1.36：Render が止まっていても開ける状態ページ（Worker 上の静的HTML）。
// /api/status を30秒ごとに読み直す。ログイン不要。
const STATUS_PAGE_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>status — abehiroshi-cheap</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: "Hiragino Kaku Gothic ProN", "Yu Gothic", Meiryo, Arial, sans-serif; background: #f8f9fa; color: #202124; min-height: 100vh; padding: 24px 16px; }
    .card { max-width: 640px; margin: 0 auto; background: #fff; border: 1px solid #dadce0; border-radius: 12px; padding: 24px; }
    h1 { font-size: 20px; margin-bottom: 4px; }
    .sub { font-size: 13px; color: #5f6368; margin-bottom: 20px; }
    .banner { font-size: 16px; font-weight: bold; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; background: #e8eaed; }
    .banner.ok { background: #e6f4ea; color: #137333; }
    .banner.ng { background: #fce8e6; color: #a50e0e; }
    .row { display: flex; align-items: center; gap: 12px; padding: 12px 4px; border-top: 1px solid #e8eaed; }
    .dot { width: 12px; height: 12px; border-radius: 50%; flex-shrink: 0; background: #9aa0a6; }
    .dot.ok { background: #34a853; }
    .dot.ng { background: #ea4335; }
    .name { flex: 1; font-size: 15px; }
    .detail { font-size: 12px; color: #5f6368; text-align: right; }
    .checked { font-size: 12px; color: #5f6368; margin-top: 16px; text-align: right; }
    .note { font-size: 12px; color: #5f6368; margin-top: 12px; line-height: 1.6; }
    a { color: #1a73e8; }
  </style>
</head>
<body>
  <div class="card">
    <h1>status</h1>
    <p class="sub">アプリの状態（30秒ごとに自動更新・このページは Cloudflare 上にあるので、アプリが止まっていても開けます）</p>
    <div class="banner" id="banner">確認中…</div>
    <div id="rows"></div>
    <div class="checked" id="checkedAt">確認中…</div>
    <p class="note">アプリが「停止中」のときは、無料枠のスリープか障害の可能性があります。しばらく待ってからもう一度開いてください。アプリが開けるときは <a href="https://abehiroshi-cheap.onrender.com/health">health ページ</a>でも確認できます。</p>
  </div>
<script>
(function() {
  var bannerEl = document.getElementById('banner');
  var rowsEl = document.getElementById('rows');
  var checkedEl = document.getElementById('checkedAt');
  function render(d) {
    var checks = [
      { name: '状態ページ（Cloudflare）', ok: true, detail: '稼働中' },
      { name: 'アプリ本体（Render）', ok: d.render && d.render.ok, detail: (d.render && (d.render.detail || '')) + (d.render && d.render.version ? '（v' + d.render.version + '）' : '') }
    ];
    rowsEl.innerHTML = '';
    checks.forEach(function(c) {
      var row = document.createElement('div');
      row.className = 'row';
      var dot = document.createElement('span');
      dot.className = 'dot ' + (c.ok ? 'ok' : 'ng');
      var name = document.createElement('span');
      name.className = 'name';
      name.textContent = c.name;
      var detail = document.createElement('span');
      detail.className = 'detail';
      detail.textContent = c.detail || '';
      row.appendChild(dot); row.appendChild(name); row.appendChild(detail);
      rowsEl.appendChild(row);
    });
    var allOk = checks.every(function(c) { return c.ok; });
    bannerEl.textContent = allOk ? 'すべて正常です' : 'アプリが止まっています';
    bannerEl.className = 'banner ' + (allOk ? 'ok' : 'ng');
    checkedEl.textContent = '確認時刻：' + (d.checked_at || '');
  }
  function refresh() {
    if (document.hidden) return;
    fetch('/api/status', { cache: 'no-store' })
      .then(function(r) { return r.json(); })
      .then(render)
      .catch(function() {
        bannerEl.textContent = '確認に失敗しました';
        bannerEl.className = 'banner ng';
        checkedEl.textContent = '確認に失敗しました';
      });
  }
  refresh();
  setInterval(refresh, 30000);
  document.addEventListener('visibilitychange', function() {
    if (!document.hidden) refresh();
  });
})();
</script>
</body>
</html>`;

/** JSON レスポンスを作る。extraHeaders があれば追加する（X-Cache など）。
 * v1.55：Cache-Control の指定がない JSON は既定で no-store にする
 * （権限・視聴回数チェック等の API を絶対にキャッシュさせないため）。
 * 公開キャッシュしてよい検索・プレイヤーは呼び出し側で public を明示する。 */
function jsonResponse(obj, status = 200, extraHeaders = {}) {
  const headers = { "Content-Type": "application/json; charset=utf-8", ...extraHeaders };
  if (!("Cache-Control" in headers)) headers["Cache-Control"] = "no-store";
  return new Response(JSON.stringify(obj), {
    status,
    headers,
  });
}
