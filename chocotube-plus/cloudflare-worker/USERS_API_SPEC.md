# 個人ユーザー API 仕様（v1.78・Worker 側）

abehiroshi-cheap の権限制度を「共有 VIP 合言葉」から「owner が発行する
個人パスワード＋レベル制」へ移行するための、Cloudflare Worker
（`src/index.js`）側の追加仕様と、そのまま貼れる実装コード。

アプリ側（FastAPI）は実装済みで、この仕様のエンドポイントを呼ぶ。
Worker 未対応の間、アプリ側は 404 を検知して従来動作に倒れるため、
**デプロイ順はどちらが先でも安全**（通常は Worker → アプリの順）。

## 制度と移行方針

- レベル制：0=一般（旧 free 相当）／1=VIP／2=プレミアム。owner は別格。
- 上限（アプリ側 `routers/users.py` の `LEVELS` と必ず一致させる。
  2026-12-11 にユーザーが確定した仕様＝v1.46 で差し替え）：
  - 一般：視聴 1日5回・画質 144p まで・最低音質・通信制限あり・ダウンロード不可
  - VIP：視聴 1日50回・画質 720p まで・音質は無制限・ダウンロード 1日10回
  - プレミアム：視聴・画質・音質 無制限・ダウンロード 1日30回・
    プレミアム限定機能（自前Innertubeの経路の単一選択）の開放
  - 共有 VIP 合言葉（移行期間）：VIP レベル相当（視聴 1日50回・
    画質 720p まで・ダウンロード 1日10回）
- 移行の安全策：
  - 共有のログインパスワード・VIP 合言葉・owner 合言葉と、そのハッシュ、
    既存の `vip_tokens:` は一切変更しない。
  - 既存の choco_vip クッキー保持者は、有効期間（発行から30日）の間
    従来通り VIP として扱われる。締め出しはしない。
  - 共有 VIP 合言葉の新規発行を止めるかどうかは、移行が済んでから
    owner が判断する（この仕様では止めない）。

## KV スキーマ（ABE_CONFIG）

| キー | 値 | 備考 |
|---|---|---|
| `users:<id>` | JSON（下記） | 個人ユーザーのレコード。永続（TTL なし） |
| `user_tokens:<token>` | JSON `{userId, issuedAt, expiresAt}` | TTL 30日（`USER_TOKEN_TTL_SECONDS`） |
| `dl:u:<userId>:<JST日付>` | 数値文字列 | 個人ユーザーの DL カウンタ。TTL 2日 |
| `view:u:<userId>:<JST日付>` | 数値文字列 | 個人ユーザーの視聴カウンタ（一般・VIP）。TTL 2日 |
| `view:s:<token>:<JST日付>` | 数値文字列 | 共有 VIP の視聴カウンタ。TTL 2日 |
| `user_rate:<ip>` | JSON `{count, firstAt}` | ログイン失敗のレート制限。既存ヘルパーを再利用 |

`users:<id>` の JSON：

```json
{
  "id": "u0123456789abcdef",
  "name": "表示名",
  "hash": "<個人パスワードの SHA-256（16進）>",
  "level": 1,
  "disabled": false,
  "createdAt": "<ISO 8601>",
  "lastLoginAt": "<ISO 8601 or null>",
  "loginCount": 0
}
```

- パスワードの平文は保存しない。ハッシュだけを保存する（既存の合言葉と同方針）。
- ID は `"u" + randomToken(8)`（16進16文字）。
- 一覧・ログイン照合は KV の `list({prefix: "users:"})` で全件読む。
  利用者は数十人規模の想定で、インデックスキーは持たない（シンプルさ優先）。
- owner 向け応答に `hash` は絶対に含めない（`publicUser()` を通す）。

## エンドポイント一覧

| メソッド・パス | 認証 | 用途 |
|---|---|---|
| POST `/api/users/login` | なし（パスワード照合） | 個人ログイン。トークン発行 |
| GET `/api/users/verify` | 個人トークン | トークン検証（アプリ側が role 判定に使う） |
| GET `/api/owner/users` | owner トークン（クエリ） | 一覧（活動記録つき） |
| POST `/api/owner/users` | owner トークン | 作成。パスワードを一度だけ返す（任意指定可・空欄なら自動生成） |
| POST `/api/owner/users/update` | owner トークン | レベル変更・停止／再開 |
| POST `/api/owner/users/revoke` | owner トークン | 個別ログアウト（その人のトークン全削除） |
| POST `/api/owner/users/reset-password` | owner トークン | パスワード再発行＋全トークン無効化（任意指定可・空欄なら自動生成） |
| POST `/api/owner/users/delete` | owner トークン | 削除。レコード・全トークン・視聴／DL回数カウンタを消す（取り消し不可） |

