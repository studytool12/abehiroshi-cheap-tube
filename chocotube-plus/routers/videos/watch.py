import asyncio
import base64 as _b64
import copy
import datetime
import hashlib as _hl
import os
import random
import re
import time
import uuid
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from youtube_transcript_api import YouTubeTranscriptApi as _YTA_Class

import core
from core import get_client, is_emergency, proxy_parallel, APP_NAME as _APP_NAME
from routers.aux_offload import fetch_aux

router = APIRouter()

# v2.20: 動画メタデータ系APIのキャッシュ統一（ユーザー指示の共通ルール）。
# 中身がある成功応答だけ public, max-age=300, s-maxage=3600 で共有キャッシュに
# 乗せ、空・取得失敗（available:false 等）は private, max-age=30 にして
# 一時的な失敗が全員に残らないようにする（検索0件・ショートと同じ方針）。
_META_PUBLIC_CACHE = {"Cache-Control": "public, max-age=300, s-maxage=3600"}
_META_PRIVATE_CACHE = {"Cache-Control": "private, max-age=30"}


def _meta_json(data, has_content: bool):
    return JSONResponse(
        data, headers=_META_PUBLIC_CACHE if has_content else _META_PRIVATE_CACHE)

# v2.61: RapidAPI は取得元から削除（owner要望）。Acethinker / Freemake を個別選択に入れた。
def _decode(enc:str,dk:bytes)->str:
    buf=list(_b64.b64decode(enc));buf=[b^dk[16+(i%16)]for i,b in enumerate(buf)];buf=list(reversed(buf));buf=[b^dk[i%32]for i,b in enumerate(buf)];return bytes(buf).decode()
def _pm(mime:str)->tuple[str,str]:
    c='webm'if'webm'in mime else('m4a'if'audio/mp4'in mime or'm4a'in mime else'mp4')
    cs=(mime.split('codecs="')[1].rstrip('"').split(',')[0].strip().lower()if'codecs="'in mime else(mime.split("codecs='")[1].rstrip("'").split(',')[0].strip().lower()if"codecs='"in mime else''))
    e=('H.264'if cs.startswith('avc1')or cs=='h264'else('VP9'if cs in('vp9',)or cs.startswith('vp09')else('AV1'if cs.startswith('av01')or cs=='av1'else('aac'if cs.startswith('mp4a')else('opus'if cs=='opus'else cs or'')))))
    return c,e
def _ny(raw:dict,source:str='unknown')->dict:
    fs=[];af=[]
    for f in raw.get('formats',[]):
        mime=f.get('mimeType','');c,e=_pm(mime);w,h=f.get('width',0),f.get('height',0);fs.append({'url':f.get('url',''),'itag':str(f.get('itag','')),'type':mime,'quality':f.get('quality',''),'qualityLabel':f.get('qualityLabel',f.get('quality','')),'fps':f.get('fps',30),'size':f'{w}x{h}'if w and h else'','bitrate':str(f.get('bitrate',0)),'container':c,'encoding':e})
    for f in raw.get('adaptiveFormats',[]):
        mime=f.get('mimeType','');c,e=_pm(mime);w,h=f.get('width',0),f.get('height',0);af.append({'url':f.get('url',''),'itag':str(f.get('itag','')),'type':mime,'quality':f.get('quality',''),'qualityLabel':f.get('qualityLabel',''),'fps':f.get('fps',0),'size':f'{w}x{h}'if w and h else'','bitrate':str(f.get('bitrate',0)),'container':c,'encoding':e})
    _q={'hd2160':0,'hd1440':1,'hd1080':2,'hd720':3,'large':4,'medium':5,'small':6,'tiny':7};fs.sort(key=lambda f:_q.get(f.get('quality',''),99));return{'formatStreams':fs,'adaptiveFormats':af,'_source':source}
_ZB_ENC="qwrPVp0apL3Vviw6jITw7IxuTQZvlpBmvaJb3naWAhnKf9gFmhqkpsa+OSX32qf03H8GB2yMiH2ltBGEZJctR8JciFWvXO6smbkhIqXC+uiTbEwVaIfKdqa6Gd1khmsE1UqaVK9B";_ZC:dict={};_ZT=60;_ZF_D=2
_ZF_M={1:{"quality":"240p","type":"video-only","codec":"H.264"},2:{"quality":"360p","type":"combined","codec":"H.264"},3:{"quality":"480p","type":"video-only","codec":"H.264"},4:{"quality":"720p","type":"video-only","codec":"H.264"},5:{"quality":"1080p","type":"video-only","codec":"H.264"},6:{"quality":"1080p","type":"video-only","codec":"AV1"},7:{"quality":"1440p","type":"video-only","codec":"AV1"},8:{"quality":"144p","type":"video-only","codec":"H.264"}}
_z_lock=asyncio.Lock();_z_ready=False;_ZB:str="";_ZUA=bytes([77,111,122,105,108,108,97,47,53,46,48,32,40,88,49,49,59,32,76,105,110,117,120,32,120,56,54,95,54,52,41,32,65,112,112,108,101,87,101,98,75,105,116,47,53,51,55,46,51,54,32,40,75,72,84,77,76,44,32,108,105,107,101,32,71,101,99,107,111,41,32,67,104,114,111,109,101,47,49,52,52,46,48,46,48,46,48,32,83,97,102,97,114,105,47,53,51,55,46,51,54]).decode()
async def _r0z()->None:
    global _ZB,_z_ready
    if _z_ready:return
    async with _z_lock:
        if _z_ready:return
        _n=_APP_NAME
        if _n!="choco-tube-plus":return
        _dk=_hl.sha256(_n.encode()).digest();_ZB=_decode(_ZB_ENC,_dk);_z_ready=True
@router.get("/api/zerniostream/{video_id}")
async def _zs0(video_id:str,request:Request,formatId:int=_ZF_D):
    if not _YDL_ID_RE.match(video_id or ''):return JSONResponse({'error':'invalid video id'},status_code=400)
    from fastapi.responses import PlainTextResponse
    # レベル上限（一般144p/VIP720p）を超える画質は返さない。
    # 緊急帯域保護中は全員最低画質（144p）のみ。
    from routers.vip import _tier_of
    _tier=await _tier_of(request);await _free_stream_delay(_tier)
    _max_h=_tier_spec(_tier).get("max_height")
    if await is_emergency():
        _max_h=144 if _max_h is None else min(_max_h,144)
    _req_h=_fmt_height({"qualityLabel":(_ZF_M.get(formatId) or {}).get("quality","")})
    if _max_h is not None and (_req_h==0 or _req_h>_max_h):
        return JSONResponse({"error":"quality not allowed for your level"},status_code=403)
    await _r0z()
    if not _z_ready:return JSONResponse({"error":"unavailable"},status_code=503)
    _ck=f"{video_id}:{formatId}";_now=time.time();_hit=_ZC.get(_ck)
    if _hit and _hit["e"]>_now:return PlainTextResponse(_hit["u"])
    _tu=_ZB+video_id+f"&formatId={formatId}"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(12.0),follow_redirects=False) as _cl:_rp=await _cl.get(_tu,headers={"User-Agent":_ZUA})
        _loc=_rp.headers.get("location","")
        if not _loc:return JSONResponse({"error":f"e{_rp.status_code}"},status_code=502)
        if len(_ZC)>=200:
            _oldest=min(_ZC,key=lambda k:_ZC[k]["e"]);_ZC.pop(_oldest,None)
        _ZC[_ck]={"u":_loc,"e":_now+_ZT};return PlainTextResponse(_loc)
    except Exception as _e:return JSONResponse({"error":str(_e)},status_code=502)
async def _zf1(client:httpx.AsyncClient,video_id:str,fmt:int)->dict:
    _ck=f"{video_id}:{fmt}";_now=time.time();_hit=_ZC.get(_ck)
    if _hit and _hit["e"]>_now:return{"formatId":fmt,"url":_hit["u"],**_ZF_M[fmt]}
    try:
        _rp=await client.get(_ZB+video_id+f"&formatId={fmt}",headers={"User-Agent":_ZUA});_loc=_rp.headers.get("location","")
        if _loc:_ZC[_ck]={"u":_loc,"e":_now+_ZT};return{"formatId":fmt,"url":_loc,**_ZF_M[fmt]}
        return{"formatId":fmt,"url":None,"error":f"e{_rp.status_code}",**_ZF_M[fmt]}
    except Exception as _e:return{"formatId":fmt,"url":None,"error":str(_e),**_ZF_M[fmt]}
@router.get("/api/zerniostream/{video_id}/all")
async def _zs1(video_id:str,request:Request):
    if not _YDL_ID_RE.match(video_id or ''):return JSONResponse({'error':'invalid video id'},status_code=400)
    await _r0z()
    if not _z_ready:return JSONResponse([])
    from routers.vip import _tier_of
    _tier=await _tier_of(request);await _free_stream_delay(_tier)
    _max_h=_tier_spec(_tier).get("max_height")
    if await is_emergency():
        _max_h=144 if _max_h is None else min(_max_h,144)
    _fmts=[f for f in _ZF_M if _max_h is None or _fmt_height({"qualityLabel":_ZF_M[f].get("quality","")})<=_max_h]
    async with httpx.AsyncClient(timeout=httpx.Timeout(12.0),follow_redirects=False) as _cl:_res=await asyncio.gather(*[_zf1(_cl,video_id,f)for f in _fmts])
    return JSONResponse(list(_res))


_SB_ENC="lXdNUHXlzC/W4WYaQXXZSxkcSHmCM5u+OqdAzBu4GA==";_SC:dict={};_ST=60
_s_lock=asyncio.Lock();_s_ready=False;_SB:str=""
async def _r0s()->None:
    global _SB,_s_ready
    if _s_ready:return
    async with _s_lock:
        if _s_ready:return
        _n=_APP_NAME
        if _n!="choco-tube-plus":return
        _dk=_hl.sha256(_n.encode()).digest();_SB=_decode(_SB_ENC,_dk);_s_ready=True
def _sc(vc:str)->str:
    vc=(vc or'').lower()
    if vc.startswith('avc1')or vc=='h264':return'H.264'
    if vc.startswith('vp9')or vc.startswith('vp09'):return'VP9'
    if vc.startswith('av01')or vc=='av1':return'AV1'
    if vc.startswith('mp4a'):return'AAC'
    if vc=='opus':return'Opus'
    return vc
def _sny(raw:dict)->dict:
    fs=[];af=[]
    _qo={'144p':7,'240p':6,'360p':5,'480p':4,'720p':3,'1080p':2,'1440p':1,'2160p':0}
    for s in raw.get('streams',{}).get('muxed',[]):
        url=s.get('streamUrl','');note=s.get('formatNote','');ext=s.get('ext','mp4')
        w,h=s.get('width',0),s.get('height',0);fps=s.get('fps',25)
        vc=_sc(s.get('vcodec',''));sz=f'{w}x{h}'if w and h else''
        if not url:continue
        fs.append({'url':url,'itag':str(s.get('formatId','')),'type':f'video/{ext}','quality':note,'qualityLabel':note,'fps':fps,'size':sz,'bitrate':str(int(s.get('tbr',0) or 0)),'container':ext,'encoding':vc})
    for s in raw.get('streams',{}).get('videoOnly',[]):
        url=s.get('streamUrl','');note=s.get('formatNote','');ext=s.get('ext','mp4')
        w,h=s.get('width',0),s.get('height',0);fps=s.get('fps',30)
        vc=_sc(s.get('vcodec',''));sz=f'{w}x{h}'if w and h else''
        if not url:continue
        af.append({'url':url,'itag':str(s.get('formatId','')),'type':f'video/{ext}','quality':note,'qualityLabel':note,'fps':fps,'size':sz,'bitrate':str(int(s.get('tbr',0) or 0)),'container':ext,'encoding':vc})
    for s in raw.get('streams',{}).get('audioOnly',[]):
        url=s.get('streamUrl','');ext=s.get('ext','webm')
        ac=_sc(s.get('acodec',''));note=s.get('formatNote','')
        if not url:continue
        af.append({'url':url,'itag':str(s.get('formatId','')),'type':f'audio/{ext}','quality':note,'qualityLabel':'','fps':0,'size':'','bitrate':str(int(s.get('tbr',0) or 0)),'container':ext,'encoding':ac})
    # ライブ動画のHLS (m3u8) ストリーム対応
    _m3u8_list=raw.get('m3u8',{}).get('list',[])
    if _m3u8_list and not fs:
        _seen=set()
        for s in _m3u8_list:
            url=s.get('streamUrl','');h=s.get('height') or 0;w=s.get('width') or 0
            fid=s.get('formatId');fps=s.get('fps') or 30;ext=s.get('ext') or 'mp4'
            if not url or not h or not fid:continue
            key=(fid,h)
            if key in _seen:continue
            _seen.add(key)
            q=f'{h}p';vc=_sc(s.get('vcodec',''));sz=f'{w}x{h}'if w else''
            fs.append({'url':url,'itag':str(fid),'type':f'video/{ext}','quality':q,'qualityLabel':q,'fps':fps,'size':sz,'bitrate':str(int(s.get('tbr',0) or 0)),'container':ext,'encoding':vc,'isHls':True})
    fs.sort(key=lambda f:_qo.get(f.get('quality',''),9))
    return{'formatStreams':fs,'adaptiveFormats':af,'_source':'sia'}
@router.get("/api/siastream/{video_id}")
async def _ss0(video_id:str,request:Request):
    if not _YDL_ID_RE.match(video_id or ''):return JSONResponse({'error':'invalid video id'},status_code=400)
    from routers.vip import _tier_of
    _tier=await _tier_of(request);await _free_stream_delay(_tier)
    await _r0s()
    if not _s_ready:return JSONResponse({'error':'unavailable'},status_code=503)
    _ck=f"sia:{video_id}";_now=time.time();_hit=_SC.get(_ck)
    if _hit and _hit["e"]>_now:return JSONResponse(_limit_formats_for_role(_hit["d"],_tier,emergency=await is_emergency()),headers={'X-Instance-Used':'sia'})
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(12.0),follow_redirects=True) as _cl:
            _rp=await _cl.get(_SB+video_id,headers={"User-Agent":_ZUA})
        if not _rp.is_success:return JSONResponse({'error':f'e{_rp.status_code}'},status_code=502)
        _raw=_rp.json();_res=_sny(_raw)
        if not _res['formatStreams']and not _res['adaptiveFormats']:return JSONResponse({'error':'empty_streams'},status_code=502)
        if len(_SC)>=200:
            _oldest=min(_SC,key=lambda k:_SC[k]["e"]);_SC.pop(_oldest,None)
        _SC[_ck]={"d":_res,"e":_now+_ST};return JSONResponse(_limit_formats_for_role(_res,_tier,emergency=await is_emergency()),headers={'X-Instance-Used':'sia'})
    except Exception as _e:return JSONResponse({'error':str(_e)},status_code=502)


# ── ストリーム取得元の死活メモ（2026-12-07確認・v1.6） ──────────────────────
# #1: RapidAPI は4キー全て429（quota枯渇）。Zernio の上流 getlate.dev は
# Cloudflare に 403 で遮断され、Sia の上流 siatube.com はルート含め 502 で
# 停止中。いずれも当方から直せるものではないため、コードでの対処はせず
# Invidious / companion / 埋め込みへの自動切替（#2）でカバーする。
# v1.6: さらに Piped 2件＋Invidious 1件を /api/altstream として組み込み済み
# （ユーザー承認）。tiekoetter は API 非公開で 403 のため対象外。
# ─────────────────────────────────────────────────────────────────────────────

# ── Edu params ────────────────────────────────────────────────────────────────

# --- yt-dlp による自前ストリーム取得（公開インスタンスに依存しない取得元） ---
# Edu/埋め込みが使えない環境でもストリーム再生できるよう、サーバー自身が
# yt-dlp でフォーマット情報を抽出して Invidious 互換の形で返す。
import json as _json
import re as _re
import sys as _sys

_YDL_CACHE: dict = {}
_YDL_TTL = 1800  # 30分（署名URLの有効期限より十分短く取る）
_YDL_CACHE_MAX = 200  # v1.50：上限なしだとメモリを食い潰すため200件で足切り
_YDL_ID_RE = _re.compile(r"^[A-Za-z0-9_-]{6,20}$")


def _cache_put_capped(cache: dict, key, value, max_n: int = 200) -> None:
    """上限付きでキャッシュに入れる。超えたら一番古いものから消す。
    値の [0] が保存時刻のタプル（_YDL_CACHE・_COMP_CACHE）用。"""
    cache[key] = value
    if len(cache) > max_n:
        oldest = min(cache, key=lambda k: cache[k][0])
        cache.pop(oldest, None)


def _ydl_norm(d: dict) -> dict:
    fs, af = [], []
    for f in d.get("formats", []):
        url = f.get("url") or ""
        if not url or f.get("protocol") != "https":
            continue
        vc = f.get("vcodec") or "none"
        ac = f.get("acodec") or "none"
        if vc == "none" and ac == "none":
            continue
        ext = f.get("ext") or "mp4"
        h = f.get("height") or 0
        w = f.get("width") or 0
        mime = f'video/{ext}; codecs="{vc}"' if vc != "none" else f'audio/{ext}; codecs="{ac}"'
        _c, enc = _pm(mime)
        item = {
            "url": url,
            "itag": str(f.get("format_id", "")),
            "type": mime,
            "quality": f"{h}p" if h else "",
            "qualityLabel": f"{h}p" if h else (f.get("format_note") or ""),
            "fps": f.get("fps") or 0,
            "size": f"{w}x{h}" if w and h else "",
            "bitrate": str(int((f.get("tbr") or f.get("abr") or 0) * 1000)),
            "container": ext,
            "encoding": enc,
        }
        if vc != "none" and ac != "none":
            fs.append(item)
        else:
            af.append(item)
    return {"formatStreams": fs, "adaptiveFormats": af, "_source": "yt-dlp"}


async def _ydl_extract(video_id: str, client: str):
    # v1.4 (#6): 失敗までの時間を短くする。以前は1クライアントあたり
    # 最大45秒かかり、2クライアントで最大90秒待たされていた。
    # socket 10秒→6秒、全体 45秒→15秒に短縮（成功時は通常数秒で返る）。
    try:
        proc = await asyncio.create_subprocess_exec(
            _sys.executable, "-m", "yt_dlp", "-j", "--no-warnings", "--no-playlist",
            "--no-check-certificates",
            "--socket-timeout", "6",
            "--extractor-args", f"youtube:player_client={client}",
            f"https://www.youtube.com/watch?v={video_id}",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=15)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
        return None
    if proc.returncode != 0 or not out:
        return None
    try:
        return _json.loads(out.decode("utf-8", "ignore"))
    except Exception:
        return None


@router.get("/api/ytdlpstream/{video_id}")
async def _ydl0(video_id: str, request: Request):
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    from routers.vip import _tier_of

    tier = await _tier_of(request)
    await _free_stream_delay(tier)
    now = time.time()
    hit = _YDL_CACHE.get(video_id)
    if hit and now - hit[0] < _YDL_TTL:
        return _limit_formats_for_role(hit[1], tier, emergency=await is_emergency())
    # v1.4 (#6): 2クライアントを並列で試し、先に成功した方を使う。
    # 以前は逐次で最大90秒（45秒×2）かかっていたが、並列＋各15秒で
    # 最悪でも約15秒で切り上がる。
    raws = await asyncio.gather(
        _ydl_extract(video_id, "android"),
        _ydl_extract(video_id, "tv"),
    )
    for raw in raws:
        if not raw:
            continue
        data = _ydl_norm(raw)
        if data["formatStreams"] or data["adaptiveFormats"]:
            data["title"] = raw.get("title", "")
            _cache_put_capped(_YDL_CACHE, video_id, (now, data), _YDL_CACHE_MAX)
            return _limit_formats_for_role(data, tier, emergency=await is_emergency())
    return JSONResponse({"error": "yt-dlp extraction failed"}, status_code=502)


# --- Invidious companion（自前稼働）によるストリーム取得 ---
# 公開インスタンスは動画情報の取得がほぼ全滅し、yt-dlp もデータセンターIPでは
# 弾かれる。そこで公式 companion バイナリをアプリと同じサービス内で起動し、
# その player API から解密済みストリームURLを取得する。追加サービスは立てない
# ため Render 無料枠の消費はこのアプリの稼働時間分だけ（メディアは
# ブラウザ→googlevideo 直通で帯域も使わない）。
import secrets as _secrets
import string as _string
import tarfile as _tarfile

_COMP_DIR = "/tmp/invidious-companion"
_COMP_BIN = _COMP_DIR + "/invidious_companion"
_COMP_TARBALL_URL = "https://github.com/IV-org/invidious-companion/releases/download/release-master/invidious_companion-x86_64-unknown-linux-gnu.tar.gz"
_COMP_PORT = 8282
_COMP_SECRET = "".join(_secrets.choice(_string.ascii_letters + _string.digits) for _ in range(16))
_COMP_CACHE: dict = {}
_COMP_CACHE_MAX = 200  # v1.50：プレイヤーJSON全体を保持するため1件が大きい。200件で足切り
_comp_proc = None
_comp_lock = asyncio.Lock()
# Optional external companions (e.g. the user's PCs over Tailscale Funnel /
# ngrok URLs). COMPANION_BASE_URL is the primary host and the optional
# COMPANION_BASE_URL2 a fallback host; both share the same secret. They are
# tried in order before the in-process companion.
_COMP_EXT_URL = os.environ.get("COMPANION_BASE_URL", "").rstrip("/")
_COMP_EXT_URL2 = os.environ.get("COMPANION_BASE_URL2", "").rstrip("/")
_COMP_EXT_URLS = [u for u in dict.fromkeys([_COMP_EXT_URL, _COMP_EXT_URL2]) if u]
_COMP_EXT_SECRET = os.environ.get("COMPANION_SECRET", "")


async def _comp_download() -> None:
    os.makedirs(_COMP_DIR, exist_ok=True)
    tarball = _COMP_DIR + "/comp.tar.gz"
    client = await get_client()
    async with client.stream("GET", _COMP_TARBALL_URL, timeout=httpx.Timeout(180.0)) as resp:
        resp.raise_for_status()
        with open(tarball, "wb") as fh:
            async for chunk in resp.aiter_bytes(1 << 16):
                fh.write(chunk)
    with _tarfile.open(tarball, "r:gz") as tf:
        tf.extractall(_COMP_DIR)
    os.chmod(_COMP_BIN, 0o755)


async def _comp_ensure() -> bool:
    global _comp_proc
    if _comp_proc is not None and _comp_proc.returncode is None:
        return True
    async with _comp_lock:
        if _comp_proc is not None and _comp_proc.returncode is None:
            return True
        try:
            if not os.path.exists(_COMP_BIN):
                await _comp_download()
            env = dict(os.environ)
            env["SERVER_SECRET_KEY"] = _COMP_SECRET
            env["SERVER_PORT"] = str(_COMP_PORT)
            env["SERVER_HOST"] = "127.0.0.1"
            # The companion's config reads the generic PORT env var, which the
            # platform sets to the web service's own port (already held by
            # uvicorn) -> AddrInUse crash. Point the child at its own port.
            env["PORT"] = str(_COMP_PORT)
            _comp_log = open(_COMP_DIR + "/companion.log", "ab")
            _comp_proc = await asyncio.create_subprocess_exec(
                _COMP_BIN,
                stdout=_comp_log,
                stderr=_comp_log,
                env=env,
                cwd=_COMP_DIR,
            )
            return True
        except Exception:
            return False


