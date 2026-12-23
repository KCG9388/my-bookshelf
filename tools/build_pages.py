# -*- coding: utf-8 -*-
"""Concento 靜態頁產生器:content/ → guide/、lists/、404.html、sitemap.xml、assets/og/

用法(在 repo 根目錄,或任何地方都可以):
  python tools/build_pages.py              產正式頁,直接寫進 repo 根目錄(要 commit)
  python tools/build_pages.py --demo       連 content/lists/_demo-*.json 一起產,寫到暫存的預覽夾
  python tools/build_pages.py --out DIR    寫到別的資料夾(會一併複製預覽需要的站內資源)

規則:
  - 只用標準函式庫 + Pillow(預覽卡)。
  - 同樣輸入跑兩次,輸出位元組相同:日期一律取自內容檔,不寫建置時間。
  - pages.css 開頭的變數區塊從 style.css 的 :root 抄過來;字體連結從 index.html 抄過來。
  - 網站根目錄 = repo 根目錄;資源用根相對路徑,頁面連結用有結尾斜線的乾淨網址。
"""
import argparse
import hashlib
import html
import json
import re
import shutil
import sys
import tempfile
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
SITE = "https://concento.io"
MAIL = "contact@concento.io"
FONT_SERIF = Path(r"C:\Windows\Fonts\NotoSerifTC-VF.ttf")
FONT_SANS = Path(r"C:\Windows\Fonts\NotoSansTC-VF.ttf")
# 預覽夾(--out / --demo)需要的站內資源
PREVIEW_ASSETS = ["index.html", "privacy.html", "terms.html", "track.js", "favicon-32.png", "apple-touch-icon.png",
                  "robots.txt", "assets/logo.png"]
NAV = [("/lists/", "書單"), ("/guide/similarity/", "相似度怎麼算"), ("/guide/goodreads/", "從 Goodreads 搬家")]
LISTS_META = {
    "title": "書單：得獎作品與繁體中文版對照 | Concento",
    "h1": "書單",
    "description": "依公開標準整理的書單：每份都寫明選書標準、更新日期與資料來源，逐本列出書名、作者、出版社、出版年與 ISBN；翻譯作品另列原文書名與譯者，也標出還沒有繁體中文版的書。",
    "og_sub": "選書標準與資料來源都寫在頁面上",
    "lead": "每份書單都寫明選書標準、更新日期與資料來源；翻譯作品逐本對照有沒有繁體中文版。",
    "cta": "把讀過的書加進你的書架，看看誰跟你讀得最像。",
}
LIST_CTA = "讀過其中幾本？把它們加進你的書架，看看誰跟你讀得最像。"
ZH_NOTE = {"none": "截至更新日未查到繁體中文版", "unknown": "繁體中文版資料待確認"}

warnings = []


def warn(msg):
    warnings.append(msg)


# ── 小工具 ──────────────────────────────────────────────
def read(path):
    with open(path, encoding="utf-8", newline="") as f:
        return f.read().replace("\r\n", "\n")


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def esc(s):
    return html.escape(str(s), quote=True)


def val(d, key):
    """取欄位並轉成乾淨字串;沒有 / null / 空字串一律回空字串。"""
    v = (d or {}).get(key)
    return "" if v is None else str(v).strip()


def half_width(s):
    return sum(2 if unicodedata.east_asian_width(c) in "WFA" else 1 for c in s)


def http_url(u):
    p = urlsplit(u)
    return p.scheme in ("http", "https") and bool(p.netloc)


def check_date(s, where):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s or ""):
        sys.exit(f"錯誤:{where} 的日期要是 YYYY-MM-DD,現在是 {s!r}")
    return s


def zh_date(s):
    y, m, d = s.split("-")
    return f"{y} 年 {int(m)} 月 {int(d)} 日"


def zh_month(s):
    """出版年月:2025-03 / 2025-03-15 / 2025 都吃;認不得就原樣顯示。"""
    m = re.fullmatch(r"(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?", s)
    if not m:
        return s
    out = f"{m[1]} 年"
    return out + (f" {int(m[2])} 月" if m[2] else "")


def isbn13_ok(s):
    return bool(re.fullmatch(r"\d{13}", s)) and sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(s)) % 10 == 0


