from urllib.parse import quote, urlparse

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse

router = APIRouter()

# Downloads use a dedicated client: the shared client's 5s connect timeout
# is too tight for media hosts, and its 18s read timeout can abort slow
# large-file streams.
_DL_TIMEOUT = httpx.Timeout(connect=20.0, read=60.0, write=20.0, pool=20.0)

# This proxy exists so browsers save files with a proper name instead of
# playing them. Only allow the media hosts the app actually produces URLs
# for, so the endpoint cannot be abused as an open proxy.
_ALLOWED_HOST_SUFFIXES = (".googlevideo.com", ".ytimg.com")


def _host_allowed(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host:
        return False
    return any(host == suffix[1:] or host.endswith(suffix) for suffix in _ALLOWED_HOST_SUFFIXES)


@router.get("/download")
async def download(request: Request, url: str = Query(...), filename: str = Query(default="download"), via: str = Query(default="")):
    if not _host_allowed(url):
        return JSONResponse({"error": "host not allowed"}, status_code=400)
    target = url
    if via == "pc":
        # The browser never talks to the PC directly: ts.net is blocked by
        # the user's web filter, and googlevideo refuses this server's own
        # datacenter IP (403). So relay through the download proxy on the
        # user's PC, reached server-side over the Funnel /dl mount; the PC
        # fetches the media from the home IP and we stream it through.
        from routers.videos.watch import _COMP_EXT_SECRET, _COMP_EXT_URL

        if not _COMP_EXT_URL:
            return JSONResponse({"error": "pc relay not configured"}, status_code=502)
        target = (
            f"{_COMP_EXT_URL}/dl?u={quote(url, safe='')}"
            f"&f={quote(filename, safe='')}&t={quote(_COMP_EXT_SECRET, safe='')}"
        )
    client = httpx.AsyncClient(timeout=_DL_TIMEOUT, follow_redirects=True)
    try:
        headers = {}
        range_header = request.headers.get("range")
        if range_header:
            headers["Range"] = range_header
        req = client.build_request("GET", target, headers=headers)
        upstream = await client.send(req, stream=True)
        if not upstream.is_success:
            await upstream.aclose()
            await client.aclose()
            return JSONResponse({"error": f"HTTP {upstream.status_code}"}, status_code=502)

        response_headers = {
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            "Content-Type": upstream.headers.get("content-type", "application/octet-stream"),
        }
        for name in ("content-length", "content-range", "accept-ranges"):
            value = upstream.headers.get(name)
            if value:
                response_headers[name.title()] = value

        async def stream_body():
            try:
                async for chunk in upstream.aiter_bytes():
                    yield chunk
            finally:
                await upstream.aclose()
                await client.aclose()

        return StreamingResponse(stream_body(), status_code=upstream.status_code, headers=response_headers)
    except Exception:
        await client.aclose()
        return JSONResponse({"error": "download failed"}, status_code=502)
