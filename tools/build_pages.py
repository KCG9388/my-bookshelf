# -*- coding: utf-8 -*-
"""Concento 靜態頁產生器:content/ → guide/、lists/、series/、en/、404.html、sitemap.xml、assets/og/

用法(在 repo 根目錄,或任何地方都可以):
  python tools/build_pages.py              產正式頁,直接寫進 repo 根目錄(要 commit)
  python tools/build_pages.py --demo       連 content/ 底下 _demo 開頭的檔一起產,寫到暫存的預覽夾
  python tools/build_pages.py --out DIR    寫到別的資料夾(會一併複製預覽需要的站內資源)

規則:
  - 只用標準函式庫 + Pillow(預覽卡)。
  - 同樣輸入跑兩次,輸出位元組相同:日期一律取自內容檔,不寫建置時間。
    首頁在 sitemap 的日期取 index.html 最後一次 commit 的日期,所以要先 commit 首頁再產。
  - pages.css 開頭的變數區塊從 style.css 的 :root 抄過來。
  - 內文用系統字型;只有標題類文字用網路字型,而且只抓那一頁標題用到的字(見 font_url)。
  - 網站根目錄 = repo 根目錄;資源用根相對路徑,頁面連結用有結尾斜線的乾淨網址。
  - 檔名以 _ 開頭的內容檔不進正式產出。

內容檔:
  content/lists/*.json                 書單
  content/series/*.json                系列順序(kind: series)與作家總覽(kind: hub)
  content/guide|tools/*.frag           繁中說明頁、工具頁
  content/en/**/*.frag                 英文頁;content/en/home.frag 是 /en/
  .frag 檔頭選填:lang(zh-TW / en)、alt(對面語言那頁的路徑)、kind(guide / tool)、scripts、styles
"""
import argparse
import hashlib
import html
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, urlsplit

ROOT = Path(__file__).resolve().parent.parent
SITE = "https://concento.io"
MAIL = "contact@concento.io"
FONT_SERIF = Path(r"C:\Windows\Fonts\NotoSerifTC-VF.ttf")
FONT_SANS = Path(r"C:\Windows\Fonts\NotoSansTC-VF.ttf")
# 預覽夾(--out / --demo)需要的站內資源
PREVIEW_ASSETS = ["index.html", "privacy.html", "terms.html", "track.js", "favicon-32.png", "apple-touch-icon.png",
                  "robots.txt", "assets/logo.png", "assets/logo-402.webp"]
# 頁面外框用到的文字。書單頁與系列頁只有繁中版,它們自己的文字留在各自的函式裡。
# nav 只列真的有產出的頁。
STR = {
    "zh-TW": {
        "html_lang": "zh-Hant", "og_locale": "zh_TW", "home": "/", "app": "/",
        "nav": [("/lists/", "書單"), ("/series/", "系列"), ("/guide/similarity/", "相似度怎麼算"), ("/guide/goodreads/", "從 Goodreads 搬家")],
        "skip": "跳到內容", "logo_alt": "Concento 首頁", "nav_label": "主選單", "cta": "免費開始使用",
        "crumbs_label": "所在位置", "crumb_home": "首頁", "updated": "更新日期", "related": "相關頁面",
        "foot_label": "頁尾", "privacy": "隱私權政策", "terms": "服務條款",
        "switch": "English",
        "kinds": {"list": "書單", "series": "系列", "guide": "說明", "tool": "工具"},
    },
    "en": {
        "html_lang": "en", "og_locale": "en_US", "home": "/en/", "app": "/?lang=en",
        "nav": [("/en/guide/goodreads-export/", "Goodreads export"), ("/en/tools/tbr-picker/", "TBR picker"),
                ("/en/guide/compatibility/", "Compatibility")],
        "skip": "Skip to content", "logo_alt": "Concento home", "nav_label": "Main", "cta": "Open the app",
        "crumbs_label": "Breadcrumb", "crumb_home": "Home", "updated": "Updated", "related": "Related pages",
        "foot_label": "Footer", "privacy": "Privacy policy", "terms": "Terms of service",
        "switch": "中文",
        "kinds": {"en": "Guide", "tool": "Tool"},
    },
}
LISTS_META = {
    "title": "書單：得獎作品與繁體中文版對照 | Concento",
    "h1": "書單",
    "description": "依公開標準整理的書單：每份都寫明選書標準、更新日期與資料來源，逐本列出書名、作者、出版社、出版年與 ISBN；翻譯作品另列原文書名與譯者，也標出還沒有繁體中文版的書。",
    "og_sub": "選書標準與資料來源都寫在頁面上",
    "lead": "每份書單都寫明選書標準、更新日期與資料來源；翻譯作品逐本對照有沒有繁體中文版。",
    "cta": "把讀過的書加進你的書架，看看誰跟你讀得最像。",
}
LIST_CTA = "讀過其中幾本？把它們加進你的書架，看看誰跟你讀得最像。"
SERIES_META = {
    "title": "系列小說閱讀順序：出版順序與繁體中文版對照 | Concento",
    "h1": "系列小說閱讀順序",
    "description": "系列小說的出版順序與繁體中文版對照：每個系列逐部列出原文書名、原文初版年，以及台灣版本的書名、譯者、出版社、出版年與 ISBN，查不到中文版的也會標出來。",
    "og_sub": "出版順序與繁體中文版對照",
    "lead": "每個系列照出版順序逐部列出，並對照台灣的繁體中文版；每一部都附資料出處。",
    "cta": "把讀過的系列加進你的書架，看看誰跟你讀得最像。",
}
GUIDE_META = {
    "title": "說明：相似度算法與 Goodreads 相關說明 | Concento",
    "h1": "說明",
    "description": "Concento 的說明頁總覽：閱讀相似度怎麼算、怎麼把 Goodreads 的書架匯出再匯入，以及哪些資料會保留、哪些要自己補。每一篇都寫明更新日期。",
    "og_sub": "相似度算法與 Goodreads 相關說明",
    "lead": "閱讀相似度怎麼算、Goodreads 的書怎麼搬過來，都寫在這裡。",
    "cta": "把讀過的書加進你的書架，看看誰跟你讀得最像。",
}
TBC = "待確認"
# 出版社欄全站印同一個通稱。左:頁面印的(照書單已用的寫法);右:資料檔可以出現的其他寫法。不在表裡的寫法會中止,確認後再加。
PUBLISHERS = {
    "三采文化": ("三采",),
    "印刻": (),
    "台灣角川": (),
    "圓神": (),
    "大塊文化": (),
    "大家出版": (),
    "寂寞": (),
    "尖端": (),
    "悅知文化": (),
    "新經典文化": (),
    "春天出版": ("春天", "春天出版國際"),
    "春山": (),
    "時報": (),
    "木馬文化": (),
    "楓書坊": (),
    "漫遊者文化": (),
    "潮浪文化": (),
    "獨步文化": (),
    "皇冠": ("皇冠文化", "皇冠文化出版有限公司"),
    "繆思": (),
    "貓頭鷹": (),
    "野人": (),
    "鏡文學": (),
    "高寶": (),
    "麥田": (),
}
PUBLISHER_OF = {x: k for k, v in PUBLISHERS.items() for x in (k, *v)}
# robots.txt 不准我們讀的網站,不能當書目出處
BLOCKED_HOST = re.compile(r"(?:.+\.)?(?:isbn\.ncl\.edu\.tw|readmoo\.com|cna\.com\.tw|ctee\.com\.tw|kodansha\.co\.jp|books\.kobunsha\.com|daily\.co\.jp|books\.com\.tw)")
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


def title_html(t):
    """中文標題在「:」「?」後面、「(」前面才換行,不會斷在詞中間(pages.css 把這種 span 設成 inline-block)。"""
    parts = re.findall(r"[^\uff1a\uff1f\uff08]+[\uff1a\uff1f]?|\uff08[^\uff09]*\uff09?", t)
    return "".join(f'<span class="ph">{esc(p)}</span>' for p in parts) if len(parts) > 1 and "".join(parts) == t else esc(t)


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


def en_date(s):
    y, m, d = map(int, s.split("-"))
    names = "January February March April May June July August September October November December".split()
    return f"{names[m - 1]} {d}, {y}"


def updated_html(date, lang):
    text = en_date(date) if lang == "en" else zh_date(date)
    return f'<p class="updated">{STR[lang]["updated"]} <time datetime="{date}">{text}</time></p>'