def jsonld(obj):
    # </script> 不能出現在 script 裡;\u003c 在 JSON 裡等於 <
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


# ── 從既有檔案抄過來的東西 ──────────────────────────────
def root_tokens():
    m = re.search(r"^:root \{\n.*?^\}\n", read(ROOT / "style.css"), re.S | re.M)
    if not m:
        sys.exit("錯誤:style.css 找不到 :root 區塊")
    return m[0]


def font_links():
    m = re.search(r'<link href="(https://fonts\.googleapis\.com/css2\?[^"]+)" rel="stylesheet" />', read(ROOT / "index.html"))
    if not m:
        sys.exit("錯誤:index.html 找不到 Google Fonts 連結")
    return m[1]


def sync_pages_css():
    path = ROOT / "pages.css"
    css = read(path)
    a, b = "/* tokens:start", "/* tokens:end */"
    if css.count(a) != 1 or css.count(b) != 1:
        sys.exit("錯誤:pages.css 的 tokens:start / tokens:end 標記不見了")
    head, rest = css.split(a)
    first_line = rest.split("\n", 1)[0]
    tail = css.split(b)[1]
    new = f"{head}{a}{first_line}\n{root_tokens()}{b}{tail}"
    if new != css:
        write(path, new)
    if re.search(r"#[0-9a-fA-F]{3,8}\b", tail) or re.search(r"\b(?:rgb|hsl)a?\(", tail):
        warn("pages.css 的變數區塊以外有寫死的色碼")
    return new


# ── 頁面外框 ────────────────────────────────────────────
class Page:
    def __init__(self, path, title, description, h1, body, og_sub, lastmod, crumbs=(), ld=(), noindex=False, cls=""):
        self.path, self.title, self.description, self.h1, self.body = path, title, description, h1, body
        self.og_sub, self.lastmod, self.crumbs, self.ld = og_sub, lastmod, list(crumbs), list(ld)
        self.noindex, self.cls = noindex, cls

    @property
    def is_404(self):
        return self.path == "404.html"

    @property
    def url(self):
        return f"{SITE}/{self.path}/"

    @property
    def og_file(self):
        return "assets/og/" + self.path.replace("/", "-") + ".jpg"

    @property
    def out_file(self):
        return self.path if self.is_404 else self.path + "/index.html"


def cta_block(text):
    return (f'<aside class="cta">\n  <p>{esc(text)}</p>\n'
            f'  <a class="btn btn-lg" href="/" data-cta>免費開始使用</a>\n</aside>')


def crumbs_html(crumbs):
    items = [f'<li><a href="{u}">{esc(n)}</a></li>' if u else f'<li aria-current="page">{esc(n)}</li>' for n, u in crumbs]
    return '<nav class="crumbs" aria-label="所在位置"><ol>' + "".join(items) + "</ol></nav>"


def crumbs_ld(page):
    return {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i, "name": n, "item": SITE + u if u else page.url}
        for i, (n, u) in enumerate(page.crumbs, 1)]}


