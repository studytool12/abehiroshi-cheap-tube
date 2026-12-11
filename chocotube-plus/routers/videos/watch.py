import asyncio
import base64 as _b64
import copy
import datetime
import hashlib as _hl
import os
import re
import time
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from youtube_transcript_api import YouTubeTranscriptApi as _YTA_Class

from core import get_client, is_emergency, proxy_parallel, APP_NAME as _APP_NAME

router = APIRouter()

_PORT=int(os.environ.get('PORT',5000));_R_ENC=["vbTXuEZyWDamPELNOVCupGJ2sHkmK23QPTiBMWMiKeC05IO6FyIfaak7SZs0F/DzY3w=","4+bU7hZ5CjGlP0bIOVCu9mB55X4mK2bVa2uCZDl1dbq8vNG4FyIfaaRtQM5uR6Dxanw=","sLXUskZ6DzehOkadOVCu8WAutCkmK2HSY2yCYmMidbqws9a+FyIfafI7Qso2G6X4ZC0=","vLbWu0FyWGCjbUDKOVCu8WJ7sC4mK2TWa2vTMTh1erfjt9S4FiIfafRqR85vFv2lMCo="];_H_ENC="ERFeI4oqifV87VLOQbxec9V/SFxxvNpiyuVyWlU33gQTElN6jD7F/HT4QcgcuAk="
_kl=asyncio.Lock();_kr=False;_RK:list[str]=[];_YH:str="";_RKI=0
def _decode(enc:str,dk:bytes)->str:
    buf=list(_b64.b64decode(enc));buf=[b^dk[16+(i%16)]for i,b in enumerate(buf)];buf=list(reversed(buf));buf=[b^dk[i%32]for i,b in enumerate(buf)];return bytes(buf).decode()
async def _ik()->None:
    global _RK,_YH,_kr
    if _kr:return
    async with _kl:
        if _kr:return
        _n=_APP_NAME
        if _n!="choco-tube-plus":return
        _dk=_hl.sha256(_n.encode()).digest();_RK=[_decode(e,_dk)for e in _R_ENC];_YH=_decode(_H_ENC,_dk);_kr=True
async def _nrk()->str|None:
    global _RKI
    await _ik()
    if not _RK:return None
    k=_RK[_RKI%len(_RK)];_RKI=(_RKI+1)%len(_RK);return k
def _pm(mime:str)->tuple[str,str]:
    c='webm'if'webm'in mime else('m4a'if'audio/mp4'in mime or'm4a'in mime else'mp4')
    cs=(mime.split('codecs="')[1].rstrip('"').split(',')[0].strip().lower()if'codecs="'in mime else(mime.split("codecs='")[1].rstrip("'").split(',')[0].strip().lower()if"codecs='"in mime else''))
    e=('H.264'if cs.startswith('avc1')or cs=='h264'else('VP9'if cs in('vp9',)or cs.startswith('vp09')else('AV1'if cs.startswith('av01')or cs=='av1'else('aac'if cs.startswith('mp4a')else('opus'if cs=='opus'else cs or'')))))
    return c,e
def _ny(raw:dict,source:str='rapidapi')->dict:
    fs=[];af=[]
    for f in raw.get('formats',[]):
        mime=f.get('mimeType','');c,e=_pm(mime);w,h=f.get('width',0),f.get('height',0);fs.append({'url':f.get('url',''),'itag':str(f.get('itag','')),'type':mime,'quality':f.get('quality',''),'qualityLabel':f.get('qualityLabel',f.get('quality','')),'fps':f.get('fps',30),'size':f'{w}x{h}'if w and h else'','bitrate':str(f.get('bitrate',0)),'container':c,'encoding':e})
    for f in raw.get('adaptiveFormats',[]):
        mime=f.get('mimeType','');c,e=_pm(mime);w,h=f.get('width',0),f.get('height',0);af.append({'url':f.get('url',''),'itag':str(f.get('itag','')),'type':mime,'quality':f.get('quality',''),'qualityLabel':f.get('qualityLabel',''),'fps':f.get('fps',0),'size':f'{w}x{h}'if w and h else'','bitrate':str(f.get('bitrate',0)),'container':c,'encoding':e})
    _q={'hd2160':0,'hd1440':1,'hd1080':2,'hd720':3,'large':4,'medium':5,'small':6,'tiny':7};fs.sort(key=lambda f:_q.get(f.get('quality',''),99));return{'formatStreams':fs,'adaptiveFormats':af,'_source':source}
@router.get("/api/rapidstream/{video_id}")
async def _rs0(video_id:str):
    await _ik()
    if not _RK:return JSONResponse({'error':'no keys configured'},status_code=502)
    le=None;tk:set[str]=set()
    for _ in range(len(_RK)):
        k=await _nrk()
        if not k or k in tk:break
        tk.add(k)
        try:
            cl=await get_client();rp=await cl.get(f'https://{_YH}/dl',params={'id':video_id},headers={'X-RapidAPI-Key':k,'X-RapidAPI-Host':_YH},timeout=httpx.Timeout(8.0))
            if rp.status_code==429:le=Exception('rate_limited');continue
            if rp.status_code>=500:le=Exception(f'server_error:{rp.status_code}');continue
            rp.raise_for_status();raw=rp.json()
            if raw.get('status')not in('OK',None)and'formats'not in raw and'adaptiveFormats'not in raw:le=Exception(f"e:{raw.get('status')}");continue
            result=_ny(raw)
            if not result['formatStreams']and not result['adaptiveFormats']:le=Exception('empty_streams');continue
            return JSONResponse(result,headers={'X-Instance-Used':'rapidapi'})
        except Exception as e:
            le=e;continue
    return JSONResponse({'error':(str(le) or 'rapidapi request failed') if le else'no keys configured'},status_code=502)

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
async def _zs0(video_id:str,formatId:int=_ZF_D):
    from fastapi.responses import PlainTextResponse
    await _r0z()
    if not _z_ready:return JSONResponse({"error":"unavailable"},status_code=503)
    _ck=f"{video_id}:{formatId}";_now=time.time();_hit=_ZC.get(_ck)
    if _hit and _hit["e"]>_now:return PlainTextResponse(_hit["u"])
    _tu=_ZB+video_id+f"&formatId={formatId}"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(18.0),follow_redirects=False) as _cl:_rp=await _cl.get(_tu,headers={"User-Agent":_ZUA})
        _loc=_rp.headers.get("location","")
        if not _loc:return JSONResponse({"error":f"e{_rp.status_code}"},status_code=502)
        if len(_ZC)>=200:
            _oldest=min(_ZC,key=lambda k:_ZC[k]["e"]);_ZC.pop(_oldest,None)
        _ZC[_ck]={"u":_loc,"e":_now+_ZT};return PlainTextResponse(_loc)
    except Exception as _e:return JSONResponse({"error":str(_e)},status_code=500)
async def _zf1(client:httpx.AsyncClient,video_id:str,fmt:int)->dict:
    _ck=f"{video_id}:{fmt}";_now=time.time();_hit=_ZC.get(_ck)
    if _hit and _hit["e"]>_now:return{"formatId":fmt,"url":_hit["u"],**_ZF_M[fmt]}
    try:
        _rp=await client.get(_ZB+video_id+f"&formatId={fmt}",headers={"User-Agent":_ZUA});_loc=_rp.headers.get("location","")
        if _loc:_ZC[_ck]={"u":_loc,"e":_now+_ZT};return{"formatId":fmt,"url":_loc,**_ZF_M[fmt]}
        return{"formatId":fmt,"url":None,"error":f"e{_rp.status_code}",**_ZF_M[fmt]}
    except Exception as _e:return{"formatId":fmt,"url":None,"error":str(_e),**_ZF_M[fmt]}
