from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, HTMLResponse
import os

from core import templates

router = APIRouter()


# v1.74: /tool 一覧のハンドラ。元は routers/tool/youtube.py にあったが
# youtube ルーター削除に伴いこちらへ移設（tool/home.html を返すだけ）。
@router.get("/tool")
async def tool_index(request: Request):
    return templates.TemplateResponse(request, "tool/home.html", {"active": "tool"})


GAMES = [
    {
        "slug": "2048",
        "title": "2048",
        "thumb": "/photo/game/2048.webp",
        "desc": "スライドしてタイルを合体！2048を目指す数字パズル。シンプルだが奥が深い。",
        "file": "templates/tool/game/fun/2048.html",
        "genre": "パズル",
        "added": "2025-06-10",
    },
    {
        "slug": "backroom",
        "title": "Backrooms",
        "thumb": "/photo/game/backroom.webp",
        "desc": "バックルームの不気味な迷宮を探索するホラーサバイバルゲーム。",
        "file": "templates/tool/game/fun/backroom.html",
        "genre": "ホラー",
        "added": "2025-06-10",
    },
    {
        "slug": "battle_star",
        "title": "Battle Star",
        "thumb": "/photo/game/battle_star.webp",
        "desc": "星をめぐる宇宙バトルアクション。敵を倒して銀河の覇者を目指せ。",
        "file": "templates/tool/game/fun/battle_star.html",
        "genre": "アクション",
        "added": "2025-06-10",
    },
    {
        "slug": "block-blast",
        "title": "Block Blast",
        "thumb": "/photo/game/block-blast.webp",
        "desc": "ブロックを配置してラインを消す爽快パズルゲーム。",
        "file": "templates/tool/game/fun/block-blast.html",
        "genre": "パズル",
        "added": "2025-06-10",
    },
    {
        "slug": "Count_Master",
        "title": "Count Masters",
        "thumb": "/photo/game/Count_Masters.webp",
        "desc": "仲間を増やしながら走り、敵を数の力で圧倒するカジュアルバトル。",
        "file": "templates/tool/game/fun/Count_Master.html",
        "genre": "カジュアル",
        "added": "2025-06-10",
    },
    {
        "slug": "dyping",
        "title": "DyPing",
        "thumb": "/photo/game/dyping.webp",
        "desc": "世にも奇妙なtyping~ダイピング~",
        "file": "templates/tool/game/fun/dyping.html",
        "genre": "タイピング",
        "added": "2025-06-10",
    },
    {
        "slug": "hole-io",
        "title": "Hole.io",
        "thumb": "/photo/game/hole.io.webp",
        "desc": "穴を大きくしながら街を丸ごと飲み込む .io ゲーム。制限時間内に最大を目指せ。",
        "file": "templates/tool/game/fun/hole-io.html",
        "genre": "カジュアル",
        "added": "2025-06-10",
    },
    {
        "slug": "needy-streamer-overload",
        "title": "Needy Streamer Overload",
        "thumb": "/photo/game/needy-streamer-overload.webp",
        "desc": "ストレス限界の配信者「あめちゃん」を支える異色のシミュレーション。",
        "file": "templates/tool/game/fun/needy-streamer-overload.html",
        "genre": "シミュレーション",
        "added": "2025-06-10",
    },
    {
        "slug": "repo",
        "title": "Repo",
        "thumb": "/photo/game/repo.webp",
        "desc": "リポから物資を回収して帰還するサバイバルシミュレーション。",
        "file": "templates/tool/game/fun/repo.html",
        "genre": "シミュレーション",
        "added": "2025-06-10",
    },
    {
        "slug": "run-1",
        "title": "Run 1",
        "thumb": "/photo/game/run-1.webp",
        "desc": "宇宙トンネルをひたすら走り続けるエンドレスパルクールアクション。",
        "file": "templates/tool/game/fun/run-1.html",
        "genre": "アクション",
        "added": "2025-06-10",
    },
    {
        "slug": "run-3",
        "title": "Run 3",
        "thumb": "/photo/game/run3.webp",
        "desc": "宇宙の果てまで続くトンネルを疾走する人気エンドレスランナー第3弾。",
        "file": "templates/tool/game/fun/run-3.html",
        "genre": "アクション",
        "added": "2025-06-10",
    },
    {
        "slug": "run-3-freezenova",
        "title": "Run 3 (Freezenova)",
        "thumb": "/photo/game/run-3freezenova.webp",
        "desc": "Freezenova版のRun 3。宇宙トンネルを3Dで駆け抜けろ。",
        "file": "templates/tool/game/fun/run-3-freezenova.html",
        "genre": "アクション",
        "added": "2025-06-10",
    },
    {
        "slug": "snow-rider",
        "title": "Snow Rider",
        "thumb": "/photo/game/snow-rider.webp",
        "desc": "雪山をそりで滑り降りる爽快スノーレースゲーム。障害物を避けながら距離を稼げ。",
        "file": "templates/tool/game/fun/snow-rider.html",
        "genre": "アクション",
        "added": "2025-06-10",
    },
    {
        "slug": "snow-rider-3d",
        "title": "Snow Rider 3D",
        "thumb": "/photo/game/snow-rider-3d.webp",
        "desc": "3Dグラフィックで楽しむスノーライダー。スピード感あふれる雪山ランゲーム。",
        "file": "templates/tool/game/fun/snow-rider-3d.html",
        "genre": "アクション",
        "added": "2025-06-10",
    },
    {
        "slug": "steal-a-brainrot",
        "title": "Steal a Brainrot",
        "thumb": "/photo/game/steal-a-brainrot.webp",
        "desc": "ブレインロットキャラを盗み合う戦略カジュアルゲーム。素早く動いて相手より多く集めろ。",
        "file": "templates/tool/game/fun/steal-a-brainrot.html",
        "genre": "カジュアル",
        "added": "2025-06-10",
    },
    {
        "slug": "steal-brainrot-duel",
        "title": "Steal Brainrot Duel",
        "thumb": "/photo/game/steal-brainrot-duel.webp",
        "desc": "1対1のブレインロット対決。相手より素早く奪い取れ！",
        "file": "templates/tool/game/fun/steal-brainrot-duel.html",
        "genre": "カジュアル",
        "added": "2025-06-10",
    },
    {
        "slug": "steal-brainrot-heist",
        "title": "Steal Brainrot Heist",
        "thumb": "/photo/game/steal-brainrot-heist.webp",
        "desc": "チームで挑むブレインロット強奪作戦。連携プレイで大量ゲットを狙え。",
        "file": "templates/tool/game/fun/steal-brainrot-heist.html",
        "genre": "カジュアル",
        "added": "2025-06-10",
    },
    {
        "slug": "super-mario-64",
        "title": "Super Mario 64",
        "thumb": "/photo/game/super-mario-64.webp",
        "desc": "伝説の3Dアクション、ブラウザで遊べるマリオ64。星を集めてクッパを倒せ！",
        "file": "templates/tool/game/fun/super-mario-64.html",
        "genre": "アクション",
        "added": "2025-06-10",
    },
    {
        "slug": "tomodachi-collection",
        "title": "Tomodachi Collection",
        "thumb": "/photo/game/tomodachi-collection.webp",
        "desc": "島でともだちと暮らすほのぼのライフシミュレーション。DSの名作がブラウザで。",
        "file": "templates/tool/game/fun/tomodachi-collection.html",
        "genre": "シミュレーション",
        "added": "2025-06-10",
    },
    {
        "slug": "cobb-can-move",
        "title": "Cobb Can Move",
        "thumb": "/photo/game/cobb-can-move.webp",
        "desc": "敵だけがレベルアップし続けるホラーゲーム。果たして生き残れるか？",
        "file": "templates/tool/game/fun/cobb-can-move.html",
        "genre": "ホラー",
        "added": "2025-06-12",
    },
    {
        "slug": "snake",
        "title": "スネーク",
        "thumb": "/photo/game/snake.svg",
        "desc": "エサを食べてどんどん長くなる定番ヘビゲーム。壁と自分の体にぶつからないように！キーボード・スマホ両対応。",
        "file": "templates/tool/game/fun/snake.html",
        "genre": "アクション",
        "added": "2026-12-10",
    },
    {
        "slug": "memory-match",
        "title": "神経衰弱",
        "thumb": "/photo/game/memory-match.svg",
        "desc": "同じ絵を2枚めくってペアを作る記憶ゲーム。かんたんモード（6ペア）もあるよ。",
        "file": "templates/tool/game/fun/memory-match.html",
        "genre": "パズル",
        "added": "2026-12-10",
    },
    {
        "slug": "choco-quiz",
        "title": "チョコクイズ",
        "thumb": "/photo/game/choco-quiz.svg",
        "desc": "チョコレートの知識を試す本格クイズ！ステージ1〜5＆エンドレスモードで腕試し。",
        "file": "templates/tool/game/fun/choco-quiz.html",
        "genre": "クイズ",
        "added": "2025-06-15",
    },
]