def render(page, ctx):
    here = f"/{page.path}/"
    nav = "".join(
        f'<a href="{u}"{" aria-current=" + chr(34) + ("page" if here == u else "true") + chr(34) if here.startswith(u) else ""}>{esc(n)}</a>'
        for u, n in NAV)
    head = [
        '<meta charset="UTF-8" />',
        '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
        f"<title>{esc(page.title)}</title>",
        f'<meta name="description" content="{esc(page.description)}" />',
    ]
    if page.noindex:
        head.append('<meta name="robots" content="noindex" />')
    if not page.is_404:   # 404 會出現在任何網址上,不該宣告自己的正式網址或分享卡
        og = f"{SITE}/{page.og_file}"
        og_type = "article" if page.path.startswith("guide/") else "website"
        head += [
            f'<link rel="canonical" href="{page.url}" />',
            f'<meta property="og:type" content="{og_type}" />',
            '<meta property="og:site_name" content="Concento" />',
            '<meta property="og:locale" content="zh_TW" />',
            f'<meta property="og:url" content="{page.url}" />',
            f'<meta property="og:title" content="{esc(page.h1)}" />',
            f'<meta property="og:description" content="{esc(page.description)}" />',
            f'<meta property="og:image" content="{og}" />',
            '<meta property="og:image:width" content="1200" />',
            '<meta property="og:image:height" content="630" />',
            f'<meta property="og:image:alt" content="{esc(page.h1)}" />',
            '<meta name="twitter:card" content="summary_large_image" />',
            f'<meta name="twitter:title" content="{esc(page.h1)}" />',
            f'<meta name="twitter:description" content="{esc(page.description)}" />',
            f'<meta name="twitter:image" content="{og}" />',
        ]
        head += [f'<script type="application/ld+json">{jsonld(x)}</script>' for x in [*page.ld, crumbs_ld(page)]]
    head += [
        f'<meta name="theme-color" content="{ctx["paper"]}" />',
        '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />',
        '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
        '<link rel="preconnect" href="https://fonts.googleapis.com" />',
        '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />',
        f'<link href="{ctx["fonts"]}" rel="stylesheet" />',
        f'<link rel="stylesheet" href="/pages.css?v={ctx["css_v"]}" />',
    ]
    head_html = "\n".join("  " + h for h in head)
    crumbs = "" if page.is_404 else crumbs_html(page.crumbs) + "\n"
    return f"""<!DOCTYPE html>
<!-- 這個檔由 tools/build_pages.py 產生,不要直接改;內容在 content/,樣式在 pages.css -->
<html lang="zh-Hant">
<head>
{head_html}
</head>
<body>
<a class="skip" href="#main">跳到內容</a>
<header class="site-head">
  <div class="site-head-in">
    <a class="logo" href="/"><img src="/assets/logo.png" width="800" height="197" alt="Concento 首頁" /></a>
    <nav class="site-nav" aria-label="主選單">{nav}</nav>
    <a class="btn" href="/" data-cta>免費開始使用</a>
  </div>
</header>
<main id="main" class="{page.cls}">
{crumbs}{page.body}
</main>
<footer class="site-foot">
  <nav aria-label="頁尾">
    <a href="/privacy.html">隱私權政策</a>
    <a href="/terms.html">服務條款</a>
    <a href="mailto:{MAIL}">{MAIL}</a>
  </nav>
  <p>© 2026 Concento</p>
</footer>
<script src="/track.js?v={ctx["track_v"]}"></script>
<script>
if (window.cstat) {{
  cstat.track("page_view");
  document.addEventListener("click", function (e) {{ if (e.target.closest("[data-cta]")) cstat.track("page_cta"); }});
}}
</script>
</body>
</html>
"""


# ── 說明頁 ──────────────────────────────────────────────
def load_guides():
    pages = []
    for f in sorted((ROOT / "content/guide").glob("*.frag")):
        m = re.match(r"<!--meta\n(.*?)\n-->\n(.*)", read(f), re.S)
        if not m:
            sys.exit(f"錯誤:{f.name} 開頭要有 <!--meta {{...}} --> 檔頭")
        meta, body = json.loads(m[1]), m[2].strip()
        for k in ("path", "title", "h1", "crumb", "description", "og_sub", "published", "updated", "cta"):
            if not meta.get(k):
                sys.exit(f"錯誤:{f.name} 檔頭缺 {k}")
        check_date(meta["published"], f.name)
        check_date(meta["updated"], f.name)
        page = Page(meta["path"], meta["title"], meta["description"], meta["h1"], "", meta["og_sub"], meta["updated"],
                    crumbs=[("首頁", "/"), (meta["crumb"], None)], cls="page-guide")
        page.body = (f'<article class="prose">\n<h1>{esc(meta["h1"])}</h1>\n'
                     f'<p class="updated">更新日期 <time datetime="{meta["updated"]}">{zh_date(meta["updated"])}</time></p>\n'
                     f'{body}\n</article>\n{cta_block(meta["cta"])}')
        org = {"@type": "Organization", "name": "Concento", "url": SITE + "/",
               "logo": {"@type": "ImageObject", "url": SITE + "/icon-512.png"}}
        page.ld = [{"@context": "https://schema.org", "@type": "Article", "headline": meta["h1"],
                    "description": meta["description"], "image": f"{SITE}/{page.og_file}", "inLanguage": "zh-Hant",
                    "datePublished": meta["published"], "dateModified": meta["updated"],
                    "mainEntityOfPage": page.url, "author": org, "publisher": org}]
        pages.append(page)
    return pages