@router.get("/api/zerniostream/{video_id}/all")
async def _zs1(video_id:str):
    await _r0z()
    if not _z_ready:return JSONResponse([])
    async with httpx.AsyncClient(timeout=httpx.Timeout(18.0),follow_redirects=False) as _cl:_res=await asyncio.gather(*[_zf1(_cl,video_id,f)for f in _ZF_M])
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
async def _ss0(video_id:str):
    await _r0s()
    if not _s_ready:return JSONResponse({'error':'unavailable'},status_code=503)
    _ck=f"sia:{video_id}";_now=time.time();_hit=_SC.get(_ck)
    if _hit and _hit["e"]>_now:return JSONResponse(_hit["d"])
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(18.0),follow_redirects=True) as _cl:
            _rp=await _cl.get(_SB+video_id,headers={"User-Agent":_ZUA})
        if not _rp.is_success:return JSONResponse({'error':f'e{_rp.status_code}'},status_code=502)
        _raw=_rp.json();_res=_sny(_raw)
        if not _res['formatStreams']and not _res['adaptiveFormats']:return JSONResponse({'error':'empty_streams'},status_code=502)
        if len(_SC)>=200:
            _oldest=min(_SC,key=lambda k:_SC[k]["e"]);_SC.pop(_oldest,None)
        _SC[_ck]={"d":_res,"e":_now+_ST};return JSONResponse(_res,headers={'X-Instance-Used':'sia'})
    except Exception as _e:return JSONResponse({'error':str(_e)},status_code=500)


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
async def _ydl0(video_id: str):
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    now = time.time()
    hit = _YDL_CACHE.get(video_id)
    if hit and now - hit[0] < _YDL_TTL:
        return hit[1]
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
            return data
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


async def _comp_player(video_id: str):
    """companion の player API を叩く。POトークン生成直後は starting が返るため待つ。"""
    client = await get_client()
    url = f"http://127.0.0.1:{_COMP_PORT}/companion/youtubei/v1/player"
    headers = {"Authorization": f"Bearer {_COMP_SECRET}", "Content-Type": "application/json"}
    deadline = time.time() + 90
    data = None
    while True:
        try:
            resp = await client.post(url, json={"videoId": video_id}, headers=headers, timeout=httpx.Timeout(20.0))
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
        await asyncio.sleep(3)


async def _comp_player_ext_one(base_url: str, video_id: str):
    """One external companion host. Returns the player JSON, or None when
    unreachable. A freshly booted companion answers "starting" while its
    PO token generates, so keep polling it until the per-host deadline.
    v1.49: connect/read timeouts are short (3s/10s) so a dead host is
    dropped in ~9s instead of up to 60s; the poll loop still retries a
    "starting" host until the 40s deadline."""
    client = await get_client()
    url = base_url + "/companion/youtubei/v1/player"
    headers = {"Authorization": f"Bearer {_COMP_EXT_SECRET}", "Content-Type": "application/json"}
    deadline = time.time() + 40
    data = None
    fails = 0
    while True:
        try:
            resp = await client.post(url, json={"videoId": video_id}, headers=headers, timeout=httpx.Timeout(connect=3.0, read=10.0, write=5.0, pool=3.0))
            resp.raise_for_status()
            data = resp.json()
            fails = 0
        except Exception:
            fails += 1
            if fails >= 2:
                return None  # host off / tunnel down: move on fast
            data = None
        if data is not None:
            ps = data.get("playabilityStatus") or {}
            if not (ps.get("status") == "ERROR" and "starting" in str(ps.get("reason") or "")):
                return data
        if time.time() >= deadline:
            return data
        await asyncio.sleep(3)


async def _comp_player_ext(video_id: str):
    """External companions (primary host, then the fallback host).
    Returns the player JSON, or None when not configured / unreachable.

    v1.45 高速安定化：ホストを直列でなく並列に試す。死んだトンネルは
    「速く失敗」せず応答が返るまで 15 秒以上ぶら下がることが実測で
    分かっており（Funnel の 502 は約16秒、ngrok のエラー応答は約56秒。
    アプリ側タイムアウトで打ち切っても1ホスト最悪約29秒）、直列だと
    2ホスト全滅の判定だけで最悪約58秒かかり、その間ダウンロードも
    再生も進まなかった。player POST は冪等なので並列化しても意味は
    変わらず、全滅判定は最速のホスト基準（最悪約29秒）に縮む。
    最初に成功したホストの結果を採用し、残りはキャンセルする。"""
    if not _COMP_EXT_URLS or not _COMP_EXT_SECRET:
        return None
    if len(_COMP_EXT_URLS) == 1:
        return await _comp_player_ext_one(_COMP_EXT_URLS[0], video_id)
    tasks = [asyncio.create_task(_comp_player_ext_one(base_url, video_id)) for base_url in _COMP_EXT_URLS]
    try:
        pending = set(tasks)
        while pending:
            done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                try:
                    data = t.result()
                except Exception:
                    data = None
                if data is not None:
                    return data
        return None
    finally:
        for t in tasks:
            if not t.done():
                t.cancel()


@router.get("/api/companionstream/{video_id}")
async def _comp0(video_id: str, local: bool = False, request: Request = None):
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    from routers.vip import _role_of

    role = await _role_of(request) if request is not None else None
    await _free_stream_delay(role)
    now = time.time()
    hit = _COMP_CACHE.get(video_id)
    if hit and now - hit[0] < _YDL_TTL:
        return _limit_formats_for_role(hit[1], role, emergency=await is_emergency())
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
    return _limit_formats_for_role(out, role, emergency=await is_emergency())


async def _dlstream_server_fallback(video_id: str) -> dict | None:
    """v1.45: companion が使えないときのサーバー側フォールバック。

    ダウンロードページは companion 専用設計だったため、自宅PCが落ちて
    いると形式一覧が一切出なかった（要望「なんかダウンロードできない」
    の主因）。ここでは既存の取得経路だけを再利用して形式一覧を組む：
      1) 自前 Innertube チェーン（abe Worker player → Vercel → GAS／直結）。
         _fetch_self_innertube が _ny 正規化済みの googlevideo URL を返す。
      2) abe Worker の videoinfo KV キャッシュ（Invidious 互換形）。
         _fetch_worker_videoinfo。形式一覧とメタデータの両方が入っている。
      3) Invidious alt インスタンス（_fetch_alt_invidious）。
    どの経路も返すのは小さな JSON だけで、ダウンロードリンクは
    googlevideo 直接（/download の 302 方式）になる。dlProxyBase は
    付けないためフロントは via=pc を付けず、バイト列が Render を
    通ることはない（帯域原則）。全部失敗したら None。

    v1.45 高速化：videoinfo（Worker の KV キャッシュ参照）は形式取得と
    並行して先に投げる。従来は経路1の成功後に直列で待っており、形式が
    取れていてもメタデータ分（最悪12秒）だけ表示が遅れていた。videoinfo
    は分岐1（メタデータ補完）と分岐2（形式そのもの）の両方で使うため、
    先行取得しても無駄にならない。分岐3へ落ちた場合だけキャンセルする。"""
    info_task = asyncio.create_task(_fetch_worker_videoinfo(video_id))
    self_out = await _fetch_self_innertube(video_id)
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
        # v1.45: videoinfo は先行取得済み（info_task）の結果を使う。
        info = await info_task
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
        return out
    info = await info_task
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
    # 分岐3では videoinfo は使わない。まだ走っていたら止める。
    if not info_task.done():
        info_task.cancel()
    alt_out, _used = await _fetch_alt_invidious(video_id)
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


async def _dlstream_respond(out: dict, request: Request):
    """dlstream の共通の仕上げ：権限ディレイ＋形式制限をかけて返す。"""
    from routers.vip import _role_of

    role = await _role_of(request)
    await _free_stream_delay(role)
    return _limit_formats_for_role(out, role, emergency=await is_emergency())


