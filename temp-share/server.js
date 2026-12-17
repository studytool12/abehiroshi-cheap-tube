const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_DIR = '/tmp/files';
const MAX_BYTES = 200 * 1024 * 1024;
const ALLOWED_EXPIRY_MIN = new Set([10, 60, 1440]);
// ダウンロード回数の上限。0 は無制限。上限に達したファイルはすぐ削除する。
const ALLOWED_MAX_DOWNLOADS = new Set([0, 1, 5]);
const files = new Map();
// ダウンロード中の件数（id ごと）。メモリ上だけで持つ。
const inflight = new Map();

fs.mkdirSync(DATA_DIR, { recursive: true });

function dataPath(id) {
  return path.join(DATA_DIR, id);
}

function metaPath(id) {
  return path.join(DATA_DIR, `${id}.json`);
}

function safeOriginalName(value) {
  let name = 'file';
  if (value) {
    try {
      name = decodeURIComponent(value);
    } catch {
      name = String(value);
    }
  }
  name = path.basename(name).replace(/[\r\n"]/g, '_').trim();
  return name || 'file';
}

function normalizeMeta(meta) {
  // 回数制限の導入前に保存されたメタデータは「無制限・0回」として扱う。
  const maxDownloads = ALLOWED_MAX_DOWNLOADS.has(meta.maxDownloads) ? meta.maxDownloads : 0;
  const downloads = Number.isInteger(meta.downloads) && meta.downloads >= 0 ? meta.downloads : 0;
  return { ...meta, maxDownloads, downloads };
}

async function saveMeta(id, meta) {
  const tmp = `${metaPath(id)}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(meta), 'utf8');
  await fsp.rename(tmp, metaPath(id));
}

async function removeEntry(id) {
  files.delete(id);
  inflight.delete(id);
  await Promise.allSettled([
    fsp.unlink(dataPath(id)),
    fsp.unlink(metaPath(id)),
  ]);
}

async function loadExisting() {
  const entries = await fsp.readdir(DATA_DIR).catch(() => []);
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const id = entry.slice(0, -5);
    try {
      const meta = JSON.parse(await fsp.readFile(metaPath(id), 'utf8'));
      if (!meta.originalName || !Number.isFinite(meta.expiresAt)) throw new Error('bad meta');
      const normalized = normalizeMeta(meta);
      const exhausted = normalized.maxDownloads > 0 && normalized.downloads >= normalized.maxDownloads;
      if (meta.expiresAt <= now || exhausted) {
        await removeEntry(id);
      } else if (fs.existsSync(dataPath(id))) {
        files.set(id, normalized);
      }
    } catch {
      // Ignore incomplete metadata left by an interrupted write.
    }
  }
}

async function cleanup() {
  const now = Date.now();
  const expired = [];
  for (const [id, meta] of files.entries()) {
    if (meta.expiresAt <= now) expired.push(id);
  }
  await Promise.all(expired.map(removeEntry));
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

const indexHtml = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>一時ファイル共有</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 680px; margin: 40px auto; padding: 0 16px; line-height: 1.6; }
  label { display: block; margin: 18px 0 6px; font-weight: 700; }
  input, select, button { font: inherit; }
  button { margin-top: 20px; padding: 8px 16px; cursor: pointer; }
  #result { margin-top: 24px; overflow-wrap: anywhere; }
  .note { color: #555; font-size: 0.92em; }
</style>
</head>
<body>
<h1>一時ファイル共有</h1>
<p>ファイルを一時的に置いて、ダウンロード用リンクを作ります。最大200MBです。</p>
<form id="form">
  <label for="file">ファイル</label>
  <input id="file" name="file" type="file" required>
  <label for="expiry">保存期間</label>
  <select id="expiry" name="expiry">
    <option value="10">10分</option>
    <option value="60" selected>1時間</option>
    <option value="1440">24時間</option>
  </select>
  <label for="maxDownloads">ダウンロード回数</label>
  <select id="maxDownloads" name="maxDownloads">
    <option value="0" selected>無制限（期限まで）</option>
    <option value="1">1回だけ（取得後に削除）</option>
    <option value="5">5回まで</option>
  </select>
  <br>
  <button type="submit">アップロード</button>
</form>
<div id="result" aria-live="polite"></div>
<p class="note">期限を過ぎたファイルは自動で削除されます。重要なファイルの保管には使わないでください。</p>
<script>
const form = document.getElementById('form');
const result = document.getElementById('result');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const fileInput = document.getElementById('file');
  const file = fileInput.files[0];
  if (!file) return;
  result.textContent = 'アップロード中…';
  try {
    const response = await fetch('/upload', {
      method: 'POST',
      body: file,
      headers: {
        'X-Filename': encodeURIComponent(file.name),
        'X-Expiry-Min': document.getElementById('expiry').value,
        'X-Max-Downloads': document.getElementById('maxDownloads').value,
        'Content-Type': file.type || 'application/octet-stream'
      }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'アップロードに失敗しました');
    const url = new URL(data.url, location.href).href;
    result.innerHTML = '';
    const text = document.createElement('p');
    text.textContent = 'ダウンロードリンク: ';
    const link = document.createElement('a');
    link.href = url;
    link.textContent = url;
    text.appendChild(link);
    const expiry = document.createElement('p');
    expiry.textContent = '期限: ' + new Date(data.expiresAt).toLocaleString('ja-JP') +
      (data.maxDownloads > 0 ? '（ダウンロードは' + data.maxDownloads + '回まで）' : '');
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'リンクをコピー';
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(url);
      copy.textContent = 'コピーしました';
    });
    result.append(text, expiry, copy);
  } catch (error) {
    result.textContent = 'エラー: ' + error.message;
  }
});
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(indexHtml);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/upload') {
      const requestedExpiry = Number.parseInt(req.headers['x-expiry-min'] || '60', 10);
      const expiryMin = ALLOWED_EXPIRY_MIN.has(requestedExpiry) ? requestedExpiry : 60;
      const requestedMax = Number.parseInt(req.headers['x-max-downloads'] || '0', 10);
      const maxDownloads = ALLOWED_MAX_DOWNLOADS.has(requestedMax) ? requestedMax : 0;
      const originalName = safeOriginalName(req.headers['x-filename']);
      const id = crypto.randomBytes(8).toString('base64url').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 10) || crypto.randomUUID().replace(/-/g, '').slice(0, 10);
      const tmpPath = `${dataPath(id)}.part`;
      const expiresAt = Date.now() + expiryMin * 60 * 1000;
      let size = 0;
      let tooLarge = false;

      const out = fs.createWriteStream(tmpPath);
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          tooLarge = true;
          req.destroy();
          out.destroy();
          return;
        }
        if (!out.write(chunk)) req.pause();
      });
      out.on('drain', () => req.resume());

      req.on('error', async () => {
        out.destroy();
        await fsp.unlink(tmpPath).catch(() => {});
        if (!res.headersSent) sendJson(res, 400, { error: 'アップロードに失敗しました' });
      });

      out.on('error', async () => {
        await fsp.unlink(tmpPath).catch(() => {});
        if (!res.headersSent) sendJson(res, 500, { error: '保存に失敗しました' });
      });

      req.on('end', async () => {
        out.end();
        out.on('finish', async () => {
          if (tooLarge) {
            await fsp.unlink(tmpPath).catch(() => {});
            sendJson(res, 413, { error: 'ファイルが大きすぎます（最大200MB）' });
            return;
          }
          try {
            await fsp.rename(tmpPath, dataPath(id));
            const meta = { originalName, expiresAt, maxDownloads, downloads: 0 };
            files.set(id, meta);
            await fsp.writeFile(metaPath(id), JSON.stringify(meta), 'utf8');
            sendJson(res, 201, {
              id,
              url: `/f/${encodeURIComponent(id)}`,
              expiresAt: new Date(expiresAt).toISOString(),
              maxDownloads,
            });
          } catch {
            await Promise.allSettled([fsp.unlink(tmpPath), fsp.unlink(dataPath(id))]);
            sendJson(res, 500, { error: '保存に失敗しました' });
          }
        });
      });
      return;
    }

    const downloadMatch = url.pathname.match(/^\/f\/([a-zA-Z0-9_-]{1,64})$/);
    if (req.method === 'GET' && downloadMatch) {
      const id = downloadMatch[1];
      const meta = files.get(id);
      if (!meta || meta.expiresAt <= Date.now()) {
        if (meta) await removeEntry(id);
        sendText(res, 404, 'ファイルが見つからないか、期限が切れています');
        return;
      }
      const filePath = dataPath(id);
      const stat = await fsp.stat(filePath).catch(() => null);
      if (!stat || !stat.isFile()) {
        await removeEntry(id);
        sendText(res, 404, 'ファイルが見つからないか、期限が切れています');
        return;
      }
      // 回数制限つきのファイル：完了済み + 進行中の件数が上限に達していたら断る。
      // 進行中の分も数えるので、同時アクセスでも上限を超えて配れない。
      const limited = meta.maxDownloads > 0;
      const active = inflight.get(id) || 0;
      if (limited && meta.downloads + active >= meta.maxDownloads) {
        sendText(res, 404, 'ダウンロード回数の上限に達しました');
        return;
      }
      if (limited) inflight.set(id, active + 1);

      const encoded = encodeURIComponent(meta.originalName);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${encoded.replace(/%/g, '_')}"; filename*=UTF-8''${encoded}`,
        'Cache-Control': 'no-store',
      });
      const stream = fs.createReadStream(filePath);
      if (limited) {
        // 全バイトをレスポンスに渡し終えたときだけ 1 回と数える。
        // 途中で切れた分は数えない。小さいファイルでは、受け取った側が
        // 先に接続を閉じて 'end' / 'finish' より先に 'close' が来ることがあるため、
        // イベントではなく送ったバイト数で判定する。
        let sent = 0;
        stream.on('data', (chunk) => { sent += chunk.length; });
        res.on('close', async () => {
          const remaining = (inflight.get(id) || 1) - 1;
          if (remaining > 0) inflight.set(id, remaining);
          else inflight.delete(id);
          if (sent < stat.size) return;
          const current = files.get(id);
          if (!current) return;
          current.downloads += 1;
          if (current.downloads >= current.maxDownloads && remaining === 0) {
            await removeEntry(id);
          } else {
            await saveMeta(id, current).catch(() => {});
          }
        });
      }
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }

    sendText(res, 404, 'Not Found');
  } catch {
    if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
    else res.end();
  }
});

loadExisting()
  .then(() => {
    setInterval(() => cleanup().catch(() => {}), 60 * 1000).unref();
    server.listen(PORT, () => {
      console.log(`temp-share listening on ${PORT}`);
    });
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