# ── 書單頁 ──────────────────────────────────────────────
def check_list(data, name):
    """必填缺了就停;選填或可疑的只提醒。"""
    for k in ("slug", "title", "description", "criteria", "updated"):
        if not val(data, k):
            sys.exit(f"錯誤:{name} 缺 {k}")
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", data["slug"]):
        sys.exit(f"錯誤:{name} 的 slug 只能用小寫英數與連字號")
    check_date(data["updated"], name)
    if not data.get("items"):
        sys.exit(f"錯誤:{name} 沒有 items")
    if not data.get("intro"):
        warn(f"{name}:沒有 intro")
    if not data.get("sources"):
        warn(f"{name}:沒有 sources")
    for s in data.get("sources") or []:
        if not http_url(val(s, "url")):
            warn(f"{name}:來源網址不是 http(s):{val(s, 'label')}")
    for i, it in enumerate(data["items"], 1):
        tag = f"{name} 第 {i} 筆"
        st, zh = it.get("zh_status"), it.get("zh")
        if st not in ("published", "none", "unknown"):
            sys.exit(f"錯誤:{tag} 的 zh_status 是 {st!r}")
        if st == "published" and not val(zh, "title"):
            warn(f"{tag}:標成有繁中版,但沒有繁中書名")
        if st != "published" and zh:
            warn(f"{tag}:標成 {st} 卻有 zh 資料(頁面不會顯示)")
        if not val(it, "orig_title"):
            if st != "published" or not val(zh, "title"):
                sys.exit(f"錯誤:{tag} 原文書名與繁中書名都沒有")
            if not (data.get("original_zh") or it.get("original_zh")):   # 原本就是中文創作,沒有原文書名與譯者是正常的
                warn(f"{tag}:沒有原文書名")
        if not val(it, "year"):
            warn(f"{tag}:沒有年份")
        if st == "published":
            zh_orig = data.get("original_zh") or it.get("original_zh")
            need = ("author", "publisher", "pub_date", "isbn13") if zh_orig else ("author", "translator", "publisher", "pub_date", "isbn13")
            miss = [k for k in need if not val(zh, k)]
            if miss:
                warn(f"{tag}:繁中版缺 {'、'.join(miss)}")
            isbn = val(zh, "isbn13").replace("-", "")
            if isbn and not isbn13_ok(isbn):
                warn(f"{tag}:ISBN 檢查碼不對:{isbn}")
        if not it.get("sources"):
            warn(f"{tag}:沒有資料來源")


def year_key(it):
    m = re.match(r"\d{4}", val(it, "year"))
    return -int(m[0]) if m else 1