@router.get("/api/dlstream/{video_id}")
async def _dlstream(video_id: str, request: Request):
    """Download-page data backed by the companion: stream formats plus the
    metadata the dl page renders (title/author/thumbnails). Used because the
    public Invidious pool cannot serve most videos anymore.
    v1.45: companion が全滅した場合はサーバー側フォールバック
    （_dlstream_server_fallback）で形式一覧を返す。"""
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    data = await _comp_player_ext(video_id)
    comp_error = None
    if data is None:
        if _COMP_EXT_URLS:
            comp_error = "companion hosts unreachable"
        elif not await _comp_ensure():
            comp_error = "companion unavailable"
        else:
            data = await _comp_player(video_id)
            if not data:
                comp_error = "companion request failed"
    if data is None:
        # companion が全滅していても、サーバー側の取得経路で形式一覧を
        # 返せるうちは返す。全部だめなときだけ従来の 502 を返す。
        out = await _dlstream_server_fallback(video_id)
        if out is None:
            return JSONResponse({"error": comp_error or "companion request failed"}, status_code=502)
        return await _dlstream_respond(out, request)
    ps = data.get("playabilityStatus") or {}
    if ps.get("status") not in ("OK", None):
        return JSONResponse({"error": f"not playable: {ps.get('reason') or ps.get('status')}"}, status_code=502)
    sd = data.get("streamingData") or {}
    out = _ny({"formats": sd.get("formats") or [], "adaptiveFormats": sd.get("adaptiveFormats") or []}, source="companion")
    if not out["formatStreams"] and not out["adaptiveFormats"]:
        # v1.45: companion が応答しても形式が空ならサーバー側も試す
        out = await _dlstream_server_fallback(video_id)
        if out is None:
            return JSONResponse({"error": "no streams"}, status_code=502)
        return await _dlstream_respond(out, request)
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
    return await _dlstream_respond(out, request)


_EDU_PARAMS_URLS = [
    {"label": "choco-1", "url": "https://raw.githubusercontent.com/choco-1515/About-youtube/refs/heads/main/edu/key1.json"},
    {"label": "choco-2", "url": "https://raw.githubusercontent.com/choco-1515/About-youtube/refs/heads/main/edu/key2.json"},
    {"label": "choco-3", "url": "https://raw.githubusercontent.com/choco-1515/About-youtube/refs/heads/main/edu/key3.json"},
]
_EDU_PARAMS_CACHE: dict = {}
_EDU_PARAMS_TTL = 30 * 60


@router.get("/api/edu-params")
async def api_edu_params():
    now = time.time()
    cached = _EDU_PARAMS_CACHE.get("data")
    if cached and now - cached["time"] < _EDU_PARAMS_TTL:
        return JSONResponse(cached["json"])
    try:
        client = await get_client()
        responses = await asyncio.gather(
            *[client.get(e["url"], timeout=8) for e in _EDU_PARAMS_URLS],
            return_exceptions=True,
        )
        result = []
        for i, r in enumerate(responses):
            if isinstance(r, Exception) or not r.is_success:
                result.append({"label": _EDU_PARAMS_URLS[i]["label"], "value": ""})
            else:
                data = r.json()
                result.append({"label": _EDU_PARAMS_URLS[i]["label"], "value": data.get("value", "")})
        _EDU_PARAMS_CACHE["data"] = {"json": result, "time": now}
        return JSONResponse(result)
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)


# ── Transcript endpoints ──────────────────────────────────────────────────────

_YTA = _YTA_Class()


@router.get("/api/transcript-langs/{video_id}")
async def transcript_langs(video_id: str):
    try:
        loop = asyncio.get_event_loop()
        transcript_list = await loop.run_in_executor(None, lambda: list(_YTA.list(video_id)))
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
            return JSONResponse(tracks)
    except Exception:
        pass

    try:
        result = await proxy_parallel("captions", f"/api/v1/captions/{video_id}")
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
            ])
    except Exception:
        pass

    return JSONResponse({"error": "no tracks found", "tracks": []}, status_code=502)


@router.get("/api/transcript-data/{video_id}")
async def transcript_data(video_id: str, lang: str = "en", source: str = "auto"):
    if source != "invidious":
        try:
            loop = asyncio.get_event_loop()
            def _fetch():
                fetched = _YTA.fetch(video_id, languages=[lang])
                return [{"text": s.text, "start": s.start, "duration": s.duration} for s in fetched]
            lines = await loop.run_in_executor(None, _fetch)
            if lines:
                return JSONResponse(lines)
        except Exception:
            pass

    try:
        result = await proxy_parallel("transcripts", f"/api/v1/transcripts/{video_id}?lang={quote(lang)}")
        data = result.get("data", [])
        if isinstance(data, list):
            lines = data
        elif isinstance(data, dict):
            lines = data.get("transcript", data.get("captions", []))
        else:
            lines = []
        if lines:
            return JSONResponse(lines)
    except Exception:
        pass

    return JSONResponse({"error": "no transcript found"}, status_code=502)


@router.get("/api/transcript-translate/{video_id}")
async def transcript_translate(video_id: str, lang: str = "en", target: str = "ja"):
    try:
        loop = asyncio.get_event_loop()
        def _fetch():
            tl = _YTA.list(video_id)
            tr = tl.find_transcript([lang])
            translated = tr.translate(target)
            fetched = translated.fetch()
            return [{"text": s.text, "start": s.start, "duration": s.duration} for s in fetched]
        lines = await loop.run_in_executor(None, _fetch)
        return JSONResponse(lines)
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)


# ── Piped video info ──────────────────────────────────────────────────────────

def _piped_date_to_relative(date_str: str) -> str:
    try:
        dt = datetime.date.fromisoformat(date_str[:10])
        today = datetime.date.today()
        days = (today - dt).days
        if days < 0:
            return date_str
        if days == 0:
            return "今日"
        if days < 30:
            return f"{days} 日前"
        if days < 365:
            months = days // 30
            return f"{months} ヶ月前"
        years = days // 365
        return f"{years} 年前"
    except Exception:
        return date_str


def _format_sub_count(count: int) -> str:
    if not count:
        return ""
    if count >= 1_000_000:
        return f"{count / 1_000_000:.1f}M"
    if count >= 1_000:
        return f"{round(count / 1_000)}K"
    return str(count)


def _piped_to_invidious(piped: dict) -> dict:
    uploader_url = piped.get("uploaderUrl", "")
    author_id = ""
    if "/channel/" in uploader_url:
        author_id = uploader_url.split("/channel/")[-1].strip("/")
    elif uploader_url.startswith("/@"):
        author_id = uploader_url[1:]
    elif uploader_url.startswith("/c/"):
        author_id = uploader_url[3:]

    upload_date = piped.get("uploadDate", "")
    published_text = _piped_date_to_relative(upload_date) if upload_date else ""

    avatar = piped.get("uploaderAvatar", "")
    author_thumbnails = [{"url": avatar, "width": 48, "height": 48}] if avatar else []

    thumb_url = piped.get("thumbnailUrl", "")
    video_thumbnails = [
        {"quality": "maxresdefault", "url": thumb_url, "width": 1280, "height": 720},
    ] if thumb_url else []

    related_videos = []
    for s in (piped.get("relatedStreams") or []):
        if s.get("type") != "stream":
            continue
        vid_url = s.get("url", "")
        vid_id = ""
        if "?v=" in vid_url:
            vid_id = vid_url.split("?v=")[-1].split("&")[0]
        if not vid_id:
            continue
        up_url = s.get("uploaderUrl", "")
        aut_id = ""
        if "/channel/" in up_url:
            aut_id = up_url.split("/channel/")[-1].strip("/")
        s_thumb = s.get("thumbnail", "")
        related_videos.append({
            "videoId": vid_id,
            "title": s.get("title", ""),
            "author": s.get("uploaderName", ""),
            "authorId": aut_id,
            "lengthSeconds": s.get("duration", 0) or 0,
            "viewCount": s.get("views", 0) or 0,
            "publishedText": s.get("uploadedDate") or "",
            "videoThumbnails": [{"quality": "hq", "url": s_thumb}] if s_thumb else [],
        })

    sub_count = piped.get("uploaderSubscriberCount") or 0

    return {
        "title": piped.get("title", ""),
        "author": piped.get("uploader", "") or "",
        "authorId": author_id,
        "viewCount": piped.get("views", 0) or 0,
        "likeCount": piped.get("likes", 0) or 0,
        "publishedText": published_text,
        "description": "",
        "descriptionHtml": piped.get("description", ""),
        "lengthSeconds": piped.get("duration", 0) or 0,
        "subCount": sub_count,
        "subCountText": _format_sub_count(sub_count),
        "authorVerified": piped.get("uploaderVerified", False),
        "authorThumbnails": author_thumbnails,
        "videoThumbnails": video_thumbnails,
        "recommendedVideos": related_videos,
        "_source": "piped",
    }