任意指定パスワード（v1.76追記）: 作成・再発行のリクエストに `password` を
付けるとそのパスワードで発行する。未指定・空欄（前後空白のみ含む）なら
従来通り自動生成。指定時は前後空白を取り除き（ログイン側の照合と一致）、
4〜64文字でなければ `400`（`password_too_short` / `password_too_long` /
`invalid_password`）。共有合言葉（VIP / owner）・ログインパスワード・
他の個人ユーザーのパスワードと衝突する場合は `409 password_conflict`
（ハッシュ比較のみ、平文は保存しない。再発行時は自分自身の現在の
パスワードは衝突に数えない）。

ユーザーが存在しない場合は `404 {"ok": false, "error": "user_not_found"}`。
ルーター自体が無い場合の 404（`error: "not_found"`）と区別できるようにする
（アプリ側は前者を「準備中」として扱うため）。

## 既存エンドポイントの変更

1. **`DL_DAILY_LIMIT` は 10**（共有 VIP は VIP レベル相当。v1.46 確定仕様）。
2. **`/api/dl/consume` と `/api/dl/status`**：個人トークンも受け付ける。
   - 共有 VIP トークン：従来通り `dl:<token>:<日付>` を数え、上限は
     `DL_DAILY_LIMIT`（10）。
   - 個人トークン：`dl:u:<userId>:<日付>` を数え、上限はレベル別
     （一般 0＝不可／VIP 10／プレミアム 30）。owner は従来通り無制限。
   - 応答の形（ok / allowed / used / remaining / limit / role）は変えない。
     個人の場合は `role` に `"vip"`（レベル1）または `"premium"`（レベル2）、
     追加で `level` を返す（アプリ側は used/remaining/limit しか読まない）。
3. **`/api/view/consume`**：ボディに `userToken` があれば、その個人ユーザー
   （一般レベル）単位で `view:u:<userId>:<日付>` を数える。なければ従来通り
   IP 単位。応答の形は変えない。一般レベル以外（VIP 以上）はアプリ側が
   consume 自体を呼ばないため、ここでは一般レベルのときだけ数える。
4. （任意・後続）独自チャット `/api/chat` のトークン照合に個人トークンも
   加え、レベル1以上を VIP バッジ表示にする。必須ではない。

## ルーティング追加（fetch ディスパッチャ）

```js
    if (request.method === "POST" && url.pathname === "/api/users/login") {
      return handleUserLogin(request, env);
    }

    if (request.method === "GET" && url.pathname === "/api/users/verify") {
      return handleUserVerify(request, env, url);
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
```

## 実装コード（そのまま貼れる）

既存ヘルパー（`sha256Hex` / `randomToken` / `timingSafeEqual` /
`readRateCounter` / `recordRateFailure` / `getClientIp` / `jsonResponse` /
`requireOwnerToken` / `requireOwnerTokenFromQuery` / `jstToday`）を再利用する。