def item_html(it, labels=None):
    labels = labels or {}
    st = it["zh_status"]
    zh = (it.get("zh") or {}) if st == "published" else {}
    orig, orig_author = val(it, "orig_title"), val(it, "orig_author")
    title = val(zh, "title") or orig
    author = val(zh, "author") or orig_author
    cover = val(it, "cover") or val(zh, "cover")
    img = ""
    if http_url(cover) or cover.startswith("/"):
        # 圖蓋在文字封面上面;載入失敗就把圖拿掉,露出底下的書名
        img = (f'<img src="{esc(cover)}" alt="《{esc(title)}》封面" width="120" height="180" loading="lazy" '
               f'decoding="async" referrerpolicy="no-referrer" onerror="this.remove()" />')
    year, award = val(it, "year"), val(it, "award_note")
    when = (f'<span class="bk-year">{esc(year)}</span>' if year else "") + (f'<span class="bk-award">{esc(award)}</span>' if award else "")
    rows = []
    if title != orig and orig:
        rows.append((val(it, "orig_title_label") or labels.get("orig_title") or "原文書名", esc(orig)))
    if author != orig_author and orig_author:
        rows.append((val(it, "orig_author_label") or labels.get("orig_author") or "原文作者", esc(orig_author)))
    if val(zh, "translator"):
        rows.append(("譯者", esc(val(zh, "translator"))))
    if val(zh, "publisher"):
        rows.append(("出版社", esc(val(zh, "publisher"))))
    if val(zh, "pub_date"):   # 只印年:各來源的月份常差一個月,年是對得起來的
        rows.append(("出版年", esc(val(zh, "pub_date")[:4])))
    if val(zh, "isbn13"):
        rows.append(("ISBN", esc(val(zh, "isbn13"))))
    small = " is-small" if re.search(r"[A-Za-z\u00c0-\u024f]{10,}", title) else ""   # 長單字縮小,免得從中間斷開
    out = [f'<li class="bk bk-{st}">',
           f'  <div class="bk-cover"><span class="bk-cover-text{small}" aria-hidden="true">{esc(title)}</span>{img}</div>',
           '  <div class="bk-main">']
    if when:
        out.append(f'    <p class="bk-when">{when}</p>')
    out.append(f"    <h3>{esc(title)}</h3>")
    if author:
        out.append(f'    <p class="bk-author">{esc(author)}</p>')
    if st != "published":
        out.append(f'    <p class="bk-status">{ZH_NOTE[st]}</p>')
    elif zh.get("out_of_print"):
        out.append('    <p class="bk-status">繁體中文版已絕版</p>')
    if rows:
        out.append('    <dl class="bk-facts">' + "".join(f"<div><dt>{k}</dt><dd>{v}</dd></div>" for k, v in rows) + "</dl>")
    if val(it, "notes"):
        out.append(f'    <p class="bk-note">{esc(val(it, "notes"))}</p>')
    links = []
    for u in it.get("sources") or []:
        if http_url(str(u)):
            host = re.sub(r"^www\.", "", urlsplit(u).netloc)
            links.append(f'<a href="{esc(u)}" rel="noopener">{esc(host)}</a>')
    if links:
        out.append(f'    <p class="bk-src">出處：{"、".join(links)}</p>')
    out += ["  </div>", "</li>"]
    return "\n".join(out)


def item_ld(it, pos, shared_isbn=()):
    zh = (it.get("zh") or {}) if it["zh_status"] == "published" else {}
    orig = val(it, "orig_title")
    book = {"@type": "Book", "name": val(zh, "title") or orig}
    if orig and orig != book["name"]:
        book["alternateName"] = orig
    author = val(zh, "author") or val(it, "orig_author")
    if author:
        book["author"] = {"@type": "Person", "name": author}
    if val(zh, "translator"):
        book["translator"] = {"@type": "Person", "name": val(zh, "translator")}
    if val(zh, "publisher"):
        book["publisher"] = {"@type": "Organization", "name": val(zh, "publisher")}
    if re.fullmatch(r"\d{4}(-\d{2}){0,2}", val(zh, "pub_date")):
        book["datePublished"] = val(zh, "pub_date")
    # 兩本書共用一個套書 ISBN 時,結構化資料不寫 isbn(一個 ISBN 不能代表兩本不同的書)
    if val(zh, "isbn13") and val(zh, "isbn13") not in shared_isbn:
        book["isbn"] = val(zh, "isbn13").replace("-", "")
    if zh:
        book["inLanguage"] = "zh-Hant"
    return {"@type": "ListItem", "position": pos, "item": book}