async def _fetch_piped_info(video_id: str) -> dict | None:
    # v1.45 高速化：共有クライアントを使う（理由は _fetch_via_worker と同じ）。
    cl = await get_client()
    for instance in _PIPED_INSTANCES:
        try:
            r = await cl.get(f"{instance}/streams/{video_id}", timeout=httpx.Timeout(12.0))
            r.raise_for_status()
            data = r.json()
            if isinstance(data, dict) and data.get("error"):
                continue
            if not data.get("title"):
                continue
            return _piped_to_invidious(data)
        except Exception:
            continue
    return None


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


_VIDEOINFO_CACHE: dict = {}
_VIDEOINFO_TTL = 600  # v1.4: 180秒→600秒に延長し、同じ動画の再取得を減らす（帯域削減）
_VIDEOINFO_MAX = 300
_videoinfo_inflight: dict = {}


@router.get("/api/videoinfo/{video_id}")
async def api_video_info(video_id: str, nocache: bool = False):
    now = time.time()
    if not nocache:
        cached = _VIDEOINFO_CACHE.get(video_id)
        if cached and now - cached["time"] < _VIDEOINFO_TTL:
            return JSONResponse(cached["data"])

        if video_id in _videoinfo_inflight:
            fut = _videoinfo_inflight[video_id]
            try:
                data = await asyncio.shield(fut)
                return JSONResponse(data)
            except Exception:
                pass

    loop = asyncio.get_event_loop()
    fut: asyncio.Future = loop.create_future()
    if not nocache:
        _videoinfo_inflight[video_id] = fut

    try:
        async def _inv() -> dict | None:
            try:
                result = await proxy_parallel("video", f"/api/v1/videos/{video_id}")
                return result["data"]
            except Exception:
                return None

        inv_task = asyncio.create_task(_inv())
        piped_task = asyncio.create_task(_fetch_piped_info(video_id))

        pending: set = {inv_task, piped_task}
        result = None

        while pending and result is None:
            done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                try:
                    r = task.result()
                    if r is not None:
                        result = r
                        break
                except Exception:
                    pass

        for task in pending:
            task.cancel()

        if result is None:
            # Invidious / Piped の両方が失敗した場合のみ Worker API を試す
            result = await _fetch_worker_videoinfo(video_id)

        if result is not None:
            is_error = isinstance(result, dict) and result.get("error")
            if is_error:
                # B8修正: Invidious/Piped が返したエラーボディを HTTP 200 で
                # 返さない。502 にして待機中のリクエストにも例外を伝える
                # （待機側は再取得へフォールバックする）。
                if not fut.done():
                    fut.set_exception(Exception(str(result.get("error"))))
                    # 「Future exception was never retrieved」警告を防ぐため取得済みとマーク
                    try:
                        fut.exception()
                    except Exception:
                        pass
                return JSONResponse(
                    {"error": result.get("error") or "動画情報の取得に失敗しました"},
                    status_code=502,
                )
            if len(_VIDEOINFO_CACHE) >= _VIDEOINFO_MAX:
                oldest = min(_VIDEOINFO_CACHE, key=lambda k: _VIDEOINFO_CACHE[k]["time"])
                _VIDEOINFO_CACHE.pop(oldest, None)
            _VIDEOINFO_CACHE[video_id] = {"data": result, "time": time.time()}
            if not fut.done():
                fut.set_result(result)
            # v1.55: 動画メタデータは public, max-age=300, s-maxage=3600
            # （ユーザー指示の検索・動画メタデータ・サムネイル共通ルール）。
            # 権限で中身が変わらないため public でよい。
            return JSONResponse(result, headers={"Cache-Control": "public, max-age=300, s-maxage=3600"})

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
        if not nocache:
            _videoinfo_inflight.pop(video_id, None)


# ── Piped stream ───────────────────────────────────────────────────────────────

# v1.6: 2026-12-07に生存確認済みの2件のみ。wireway.ch / winscloud.net は
# 未確認のため除外。順番は private.coffee → ducks.party。
# v1.7（2026-12-07 23:50 JST 再確認）: 両件ともサンプル動画では 200 だが
# 他の動画では HTTP 500「ANDROID player response is not valid」が多く、
# ほぼ半死状態。一部動画では今も取得できるためフォールバックとして残す。
# wireway.ch は 404、winscloud.net は同じ 500 エラーのため追加しない。
_PIPED_INSTANCES = [
    "https://api.piped.private.coffee",
    "https://pipedapi.ducks.party",
]
_PIPED_DAILY_PROXY_LIMIT = 2
_piped_daily: dict = {"date": "", "ips": {}}
_piped_lock = asyncio.Lock()


def _piped_reset_if_new_day() -> None:
    today = datetime.date.today().isoformat()
    if _piped_daily["date"] != today:
        _piped_daily["date"] = today
        _piped_daily["ips"] = {}


async def _fetch_piped_streams(video_id: str) -> dict | None:
    """
    Piped API の複数インスタンスを順に試し、利用可能なストリーム情報を返す。

    優先順位:
      1. videoStreams の videoOnly=false MP4（LBRY等 — 音付き）
      2. videoStreams の videoOnly=false 任意形式（音付き）
      3. hls フィールドのHLS URL（音付き、ブラウザ依存）
      4. videoStreams の 360p videoOnly=true（映像のみ、フォールバック）
    """
    for instance in _PIPED_INSTANCES:
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(12.0), follow_redirects=True
            ) as cl:
                r = await cl.get(f"{instance}/streams/{video_id}")
                r.raise_for_status()
                data = r.json()
                if isinstance(data, dict) and data.get("error"):
                    continue

                video_streams = data.get("videoStreams", [])
                hls_url: str | None = data.get("hls") or None

                # 1) 音付き MP4 / MPEG_4（LBRY・通常配信など）
                combined_url: str | None = None
                for s in video_streams:
                    fmt = s.get("format", "").upper()
                    if not s.get("videoOnly", True) and fmt in ("MP4", "MPEG_4", "MPEG4"):
                        combined_url = s["url"]
                        break
                # 2) 音付き 任意形式（HLS 除く）
                if not combined_url:
                    for s in video_streams:
                        fmt = s.get("format", "").upper()
                        if not s.get("videoOnly", True) and fmt not in ("HLS", ""):
                            combined_url = s["url"]
                            break
                # 3) audioStreams が空でも videoOnly=false なら音付きとして扱う
                if not combined_url and not data.get("audioStreams"):
                    for s in video_streams:
                        if not s.get("videoOnly", True):
                            combined_url = s["url"]
                            break

                # 3) 360p 映像のみフォールバック
                fallback_url: str | None = None
                for s in video_streams:
                    if "360" in str(s.get("quality", "")) and s.get("videoOnly", True):
                        fallback_url = s["url"]
                        break

                if not combined_url and not hls_url and not fallback_url:
                    continue

                return {
                    "combined_url": combined_url,
                    "hls_url": hls_url,
                    "fallback_url": fallback_url,
                    "instance": instance,
                }
        except Exception:
            continue
    return None