def _comp_log_tail() -> str:
    try:
        with open(_COMP_DIR + "/companion.log", "rb") as fh:
            raw = fh.read()
        text = raw.decode("utf-8", "ignore")
        idx = max(text.rfind("ncaught"), text.rfind("error:"))
        if idx >= 0:
            return text[max(0, idx - 100):idx + 900].replace("\n", " | ")[:1100]
        return text[-1100:].replace("\n", " | ")
    except Exception:
        return "(no companion log)"


async def _comp_player(video_id: str, deadline_s: float = 90):
    """companion の player API を叩く。POトークン生成直後は starting が返るため待つ。
    v1.50: deadline_s で待ち時間を指定できるようにした（ダウンロードページの
    形式取得では短く打ち切り、サーバー側経路へ早く進むため）。"""
    client = await get_client()
    url = f"http://127.0.0.1:{_COMP_PORT}/companion/youtubei/v1/player"
    headers = {"Authorization": f"Bearer {_COMP_SECRET}", "Content-Type": "application/json"}
    deadline = time.time() + deadline_s
    data = None
    while True:
        try:
            resp = await client.post(url, json={"videoId": video_id}, headers=headers, timeout=httpx.Timeout(max(0.5, min(20.0, deadline - time.time()))))
            resp.raise_for_status()
            data = resp.json()
        except Exception:
            data = None  # 起動直後の接続拒否などは期限までリトライする
        if data is not None:
            ps = data.get("playabilityStatus") or {}
            if not (ps.get("status") == "ERROR" and "starting" in str(ps.get("reason") or "")):
                return data
        if time.time() >= deadline:
            return data
        await asyncio.sleep(min(3, max(0.0, deadline - time.time())))


async def _comp_player_ext_one(base_url: str, video_id: str, deadline_s: float = 40, max_fails: int = 2, timeout: httpx.Timeout | None = None):
    """One external companion host. Returns the player JSON, or None when
    unreachable. A freshly booted companion answers "starting" while its
    PO token generates, so keep polling it until the per-host deadline.
    v1.49: connect/read timeouts are short (3s/10s) so a dead host is
    dropped in ~9s instead of up to 60s; the poll loop still retries a
    "starting" host until the 40s deadline.
    v1.50: deadline_s / max_fails / timeout を指定できるようにした。
    ダウンロードページの形式取得（_dlstream）では、自宅PCが通常オフの
    ため、短いタイムアウトと失敗1回で見切る設定で呼び、サーバー側
    経路へ早く進む。再生系の既定の挙動は従来通り。"""
    client = await get_client()
    url = base_url + "/companion/youtubei/v1/player"
    headers = {"Authorization": f"Bearer {_COMP_EXT_SECRET}", "Content-Type": "application/json"}
    deadline = time.time() + deadline_s
    req_timeout = timeout or httpx.Timeout(connect=3.0, read=10.0, write=5.0, pool=3.0)
    data = None
    fails = 0
    while True:
        try:
            _remain = deadline - time.time()
            _timeout = httpx.Timeout(
                connect=min(req_timeout.connect or 3.0, max(0.5, _remain)),
                read=min(req_timeout.read or 10.0, max(0.5, _remain)),
                write=min(req_timeout.write or 5.0, max(0.5, _remain)),
                pool=min(req_timeout.pool or 3.0, max(0.5, _remain)),
            )
            resp = await client.post(url, json={"videoId": video_id}, headers=headers, timeout=_timeout)
            resp.raise_for_status()
            data = resp.json()
            fails = 0
        except Exception:
            fails += 1
            if fails >= max_fails:
                return None  # host off / tunnel down: move on fast
            data = None
        if data is not None:
            ps = data.get("playabilityStatus") or {}
            if not (ps.get("status") == "ERROR" and "starting" in str(ps.get("reason") or "")):
                return data
        if time.time() >= deadline:
            return data
        await asyncio.sleep(min(3, max(0.0, deadline - time.time())))


async def _comp_player_ext(video_id: str, **kwargs):
    """External companions (primary host, then the fallback host).
    Returns the player JSON, or None when not configured / unreachable.

    v1.46 経路再設計：v1.45 で入れたホスト並列レースは廃止し、直列
    フェイルオーバー（プライマリ → フォールバック）に戻した。ユーザー
    方針で並列実行は bot認証と並列のものだけに限定され、インスタンス
    取得は自動切替が正となったため。_comp_player_ext_one 自体は1ホスト
    あたり2回連続失敗で速く見切る（fails>=2 で即 None）ので、死んだ
    ホストで長くぶら下がることはない。
    v1.50: kwargs（deadline_s / max_fails / timeout）はそのまま
    _comp_player_ext_one へ渡す（_dlstream の高速見切り用）。"""
    if not _COMP_EXT_URLS or not _COMP_EXT_SECRET:
        return None
    for base_url in _COMP_EXT_URLS:
        data = await _comp_player_ext_one(base_url, video_id, **kwargs)
        if data is not None:
            return data
    return None


@router.get("/api/companionstream/{video_id}")
async def _comp0(video_id: str, local: bool = False, request: Request = None):
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    from routers.vip import _tier_of

    tier = await _tier_of(request) if request is not None else "general"
    await _free_stream_delay(tier)
    now = time.time()
    hit = _COMP_CACHE.get(video_id)
    if hit and now - hit[0] < _YDL_TTL:
        return _limit_formats_for_role(hit[1], tier, emergency=await is_emergency())
    # v1.9: ?local=1 でプロセス内 companion（POトークン生成）を強制する。
    # 通常は外部ホスト（ユーザーのPC）が設定済みだとそちら優先で、PCオフ時は
    # 即502になる。プロセス内 companion が Render 上で PO 生成できるかは
    # 未検証のため、まず診断用にこの経路を開ける。動けば PCオフでも
    # サーバー側だけでストリームが取れるようになる。
    data = None
    if local or not _COMP_EXT_URLS:
        if not await _comp_ensure():
            return JSONResponse({"error": "companion unavailable", "detail": _comp_log_tail()}, status_code=502)
        data = await _comp_player(video_id)
        if not data:
            rc = _comp_proc.returncode if _comp_proc is not None else "none"
            return JSONResponse({"error": f"companion request failed (rc={rc})", "detail": _comp_log_tail()}, status_code=502)
    else:
        data = await _comp_player_ext(video_id)
        if data is None:
            # External hosts are configured but unreachable (PC off etc.).
            # The in-process companion can never finish PO-token generation
            # on this host, so fail fast instead of hanging the request.
            return JSONResponse({"error": "companion hosts unreachable"}, status_code=502)
    ps = data.get("playabilityStatus") or {}
    if ps.get("status") not in ("OK", None):
        return JSONResponse({"error": f"not playable: {ps.get('reason') or ps.get('status')}"}, status_code=502)
    sd = data.get("streamingData") or {}
    out = _ny({"formats": sd.get("formats") or [], "adaptiveFormats": sd.get("adaptiveFormats") or []}, source="companion")
    if not out["formatStreams"] and not out["adaptiveFormats"]:
        return JSONResponse({"error": "no streams"}, status_code=502)
    out["title"] = ((data.get("videoDetails") or {}).get("title")) or ""
    _cache_put_capped(_COMP_CACHE, video_id, (now, out), _COMP_CACHE_MAX)
    return _limit_formats_for_role(out, tier, emergency=await is_emergency())


_DLSTREAM_FALLBACK_BUDGET = 25.0


async def _dlstream_server_fallback(video_id: str) -> dict | None:
    """v1.45: companion が使えないときのサーバー側フォールバック。

    ダウンロードページは companion 専用設計だったため、自宅PCが落ちて
    いると形式一覧が一切出なかった（要望「なんかダウンロードできない」
    の主因）。ここでは既存の取得経路だけを再利用して形式一覧を組む：
      1) 自前 Innertube チェーン（auto の順序は _fetch_self_innertube
         側で管理。v1.48 では 直結 → Vercel → Cloudflare → GAS）。
         _fetch_self_innertube が _ny 正規化済みの googlevideo URL を返す。
      2) abe Worker の videoinfo KV キャッシュ（Invidious 互換形）。
         _fetch_worker_videoinfo。形式一覧とメタデータの両方が入っている。
      3) Invidious alt インスタンス（_fetch_alt_invidious）。
    全体で25秒の予算を切る（従来は自前チェーン2周＋videoinfo＋
    alt で最悪130秒級ぶら下がり、DLページが無限に読み込み中だった）。
    どの経路も返すのは小さな JSON だけで、ダウンロードリンクは
    googlevideo 直接（/download の 302 方式）になる。dlProxyBase は
    付けないためフロントは via=pc を付けず、バイト列が Render を
    通ることはない（帯域原則）。全部失敗したら None。

    v1.46 経路再設計：v1.45 で入れた videoinfo の先行並行取得は廃止し、
    直列に戻した（並列は bot認証と並列のみ、というユーザー方針）。
    経路1が成功したときだけメタデータ補完のために videoinfo を引く。"""
    deadline = time.monotonic() + _DLSTREAM_FALLBACK_BUDGET

    async def _within(coro, cap):
        remain = deadline - time.monotonic()
        if remain <= 0.2:
            coro.close()
            return None
        try:
            return await asyncio.wait_for(coro, timeout=min(cap, remain))
        except Exception:
            return None

    self_out = await _within(_fetch_self_innertube(video_id), _DLSTREAM_FALLBACK_BUDGET)
    if self_out and (self_out.get("formatStreams") or self_out.get("adaptiveFormats")):
        out = {
            "formatStreams": self_out.get("formatStreams") or [],
            "adaptiveFormats": self_out.get("adaptiveFormats") or [],
            "_source": self_out.get("_source") or "innertube-self",
            "title": self_out.get("title") or "",
            "author": "",
            "viewCount": 0,
            "publishedText": "",
            "videoThumbnails": [],
            "storyboards": [],
        }
        # メタデータだけ videoinfo（KV キャッシュ）で補う。形式一覧は
        # player 側の新しい署名 URL を優先するため取り込まない。
        info = await _within(_fetch_worker_videoinfo(video_id), 3.0)
        if info:
            out["title"] = info.get("title") or out["title"]
            out["author"] = info.get("author") or ""
            try:
                out["viewCount"] = int(info.get("viewCount") or 0)
            except Exception:
                out["viewCount"] = 0
            out["publishedText"] = info.get("publishedText") or ""
            out["videoThumbnails"] = info.get("videoThumbnails") or []
            out["storyboards"] = info.get("storyboards") or []
            # v1.50: player 側に統合形式（音声+動画セット）が無いときは、
            # videoinfo（Invidious 互換）の formatStreams で補う。取得元に
            # よっては adaptive（映像のみ／音声のみ）しか返らず、統合形式が
            # ダウンロードページに出てこなかった。統合形式があるときは
            # 従来通り player 側の新しい署名 URL を優先し、混ぜない。
            if not out["formatStreams"]:
                info_fs = [f for f in (info.get("formatStreams") or []) if (f or {}).get("url")]
                if info_fs:
                    out["formatStreams"] = info_fs
        return out
    info = await _within(_fetch_worker_videoinfo(video_id), 6.0)
    if info:
        fs = info.get("formatStreams") or []
        af = info.get("adaptiveFormats") or []
        if fs or af:
            try:
                view_count = int(info.get("viewCount") or 0)
            except Exception:
                view_count = 0
            return {
                "formatStreams": fs,
                "adaptiveFormats": af,
                "_source": "worker-videoinfo",
                "title": info.get("title") or "",
                "author": info.get("author") or "",
                "viewCount": view_count,
                "publishedText": info.get("publishedText") or "",
                "videoThumbnails": info.get("videoThumbnails") or [],
                "storyboards": info.get("storyboards") or [],
            }
    _alt = await _within(_fetch_alt_invidious(video_id), _ALT_TIMEOUT)
    alt_out, _used = _alt if _alt else (None, None)
    if alt_out and (alt_out.get("formatStreams") or alt_out.get("adaptiveFormats")):
        return {
            "formatStreams": alt_out.get("formatStreams") or [],
            "adaptiveFormats": alt_out.get("adaptiveFormats") or [],
            "_source": alt_out.get("_source") or "invidious-alt",
            "title": alt_out.get("title") or "",
            "author": "",
            "viewCount": 0,
            "publishedText": "",
            "videoThumbnails": [],
            "storyboards": [],
        }
    return None


# v1.50 高速安定化：dlstream の結果キャッシュと外部 companion の
# ネガティブキャッシュ。
# - 以前はダウンロードページを開くたびに companion 試行＋サーバー側
#   チェーンをフルで回していたため、同じ動画の再表示でも毎回待たされて
#   いた。制限適用前の結果を短時間（180秒）だけプロセス内にキャッシュ
#   する（署名 URL の有効期限・約6時間に対して十分短い）。画質・音質の
#   制限と権限ディレイは _dlstream_respond が毎回かけるため、キャッシュ
#   してもレベル制限は迂回されない。
# - 自宅PCは通常オフのため、外部 companion が全滅したら 60 秒間は
#   試行自体をスキップし、サーバー側経路から始める。
_DLSTREAM_CACHE: dict = {}
_DLSTREAM_TTL = 180
_DLSTREAM_CACHE_MAX = 200
_comp_ext_down_until = 0.0
_COMP_EXT_DOWN_SECONDS = 60


async def _dlstream_respond(out: dict, request: Request):
    """dlstream の共通の仕上げ：権限ディレイ＋形式制限をかけて返す。"""
    from routers.vip import _tier_of

    tier = await _tier_of(request)
    await _free_stream_delay(tier)
    return _limit_formats_for_role(out, tier, emergency=await is_emergency())


async def _dlstream_finish(out: dict, video_id: str, request: Request):
    """v2.69: バリエーションを足してからキャッシュし、応答する。
    キャッシュは制限前（全画質）で持つため、レベル制限は
    _dlstream_respond が毎回かける従来方式のまま。"""
    out = await _enrich_dlstream_variations(out, video_id)
    _cache_put_capped(_DLSTREAM_CACHE, video_id,
                      (time.time(), copy.deepcopy(out)), _DLSTREAM_CACHE_MAX)
    return await _dlstream_respond(out, request)


async def _dlstream_variations_only(video_id: str) -> dict | None:
    """v2.69: companionもサーバー側経路も全滅したときの最後の砦。
    ダウンロード用バリエーションだけでも形式一覧として返す。"""
    try:
        variations = await _fetch_dl_variations(video_id)
    except Exception:
        return None
    if not (variations.get("formatStreams")
            or variations.get("adaptiveFormats")):
        return None
    return {
        "formatStreams": variations.get("formatStreams") or [],
        "adaptiveFormats": variations.get("adaptiveFormats") or [],
        "_source": "dl-variations",
        "title": "", "author": "", "viewCount": 0,
        "publishedText": "", "videoThumbnails": [], "storyboards": [],
    }



# ── ダウンロード取得元の選択（v2.70） ───────────────────────────────
# owner要望「ダウンロードするときの取得元を選べるように」。再生側の
# 個別選択（v2.61/v2.62）と同じ取得元を、ダウンロード画面と視聴画面の
# ダウンロード欄でも選べる。auto は従来通り（companion→サーバー側
# フォールバック＋Cobaltバリエーション補完）。個別指定時はその取得元
# だけを使い、失敗したら自動へ逃がさず理由を返す（選んだ意味を守る）。
_DL_SOURCE_LABELS = {
    "cobalt": "Cobalt",
    "instance": "インスタンス",
    "freemake": "Freemake",
    "prince": "Prince",
    "acethinker": "Acethinker",
    "davidcyril": "DavidCyril",
    "prexzy": "Prexzy",
    "typetype": "TypeType",
    "piped": "Piped",
}


def _dl_source_of(request: Request) -> str:
    source = (request.query_params.get("source") or "auto").strip().lower()
    return source if source in _DL_SOURCE_LABELS else "auto"


async def _fetch_dl_source(video_id: str, source: str) -> dict | None:
    """指定取得元だけでダウンロード用形式一覧を取る。失敗時 None。"""
    if source == "cobalt":
        # Cobalt指定時は画質バリエーション＋MP3一式（v2.69）を返す。
        variations = await _fetch_dl_variations(video_id)
        if not (variations.get("formatStreams")
                or variations.get("adaptiveFormats")):
            return None
        out = copy.deepcopy(variations)
        out["_source"] = "cobalt"
        return out
    fetchers = {
        "instance": _fetch_via_instance,
        "freemake": _fetch_via_freemake,
        "prince": _fetch_via_prince,
        "acethinker": _fetch_via_acethinker,
        "davidcyril": _fetch_via_davidcyril,
        "prexzy": _fetch_via_prexzy,
        "typetype": _fetch_via_typetype,
        "piped": _fetch_via_piped,
    }
    fetch = fetchers.get(source)
    if fetch is None:
        return None
    out = await fetch(video_id, f"{video_id}|{source}",
                      time.monotonic() + 16.0)
    if not out or not (out.get("formatStreams")
                       or out.get("adaptiveFormats")):
        return None
    out = copy.deepcopy(out)
    label = _DL_SOURCE_LABELS[source]
    for key in ("formatStreams", "adaptiveFormats"):
        for fmt in out.get(key) or []:
            if isinstance(fmt, dict) and fmt.get("url"):
                fmt.setdefault("dlSource", label)
                fmt["dlDirect"] = True
    out["_source"] = source
    return out


async def _dl_source_out(video_id: str, source: str) -> dict | None:
    """個別指定の結果に、足りないメタ情報（タイトル等）を補う。"""
    out = await _fetch_dl_source(video_id, source)
    if out is None:
        return None
    if not out.get("title"):
        try:
            info = await asyncio.wait_for(
                _fetch_worker_videoinfo(video_id), timeout=4.0)
        except Exception:
            info = None
        if info:
            for key in ("title", "author", "viewCount", "publishedText",
                        "videoThumbnails", "storyboards"):
                if not out.get(key) and info.get(key):
                    out[key] = info[key]
    out.setdefault("title", "")
    out.setdefault("author", "")
    out.setdefault("viewCount", 0)
    out.setdefault("publishedText", "")
    out.setdefault("videoThumbnails", [])
    out.setdefault("storyboards", [])
    return out


@router.get("/api/dlstream/{video_id}")
async def _dlstream(video_id: str, request: Request):
    """Download-page data backed by the companion: stream formats plus the
    metadata the dl page renders (title/author/thumbnails). Used because the
    public Invidious pool cannot serve most videos anymore.
    v1.45: companion が全滅した場合はサーバー側フォールバック
    （_dlstream_server_fallback）で形式一覧を返す。"""
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    # v2.70: 取得元を個別指定されたら、その取得元だけで返す。
    source = _dl_source_of(request)
    if source != "auto":
        out = await _dl_source_out(video_id, source)
        if out is None:
            label = _DL_SOURCE_LABELS[source]
            return JSONResponse(
                {"error": f"取得元「{label}」では取得できませんでした。"
                          "別の取得元か自動をお試しください。"},
                status_code=502)
        return await _dlstream_respond(out, request)
    global _comp_ext_down_until
    now = time.time()
    hit = _DLSTREAM_CACHE.get(video_id)
    if hit and now - hit[0] < _DLSTREAM_TTL:
        return await _dlstream_respond(copy.deepcopy(hit[1]), request)
    data = None
    comp_error = None
    if _COMP_EXT_URLS:
        if now < _comp_ext_down_until:
            # v1.50: 直近で全滅が分かっている間は試行自体をスキップする。
            comp_error = "companion hosts unreachable"
        else:
            # v1.50: 自宅PCは通常オフのため、ダウンロードページでは
            # companion を短く見切る（ホストあたり失敗1回・最大10秒）。
            # 再生系（companionstream）の待ち時間は従来通り変えていない。
            data = await _comp_player_ext(
                video_id,
                deadline_s=10,
                max_fails=1,
                timeout=httpx.Timeout(connect=2.0, read=5.0, write=3.0, pool=2.0),
            )
            if data is None:
                comp_error = "companion hosts unreachable"
                _comp_ext_down_until = time.time() + _COMP_EXT_DOWN_SECONDS
    elif not await _comp_ensure():
        comp_error = "companion unavailable"
    else:
        data = await _comp_player(video_id, deadline_s=20)
        if not data:
            comp_error = "companion request failed"
    if data is None:
        # companion が全滅していても、サーバー側の取得経路で形式一覧を
        # 返せるうちは返す。全部だめなときだけ従来の 502 を返す。
        out = await _dlstream_server_fallback(video_id)
        if out is None:
            out = await _dlstream_variations_only(video_id)
        if out is None:
            return JSONResponse({"error": comp_error or "companion request failed"}, status_code=502)
        return await _dlstream_finish(out, video_id, request)
    ps = data.get("playabilityStatus") or {}
    if ps.get("status") not in ("OK", None):
        return JSONResponse({"error": f"not playable: {ps.get('reason') or ps.get('status')}"}, status_code=502)
    sd = data.get("streamingData") or {}
    out = _ny({"formats": sd.get("formats") or [], "adaptiveFormats": sd.get("adaptiveFormats") or []}, source="companion")
    if not out["formatStreams"] and not out["adaptiveFormats"]:
        # v1.45: companion が応答しても形式が空ならサーバー側も試す
        out = await _dlstream_server_fallback(video_id)
        if out is None:
            out = await _dlstream_variations_only(video_id)
        if out is None:
            return JSONResponse({"error": "no streams"}, status_code=502)
        return await _dlstream_finish(out, video_id, request)
    vd = data.get("videoDetails") or {}
    out["title"] = vd.get("title") or ""
    out["author"] = vd.get("author") or ""
    try:
        out["viewCount"] = int(vd.get("viewCount") or 0)
    except Exception:
        out["viewCount"] = 0
    out["publishedText"] = ""
    thumbs = []
    for t in (vd.get("thumbnail") or {}).get("thumbnails") or []:
        if t.get("url"):
            thumbs.append({"url": t["url"], "width": t.get("width") or 0, "height": t.get("height") or 0, "quality": ""})
    out["videoThumbnails"] = thumbs
    out["storyboards"] = []
    if _COMP_EXT_URL:
        # Media bytes are refused (403) when fetched from the server's
        # datacenter IP, so downloads of companion-sourced formats go
        # through the small proxy on the user's PC. It shares the Funnel
        # 443 listener under the /dl path (a separate :8443 listener was
        # blocked by the user's web filter).
        out["dlProxyBase"] = _COMP_EXT_URL
        out["dlToken"] = _COMP_EXT_SECRET
    return await _dlstream_finish(out, video_id, request)


# ── Transcript endpoints ──────────────────────────────────────────────────────

_YTA = _YTA_Class()


@router.get("/api/transcript-langs/{video_id}")
async def transcript_langs(video_id: str):
    if not _YDL_ID_RE.match(video_id or ""):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    try:
        loop = asyncio.get_event_loop()
        transcript_list = await asyncio.wait_for(loop.run_in_executor(None, lambda: list(_YTA.list(video_id))), timeout=10.0)
        if transcript_list:
            tracks = [
                {
                    "label": t.language,
                    "language_code": t.language_code,
                    "source": "yta",
                    "is_generated": getattr(t, "is_generated", False),
                    "is_translatable": getattr(t, "is_translatable", False),
                }
                for t in transcript_list
            ]
            return _meta_json(tracks, bool(tracks))
    except Exception:
        pass

    try:
        result = await proxy_parallel("captions", f"/api/v1/captions/{video_id}", budget=10.0)
        data = result.get("data", {})
        captions = data.get("captions", []) if isinstance(data, dict) else (data if isinstance(data, list) else [])
        if captions:
            return JSONResponse([
                {
                    "label": c.get("label") or c.get("languageCode") or c.get("language_code") or "?",
                    "language_code": c.get("languageCode") or c.get("language_code") or "",
                    "source": "invidious",
                    "is_generated": c.get("isGenerated", False),
                    "is_translatable": False,
                }
                for c in captions
            ], headers=_META_PUBLIC_CACHE)
    except Exception:
        pass

    return JSONResponse({"error": "no tracks found", "tracks": []}, status_code=502)