def list_page(data):
    items = sorted(data["items"], key=year_key)   # 年份新到舊;同一年照資料檔順序
    n = len(items)
    count = {s: sum(it["zh_status"] == s for it in items) for s in ("published", "none", "unknown")}
    stats = [f"共 {n} 本"]
    if count["published"]:
        stats.append(f"有繁體中文版 {count['published']} 本")
    if count["none"]:
        stats.append(f"未查到繁體中文版 {count['none']} 本")
    if count["unknown"]:
        stats.append(f"待確認 {count['unknown']} 本")
    intro = data.get("intro") or []
    if isinstance(intro, str):
        intro = [p for p in re.split(r"\n+", intro) if p.strip()]
    title = data["title"]
    page_title = f"{title} | Concento"
    if half_width(page_title) > 60:
        page_title = title
    page = Page(f"lists/{data['slug']}", page_title, data["description"], title, "", f"書單・共 {n} 本", data["updated"],
                crumbs=[("首頁", "/"), ("書單", "/lists/"), (title, None)], cls="page-list")
    srcs = "".join(f'<li><a href="{esc(s["url"])}" rel="noopener">{esc(val(s, "label") or s["url"])}</a></li>'
                   for s in data.get("sources") or [] if http_url(val(s, "url")))
    # 標題有冒號時分兩段,窄螢幕優先在冒號後換行
    h1 = "".join(f"<span>{esc(p)}</span>" for p in re.findall(r"[^\uff1a\uff08]+\uff1a?|\uff08[^\uff09]*\uff09?", title))
    parts = ['<div class="list-head">', f"<h1>{h1}</h1>"]
    parts += [f'<p class="{"lead" if i == 0 else "intro"}">{esc(p.strip())}</p>' for i, p in enumerate(intro)]
    parts += ['<section class="criteria" aria-labelledby="criteria-h">', '<h2 id="criteria-h">選書標準</h2>',
              f'<p>{esc(data["criteria"])}</p>',
              f'<p class="criteria-meta"><span>更新日期 <time datetime="{data["updated"]}">{zh_date(data["updated"])}</time></span>'
              f'<span>{"・".join(stats)}</span></p>',
              "</section>", "</div>",
              '<section aria-labelledby="books-h">', '<h2 id="books-h" class="books-h">完整書單</h2>',
              '<ol class="books">', *[item_html(it, data.get("labels")) for it in items], "</ol>", "</section>",
              '<section class="sources" aria-labelledby="sources-h">', '<h2 id="sources-h">資料來源</h2>']
    if srcs:
        parts.append(f"<ul>{srcs}</ul>")
    parts += [f'<p>書目資料逐筆對照出版資訊整理；發現錯誤請來信 <a href="mailto:{MAIL}">{MAIL}</a>。</p>', "</section>",
              cta_block(LIST_CTA)]
    page.body = "\n".join(parts)
    isbns = [val(it.get("zh") or {}, "isbn13") for it in items if it["zh_status"] == "published"]
    shared = {x for x in isbns if x and isbns.count(x) > 1}
    page.ld = [{"@context": "https://schema.org", "@type": "ItemList", "name": title, "description": data["description"],
                "url": page.url, "numberOfItems": n, "itemListOrder": "https://schema.org/ItemListOrderDescending",
                "itemListElement": [item_ld(it, i, shared) for i, it in enumerate(items, 1)]}]
    page.count = n
    return page


def load_lists(demo):
    out, seen = [], set()
    for f in sorted((ROOT / "content/lists").glob("*.json")):
        if f.name.startswith("_") and not (demo and f.name.startswith("_demo")):
            continue
        data = json.loads(read(f))
        check_list(data, f.name)
        if data["slug"] in seen:
            sys.exit(f"錯誤:slug 重複:{data['slug']}")
        seen.add(data["slug"])
        out.append(list_page(data))
    return sorted(out, key=lambda p: (p.lastmod, p.path), reverse=True)


def lists_index(lists):
    m = LISTS_META
    if lists:
        rows = "\n".join(
            f'<li><h2><a href="/{p.path}/">{esc(p.h1)}</a></h2><p>{esc(p.description)}</p>'
            f'<p class="toc-meta">共 {p.count} 本・更新日期 <time datetime="{p.lastmod}">{zh_date(p.lastmod)}</time></p></li>' for p in lists)
        inner = f'<p class="lead">{esc(m["lead"])}</p>\n</div>\n<ul class="toc">\n{rows}\n</ul>'
    else:
        inner = '<p class="lead">書單整理中，第一份完成後會放在這裡。</p>\n</div>'
    page = Page("lists", m["title"], m["description"], m["h1"],
                f'<div class="list-head">\n<h1>{esc(m["h1"])}</h1>\n{inner}\n{cta_block(m["cta"])}',
                m["og_sub"], max((p.lastmod for p in lists), default=None),
                crumbs=[("首頁", "/"), ("書單", None)], cls="page-list", noindex=not lists)   # 沒有書單時是空頁,不給收錄
    if lists:
        page.ld = [{"@context": "https://schema.org", "@type": "ItemList", "name": m["h1"], "url": page.url,
                    "numberOfItems": len(lists), "itemListElement": [
                        {"@type": "ListItem", "position": i, "name": p.h1, "url": p.url} for i, p in enumerate(lists, 1)]}]
    return page


