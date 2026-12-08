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
 *   - POST /api/vip/upgrade         : VIP合言葉または owner 合言葉でトークンを発行
 *                                     （合言葉で role が vip / owner に決まる）
 *   - GET  /api/vip/verify          : トークンの有効確認と role の返却（Step 5＋owner）
 *   - GET  /api/session/generation  : セッション世代番号を返す
 *   - POST /api/session/bump        : owner 専用。セッション世代番号を +1 し、
 *                                     ログイン中の全ユーザーを強制ログアウトする
 *   - GET  /api/cache/videoinfo/:id : 動画情報の KV キャッシュ（Step 6・8.2）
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
// 動画情報キャッシュの新鮮さ（24時間）と KV への保存期間（7日）。
const VIDEOINFO_FRESH_SECONDS = 24 * 60 * 60;
const VIDEOINFO_STORE_SECONDS = 7 * 24 * 60 * 60;
// キャッシュエンドポイントの IP 単位レートリミット：60秒に 100 回まで。
const CACHE_RATE_WINDOW_SECONDS = 60;
const CACHE_RATE_MAX_REQUESTS = 100;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({ ok: true, service: SERVICE_NAME });
    }

    if (request.method === "POST" && url.pathname === "/api/vip/upgrade") {
      return handleVipUpgrade(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/vip/verify") {
      return handleVipVerify(request, env, url);
    }

    if (request.method === "GET" && url.pathname.startsWith("/api/cache/videoinfo/")) {
      return handleCacheVideoinfo(request, env, url);
    }

    if (request.method === "GET" && url.pathname === "/api/session/generation") {
      return handleSessionGeneration(env);
    }

    if (request.method === "POST" && url.pathname === "/api/session/bump") {
      return handleSessionBump(request, env);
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
 * GET /api/cache/videoinfo/:video_id（Step 6・仕様 8.2）
 * 動画情報の KV キャッシュ。流れは仕様書の図の通り：
 *   KV確認 → ヒット（24時間以内）→ 即時返却（X-Cache: HIT）
 *          → ミス/期限切れ → Render問い合わせ → KV保存 → 返却（X-Cache: MISS）
 *          → Render障害時 → 期限切れキャッシュがあれば返却（X-Cache: STALE）
 * 返すのは公開の動画メタデータのみ。ブラウザからの cross-origin fetch のため
 * Access-Control-Allow-Origin: * をつける（認証情報は使わない）。
 */
async function handleCacheVideoinfo(request, env, url) {
  const videoId = decodeURIComponent(url.pathname.slice("/api/cache/videoinfo/".length));
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
    return cacheResponse({ ok: false, error: "invalid_video_id" }, 400, "NONE");
  }

  // IP 単位のレートリミット（60秒に 100 回まで）。ウィンドウを過ぎたら数え直す。
  const clientIp = getClientIp(request);
  const rateKey = `cache_rate:${clientIp}`;
  const rate = await readRateCounter(env, rateKey);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const inWindow = !!rate.firstAt && nowSeconds - rate.firstAt < CACHE_RATE_WINDOW_SECONDS;
  const effectiveCount = inWindow ? rate.count : 0;
  if (effectiveCount >= CACHE_RATE_MAX_REQUESTS) {
    return cacheResponse({ ok: false, error: "rate_limited" }, 429, "NONE");
  }
  await recordRateHit(env, rateKey, effectiveCount + 1, inWindow ? rate.firstAt : nowSeconds);

  const cacheKey = `api_cache:videoinfo:${videoId}`;
  let envelope = null;
  try {
    const raw = await env.ABE_CACHE.get(cacheKey);
    if (raw) envelope = JSON.parse(raw);
  } catch (_e) {
    envelope = null;
  }

  // 新鮮なキャッシュがあれば Render に触らず即返す。
  if (envelope && envelope.data && nowSeconds - (envelope.cachedAt || 0) < VIDEOINFO_FRESH_SECONDS) {
    return cacheResponse(envelope.data, 200, "HIT");
  }

  // ミス／期限切れ：Render の /api/videoinfo へ問い合わせる。
  // ログイン Cookie にはセッション世代番号が埋め込まれているため、
  // KV の現在の世代番号をつけて送る（世代が上がった後の古い値では弾かれる）。
  let freshData = null;
  let authCookieValue = RENDER_AUTH_COOKIE_VALUE;
  try {
    const genRaw = await env.ABE_CONFIG.get("session_generation");
    const gen = genRaw === null ? 0 : Number(genRaw);
    if (Number.isFinite(gen)) authCookieValue = `${RENDER_AUTH_COOKIE_VALUE}:${gen}`;
  } catch (_e) {
    authCookieValue = RENDER_AUTH_COOKIE_VALUE;
  }
  try {
    const resp = await fetch(`${RENDER_ORIGIN}/api/videoinfo/${encodeURIComponent(videoId)}`, {
      headers: { Cookie: `choco_auth=${authCookieValue}` },
      signal: AbortSignal.timeout(20000),
    });
    if (resp.ok) freshData = await resp.json();
  } catch (_e) {
    freshData = null;
  }

  if (freshData !== null) {
    try {
      await env.ABE_CACHE.put(
        cacheKey,
        JSON.stringify({ data: freshData, cachedAt: nowSeconds }),
        { expirationTtl: VIDEOINFO_STORE_SECONDS },
      );
    } catch (_e) {
      // KV 保存の失敗は返却を止めない。
    }
    return cacheResponse(freshData, 200, "MISS");
  }

  // Render 障害時：期限切れでもキャッシュが残っていればそれを返す。
  if (envelope && envelope.data) {
    return cacheResponse(envelope.data, 200, "STALE");
  }
  return cacheResponse({ ok: false, error: "origin_unavailable" }, 502, "NONE");
}

/** キャッシュエンドポイント用のレスポンス（CORS と X-Cache つき）。 */
function cacheResponse(obj, status, cacheStatus) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=60",
      "X-Cache": cacheStatus,
    },
  });
}

/**
 * キャッシュ用レートリミットのカウントを書き込む。ウィンドウ分の TTL つき。
 */
async function recordRateHit(env, rateKey, count, firstAt) {
  await env.ABE_CONFIG.put(rateKey, JSON.stringify({ count, firstAt }), {
    expirationTtl: CACHE_RATE_WINDOW_SECONDS,
  });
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

/** JSON レスポンスを作る。 */
function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