@router.get("/api/transcript-data/{video_id}")
async def transcript_data(video_id: str, lang: str = "en", source: str = "auto"):
    if not _YDL_ID_RE.match(video_id or ""):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    if source != "invidious":
        try:
            loop = asyncio.get_event_loop()
            def _fetch():
                fetched = _YTA.fetch(video_id, languages=[lang])
                return [{"text": s.text, "start": s.start, "duration": s.duration} for s in fetched]
            lines = await asyncio.wait_for(loop.run_in_executor(None, _fetch), timeout=10.0)
            if lines:
                return _meta_json(lines, bool(lines))
        except Exception:
            pass

    try:
        result = await proxy_parallel("transcripts", f"/api/v1/transcripts/{video_id}?lang={quote(lang)}", budget=10.0)
        data = result.get("data", [])
        if isinstance(data, list):
            lines = data
        elif isinstance(data, dict):
            lines = data.get("transcript", data.get("captions", []))
        else:
            lines = []
        if lines:
            return _meta_json(lines, bool(lines))
    except Exception:
        pass

    return JSONResponse({"error": "no transcript found"}, status_code=502)


@router.get("/api/transcript-translate/{video_id}")
async def transcript_translate(video_id: str, lang: str = "en", target: str = "ja"):
    if not _YDL_ID_RE.match(video_id or ""):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    try:
        loop = asyncio.get_event_loop()
        def _fetch():
            tl = _YTA.list(video_id)
            tr = tl.find_transcript([lang])
            translated = tr.translate(target)
            fetched = translated.fetch()
            return [{"text": s.text, "start": s.start, "duration": s.duration} for s in fetched]
        lines = await asyncio.wait_for(loop.run_in_executor(None, _fetch), timeout=10.0)
        return _meta_json(lines, bool(lines))
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)


async def _fetch_worker_videoinfo(video_id: str) -> dict | None:
    """Worker API から動画情報を取得する。失敗時は None を返す。
    v1.64 修正：従来は存在しない `/api/v1/videos/:id` を呼んでいたため
    常に 404 で None になっていた（Worker にそのルートは無い）。
    実際に動く `/api/cache/videoinfo/:id`（KV キャッシュ・Invidious 互換形）
    を使うように直す。返すのは Invidious 互換の辞書そのまま。
    2026-12-11 修正：向き先を WORKER_API_BASE_URL（ねむの Worker）から
    abe Worker に変更。`/api/cache/videoinfo/:id` は abe Worker にしか
    存在せず、ねむ側では汎用 JSON が返り title が無いため常に None に
    なってフォールバックが死んでいた。ベース URL は search.py の
    _self_worker_base_url と同じ解決（VIP_WORKER_URL、未設定時は
    abe Worker が既定）を使う。"""
    base = os.environ.get("VIP_WORKER_URL", "").strip().rstrip("/") or "https://abe.abehiroshi-cheap.workers.dev"
    try:
        # v1.45 高速化：共有クライアントを使う（理由は _fetch_via_worker と同じ）。
        cl = await get_client()
        r = await cl.get(f"{base}/api/cache/videoinfo/{video_id}", timeout=httpx.Timeout(12.0))
        r.raise_for_status()
        data = r.json()
        if isinstance(data, dict) and not data.get("error") and data.get("title"):
            return data
    except Exception:
        pass
    return None


# ── SponsorBlock 区間取得 (v2.03) ────────────────────────────────────────────
# 区間データは SponsorBlock (https://sponsor.ajay.app) の公開APIから取得する
# （データは CC BY-NC-SA 4.0、About と再生設定に帰属表示）。
# 動画IDそのものは送らず SHA256 の先頭4文字で照会し、該当動画の区間だけを
# 返す（プライバシー＋帯域対策）。上流が落ちても空区間を返して再生を
# 止めない（fail-open）。結果はメモリキャッシュ＋single-flight で共有する。
_SB_CATEGORIES = ("sponsor", "selfpromo", "interaction", "intro", "outro",
                  "preview", "music_offtopic", "filler", "poi_highlight")
_SB_ACTION_TYPES = ("skip", "mute", "full", "poi")
_SB_QUERY = (
    "categories=" + quote('["sponsor","selfpromo","interaction","intro",'
                           '"outro","preview","music_offtopic","filler",'
                           '"poi_highlight"]')
    + "&actionTypes=" + quote('["skip","mute","full","poi"]')
)
_SB_CACHE: dict = {}       # video_id -> (expires_at, segments)
_SB_INFLIGHT: dict = {}    # video_id -> asyncio.Task
_SB_TTL = 6 * 3600         # 区間あり
_SB_TTL_EMPTY = 1800       # 区間なし（新規投稿を拾えるよう短め）
_SB_TTL_ERROR = 120        # 上流エラー時のネガティブキャッシュ
_SB_CACHE_MAX = 500
_SB_MAX_SEGMENTS = 100


def _sb_normalize(payload, video_id: str) -> list:
    """SponsorBlock のハッシュ照会応答から対象動画の区間だけを正規化する。
    上流の応答を信用せず、カテゴリ・時刻・件数をすべて検証する。"""
    if not isinstance(payload, list):
        return []
    entry = None
    for item in payload:
        if isinstance(item, dict) and item.get("videoID") == video_id:
            entry = item
            break
    if not entry or not isinstance(entry.get("segments"), list):
        return []
    out = []
    for seg in entry["segments"]:
        if not isinstance(seg, dict):
            continue
        category = seg.get("category")
        action = seg.get("actionType") or "skip"
        span = seg.get("segment")
        if category not in _SB_CATEGORIES or action not in _SB_ACTION_TYPES:
            continue
        if not (isinstance(span, list) and len(span) == 2):
            continue
        start, end = span
        if isinstance(start, bool) or isinstance(end, bool):
            continue
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            continue
        start, end = float(start), float(end)
        # poi（ハイライト地点）は start == end の点区間を許す
        if start < 0 or end > 86400 or end < start:
            continue
        if action in ("skip", "mute") and end <= start:
            continue
        uuid = seg.get("UUID")
        out.append({
            "start": round(start, 3),
            "end": round(end, 3),
            "category": category,
            "actionType": action,
            "uuid": uuid[:128] if isinstance(uuid, str) else "",
        })
    out.sort(key=lambda s: (s["start"], s["end"]))
    return out[:_SB_MAX_SEGMENTS]


async def _sb_fetch_and_store(video_id: str) -> list:
    segments: list = []
    ttl = _SB_TTL_ERROR
    # v2.32: 別Renderアカウントの補助APIを第一候補にし、失敗・遅延時は
    # 従来のローカル取得へ落とす。応答は形を再検証してから使う。
    aux = await fetch_aux(f"/internal/aux/sponsorblock/{video_id}")
    if aux is not None and isinstance(aux.get("segments"), list):
        wrapped = [{"videoID": video_id, "segments": [
            {"category": seg.get("category"),
             "actionType": seg.get("actionType"),
             "segment": [seg.get("start"), seg.get("end")],
             "UUID": seg.get("uuid")}
            for seg in aux["segments"][:_SB_MAX_SEGMENTS]
            if isinstance(seg, dict)]}]
        segments = _sb_normalize(wrapped, video_id)
        ttl = _SB_TTL if segments else _SB_TTL_EMPTY
        if len(_SB_CACHE) >= _SB_CACHE_MAX:
            now = time.time()
            for k in [k for k, (exp, _s) in _SB_CACHE.items() if exp <= now]:
                _SB_CACHE.pop(k, None)
            while len(_SB_CACHE) >= _SB_CACHE_MAX:
                _SB_CACHE.pop(min(_SB_CACHE, key=lambda k: _SB_CACHE[k][0]),
                              None)
        _SB_CACHE[video_id] = (time.time() + ttl, segments)
        return segments
    try:
        prefix = _hl.sha256(video_id.encode()).hexdigest()[:4]
        client = await get_client()
        r = await client.get(
            f"https://sponsor.ajay.app/api/skipSegments/{prefix}?{_SB_QUERY}",
            timeout=httpx.Timeout(connect=3.0, read=5.0, write=3.0, pool=3.0),
            headers={"User-Agent": "abehiroshi-cheap (SponsorBlock client)"},
        )
        if r.status_code == 404:
            ttl = _SB_TTL_EMPTY  # 区間なしは正常応答
        else:
            r.raise_for_status()
            segments = _sb_normalize(r.json(), video_id)
            ttl = _SB_TTL if segments else _SB_TTL_EMPTY
    except Exception:
        segments = []
        ttl = _SB_TTL_ERROR
    if len(_SB_CACHE) >= _SB_CACHE_MAX:
        now = time.time()
        for k in [k for k, (exp, _s) in _SB_CACHE.items() if exp <= now]:
            _SB_CACHE.pop(k, None)
        while len(_SB_CACHE) >= _SB_CACHE_MAX:
            _SB_CACHE.pop(min(_SB_CACHE, key=lambda k: _SB_CACHE[k][0]), None)
    _SB_CACHE[video_id] = (time.time() + ttl, segments)
    return segments


@router.get("/api/sponsorblock/{video_id}")
async def sponsorblock_segments(video_id: str):
    if not _YDL_ID_RE.match(video_id or ""):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    cached = _SB_CACHE.get(video_id)
    if cached and cached[0] > time.time():
        return _meta_json({"videoId": video_id, "segments": cached[1]}, bool(cached[1]))
    task = _SB_INFLIGHT.get(video_id)
    if task is None or task.done():
        task = asyncio.ensure_future(_sb_fetch_and_store(video_id))
        _SB_INFLIGHT[video_id] = task
    try:
        segments = await asyncio.shield(task)
    except Exception:
        segments = []
    finally:
        if task.done() and _SB_INFLIGHT.get(video_id) is task:
            _SB_INFLIGHT.pop(video_id, None)
    return _meta_json({"videoId": video_id, "segments": segments}, bool(segments))


# ── Return YouTube Dislike 低評価数 (v2.11) ────────────────────────────────
# 推定低評価数は Return YouTube Dislike (https://returnyoutubedislike.com)
# の公開APIから取得する（再生設定とAboutに帰属表示）。上流が落ちても
# available:false を返して再生・表示を止めない（fail-open）。
# メモリキャッシュ＋single-flight で上流への問い合わせを共有する。
_RYD_CACHE: dict = {}
_RYD_INFLIGHT: dict = {}
_RYD_TTL = 6 * 3600
_RYD_TTL_ERROR = 120
_RYD_CACHE_MAX = 500


def _ryd_normalize(payload) -> dict | None:
    """上流応答を検証して正規化する。壊れた値は None（表示しない）。"""
    if not isinstance(payload, dict):
        return None
    out = {}
    for key in ("likes", "dislikes", "viewCount"):
        v = payload.get(key)
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            return None
        v = int(v)
        if v < 0 or v > 10**13:
            return None
        out[key] = v
    rating = payload.get("rating")
    out["rating"] = (round(float(rating), 3)
                     if isinstance(rating, (int, float))
                     and not isinstance(rating, bool)
                     and 0 <= float(rating) <= 5 else None)
    return out


async def _ryd_fetch_and_store(video_id: str) -> dict | None:
    result = None
    ttl = _RYD_TTL_ERROR
    aux = await fetch_aux(f"/internal/aux/ryd/{video_id}")
    if aux is not None and aux.get("available") is True:
        result = _ryd_normalize(aux)
        if result:
            if len(_RYD_CACHE) >= _RYD_CACHE_MAX:
                now = time.time()
                for k in [k for k, (exp, _v) in _RYD_CACHE.items()
                          if exp <= now]:
                    _RYD_CACHE.pop(k, None)
                while len(_RYD_CACHE) >= _RYD_CACHE_MAX:
                    _RYD_CACHE.pop(
                        min(_RYD_CACHE, key=lambda k: _RYD_CACHE[k][0]), None)
            _RYD_CACHE[video_id] = (time.time() + _RYD_TTL, result)
            return result
        result = None
    try:
        client = await get_client()
        r = await client.get(
            "https://returnyoutubedislikeapi.com/votes",
            params={"videoId": video_id},
            timeout=httpx.Timeout(connect=3.0, read=5.0, write=3.0, pool=3.0),
            headers={"User-Agent": "abehiroshi-cheap (Return YouTube Dislike client)"},
        )
        r.raise_for_status()
        result = _ryd_normalize(r.json())
        ttl = _RYD_TTL if result else _RYD_TTL_ERROR
    except Exception:
        result = None
    if len(_RYD_CACHE) >= _RYD_CACHE_MAX:
        now = time.time()
        for k in [k for k, (exp, _v) in _RYD_CACHE.items() if exp <= now]:
            _RYD_CACHE.pop(k, None)
        while len(_RYD_CACHE) >= _RYD_CACHE_MAX:
            _RYD_CACHE.pop(min(_RYD_CACHE, key=lambda k: _RYD_CACHE[k][0]), None)
    _RYD_CACHE[video_id] = (time.time() + ttl, result)
    return result


@router.get("/api/ryd/{video_id}")
async def ryd_votes(video_id: str):
    if not _YDL_ID_RE.match(video_id or ""):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    cached = _RYD_CACHE.get(video_id)
    if cached and cached[0] > time.time():
        result = cached[1]
    else:
        task = _RYD_INFLIGHT.get(video_id)
        if task is None or task.done():
            task = asyncio.ensure_future(_ryd_fetch_and_store(video_id))
            _RYD_INFLIGHT[video_id] = task
        try:
            result = await asyncio.shield(task)
        except Exception:
            result = None
        finally:
            if task.done() and _RYD_INFLIGHT.get(video_id) is task:
                _RYD_INFLIGHT.pop(video_id, None)
    if not result:
        return _meta_json({"videoId": video_id, "available": False}, False)
    return _meta_json({"videoId": video_id, "available": True, **result}, True)



# ── DeArrow タイトル案 (v2.12) ─────────────────────────────────────────────
# タイトル案は DeArrow (https://dearrow.ajay.app、SponsorBlock と同じ運営)
# の公開APIから取得する（データは CC BY-NC-SA 4.0、About と再生設定に
# 帰属表示）。動画IDそのものは送らず SHA256 先頭4文字で照会する。
# 上流が落ちても available:false を返して元のタイトル表示を止めない。
_DEARROW_CACHE: dict = {}
_DEARROW_INFLIGHT: dict = {}
_DEARROW_TTL = 6 * 3600
_DEARROW_TTL_EMPTY = 1800
_DEARROW_TTL_ERROR = 120
_DEARROW_CACHE_MAX = 500


def _dearrow_pick(items, key):
    """候補から採用する1件を選ぶ。locked（確定）を最優先し、無ければ
    票数が元の候補より多く、かつ2票以上のものだけ採用する（荒らし・
    1票だけの案でタイトルを差し替えない）。"""
    if not isinstance(items, list):
        return None
    cands, original_votes = [], 0
    for it in items[:50]:
        if not isinstance(it, dict):
            continue
        votes = it.get("votes")
        if isinstance(votes, bool) or not isinstance(votes, (int, float)):
            continue
        votes = int(votes)
        if it.get("original"):
            original_votes = max(original_votes, votes)
            continue
        value = it.get(key)
        if key == "title":
            if not isinstance(value, str) or not value.strip() or len(value) > 300:
                continue
            value = value.strip()
        else:  # timestamp
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                continue
            value = float(value)
            if value < 0 or value > 86400:
                continue
        cands.append((bool(it.get("locked")), votes, value))
    if not cands:
        return None
    locked = [c for c in cands if c[0]]
    if locked:
        return max(locked, key=lambda c: c[1])[2]
    best = max(cands, key=lambda c: c[1])
    if best[1] >= 2 and best[1] > original_votes:
        return best[2]
    return None


def _dearrow_normalize(payload, video_id: str) -> dict | None:
    """ハッシュ照会応答（videoID をキーにした辞書）から対象動画分だけ
    正規化する。案が無ければ None（元のタイトル表示）。"""
    if not isinstance(payload, dict):
        return None
    entry = payload.get(video_id)
    if not isinstance(entry, dict):
        return None
    title = _dearrow_pick(entry.get("titles"), "title")
    thumb_time = _dearrow_pick(entry.get("thumbnails"), "timestamp")
    if title is None and thumb_time is None:
        return None
    return {"title": title, "thumbnailTime": thumb_time}


async def _dearrow_fetch_and_store(video_id: str) -> dict | None:
    result = None
    ttl = _DEARROW_TTL_ERROR
    aux = await fetch_aux(f"/internal/aux/dearrow/{video_id}")
    if aux is not None and aux.get("available") in (True, False):
        if aux["available"] is True:
            title = aux.get("title")
            thumb = aux.get("thumbnailTime")
            if title is not None and not (
                    isinstance(title, str) and title.strip()
                    and len(title) <= 300):
                title = None
            if thumb is not None and (
                    isinstance(thumb, bool)
                    or not isinstance(thumb, (int, float))
                    or not 0 <= float(thumb) <= 86400):
                thumb = None
            if title is not None or thumb is not None:
                result = {"title": title.strip() if title else None,
                          "thumbnailTime": thumb}
                ttl = _DEARROW_TTL
            else:
                aux = None  # 形が壊れているのでローカル取得へ落とす
        else:
            result = None
            ttl = _DEARROW_TTL_EMPTY
        if aux is not None:
            if len(_DEARROW_CACHE) >= _DEARROW_CACHE_MAX:
                now = time.time()
                for k in [k for k, (exp, _v) in _DEARROW_CACHE.items()
                          if exp <= now]:
                    _DEARROW_CACHE.pop(k, None)
                while len(_DEARROW_CACHE) >= _DEARROW_CACHE_MAX:
                    _DEARROW_CACHE.pop(
                        min(_DEARROW_CACHE,
                            key=lambda k: _DEARROW_CACHE[k][0]), None)
            _DEARROW_CACHE[video_id] = (time.time() + ttl, result)
            return result
    try:
        prefix = _hl.sha256(video_id.encode()).hexdigest()[:4]
        client = await get_client()
        r = await client.get(
            f"https://sponsor.ajay.app/api/branding/{prefix}",
            timeout=httpx.Timeout(connect=3.0, read=5.0, write=3.0, pool=3.0),
            headers={"User-Agent": "abehiroshi-cheap (DeArrow client)"},
        )
        if r.status_code == 404:
            ttl = _DEARROW_TTL_EMPTY
        else:
            r.raise_for_status()
            result = _dearrow_normalize(r.json(), video_id)
            ttl = _DEARROW_TTL if result else _DEARROW_TTL_EMPTY
    except Exception:
        result = None
        ttl = _DEARROW_TTL_ERROR
    if len(_DEARROW_CACHE) >= _DEARROW_CACHE_MAX:
        now = time.time()
        for k in [k for k, (exp, _v) in _DEARROW_CACHE.items() if exp <= now]:
            _DEARROW_CACHE.pop(k, None)
        while len(_DEARROW_CACHE) >= _DEARROW_CACHE_MAX:
            _DEARROW_CACHE.pop(min(_DEARROW_CACHE, key=lambda k: _DEARROW_CACHE[k][0]), None)
    _DEARROW_CACHE[video_id] = (time.time() + ttl, result)
    return result


@router.get("/api/dearrow/{video_id}")
async def dearrow_branding(video_id: str):
    if not _YDL_ID_RE.match(video_id or ""):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    cached = _DEARROW_CACHE.get(video_id)
    if cached and cached[0] > time.time():
        result = cached[1]
    else:
        task = _DEARROW_INFLIGHT.get(video_id)
        if task is None or task.done():
            task = asyncio.ensure_future(_dearrow_fetch_and_store(video_id))
            _DEARROW_INFLIGHT[video_id] = task
        try:
            result = await asyncio.shield(task)
        except Exception:
            result = None
        finally:
            if task.done() and _DEARROW_INFLIGHT.get(video_id) is task:
                _DEARROW_INFLIGHT.pop(video_id, None)
    if not result:
        return _meta_json({"videoId": video_id, "available": False}, False)
    return _meta_json({"videoId": video_id, "available": True, **result}, True)


_VIDEOINFO_CACHE: dict = {}
# v1.94: videoinfo 全体の待ち予算。フロントの取得上限は20秒、Worker の
# オリジン取得（KV補充）の上限は10秒で、従来は Invidious レジストリ候補を
# 直列に踏み続けて本番実測19.2秒かかり、両方の上限に当たって
# 「動画情報の取得に失敗」になっていた。各段に予算を切って合計を
# 10秒未満に収める（5 + 2.5 + プレイヤー実測約0.5秒）。
_VIDEOINFO_INVIDIOUS_BUDGET = 5.0
_VIDEOINFO_WORKER_BUDGET = 2.5
# 全体デッドライン9秒（Worker のオリジン取得上限10秒・フロント20秒の
# 両方に収める）。各段の予算は残り時間で頭打ちにするため、段が
# 積み重なっても全体は9秒を超えない。
_VIDEOINFO_BUDGET = 9.0
_VIDEOINFO_TTL = 600  # v1.4: 180秒→600秒に延長し、同じ動画の再取得を減らす（帯域削減）
# v1.95: タイトルだけの薄いメタデータ（旧形式キャッシュ等）を長く固定しない。
_VIDEOINFO_THIN_TTL = 60
_VIDEOINFO_MAX = 300
_videoinfo_inflight: dict = {}


def _public_videoinfo(data):
    """videoinfo の公開応答からストリームURL一覧を除く。
    このエンドポイントはレベル判定なし・public キャッシュつきのため、
    formatStreams / adaptiveFormats をそのまま返すと一般ユーザーでも
    上限超え画質・音質のURLが取れてしまう。フロントはメタデータ
    用途でしか使っていない。内部キャッシュ（ダウンロード等の
    サーバー内利用）は従来どおり全量を保持する。"""
    if not isinstance(data, dict):
        return data
    if "formatStreams" not in data and "adaptiveFormats" not in data:
        return data
    out = dict(data)
    out.pop("formatStreams", None)
    out.pop("adaptiveFormats", None)
    return out


# v1.82: 公開化に伴う Render 帯域保護。キャッシュヒットは安いので数えず、
# 未認証のミス（＝Invidious 取得を起こす）だけ IP 単位 100回/60秒に制限する。
# ログイン済みは対象外（学校NATの共有IPで正規利用を巻き込まないため）。
_VIDEOINFO_RATE: dict = {}
_VIDEOINFO_RATE_MAX = 100
_VIDEOINFO_RATE_WINDOW = 60


def _videoinfo_rate_limited(ip: str, now: float | None = None) -> bool:
    now = time.time() if now is None else now
    first_at, count = _VIDEOINFO_RATE.get(ip, (now, 0))
    if now - first_at >= _VIDEOINFO_RATE_WINDOW:
        first_at, count = now, 0
    count += 1
    if len(_VIDEOINFO_RATE) > 10000:
        for k in [k for k, (t, _c) in _VIDEOINFO_RATE.items()
                  if now - t >= _VIDEOINFO_RATE_WINDOW]:
            _VIDEOINFO_RATE.pop(k, None)
    _VIDEOINFO_RATE[ip] = (first_at, count)
    return count > _VIDEOINFO_RATE_MAX


