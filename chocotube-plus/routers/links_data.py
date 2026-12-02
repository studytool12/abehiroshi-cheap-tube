"""配布リンク集のデータ。

リストの形式は YESmaru 氏の「RECJ配布」（カテゴリ別・追加日付きリンク集）を
参考にした。各リンクは当方で生存確認できたものだけを掲載している。
確認日は LINKS_CHECKED_DATE を参照。
"""

LINKS_CHECKED_DATE = "2026-12-02"

CATEGORIES = [
    {"id": "youtube", "label": "YouTube系"},
    {"id": "downloader", "label": "ダウンローダー系"},
]

DISTRIBUTION_LINKS = [
    # ---- YouTube系 ----
    {
        "name": "うおTube",
        "url": "https://script.google.com/a/macros/kawasaki-edu.ed.jp/s/AKfycbyAGkj0YfVq1W3dCuTNtBjHFiZPp5x1sxH8cySIQE23vYBZcxFUQsEBrAgCEBsk9BfFew/exec",
        "category": "youtube",
        "added": "2026-11-24",
        "note": "GAS製",
    },
    {
        "name": "しあPlus",
        "url": "https://script.google.com/macros/s/AKfycbxx72VMHQi09-GPiBe-hlHcjjsHkxcdgWz8FvJGhy0qON8OMyTbzF3BX2zIqA5VasdckA/exec",
        "category": "youtube",
        "added": "2026-11-16",
        "note": "GAS製",
    },
    {
        "name": "RTube",
        "url": "https://script.google.com/macros/s/AKfycbzhWWdQkaG76rE-KYklKYoxfZXCxi1jykAlRYjXCHOkJwQDiJwgNvygMAFNGieM0z3g/exec",
        "category": "youtube",
        "added": "2026-10-27",
        "note": "GAS製",
    },
    {
        "name": "YTLight",
        "url": "https://html.cafe/x2368bcd4",
        "category": "youtube",
        "added": "2026-10-21",
        "note": "html.cafe",
    },
    {
        "name": "Helium",
        "url": "https://html.cafe/x03a6df02",
        "category": "youtube",
        "added": "2026-10-21",
        "note": "html.cafe",
    },
    {
        "name": "Helium（ミラー）",
        "url": "https://html.cafe/x18d21373",
        "category": "youtube",
        "added": "2026-10-21",
        "note": "Heliumのミラー・html.cafe",
    },
    {
        "name": "StreamTube",
        "url": "https://video-stream-hubzip--kurouto.replit.app/",
        "category": "youtube",
        "added": "2026-10-20",
        "note": "パスワード: Stream",
    },
    {
        "name": "しあTube",
        "url": "https://script.google.com/macros/s/AKfycbzn6_WTs8NnPB_5YWJxMAi84Lm4zIPAt2VWssQuVyECWBFo9ZIpq9y4Rv5kW5M3ajgb/exec",
        "category": "youtube",
        "added": "2026-10-17",
        "note": "GAS製",
    },
    {
        "name": "海斗Tube",
        "url": "https://script.google.com/macros/s/AKfycbxxDjsRjMZnEge1_mjHV5WRem7etxCENhSWT0gXhuwTdQX52GOm6dtQOWVNBgte0MkgUQ/exec",
        "category": "youtube",
        "added": "2026-10-06",
        "note": "GAS製",
    },
    {
        "name": "syame tube",
        "url": "https://script.google.com/macros/s/AKfycbycxjFSMump2Xa71T998tVhs26yjVBckHLLS3IOl5ZLuPyQxd3dmvdQ8yCoqMSkA4RrVA/exec",
        "category": "youtube",
        "added": "2026-10-06",
        "note": "GAS製",
    },
    {
        "name": "Wista",
        "url": "https://m5m8p4.csb.app/",
        "category": "youtube",
        "added": "2026-10-02",
        "note": "",
    },
    {
        "name": "ちょこ（nana-17）",
        "url": "https://choco-tube-plus-nana-17.onrender.com/",
        "category": "youtube",
        "added": "2026-10-02",
        "note": "Choco-tube-plusのミラー（要ログイン）",
    },
    {
        "name": "ちょこ（nana-16）",
        "url": "https://choco-tube-plus-nana-16.onrender.com/",
        "category": "youtube",
        "added": "2026-10-02",
        "note": "Choco-tube-plusのミラー（要ログイン）",
    },
    {
        "name": "いくらTube",
        "url": "https://script.google.com/macros/s/AKfycbwW2uVr6_zt3AztFHqIbyrQAe_kAqrDPVjXmjCcpJuYhAAcu4ujy5u4y26B0-a7nKkX/exec",
        "category": "youtube",
        "added": "2026-10-02",
        "note": "GAS製",
    },
    # ---- ダウンローダー系 ----
    {
        "name": "海斗ダウンローダー",
        "url": "https://script.google.com/macros/s/AKfycbxilFYx8SniWbvvn89YXI5INsKEnEQ2Qfj64gHkGvQEzSDfgOgN_U6gZeKU6eJQuFEagQ/exec",
        "category": "downloader",
        "added": "2026-10-29",
        "note": "GAS製",
    },
    {
        "name": "ssemble",
        "url": "https://app.ssemble.com/youtube-downloader",
        "category": "downloader",
        "added": "2026-10-29",
        "note": "",
    },
    {
        "name": "Apowersoft",
        "url": "https://www.apowersoft.jp/online-video-downloader",
        "category": "downloader",
        "added": "2026-10-29",
        "note": "",
    },
    {
        "name": "copychecker",
        "url": "https://copychecker.com/ja/video-downloader",
        "category": "downloader",
        "added": "2026-10-29",
        "note": "",
    },
    {
        "name": "transcript.lol（MP4ダウンローダー）",
        "url": "https://transcript.lol/tools/youtube-mp4-downloader",
        "category": "downloader",
        "added": "2026-10-29",
        "note": "",
    },
    {
        "name": "transcript.lol（YouTube to MP4）",
        "url": "https://transcript.lol/tools/youtube-to-mp4",
        "category": "downloader",
        "added": "2026-10-05",
        "note": "",
    },
]