def not_found():
    body = """<article class="prose">
<h1>找不到這個頁面</h1>
<p class="lead">網址可能打錯了，或是這一頁已經搬走。</p>
<p>你可以<a href="/">回到首頁</a>，或看看<a href="/lists/">書單</a>。</p>
</article>"""
    return Page("404.html", "找不到這個頁面 | Concento", "找不到這個頁面。可以回到 Concento 首頁，或看看書單。",
                "找不到這個頁面", body, "", None, noindex=True, cls="page-guide")


# ── sitemap ─────────────────────────────────────────────
def sitemap(pages):
    """根目錄的既有頁掃檔案得到;日期優先用頁面自己寫的「生效日期」,沒有就沿用現有 sitemap 的(例如首頁)。"""
    old_path = ROOT / "sitemap.xml"
    old = dict(re.findall(r"<loc>([^<]+)</loc>\s*<lastmod>([^<]+)</lastmod>", read(old_path))) if old_path.exists() else {}
    rows = []
    for f in sorted(ROOT.glob("*.html"), key=lambda p: (p.name != "index.html", p.name)):
        text = read(f)
        if f.name == "404.html" or f.name == "auth-action.html" or f.name.startswith("google"):
            continue
        if re.search(r'<meta[^>]+name="robots"[^>]+noindex', text):
            continue
        url = SITE + "/" + ("" if f.name == "index.html" else f.name)
        m = re.search(r"生效日期[:\uff1a]\s*(\d{4}) 年 (\d{1,2}) 月 (\d{1,2}) 日", text)
        date = f"{m[1]}-{int(m[2]):02d}-{int(m[3]):02d}" if m else old.get(url)
        rows.append((url, date))
        if not date:
            warn(f"sitemap:{f.name} 沒有既有日期,先不寫 lastmod")
    rows += [(p.url, p.lastmod) for p in sorted(pages, key=lambda p: p.path) if not p.noindex]
    body = "\n".join(f"  <url><loc>{u}</loc>{f'<lastmod>{d}</lastmod>' if d else ''}</url>" for u, d in rows)
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            f"{body}\n</urlset>\n"), len(rows)


# ── 分享預覽卡 ──────────────────────────────────────────
NO_START = set("\uff0c\uff1a\uff1b\uff1f\uff01\uff09。、」』》〉・,.;:?!)%")
NO_END = set("\uff08「『《〈(")


def tokens(s):
    """中日文一字一塊;連續的英數當一塊,不從中間切。"""
    return re.findall(r"[A-Za-z0-9.,'’&+\-]+|\s+|.", s)


def split_two(s, width, limit, natural_only=False):
    """切成兩行都放得下的位置;優先切在標點或空白後面,其次兩行長度最接近。"""
    t, best = tokens(s), None
    for i in range(1, len(t)):
        a, b = "".join(t[:i]).strip(), "".join(t[i:]).strip()
        if not a or not b or b[0] in NO_START or a[-1] in NO_END:
            continue
        wa, wb = width(a), width(b)
        if max(wa, wb) > limit:
            continue
        natural = a[-1] in "\uff1a\uff0c\uff1b\uff1f\uff01、:,;?! " or t[i - 1].isspace()
        if natural_only and not natural:
            continue
        score = (0 if natural else 1, abs(wa - wb))
        if best is None or score < best[0]:
            best = (score, [a, b])
    return best and best[1]


def og_card(page, dest, tokens_css):
    from PIL import Image, ImageDraw, ImageFont

    def color(name):
        return re.search(rf"--{name}: (#[0-9A-Fa-f]{{6}});", tokens_css)[1]

    def font(path, size, weight):
        f = ImageFont.truetype(str(path), size)
        f.set_variation_by_axes([weight])
        return f

    W, H, M = 1200, 630, 88
    img = Image.new("RGB", (W, H), color("paper"))
    d = ImageDraw.Draw(img)
    logo = Image.open(ROOT / "assets/logo.png").convert("RGBA")
    lw = 268
    logo = logo.resize((lw, round(logo.height * lw / logo.width)), Image.LANCZOS)
    img.paste(logo, (M - 6, 70), logo)

    # 先找「一行放得下」或「能在標點後換行」的最大字級(最多縮到 64),找不到才允許切在詞中間
    for natural_only, sizes in ((True, range(92, 63, -4)), (False, range(92, 47, -4))):
        for size in sizes:
            f = font(FONT_SERIF, size, 700)
            lines = ([page.h1] if f.getlength(page.h1) <= W - 2 * M
                     else split_two(page.h1, f.getlength, W - 2 * M, natural_only))
            if lines:
                break
        if lines:
            break
    else:
        sys.exit(f"錯誤:預覽卡標題太長,兩行放不下:{page.h1}")
    lh = round(size * 1.34)
    y = 340 - lh * len(lines) // 2
    for ln in lines:
        d.text((M, y), ln, font=f, fill=color("ink"))
        y += lh
    d.line([(M, 508), (W - M, 508)], fill=color("line-strong"), width=2)
    small = font(FONT_SANS, 32, 500)
    d.text((M, 552), page.og_sub, font=small, fill=color("moss-deep"), anchor="lm")
    d.text((W - M, 552), "concento.io", font=small, fill=color("ink-faint"), anchor="rm")
    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, "JPEG", quality=90, optimize=True, subsampling=0)