def _is_thin_videoinfo(data) -> bool:
    """タイトルはあるが作者・尺がどちらも無い薄いメタデータか。
    v1.95: 旧形式のプレイヤーキャッシュ（title のみ）が残っている間、
    それを通常TTL・共有キャッシュ1時間で固定すると、作者・尺・再生数が
    空の表示が長く続く。薄い結果は短いTTLでだけ保持する。"""
    if not isinstance(data, dict) or not data.get("title"):
        return False
    try:
        length = int(data.get("lengthSeconds") or 0)
    except Exception:
        length = 0
    return not data.get("author") and length <= 0


def _is_empty_videoinfo(data) -> bool:
    """タイトルすら無い空メタデータか。

    従来は _is_thin_videoinfo が「タイトル無し」を薄い扱いにせず、
    {} や {title: ""} が通常TTL600秒＋共有キャッシュ1時間で
    固定されていた。空結果は成功として返さず、補完→失敗なら502。"""
    return not isinstance(data, dict) or not data.get("title")


async def _fetch_player_metadata(video_id: str) -> dict | None:
    """v1.92 緊急修理: Invidious が全滅しても動画メタデータを返すための
    最終フォールバック。自作プレイヤーAPI（Cloudflare → Vercel）の
    videoDetails から Invidious 互換のメタデータだけを組み立てる。
    ストリームURLは含めない（公開メタデータのため）。Worker の
    キャッシュ補充（x-abe-origin: worker）から呼ばれても、ここは
    キャッシュ経路ではなくプレイヤーAPI直叩きなので循環しない。"""
    bases = []
    try:
        from routers.vip import WORKER_BASE_URL

        bases.append(WORKER_BASE_URL)
    except Exception:
        pass
    vercel_base = os.environ.get("VERCEL_API_BASE_URL", "").strip().rstrip("/")
    if vercel_base:
        bases.append(vercel_base)
    cl = await get_client()

    async def _one(base):
        # v2.01: 経路を直列に踏むと最悪6+6秒積み上がり videoinfo 全体が
        # 12秒級になっていたため並列に聞く（充実した結果を優先して返す）。
        try:
            r = await cl.get(f"{base}/api/yt/player/{video_id}", timeout=httpx.Timeout(6.0))
            if r.status_code != 200:
                return None
            vd = (r.json().get("videoDetails") or {})
            if not vd.get("title"):
                return None
            thumbs = [
                {"quality": "", "url": t.get("url"), "width": t.get("width") or 0,
                 "height": t.get("height") or 0}
                for t in ((vd.get("thumbnail") or {}).get("thumbnails") or [])
                if t.get("url")
            ] or [{"quality": "high",
                   "url": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
                   "width": 480, "height": 360}]
            def _int(v):
                try:
                    return int(v or 0)
                except Exception:
                    return 0
            return {
                "type": "video",
                "title": vd.get("title") or "",
                "videoId": video_id,
                "author": vd.get("author") or "",
                "authorId": vd.get("channelId") or "",
                "viewCount": _int(vd.get("viewCount")),
                "lengthSeconds": _int(vd.get("lengthSeconds")),
                "publishedText": "",
                "description": vd.get("shortDescription") or "",
                "videoThumbnails": thumbs,
                "recommendedVideos": [],
                "_source": "player-metadata",
            }
        except Exception:
            return None

    results = await asyncio.gather(*[_one(b) for b in bases]) if bases else []
    for meta in results:
        if meta is not None and not _is_thin_videoinfo(meta):
            return meta
    for meta in results:
        if meta is not None:
            return meta
    return None


@router.get("/api/videoinfo/{video_id}")
async def api_video_info(video_id: str, request: Request = None, nocache: bool = False):
    if not _YDL_ID_RE.match(video_id or ""):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    deadline = time.monotonic() + _VIDEOINFO_BUDGET

    def _remain() -> float:
        return deadline - time.monotonic()

    now = time.time()
    if not nocache:
        cached = _VIDEOINFO_CACHE.get(video_id)
        if cached and _is_empty_videoinfo(cached.get("data")):
            _VIDEOINFO_CACHE.pop(video_id, None)
            cached = None
        if cached and now - cached["time"] < cached.get("ttl", _VIDEOINFO_TTL):
            return JSONResponse(
                _public_videoinfo(cached["data"]),
                headers={"Cache-Control": (
                    "public, max-age=60, s-maxage=60"
                    if _is_thin_videoinfo(cached["data"])
                    else "public, max-age=300, s-maxage=3600")})

        if video_id in _videoinfo_inflight:
            fut = _videoinfo_inflight[video_id]
            try:
                data = await asyncio.wait_for(
                    asyncio.shield(fut), timeout=max(0.1, _remain()))
                if not _is_empty_videoinfo(data):
                    return JSONResponse(
                        _public_videoinfo(data),
                        headers={"Cache-Control": (
                            "public, max-age=60, s-maxage=60"
                            if _is_thin_videoinfo(data)
                            else "public, max-age=300, s-maxage=3600")})
            except asyncio.TimeoutError:
                # 所有者は9秒予算で必ず終わる。ここで二重取得せず、
                # 次回（キャッシュが温まった状態）に回す。
                return JSONResponse(
                    {"error": "動画情報の取得に失敗しました"}, status_code=502)
            except Exception:
                pass

    # 未認証ミスのレート制限（Worker 経由の補充もここを通る）。
    if request is not None and core.parse_session_cookie(
            request.cookies.get("choco_auth")) is None:
        if _videoinfo_rate_limited(core.client_ip_from(request)):
            return JSONResponse({"error": "rate_limited"}, status_code=429,
                                headers={"Retry-After": "60"})

    loop = asyncio.get_event_loop()
    fut: asyncio.Future = loop.create_future()
    if not nocache:
        _videoinfo_inflight[video_id] = fut

    try:
        async def _inv() -> dict | None:
            try:
                # v1.94: 動画情報は動作確認済みインスタンスだけを試す。
                # レジストリ候補（403・無応答が多い）を直列に踏むと
                # 予算を食い潰し、速いプレイヤーメタデータ（実測約0.5秒）
                # へ辿り着く前にフロント/Worker の上限に当たっていた。
                # 検索等の探索系は従来どおりレジストリ全体を使う。
                result = await asyncio.wait_for(
                    proxy_parallel(
                        "video",
                        f"/api/v1/videos/{video_id}",
                        override_instances=list(core.FALLBACK_INSTANCES),
                    ),
                    timeout=max(0.1, min(_VIDEOINFO_INVIDIOUS_BUDGET, _remain())),
                )
                return result["data"]
            except Exception:
                return None

        # v1.46 経路再設計：Piped を削除し、Invidious との並列レースも
        # 廃止。Invidious（proxy_parallel は内部で自動切替）→ 失敗したら
        # Worker API、の直列フェイルオーバーにした。
        result = await _inv()

        if result is None and not (request is not None and request.headers.get("x-abe-origin") == "worker"):
            # Invidious が失敗した場合のみ Worker API を試す。
            # v1.82: Worker からの補充取得では Worker へ戻さない
            # （Worker→Render→Worker の循環で10秒級の待ち合いになるため）。
            # v1.94: KVヒットなら即返る。ミス時は Worker が Render へ
            # オリジン取得しに来るため長引くので、予算で切って
            # プレイヤーメタデータへ進む。
            try:
                result = await asyncio.wait_for(
                    _fetch_worker_videoinfo(video_id),
                    timeout=max(0.1, min(_VIDEOINFO_WORKER_BUDGET, _remain())),
                )
            except Exception:
                result = None

        if (result is None or (isinstance(result, dict) and result.get("error"))
                or _is_thin_videoinfo(result) or _is_empty_videoinfo(result)):
            # v1.92 緊急修理: Invidious 全滅時でもメタデータを返す。
            # Worker 補充経由でもプレイヤーAPI直叩きは循環しない。
            # v1.96: Worker KV に残った薄い結果（タイトルのみ、24時間
            # 新鮮扱い）でもここで補完を試し、充実した結果が取れたら
            # そちらを返す。補完も薄ければ元の結果のまま短TTLで返す。
            # v1.97: 薄い結果が手元にある場合は補完待ちで全体を遅くしない
            # （本番実測9.3秒。Workerオリジン取得上限10秒に当たる）。
            # 結果が何も無いときだけ従来どおり最後まで待つ。
            if _is_thin_videoinfo(result):
                _meta_cap = 3.0
            else:
                _meta_cap = _VIDEOINFO_BUDGET
            try:
                meta = await asyncio.wait_for(
                    _fetch_player_metadata(video_id),
                    timeout=max(0.1, min(_meta_cap, _remain())))
            except Exception:
                meta = None
            if meta is not None and (not _is_thin_videoinfo(meta)
                                     or _is_thin_videoinfo(result)
                                     or result is None
                                     or _is_empty_videoinfo(result)
                                     or (isinstance(result, dict)
                                         and result.get("error"))):
                if not _is_thin_videoinfo(meta) or result is None or (
                        _is_empty_videoinfo(result)) or (
                        isinstance(result, dict) and result.get("error")):
                    result = meta
                elif meta.get("videoThumbnails") and not (
                        isinstance(result, dict)
                        and result.get("videoThumbnails")):
                    result = meta

        if result is not None:
            is_error = (isinstance(result, dict) and result.get("error")) \
                or _is_empty_videoinfo(result)
            if is_error:
                # B8修正: Invidious が返したエラーボディを HTTP 200 で
                # 返さない。502 にして待機中のリクエストにも例外を伝える
                # （待機側は再取得へフォールバックする）。
                if not fut.done():
                    fut.set_exception(Exception(str(
                        result.get("error") if isinstance(result, dict)
                        else "empty videoinfo")))
                    # 「Future exception was never retrieved」警告を防ぐため取得済みとマーク
                    try:
                        fut.exception()
                    except Exception:
                        pass
                return JSONResponse(
                    {"error": (result.get("error") if isinstance(result, dict)
                               else None) or "動画情報の取得に失敗しました"},
                    status_code=502,
                )
            if len(_VIDEOINFO_CACHE) >= _VIDEOINFO_MAX:
                oldest = min(_VIDEOINFO_CACHE, key=lambda k: _VIDEOINFO_CACHE[k]["time"])
                _VIDEOINFO_CACHE.pop(oldest, None)
            thin = _is_thin_videoinfo(result)
            _VIDEOINFO_CACHE[video_id] = {
                "data": result, "time": time.time(),
                "ttl": _VIDEOINFO_THIN_TTL if thin else _VIDEOINFO_TTL,
            }
            if not fut.done():
                fut.set_result(result)
            # v1.55: 動画メタデータは public, max-age=300, s-maxage=3600
            # （ユーザー指示の検索・動画メタデータ・サムネイル共通ルール）。
            # 権限で中身が変わらないため public でよい。
            # v1.95: 薄いメタデータだけは共有キャッシュにも長く残さない。
            cache_control = ("public, max-age=60, s-maxage=60" if thin
                             else "public, max-age=300, s-maxage=3600")
            return JSONResponse(_public_videoinfo(result),
                                headers={"Cache-Control": cache_control})

        if not fut.done():
            fut.set_exception(Exception("fetch failed"))
            # 「Future exception was never retrieved」警告を防ぐため取得済みとマーク
            try:
                fut.exception()
            except Exception:
                pass
        return JSONResponse({"error": "動画情報の取得に失敗しました"}, status_code=502)

    except Exception as exc:
        if not fut.done():
            fut.set_exception(exc)
            try:
                fut.exception()
            except Exception:
                pass
        raise
    finally:
        # 自分が登録した future のときだけ消す（nocache の並行取得が
        # 通常取得の重複防止登録を消さないように）。
        if not nocache and _videoinfo_inflight.get(video_id) is fut:
            _videoinfo_inflight.pop(video_id, None)


# ── 代替ストリーム（自前 Innertube → Invidious のフォールバック） v1.7 ─
# 既存の取得元（Companion / Invidious プール / RapidAPI / Zernio / Sia /
# yt-dlp）が全滅したときの予備。
# v1.46 経路再設計：Piped を削除したため、順番は
# 自前 Innertube → Invidious 1件。各10秒タイムアウト。
# - 自前 Innertube: 選択された単一経路（Cloudflare / GAS / 直結）。
#   自動時は 直結 → Vercel → Cloudflare → GAS の直列フェイルオーバー
#   （v1.48 で順序変更。/api/selfstream も参照）
# - Invidious: yt.chocolatemoo53.com（API・CORS 公開あり。formatStreams は
#   空で adaptiveFormats のみ返すため、前端は HQ モードで再生する）
# Worker API（ねむ）は /api/v1/videos で動画情報は返せるが
# directStreamUrl が空で formatStreams も無いため、ストリーム取得元の
# フォールバックには組み込めない（動画情報の取得元としては既に利用中）。
# v2.18: Cloudflare再生を廃止し、複数インスタンス自動切替を主経路化。
# 2026-12-15実測: chocolatemoo 3/3・darkness 2/3・ducks 1/3 で
# URL入り形式（googlevideo直URL）取得。健全性順に直列フェイルオーバーし、
# 失敗したインスタンスは core の健全性記録で後回しになる。
# v2.57: 公開インスタンス43件（Invidious公式レジストリ＋既知候補＋
# Piped公式リスト）を2026-12-16に実測。URL入り形式が安定して返るのは
# yt.chocolatemoo53.com のみ（8/8、googlevideo直URL、1.1〜3.3秒）。
# invidious.ducks.party と Piped（private.coffee／ducks.party）は
# 1/8（キャッシュ済み動画のみ、他は404／bot判定500）で予備止まり。
# darkness.services は検索400未回復のため対象外として外した。
# v2.71: 固定5件のうち動画経路で試す3件（検索専用2件は動画500のため除外）。
_ALT_INVIDIOUS_INSTANCES = [
    "https://yt.chocolatemoo53.com",
    "https://inv.nadeko.net",
    "https://invidious.tiekoetter.com",
]
_ALT_TIMEOUT = 10.0
# altstream 全体デッドライン45秒（フロント打ち切り50秒に収める）。
# 単一経路→auto への逃げ・再試行・alt Invidious まで全部この予算内。
_ALTSTREAM_BUDGET = 45.0
_ALT_CACHE: dict = {}
# v1.45: 120秒→300秒。署名 URL の有効期限（約6時間）に対して十分短く、
# 同じ動画を開き直したときの再取得（Invidious への往復）を減らす。
_ALT_TTL = 300
_ALT_CACHE_MAX = 200


# ── 自前 Innertube ストリーム取得（v1.7・オリジナルAPI。v1.8で強化） ──────
# 公開インスタンスに頼らない取得元。YouTube の Innertube player API へ
# サーバーから直接 POST する（ANDROID クライアント）。API キーは YouTube
# Web ページに埋め込まれている公開キーで、yt-dlp も同じものを使う
# （秘密情報ではない）。PO トークンは不要。2026-12-07 23:49 JST に VM
# から 6動画すべてで playability OK・直 googlevideo URL 付きで取得できた
# （WEB クライアントは UNPLAYABLE になるため使わない。iOS も OK だが
# adaptive のみ 8件と少ないため ANDROID を採用）。
# 【v1.10・2026-12-08】プロセス内 companion は Render 上で PO トークン
# 生成が 190秒以上終わらず、長いリクエストは空の 502 で切られる。
# Render 上では PO 生成は実質不可（当初の「このホストでは生成できない」
# という判断が正しかった）。残るサーバー側の切り札は GAS 中継
# （GAS_INNERTUBE_URL 設定時に自前取得の経路として使う）。
# なお PCオフ時の読み込みは Invidious プールと abe Worker 経由の
# 自前 Innertube で成立している。直接 YouTube へ行く経路（直結・
# yt-dlp・companion・RapidAPI・Sia）は本番では全滅。
# v1.8 の改善（Piped＝NewPipe 抽出器と同方式＋α）：
# - httpx の既定 UA（python-httpx＝bot 丸出し）をやめ、実機の YouTube
#   Android アプリ相当の UA＋X-YouTube-Client ヘッダを送る。
# - contentCheckOk / racyCheckOk＋hl/gl を付け、NewPipe 抽出器と同等の
#   リクエスト形にする。ANDROID は 20.10.38→20.09.36 の順に2世代試す。
# - 失敗理由をログ＋502 の reason に出し、原因特定できるようにした。
# - タイムアウト／LOGIN_REQUIRED が続いたら 5分間だけ自前取得を休止し、
#   altstream がすぐ次の経路へ行けるようにした（ネガティブキャッシュ）。
#   追加サービスは立てない。帯域対策：結果を 30分キャッシュ（署名 URL の
#   有効期限 ~6時間より十分短い）。再生自体はブラウザ→googlevideo 直通。
_SELF_INNERTUBE_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8"
_SELF_INNERTUBE_URL = "https://www.youtube.com/youtubei/v1/player"
_SELF_CACHE: dict = {}
_SELF_TTL = 1800  # 30分
_SELF_CACHE_MAX = 200
# v1.8: ANDROID クライアントを2世代試す（VM で両方 OK を確認済み）
_SELF_CLIENTS = [
    ("ANDROID", "20.10.38", "com.google.android.youtube/20.10.38 (Linux; U; Android 11; Pixel 5) gzip"),
    ("ANDROID", "20.09.36", "com.google.android.youtube/20.09.36 (Linux; U; Android 11; Pixel 5) gzip"),
]
# v1.9: youtubei.googleapis.com も試す。www.youtube.com への直結は Render
# からタイムアウトする（v1.8 で確認。UA 変更では直らない接続層の遮断）
# が、googleapis 側のフロントは別経路のため通る可能性がある。
_SELF_HOSTS = [
    "https://www.youtube.com/youtubei/v1/player",
    "https://youtubei.googleapis.com/youtubei/v1/player",
]
_SELF_ATTEMPT_TIMEOUT = 3.0  # 1試行あたり（試行は最大3回・合計9秒以内）
_SELF_LAST_REASON: str = ""
_SELF_DISABLED_UNTIL: float = 0.0  # IPブロック疑い時の休止期限
_SELF_DISABLE_SECS = 300.0


def _self_innertube_disabled() -> bool:
    return time.time() < _SELF_DISABLED_UNTIL


def _self_cache_put(cache_key: str, out: dict) -> None:
    """自前 Innertube の結果キャッシュへ保存する（上限超過時は最古を削除）。

    v2.08: 劣化結果（360p のみ・音声なし等）は短 TTL でだけ保持し、
    成功キャッシュ（30分）に固定しない。エントリは (保存時刻, 結果, TTL)。
    """
    if len(_SELF_CACHE) >= _SELF_CACHE_MAX and cache_key not in _SELF_CACHE:
        _oldest = min(_SELF_CACHE, key=lambda k: _SELF_CACHE[k][0])
        _SELF_CACHE.pop(_oldest, None)
    ttl = _DEGRADED_TTL if _is_degraded_stream(out) else _SELF_TTL
    _SELF_CACHE[cache_key] = (time.time(), out, ttl)


def _has_stream_url(out: dict | None) -> bool:
    """正規化済みの取得結果に、URL 入りの形式が1本でもあるか。

    v1.48: 上流が signatureCipher のみの形式（url が空）を返すと、
    従来は「形式リストが空でない」だけで成功扱いになり、チェーンが
    その経路で止まって前端が『ストリームURLなし』の終端エラーを
    出していた。成功判定は URL の有無まで見るようにし、URL が
    無ければ次の経路へ進める。"""
    if not out:
        return False
    formats = (out.get("formatStreams") or []) + (out.get("adaptiveFormats") or [])
    return any((f or {}).get("url") for f in formats)


# ── 劣化応答判定＋形式マージ（v2.08） ─────────────────────────────────────
# 形式が返っても中身が薄い応答がある：itag 18（360p統合）だけ、360p以下の
# 統合形式だけで adaptive（分離）形式が無い、映像だけで音声形式が無い等。
# 従来は「URL 入りの形式が1本でもあれば成功」でチェーンが止まり、他経路
# なら高画質・音声付きが取れたはずの動画が 360p 固定や無音になっていた。
# v2.08 では劣化応答を即確定せず次の経路も試し、形式を統合（マージ）して
# 返す。統合で劣化が解消すれば通常成功、全経路が劣化／失敗なら最良の
# 劣化結果を最後の砦として返す（見れないより 360p）。
# 判定はレベル制限（_limit_formats_for_role、応答時に適用）より前の
# 生結果に対して行うため、一般 144p 等の意図的な制限を劣化扱いして
# 余計な経路試行をすることはない。劣化結果のキャッシュは薄い
# videoinfo（_VIDEOINFO_THIN_TTL）と同じ短 TTL にし、成功キャッシュに
# 長時間固定しない。単一経路指定（SVIP の単一選択）時は他経路へ逃げない
# 既存仕様を維持する（劣化でもその経路の結果をそのまま返す）。
_DEGRADED_TTL = 60  # 劣化結果の短 TTL（薄い videoinfo と同じ）


def _fmt_is_audio(fmt: dict) -> bool:
    """adaptive 形式が音声のみか。type 優先、無ければ encoding で見る。"""
    if not isinstance(fmt, dict):
        return False
    t = (fmt.get("type") or "").lower()
    if t.startswith("audio/"):
        return True
    if t.startswith("video/"):
        return False
    return (fmt.get("encoding") or "").lower() in ("aac", "opus", "mp4a")


def _fmt_is_video(fmt: dict) -> bool:
    """adaptive 形式が映像のみか。type 優先、無ければ高さの有無で見る。"""
    if not isinstance(fmt, dict):
        return False
    t = (fmt.get("type") or "").lower()
    if t.startswith("video/"):
        return True
    if t.startswith("audio/"):
        return False
    return not _fmt_is_audio(fmt) and _fmt_height(fmt) > 0


def _stream_degraded_reason(out: dict | None) -> str | None:
    """取得結果が「劣化」（再生はできるが画質・音声が不足）なら理由を返す。

    劣化でない（通常成功）・空（失敗として別扱い）・ライブ（マニフェスト
    内で画質が変わる）なら None。高さが判定できない統合形式は低画質と
    断定できないため劣化扱いしない（誤判定で経路を余計に叩かない）。
    """
    if not out or not isinstance(out, dict) or out.get("isLive"):
        return None
    fs = [f for f in (out.get("formatStreams") or [])
          if isinstance(f, dict) and f.get("url")]
    af = [f for f in (out.get("adaptiveFormats") or [])
          if isinstance(f, dict) and f.get("url")]
    if not fs and not af:
        return None  # 空は失敗。劣化として保持しない
    if any(_is_hls_format(f) for f in fs + af):
        return None  # ライブ／HLS はラダー内蔵のため劣化扱いしない
    has_audio = bool(fs) or any(_fmt_is_audio(f) for f in af)
    has_video = bool(fs) or any(_fmt_is_video(f) for f in af)
    if not has_audio:
        return "no_audio"  # 映像のみで音が出ない
    if not has_video:
        return "no_video"  # 音声のみで映像が無い
    if all(str(f.get("itag") or "") == "18" for f in fs + af):
        return "itag18_only"  # 360p 統合だけ
    if fs and not af:
        heights = [_fmt_height(f) for f in fs]
        if all(h > 0 for h in heights) and max(heights) <= 360:
            return "low_quality_muxed_only"  # 360p 以下統合のみ・adaptive 無し
    return None


def _is_degraded_stream(out: dict | None) -> bool:
    return _stream_degraded_reason(out) is not None


