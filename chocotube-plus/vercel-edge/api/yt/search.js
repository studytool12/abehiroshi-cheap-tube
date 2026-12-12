// Vercel 予備ルート：自作 YouTube 検索 API（Edge Function）。
// Cloudflare Worker（cloudflare-worker/src/index.js の /api/yt/search）と
// 同じ形を返す。Cloudflare が死んだ／ブロックされたときの予備。
// KV はまだ無いためキャッシュは Edge の Cache-Control（CDN）に任せる。
// プレイヤー（/api/yt/player）は未実装（README 参照）。
//
// 使い方：Vercel アカウント作成後、このフォルダを別プロジェクトとして
// デプロイし、発行された https://<name>.vercel.app を Render の環境変数
// VERCEL_API_BASE_URL に設定する。アプリ側は Worker → Vercel → GAS の
// 順にフォールバックする（routers/videos/search.py）。

export const config = { runtime: "edge" };

// 公開の埋め込みキー（yt-dlp も使う公開キー。秘密情報ではない）。
const YT_SEARCH_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const YT_SEARCH_HOSTS = [
  "https://www.youtube.com/youtubei/v1/search",
  "https://youtubei.googleapis.com/youtubei/v1/search",
];
const YT_SEARCH_UA =
  "com.google.android.youtube/20.10.38 (Linux; U; Android 11; Pixel 5) gzip";
const UPSTREAM_TIMEOUT_MS = 5000;

// 検索の絞り込みを sp に protobuf varint で自前エンコードする
// （Worker の buildSearchParams と同じ構造）。
function buildSearchParams(sort, date, duration, type) {
  const sortMap = { date: 1, views: 2, view_count: 2, rating: 3 };
  const dateMap = { hour: 1, today: 2, week: 3, month: 4, year: 5 };
  const typeMap = { video: 1, channel: 2, playlist: 3, movie: 4 };
  const durationMap = { short: 1, medium: 2, long: 3 };
  const sortVal = sortMap[sort] || 0;
  const dateVal = dateMap[date] || 0;
  const typeVal = typeMap[type] || 0;
  const durationVal = durationMap[duration] || 0;
  const filter = [];
  if (dateVal) filter.push(0x08, dateVal);
  if (typeVal) filter.push(0x10, typeVal);
  if (durationVal) filter.push(0x18, durationVal);
  const outer = [];
  if (sortVal) outer.push(0x08, sortVal);
  if (filter.length) outer.push(0x12, filter.length, ...filter);
  if (!outer.length) return null;
  let binary = "";
  for (const b of outer) binary += String.fromCharCode(b);
  return btoa(binary);
}

function normalizeContinuationToken(token) {
  if (!token) return "";
  if (token.indexOf("%25") === -1) return token;
  try {
    return decodeURIComponent(token);
  } catch (_e) {
    return token;
  }
}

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

function runsText(obj) {
  if (!obj) return "";
  if (obj.simpleText) return obj.simpleText;
  const runs = obj.runs || [];
  let s = "";
  for (const run of runs) s += run.text || "";
  return s;
}

function parseLength(text) {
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
  if (!text) return 0;
  let m = text.match(/([\d,.]+)\s*万/);
  if (m) return Math.round(parseFloat(m[1].replace(/,/g, "")) * 10000);
  m = text.match(/([\d,.]+)\s*億/);
  if (m) return Math.round(parseFloat(m[1].replace(/,/g, "")) * 100000000);
  m = text.match(/([\d,]+)/);
  if (m) return parseInt(m[1].replace(/,/g, ""), 10) || 0;
  return 0;
}

function normalizeYtSearchItem(item) {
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
      author: byline.text || runsText(v.ownerText),
      authorId: channelId,
      authorUrl: channelId ? "/channel/" + channelId : "",
      lengthSeconds: parseLength(runsText(v.lengthText)),
      viewCount: parseCount(runsText(v.viewCountText)),
      publishedText: runsText(v.publishedTimeText),
      videoThumbnails: thumb ? [{ quality: "medium", url: thumb }] : [],
      description: runsText(v.descriptionSnippet),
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

function json(data, status, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // v1.59 (m2): Vercel は Cache-Control の s-maxage を除去するため、
      // CDN-Cache-Control でも s-maxage を指定する（Edge キャッシュ用）。
      "Cache-Control": "public, max-age=300, s-maxage=3600",
      "CDN-Cache-Control": "public, s-maxage=3600",
      ...(extraHeaders || {}),
    },
  });
}

// v1.59 (m1/n1): エラー応答はキャッシュさせない。失敗した応答が
// Edge にキャッシュされて繰り返し返るのを防ぐ。
function jsonError(data, status, extraHeaders) {
  return json(data, status, {
    "Cache-Control": "no-store",
    "CDN-Cache-Control": "no-store",
    ...(extraHeaders || {}),
  });
}

export default async function handler(request) {
  const t0 = Date.now();
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  const nextpage = normalizeContinuationToken(url.searchParams.get("nextpage") || "");
  const sp = buildSearchParams(
    url.searchParams.get("sort") || "",
    url.searchParams.get("date") || "",
    url.searchParams.get("duration") || "",
    url.searchParams.get("type") || "",
  );
  if (!q || q.length > 200) {
    return jsonError({ ok: false, error: "invalid_query" }, 400);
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
  if (sp) body.params = sp;
  if (nextpage) body.continuation = nextpage;

  let data = null;
  try {
    data = await Promise.any(
      YT_SEARCH_HOSTS.map((host) =>
        fetch(`${host}?key=${YT_SEARCH_KEY}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": YT_SEARCH_UA,
            "X-YouTube-Client-Name": "3",
            "X-YouTube-Client-Version": "20.10.38",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        }).then(async (resp) => {
          if (!resp.ok) throw new Error(`http_${resp.status}`);
          const d = await resp.json();
          if (!hasSearchShape(d)) throw new Error("no_search_shape");
          return d;
        }),
      ),
    );
  } catch (_e) {
    return jsonError({ ok: false, error: "upstream_failed" }, 502);
  }

  const results = [];
  let next = null;
  try {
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
    return jsonError({ ok: false, error: "parse_failed" }, 502);
  }

  return json(
    {
      results,
      // v1.59 (n3): 結果が 0 件のときは続きトークンを返さない（同じトークンで
      // 延々と 0 件が返る無限ループを防ぐ）。
      nextpage: results.length === 0 ? null : (next ? normalizeContinuationToken(next) : null),
      _source: "vercel",
      _cache: "MISS",
    },
    200,
    { "X-Cache": "MISS", "X-Response-Time": String(Date.now() - t0) },
  );
}