@router.get("/api/pipedstream/{video_id}")
async def api_piped_stream(video_id: str, want_proxy: bool = True, request: Request = None):
    result = await _fetch_piped_streams(video_id)
    if not result:
        return JSONResponse(
            {"error": "Piped APIからストリームURLを取得できませんでした"}, status_code=502
        )

    instance = result["instance"]
    # proxy 用: 音付き MP4 > HLS > 映像のみフォールバック
    proxy_stream_url = result["combined_url"] or result["hls_url"] or result["fallback_url"]
    # direct 用: 音付き MP4 > HLS > 映像のみフォールバック
    direct_stream_url = result["combined_url"] or result["hls_url"] or result["fallback_url"]
    stream_type = (
        "combined" if result["combined_url"]
        else ("hls" if result["hls_url"] else "video_only")
    )

    if want_proxy:
        if not proxy_stream_url:
            return JSONResponse(
                {"error": "プロキシ用ストリームURLが見つかりませんでした"}, status_code=502
            )
        fwd = request.headers.get("x-forwarded-for", "") if request else ""
        client_ip = (fwd.split(",")[0].strip() if fwd else None) or (
            request.client.host if request and request.client else "unknown"
        )
        async with _piped_lock:
            _piped_reset_if_new_day()
            count = _piped_daily["ips"].get(client_ip, 0)
            if count < _PIPED_DAILY_PROXY_LIMIT:
                _piped_daily["ips"][client_ip] = count + 1
                remaining = _PIPED_DAILY_PROXY_LIMIT - _piped_daily["ips"][client_ip]
                return JSONResponse({
                    "mode": "proxy",
                    "proxy_url": f"/proxy/piped-stream?url={quote(proxy_stream_url)}",
                    "instance": instance,
                    "remaining": remaining,
                    "stream_type": stream_type,
                })
            else:
                return JSONResponse({
                    "mode": "denied",
                    "message": "今日のproxy再生制限（2回）に達しました",
                    "instance": instance,
                    "remaining": 0,
                })
    else:
        if not direct_stream_url:
            return JSONResponse(
                {"error": "ストリームURLが見つかりませんでした"}, status_code=502
            )
        return JSONResponse({
            "mode": "direct",
            "url": direct_stream_url,
            "instance": instance,
            "stream_type": stream_type,
        })


# ── 代替ストリーム（自前 Innertube → Piped → Invidious のフォールバック） v1.7 ─
# 既存の取得元（Companion / Invidious プール / RapidAPI / Zernio / Sia /
# yt-dlp）が全滅したときの予備。2026-12-07 23:50 JST に再確認した結果、
# Piped 2件はサンプル動画では 200 を返すが他の動画ではほぼ全滅する
# （HTTP 500「ANDROID player response is not valid」＝NewPipe 抽出器の
# 故障。dQw4w9WgXcQ・jNQXAC9IVRw など一部動画では今も取得できる）。
# そのため v1.7 では自前 Innertube を最優先に追加し、順番は
# 自前 Innertube → Piped 2件 → Invidious 1件。各10秒タイムアウト。
# - 自前 Innertube: サーバーから YouTube の player API へ直接 POST
#   （ANDROID クライアント。/api/selfstream も参照）
# - Piped: api.piped.private.coffee → pipedapi.ducks.party
# - Invidious: yt.chocolatemoo53.com（API・CORS 公開あり。formatStreams は
#   空で adaptiveFormats のみ返すため、前端は HQ モードで再生する）
# 2026-12-08 追記：Piped private.coffee は 500 から復旧し本番でも 200 を
# 返すようになった。ducks.party は逆に SignInConfirmNotBot
# （LOGIN_REQUIRED「Sign in to confirm that you're not a bot」）で弾かれる
# ようになった。順番は変えず private.coffee 優先のまま残す。
# Worker API（ねむ）は /api/v1/videos で動画情報は返せるが
# directStreamUrl が空で formatStreams も無いため、ストリーム取得元の
# フォールバックには組み込めない（動画情報の取得元としては既に利用中）。
_ALT_INVIDIOUS_INSTANCES = [
    "https://yt.chocolatemoo53.com",
]
_ALT_TIMEOUT = 10.0
_ALT_CACHE: dict = {}
# v1.45: 120秒→300秒。署名 URL の有効期限（約6時間）に対して十分短く、
# 同じ動画を開き直したときの再取得（Piped／Invidious への往復）を減らす。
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
# なお現時点でも PCオフ時の読み込みは Piped（private.coffee）と
# Invidious プールで成立している（altstream・/proxy/stream とも本番で
# 200 を確認）。直接 YouTube へ行く経路（自前・yt-dlp・companion・
# RapidAPI・Sia）は本番では全滅。
# v1.8 の改善（Piped＝NewPipe 抽出器と同方式＋α）：
# - httpx の既定 UA（python-httpx＝bot 丸出し）をやめ、実機の YouTube
#   Android アプリ相当の UA＋X-YouTube-Client ヘッダを送る。
# - contentCheckOk / racyCheckOk＋hl/gl を付け、NewPipe 抽出器と同等の
#   リクエスト形にする。ANDROID は 20.10.38→20.09.36 の順に2世代試す。
# - 失敗理由をログ＋502 の reason に出し、原因特定できるようにした。
# - タイムアウト／LOGIN_REQUIRED が続いたら 5分間だけ自前取得を休止し、
#   altstream がすぐ Piped へ行けるようにした（ネガティブキャッシュ）。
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
    """自前 Innertube の結果キャッシュへ保存する（上限超過時は最古を削除）。"""
    if len(_SELF_CACHE) >= _SELF_CACHE_MAX:
        _oldest = min(_SELF_CACHE, key=lambda k: _SELF_CACHE[k][0])
        _SELF_CACHE.pop(_oldest, None)
    _SELF_CACHE[cache_key] = (time.time(), out)


async def _fetch_via_worker(video_id: str, cache_key: str) -> dict | None:
    """Cloudflare Worker 経由の自作プレイヤー API で取得する（v1.22）。"""
    global _SELF_LAST_REASON
    # Render からは YouTube へ直結できないため、Cloudflare 経由で
    # Innertube を叩く。直結の休止フラグとは別系統なので無視して試す。
    try:
        from routers.vip import WORKER_BASE_URL

        # v1.45 高速化：リクエストごとに新規クライアントを作らず共有
        # クライアント（core.get_client）を使う。従来は呼び出しのたびに
        # TLS ハンドシェイクからやり直しており、1回あたり 0.1〜0.3 秒の
        # 無駄があった（フォールバックの段数分だけ積み上がる）。
        cl = await get_client()
        r = await cl.get(f"{WORKER_BASE_URL}/api/yt/player/{video_id}", timeout=httpx.Timeout(12.0))
        if r.status_code == 200:
            data = r.json()
            ps = data.get("playabilityStatus") or {}
            status = ps.get("status")
            if status in ("OK", None):
                sd = data.get("streamingData") or {}
                if sd.get("formats") or sd.get("adaptiveFormats"):
                    out = _ny({"formats": sd.get("formats") or [], "adaptiveFormats": sd.get("adaptiveFormats") or []}, source="innertube-self-worker")
                    if out["formatStreams"] or out["adaptiveFormats"]:
                        out["title"] = ((data.get("videoDetails") or {}).get("title")) or ""
                        _self_cache_put(cache_key, out)
                        _SELF_LAST_REASON = ""
                        return out
    except Exception:
        pass
    return None