def _merge_stream_results(base: dict, extra: dict) -> dict:
    """2経路の形式一覧を統合する（v2.08 形式マージ）。

    base を土台に、extra の URL 入り形式のうち重複（同じ URL、または
    同じ itag＋URL）でないものを追加する。応答形式（formatStreams /
    adaptiveFormats の dict 形）は変えず、title は欠けていれば補う。
    _source は base のまま（フロントの取得元失敗記憶のキーと揃える）。
    """
    merged = copy.deepcopy(base)
    for key in ("formatStreams", "adaptiveFormats"):
        existing = [f for f in (merged.get(key) or []) if isinstance(f, dict)]
        seen_urls = {f.get("url") for f in existing if f.get("url")}
        seen_pairs = {(str(f.get("itag") or ""), f.get("url"))
                      for f in existing if f.get("url")}
        for f in (extra.get(key) or []):
            if not isinstance(f, dict) or not f.get("url"):
                continue
            pair = (str(f.get("itag") or ""), f.get("url"))
            if f.get("url") in seen_urls or pair in seen_pairs:
                continue
            existing.append(copy.deepcopy(f))
            seen_urls.add(f.get("url"))
            seen_pairs.add(pair)
        merged[key] = existing
    if not merged.get("title") and extra.get("title"):
        merged["title"] = extra["title"]
    sources = list(merged.get("_merged_sources") or [merged.get("_source")])
    extra_source = extra.get("_source")
    if extra_source and extra_source not in sources:
        sources.append(extra_source)
    merged["_merged_sources"] = sources
    return merged


def _manifest_entry(sd: dict) -> dict | None:
    """ライブ動画の HLS/DASH マニフェストを形式1本に変換する（v1.59 N-Major）。

    ライブ動画は formats/adaptiveFormats を持たず、streamingData に
    hlsManifestUrl／dashManifestUrl だけを返すことがある。前端は
    hls.js で .m3u8 を再生できるので、マニフェスト URL を
    formatStreams の1本として合成する。マニフェスト URL には
    有効期限があるため、この経路の結果はキャッシュしない。"""
    hls = sd.get("hlsManifestUrl") or ""
    if hls:
        return {"mimeType": "application/x-mpegURL", "url": hls, "quality": "live", "qualityLabel": "ライブ", "fps": 30}
    dash = sd.get("dashManifestUrl") or ""
    if dash:
        return {"mimeType": "application/dash+xml", "url": dash, "quality": "live", "qualityLabel": "ライブ", "fps": 30}
    return None


# 経路健全性の横展開（Vercel／Cloudflare／GAS／alt Invidious）。
# 輸送層の失敗（例外・429）だけを記録し、動画依存の失敗
# （playability・URL無し）は記録しない。auto チェーンでは
# クールダウン中の経路を後回しではなく飛ばし、死んだ経路の
# タイムアウト待ちを毎回踏まない。単一経路選択時は従来通り必ず試す。
_ROUTE_HEALTH: dict = {}
_ROUTE_COOLDOWN_BASE = 60.0
_ROUTE_COOLDOWN_MAX = 300.0

# v2.13 健全性マトリクス（再生経路側）: クールダウンとは別に累計
# 成功/失敗と最終成功/失敗時刻を記録し、healthページで見えるように
# する。経路選択の順序は変えない（表示と判断材料のみ）。
_ROUTE_STATS: dict = {}


def _route_stat_record(name: str, ok: bool) -> None:
    now = time.time()
    st = _ROUTE_STATS.setdefault(name, {"ok": 0, "fail": 0, "last_ok": 0.0, "last_fail": 0.0})
    st["ok" if ok else "fail"] += 1
    st["last_ok" if ok else "last_fail"] = now


def route_matrix_snapshot(now: float | None = None) -> list:
    now = time.time() if now is None else now
    out = []
    for name, st in _ROUTE_STATS.items():
        total = int(st.get("ok") or 0) + int(st.get("fail") or 0)
        if total <= 0:
            continue
        health = _ROUTE_HEALTH.get(name) or {}
        cooling = int(health.get("until", 0) - now)
        out.append({
            "name": name, "ok": int(st.get("ok") or 0), "fail": int(st.get("fail") or 0),
            "rate": round(int(st.get("ok") or 0) / total, 3),
            "cooling_sec": cooling if cooling > 0 else 0,
            "last_ok_ago_sec": int(now - st["last_ok"]) if st.get("last_ok") else None,
            "last_fail_ago_sec": int(now - st["last_fail"]) if st.get("last_fail") else None,
        })
    out.sort(key=lambda e: (-e["rate"], e["name"]))
    return out


def _route_record_failure(name: str) -> None:
    _route_stat_record(name, False)
    now = time.time()
    entry = _ROUTE_HEALTH.get(name) or {"fails": 0, "until": 0.0}
    entry["fails"] = int(entry.get("fails") or 0) + 1
    entry["until"] = now + min(
        _ROUTE_COOLDOWN_BASE * (2 ** (entry["fails"] - 1)),
        _ROUTE_COOLDOWN_MAX)
    _ROUTE_HEALTH[name] = entry


def _route_record_success(name: str) -> None:
    _ROUTE_HEALTH.pop(name, None)
    _route_stat_record(name, True)


def _route_cooling(name: str) -> bool:
    entry = _ROUTE_HEALTH.get(name)
    return bool(entry and entry.get("until", 0) > time.time())


def route_health_snapshot(now: float | None = None) -> list:
    """v2.11 経路ヘルス可視化用。クールダウン中の再生経路だけを返す。"""
    now = time.time() if now is None else now
    out = [{"name": name, "fails": int(e.get("fails") or 0),
            "cooling_sec": int(e.get("until", 0) - now)}
           for name, e in _ROUTE_HEALTH.items() if e.get("until", 0) > now]
    out.sort(key=lambda e: (-e["fails"], e["name"]))
    return out


def _budget_timeout(deadline: float | None, cap: float) -> float | None:
    """残り予算で頭打ちにしたタイムアウト。予算切れなら None。"""
    if deadline is None:
        return cap
    remain = deadline - time.monotonic()
    if remain <= 0.2:
        return None
    return min(cap, remain)


async def _fetch_via_instance(video_id: str, cache_key: str, deadline: float | None = None) -> dict | None:
    """v2.18 新しい再生方法（owner要望「cloudflareからの再生を無くして
    新しい再生方法へ変更」）: 複数 Invidious インスタンスから
    ストリーム形式を取る。Cloudflare Worker は再生経路から外した
    （KV・チャット・DL・検索等の他機能は従来通り）。
    形式URLは googlevideo 直URL のため Render 帯域を通らない。
    v2.23 高速化＋安定化: 健全性順の直列フェイルオーバーでは
    先頭の無応答（最大8秒）＋2件目で、darkness まで十数秒級
    かかっていた。先頭が1.0秒返らなければ次を開始するヘッジ付き
    並行にし、darkness（3件目）まで最悪約2秒で到達させる。
    最初にURL入り形式を返したものを採用し負けは即中断する。
    中断した負けは成否不明のため健全性に記録しない（完了した
    失敗だけ記録）。全滅時のみ None を返して GAS 等の次経路へ。"""
    global _SELF_LAST_REASON
    cl = await get_client()
    try:
        bases = core._order_instances_by_health(list(_ALT_INVIDIOUS_INSTANCES))
    except Exception:
        bases = list(_ALT_INVIDIOUS_INSTANCES)

    async def _one(base: str) -> dict | None:
        global _SELF_LAST_REASON
        _timeout = _budget_timeout(deadline, 8.0)
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            return None
        _t0 = time.monotonic()
        try:
            r = await cl.get(f"{base}/api/v1/videos/{video_id}",
                             timeout=httpx.Timeout(_timeout))
            if r.status_code != 200:
                core._instance_record_failure(base, latency_ms=(time.monotonic()-_t0)*1000)
                _SELF_LAST_REASON = f"instance_http_{r.status_code}"
                return None
            data = r.json()
            if not isinstance(data, dict) or data.get("error"):
                core._instance_record_failure(base, latency_ms=(time.monotonic()-_t0)*1000)
                _SELF_LAST_REASON = "instance_error_body"
                return None
            fs = [f for f in (data.get("formatStreams") or []) if isinstance(f, dict)]
            af = [f for f in (data.get("adaptiveFormats") or []) if isinstance(f, dict)]
            if not any(f.get("url") for f in fs + af):
                core._instance_record_failure(base, latency_ms=(time.monotonic()-_t0)*1000)
                _SELF_LAST_REASON = "instance_no_stream_url"
                return None
            core._instance_record_success(base, latency_ms=(time.monotonic()-_t0)*1000)
            return {"formatStreams": fs, "adaptiveFormats": af,
                    "_source": "invidious-instance", "_invidious_instance": base,
                    "title": data.get("title") or ""}
        except asyncio.CancelledError:
            raise
        except Exception as e:
            core._instance_record_failure(base, latency_ms=(time.monotonic()-_t0)*1000)
            _SELF_LAST_REASON = f"instance_{type(e).__name__}"
            return None

    hedge = 1.0
    pending = {}
    next_idx = 0
    last_start = None

    def _start_next() -> bool:
        nonlocal next_idx, last_start
        if next_idx >= len(bases):
            return False
        if deadline is not None and deadline - time.monotonic() <= 0.2:
            return False
        base = bases[next_idx]
        next_idx += 1
        last_start = time.monotonic()
        pending[asyncio.ensure_future(_one(base))] = base
        return True

    try:
        _start_next()
        while pending:
            wait_timeout = None
            if deadline is not None:
                wait_timeout = max(0.0, deadline - time.monotonic())
            if next_idx < len(bases):
                hedge_wait = max(0.0, hedge - (time.monotonic() - last_start))
                wait_timeout = hedge_wait if wait_timeout is None else min(wait_timeout, hedge_wait)
            done, _ = await asyncio.wait(
                set(pending), timeout=wait_timeout,
                return_when=asyncio.FIRST_COMPLETED)
            if not done:
                if deadline is not None and deadline - time.monotonic() <= 0.2:
                    _SELF_LAST_REASON = "budget_exceeded"
                    break
                _start_next()
                continue
            for task in done:
                pending.pop(task, None)
                try:
                    out = task.result()
                except asyncio.CancelledError:
                    out = None
                if out:
                    _route_record_success("instance")
                    _self_cache_put(cache_key, out)
                    _SELF_LAST_REASON = ""
                    return out
            # 失敗で空いたらヘッジを待たず次を即開始する
            if not pending:
                _start_next()
    except asyncio.CancelledError:
        raise
    finally:
        for task in list(pending):
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
            pending.clear()
    _route_record_failure("instance")
    return None



# ── Acethinker / Freemake ストリーム取得（v2.60） ─────────────────────────
# yt-proxy（新しいチョコチューブ、v1.50）で追加された2つの取得元を
# こちらにも実装した。どちらも非公式のダウンローダーAPIで、応答を
# Invidious形（formatStreams=音声+映像統合、adaptiveFormats=分離）へ
# 正規化する。形式URLは googlevideo 直URL のため Render 帯域を通らない。
# 2026-12-18実測（通常動画4本）：Acethinker 4/4・形式10〜26件・
# 2.4〜3.4秒、Freemake 4/4・形式4件・2.3〜5.0秒。どちらも全形式が
# googlevideo直URL。lofiライブ（jfKfPfyJRdk）は両方とも形式0件で
# 従来通り対象外。形式が豊富な Acethinker を先、Freemake を次に置く。
_BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36"
)


def _itag_from_url(url: str) -> str:
    match = re.search(r"[?&]itag=(\d+)", url or "")
    return match.group(1) if match else ""


def _height_from_label(label: str) -> int:
    match = re.match(r"(\d+)p", str(label or ""))
    return int(match.group(1)) if match else 0


