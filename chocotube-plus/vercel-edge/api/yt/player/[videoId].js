// Vercel 予備ルート：自作プレイヤー API（Edge Function・v1.43）。
// Cloudflare Worker（cloudflare-worker/src/index.js の /api/yt/player）と
// 同じ形を返す。Cloudflare が死んだ／ブロックされたときの予備。
// KV はまだ無いためキャッシュ・レート制限は無し。Edge の Cache-Control
// （CDN）に任せる。アプリ側は Worker → Vercel → GAS／直結 の順に
// フォールバックする（routers/videos/watch.py の _fetch_self_innertube）。
//
// 注意：Vercel のファイルシステムルーティングでは :video_id 付きの
// パスを受けるために [videoId].js という動的ルート名が必要。
// api/yt/player.js だけでは /api/yt/player/:video_id は 404 になる。
// 検索（api/yt/search.js）はクエリパラメータ方式のため player.js 相当で
// 済むが、プレイヤーはパス方式のためこのファイル名になっている。

export const config = { runtime: "edge" };

// 公開の埋め込みキー（yt-dlp も使う公開キー。秘密情報ではない）。
const YT_PLAYER_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const YT_PLAYER_HOSTS = [
  "https://www.youtube.com/youtubei/v1/player",
  "https://youtubei.googleapis.com/youtubei/v1/player",
];
const YT_PLAYER_UA =
  "com.google.android.youtube/20.10.38 (Linux; U; Android 11; Pixel 5) gzip";
const UPSTREAM_TIMEOUT_MS = 5000;

// Worker の trimPlayerData と同じ絞り込み。生の Innertube 応答から
// アプリが使う項目だけを残す。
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
    // v1.59 (N-Major): ライブ判定に使う。
    // v1.94: Worker 側と同じく動画情報フォールバック用メタデータも残す。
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

// Worker の raceYtHosts と同じ：2ホストを並列レースし、両方失敗したら
// 1回だけ短めにやり直す。streamingData が無い応答は失敗扱いにする。
async function fetchPlayer(videoId) {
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
    videoId,
    contentCheckOk: true,
    racyCheckOk: true,
  };
  // v1.59 (n2): 存在しない動画は 404 を返す。Worker と同じ判定
  // （playabilityStatus=ERROR かつ videoDetails にタイトルなし）。
  let notFoundSeen = false;
  const runRace = (timeoutMs) =>
    Promise.any(
      YT_PLAYER_HOSTS.map((host) =>
        fetch(`${host}?key=${YT_PLAYER_KEY}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": YT_PLAYER_UA,
            "X-YouTube-Client-Name": "3",
            "X-YouTube-Client-Version": "20.10.38",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        }).then(async (resp) => {
          if (!resp.ok) throw new Error(`http_${resp.status}`);
          const d = await resp.json();
          if (!d || !d.streamingData) {
            const ps = (d && d.playabilityStatus) || {};
            const title = ((d && d.videoDetails) || {}).title || "";
            if (ps.status === "ERROR" && !title) {
              notFoundSeen = true;
              const e = new Error("fatal_not_found");
              e.fatalNotFound = true;
              throw e;
            }
            throw new Error("no_streaming_data");
          }
          return d;
        }),
      ),
    );
  try {
    return { data: await runRace(UPSTREAM_TIMEOUT_MS), retried: false };
  } catch (_e1) {
    // 存在しない動画は再試行しても変わらないので即 404。
    if (notFoundSeen) {
      return { data: null, retried: false, notFound: true };
    }
    // 短い不調をやり過ごすため 2秒待って 1回だけ再試行する。
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      return { data: await runRace(3000), retried: true };
    } catch (e2) {
      if (notFoundSeen) {
        return { data: null, retried: true, notFound: true };
      }
      const errs = e2 && e2.errors ? e2.errors : [e2];
      return {
        data: null,
        retried: true,
        error: errs.map((x) => String((x && x.message) || x)).join("; "),
      };
    }
  }
}

export default async function handler(request) {
  const t0 = Date.now();
  const url = new URL(request.url);
  // 動的ルート /api/yt/player/[videoId] のパス末尾から videoId を取る。
  const parts = url.pathname.split("/").filter(Boolean);
  const videoId = parts[parts.length - 1] || "";
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return jsonError({ ok: false, error: "invalid_video_id" }, 400);
  }

  const { data, retried, error, notFound } = await fetchPlayer(videoId);
  if (!data) {
    if (notFound) {
      return jsonError(
        { ok: false, error: "not_found" },
        404,
        { "X-Response-Time": String(Date.now() - t0) },
      );
    }
    return jsonError(
      { ok: false, error: "upstream_failed", detail: error || "" },
      502,
      { "X-Response-Time": String(Date.now() - t0) },
    );
  }

  const slim = trimPlayerData(data);
  slim._source = "vercel";
  slim._cache = "MISS";
  return json(slim, 200, {
    "X-Cache": "MISS",
    "X-Response-Time": String(Date.now() - t0),
    ...(retried ? { "X-Retried": "1" } : {}),
  });
}