def norm_path(p):
    """'/guide/x/'、'guide/x'、'/' 都吃,一律回沒有前後斜線的寫法(首頁是空字串)。"""
    return str(p).strip().strip("/")


def zh_month(s):
    """出版年月:2025-03 / 2025-03-15 / 2025 都吃;認不得就原樣顯示。"""
    m = re.fullmatch(r"(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?", s)
    if not m:
        return s
    out = f"{m[1]} 年"
    return out + (f" {int(m[2])} 月" if m[2] else "")


def isbn13_ok(s):
    """978 / 979 開頭、13 碼、檢查碼正確。471 開頭的是商品條碼,檢查碼也會過,所以要看開頭。"""
    return bool(re.fullmatch(r"97[89]\d{10}", s, re.A)) and sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(s)) % 10 == 0


def jsonld(obj):
    # </script> 不能出現在 script 裡;\u003c 在 JSON 裡等於 <
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


# ── 從既有檔案抄過來的東西 ──────────────────────────────
def root_tokens():
    m = re.search(r"^:root \{\n.*?^\}\n", read(ROOT / "style.css"), re.S | re.M)
    if not m:
        sys.exit("錯誤:style.css 找不到 :root 區塊")
    return m[0]


class SerifText(HTMLParser):
    """收集 pages.css 裡用 --serif 的文字:h1~h3、.formula、.cta p、.bk-cover-text。那邊加了新的襯線元素,這裡要一起加。"""
    VOID = {"br", "img", "hr", "input", "meta", "link", "source", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack, self.chars = [], set()

    def handle_starttag(self, tag, attrs):
        if tag in self.VOID:
            return
        cls = (dict(attrs).get("class") or "").split()
        in_cta = any(c for _, _, c in self.stack)
        serif = tag in ("h1", "h2", "h3") or "formula" in cls or "bk-cover-text" in cls or (tag == "p" and in_cta)
        self.stack.append((tag, serif, "cta" in cls))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        if any(x for _, x, _ in self.stack):
            self.chars |= set(data)


def font_url(page):
    """標題字型。一般頁用 text= 只抓那一頁標題用到的字(每個字型一個小檔);
    有自己程式檔的頁,標題可能由程式畫出來、產頁時還不知道有哪些字,改用 Google 切好的分塊,瀏覽器需要才抓。"""
    p = SerifText()
    p.feed(page.body)
    p.close()
    chars = {c for c in p.chars if c.isprintable()} | {" "}
    fams = ["Fraunces:opsz,wght@9..144,700"]
    if page.lang != "en" or any(ord(c) > 0x2E7F for c in chars):
        fams.append("Noto+Serif+TC:wght@700")
    url = "https://fonts.googleapis.com/css2?" + "&".join("family=" + f for f in fams) + "&display=swap"
    return url if page.scripts else url + "&text=" + quote("".join(sorted(chars)), safe="")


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
    def __init__(self, path, title, description, h1, body, og_sub, lastmod, crumbs=(), ld=(), noindex=False, cls="",
                 pv="", lang="zh-TW", alt=None, scripts=(), styles=(), related=()):
        self.path, self.title, self.description, self.h1, self.body = path, title, description, h1, body
        self.og_sub, self.lastmod, self.crumbs, self.ld = og_sub, lastmod, list(crumbs), list(ld)
        self.noindex, self.cls = noindex, cls
        self.pv = pv                # <body data-pv>:series / tool / en / list / guide,track.js 讀它
        self.lang = lang
        self.alt = alt              # 對面語言那頁的路徑(norm_path 過;首頁是空字串);None = 沒填
        self.scripts, self.styles = list(scripts), list(styles)
        self.related = list(related)   # 內容檔指定的相關頁,其餘由 related_pages 補
        self.count = 0

    @property
    def is_404(self):
        return self.path == "404.html"

    @property
    def url(self):
        return f"{SITE}/{self.path}/"

    @property
    def is_article(self):
        return self.pv != "tool" and "guide/" in self.path

    @property
    def og_file(self):
        return "assets/og/" + self.path.replace("/", "-") + ".jpg"

    @property
    def out_file(self):
        return self.path if self.is_404 else self.path + "/index.html"


def cta_block(text, lang="zh-TW"):
    t = STR[lang]
    return (f'<aside class="cta">\n  <p>{esc(text)}</p>\n'
            f'  <a class="btn btn-lg" href="{t["app"]}" data-cta>{t["cta"]}</a>\n</aside>')


def crumbs_html(crumbs, lang="zh-TW"):
    items = [f'<li><a href="{u}">{esc(n)}</a></li>' if u else f'<li aria-current="page">{esc(n)}</li>' for n, u in crumbs]
    return f'<nav class="crumbs" aria-label="{STR[lang]["crumbs_label"]}"><ol>' + "".join(items) + "</ol></nav>"


def crumbs_ld(page):
    return {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i, "name": n, "item": SITE + u if u else page.url}
        for i, (n, u) in enumerate(page.crumbs, 1)]}


def alternates(page, ctx):
    """[(hreflang, 網址)]。兩邊都填了對方、而且兩頁都真的存在才輸出,不然回空清單(單向的會被 Google 忽略)。"""
    if page.alt is None or page.noindex:
        return []
    where, target = f"/{page.path}/", "/" + (page.alt + "/" if page.alt else "")
    if page.alt == "":        # 首頁不是這支產的,看 index.html 有沒有指回來
        tags = re.findall(r"<link\b[^>]*>", ctx["index_html"])
        if not any(re.search(r'\bhreflang="en"', x) and f'href="{page.url}"' in x for x in tags):
            warn(f"{where}:index.html 還沒有指回來的 hreflang,這頁先不輸出")
            return []
    else:
        other = ctx["by_path"].get(page.alt)
        if other is None or other.noindex:
            warn(f"{where}:alt 指的 {target} 沒有產出,先不輸出 hreflang")
            return []
        if other.lang == page.lang:
            sys.exit(f"錯誤:{where} 的 alt 指到同一種語言的 {target}")
        if other.alt != page.path:
            warn(f"{where}:{target} 的 alt 沒有指回來,先不輸出 hreflang")
            return []
    mine, theirs = page.url, SITE + target
    zh, en = (theirs, mine) if page.lang == "en" else (mine, theirs)
    return [("zh-Hant", zh), ("en", en), ("x-default", en)]


def related_pages(page, ctx):
    """相關頁面:內容檔指定的排前面,其餘照類型補上同一種語言的頁。"""
    def pick(*kinds):
        return [p for p in ctx["pages"] if p.pv in kinds and p.lang == page.lang and not p.noindex]
    def index(path):
        return [p for p in pick("list", "series", "guide") if p.path == path]
    if page.is_404 or page.path == "en":
        return []
    out = []
    for r in page.related:
        hit = ctx["by_path"].get(norm_path(r))
        if hit:
            out.append(hit)
        else:
            warn(f"/{page.path}/:related 指的 {r} 沒有產出,先不列")
    tops = ("lists", "series", "guide")
    if page.lang == "en":
        out += [p for p in pick("en", "tool") if p.path != "en"]
    elif page.path in tops:
        out += [p for t in tops for p in index(t)]
    else:
        own = {"list": "lists", "series": "series"}.get(page.pv, "")
        if own:
            out += [p for p in pick(page.pv) if p.path != own]
        out += [p for p in pick("guide", "tool") if p.path != "guide"]
        out += [p for t in ("lists", "series") if t != own for p in index(t)]
    seen, uniq = {page.path}, []
    for p in out:
        if p.path not in seen:
            seen.add(p.path)
            uniq.append(p)
    return uniq


def related_html(page, ctx):
    t = STR[page.lang]
    def name(p):   # 總覽頁的 h1 只有兩個字(書單、說明),連結文字改用完整標題
        return p.title.replace(" | Concento", "") if p.path in ("lists", "series", "guide") else p.h1
    rows = [f'<li><span>{t["kinds"].get(p.pv, "")}</span><a href="/{p.path}/">{esc(name(p))}</a></li>' for p in related_pages(page, ctx)]
    if not rows:
        return ""
    return (f'\n<nav class="related" aria-labelledby="related-h">\n<h2 id="related-h">{t["related"]}</h2>\n<ul>\n'
            + "\n".join(rows) + "\n</ul>\n</nav>")