def _int_or_zero(value) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _parse_acethinker(data, video_id: str) -> dict | None:
    if not isinstance(data, dict):
        return None
    res = data.get("res_data")
    if not isinstance(res, dict):
        return None
    duration = _int_or_zero(res.get("duration"))
    format_streams: list[dict] = []
    adaptive: list[dict] = []
    for fmt in res.get("formats") or []:
        if not isinstance(fmt, dict) or not fmt.get("url"):
            continue
        url = fmt["url"]
        vcodec = str(fmt.get("vcodec") or "none")
        acodec = str(fmt.get("acodec") or "none")
        ext = str(fmt.get("ext") or "mp4").lower()
        quality = str(fmt.get("quality") or "")
        itag = _itag_from_url(url)
        filesize = _int_or_zero(fmt.get("filesize"))
        bitrate = str(filesize * 8 // duration) if filesize and duration else "0"
        if vcodec != "none" and acodec != "none":
            format_streams.append({
                "url": url, "itag": itag, "type": "video/mp4",
                "quality": quality, "qualityLabel": quality, "fps": 30,
                "size": "", "bitrate": bitrate, "container": "mp4",
                "encoding": "H.264" if itag == "18" else vcodec,
            })
        elif vcodec != "none":
            adaptive.append({
                "url": url, "itag": itag,
                "type": "video/webm" if ext == "webm" else "video/mp4",
                "quality": quality, "qualityLabel": quality, "fps": 30,
                "size": "", "bitrate": bitrate, "container": ext,
                "encoding": vcodec,
            })
        elif acodec != "none":
            adaptive.append({
                "url": url, "itag": itag,
                "type": "audio/mp4" if ext in ("m4a", "mp4") else "audio/webm",
                "quality": quality, "qualityLabel": "", "fps": 0,
                "size": "", "bitrate": bitrate, "container": ext,
                "encoding": acodec,
            })
    if not format_streams and not adaptive:
        return None
    format_streams.sort(
        key=lambda f: _height_from_label(f["qualityLabel"]), reverse=True)
    return {"formatStreams": format_streams, "adaptiveFormats": adaptive,
            "_source": "acethinker", "title": res.get("title") or ""}


async def _fetch_via_acethinker(video_id: str, cache_key: str,
                                deadline: float | None = None) -> dict | None:
    global _SELF_LAST_REASON
    try:
        cl = await get_client()
        # v2.63: 失敗時に12秒待つ実測だったため7秒に短縮（成功時は2〜5秒）。
        _timeout = _budget_timeout(deadline, 7.0)
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            return None
        r = await cl.get(
            "https://api.acethinker.ai/downloader/api/dlapinewv2.php",
            params={"url": f"https://www.youtube.com/watch?v={video_id}"},
            headers={"User-Agent": _BROWSER_UA, "Accept": "application/json"},
            timeout=httpx.Timeout(_timeout))
        if r.status_code != 200:
            _route_record_failure("acethinker")
            _SELF_LAST_REASON = f"acethinker_http_{r.status_code}"
            return None
        out = _parse_acethinker(r.json(), video_id)
        if not out or not _has_stream_url(out):
            _route_record_failure("acethinker")
            _SELF_LAST_REASON = "acethinker_no_stream_url"
            return None
        _route_record_success("acethinker")
        _self_cache_put(cache_key, out)
        _SELF_LAST_REASON = ""
        return out
    except Exception as e:
        _route_record_failure("acethinker")
        _SELF_LAST_REASON = f"acethinker_{type(e).__name__}"
        return None


def _freemake_headers() -> dict:
    return {
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "Origin": "https://www.freemake.com",
        "Referer": "https://www.freemake.com/jp/free_video_downloader/",
        "User-Agent": _BROWSER_UA,
        "X-Analytics-Header": "UA-18256617-1",
        "X-CF-Country": "JP",
        "X-Experiments": (
            "ss641.disabled;ss644_360p.disabled;ss656.disabled;"
            "ss661.enabled;cs210.media_element"
        ),
        "X-Processing-Id": str(uuid.uuid4()),
        "X-Remote-Host": "www.freemake.com",
        "X-Request-Attempt": "1",
        "X-Session-Id": str(random.randint(0, 2_000_000_000)),
        "X-User-Browser": "Chrome",
        "X-User-Id": str(uuid.uuid4()),
        "X-User-Platform": "Windows x86_64",
    }


def _parse_freemake(data, video_id: str) -> dict | None:
    if not isinstance(data, dict):
        return None
    meta = data.get("metaInfo") or {}
    format_streams: list[dict] = []
    adaptive: list[dict] = []
    seen: set[str] = set()
    for entry in data.get("qualities") or []:
        if not isinstance(entry, dict) or not entry.get("url"):
            continue
        url = entry["url"]
        if url in seen:
            continue
        seen.add(url)
        info = entry.get("qualityInfo") or {}
        itag = str(info.get("itag") or _itag_from_url(url))
        container = str(info.get("format") or "mp4").lower()
        label = str(info.get("qualityLabel") or "")
        abr = _int_or_zero(info.get("audioBitrate"))
        if itag == "18":
            format_streams.append({
                "url": url, "itag": itag, "type": "video/mp4",
                "quality": label, "qualityLabel": label or "360p", "fps": 30,
                "size": "", "bitrate": "0", "container": "mp4",
                "encoding": "H.264",
            })
        elif abr == 0:
            adaptive.append({
                "url": url, "itag": itag,
                "type": "video/webm" if container == "webm" else "video/mp4",
                "quality": label, "qualityLabel": label, "fps": 30,
                "size": "", "bitrate": "0", "container": container,
                "encoding": "H.264" if container == "mp4" else container,
            })
        else:
            adaptive.append({
                "url": url, "itag": itag,
                "type": "audio/mp4" if container in ("m4a", "mp4") else "audio/webm",
                "quality": "", "qualityLabel": "", "fps": 0,
                "size": "", "bitrate": str(abr * 1000),
                "container": container,
                "encoding": "aac" if container in ("m4a", "mp4") else container,
            })
    if not format_streams and not adaptive:
        return None
    format_streams.sort(
        key=lambda f: _height_from_label(f["qualityLabel"]), reverse=True)
    return {"formatStreams": format_streams, "adaptiveFormats": adaptive,
            "_source": "freemake", "title": meta.get("title") or ""}


async def _fetch_via_freemake(video_id: str, cache_key: str,
                              deadline: float | None = None) -> dict | None:
    global _SELF_LAST_REASON
    try:
        cl = await get_client()
        # v2.63: 成功時は1〜2秒のため6秒に短縮し失敗待ちを減らす。
        _timeout = _budget_timeout(deadline, 6.0)
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            return None
        r = await cl.get(
            f"https://downloader.freemake.com/api/videoinfo/{video_id}",
            params={"atn": 1}, headers=_freemake_headers(),
            timeout=httpx.Timeout(_timeout))
        if r.status_code != 200:
            _route_record_failure("freemake")
            _SELF_LAST_REASON = f"freemake_http_{r.status_code}"
            return None
        out = _parse_freemake(r.json(), video_id)
        if not out or not _has_stream_url(out):
            _route_record_failure("freemake")
            _SELF_LAST_REASON = "freemake_no_stream_url"
            return None
        _route_record_success("freemake")
        _self_cache_put(cache_key, out)
        _SELF_LAST_REASON = ""
        return out
    except Exception as e:
        _route_record_failure("freemake")
        _SELF_LAST_REASON = f"freemake_{type(e).__name__}"
        return None


# ── 追加のダウンローダー系取得元（v2.62） ─────────────────────────────
# owner要望「他にacethinker系統のやつでなんかあったらたくさん追加しといて」。
# 2026-12-19実測（通常動画4本）で使えたものだけを実装した：
# - Cobalt（公開インスタンス3台を順に試す）：xenon 3/4・0.9〜1.1秒、
#   liubquanti 4/4・1.7〜5.6秒、cjs.nz 1/4。720p統合のtunnel URL。
# - Prince（api.princetechn.com、公開デモキー）：4/4・1.7〜3.1秒。
#   720p統合のプロキシURL（Range無視のためシークは弱い）。
# - DavidCyril（apis.davidcyril.name.ng）：4/4・3.5〜5.3秒。
#   360p統合のgooglevideo直URL（劣化扱いで次経路とマージ）。
# - Prexzy（prexzyapis.com）：ytmp4 2/4・約7秒。映像のみ形式が豊富で
#   音声は ytmp3 を並行取得して adaptive に足す。
# - Piped（ducks.party / private.coffee）：各1/4・約1〜2秒。
#   360p統合プロキシ＋LBRY。失敗は速いので最後の砦側に置く。
# 使えなかった候補は報告側に記録（cobalt公式/大半の公開インスタンスは
# JWT必須、y2mate/yt1s/vevioz/loader.to/savetube等は遮断・廃止、
# WhatsAppボット系APIの大半は接続不可・ドメイン売却・キー必須）。
def _single_muxed(url: str, label: str, source: str, title: str = "") -> dict:
    return {"formatStreams": [{
                "url": url, "itag": _itag_from_url(url), "type": "video/mp4",
                "quality": label, "qualityLabel": label, "fps": 30,
                "size": "", "bitrate": "0", "container": "mp4",
                "encoding": "H.264",
            }],
            "adaptiveFormats": [], "_source": source, "title": title or ""}


_COBALT_INSTANCES = [
    "https://rue-cobalt.xenon.zone",
    "https://api.cobalt.liubquanti.click",
    "https://cobaltapi.cjs.nz",
]


async def _cobalt_tunnel_alive(cl, url: str,
                               deadline: float | None) -> bool:
    """tunnel URLの中身を先頭だけ確認する。

    2026-12-20実測: xenonのtunnelはURLが返っても200・0バイトで
    中身が空の動画が4/5あり、URL採用時点で勝者にしていたため
    ダウンロードが全滅していた。先頭1KBをRange取得し、空・
    HTML/JSONなら不採用にして次インスタンスへ回す。"""
    _timeout = _budget_timeout(deadline, 4.0)
    if _timeout is None:
        return False
    try:
        async with cl.stream(
                "GET", url,
                headers={"User-Agent": _BROWSER_UA,
                         "Range": "bytes=0-1023"},
                timeout=httpx.Timeout(_timeout),
                follow_redirects=True) as resp:
            if resp.status_code not in (200, 206):
                return False
            ctype = (resp.headers.get("content-type") or "") \
                .split(";")[0].strip().lower()
            if ctype in ("text/html", "application/json", "text/plain"):
                return False
            if (resp.headers.get("content-length") or "").strip() == "0":
                return False
            async for chunk in resp.aiter_bytes(1024):
                return bool(chunk)
            return False
    except asyncio.CancelledError:
        raise
    except Exception:
        return False


async def _fetch_via_cobalt(video_id: str, cache_key: str,
                            deadline: float | None = None) -> dict | None:
    # v2.65 高速化＋安定化: 3台直列をやめ、ヘッジ付き並行にした。
    # 2026-12-19夜実測（通常動画5本）: xenon 5/5・中央値0.33秒、
    # liubquanti 1/5で失敗時は約6.3秒待つ。直列だと xenon が
    # 落ちたときに liubquanti の失敗待ち約6秒を踏んでから3台目へ
    # 進むため、xenon即時・残りは0.5秒間隔で並行開始し、最初に
    # URL入りで返ったものを採用、負けは即中断する。失敗で枠が
    # 空いたらヘッジを待たず次を即開始。1台あたりの上限も
    # 6秒→4秒に短縮（成功時は実測2.5秒以内）。
    global _SELF_LAST_REASON
    try:
        cl = await get_client()
    except Exception as e:
        _route_record_failure("cobalt")
        _SELF_LAST_REASON = f"cobalt_{type(e).__name__}"
        return None

    async def _one(base: str) -> dict | None:
        global _SELF_LAST_REASON
        _timeout = _budget_timeout(deadline, 4.0)
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            return None
        try:
            r = await cl.post(
                f"{base}/",
                json={"url": f"https://www.youtube.com/watch?v={video_id}",
                      "videoQuality": "720"},
                headers={"User-Agent": _BROWSER_UA,
                         "Accept": "application/json"},
                timeout=httpx.Timeout(_timeout))
            if r.status_code != 200:
                _SELF_LAST_REASON = f"cobalt_http_{r.status_code}"
                return None
            data = r.json()
            if data.get("status") in ("tunnel", "redirect") and data.get("url"):
                if not await _cobalt_tunnel_alive(cl, data["url"], deadline):
                    _SELF_LAST_REASON = "cobalt_tunnel_empty"
                    return None
                return _single_muxed(data["url"], "720p", "cobalt",
                                     data.get("filename") or "")
            _SELF_LAST_REASON = "cobalt_no_stream_url"
            return None
        except asyncio.CancelledError:
            raise
        except Exception as e:
            _SELF_LAST_REASON = f"cobalt_{type(e).__name__}"
            return None

    hedge = 0.5
    pending: dict = {}
    next_idx = 0
    last_start = None

    def _start_next() -> bool:
        nonlocal next_idx, last_start
        if next_idx >= len(_COBALT_INSTANCES):
            return False
        if deadline is not None and deadline - time.monotonic() <= 0.2:
            return False
        base = _COBALT_INSTANCES[next_idx]
        next_idx += 1
        last_start = time.monotonic()
        pending[asyncio.ensure_future(_one(base))] = base
        return True

    try:
        _start_next()
        while pending:
            wait_timeout = None
            if deadline is not None:
                wait_timeout = max(0.0, deadline - time.monotonic())
            if next_idx < len(_COBALT_INSTANCES):
                hedge_wait = max(0.0, hedge - (time.monotonic() - last_start))
                wait_timeout = hedge_wait if wait_timeout is None \
                    else min(wait_timeout, hedge_wait)
            done, _ = await asyncio.wait(
                set(pending), timeout=wait_timeout,
                return_when=asyncio.FIRST_COMPLETED)
            if not done:
                if deadline is not None and deadline - time.monotonic() <= 0.2:
                    _SELF_LAST_REASON = "budget_exceeded"
                    break
                _start_next()
                continue
            for task in done:
                pending.pop(task, None)
                try:
                    out = task.result()
                except asyncio.CancelledError:
                    out = None
                except Exception:
                    out = None
                if out:
                    _route_record_success("cobalt")
                    _self_cache_put(cache_key, out)
                    _SELF_LAST_REASON = ""
                    return out
            if not pending:
                _start_next()
    except asyncio.CancelledError:
        raise
    finally:
        for task in list(pending):
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
            pending.clear()
    _route_record_failure("cobalt")
    return None


def _parse_result_download(data, source: str) -> dict | None:
    if not isinstance(data, dict):
        return None
    res = data.get("result")
    if not isinstance(res, dict):
        return None
    url = res.get("download_url") or res.get("downloadUrl") or ""
    if not url:
        return None
    label = str(res.get("quality") or "360p")
    return _single_muxed(url, label, source, res.get("title") or "")


async def _fetch_via_prince(video_id: str, cache_key: str,
                            deadline: float | None = None) -> dict | None:
    global _SELF_LAST_REASON
    try:
        cl = await get_client()
        _timeout = _budget_timeout(deadline, 8.0)
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            return None
        r = await cl.get(
            "https://api.princetechn.com/api/download/ytmp4",
            params={"apikey": "prince",
                    "url": f"https://www.youtube.com/watch?v={video_id}"},
            headers={"User-Agent": _BROWSER_UA, "Accept": "application/json"},
            timeout=httpx.Timeout(_timeout))
        if r.status_code != 200:
            _route_record_failure("prince")
            _SELF_LAST_REASON = f"prince_http_{r.status_code}"
            return None
        out = _parse_result_download(r.json(), "prince")
        if not out or not _has_stream_url(out):
            _route_record_failure("prince")
            _SELF_LAST_REASON = "prince_no_stream_url"
            return None
        _route_record_success("prince")
        _self_cache_put(cache_key, out)
        _SELF_LAST_REASON = ""
        return out
    except Exception as e:
        _route_record_failure("prince")
        _SELF_LAST_REASON = f"prince_{type(e).__name__}"
        return None


async def _fetch_via_davidcyril(video_id: str, cache_key: str,
                                deadline: float | None = None) -> dict | None:
    # owner報告（2026-12-21）「david cyrilが視聴できません」。
    # 実測ではAPI自体は生きていてURLも返るが、応答に5.6〜6.8秒
    # かかっており、従来の8秒上限では本番の出口次第で切れて
    # いた。上限を10秒に広げ、失敗しても予算が残っていれば
    # 1回だけ取り直す（個別選択の予算16秒・フロント18秒内）。
    global _SELF_LAST_REASON
    try:
        cl = await get_client()
    except Exception as e:
        _route_record_failure("davidcyril")
        _SELF_LAST_REASON = f"davidcyril_{type(e).__name__}"
        return None
    for attempt in range(2):
        _timeout = _budget_timeout(deadline, 10.0)
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            break
        try:
            r = await cl.get(
                "https://apis.davidcyril.name.ng/download/ytmp4",
                params={"url": f"https://www.youtube.com/watch?v={video_id}"},
                headers={"User-Agent": _BROWSER_UA,
                         "Accept": "application/json"},
                timeout=httpx.Timeout(_timeout))
            if r.status_code != 200:
                _SELF_LAST_REASON = f"davidcyril_http_{r.status_code}"
                continue
            out = _parse_result_download(r.json(), "davidcyril")
            if not out or not _has_stream_url(out):
                _SELF_LAST_REASON = "davidcyril_no_stream_url"
                continue
            _route_record_success("davidcyril")
            _self_cache_put(cache_key, out)
            _SELF_LAST_REASON = ""
            return out
        except asyncio.CancelledError:
            raise
        except Exception as e:
            _SELF_LAST_REASON = f"davidcyril_{type(e).__name__}"
            continue
    _route_record_failure("davidcyril")
    return None


def _parse_prexzy(mp4_data, mp3_data) -> dict | None:
    if not isinstance(mp4_data, dict) or not mp4_data.get("status"):
        return None
    adaptive: list[dict] = []
    for fmt in mp4_data.get("qualities") or []:
        if not isinstance(fmt, dict) or not fmt.get("download_url"):
            continue
        url = fmt["download_url"]
        ext = str(fmt.get("ext") or "mp4").lower()
        label = str(fmt.get("quality") or "")
        adaptive.append({
            "url": url, "itag": str(fmt.get("format_id") or _itag_from_url(url)),
            "type": "video/webm" if ext == "webm" else "video/mp4",
            "quality": label, "qualityLabel": label,
            "fps": _int_or_zero(fmt.get("fps")) or 30,
            "size": "", "bitrate": str(int(float(fmt.get("tbr") or 0) * 1000)),
            "container": ext, "encoding": str(fmt.get("vcodec") or ""),
        })
    if isinstance(mp3_data, dict) and mp3_data.get("status") \
            and mp3_data.get("download_url"):
        url = mp3_data["download_url"]
        adaptive.append({
            "url": url, "itag": _itag_from_url(url) or "140",
            "type": "audio/mp4", "quality": "", "qualityLabel": "",
            "fps": 0, "size": "", "bitrate": "0",
            "container": "m4a", "encoding": "aac",
        })
    if not adaptive:
        return None
    title = ((mp4_data.get("info") or {}).get("title")) or ""
    return {"formatStreams": [], "adaptiveFormats": adaptive,
            "_source": "prexzy", "title": title}


async def _fetch_via_prexzy(video_id: str, cache_key: str,
                            deadline: float | None = None) -> dict | None:
    global _SELF_LAST_REASON
    try:
        cl = await get_client()
        _timeout = _budget_timeout(deadline, 14.0)
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            return None
        params = {"url": f"https://www.youtube.com/watch?v={video_id}"}
        headers = {"User-Agent": _BROWSER_UA, "Accept": "application/json"}
        mp4_r, mp3_r = await asyncio.gather(
            cl.get("https://prexzyapis.com/download/ytmp4", params=params,
                   headers=headers, timeout=httpx.Timeout(_timeout)),
            cl.get("https://prexzyapis.com/download/ytmp3", params=params,
                   headers=headers, timeout=httpx.Timeout(_timeout)),
            return_exceptions=True)
        mp4_data = mp4_r.json() if not isinstance(mp4_r, BaseException) \
            and mp4_r.status_code == 200 else None
        mp3_data = mp3_r.json() if not isinstance(mp3_r, BaseException) \
            and mp3_r.status_code == 200 else None
        out = _parse_prexzy(mp4_data, mp3_data)
        if not out or not _has_stream_url(out):
            _route_record_failure("prexzy")
            _SELF_LAST_REASON = "prexzy_no_stream_url"
            return None
        _route_record_success("prexzy")
        _self_cache_put(cache_key, out)
        _SELF_LAST_REASON = ""
        return out
    except Exception as e:
        _route_record_failure("prexzy")
        _SELF_LAST_REASON = f"prexzy_{type(e).__name__}"
        return None


# TypeType（GitHubのYouTube代替プロジェクト群で使われる公開インスタンス。
# notPipeのインスタンス一覧から発見、2026-12-20実測）: ダウンローダー
# ジョブを作ると720pの音声+動画セットMP4を生成して返す。実測では
# typetype.1356.horse が約7秒で720p完了（もう1台は約60秒と遅いため
# 予備）。ジョブ生成方式のため再生開始は遅めだが、画質は720pで
# DavidCyril（360p）より上。成果物URLは約2時間有効。
_TYPETYPE_HOSTS = ("https://typetype.1356.horse",
                   "https://wt-piped.strangled.net")


async def _typetype_job(cl, host: str, video_id: str,
                        deadline: float | None) -> dict | None:
    watch_url = f"https://www.youtube.com/watch?v={video_id}"
    timeout = _budget_timeout(deadline, 8.0)
    if timeout is None:
        return None
    r = await cl.get(f"{host}/api/streams/youtube/sabr/bootstrap",
                     params={"url": watch_url},
                     headers={"User-Agent": _BROWSER_UA},
                     timeout=httpx.Timeout(timeout))
    if r.status_code != 200:
        return None
    data = r.json()
    cands = [s for s in (data.get("videoOnlyStreams") or [])
             if isinstance(s, dict)
             and str(s.get("codec") or "").startswith("avc")
             and 0 < int(s.get("height") or 0) <= 720]
    if not cands:
        return None
    cands.sort(key=lambda s: int(s.get("height") or 0), reverse=True)
    pick = cands[0]
    height = int(pick.get("height") or 720)
    timeout = _budget_timeout(deadline, 8.0)
    if timeout is None:
        return None
    r = await cl.post(
        f"{host}/api/downloader/jobs",
        json={"url": watch_url, "options": {
            "mode": "video", "quality": str(height), "format": "mp4",
            "videoItag": str(pick.get("itag") or ""), "height": height,
            "fps": int(pick.get("fps") or 30) or 30,
            "videoCodec": pick.get("codec") or "",
            "allowQualityFallback": False, "sponsorBlock": False,
            "thumbnailOnly": False, "subtitles": {"enabled": False}}},
        headers={"User-Agent": _BROWSER_UA},
        timeout=httpx.Timeout(timeout))
    if r.status_code not in (200, 201):
        return None
    job_id = str((r.json() or {}).get("id") or "")
    if not job_id:
        return None
    timeout = _budget_timeout(deadline, 30.0)
    if timeout is None:
        return None
    import json as _json
    async with cl.stream(
            "GET", f"{host}/api/downloader/jobs/{job_id}/events",
            headers={"User-Agent": _BROWSER_UA,
                     "Accept": "text/event-stream"},
            timeout=httpx.Timeout(timeout)) as ev:
        if ev.status_code != 200:
            return None
        async for line in ev.aiter_lines():
            if deadline is not None and time.monotonic() > deadline:
                return None
            if not line.startswith("data:"):
                continue
            try:
                event = _json.loads(line[5:].strip())
            except Exception:
                continue
            status = event.get("status")
            if status == "done" and event.get("artifactUrl"):
                resolved = event.get("resolved") or {}
                return _single_muxed(
                    host + str(event["artifactUrl"]),
                    f"{int(resolved.get('height') or height)}p",
                    "typetype", str(data.get("title") or ""))
            if status in ("error", "failed"):
                return None
    return None


async def _fetch_via_typetype(video_id: str, cache_key: str,
                              deadline: float | None = None) -> dict | None:
    global _SELF_LAST_REASON
    try:
        cl = await get_client()
        for host in _TYPETYPE_HOSTS:
            try:
                out = await _typetype_job(cl, host, video_id, deadline)
            except Exception:
                out = None
            if out and _has_stream_url(out):
                _route_record_success("typetype")
                _self_cache_put(cache_key, out)
                _SELF_LAST_REASON = ""
                return out
            if deadline is not None and time.monotonic() > deadline - 3:
                break
        _route_record_failure("typetype")
        _SELF_LAST_REASON = "typetype_no_stream_url"
        return None
    except Exception as e:
        _route_record_failure("typetype")
        _SELF_LAST_REASON = f"typetype_{type(e).__name__}"
        return None


def _parse_piped(data) -> dict | None:
    if not isinstance(data, dict):
        return None
    format_streams: list[dict] = []
    adaptive: list[dict] = []
    for s in data.get("videoStreams") or []:
        if not isinstance(s, dict) or not s.get("url"):
            continue
        if str(s.get("format") or "").upper() == "HLS":
            continue
        label = str(s.get("quality") or "")
        entry = {
            "url": s["url"], "itag": _itag_from_url(s["url"]),
            "type": "video/mp4", "quality": label, "qualityLabel": label,
            "fps": _int_or_zero(s.get("fps")) or 30,
            "size": "", "bitrate": str(_int_or_zero(s.get("bitrate"))),
            "container": "mp4", "encoding": str(s.get("codec") or "H.264"),
        }
        if s.get("videoOnly"):
            adaptive.append(entry)
        else:
            format_streams.append(entry)
    for s in data.get("audioStreams") or []:
        if not isinstance(s, dict) or not s.get("url"):
            continue
        adaptive.append({
            "url": s["url"], "itag": _itag_from_url(s["url"]),
            "type": "audio/mp4", "quality": "", "qualityLabel": "",
            "fps": 0, "size": "",
            "bitrate": str(_int_or_zero(s.get("bitrate"))),
            "container": "m4a", "encoding": str(s.get("codec") or "aac"),
        })
    if not format_streams and not adaptive:
        return None
    format_streams.sort(
        key=lambda f: _height_from_label(f["qualityLabel"]), reverse=True)
    return {"formatStreams": format_streams, "adaptiveFormats": adaptive,
            "_source": "piped", "title": data.get("title") or ""}


_PIPED_INSTANCES = [
    "https://pipedapi.ducks.party",
    "https://api.piped.private.coffee",
]


async def _fetch_via_piped(video_id: str, cache_key: str,
                           deadline: float | None = None) -> dict | None:
    global _SELF_LAST_REASON
    try:
        cl = await get_client()
        for base in _PIPED_INSTANCES:
            _timeout = _budget_timeout(deadline, 6.0)
            if _timeout is None:
                _SELF_LAST_REASON = "budget_exceeded"
                return None
            try:
                r = await cl.get(
                    f"{base}/streams/{video_id}",
                    headers={"User-Agent": _BROWSER_UA,
                             "Accept": "application/json"},
                    timeout=httpx.Timeout(_timeout))
                if r.status_code != 200:
                    _SELF_LAST_REASON = f"piped_http_{r.status_code}"
                    continue
                out = _parse_piped(r.json())
                if out and _has_stream_url(out):
                    _route_record_success("piped")
                    _self_cache_put(cache_key, out)
                    _SELF_LAST_REASON = ""
                    return out
                _SELF_LAST_REASON = "piped_no_stream_url"
            except Exception as e:
                _SELF_LAST_REASON = f"piped_{type(e).__name__}"
                continue
        _route_record_failure("piped")
        return None
    except Exception as e:
        _route_record_failure("piped")
        _SELF_LAST_REASON = f"piped_{type(e).__name__}"
        return None


# ── ダウンロード用バリエーション（v2.69） ─────────────────────────────
# owner要望「david cyrilのダウンロードに限らず、ダウンロード全般が
# 動画と音声がセットになったダウンロード欄が表示されない。360pだけ
# でなく、バリエーションを増やす。サムネイルの取得はいらない」。
# 原因は取得元ごとに返る形式が偏ること：DavidCyrilは360p統合1本、
# Prexzy等は映像のみ／音声のみ、dlstreamのサーバー側経路はadaptive
# のみ、という具合で「音声+動画セット」欄が消えたり360pだけに
# なったりしていた。対策としてダウンロード専用に、画質を指定して
# 統合ファイルを作れるCobaltへ144p〜1080pとMP3（320/128kbps）を
# 並行に問い合わせ、既存の形式一覧へマージする。再生チェーンには
# 触らない（再生開始速度・経路順は不変）。Cobaltが全滅したときは
# Prince（720p統合）とDavidCyril（360p統合）で最低限の統合欄を出す。
# レベル制限は応答時の _limit_formats_for_role が従来通りかけるため、
# キャッシュは制限前の全バリエーションで持つ（dlstreamと同じ方式）。
_DL_VAR_CACHE: dict = {}
_DL_VAR_TTL = 180
_DL_VAR_CACHE_MAX = 200
_DL_VAR_QUALITIES = (1080, 720, 480, 360, 240, 144)
_DL_VAR_AUDIO_KBPS = (320, 128)


def _cobalt_filename_height(filename: str, fallback: int = 0) -> int:
    """Cobaltのファイル名「… (720p, h264).mp4」から実際の高さを取る。
    1080p指定でも元動画が720pまでなら720pで返るため、指定値ではなく
    実物をラベルにする（重複した画質行を出さないため）。"""
    m = re.search(r"\((\d{3,4})p[,)]", str(filename or ""))
    return int(m.group(1)) if m else fallback


def _cobalt_variation_entry(url: str, filename: str, requested: int) -> dict:
    height = _cobalt_filename_height(filename, requested)
    label = f"{height}p" if height else f"{requested}p"
    return {
        "url": url, "itag": "", "type": "video/mp4",
        "quality": label, "qualityLabel": label, "fps": 30,
        "size": "", "bitrate": "0", "container": "mp4",
        "encoding": "H.264", "dlSource": "Cobalt", "dlDirect": True,
    }


def _cobalt_audio_entry(url: str, kbps: int) -> dict:
    return {
        "url": url, "itag": "", "type": "audio/mpeg",
        "quality": "", "qualityLabel": "", "fps": 0,
        "size": "", "bitrate": str(kbps * 1000), "container": "mp3",
        "encoding": "MP3", "dlSource": "Cobalt", "dlDirect": True,
    }


def _merge_dl_variations(out: dict, variations: dict | None) -> dict:
    """形式一覧へダウンロード用バリエーションをマージする（純粋関数）。
    統合形式は画質の重複を除いて高い順に、MP3は音声一覧の先頭へ。
    既存の統合形式（googlevideo等）は、同じ画質のバリエーションが
    無いときだけ残す。"""
    if not isinstance(out, dict) or not variations:
        return out
    var_fs = [f for f in (variations.get("formatStreams") or [])
              if isinstance(f, dict) and f.get("url")]
    var_af = [f for f in (variations.get("adaptiveFormats") or [])
              if isinstance(f, dict) and f.get("url")]
    if var_fs:
        seen_heights = {_fmt_height(f) for f in var_fs} - {0}
        seen_urls = {f["url"] for f in var_fs}
        kept = []
        for f in out.get("formatStreams") or []:
            if not isinstance(f, dict) or not f.get("url"):
                continue
            if f["url"] in seen_urls:
                continue
            h = _fmt_height(f)
            if h and h in seen_heights:
                continue
            kept.append(f)
        merged = var_fs + kept
        merged.sort(key=lambda f: _fmt_height(f), reverse=True)
        out["formatStreams"] = merged
    if var_af:
        existing = [f for f in (out.get("adaptiveFormats") or [])
                    if isinstance(f, dict)]
        have = {(f.get("container"), str(f.get("bitrate")))
                for f in existing if f.get("container") == "mp3"}
        add = [f for f in var_af
               if (f.get("container"), str(f.get("bitrate"))) not in have]
        out["adaptiveFormats"] = add + existing
    return out


async def _cobalt_one_variation(video_id: str, payload: dict,
                                deadline: float) -> tuple[str, str] | None:
    """Cobalt 1件分（画質1つ／音声1つ）。インスタンスを順に試し、
    最初にURLが返ったものを (url, filename) で返す。"""
    try:
        cl = await get_client()
    except Exception:
        return None
    # バリエーションは8ジョブ並行のため、空tunnelの多いxenonを
    # 先に踏むと確認の往復が8倍になる。実測で中身があった
    # liubquantiを先に試す。
    for base in (_COBALT_INSTANCES[1], _COBALT_INSTANCES[0],
                 _COBALT_INSTANCES[2]):
        _timeout = _budget_timeout(deadline, 6.0)
        if _timeout is None:
            return None
        try:
            r = await cl.post(
                f"{base}/",
                json={"url": f"https://www.youtube.com/watch?v={video_id}",
                      **payload},
                headers={"User-Agent": _BROWSER_UA,
                         "Accept": "application/json"},
                timeout=httpx.Timeout(_timeout))
            if r.status_code != 200:
                continue
            data = r.json()
            if data.get("status") in ("tunnel", "redirect") and data.get("url"):
                if await _cobalt_tunnel_alive(cl, data["url"], deadline):
                    return data["url"], str(data.get("filename") or "")
                continue
        except Exception:
            continue
    return None


async def _fetch_dl_variations(video_id: str) -> dict:
    """ダウンロード用バリエーション一式（制限前）。失敗しても空の
    一覧を返し、呼び出し側の既存表示を壊さない。"""
    now = time.time()
    hit = _DL_VAR_CACHE.get(video_id)
    if hit and now - hit[0] < _DL_VAR_TTL:
        return copy.deepcopy(hit[1])
    deadline = time.monotonic() + 14.0
    jobs = [("video", q, {"videoQuality": str(q)})
            for q in _DL_VAR_QUALITIES]
    jobs += [("audio", kbps, {"downloadMode": "audio",
                               "audioFormat": "mp3",
                               "audioBitrate": str(kbps)})
             for kbps in _DL_VAR_AUDIO_KBPS]
    results = await asyncio.gather(
        *[_cobalt_one_variation(video_id, payload, deadline)
          for _kind, _val, payload in jobs],
        return_exceptions=True)
    format_streams: list[dict] = []
    adaptive: list[dict] = []
    seen_heights: set[int] = set()
    for (kind, val, _payload), res in zip(jobs, results):
        if not res or isinstance(res, BaseException):
            continue
        url, filename = res
        if kind == "video":
            entry = _cobalt_variation_entry(url, filename, val)
            h = _fmt_height(entry)
            if h and h in seen_heights:
                continue
            seen_heights.add(h)
            format_streams.append(entry)
        else:
            adaptive.append(_cobalt_audio_entry(url, val))
    if not format_streams:
        # Cobalt全滅時の最低限：Prince 720p＋DavidCyril 360pの統合。
        fb_deadline = time.monotonic() + 12.0
        prince, david = await asyncio.gather(
            _fetch_via_prince(video_id, f"{video_id}|prince", fb_deadline),
            _fetch_via_davidcyril(video_id, f"{video_id}|davidcyril",
                                  fb_deadline),
            return_exceptions=True)
        for src, res in (("Prince", prince), ("DavidCyril", david)):
            if not res or isinstance(res, BaseException):
                continue
            for f in res.get("formatStreams") or []:
                if not f.get("url"):
                    continue
                h = _fmt_height(f)
                if h and h in seen_heights:
                    continue
                seen_heights.add(h)
                entry = dict(f)
                entry["dlSource"] = src
                entry["dlDirect"] = True
                format_streams.append(entry)
    format_streams.sort(key=lambda f: _fmt_height(f), reverse=True)
    out = {"formatStreams": format_streams, "adaptiveFormats": adaptive,
           "_source": "dl-variations"}
    if format_streams or adaptive:
        _cache_put_capped(_DL_VAR_CACHE, video_id,
                          (time.time(), copy.deepcopy(out)),
                          _DL_VAR_CACHE_MAX)
    return out


async def _enrich_dlstream_variations(out: dict, video_id: str) -> dict:
    """dlstreamの結果へバリエーションを足す。失敗時は元のまま返す。"""
    try:
        variations = await _fetch_dl_variations(video_id)
        return _merge_dl_variations(out, variations)
    except Exception:
        return out


@router.get("/api/dl-variations/{video_id}")
async def api_dl_variations(video_id: str, request: Request):
    """視聴画面のダウンロードモーダル用。再生データが映像のみ／
    360pのみでも、音声+動画セットの画質バリエーションを出す。"""
    if not _YDL_ID_RE.match(video_id or ""):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    from routers.vip import _tier_of

    tier = await _tier_of(request)
    await _free_stream_delay(tier)
    # v2.70: 視聴画面のダウンロード欄でも取得元を選べる。
    source = _dl_source_of(request)
    if source == "auto":
        variations = await _fetch_dl_variations(video_id)
    else:
        variations = await _fetch_dl_source(video_id, source)
        if variations is None:
            label = _DL_SOURCE_LABELS[source]
            return JSONResponse(
                {"error": f"取得元「{label}」では取得できませんでした。"},
                status_code=502)
    return JSONResponse(
        _limit_formats_for_role(variations, tier,
                                emergency=await is_emergency()))


# v2.61: Acethinker / Freemake の個別選択用エンドポイント（owner要望）。
# 取得元選択欄で RapidAPI の代わりにこの2つを個別に選べるようにした。
# 旧 RapidAPI と同じく全ティアで使え、一般ティアの遅延・形式制限は
# 他の取得元と揃える。結果は経路別キーで _SELF_CACHE にも入るため、
# auto チェーン側とキャッシュを共有する。
async def _api_named_stream(video_id: str, request: Request, name: str):
    if not _YDL_ID_RE.match(video_id or ''):
        return JSONResponse({'error': 'invalid video id'}, status_code=400)
    from routers.vip import _tier_of
    tier = await _tier_of(request)
    await _free_stream_delay(tier)
    cache_key = f"{video_id}|{name}"
    hit = _SELF_CACHE.get(cache_key)
    if hit and time.time() - hit[0] < (hit[2] if len(hit) > 2 else _SELF_TTL):
        out = hit[1]
    else:
        fetch = _NAMED_FETCHERS[name]
        out = await fetch(video_id, cache_key, time.monotonic() + 16.0)
    if not out:
        return JSONResponse({'error': f'{name} fetch failed',
                             'reason': _SELF_LAST_REASON or 'unknown'},
                            status_code=502)
    return JSONResponse(
        _limit_formats_for_role(out, tier, emergency=await is_emergency()),
        headers={'X-Instance-Used': name})


@router.get("/api/acethinkerstream/{video_id}")
async def api_acethinker_stream(video_id: str, request: Request):
    return await _api_named_stream(video_id, request, "acethinker")


@router.get("/api/freemakestream/{video_id}")
async def api_freemake_stream(video_id: str, request: Request):
    return await _api_named_stream(video_id, request, "freemake")


# v2.62: 追加取得元の個別選択用エンドポイント（付随箇所も全部そろえる）。
_NAMED_FETCHERS = {
    "acethinker": _fetch_via_acethinker,
    "freemake": _fetch_via_freemake,
    "cobalt": _fetch_via_cobalt,
    "prince": _fetch_via_prince,
    "davidcyril": _fetch_via_davidcyril,
    "prexzy": _fetch_via_prexzy,
    "piped": _fetch_via_piped,
    "typetype": _fetch_via_typetype,
}


@router.get("/api/cobaltstream/{video_id}")
async def api_cobalt_stream(video_id: str, request: Request):
    return await _api_named_stream(video_id, request, "cobalt")


@router.get("/api/princestream/{video_id}")
async def api_prince_stream(video_id: str, request: Request):
    return await _api_named_stream(video_id, request, "prince")


@router.get("/api/davidcyrilstream/{video_id}")
async def api_davidcyril_stream(video_id: str, request: Request):
    return await _api_named_stream(video_id, request, "davidcyril")


@router.get("/api/prexzystream/{video_id}")
async def api_prexzy_stream(video_id: str, request: Request):
    return await _api_named_stream(video_id, request, "prexzy")


@router.get("/api/pipedstream/{video_id}")
async def api_piped_stream(video_id: str, request: Request):
    return await _api_named_stream(video_id, request, "piped")


@router.get("/api/typetypestream/{video_id}")
async def api_typetype_stream(video_id: str, request: Request):
    return await _api_named_stream(video_id, request, "typetype")


async def _fetch_via_vercel(video_id: str, cache_key: str, deadline: float | None = None) -> dict | None:
    """Vercel Edge 経由の自作プレイヤー API で取得する。

    v1.46 で再生チェーンから外したが、v1.48 でユーザーの指示により
    auto の2番目として復活。エッジ側（vercel-edge/api/yt/player）は
    Worker の /api/yt/player と同じ形を返し、環境変数
    VERCEL_API_BASE_URL が未設定の間はこの経路は動かない。
    Vercel の出口 IP は bot 判定が厳しく通らない動画も多いが、
    失敗したら次の経路へ進むだけなので害はない。"""
    global _SELF_LAST_REASON
    vercel_base = os.environ.get("VERCEL_API_BASE_URL", "").strip().rstrip("/")
    if not vercel_base:
        _SELF_LAST_REASON = "vercel_not_configured"
        return None
    try:
        cl = await get_client()
        _timeout = _budget_timeout(deadline, 8.0)  # v2.01: 16→8秒（失敗時の待ち短縮）
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            return None
        r = await cl.get(f"{vercel_base}/api/yt/player/{video_id}", timeout=httpx.Timeout(_timeout))
        if r.status_code == 429:
            _route_record_failure("vercel")
        elif r.status_code == 200:
            _route_record_success("vercel")
        if r.status_code == 200:
            data = r.json()
            ps = data.get("playabilityStatus") or {}
            status = ps.get("status")
            if status in ("OK", None):
                sd = data.get("streamingData") or {}
                if sd.get("formats") or sd.get("adaptiveFormats"):
                    out = _ny({"formats": sd.get("formats") or [], "adaptiveFormats": sd.get("adaptiveFormats") or []}, source="innertube-self-vercel")
                    if _has_stream_url(out):
                        out["title"] = ((data.get("videoDetails") or {}).get("title")) or ""
                        _self_cache_put(cache_key, out)
                        _SELF_LAST_REASON = ""
                        return out
                    _SELF_LAST_REASON = "vercel_no_stream_url"
                    return None
                # v1.59 (N-Major): ライブ動画は formats/adaptiveFormats が
                # 空でマニフェストだけを返すことがある。その場合は
                # マニフェストを形式1本として合成する。
                manifest = _manifest_entry(sd)
                if manifest:
                    out = _ny({"formats": [manifest], "adaptiveFormats": []}, source="innertube-self-vercel")
                    if _has_stream_url(out):
                        out["title"] = ((data.get("videoDetails") or {}).get("title")) or ""
                        out["isLive"] = True
                        # マニフェストには有効期限があるためキャッシュしない。
                        _SELF_LAST_REASON = ""
                        return out
                    _SELF_LAST_REASON = "vercel_no_stream_url"
                    return None
            _SELF_LAST_REASON = f"vercel_playability_{str(status).lower()}"
            return None
        _SELF_LAST_REASON = f"vercel_http_{r.status_code}"
    except Exception:
        _route_record_failure("vercel")
    return None


_SELF_INFLIGHT: dict = {}


async def _fetch_self_innertube(video_id: str, route: str = "auto",
                                deadline: float | None = None,
                                exclude: str = "") -> dict | None:
    """自前 Innertube（ANDROID）でストリーム情報を取得する。v1.8で複数
    クライアント＋実機 UA ヘッダ＋失敗理由の記録を追加。

    v1.46 経路再設計：
    - 経路は単一選択（cloudflare／gas／self）。再生ページのラジオで
      選んだ経路だけを使う（旧 v1.71 の「選択経路→旧順フォールバック」
      は廃止）。
    - Vercel 経由は削除した（2026-12-11 実測で 4本中3本が恒常的に
      no_streaming_data。出口 IP が bot 判定されている疑い）。

    v1.48 優先順位変更（ユーザー指示）：
    - route="auto"（API の既定・未指定時）の直列フェイルオーバーは
      自前Innertube（直結）→ Vercel → Cloudflare → GAS の順にした。
      Vercel は2番目として復活（失敗したら次へ進むだけ）。
    - あわせて各経路の成功判定を「URL 入りの形式があること」までに
      厳しくした（_has_stream_url）。cipher のみの応答でチェーンが
      止まり、前端が終端エラーを出す問題への対処。
    - GAS は動画依存の not playable があるため最終フォールバック位置。
    - v1.45 の Cloudflare／Vercel 並列レースは廃止（並列は bot認証と
      並列のみ、というユーザー方針）。代わりに、全経路が全滅したら
      3秒空けて1回だけチェーン全体を再試行する（直列）。Worker の
      未キャッシュ取得は bot 判定の揺れで間欠的に失敗し、時間を置くと
      成功する実績があるため。
    キャッシュは経路ごとに分ける。

    全体デッドライン（既定45秒）の中で再試行まで収める。従来は
    1周最大約51秒×2周＋3秒で、フロント50秒打ち切りを大きく超えて
    いた（サーバーが成功してもフロントは失敗扱い）。
    同一動画・同一経路の同時取得は single-flight で1本に合流させる
    （同時アクセスでフルチェーンが増幅し、Worker のレート制限を
    Render 出口IP共有で全員分消費するのを防ぐ）。"""
    if deadline is None:
        deadline = time.monotonic() + _ALTSTREAM_BUDGET
    key = (video_id, route, exclude)
    inflight = _SELF_INFLIGHT.get(key)
    if inflight is not None:
        try:
            return await asyncio.wait_for(
                asyncio.shield(inflight),
                timeout=max(0.1, deadline - time.monotonic()))
        except Exception:
            return None
    loop = asyncio.get_event_loop()
    fut: asyncio.Future = loop.create_future()
    _SELF_INFLIGHT[key] = fut
    try:
        out = await _fetch_self_innertube_once(video_id, route, deadline, exclude)
        if not out:
            remain = deadline - time.monotonic()
            if remain > 2.5:
                # 再試行の待ちも予算内。残りが少ないときは待ちを縮め、
                # 2周目に最低2秒は残す。
                await asyncio.sleep(min(3.0, remain - 2.0))
                out = await _fetch_self_innertube_once(video_id, route, deadline, exclude)
        if not fut.done():
            fut.set_result(out)
        return out
    except asyncio.CancelledError:
        # 合流待ち側までキャンセル扱いにしない（None を返して
        # 次の経路へ進めるようにする）。
        if not fut.done():
            fut.set_result(None)
        raise
    except BaseException as exc:
        if not fut.done():
            fut.set_exception(exc)
            try:
                fut.exception()
            except BaseException:
                pass
        raise
    finally:
        if _SELF_INFLIGHT.get(key) is fut:
            _SELF_INFLIGHT.pop(key, None)


async def _fetch_self_innertube_once(video_id: str, route: str = "auto",
                                     deadline: float | None = None,
                                     exclude: str = "") -> dict | None:
    """_fetch_self_innertube の1回分。選んだ経路だけを使う。"""
    now = time.time()
    cache_key = video_id if route == "auto" else f"{video_id}|{route}"
    hit = _SELF_CACHE.get(cache_key)
    if hit and now - hit[0] < (hit[2] if len(hit) > 2 else _SELF_TTL):
        return hit[1]
    # 単一経路指定時は劣化応答でも他経路へ逃げない（SVIP の単一選択仕様）。
    # 劣化の短 TTL キャッシュだけが効き、期限切れ後に取り直す。
    # v2.59: 再生経路から Cloudflare を外した（owner要望）。旧設定や
    # API で route=cloudflare が来ても Worker は使わずインスタンスへ寄せる。
    if route == "cloudflare":
        return await _fetch_via_instance(video_id, cache_key, deadline)
    if route == "instance":
        return await _fetch_via_instance(video_id, cache_key, deadline)
    if route == "acethinker":
        return await _fetch_via_acethinker(video_id, cache_key, deadline)
    if route == "freemake":
        return await _fetch_via_freemake(video_id, cache_key, deadline)
    if route in _NAMED_FETCHERS:
        return await _NAMED_FETCHERS[route](video_id, cache_key, deadline)
    if route == "gas":
        return await _fetch_via_gas(video_id, cache_key, deadline)
    if route == "self":
        return await _fetch_via_direct(video_id, cache_key, deadline)
    if route == "orangepi":
        # v2.71: Orange Pi（自宅）専用の個別選択。外部インスタンスを
        # 使わず、このサーバー（Pi上なら自宅IP）からの自前Innertube
        # 直結のみで取得する。Pi停止中でRenderフォールバックが応答
        # している場合はRenderからの直結になる（接続層で遮断され
        # やすいため、その場合は altstream 側で auto へ逃がす）。
        out = await _fetch_via_direct(video_id, cache_key, deadline)
        if out:
            out = dict(out)
            out["_source"] = "orangepi"
        return out
    # v2.01: auto の順序を実測成功率順に変更（インスタンス → GAS →
    # Vercel → 直結）。従来は本番で接続層遮断が確定している直結と
    # 成功率の低い Vercel を先に踏み、最も成功するインスタンス経路
    # と GAS が後段で予算切れになることがあった（「GASが開かない」
    # 「遅い」の主因）。輸送層で失敗した経路はクールダウン中だけ
    # 飛ばす。全部クールダウン中なら期限が一番早い経路だけを
    # プローブとして試す。exclude は単一経路失敗時に altstream が
    # auto へ逃がす際、失敗済み経路を再試行しないため。
    # v2.56: Cloudflare Worker を auto の先頭に復活（実測 6/8）。
    # v2.57: 公開インスタンス43件の実測で yt.chocolatemoo53.com が
    # 8/8 成功と回復していたため、データセンターIPでbot判定に弱い
    # Cloudflare より前にインスタンス経路を戻し、Cloudflare は
    # 2秒ヘッジの予備に回した（owner指摘 2026-12-16）。
    # v2.59: owner要望「cloudflareがずっと入ってくる」「invが神じゃ」
    # を受け、Cloudflare を再生チェーンから完全に外した。検索・認証・
    # チャット・要望保存等の Worker 利用は従来通り残す。
    # v2.60: yt-proxy（新しいチョコチューブ v1.50）で追加された
    # Acethinker / Freemake を実装し、インスタンスの次に置いた
    # （2026-12-18実測 通常動画4/4ずつ、googlevideo直URL）。
    # v2.62: 実測で使えたダウンローダー系を Freemake の後ろに追加
    # （cobalt→prince→davidcyril→prexzy→piped）。既存の順序は壊さない。
    # v2.63: owner要望「速度早いじゅんにして」。全取得元を同じ動画5本で
    # 実測し直し（2026-12-19）、成功率と応答時間（中央値）で並び替えた。
    # cobalt 5/5・0.44秒 / instance 4/5・1.55秒 / freemake 2/5・1.44秒
    # （失敗は0.4秒で速い）/ prince 4/5・2.59秒 / piped 1/5・1.38秒 /
    # davidcyril 5/5だが360p劣化のみ・3.09秒 / gas 1/5・2.65秒 /
    # vercel 1/5・2.38秒 / acethinker 1/5・失敗時12秒待ち /
    # prexzy 0/5・失敗時約13秒待ち / self はVMからは0.32秒・5/5だが
    # 本番Renderからは接続層遮断が確定済みのため最後のまま。
    # 成功率が低くても失敗が速いものは前に、失敗待ちが長いもの
    # （acethinker/prexzy）は後段に置き、実効速度を最速にする。
    # 2026-12-20夜 再実測（通常動画5本、VM出口）: cobalt 5/5・0.70秒、
    # instance 5/5・1.28秒、freemake 5/5・0.87秒、prince 4/5・3.29秒、
    # acethinker 5/5非劣化・3.75秒まで回復、typetype 4/5・5.01秒、
    # davidcyril 5/5だが360p劣化のみ・3.80秒、piped 1/5、
    # prexzy 0/5・失敗14.4秒（2回連続）。acethinkerをヘッジ群へ昇格し、
    # typetypeを前へ、davidcyrilは劣化安全網として後段へ。
    # prexzyはautoから外す（個別選択は残す。失敗待ちが後段を潰すため）。
    # v2.73: owner要望「再生も全て自前で完結させようぜ？」を
    # 「自前を最優先にして外部は予備に残して」と確定（2026-12-23）。
    # 自前Innertube直結（self）を先頭・即時開始にし、外部経路は
    # 短いヘッジ遅延で並行開始する予備にする。自前が速く取れれば
    # 外部は開始しない／勝者にならない。自前が失敗・遅延した場合は
    # 外部が既に走っているため再生開始を大きく遅らせない。
    # prexzy は従来通り auto から除外（個別選択のみ）。
    routes = [
        ("self", _fetch_via_direct),
        ("cobalt", _fetch_via_cobalt),
        ("instance", _fetch_via_instance),
        ("freemake", _fetch_via_freemake),
        ("prince", _fetch_via_prince),
        ("acethinker", _fetch_via_acethinker),
        ("piped", _fetch_via_piped),
        ("typetype", _fetch_via_typetype),
        ("gas", _fetch_via_gas),
        ("vercel", _fetch_via_vercel),
        ("davidcyril", _fetch_via_davidcyril),
    ]
    _exclude = exclude
    routes = [(n, fn) for n, fn in routes if n != _exclude]
    active = [(name, fn) for name, fn in routes if not _route_cooling(name)]
    if not active:
        active = [min(routes,
                      key=lambda r: _ROUTE_HEALTH.get(r[0], {}).get("until", 0))]
    # v2.08: 劣化応答（itag 18 のみ・360p 以下統合のみ・音声なし等）は
    # 即確定せず次の経路も試し、形式をマージする。全体デッドライン
    # （既定45秒）は従来通りで、劣化で次を試す場合も予算内に収める
    # （各経路のタイムアウトは残り予算で頭打ち）。全経路が劣化／失敗
    # なら、統合済みの最良の劣化結果を最後の砦として返す。
    best = None

    def _absorb(out):
        """結果を取り込み、確定（非劣化）ならその結果を返す。"""
        nonlocal best
        if not out or not _has_stream_url(out):
            return None
        if best is None:
            if not _is_degraded_stream(out):
                return out
            best = out
            return None
        best = _merge_stream_results(best, out)
        if not _is_degraded_stream(best):
            _self_cache_put(cache_key, best)
            return best
        return None

    # v2.23 高速化＋安定化: 先頭が返らなければ次を並行で開始する
    # ヘッジ付きレース。どちらか非劣化で返れば勝ち、劣化はマージ
    # して残りを待つ。全滅なら従来通り直列の残りへ進む。
    # v2.63: 速度順に合わせて先頭4経路を段階ヘッジにした。
    # cobalt と instance は即時同時開始（最速・高成功率の2つ）、
    # freemake は0.8秒、prince は1.6秒待っても勝者がいなければ
    # 開始する。失敗で枠が空いたらヘッジ待ちをせず次を即開始。
    # 勝者が速く決まれば後段は開始しない（負荷・帯域の節約）。
    # v2.65: 2026-12-19夜の再実測（通常動画5本）で freemake が
    # 5/5・中央値0.47秒まで回復していたため即時開始に格上げ。
    # prince は4/5・中央値2.52秒で、勝者がいない場合の到達を
    # 早めるためヘッジを1.6秒→1.0秒に短縮。帯域は無制限扱いの
    # owner指示（2026-12-19）により、並行開始の増加は許容する。
    # v2.73: 自前（self）即時開始、外部は予備として短い遅延で開始。
    # 自前が即失敗した場合は下の「枠が空いたら即開始」で外部が
    # 遅延を待たずに始まるため、失敗待ちの上乗せはほぼ無い。
    _HEDGE_DELAYS = {"self": 0.0, "cobalt": 0.8, "instance": 0.8,
                     "freemake": 1.0, "prince": 1.8,
                     "acethinker": 2.8}
    _hedge_group = [(n, fn) for n, fn in active if n in _HEDGE_DELAYS]
    rest = [(n, fn) for n, fn in active if n not in _HEDGE_DELAYS]
    if len(_hedge_group) >= 2:
        _tasks = {}
        _pending = list(_hedge_group)
        _started = time.monotonic()

        def _start_due(force=False):
            while _pending:
                _name, _fn = _pending[0]
                if not force and time.monotonic() - _started < _HEDGE_DELAYS[_name]:
                    break
                if deadline is not None and deadline - time.monotonic() <= 0.2:
                    break
                _pending.pop(0)
                _tasks[asyncio.ensure_future(
                    _fn(video_id, cache_key, deadline))] = _name
                if force:
                    break

        try:
            _start_due()
            while _tasks or _pending:
                if not _tasks:
                    _start_due(force=True)
                    if not _tasks:
                        break
                _wait = None
                if deadline is not None:
                    _wait = max(0.0, deadline - time.monotonic())
                if _pending:
                    _next_at = _started + _HEDGE_DELAYS[_pending[0][0]]
                    _hedge_wait = max(0.0, _next_at - time.monotonic())
                    _wait = _hedge_wait if _wait is None else min(_wait, _hedge_wait)
                _done, _ = await asyncio.wait(
                    set(_tasks), timeout=_wait,
                    return_when=asyncio.FIRST_COMPLETED)
                if not _done:
                    if deadline is not None and deadline - time.monotonic() <= 0.2:
                        break
                    _start_due()
                    continue
                for _task in _done:
                    _tasks.pop(_task, None)
                    try:
                        _out = _task.result()
                    except asyncio.CancelledError:
                        _out = None
                    except Exception:
                        _out = None
                    _final = _absorb(_out)
                    if _final is not None:
                        return _final
                # 失敗／劣化で枠が空いたらヘッジを待たず次を即開始
                if _pending and len(_tasks) < 2:
                    _start_due(force=True)
        finally:
            for _task in list(_tasks):
                _task.cancel()
            if _tasks:
                await asyncio.gather(*_tasks, return_exceptions=True)
    else:
        rest = active
    for _name, fn in rest:
        if deadline is not None and deadline - time.monotonic() <= 0.2:
            break
        out = await fn(video_id, cache_key, deadline)
        _final = _absorb(out)
        if _final is not None:
            return _final
    if best is not None:
        # 劣化のまま確定。短 TTL でだけキャッシュし、次回取り直せるようにする。
        _self_cache_put(cache_key, best)
        return best
    return None


async def _fetch_via_worker(video_id: str, cache_key: str, deadline: float | None = None) -> dict | None:
    """Cloudflare Worker（abe）の自作プレイヤー API で取得する。

    v2.18 で再生経路から外したが、2026-12-16 実測で主経路の
    Invidious インスタンスが全滅（403/404）し、GAS も bot 判定で
    全滅、Worker だけが 6/8 成功したため、auto チェーンの先頭に
    復活させる（見れること最優先）。形式 URL は googlevideo 直 URL
    のため Render 帯域を通らない。"""
    global _SELF_LAST_REASON
    base = os.environ.get("VIP_WORKER_URL", "").strip().rstrip("/") or "https://abe.abehiroshi-cheap.workers.dev"
    try:
        cl = await get_client()
        _timeout = _budget_timeout(deadline, 10.0)
        if _timeout is None:
            _SELF_LAST_REASON = "budget_exceeded"
            return None
        r = await cl.get(f"{base}/api/yt/player/{video_id}", timeout=httpx.Timeout(_timeout))
        if r.status_code == 429:
            _route_record_failure("cloudflare")
        elif r.status_code == 200:
            _route_record_success("cloudflare")
        if r.status_code == 200:
            data = r.json()
            ps = data.get("playabilityStatus") or {}
            status = ps.get("status")
            if status in ("OK", None):
                sd = data.get("streamingData") or {}
                if sd.get("formats") or sd.get("adaptiveFormats"):
                    out = _ny({"formats": sd.get("formats") or [], "adaptiveFormats": sd.get("adaptiveFormats") or []}, source="innertube-self-worker")
                    if _has_stream_url(out):
                        out["title"] = ((data.get("videoDetails") or {}).get("title")) or ""
                        _self_cache_put(cache_key, out)
                        _SELF_LAST_REASON = ""
                        return out
                    _SELF_LAST_REASON = "worker_no_stream_url"
                    return None
                manifest = _manifest_entry(sd)
                if manifest:
                    out = _ny({"formats": [manifest], "adaptiveFormats": []}, source="innertube-self-worker")
                    if _has_stream_url(out):
                        out["title"] = ((data.get("videoDetails") or {}).get("title")) or ""
                        out["isLive"] = True
                        _SELF_LAST_REASON = ""
                        return out
                    _SELF_LAST_REASON = "worker_no_stream_url"
                    return None
            _SELF_LAST_REASON = f"worker_playability_{str(status).lower()}"
            return None
        _SELF_LAST_REASON = f"worker_http_{r.status_code}"
    except Exception:
        _route_record_failure("cloudflare")
    return None


async def _fetch_via_gas(video_id: str, cache_key: str, deadline: float | None = None) -> dict | None:
    """GAS 中継だけで取得する（v1.46 で _fetch_via_self から分離）。"""
    global _SELF_LAST_REASON
    # v1.10: GAS 中継（Google Apps Script の UrlFetchApp から youtubei を叩く。
    # Render から youtubei への直結は接続層で遮断されるが、Google の IP からは
    # 通ると期待できる。Render 環境変数 GAS_INNERTUBE_URL にウェブアプリの
    # exec URL を設定すると有効になる。未設定なら None。GAS の応答は
    # 既に _ny 互換の簡易形。
    gas_url = os.environ.get("GAS_INNERTUBE_URL", "").strip().rstrip("/")
    if gas_url:
        try:
            # v1.45 高速化：共有クライアントを使う（理由は _fetch_via_worker と同じ）。
            cl = await get_client()
            _timeout = _budget_timeout(deadline, 10.0)
            if _timeout is None:
                _SELF_LAST_REASON = "budget_exceeded"
                return None
            r = await cl.get(gas_url, params={"videoId": video_id}, timeout=httpx.Timeout(_timeout))
            if r.status_code == 429:
                _route_record_failure("gas")
                _SELF_LAST_REASON = "gas_http_429"
                return None
            r.raise_for_status()
            data = r.json()
            if isinstance(data, dict) and data.get("error"):
                _SELF_LAST_REASON = f"gas_{data.get('error')}"
                return None
            fs = data.get("formatStreams") or []
            af = data.get("adaptiveFormats") or []
            if not fs and not af:
                _SELF_LAST_REASON = "gas_no_streams"
                return None
            if not any((f or {}).get("url") for f in fs + af):
                # v1.48: URL の無い形式だけでは成功扱いにしない。
                _SELF_LAST_REASON = "gas_no_stream_url"
                return None
            out = {"formatStreams": fs, "adaptiveFormats": af, "_source": "gas-innertube",
                   "title": data.get("title") or ""}
            _route_record_success("gas")
            _self_cache_put(cache_key, out)
            _SELF_LAST_REASON = ""
            return out
        except httpx.TimeoutException:
            _route_record_failure("gas")
            _SELF_LAST_REASON = "gas_timeout"
            return None
        except httpx.HTTPStatusError as e:
            if e.response.status_code == 429:
                _route_record_failure("gas")
            _SELF_LAST_REASON = f"gas_http_{e.response.status_code}"
            return None
        except Exception as e:
            _route_record_failure("gas")
            _SELF_LAST_REASON = f"gas_error_{type(e).__name__}"
            return None
    _SELF_LAST_REASON = "gas_not_configured"
    return None


async def _fetch_via_direct(video_id: str, cache_key: str, deadline: float | None = None) -> dict | None:
    """直結（Render から YouTube の player API へ直接 POST）で取得する
    （v1.46 で _fetch_via_self から分離）。接続層で遮断されることが
    確定済みのため、タイムアウト／bot 判定が続いたら5分間休止する
    ネガティブキャッシュ（_SELF_DISABLED_UNTIL）は従来通り。"""
    global _SELF_LAST_REASON, _SELF_DISABLED_UNTIL
    if _self_innertube_disabled():
        _SELF_LAST_REASON = "temporarily_disabled_ip_block_suspected"
        return None
    last_reason = "unknown"
    # 試行順：youtube.com×20.10.38 → googleapis×20.10.38 → youtube.com×20.09.36
    attempts = [
        (_SELF_HOSTS[0], *_SELF_CLIENTS[0]),
        (_SELF_HOSTS[1], *_SELF_CLIENTS[0]),
        (_SELF_HOSTS[0], *_SELF_CLIENTS[1]),
    ]
    # v1.45 高速化：試行ごとにクライアントを作らず共有クライアントを使う。
    cl = await get_client()
    for url, client_name, client_ver, ua in attempts:
        _timeout = _budget_timeout(deadline, _SELF_ATTEMPT_TIMEOUT)
        if _timeout is None:
            last_reason = "budget_exceeded"
            break
        try:
            r = await cl.post(
                url,
                params={"key": _SELF_INNERTUBE_KEY},
                json={
                    "context": {"client": {"clientName": client_name, "clientVersion": client_ver, "androidSdkVersion": 30, "hl": "en", "gl": "US"}},
                    "videoId": video_id,
                    "contentCheckOk": True,
                    "racyCheckOk": True,
                },
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": ua,
                    "Accept-Language": "en-US,en;q=0.9",
                    "X-YouTube-Client-Name": "3",
                    "X-YouTube-Client-Version": client_ver,
                },
                timeout=httpx.Timeout(_timeout),
            )
            if r.status_code == 429:
                last_reason = "http_429_rate_limited"
                continue
            r.raise_for_status()
            data = r.json()
            ps = data.get("playabilityStatus") or {}
            status = ps.get("status")
            if status == "LOGIN_REQUIRED":
                last_reason = "login_required_sign_in_to_confirm_not_bot"
                continue
            if status not in ("OK", None):
                last_reason = f"playability_{str(status).lower()}"
                continue
            sd = data.get("streamingData") or {}
            if not sd.get("formats") and not sd.get("adaptiveFormats"):
                last_reason = "no_streaming_data"
                continue
            out = _ny({"formats": sd.get("formats") or [], "adaptiveFormats": sd.get("adaptiveFormats") or []}, source="innertube-self")
            if not _has_stream_url(out):
                last_reason = "no_stream_url_after_normalize"
                continue
            out["title"] = ((data.get("videoDetails") or {}).get("title")) or ""
            _self_cache_put(cache_key, out)
            _SELF_LAST_REASON = ""
            return out
        except httpx.TimeoutException:
            last_reason = "timeout"
        except httpx.HTTPStatusError as e:
            last_reason = f"http_{e.response.status_code}"
        except Exception as e:
            last_reason = f"error_{type(e).__name__}"
    _SELF_LAST_REASON = last_reason
    # タイムアウト／bot 判定が続いたら 5分だけ休止し、altstream を速くする
    if last_reason in ("timeout", "login_required_sign_in_to_confirm_not_bot", "http_429_rate_limited", "http_403"):
        _SELF_DISABLED_UNTIL = time.time() + _SELF_DISABLE_SECS
    try:
        print(f"[innertube-self] {video_id} failed: {last_reason}", flush=True)
    except Exception:
        pass
    return None