_GAME_MAP = {g["slug"]: g for g in GAMES}


@router.get("/tool/game")
async def game_landing(request: Request):
    return templates.TemplateResponse(
        request, "tool/game/landing.html", {"active": "tool"}
    )


@router.get("/tool/game/fun")
async def game_fun(request: Request):
    return templates.TemplateResponse(
        request, "tool/game/home.html", {"games": GAMES, "active": "tool"}
    )


@router.get("/tool/game/cloudmoon")
async def game_cloudmoon():
    return FileResponse("templates/tool/game/cloudmoon/index.html", media_type="text/html")


@router.get("/tool/game/raw/{game_slug}")
async def game_raw(game_slug: str):
    game = _GAME_MAP.get(game_slug)
    if game is None or not os.path.exists(game["file"]):
        from fastapi.responses import Response
        return Response(status_code=404)
    return FileResponse(game["file"], media_type="text/html")


@router.get("/tool/game/{game_slug}")
async def game_play(request: Request, game_slug: str):
    game = _GAME_MAP.get(game_slug)
    if game is None or not os.path.exists(game["file"]):
        from fastapi.responses import RedirectResponse
        return RedirectResponse("/tool/game")
    return templates.TemplateResponse(
        request, "tool/game/play.html", {"game": game, "active": "tool"}
    )