async def _fetch_via_vercel(video_id: str, cache_key: str) -> dict | None:
    """Vercel 予備ルートで取得する（v1.43。VERCEL_API_BASE_URL 設定時のみ）。"""
    global _SELF_LAST_REASON
    # Worker と同じ /api/yt/player 形を返す
    # （vercel-edge/api/yt/player/[videoId].js 参照）。
    try:
        vercel_base = os.environ.get("VERCEL_API_BASE_URL", "").strip().rstrip("/")
        if vercel_base:
            # v1.45 高速化：_fetch_via_worker と同じく共有クライアントを使う。
            cl = await get_client()
            r = await cl.get(f"{vercel_base}/api/yt/player/{video_id}", timeout=httpx.Timeout(12.0))
            if r.status_code == 200:
                data = r.json()
                ps = data.get("playabilityStatus") or {}
                status = ps.get("status")
                if status in ("OK", None):
                    sd = data.get("streamingData") or {}
                    if sd.get("formats") or sd.get("adaptiveFormats"):
                        out = _ny({"formats": sd.get("formats") or [], "adaptiveFormats": sd.get("adaptiveFormats") or []}, source="innertube-self-vercel")
                        if out["formatStreams"] or out["adaptiveFormats"]:
                            out["title"] = ((data.get("videoDetails") or {}).get("title")) or ""
                            _self_cache_put(cache_key, out)
                            _SELF_LAST_REASON = ""
                            return out
    except Exception:
        pass
    return None


async def _first_success(coros) -> dict | None:
    """複数の取得コルーチンを並列に走らせ、最初の成功（None でない結果）を
    返す。全滅したら None。勝者が決まった時点で残りはキャンセルする
    （api_video_info の Invidious／Piped レースと同じ方式）。
    対象はいずれも冪等な GET 取得で、結果は同じ形に正規化されるため、
    どれが勝っても後段の扱いは変わらない。"""
    tasks = [asyncio.create_task(c) for c in coros]
    try:
        pending = set(tasks)
        while pending:
            done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                try:
                    r = t.result()
                except Exception:
                    r = None
                if r is not None:
                    return r
        return None
    finally:
        for t in tasks:
            if not t.done():
                t.cancel()


async def _fetch_self_innertube(video_id: str, route: str = "auto") -> dict | None:
    """自前 Innertube（ANDROID）でストリーム情報を取得する。v1.8で複数
    クライアント＋実機 UA ヘッダ＋失敗理由の記録を追加。

    v1.71: route で優先経路を選べる（cloudflare／vercel／self の単一選択。
    再生ページのラジオで指定）。選んだ経路を最初に試し、失敗したら従来の
    順（Cloudflare → Vercel → GAS／直結）でフォールバックする。
    route="auto"（未指定）は従来通り。キャッシュは経路ごとに分ける。

    v1.45 高速安定化：auto のときは Cloudflare と Vercel を直列でなく
    並列レースにする。従来は Worker がタイムアウト（12秒）まで沈黙すると
    Vercel の開始自体が12秒遅れ、チェーン全体の最悪時間が膨らんでいた。
    両方とも自前インフラへの冪等な GET で、返す形も同じため、速い方を
    採用しても意味は変わらない。両方失敗したときだけ従来通り GAS／直結
    （_fetch_via_self）へ進む。route を明示した場合はユーザーの選択を
    尊重し、従来の直列順（選択経路→旧順）を維持する。"""
    now = time.time()
    cache_key = video_id if route == "auto" else f"{video_id}|{route}"
    hit = _SELF_CACHE.get(cache_key)
    if hit and now - hit[0] < _SELF_TTL:
        return hit[1]
    if route == "auto":
        out = await _first_success([
            _fetch_via_worker(video_id, cache_key),
            _fetch_via_vercel(video_id, cache_key),
        ])
        if out:
            return out
        return await _fetch_via_self(video_id, cache_key)
    order = ["cloudflare", "vercel", "self"]
    order.remove(route)
    order.insert(0, route)
    for name in order:
        if name == "cloudflare":
            out = await _fetch_via_worker(video_id, cache_key)
        elif name == "vercel":
            out = await _fetch_via_vercel(video_id, cache_key)
        else:
            out = await _fetch_via_self(video_id, cache_key)
        if out:
            return out
    return None


async def _fetch_via_self(video_id: str, cache_key: str) -> dict | None:
    """GAS 中継／直結で取得する（従来の self-innertube 本体）。"""
    global _SELF_LAST_REASON, _SELF_DISABLED_UNTIL
    if _self_innertube_disabled():
        _SELF_LAST_REASON = "temporarily_disabled_ip_block_suspected"
        return None
    # v1.10: GAS 中継（Google Apps Script の UrlFetchApp から youtubei を叩く。
    # Render から youtubei への直結は接続層で遮断されるが、Google の IP からは
    # 通ると期待できる。Render 環境変数 GAS_INNERTUBE_URL にウェブアプリの
    # exec URL を設定すると有効になる。未設定なら従来の直結を試す。
    # GAS が設定済みのときは直結は試さない（Render からは通らないことが確定
    # 済みのため、待たせない）。GAS の応答は既に _ny 互換の簡易形。
    gas_url = os.environ.get("GAS_INNERTUBE_URL", "").strip().rstrip("/")
    if gas_url:
        try:
            # v1.45 高速化：共有クライアントを使う（理由は _fetch_via_worker と同じ）。
            cl = await get_client()
            r = await cl.get(gas_url, params={"videoId": video_id}, timeout=httpx.Timeout(10.0))
            if r.status_code == 429:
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
            out = {"formatStreams": fs, "adaptiveFormats": af, "_source": "gas-innertube",
                   "title": data.get("title") or ""}
            _self_cache_put(cache_key, out)
            _SELF_LAST_REASON = ""
            return out
        except httpx.TimeoutException:
            _SELF_LAST_REASON = "gas_timeout"
            return None
        except httpx.HTTPStatusError as e:
            _SELF_LAST_REASON = f"gas_http_{e.response.status_code}"
            return None
        except Exception as e:
            _SELF_LAST_REASON = f"gas_error_{type(e).__name__}"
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
                timeout=httpx.Timeout(_SELF_ATTEMPT_TIMEOUT),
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
            if not out["formatStreams"] and not out["adaptiveFormats"]:
                last_reason = "no_playable_formats_after_normalize"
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


@router.get("/api/selfstream/{video_id}")
async def api_self_stream(video_id: str, request: Request, route: str = "auto"):
    """自前 Innertube だけでストリームを取得する（診断・単体テスト用）。
    v1.71: ?route=cloudflare|vercel|self で優先経路を指定できる。"""
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    if route not in ("auto", "cloudflare", "vercel", "self"):
        route = "auto"
    out = await _fetch_self_innertube(video_id, route=route)
    if not out:
        return JSONResponse({"error": "self innertube fetch failed", "reason": _SELF_LAST_REASON or "unknown"}, status_code=502)
    from routers.vip import _role_of

    return JSONResponse(_limit_formats_for_role(out, await _role_of(request), emergency=await is_emergency()), headers={"X-Instance-Used": out.get("_source") or "innertube-self"})