async def _effective_route(request: Request, route: str) -> str:
    """経路の単一選択はプレミアム限定機能（v1.46 レベル確定仕様）。
    プレミアム／owner 以外が route を指定しても auto（自前Innertube →
    Vercel → Cloudflare → GAS の自動フェイルオーバー。v1.48 で順序
    変更）に倒す。UI 側でも無効表示にするが、最終的な担保はここ
    （サーバー側）で行う。"""
    if route == "auto":
        return "auto"
    from routers.vip import _tier_of

    tier = await _tier_of(request)
    return route if tier in ("premium", "owner") else "auto"


@router.get("/api/selfstream/{video_id}")
async def api_self_stream(video_id: str, request: Request, route: str = "auto"):
    """自前 Innertube だけでストリームを取得する（診断・単体テスト用）。
    v1.46: ?route=cloudflare|gas|self で単一経路を指定できる。
    ただし経路の単一選択はプレミアム限定機能で、それ以外は auto に倒す。"""
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    if route not in ("auto", "cloudflare", "instance", "acethinker", "freemake", "cobalt", "prince", "davidcyril", "prexzy", "piped", "typetype", "gas", "self", "orangepi"):
        route = "auto"
    route = await _effective_route(request, route)
    from routers.vip import _tier_of as _tier_of_delay
    deadline = time.monotonic() + _ALTSTREAM_BUDGET
    # 一般レベルの通信制限（遅延）。他経路と揃える（以前はここだけ
    # 遅延が無く、selfstream 直叩きで迂回できた）。
    await _free_stream_delay(await _tier_of_delay(request))
    out = await _fetch_self_innertube(video_id, route=route, deadline=deadline)
    if not out:
        return JSONResponse({"error": "self innertube fetch failed", "reason": _SELF_LAST_REASON or "unknown"}, status_code=502)
    from routers.vip import _tier_of

    return JSONResponse(_limit_formats_for_role(out, await _tier_of(request), emergency=await is_emergency()), headers={"X-Instance-Used": out.get("_source") or "innertube-self"})