# ── 主程式 ──────────────────────────────────────────────
def visible_chars(body):
    text = html.unescape(re.sub(r"<[^>]+>", "", body))
    return len(re.findall(r"[㐀-鿿]", text))


def main():
    ap = argparse.ArgumentParser(description="Concento 靜態頁產生器")
    ap.add_argument("--demo", action="store_true", help="連 content/lists/_demo-*.json 一起產(不寫進 repo 根目錄)")
    ap.add_argument("--out", help="輸出資料夾;不給就寫 repo 根目錄(--demo 時預設寫暫存預覽夾)")
    a = ap.parse_args()
    out = Path(a.out).resolve() if a.out else Path(tempfile.gettempdir()) / "concento_pages_preview" if a.demo else ROOT
    if a.demo and out == ROOT:
        sys.exit("錯誤:--demo 的佔位頁不准寫進 repo 根目錄,請換一個 --out")
    for f in (FONT_SERIF, FONT_SANS):
        if not f.exists():
            sys.exit(f"錯誤:找不到預覽卡字型 {f}")

    css = sync_pages_css()
    lists = load_lists(a.demo)
    index = lists_index(lists)
    pages = [*load_guides(), index, *lists]
    ctx = {"fonts": esc(font_links()), "paper": re.search(r"--paper: (#\w+);", css)[1],
           "css_v": hashlib.sha256(css.encode("utf-8")).hexdigest()[:8],
           "track_v": hashlib.sha256(read(ROOT / "track.js").encode("utf-8")).hexdigest()[:8]}

    for p in pages:
        write(out / p.out_file, render(p, ctx))
        og_card(p, out / p.og_file, css)
    nf = not_found()
    write(out / nf.out_file, render(nf, ctx))
    xml, urls = sitemap(pages)
    write(out / "sitemap.xml", xml)
    if out != ROOT:
        write(out / "pages.css", css)
        for rel in PREVIEW_ASSETS:
            (out / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / rel, out / rel)

    if "Sitemap:" not in read(ROOT / "robots.txt"):
        warn("robots.txt 缺 Sitemap 那一行")
    # 這支不刪檔:內容檔拿掉後,舊的網頁資料夾要自己收
    made = {p.path for p in pages}
    for base in ("lists", "guide"):
        for d in sorted((out / base).glob("*/index.html")):
            rel = d.parent.relative_to(out).as_posix()
            if rel not in made:
                warn(f"{rel}/ 是以前產的,現在沒有對應的內容檔")

    print(f"輸出到 {out}")
    print(f"{'頁面':<30}{'title 寬':>8}{'desc 字':>8}{'內文中文字':>8}")
    for p in [*pages, nf]:
        w, dl = half_width(p.title), len(p.description)
        print(f"/{p.out_file:<32}{w:>8}{dl:>9}{visible_chars(p.body):>11}{'  noindex' if p.noindex else ''}")
        if w > 60:
            warn(f"{p.path}:title 寬 {w},超過 60")
        if not p.is_404 and not 50 <= dl <= 90:
            warn(f"{p.path}:description {dl} 字(建議 70~80)")
    print(f"sitemap:{urls} 個網址;預覽卡:{len(pages)} 張")
    print(f"提醒 {len(warnings)} 則" + ("" if warnings else "(沒有缺欄位)"))
    for w in warnings:
        print("  -", w)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