def _piped_streams_to_invidious(data: dict) -> dict:
    """Piped /streams レスポンスを Invidious 互換の形に変換する。"""
    fs, af = [], []
    _qo = {'144p': 7, '240p': 6, '360p': 5, '480p': 4, '720p': 3, '1080p': 2, '1440p': 1, '2160p': 0}
    for s in data.get("videoStreams", []) or []:
        url = s.get("url") or ""
        if not url:
            continue
        fmt = (s.get("format") or "").upper()
        mime = s.get("mimeType") or ""
        quality = str(s.get("quality") or "")
        h = s.get("height") or 0
        w = s.get("width") or 0
        ext = "mp4" if "mp4" in mime.lower() else ("m3u8" if fmt == "HLS" else (mime.split("/")[-1].split(";")[0] or "mp4"))
        container = "mp4" if fmt in ("MP4", "MPEG_4", "MPEG4") else ("m3u8" if fmt == "HLS" else ext)
        item = {
            "url": url,
            "itag": str(s.get("itag", "")),
            "type": mime,
            "quality": quality,
            "qualityLabel": quality if quality else (f"{h}p" if h else ""),
            "fps": s.get("fps") or 0,
            "size": f"{w}x{h}" if w and h else "",
            "bitrate": str(int(s.get("bitrate") or 0)),
            "container": container,
            "encoding": _sc(s.get("codec") or ""),
        }
        if fmt == "HLS":
            item["isHls"] = True
        if s.get("videoOnly"):
            af.append(item)
        else:
            fs.append(item)
    for s in data.get("audioStreams", []) or []:
        url = s.get("url") or ""
        if not url:
            continue
        mime = s.get("mimeType") or ""
        af.append({
            "url": url,
            "itag": str(s.get("itag", "")),
            "type": mime,
            "quality": str(s.get("quality") or ""),
            "qualityLabel": "",
            "fps": 0,
            "size": "",
            "bitrate": str(int(s.get("bitrate") or 0)),
            "container": "webm" if "webm" in mime else "m4a",
            "encoding": _sc(s.get("codec") or ""),
        })
    if not fs and data.get("hls"):
        fs.append({
            "url": data["hls"],
            "itag": "",
            "type": "application/x-mpegurl",
            "quality": "",
            "qualityLabel": "",
            "fps": 0,
            "size": "",
            "bitrate": "0",
            "container": "m3u8",
            "encoding": "",
            "isHls": True,
        })
    fs.sort(key=lambda f: _qo.get(f.get("quality", ""), 9))
    return {"formatStreams": fs, "adaptiveFormats": af, "_source": "piped-alt"}


async def _fetch_alt_invidious(video_id: str) -> tuple[dict | None, str | None]:
    # v1.45 高速化：共有クライアントを使う（理由は _fetch_via_worker と同じ）。
    cl = await get_client()
    for base in _ALT_INVIDIOUS_INSTANCES:
        try:
            r = await cl.get(f"{base}/api/v1/videos/{video_id}", timeout=httpx.Timeout(_ALT_TIMEOUT))
            r.raise_for_status()
            data = r.json()
            if isinstance(data, dict) and data.get("error"):
                continue
            fs = data.get("formatStreams") or []
            af = data.get("adaptiveFormats") or []
            if not fs and not af:
                continue
            out = {
                "formatStreams": fs,
                "adaptiveFormats": af,
                "_source": "invidious-alt",
                "_invidious_instance": base,
            }
            if data.get("title"):
                out["title"] = data["title"]
            return out, base
        except Exception:
            continue
    return None, None


async def _fetch_piped_alt_one(inst: str, video_id: str) -> dict | None:
    """altstream 用に Piped 1件からストリームを取得する（v1.45で分離）。
    失敗・形式なしは None。共有クライアントを使う。"""
    try:
        cl = await get_client()
        r = await cl.get(f"{inst}/streams/{video_id}", timeout=httpx.Timeout(_ALT_TIMEOUT))
        r.raise_for_status()
        data = r.json()
        if isinstance(data, dict) and data.get("error"):
            return None
        out = _piped_streams_to_invidious(data)
        if not out["formatStreams"] and not out["adaptiveFormats"]:
            return None
        out["title"] = data.get("title") or ""
        out["_invidious_instance"] = inst
        return out
    except Exception:
        return None


@router.get("/api/altstream/{video_id}")
async def api_alt_stream(video_id: str, request: Request, route: str = "auto"):
    """自前 Innertube → Piped → Invidious の順で試す代替ストリーム取得。
    既存の取得元が失敗したときのフォールバック専用（前端の auto レース
    から呼ぶ）。v1.7 で自前 Innertube を最優先に追加。"""
    if not _YDL_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    # v1.71: 再生ページのラジオで選んだ優先経路（cloudflare/vercel/self）
    if route not in ("auto", "cloudflare", "vercel", "self"):
        route = "auto"
    from routers.vip import _role_of

    role = await _role_of(request)
    await _free_stream_delay(role)
    now = time.time()
    alt_key = video_id if route == "auto" else f"{video_id}|{route}"
    hit = _ALT_CACHE.get(alt_key)
    if hit and now - hit[0] < _ALT_TTL:
        return JSONResponse(_limit_formats_for_role(hit[1], role, emergency=await is_emergency()), headers={"X-Instance-Used": hit[2]})
    # 0) 自前 Innertube（v1.7・最優先。公開インスタンスに依存しない）
    self_out = await _fetch_self_innertube(video_id, route=route)
    if self_out:
        if len(_ALT_CACHE) >= _ALT_CACHE_MAX:
            _oldest = min(_ALT_CACHE, key=lambda k: _ALT_CACHE[k][0])
            _ALT_CACHE.pop(_oldest, None)
        _self_label = self_out.get("_source") or "innertube-self"
        _ALT_CACHE[alt_key] = (now, self_out, _self_label)
        return JSONResponse(_limit_formats_for_role(self_out, role, emergency=await is_emergency()), headers={"X-Instance-Used": _self_label})
    # 1) Piped インスタンスを試す
    # v1.45 高速化：従来は2件を直列に試しており、1件目がタイムアウト
    # （10秒）すると2件目の開始がその分遅れていた。両方とも冪等な GET
    # で結果の形も同じため、並列レースにして速い方を採用する（片方が
    # 半死状態でも、生きている方の応答時間だけで済む）。
    piped_out = await _first_success([
        _fetch_piped_alt_one(inst, video_id) for inst in _PIPED_INSTANCES
    ])
    if piped_out:
        inst = piped_out.get("_invidious_instance") or ""
        if len(_ALT_CACHE) >= _ALT_CACHE_MAX:
            _oldest = min(_ALT_CACHE, key=lambda k: _ALT_CACHE[k][0])
            _ALT_CACHE.pop(_oldest, None)
        _ALT_CACHE[alt_key] = (now, piped_out, inst)
        return JSONResponse(_limit_formats_for_role(piped_out, role, emergency=await is_emergency()), headers={"X-Instance-Used": inst})
    # 2) Invidious（chocolatemoo53）を試す
    out, used = await _fetch_alt_invidious(video_id)
    if out:
        if len(_ALT_CACHE) >= _ALT_CACHE_MAX:
            _oldest = min(_ALT_CACHE, key=lambda k: _ALT_CACHE[k][0])
            _ALT_CACHE.pop(_oldest, None)
        _ALT_CACHE[alt_key] = (now, out, used)
        return JSONResponse(_limit_formats_for_role(out, role, emergency=await is_emergency()), headers={"X-Instance-Used": used})
    return JSONResponse({"error": "no alternative stream source available"}, status_code=502)


# v1.18 VIP 区別化（v1.21 で強化）：Free は 360p まで・音声は最低ビットレートのみ。
_FREE_MAX_HEIGHT = 360


def _fmt_height(fmt: dict) -> int:
    """format の高さを数値で返す。分からなければ 0。"""
    ql = fmt.get("qualityLabel") or fmt.get("quality") or ""
    m = re.search(r"(\d+)", str(ql))
    if m:
        return int(m.group(1))
    size = fmt.get("size") or ""
    m2 = re.search(r"x(\d+)", str(size))
    return int(m2.group(1)) if m2 else 0


# v1.21: Free はわざと通信を遅くする（ストリーム取得の前に 1.5 秒待つ）。
# 直接の googlevideo 再生はアプリ側で速度制限できないため、ストリーム情報の
# 取得を遅らせることで「遅い回線」の体感にする。VIP/owner は待たせない。
_FREE_STREAM_DELAY_SECONDS = 1.5