async def _fetch_alt_invidious(video_id: str, deadline: float | None = None) -> tuple[dict | None, str | None]:
    # v1.45 高速化：共有クライアントを使う（理由は _fetch_via_worker と同じ）。
    cl = await get_client()
    for base in _ALT_INVIDIOUS_INSTANCES:
        _timeout = _budget_timeout(deadline, _ALT_TIMEOUT)
        if _timeout is None:
            break
        try:
            r = await cl.get(f"{base}/api/v1/videos/{video_id}", timeout=httpx.Timeout(_timeout))
            r.raise_for_status()
            data = r.json()
            if isinstance(data, dict) and data.get("error"):
                continue
            fs = data.get("formatStreams") or []
            af = data.get("adaptiveFormats") or []
            if not fs and not af:
                continue
            # 他経路と同じく、URL 入りの形式が1本も無ければ失敗として
            # 次へ進める（cipher のみで終端エラーになるのを防ぐ）。
            if not any((f or {}).get("url") for f in fs + af if isinstance(f, dict)):
                continue
            out = {
                "formatStreams": fs,
                "adaptiveFormats": af,
                "_source": "invidious-alt",
                "_invidious_instance": base,
            }
            if data.get("title"):
                out["title"] = data["title"]
            _route_record_success("alt-invidious")
            return out, base
        except Exception:
            _route_record_failure("alt-invidious")
            continue
    return None, None


_FRESH_LAST: dict = {}
_FRESH_COOLDOWN = 20.0  # fresh 迂回の連打で上流を叩き続けないための下限間隔


def _evict_stream_caches(video_id: str) -> int:
    """v2.07: 再生リカバリ時に成功キャッシュ（死んだURL含む）を捨てる。

    alt（5分）と自前Innertube（30分）の両方から対象動画分を削除し、
    削除件数を返す。fresh 連打は動画あたり20秒に1回まで（それ未満は
    0を返して通常キャッシュ経路に倒す）。
    """
    now = time.time()
    if now - _FRESH_LAST.get(video_id, 0) < _FRESH_COOLDOWN:
        return 0
    _FRESH_LAST[video_id] = now
    if len(_FRESH_LAST) > 500:
        for k in sorted(_FRESH_LAST, key=_FRESH_LAST.get)[:100]:
            _FRESH_LAST.pop(k, None)
    removed = 0
    for cache in (_ALT_CACHE, _SELF_CACHE):
        for key in [k for k in cache if k == video_id or k.startswith(video_id + "|")]:
            cache.pop(key, None)
            removed += 1
    return removed


@router.get("/api/altstream/{video_id}")
async def api_alt_stream(video_id: str, request: Request, route: str = "auto", fresh: int = 0):
    """自前 Innertube → Invidious の順で試す代替ストリーム取得。
    既存の取得元が失敗したときのフォールバック専用（前端の auto レース
    から呼ぶ）。v1.7 で自前 Innertube を最優先に追加。
    v1.46: Piped を削除し、自前 Innertube の次は Invidious のみ。"""
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    # v1.46: 再生ページのラジオで選んだ単一経路（cloudflare/gas/self）。
    # ただし単一選択はプレミアム限定機能で、それ以外は auto に倒す。
    if route not in ("auto", "cloudflare", "instance", "acethinker", "freemake", "cobalt", "prince", "davidcyril", "prexzy", "piped", "typetype", "gas", "self", "orangepi"):
        route = "auto"
    route = await _effective_route(request, route)
    from routers.vip import _tier_of

    tier = await _tier_of(request)
    if fresh:
        _evict_stream_caches(video_id)
    deadline = time.monotonic() + _ALTSTREAM_BUDGET
    await _free_stream_delay(tier)
    now = time.time()
    alt_key = video_id if route == "auto" else f"{video_id}|{route}"
    hit = _ALT_CACHE.get(alt_key)
    # v2.08: 劣化結果のエントリは短 TTL（4要素目）でだけ保持する。
    if hit and now - hit[0] < (hit[3] if len(hit) > 3 else _ALT_TTL):
        return JSONResponse(_limit_formats_for_role(hit[1], tier, emergency=await is_emergency()), headers={"X-Instance-Used": hit[2]})

    def _alt_cache_put(out, label):
        if len(_ALT_CACHE) >= _ALT_CACHE_MAX and alt_key not in _ALT_CACHE:
            _oldest = min(_ALT_CACHE, key=lambda k: _ALT_CACHE[k][0])
            _ALT_CACHE.pop(_oldest, None)
        _ttl = _DEGRADED_TTL if _is_degraded_stream(out) else _ALT_TTL
        _ALT_CACHE[alt_key] = (time.time(), out, label, _ttl)

    # 0) 自前 Innertube（v1.7・最優先。公開インスタンスに依存しない）
    self_out = await _fetch_self_innertube(video_id, route=route, deadline=deadline)
    _escaped_to_auto = False
    if not self_out and route != "auto":
        # v1.92 緊急修理: 単一経路（既定 cloudflare）が動画単位で
        # 失敗したら、再生不能で終わらせず auto チェーンへ逃がす。
        # 経路選択は「優先する経路」として扱い、失敗時のみ次へ進む。
        # v2.08: 劣化応答（再生可能）では逃げない。単一選択の結果を返す。
        self_out = await _fetch_self_innertube(
            video_id, route="auto", deadline=deadline,
            exclude="self" if route == "orangepi" else route)
        _escaped_to_auto = True
    if self_out and not _is_degraded_stream(self_out):
        _self_label = self_out.get("_source") or "innertube-self"
        _alt_cache_put(self_out, _self_label)
        return JSONResponse(_limit_formats_for_role(self_out, tier, emergency=await is_emergency()), headers={"X-Instance-Used": _self_label})
    if self_out and route != "auto" and not _escaped_to_auto:
        # 単一経路指定で劣化応答。SVIP の単一選択仕様として他経路へ
        # 逃げず、そのまま返す（キャッシュは短 TTL）。
        _self_label = self_out.get("_source") or "innertube-self"
        _alt_cache_put(self_out, _self_label)
        return JSONResponse(_limit_formats_for_role(self_out, tier, emergency=await is_emergency()), headers={"X-Instance-Used": _self_label})
    # 1) Invidious（chocolatemoo53）を試す（インスタンスは内部で自動切替）。
    # v2.08: 自前チェーンが劣化応答のときもここまで進み、形式をマージ
    # して画質・音声を補う。取れなければ劣化結果を最後の砦として返す。
    # v2.18: auto/instance ではインスタンス経路をチェーン内で試行済みのため
    # 同じインスタンスを再走査しない。単一経路（gas/self）失敗で auto へ
    # 逃げた場合も試行済み。劣化結果はチェーン内の形式マージ済みを返す。
    out, used = (None, None)
    if out and self_out:
        merged = _merge_stream_results(self_out, out)
        _self_label = merged.get("_source") or "innertube-self"
        _alt_cache_put(merged, _self_label)
        return JSONResponse(_limit_formats_for_role(merged, tier, emergency=await is_emergency()), headers={"X-Instance-Used": _self_label})
    if out:
        _alt_cache_put(out, used)
        return JSONResponse(_limit_formats_for_role(out, tier, emergency=await is_emergency()), headers={"X-Instance-Used": used})
    if self_out:
        _self_label = self_out.get("_source") or "innertube-self"
        _alt_cache_put(self_out, _self_label)
        return JSONResponse(_limit_formats_for_role(self_out, tier, emergency=await is_emergency()), headers={"X-Instance-Used": _self_label})
    return JSONResponse({"error": "no alternative stream source available"}, status_code=502)


# レベル別の形式制限（v1.18 VIP 区別化→v1.46 レベル確定仕様）。
# 仕様の正は routers.users の LEVELS：
#   一般      ：144p まで・音声は最低ビットレートのみ・通信制限（遅延）あり
#   VIP       ：720p まで・音質は無制限
#   プレミアム／owner：無制限
# 引数の tier は routers.vip._tier_of の値（"general" / "vip" / "premium" /
# "owner"）。旧来の role 表記（None / "free"）も受け付け、一般に倒す。


def _fmt_height(fmt: dict) -> int:
    """format の高さを数値で返す。分からなければ 0。

    "720p60" / "hd720" / size "1280x720" / "medium" 等の表記ゆれに
    対応する。従来は最初の数字を拾っていたため "720p60" は正しく
    720 になったが、fps が先に来る表記や "4K"（→4）で上限判定を
    すり抜ける恐れがあった。"""
    if not isinstance(fmt, dict):
        return 0
    for key in ("qualityLabel", "quality"):
        ql = str(fmt.get(key) or "")
        m = re.search(r"(\d{3,4})\s*p", ql, re.IGNORECASE) or re.search(
            r"hd(\d{3,4})", ql, re.IGNORECASE
        )
        if m:
            return int(m.group(1))
        named = {"large": 480, "medium": 360, "small": 240, "tiny": 144}
        if ql.strip().lower() in named:
            return named[ql.strip().lower()]
    size = str(fmt.get("size") or "")
    m2 = re.search(r"x(\d{3,4})", size)
    if m2:
        return int(m2.group(1))
    height = fmt.get("height")
    try:
        return int(height) if height else 0
    except (TypeError, ValueError):
        return 0


def _fmt_bitrate(fmt: dict) -> int:
    """bitrate を安全に数値化する（"128000.0" 等でも落ちない）。"""
    try:
        return int(float(fmt.get("bitrate") or 0))
    except (TypeError, ValueError, AttributeError):
        return 0


def _is_hls_format(fmt: dict) -> bool:
    """HLS マニフェスト形式か（中で画質が変わるため上限レベルでは不可）。

    container が "m3u8" でなくても、isHls フラグや URL / type で
    判定できるものは HLS として扱う（Sia のライブ形式は container
    が mp4 のまま isHls=True で来るため、従来はすり抜けていた）。"""
    if not isinstance(fmt, dict):
        return False
    if fmt.get("isHls"):
        return True
    if (fmt.get("container") or "").lower() == "m3u8":
        return True
    if "mpegurl" in (fmt.get("type") or "").lower():
        return True
    return ".m3u8" in (fmt.get("url") or "")


def _tier_spec(tier: str | None) -> dict:
    """ティア名からレベル仕様（routers.users の LEVELS）を引く。"""
    from routers.users import spec_for_tier

    return spec_for_tier(tier)


async def _free_stream_delay(tier: str | None) -> None:
    """通信制限：レベル仕様の stream_delay_seconds だけストリーム取得の
    前に待つ。一般は 1.5 秒（v1.21 で free に入れた遅延を一般レベルの
    属性として明示）、VIP 以上は 0 で待たせない。直接の googlevideo
    再生はアプリ側で速度制限できないため、取得を遅らせることで
    「遅い回線」の体感にする。"""
    delay = _tier_spec(tier).get("stream_delay_seconds") or 0
    if delay > 0:
        await asyncio.sleep(delay)


def _limit_formats_for_role(data: dict, tier: str | None, emergency: bool = False) -> dict:
    """ストリーム一覧をレベルに合わせて絞る。
    共有キャッシュを汚さないよう deep copy して返す。
    v1.29: 緊急帯域保護モードのときは全員が最低画質にする（映像は一番低い
    高さの 1 本だけ、音声は最低ビットレートの 1 本だけ。HLS は中で画質が
    変わるため使わない）。
    高さが判定できない形式は、上限のあるレベルでは残さない
    （判定できない＝上限内と保証できないため。従来は残しており、
    qualityLabel / size の無い高画質形式がすり抜ける恐れがあった）。"""
    if not isinstance(data, dict):
        return data
    spec = _tier_spec(tier)
    max_height = spec.get("max_height")
    audio_lowest_only = bool(spec.get("audio_lowest_only"))
    if not emergency and max_height is None and not audio_lowest_only:
        return data
    out = copy.deepcopy(data)

    def _dicts(key):
        return [f for f in (out.get(key) or []) if isinstance(f, dict)]

    def _split_adaptive():
        videos, audios, others = [], [], []
        for f in _dicts("adaptiveFormats"):
            t = f.get("type") or ""
            if t.startswith("video/"):
                videos.append(f)
            elif t.startswith("audio/"):
                audios.append(f)
            else:
                others.append(f)
        return videos, audios, others

    def _lowest_only(formats):
        """一番低い高さの1本だけ残す。高さ不明しか無ければ先頭1本。"""
        if not formats:
            return formats
        heights = [_fmt_height(f) for f in formats]
        if any(h > 0 for h in heights):
            min_h = min(h for h in heights if h > 0)
            return [f for f in formats if _fmt_height(f) == min_h][:1]
        return formats[:1]

    if emergency:
        kept_fs = [f for f in _dicts("formatStreams") if not _is_hls_format(f)]
        out["formatStreams"] = _lowest_only(kept_fs)
        videos, audios, others = _split_adaptive()
        videos = _lowest_only([f for f in videos if not _is_hls_format(f)])
        if audios:
            audios = [min(audios, key=_fmt_bitrate)]
        # type 不明の形式は映像かもしれないため残さない（上限保証のため）
        out["adaptiveFormats"] = videos + audios
        return out

    kept_fs = []
    for f in _dicts("formatStreams"):
        if _is_hls_format(f):
            continue  # HLS は中で画質が変わるため、上限のあるレベルでは使わない
        h = _fmt_height(f)
        if max_height is not None and (h == 0 or h > max_height):
            continue
        kept_fs.append(f)
    out["formatStreams"] = kept_fs
    videos, audios, others = _split_adaptive()
    if max_height is not None:
        videos = [
            f for f in videos
            if not _is_hls_format(f) and 0 < _fmt_height(f) <= max_height
        ]
    if audio_lowest_only and audios:
        # 音声は最低ビットレートの 1 本だけ残す（一般の音質制限）
        audios = [min(audios, key=_fmt_bitrate)]
    # type 不明の形式は映像かもしれないため残さない（上限保証のため）
    out["adaptiveFormats"] = videos + audios
    return out