```js
/**
 * 個人ユーザー（v1.78）
 * owner が使う人ごとに個人パスワードを発行し、レベル（0=一般 / 1=VIP /
 * 2=プレミアム）を持たせる。パスワードは SHA-256 ハッシュだけを KV に
 * 保存し、平文は保存しない。生成したパスワードは作成・再発行の応答で
 * 一度だけ返し、それ以外では誰にも見せない（owner の一覧にも出さない）。
 */
const USER_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
// レベルごとの 1 日あたりダウンロード上限。一般は 0（ダウンロード不可）。
// アプリ側 routers/users.py の LEVELS と必ず一致させること。
const DL_LIMIT_BY_LEVEL = { 0: 0, 1: 10, 2: 30 };
const USER_LEVELS = [0, 1, 2];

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

/** owner 向けに返す形（ハッシュは絶対に含めない）。 */
function publicUser(rec, extra = {}) {
  return {
    id: rec.id,
    name: rec.name,
    level: USER_LEVELS.includes(rec.level) ? rec.level : 0,
    disabled: rec.disabled === true,
    createdAt: rec.createdAt || null,
    lastLoginAt: rec.lastLoginAt || null,
    loginCount: rec.loginCount || 0,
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
  rec.loginCount = (rec.loginCount || 0) + 1;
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
  return jsonResponse({
    ok: true,
    user: { id: rec.id, name: rec.name, level: USER_LEVELS.includes(rec.level) ? rec.level : 0 },
  });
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
 * リクエスト JSON: { "token": "...", "name": "表示名", "level": 0|1|2 }
 * パスワードを生成し、ハッシュだけを保存する。平文はこの応答で一度だけ返す。
 * 成功: { ok: true, user: {...}, password: "<生成したパスワード>" }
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
  const password = generateUserPassword();
  const rec = {
    id: "u" + randomToken(8),
    name,
    hash: await sha256Hex(password),
    level,
    disabled: false,
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
    loginCount: 0,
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
 * リクエスト JSON: { "token": "...", "id": "..." }
 * 新しいパスワードを生成してハッシュを差し替え、その人のトークンを
 * すべて無効化する。平文はこの応答で一度だけ返す。
 * 成功: { ok: true, password: "<新しいパスワード>" }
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
  const password = generateUserPassword();
  rec.hash = await sha256Hex(password);
  await env.ABE_CONFIG.put(`users:${rec.id}`, JSON.stringify(rec));
  await revokeUserTokens(env, rec.id);
  return jsonResponse({ ok: true, password });
}
```

## DL カウントの個人対応（既存ハンドラの差し替え）

`DL_DAILY_LIMIT`（10・共有 VIP は VIP レベル相当）に加えて、`handleDlConsume` /
`handleDlStatus` のトークン解決を次の `resolveDlIdentity` に置き換える。
共有トークンのカウンタキーと応答形式は従来通り維持する。

```js
/**
 * ダウンロード用にトークンの素性を解決する。
 * 共有 owner → { kind: "owner" }（無制限）
 * 共有 VIP   → { kind: "shared", limit: DL_DAILY_LIMIT, key: "dl:<token>:<日付>" }
 * 個人       → { kind: "user", userId, level, limit: DL_LIMIT_BY_LEVEL[level],
 *               key: "dl:u:<userId>:<日付>" }
 * 無効       → null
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
```

- `handleDlConsume`：identity が null → 403。owner → 従来通り無制限。
  それ以外は identity.key / identity.limit で従来と同じ消費処理を行い、
  応答に `limit: identity.limit` を使う（個人レベル0は limit 0 で
  常に allowed: false）。
- `handleDlStatus`：identity が null → 従来通り free として返す。
  owner → 従来通り。 それ以外は identity.key の使用数と identity.limit
  から used / remaining / limit を返す。

## 視聴カウントのレベル対応（/api/view/consume・/api/view/status）

v1.46 確定仕様：上限はレベル別（一般 5回／VIP 50回／プレミアム・owner
は無制限で数えない）。素性の解決は `resolveViewIdentity`：
- ボディ（またはクエリ）に `userToken` があれば個人ユーザーを解決し、
  その人の単位で `view:u:<userId>:<JST日付>` を数える
  （上限は `VIEW_LIMIT_BY_LEVEL = { 0: 5, 1: 50, 2: null }`）。
- `vipToken` があれば共有トークンを解決し、VIP はその人の単位で
  `view:s:<token>:<JST日付>` を数える（上限 `SHARED_VIP_VIEW_DAILY_LIMIT`
  = 50）。owner は無制限。
- どちらも無ければ従来通り IP で数える（上限 `VIEW_DAILY_LIMIT` = 5）。
応答形式は従来通り（無制限のときだけ `unlimited: true` を加える）。

## デプロイ手順と確認

1. Worker にルーティングと実装コードを追加し、`DL_DAILY_LIMIT` を 10 に
   してデプロイする（アプリ側は先にデプロイされていても安全）。
2. owner で設定画面を開き、「ユーザー管理」からテストユーザーを作成。
3. 作成時に表示された個人パスワードで（別のブラウザ／シークレット
   ウィンドウで）アップグレードし、プラン名とレベルが合うか確認。
4. 「ログアウト」でその人だけ落ちること、共有 VIP 合言葉が従来通り
   使えること、既存の choco_vip クッキーがそのまま有効なことを確認。