async def _free_stream_delay(role: str | None) -> None:
    if role is None:
        await asyncio.sleep(_FREE_STREAM_DELAY_SECONDS)


def _limit_formats_for_role(data: dict, role: str | None, emergency: bool = False) -> dict:
    """ストリーム一覧を権限に合わせて絞る。Free だけ制限する。
    共有キャッシュを汚さないよう deep copy して返す。
    v1.29: 緊急帯域保護モードのときは全員が最低画質にする（映像は一番低い
    高さの 1 本だけ、音声は最低ビットレートの 1 本だけ。HLS は中で画質が
    変わるため使わない）。"""
    if not isinstance(data, dict):
        return data
    if role is not None and not emergency:
        return data
    out = copy.deepcopy(data)
    if emergency:
        kept_fs = [
            f for f in out.get("formatStreams") or []
            if (f.get("container") or "").lower() != "m3u8"
        ]
        heights = [_fmt_height(f) for f in kept_fs]
        if any(h > 0 for h in heights):
            min_h = min(h for h in heights if h > 0)
            kept_fs = [f for f in kept_fs if _fmt_height(f) == min_h][:1]
        out["formatStreams"] = kept_fs
        videos, audios, others = [], [], []
        for f in out.get("adaptiveFormats") or []:
            t = f.get("type") or ""
            if t.startswith("video/"):
                videos.append(f)
            elif t.startswith("audio/"):
                audios.append(f)
            else:
                others.append(f)
        v_heights = [_fmt_height(f) for f in videos]
        if videos and any(h > 0 for h in v_heights):
            min_h = min(h for h in v_heights if h > 0)
            videos = [f for f in videos if _fmt_height(f) == min_h][:1]
        if audios:
            # 音声は最低ビットレートの 1 本だけ残す。
            audios = [min(audios, key=lambda f: int(f.get("bitrate") or 0))]
        out["adaptiveFormats"] = videos + audios + others
        return out
    kept_fs = []
    for f in out.get("formatStreams") or []:
        if (f.get("container") or "").lower() == "m3u8":
            continue  # HLS マニフェストは中で画質が変わるため Free では使わない
        h = _fmt_height(f)
        if h and h > _FREE_MAX_HEIGHT:
            continue
        kept_fs.append(f)
    out["formatStreams"] = kept_fs
    videos, audios, others = [], [], []
    for f in out.get("adaptiveFormats") or []:
        t = f.get("type") or ""
        if t.startswith("video/"):
            videos.append(f)
        elif t.startswith("audio/"):
            audios.append(f)
        else:
            others.append(f)
    videos = [f for f in videos if not _fmt_height(f) or _fmt_height(f) <= _FREE_MAX_HEIGHT]
    if audios:
        # 音声は最低ビットレートの 1 本だけ残す（「音質もよくないやつ」）
        audios = [min(audios, key=lambda f: int(f.get("bitrate") or 0))]
    out["adaptiveFormats"] = videos + audios + others
    return out


# v1.51：/proxy/piped-stream の1リクエストあたり転送上限（64MB）。
# HLSセグメントは通常数MBのため十分で、異常な長時間中継を防ぐ。
_PIPED_STREAM_MAX_BYTES = 64 * 1024 * 1024


def _is_piped_proxy_url_allowed(url: str) -> bool:
    from urllib.parse import urlparse

    parsed = urlparse(url)
    hostname = parsed.hostname or ""
    return (
        hostname.startswith("pipedproxy.")
        or hostname.startswith("proxy.")
        or hostname in {"api.piped.private.coffee", "pipedapi.ducks.party", "piped-proxy.ducks.party"}
        or hostname.endswith(".piped.private.coffee")
        or hostname == "proxy.piped.private.coffee"
        or hostname.endswith(".ducks.party")
        or hostname.endswith(".googlevideo.com")
        or hostname == "googlevideo.com"
        or hostname.endswith(".youtube.com")
        or hostname == "player.odycdn.com"
        or hostname.endswith(".odycdn.com")
        or hostname.endswith(".ggpht.com")
    )


def _rewrite_hls_manifest(body: str, base_url: str) -> str:
    """m3u8 内の相対/絶対URLを自プロキシ経由のURLへ書き換える。"""
    from urllib.parse import urljoin

    lines = body.splitlines()
    out_lines: list[str] = []
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            if stripped.startswith("#EXT-X-KEY") or stripped.startswith("#EXT-X-MEDIA"):
                import re

                def _repl(m: "re.Match") -> str:
                    orig = m.group(1)
                    absolute = urljoin(base_url, orig)
                    return f'URI="/proxy/piped-stream?url={quote(absolute)}"'

                line = re.sub(r'URI="([^"]+)"', _repl, line)
            out_lines.append(line)
            continue
        absolute = urljoin(base_url, stripped)
        out_lines.append(f"/proxy/piped-stream?url={quote(absolute)}")
    return "\n".join(out_lines) + "\n"


@router.get("/proxy/piped-stream")
async def proxy_piped_stream(url: str, request: Request):
    # v1.51：直接取得の可否を調査した結果、中継を残すことにした。
    # Piped の HLS セグメントは piped-proxy.* / googlevideo.com 等から来るが、
    # googlevideo は ACAO を返さず、piped-proxy は URL の有効期限が切れると
    # 500 になるため、ブラウザ（hls.js の XHR）から直接取れる保証がない。
    # oydcdn だけ ACAO:* を確認。直接化すると Chrome で再生が壊れる恐れが
    # あるため、中継は残し、代わりに1リクエストの転送量と読取時間に上限を
    # 付けて Render の帯域を抑える（セグメントは通常数MBのため 64MB で十分）。
    from fastapi.responses import PlainTextResponse, StreamingResponse

    if not _is_piped_proxy_url_allowed(url):
        return JSONResponse({"error": "不正なURL"}, status_code=400)

    req_headers: dict[str, str] = {}
    range_val = request.headers.get("range")
    if range_val:
        req_headers["Range"] = range_val

    cl = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=10.0, read=30.0, write=10.0, pool=5.0),
        follow_redirects=True,
    )
    is_manifest = ".m3u8" in url or "/manifest/hls_" in url

    if is_manifest:
        try:
            resp = await cl.get(url, headers=req_headers)
        except Exception as e:
            await cl.aclose()
            return JSONResponse({"error": str(e)}, status_code=502)
        try:
            content_type = resp.headers.get("content-type", "application/vnd.apple.mpegurl")
            rewritten = _rewrite_hls_manifest(resp.text, str(resp.url))
            return PlainTextResponse(
                rewritten,
                status_code=resp.status_code,
                media_type=content_type,
                headers={"cache-control": "no-cache"},
            )
        finally:
            await cl.aclose()

    try:
        req = cl.build_request("GET", url, headers=req_headers)
        resp = await cl.send(req, stream=True)
    except Exception as e:
        await cl.aclose()
        return JSONResponse({"error": str(e)}, status_code=502)

    fwd: dict[str, str] = {}
    for h in ("content-type", "content-length", "content-range", "accept-ranges", "cache-control"):
        if h in resp.headers:
            fwd[h] = resp.headers[h]
    if "accept-ranges" not in fwd:
        fwd["accept-ranges"] = "bytes"

    async def _gen():
        # v1.51：1リクエストの転送量に上限（64MB）。超えたら打ち切る。
        sent = 0
        try:
            async for chunk in resp.aiter_bytes(65536):
                sent += len(chunk)
                if sent > _PIPED_STREAM_MAX_BYTES:
                    break
                yield chunk
        finally:
            await resp.aclose()
            await cl.aclose()

    return StreamingResponse(_gen(), status_code=resp.status_code, headers=fwd)