def switch_html(page, ctx):
    """頁首的語言連結:對面那頁存在就連過去,不然連對面語言的首頁;英文首頁還沒產出時不放。"""
    if page.lang == "en":
        path, code = page.alt, "zh-Hant"
        # 帶參數才會把 App 存過的英文設定切回中文(規則在 index.html);canonical 與 hreflang 仍是乾淨的 /
        href = f"/{path}/" if path and path in ctx["by_path"] else "/?lang=zh-TW"
    else:
        path, code = page.alt, "en"
        if "en" not in ctx["by_path"]:
            return ""
        href = f"/{path}/" if path and path in ctx["by_path"] else "/en/"
    return f'\n    <a class="lang-link" href="{href}" hreflang="{code}" lang="{code}">{STR[page.lang]["switch"]}</a>'


def render(page, ctx):
    t = STR[page.lang]
    here = f"/{page.path}/"
    page.body += related_html(page, ctx)
    nav = "".join(
        f'<a href="{u}"{" aria-current=" + chr(34) + ("page" if here == u else "true") + chr(34) if here.startswith(u) else ""}>{esc(n)}</a>'
        for u, n in t["nav"] if norm_path(u) in ctx["by_path"])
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
        og_type = "article" if page.is_article else "website"
        head.append(f'<link rel="canonical" href="{page.url}" />')
        head += [f'<link rel="alternate" hreflang="{c}" href="{u}" />' for c, u in alternates(page, ctx)]
        head += [
            f'<meta property="og:type" content="{og_type}" />',
            '<meta property="og:site_name" content="Concento" />',
            f'<meta property="og:locale" content="{t["og_locale"]}" />',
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
        head += [f'<script type="application/ld+json">{jsonld(x)}</script>' for x in [*page.ld, *([crumbs_ld(page)] if len(page.crumbs) > 1 else [])]]
    head += [
        f'<meta name="theme-color" content="{ctx["paper"]}" />',
        '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />',
        '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
        '<link rel="preconnect" href="https://fonts.googleapis.com" />',
        '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />',
        f'<link href="{esc(font_url(page))}" rel="stylesheet" />',
        f'<link rel="stylesheet" href="/pages.css?v={ctx["css_v"]}" />',
        *[f'<link rel="stylesheet" href="{u}" />' for u in asset_urls(page.styles, page)],
    ]
    head_html = "\n".join("  " + h for h in head)
    crumbs = crumbs_html(page.crumbs, page.lang) + "\n" if len(page.crumbs) > 1 else ""
    pv = f' data-pv="{page.pv}"' if page.pv else ""
    scripts = "".join(f'\n<script src="{u}"></script>' for u in asset_urls(page.scripts, page))
    return f"""<!DOCTYPE html>
<!-- 這個檔由 tools/build_pages.py 產生,不要直接改;內容在 content/,樣式在 pages.css -->
<html lang="{t["html_lang"]}">
<head>
{head_html}
</head>
<body{pv}>
<a class="skip" href="#main">{t["skip"]}</a>
<header class="site-head">
  <div class="site-head-in">
    <a class="logo" href="{t["home"]}"><img src="/assets/logo-402.webp" width="402" height="99" alt="{t["logo_alt"]}" /></a>
    <nav class="site-nav" aria-label="{t["nav_label"]}">{nav}</nav>{switch_html(page, ctx)}
    <a class="btn" href="{t["app"]}" data-cta>{t["cta"]}</a>
  </div>
</header>
<main id="main" class="{page.cls}">
{crumbs}{page.body}
</main>
<footer class="site-foot">
  <nav aria-label="{t["foot_label"]}">
    <a href="/privacy.html">{t["privacy"]}</a>
    <a href="/terms.html">{t["terms"]}</a>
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
</script>{scripts}
</body>
</html>
"""


# ── 說明頁、工具頁、英文頁(.frag)──────────────────────
def asset_path(name):
    """檔頭 scripts / styles 的寫法:assets/tools/x.js、/assets/tools/x.js,或只寫檔名 x.js(當成在 assets/tools/)。"""
    n = str(name).strip().lstrip("/")
    return n if "/" in n else "assets/tools/" + n


def asset_urls(names, page):
    out = []
    for n in map(asset_path, names):
        f = ROOT / n
        if not f.is_file():
            sys.exit(f"錯誤:/{page.path}/ 檔頭寫的 {n} 不存在")
        out.append(f"/{n}?v={hashlib.sha256(read(f).encode('utf-8')).hexdigest()[:8]}")
    return out


ORG = {"@type": "Organization", "name": "Concento", "url": SITE + "/",
       "logo": {"@type": "ImageObject", "url": SITE + "/icon-512.png"}}


def content_files(folder, pattern, demo):
    """檔名以 _ 開頭的不進正式產出;--demo 才多讀 _demo 開頭的。"""
    for f in sorted((ROOT / "content").glob(f"{folder}/{pattern}")):
        if not f.name.startswith("_") or (demo and f.name.startswith("_demo")):
            yield f


def load_frags(demo):
    pages = []
    for f in [*content_files("guide", "*.frag", demo), *content_files("tools", "*.frag", demo), *content_files("en", "**/*.frag", demo)]:
        name = f.relative_to(ROOT / "content").as_posix()
        m = re.match(r"<!--meta\n(.*?)\n-->\n(.*)", read(f), re.S)
        if not m:
            sys.exit(f"錯誤:{name} 開頭要有 <!--meta {{...}} --> 檔頭")
        meta, body = json.loads(m[1]), m[2].strip()
        path, lang = norm_path(meta.get("path") or ""), meta.get("lang") or "zh-TW"
        is_home = path == "en"
        for k in ("path", "title", "h1", "description", "updated", "cta", *(() if is_home else ("crumb", "og_sub", "published"))):
            if not meta.get(k):
                sys.exit(f"錯誤:{name} 檔頭缺 {k}")
        if lang not in STR:
            sys.exit(f"錯誤:{name} 的 lang 只能是 {' 或 '.join(STR)}")
        if (lang == "en") != (path == "en" or path.startswith("en/")):
            sys.exit(f"錯誤:{name} 的 lang 是 {lang},跟路徑 /{path}/ 對不起來(英文頁一律在 /en/ 底下)")
        kind = meta.get("kind") or ("tool" if "tools/" in path else "guide")
        if kind not in ("guide", "tool"):
            sys.exit(f"錯誤:{name} 的 kind 只能是 guide 或 tool")
        for k in ("scripts", "styles"):
            v = meta.get(k) or []
            if not isinstance(v, list) or any("://" in str(x) or str(x).startswith("//") or ".." in str(x) for x in v):
                sys.exit(f"錯誤:{name} 的 {k} 要是站內檔案的清單")
        check_date(meta["updated"], name)
        published = check_date(meta.get("published") or meta["updated"], name)
        t = STR[lang]
        crumbs = [(t["crumb_home"], t["home"])]
        if lang == "zh-TW":
            crumbs.append((GUIDE_META["h1"], "/guide/"))
        page = Page(path, meta["title"], meta["description"], meta["h1"], "", meta.get("og_sub") or "concento.io", meta["updated"],
                    crumbs=[] if is_home else [*crumbs, (meta["crumb"], None)], cls="page-guide",
                    pv="tool" if kind == "tool" else "en" if lang == "en" else "guide", lang=lang,
                    alt=norm_path(meta["alt"]) if meta.get("alt") else None,
                    scripts=meta.get("scripts") or [], styles=meta.get("styles") or [])
        date = "" if is_home else updated_html(meta["updated"], lang) + "\n"
        page.body = (f'<article class="prose">\n<h1>{title_html(meta["h1"])}</h1>\n{date}'
                     f'{body}\n</article>\n{cta_block(meta["cta"], lang)}')
        base = {"@context": "https://schema.org"}
        common = {"description": meta["description"], "image": f"{SITE}/{page.og_file}", "inLanguage": t["html_lang"]}
        if kind == "tool":
            page.ld = [{**base, "@type": "WebApplication", "name": meta["h1"], "url": page.url, **common,
                        "applicationCategory": "UtilitiesApplication", "operatingSystem": "Any",
                        "browserRequirements": "Requires JavaScript", "isAccessibleForFree": True,
                        "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
                        "datePublished": published, "dateModified": meta["updated"], "publisher": ORG}]
        elif is_home:
            page.ld = [{**base, "@type": "WebPage", "name": meta["h1"], "url": page.url, **common,
                        "dateModified": meta["updated"], "publisher": ORG}]
        else:
            page.ld = [{**base, "@type": "Article", "headline": meta["h1"], **common,
                        "datePublished": published, "dateModified": meta["updated"],
                        "mainEntityOfPage": page.url, "author": ORG, "publisher": ORG}]
        pages.append(page)
    return pages


def toc_html(pages, meta_of):
    return "\n".join(
        f'<li><h2><a href="/{p.path}/">{title_html(p.h1)}</a></h2><p>{esc(p.description)}</p>'
        f'<p class="toc-meta">{meta_of(p)}更新日期 <time datetime="{p.lastmod}">{zh_date(p.lastmod)}</time></p></li>' for p in pages)


def index_page(path, m, pages, pv, meta_of):
    """/guide/、/series/ 總覽。/lists/ 另有「還沒有書單」的寫法,見 lists_index。"""
    page = Page(path, m["title"], m["description"], m["h1"],
                f'<div class="list-head">\n<h1>{esc(m["h1"])}</h1>\n<p class="lead">{esc(m["lead"])}</p>\n</div>\n'
                f'<ul class="toc">\n{toc_html(pages, meta_of)}\n</ul>\n{cta_block(m["cta"])}',
                m["og_sub"], max(p.lastmod for p in pages), crumbs=[("首頁", "/"), (m["h1"], None)], cls="page-list", pv=pv)
    page.ld = [index_ld(page, pages)]
    return page


def index_ld(page, pages):
    return {"@context": "https://schema.org", "@type": "ItemList", "name": page.h1, "url": page.url,
            "numberOfItems": len(pages), "itemListElement": [
                {"@type": "ListItem", "position": i, "name": p.h1, "url": p.url} for i, p in enumerate(pages, 1)]}


# ── 書單頁 ──────────────────────────────────────────────
def check_head(data, name):
    """必填缺了就停;選填或可疑的只提醒。"""
    for k in ("slug", "title", "description", "criteria", "updated"):
        if not val(data, k):
            sys.exit(f"錯誤:{name} 缺 {k}")
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", data["slug"]):
        sys.exit(f"錯誤:{name} 的 slug 只能用小寫英數與連字號")
    check_date(data["updated"], name)
    if not data.get("intro"):
        warn(f"{name}:沒有 intro")
    if not data.get("sources"):
        warn(f"{name}:沒有 sources")
    for s in data.get("sources") or []:
        if not http_url(val(s, "url")):
            warn(f"{name}:來源網址不是 http(s):{val(s, 'label')}")
    check_notes(data.get("notes"), name)


def check_notes(notes, name):
    for i, x in enumerate(notes or [], 1):
        if not isinstance(x, dict) or not val(x, "text") or not has_url(x.get("sources")):
            sys.exit(f"錯誤:{name} 的 notes 第 {i} 則要有 text 和至少一個 sources 網址")
        for l in x.get("links") or []:   # 選填:把內文某幾個字連到站內頁
            if val(x, "text").count(val(l, "text") or "\0") != 1 or not re.fullmatch(r"/[a-z0-9/-]*/", val(l, "path")):
                sys.exit(f"錯誤:{name} 的 notes 第 {i} 則 links 要有在內文剛好出現一次的 text,和 /開頭、/結尾的站內 path")


def tidy(data, name):
    """書單、系列檔檢查完再過這一關:停用來源與沒看過的出版社寫法會中止;出版社換成通稱。"""
    bad, unknown = [], []

    def walk(o, where):
        if isinstance(o, list):
            for i, x in enumerate(o, 1):
                walk(x, f"{where} 第 {i} 筆")
        elif isinstance(o, dict):
            for k, v in o.items():
                if k == "sources":
                    urls = [val(s, "url") if isinstance(s, dict) else str(s) for s in v or []]
                    bad.extend(f"{where or '頂層'}:{u}" for u in urls if BLOCKED_HOST.fullmatch((urlsplit(u).hostname or "").rstrip(".")))
                else:
                    walk(v, f"{where} {k}".strip())
            zh = o.get("zh")
            pub = val(zh, "publisher") if isinstance(zh, dict) else ""
            if pub and not name.startswith("_"):   # 示範檔的出版社是假的,不查
                if pub not in PUBLISHER_OF:
                    unknown.append(f"{where}:{pub}")
                elif PUBLISHER_OF[pub] != pub:
                    warn(f"{name} {where}:出版社寫「{pub}」,頁面統一印「{PUBLISHER_OF[pub]}」")
                    zh["publisher"] = PUBLISHER_OF[pub]
    walk(data, "")
    if bad:
        stop(f"{name} 有 {len(bad)} 條出處是停用的網站(robots.txt 不准讀),請換掉:\n  " + "\n  ".join(bad))
    if unknown:
        stop(f"{name} 有出版社寫法不在通稱表(PUBLISHERS)裡:\n  " + "\n  ".join(unknown))


def stop(msg):
    sys.exit(f"錯誤:{msg}")


ZH_FIELDS = ("title", "author", "translator", "publisher", "pub_date", "isbn13")


def check_items(data, name, year_field="year", strict=False):
    """strict(總覽頁的組):少欄位、少出處也直接停,不只提醒。zh 的單一欄位可以是空值(頁面印「待確認」),但不能整個都空。"""
    miss_field = stop if strict else warn
    if not data.get("items"):
        sys.exit(f"錯誤:{name} 沒有 items")
    for i, it in enumerate(data["items"], 1):
        tag = f"{name} 第 {i} 筆"
        st, zh = it.get("zh_status"), it.get("zh")
        if st not in ("published", "none", "unknown"):
            sys.exit(f"錯誤:{tag} 的 zh_status 是 {st!r}")
        if st != "published" and zh:
            miss_field(f"{tag}:標成 {st} 卻有 zh 資料(頁面不會顯示)")
        if not val(it, "orig_title"):
            if st != "published" or not val(zh, "title"):
                sys.exit(f"錯誤:{tag} 原文書名與繁中書名都沒有")
            if not (data.get("original_zh") or it.get("original_zh")):   # 原本就是中文創作,沒有原文書名與譯者是正常的
                miss_field(f"{tag}:沒有原文書名")
        if not val(it, year_field):
            miss_field(f"{tag}:沒有年份")
        if st == "published":
            if data.get("original_zh"):   # 原本就是中文創作,沒有譯者;頁面靠這個欄位判斷要不要印「待確認」
                it["original_zh"] = True
            need = [k for k in ZH_FIELDS if k != "translator" or not it.get("original_zh")]
            if not any(val(zh, k) for k in need):
                stop(f"{tag}:標成有繁中版,zh 卻是空的(整本查不清楚請改標 unknown)")
            gone, empty = [k for k in need if k not in zh], [k for k in need if k in zh and not val(zh, k)]
            if gone:
                miss_field(f"{tag}:zh 沒有 {'、'.join(gone)} 欄位(查不到的要留著欄位、值填 null)")
            if empty:
                warn(f"{tag}:zh 的 {'、'.join(empty)} 是空的,頁面印「{TBC}」")
            isbn = val(zh, "isbn13").replace("-", "")
            if isbn and not isbn13_ok(isbn):
                sys.exit(f"錯誤:{tag} 的 ISBN 不對(要 978 或 979 開頭、13 碼、檢查碼正確):{isbn}")
        if not (has_url(it.get("sources")) if strict else it.get("sources")):
            miss_field(f"{tag}:沒有資料來源")


def has_url(sources):
    return any(http_url(str(u)) for u in sources or [])


def src_links(sources, group=False):
    """group(系列頁、總覽頁):同一段出處裡,同一個網站出現兩次以上就改成編號連結;一條都不併掉,順序照資料檔。"""
    urls = [str(u) for u in sources or [] if http_url(str(u))]
    hosts = [re.sub(r"^www\.", "", urlsplit(u).netloc) for u in urls]
    out, last, seen = [], None, {}
    for u, h in zip(urls, hosts):
        if group and hosts.count(h) > 1:
            seen[h] = seen.get(h, 0) + 1
            out.append(("" if h == last else f"{esc(h)} ") + f'<a href="{esc(u)}" rel="noopener" aria-label="{esc(h)} 第 {seen[h]} 個出處">{seen[h]}</a>')
        else:
            out.append(f'<a href="{esc(u)}" rel="noopener">{esc(h)}</a>')
        last = h
    return "、".join(out)


def year_key(it):
    m = re.match(r"\d{4}", val(it, "year"))
    return -int(m[0]) if m else 1


def item_html(it, labels=None, when=None, anchor="", orig_lang="", group_src=False):
    """when 之後的只有系列頁、總覽頁會給:第幾部與初版年、頁內連結的 id、原文書名的語言代碼、同網站的出處合併。"""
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
    ol = f' lang="{orig_lang}"' if orig_lang else ""
    when = when or (f'<span class="bk-year">{esc(year)}</span>' if year else "") + (f'<span class="bk-award">{esc(award)}</span>' if award else "")
    rows, tbc = [], lambda k: esc(val(zh, k)) or (TBC if zh else "")   # 有中文版但這一欄沒查到:印「待確認」
    if zh and not val(zh, "title"):
        rows.append(("中文書名", TBC))
    if zh and not val(zh, "author"):
        rows.append(("中文作者名", TBC))
    if title != orig and orig:
        rows.append((val(it, "orig_title_label") or labels.get("orig_title") or "原文書名", esc(orig), ol))
    if author != orig_author and orig_author:
        rows.append((val(it, "orig_author_label") or labels.get("orig_author") or "原文作者", esc(orig_author), ol))
    if tbc("translator") and (val(zh, "translator") or not it.get("original_zh")):
        rows.append(("譯者", tbc("translator")))
    if zh:
        rows += [("出版社", tbc("publisher")), ("出版年", tbc("pub_date")[:4]), ("ISBN", tbc("isbn13"))]   # 年只印年:各來源的月份常差一個月
    small = " is-small" if re.search(r"[A-Za-z\u00c0-\u024f]{10,}", title) else ""   # 長單字縮小,免得從中間斷開
    anchor = f' id="{anchor}"' if anchor else ""
    out = [f'<li class="bk bk-{st}"{anchor}>',
           f'  <div class="bk-cover"><span class="bk-cover-text{small}" aria-hidden="true">{esc(title)}</span>{img}</div>',
           '  <div class="bk-main">']
    if when:
        out.append(f'    <p class="bk-when">{when}</p>')
    out.append(f"    <h3{ol if title == orig else ''}>{esc(title)}</h3>")
    if author:
        out.append(f'    <p class="bk-author">{esc(author)}</p>')
    if st != "published":
        out.append(f'    <p class="bk-status">{ZH_NOTE[st]}</p>')
    elif zh.get("out_of_print"):
        out.append('    <p class="bk-status">繁體中文版已絕版</p>')
    if rows:
        out.append('    <dl class="bk-facts">' + "".join(f"<div><dt>{k}</dt><dd{at[0] if at else ''}>{v}</dd></div>" for k, v, *at in rows) + "</dl>")
    for k in ("form_note", "notes"):
        if val(it, k):
            out.append(f'    <p class="bk-note">{esc(val(it, k))}</p>')
    links = src_links(it.get("sources"), group_src)
    if links:
        out.append(f'    <p class="bk-src">出處：{links}</p>')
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
    if val(zh, "title"):
        book["inLanguage"] = "zh-Hant"
    return {"@type": "ListItem", "position": pos, "item": book}


def zh_count(items):
    return {s: sum(it["zh_status"] == s for it in items) for s in ("published", "none", "unknown")}


def intro_paras(data):
    intro = data.get("intro") or []
    if isinstance(intro, str):
        intro = re.split(r"\n+", intro)
    return [esc(p.strip()) for p in intro if p.strip()]


def full_title(title):
    t = f"{title} | Concento"
    return title if half_width(t) > 60 else t


def source_items(data):
    return "".join(f'<li><a href="{esc(s["url"])}" rel="noopener">{esc(val(s, "label") or s["url"])}</a></li>'
                   for s in data.get("sources") or [] if http_url(val(s, "url")))


def sources_html(data):
    srcs = source_items(data)
    return ['<section class="sources" aria-labelledby="sources-h">', '<h2 id="sources-h">資料來源</h2>',
            *([f"<ul>{srcs}</ul>"] if srcs else []),
            f'<p>書目資料逐筆對照出版資訊整理；發現錯誤請來信 <a href="mailto:{MAIL}">{MAIL}</a>。</p>', "</section>"]


def shared_isbns(items):
    isbns = [val(it.get("zh") or {}, "isbn13") for it in items if it["zh_status"] == "published"]
    return {x for x in isbns if x and isbns.count(x) > 1}


def list_page(data):
    items = sorted(data["items"], key=year_key)   # 年份新到舊;同一年照資料檔順序
    n = len(items)
    count = zh_count(items)
    stats = [f"共 {n} 本"]
    if count["published"]:
        stats.append(f"有繁體中文版 {count['published']} 本")
    if count["none"]:
        stats.append(f"未查到繁體中文版 {count['none']} 本")
    if count["unknown"]:
        stats.append(f"待確認 {count['unknown']} 本")
    title = data["title"]
    page = Page(f"lists/{data['slug']}", full_title(title), data["description"], title, "", f"書單・共 {n} 本", data["updated"],
                crumbs=[("首頁", "/"), ("書單", "/lists/"), (title, None)], cls="page-list", pv="list")
    # 標題有冒號時分兩段,窄螢幕優先在冒號後換行
    h1 = "".join(f"<span>{esc(p)}</span>" for p in re.findall(r"[^\uff1a\uff08]+\uff1a?|\uff08[^\uff09]*\uff09?", title))
    parts = ['<div class="list-head">', f"<h1>{h1}</h1>"]
    parts += [f'<p class="{"lead" if i == 0 else "intro"}">{p}</p>' for i, p in enumerate(intro_paras(data))]
    parts += ['<section class="criteria" aria-labelledby="criteria-h">', '<h2 id="criteria-h">選書標準</h2>',
              f'<p>{esc(data["criteria"])}</p>',
              f'<p class="criteria-meta"><span>更新日期 <time datetime="{data["updated"]}">{zh_date(data["updated"])}</time></span>'
              f'<span>{"・".join(stats)}</span></p>',
              "</section>", "</div>",
              '<section aria-labelledby="books-h">', '<h2 id="books-h" class="books-h">完整書單</h2>',
              '<ol class="books">', *[item_html(it, data.get("labels")) for it in items], "</ol>", "</section>",
              *notes_html(data), *sources_html(data), cta_block(LIST_CTA)]
    page.body = "\n".join(parts)
    shared = shared_isbns(items)
    page.ld = [{"@context": "https://schema.org", "@type": "ItemList", "name": title, "description": data["description"],
                "url": page.url, "numberOfItems": n, "itemListOrder": "https://schema.org/ItemListOrderDescending",
                "itemListElement": [item_ld(it, i, shared) for i, it in enumerate(items, 1)]}]
    page.count = n
    return page


def load_lists(demo):
    out, seen = [], set()
    for f in content_files("lists", "*.json", demo):
        data = json.loads(read(f))
        check_head(data, f.name)
        check_items(data, f.name)
        tidy(data, f.name)
        if data["slug"] in seen:
            sys.exit(f"錯誤:slug 重複:{data['slug']}")
        seen.add(data["slug"])
        out.append(list_page(data))
    return sorted(out, key=lambda p: (p.lastmod, p.path), reverse=True)


def lists_index(lists):
    m = LISTS_META
    if lists:
        rows = toc_html(lists, lambda p: f"共 {p.count} 本・")
        inner = f'<p class="lead">{esc(m["lead"])}</p>\n</div>\n<ul class="toc">\n{rows}\n</ul>'
    else:
        inner = '<p class="lead">書單整理中，第一份完成後會放在這裡。</p>\n</div>'
    page = Page("lists", m["title"], m["description"], m["h1"],
                f'<div class="list-head">\n<h1>{esc(m["h1"])}</h1>\n{inner}\n{cta_block(m["cta"])}',
                m["og_sub"], max((p.lastmod for p in lists), default=None),
                crumbs=[("首頁", "/"), ("書單", None)], cls="page-list", noindex=not lists, pv="list")   # 沒有書單時是空頁,不給收錄
    if lists:
        page.ld = [index_ld(page, lists)]
    return page


# ── 系列頁 ──────────────────────────────────────────────
KANA = re.compile(r"[\u3041-\u309f\u30a1-\u30fa]")
CJK = re.compile(r"[\u3041-\u30ff\u3400-\u9fff]")


def has_kana(items):
    return any(KANA.search(val(it, "orig_title")) for it in items)


def orig_langs(items, ja=None):
    """{錨點: "ja" 或 ""}。書名只有漢字時看不出是日文,所以有一本出現假名,整個系列的漢字書名都當日文。"""
    ja = has_kana(items) if ja is None else ja
    return {it["_id"]: "ja" if ja and CJK.search(val(it, "orig_title")) else "" for it in items}


def counted(it):
    return it.get("counted") is not False


def in_order(items):
    """頁面上的順序:照 no;不計入部數的排在後面(照資料檔順序)。順便給每一筆頁內錨點用的代號 _id。"""
    main = sorted((it for it in items if counted(it)), key=lambda it: it["no"])
    extra = [it for it in items if not counted(it)]
    for it in main:
        it["_id"] = str(it["no"])
    for i, it in enumerate(extra, 1):
        it["_id"] = f"extra-{i}"
    return main + extra


def extra_text(items):
    """「另有繪本 1 本」;沒有不計數的就回空字串。"""
    kinds = [val(it, "extra_kind") for it in items if not counted(it)]
    return "另有" + "、".join(f"{k} {kinds.count(k)} 本" for k in dict.fromkeys(kinds)) if kinds else ""


def group_items(g):
    """總覽的一組裡的書目物件(格式同系列頁的 items);只列書名字串的組回空清單。"""
    return [x for x in g.get("titles") or [] if isinstance(x, dict)]


def check_series(data, name):
    """系列資料檔多出來的欄位。沒有出處的補充說明不准放,直接停。"""
    kind = data.get("kind")
    if kind not in ("series", "hub"):
        sys.exit(f"錯誤:{name} 的 kind 要是 series 或 hub,現在是 {kind!r}")
    check_head(data, name)
    if kind == "series":
        if not val(data, "order_basis"):
            sys.exit(f"錯誤:{name} 缺 order_basis")
        check_items(data, name, "orig_year")
        check_nos(data["items"], name)
        return
    if not data.get("groups"):
        sys.exit(f"錯誤:{name} 沒有 groups")
    if data.get("items"):
        warn(f"{name}:總覽只顯示 groups,items 不會出現在頁面上")
    ids = set()
    for i, g in enumerate(data["groups"], 1):
        tag = f"{name} 第 {i} 組"
        if not val(g, "name"):
            stop(f"{tag} 要有 name")
        gid = val(g, "id")
        if not re.fullmatch(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*", gid):
            stop(f"{tag} 要有 id(頁內錨點,英文小寫開頭,只能用小寫英數與連字號),現在是 {gid!r}")
        if gid in ids:
            stop(f"{tag} 的 id「{gid}」跟前面的組重複")
        ids.add(gid)
        titles = g.get("titles") or []
        if not isinstance(titles, list):
            stop(f"{tag} 的 titles 要是清單")
        if bool(val(g, "path")) == bool(titles):
            stop(f"{tag} 的 path(書目在分頁)和 titles(書目在這一頁)要有一個,而且只能有一個")
        if titles and g.get("notes"):
            check_notes(g["notes"], tag)
        elif g.get("notes"):
            stop(f"{tag} 只在一覽表出現一列,notes 沒有地方印,請寫到分頁的資料檔")
        if group_items(g):
            if len(group_items(g)) != len(titles):
                stop(f"{tag} 的 titles 不能混用書名字串和書目物件")
            check_items({**data, "items": titles}, tag, "orig_year", strict=True)
            check_nos(titles, tag)
        elif any(not isinstance(x, str) or not x.strip() for x in titles):
            stop(f"{tag} 的 titles 要是書名字串或書目物件的清單")


def check_nos(items, name):
    for i, it in enumerate(items, 1):
        tag = f"{name} 第 {i} 筆"
        if not isinstance(it.get("counted", True), bool):
            stop(f"{tag} 的 counted 只能是 true 或 false,現在是 {it['counted']!r}")
        if counted(it) and val(it, "extra_kind"):
            stop(f"{tag} 有 extra_kind,卻沒有寫 counted: false")
        if not counted(it):
            if it.get("no") is not None:
                stop(f"{tag} 不計入部數,no 要是 null,現在是 {it['no']!r}")
            for k in ("form_note", "extra_kind"):
                if not val(it, k):
                    stop(f"{tag} 不計入部數,一定要有 {k}")
        if val(it, "form_note") and not has_url(it.get("sources")):
            stop(f"{tag} 有 form_note,卻沒有出處網址")
    nos = [it.get("no") for it in items if counted(it)]
    if not nos:
        stop(f"{name} 沒有任何一筆計入部數")
    if any(type(x) is not int for x in nos) or len(set(nos)) != len(nos):
        sys.exit(f"錯誤:{name} 每一筆都要有整數 no,而且不能重複")
    if sorted(nos) != list(range(1, len(nos) + 1)):
        warn(f"{name}:no 不是從 1 連續編到 {len(nos)}")


def tally(items):
    items = [it for it in items if counted(it)]
    gone = sum(bool((it.get("zh") or {}).get("out_of_print")) for it in items if it["zh_status"] == "published")
    return {"n": len(items), "gone": gone, **zh_count(items)}


def zh_sentence(c):
    """「其中幾部有繁體中文版、幾部未查到」,數字由 tally 算。"""
    if c["published"] == c["n"]:
        tail = "全部都有繁體中文版"
    elif c["published"]:
        tail = f"其中 {c['published']} 部有繁體中文版"
    else:
        tail = "目前沒有查到繁體中文版"
    gone = f"（{c['gone']} 部已絕版）" if c["gone"] else ""
    out = f"{tail}{gone}。"
    rest = [f"{c[k]} 部{label}" for k, label in (("none", "未查到"), ("unknown", "待確認")) if c[k]]
    if rest and c["published"]:
        out += f"另有 {'、'.join(rest)}。"
    return out


def series_answer(data, items):
    """頁首那句直接回答:數字全部由資料算,資料檔不寫。"""
    basis = re.sub(r"^[照依按]", "", val(data, "order_basis"))
    c, extra = tally(items), extra_text(items)
    return f"照{basis}，共 {c['n']} 部，{zh_sentence(c)}" + (f"{extra}，不計入部數。" if extra else "")


def hub_answer(rows):
    """rows 是 fill_hub 算好的各組;只列書名字串的組不知道有沒有中文版,不能算進「其中」。"""
    total, known = sum(r["n"] for r in rows), [r["tally"] for r in rows if r["tally"]]
    n, published = sum(c["n"] for c in known), sum(c["published"] for c in known)
    out = f"收錄 {len(rows)} 個系列、共 {total} 部"
    if n != total:
        return out + (f"；列出書目的 {n} 部中，{published} 部有繁體中文版。" if known else "。")
    return f"{out}，" + ("全部都有繁體中文版。" if published == n else f"其中 {published} 部有繁體中文版。")


def note_text(x):
    out = esc(val(x, "text"))
    for l in x.get("links") or []:
        out = out.replace(esc(val(l, "text")), f'<a href="{esc(val(l, "path"))}">{esc(val(l, "text"))}</a>', 1)
    return out


def notes_list(notes, group_src=False):
    return ["<ul>", *[f'<li>{note_text(x)}<span class="bk-src">出處：{src_links(x["sources"], group_src)}</span></li>' for x in notes], "</ul>"]


def notes_html(data, group_src=False):
    """書單頁、系列頁共用:頂層 notes([{text, sources}]),小標讀 notes_title。沒有 notes 就不印。"""
    if not data.get("notes"):
        return []
    return ['<section class="extra" aria-labelledby="extra-h">', f'<h2 id="extra-h">{esc(val(data, "notes_title") or "補充")}</h2>',
            *notes_list(data["notes"], group_src), "</section>"]


def order_table(items, langs, prefix="no-"):
    """一眼看完整個順序的小表;書名連到下面那一部的詳細資料。不計入部數的順序欄印「—」。"""
    rows = []
    for it in items:
        zh = (it.get("zh") or {}) if it["zh_status"] == "published" else {}
        title, la = (val(zh, "title"), "") if val(zh, "title") else (val(it, "orig_title"), ' lang="ja"' if langs[it["_id"]] else "")
        pub, year = val(zh, "publisher"), val(zh, "pub_date")[:4]
        ed = {"none": "未查到", "unknown": "待確認"}.get(it["zh_status"]) or (
            f'{pub or "出版社待確認"}・{year or "年份待確認"}' if pub or year else "有，出版資料待確認")
        if zh.get("out_of_print"):
            ed += "（已絕版）"
        rows.append(f'<tr><td>{it["no"] if counted(it) else "—"}</td><th scope="row"><a href="#{prefix}{it["_id"]}"{la}>{esc(title)}</a></th>'
                    f'<td>{esc(val(it, "orig_year"))}</td><td>{esc(ed)}</td></tr>')
    return ['<div class="table-wrap order-table">', "<table>",
            '<thead><tr><th scope="col">順序</th><th scope="col">書名</th><th scope="col">原文初版</th><th scope="col">台灣版本</th></tr></thead>',
            "<tbody>", *rows, "</tbody>", "</table>", "</div>"]


def book_rows(items, labels, langs, prefix="no-"):
    out = []
    for it in items:
        y = val(it, "orig_year")
        rank = f'順序 {it["no"]}' if counted(it) else f'{esc(val(it, "extra_kind"))}（不計入部數）'
        when = f'<span class="bk-year">{rank}</span>' + (f'<span class="bk-award">原文初版 {esc(y)}</span>' if y else "")
        out.append(item_html(it, labels, when, f'{prefix}{it["_id"]}', langs[it["_id"]], group_src=True))
    return out


def check_links(page, blocks):
    """每部書、每則補充說明印出來的出處連結,要跟資料檔的 sources 一條不差、順序也一樣。blocks 照頁面順序給。"""
    want = [[str(u) for u in b.get("sources") or []] for b in blocks if b.get("sources")]
    got = [[html.unescape(u) for u in re.findall(r'<a href="([^"]*)"', x)]
           for x in re.findall(r'class="bk-src">出處：(.*?)</(?:p|span)>', page.body)]
    if want != got:
        bad = next((i for i, (w, g) in enumerate(zip(want, got), 1) if w != g), min(len(want), len(got)) + 1)
        stop(f"/{page.path}/ 的出處連結跟資料檔對不上(資料檔 {sum(map(len, want))} 條,頁面 {sum(map(len, got))} 條;從第 {bad} 段出處開始不同)")


def series_page(data):
    is_hub, title = data["kind"] == "hub", data["title"]
    items = [] if is_hub else in_order(data["items"])
    main = [it for it in items if counted(it)]
    unit = "<!--unit-->" if is_hub else f"共 {len(main)} 部"
    page = Page(f"series/{data['slug']}", full_title(title), data["description"], title, "", f"系列・{unit}", data["updated"],
                crumbs=[("首頁", "/"), ("系列", "/series/"), (title, None)], cls="page-list", pv="series", related=data.get("related") or [])
    page.unit, page.count = unit, len(main)
    h1 = "".join(f"<span>{esc(p)}</span>" for p in re.findall(r"[^\uff1a\uff1f\uff08]+[\uff1a\uff1f]?|\uff08[^\uff09]*\uff09?", title))
    answer = "<!--answer-->" if is_hub else esc(series_answer(data, items))
    order = f'<p>排序：{esc(val(data, "order_basis"))}</p>' if val(data, "order_basis") else ""
    intro = [f'<p class="intro">{p}</p>' for p in intro_paras(data)]
    parts = ['<div class="list-head">', f"<h1>{h1}</h1>", f'<p class="answer">{answer}</p>']
    # 總覽:一覽表緊接在直接回答後面,第一個畫面就看得到
    parts += ["</div>", "<!--overview-->", '<div class="list-head">', *intro] if is_hub else [*intro, "</div>"]
    scope = ['<section class="criteria" aria-labelledby="criteria-h">', '<h2 id="criteria-h">收錄範圍</h2>',
             f'<p>{esc(data["criteria"])}</p>', *([order] if order else []),
             f'<p class="criteria-meta"><span>更新日期 <time datetime="{data["updated"]}">{zh_date(data["updated"])}</time></span>'
             f"<span>{unit}</span></p>", "</section>"]
    if is_hub:
        page.data = data   # 連結與部數要等全部系列頁都載入才知道,見 fill_hub
        parts += [*scope, "</div>", "<!--groups-->"]
    else:
        langs = orig_langs(items)
        parts += [*order_table(items, langs), *scope,
                  '<section aria-labelledby="books-h">', '<h2 id="books-h" class="books-h">各部書目</h2>', '<ol class="books">']
        parts += [*book_rows(items, data.get("labels"), langs), "</ol>", "</section>"]
        page.tally = tally(items)
        shared = shared_isbns(items)
        page.ld = [{"@context": "https://schema.org", "@type": "ItemList", "name": title, "description": data["description"],
                    "url": page.url, "numberOfItems": len(main), "itemListOrder": "https://schema.org/ItemListOrderAscending",
                    "itemListElement": [item_ld(it, it["no"], shared) for it in main]}]
    page.body = "\n".join([*parts, *notes_html(data, group_src=True), *sources_html(data), cta_block(LIST_CTA)])
    if not is_hub:
        check_links(page, [*items, *(data.get("notes") or [])])
    return page


def fill_hub(page, series):
    """總覽:有分頁的系列只在一覽表出現、連過去;其他系列的書目直接列在這一頁。部數全部用算的。"""
    data, by_path, rows = page.data, {p.path: p for p in series}, []
    for g in data["groups"]:
        items, path = in_order(group_items(g)), norm_path(val(g, "path"))
        target = by_path.get(path) if path else None
        if path and not target:
            warn(f"/{page.path}/:「{g['name']}」的 {g['path']} 沒有產出,先不列(個數與部數也不算它)")
            continue
        if target and not hasattr(target, "tally"):
            stop(f"/{page.path}/「{g['name']}」的 path 要指向單一系列的頁,/{path}/ 不是")
        c = target.tally if target else tally(items) if items else None
        n = c["n"] if c else len(g["titles"])
        if g.get("count") is not None and g["count"] != n:
            stop(f"/{page.path}/「{g['name']}」的 count 寫 {g['count']},算出來是 {n} 部")
        rows.append({"g": g, "id": val(g, "id"), "name": esc(g["name"]), "items": items, "target": target, "tally": c, "n": n})
    if not rows:
        stop(f"/{page.path}/ 沒有任何一個系列可以列")
    books = [it for r in rows for it in r["items"]]
    page.count, page.unit = len(rows), f"收錄 {len(rows)} 個系列"
    page.og_sub = page.og_sub.replace("<!--unit-->", page.unit)
    for mark, text in (("unit", page.unit), ("answer", esc(hub_answer(rows))), ("overview", "\n".join(hub_overview(rows))),
                       ("groups", "\n".join(hub_groups(rows, data.get("labels"), has_kana(books))))):
        page.body = page.body.replace(f"<!--{mark}-->" + ("" if text else "\n"), text)
    shared, ld = shared_isbns(books), []
    for i, r in enumerate(rows, 1):
        item = {"@type": "BookSeries", "name": r["g"]["name"], **({"url": r["target"].url} if r["target"] else {})}
        if r["items"]:
            item["hasPart"] = [{**item_ld(it, it["no"], shared)["item"], "position": it["no"]} for it in r["items"] if counted(it)]
        ld.append({"@type": "ListItem", "position": i, "item": item})
    page.ld = [{"@context": "https://schema.org", "@type": "ItemList", "name": page.h1, "description": page.description,
                "url": page.url, "numberOfItems": len(ld), "itemListElement": ld}]
    check_links(page, [b for r in rows for b in [*(r["g"].get("notes") or []), *r["items"]]] + (data.get("notes") or []))


def hub_overview(rows):
    """各系列一覽。有分頁的連到分頁(錨點放在這一列),其他的連到頁內那一段。"""
    out = []
    for r in rows:
        at, href = (f' id="{r["id"]}"', f'/{r["target"].path}/') if r["target"] else ("", f'#{r["id"]}')
        zh = f'{r["tally"]["published"]}&nbsp;部' if r["tally"] else "未列"
        out.append(f'<tr{at}><th scope="row"><a href="{href}">{r["name"]}</a></th><td>{r["n"]}&nbsp;部</td><td>{zh}</td></tr>')
    return ['<h2 id="overview-h" class="books-h" style="margin-top:32px">各系列一覽</h2>',
            '<div class="table-wrap order-table" style="margin-top:8px">', '<table aria-labelledby="overview-h">',
            '<thead><tr><th scope="col">系列</th><th scope="col">部數</th><th scope="col">繁體中文版</th></tr></thead>',
            "<tbody>", *out, "</tbody>", "</table>", "</div>"]


def hub_groups(rows, labels, ja):
    """沒有分頁的系列各一段:順序表、這一組的補充說明、各部書目。樣式沿用系列頁的,pages.css 沒有為總覽加東西。"""
    out = []
    for r in rows:
        if r["target"]:
            continue
        g, items, extra = r["g"], r["items"], extra_text(r["items"])
        out += [f'<section aria-labelledby="{r["id"]}">',
                f'<h2 id="{r["id"]}" class="books-h">{r["name"]}・{r["n"]} 部{"，" + extra if extra else ""}</h2>']
        langs, prefix = orig_langs(items, ja), f'{r["id"]}-no-'
        out += order_table(items, langs, prefix) if items else ['<div class="prose"><ol>', *[f"<li>{esc(x)}</li>" for x in g["titles"]], "</ol></div>"]
        if g.get("notes"):
            out += ['<div class="extra" style="max-width:720px;padding-top:0;border-top:0">', *notes_list(g["notes"], group_src=True), "</div>"]
        if items:
            out += ['<ol class="books" style="margin-top:32px">', *book_rows(items, labels, langs, prefix), "</ol>"]
        out.append("</section>")
    return out


def load_series(demo):
    out, seen = [], set()
    for f in content_files("series", "*.json", demo):
        data = json.loads(read(f))
        check_series(data, f.name)
        tidy(data, f.name)
        if data["slug"] in seen:
            sys.exit(f"錯誤:slug 重複:{data['slug']}")
        seen.add(data["slug"])
        out.append(series_page(data))
    for p in out:
        if hasattr(p, "data"):
            fill_hub(p, out)
    return sorted(out, key=lambda p: (p.lastmod, p.path), reverse=True)


def not_found():
    body = """<article class="prose">
<h1>找不到這個頁面</h1>
<p class="lead">網址可能打錯了，或是這一頁已經搬走。</p>
<p>你可以<a href="/">回到首頁</a>，或看看<a href="/lists/">書單</a>。</p>
</article>"""
    return Page("404.html", "找不到這個頁面 | Concento", "找不到這個頁面。可以回到 Concento 首頁，或看看書單。",
                "找不到這個頁面", body, "", None, noindex=True, cls="page-guide")


# ── sitemap ─────────────────────────────────────────────
def home_date():
    """首頁沒有寫日期,用 index.html 最後一次 commit 的日期;查不到就回 None(沿用現有 sitemap 的)。"""
    def git(*args):
        return subprocess.run(["git", "-C", str(ROOT), *args, "--", "index.html"], capture_output=True, text=True, check=True).stdout.strip()
    try:
        date = git("log", "-1", "--format=%cs")
        if git("status", "--porcelain"):
            warn("sitemap:index.html 有還沒 commit 的修改,首頁日期先用上一次 commit 的;commit 後要重跑一次")
    except (OSError, subprocess.CalledProcessError):
        return None
    return date if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date) else None


def sitemap(pages):
    """根目錄的既有頁掃檔案得到;日期優先用頁面自己寫的「生效日期」,首頁看 git,都沒有就沿用現有 sitemap 的。"""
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
        date = f"{m[1]}-{int(m[2]):02d}-{int(m[3]):02d}" if m else (home_date() if f.name == "index.html" else None) or old.get(url)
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
def visible_chars(body, lang="zh-TW"):
    """內文長度:繁中算中文字數,英文算字數。"""
    text = html.unescape(re.sub(r"<[^>]+>", " " if lang == "en" else "", body))
    return len(re.findall(r"[A-Za-z0-9][\w'’.-]*" if lang == "en" else r"[㐀-鿿]", text))


def check_html(page, text):
    n = len(re.findall(r"<h1[\s>]", text))
    if n != 1:
        sys.exit(f"錯誤:/{page.path}/ 有 {n} 個 h1(標題由檔頭的 h1 產生,內文不要再放)")
    for attr in re.findall(r'\s(?:class|id)="([^"]*)"', text):
        for x in attr.split():
            if re.search(r"(?:^|[-_])(?:ads?|social|banner|sponsor)(?:$|[-_])", x, re.I):
                sys.exit(f"錯誤:/{page.path}/ 的 class / id「{x}」會被廣告攔截器藏掉,請改名")
    ids = re.findall(r'\sid="([^"]*)"', text)
    for x in {x for x in ids if ids.count(x) > 1}:
        stop(f"/{page.path}/ 的 id「{x}」重複")
    for x in re.findall(r'\shref="#([^"]+)"', text):
        if x not in ids:
            stop(f"/{page.path}/ 有連到 #{x} 的連結,頁面上卻沒有這個 id")


def main():
    ap = argparse.ArgumentParser(description="Concento 靜態頁產生器")
    ap.add_argument("--demo", action="store_true", help="連 content/ 底下 _demo 開頭的檔一起產(不寫進 repo 根目錄)")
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
    frags, series = load_frags(a.demo), load_series(a.demo)
    zh_guides = [p for p in frags if p.lang != "en"]
    pages = [*frags, lists_index(lists), *lists]
    if zh_guides:
        pages.append(index_page("guide", GUIDE_META, zh_guides, "guide", lambda p: ""))
    if series:
        pages += [index_page("series", SERIES_META, series, "series", lambda p: f"{p.unit}・"), *series]
    by_path = {p.path: p for p in pages}
    if len(by_path) != len(pages):
        sys.exit("錯誤:有兩個內容檔的路徑一樣:" + "、".join(sorted({p.path for p in pages if by_path[p.path] is not p})))
    if any(p.lang == "en" for p in pages) and "en" not in by_path:
        msg = "英文頁的首頁連結指向 /en/,但沒有 content/en/home.frag"
        if out == ROOT:
            sys.exit("錯誤:" + msg)
        warn(msg)
    ctx = {"pages": pages, "by_path": by_path, "index_html": read(ROOT / "index.html"), "paper": re.search(r"--paper: (#\w+);", css)[1],
           "css_v": hashlib.sha256(css.encode("utf-8")).hexdigest()[:8],
           "track_v": hashlib.sha256(read(ROOT / "track.js").encode("utf-8")).hexdigest()[:8]}

    nf = not_found()
    rendered = [(p, render(p, ctx)) for p in [*pages, nf]]   # 全部檢查過才開始寫檔
    for p, text in rendered:
        check_html(p, text)
    for p, text in rendered:
        write(out / p.out_file, text)
        if not p.is_404:
            og_card(p, out / p.og_file, css)
    xml, urls = sitemap(pages)
    write(out / "sitemap.xml", xml)
    if out != ROOT:
        write(out / "pages.css", css)
        for rel in PREVIEW_ASSETS:
            (out / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / rel, out / rel)
        if (ROOT / "assets/tools").is_dir():
            shutil.copytree(ROOT / "assets/tools", out / "assets/tools", dirs_exist_ok=True)

    if "Sitemap:" not in read(ROOT / "robots.txt"):
        warn("robots.txt 缺 Sitemap 那一行")
    # 這支不刪檔:內容檔拿掉後,舊的網頁資料夾要自己收
    made = {p.path for p in pages}
    for base in ("lists", "guide", "series", "tools", "en"):
        for d in sorted((out / base).rglob("index.html")):
            rel = d.parent.relative_to(out).as_posix()
            if rel not in made:
                warn(f"{rel}/ 是以前產的,現在沒有對應的內容檔")

    print(f"輸出到 {out}")
    print(f"{'頁面':<30}{'title 寬':>8}{'desc 字':>8}{'內文字數':>8}")
    for p in [*pages, nf]:
        w, dl = half_width(p.title), len(p.description)
        print(f"/{p.out_file:<32}{w:>8}{dl:>9}{visible_chars(p.body, p.lang):>11}{'  noindex' if p.noindex else ''}")
        if w > 60:
            warn(f"{p.path}:title 寬 {w},超過 60")
        lo, hi, tip = (110, 160, "120~155") if p.lang == "en" else (50, 90, "70~80")
        if not p.is_404 and not lo <= dl <= hi:
            warn(f"{p.path}:description {dl} 字(建議 {tip})")
    print(f"sitemap:{urls} 個網址;預覽卡:{len(pages)} 張")
    print(f"提醒 {len(warnings)} 則" + ("" if warnings else "(沒有缺欄位)"))
    for w in warnings:
        print("  -", w)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
