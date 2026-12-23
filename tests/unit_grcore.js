/* 工具(assets/tools)的單元測試:解析、健檢、抽籤,以及用假 DOM 跑完整流程。
 * 不需瀏覽器、不碰網路。跑法:node tests/unit_grcore.js
 * 假 DOM 沒有 innerHTML 這類入口(一用就丟例外),也攔下所有網路與瀏覽器儲存,所以「不注入、不連網、不存檔」是被測到的,不是口頭說的。
 */
const fs = require("fs"), path = require("path"), vm = require("vm");
const DIR = path.join(__dirname, "..", "assets", "tools");
const G = require(path.join(DIR, "gr-core.js")), C = require(path.join(DIR, "gr-check.js")), T = require(path.join(DIR, "tbr.js"));
const src = (f) => fs.readFileSync(path.join(DIR, f), "utf8").replace(/\r\n/g, "\n");
const TODAY = "2026-12-23";

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`}`);
};
const bytes = (s) => new TextEncoder().encode(s);
const HEAD = "Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies";
const COLS = HEAD.split(",");
const row = (o) => COLS.map((c) => { const v = String(o[c] ?? ""); return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(",");
const file = (...rows) => [HEAD, ...rows.map(row)].join("\n") + "\n";
const B = (o) => ({ "Book Id": "1", Title: "Emma", Author: "Jane Austen", "Exclusive Shelf": "read", "Date Read": "2026/01/02", "Date Added": "2026/01/01", "Read Count": 1, ...o });

// ── 正常檔 ──
const normal = G.parse(file(B({ Title: "Emma (Penguin, #3)", "My Rating": 4, "Number of Pages": 512, Bookshelves: "classics, favorites" }), B({ Title: "Persuasion", "Exclusive Shelf": "to-read", "Date Read": "" })));
eq("正常檔 2 本", [normal.ok, normal.books.length, normal.missing, normal.badRows], [true, 2, [], []]);
eq("書名去系列尾巴、保留原名", [normal.books[0].title, normal.books[0].rawTitle], ["Emma", "Emma (Penguin, #3)"]);
eq("標籤、頁數、狀態", [normal.books[0].tags, normal.books[0].pages, normal.books[0].status], [["classics", "favorites"], 512, "Finished"]);
eq("保留加入日期原值", normal.books[1].dateAdded.raw, "2026/01/01");
eq("乾淨的檔 0 個問題", C.check(normal, TODAY).problems, 0);
eq("評論與私人筆記不進結果", JSON.stringify(G.parse(file(B({ "My Review": "SECRET1", "Private Notes": "SECRET2" })))).includes("SECRET"), false);

// ── BOM、Windows 換行、欄位內換行與引號、其他分隔字元 ──
const tricky = file(B({ "My Review": 'line 1\nline 2, "quoted"' }), B({ Title: "Persuasion" }));
eq("欄位內換行與引號不會切成兩本", G.parse(tricky).books.map((b) => b.title), ["Emma", "Persuasion"]);
eq("BOM + Windows 換行", G.parseBytes(bytes("\uFEFF" + tricky.replace(/\n/g, "\r\n"))).books.map((b) => [b.id, b.title]), [["1", "Emma"], ["1", "Persuasion"]]);
eq("檔尾沒有換行", G.parse(tricky.trimEnd()).books.length, 2);
eq("分號分隔(歐洲版試算表)", G.parse("Title;Author;Exclusive Shelf\nEmma;Jane Austen;read").books[0].author, "Jane Austen");
eq("Tab 分隔", G.parse("Title\tAuthor\tExclusive Shelf\nEmma\tJane Austen\tread").books[0].author, "Jane Austen");
const u16 = Buffer.from("\uFEFF" + file(B({ Title: "紅樓夢" })), "utf16le");
eq("UTF-16", G.parseBytes(u16).books[0].title, "紅樓夢");

// ── 空檔、只有標題列、不是 Goodreads、xlsx ──
const err = (p) => [p.ok, p.error, p.missing];
eq("空檔", err(G.parseBytes(new Uint8Array(0))), [false, "empty", []]);
eq("只有空白和 BOM", err(G.parse("\uFEFF \n\n")), [false, "empty", []]);
eq("只有標題列", err(G.parse(HEAD + "\n")), [false, "noRows", []]);
eq("只有標題列加一排空欄", err(G.parse(HEAD + "\n,,,,,\n")), [false, "noRows", []]);
eq("別種 CSV:說缺哪一欄", err(G.parse("Title,Authors\nEmma,Jane\n")), [false, "notGoodreads", ["Exclusive Shelf"]]);
eq("亂七八糟的文字", G.parse("<html><body>404</body></html>").error, "notGoodreads");
eq("二進位垃圾不會當掉", G.parseBytes(Uint8Array.from({ length: 5000 }, (_, i) => (i * 37 + 11) % 256)).ok, false);
eq("xlsx", G.parseBytes(Uint8Array.from([0x50, 0x4b, 3, 4, 0, 0])).error, "xlsx");

// ── 缺欄位 ──
const few = G.parse("Title,Exclusive Shelf\nEmma,read\n");
eq("缺欄位照跑並列出缺什麼", [few.ok, few.missing], [true, ["Author", "ISBN", "ISBN13", "Number of Pages", "Date Read", "Date Added", "Bookshelves", "Read Count"]]);
const fewR = C.check(few, TODAY);
eq("沒有那一欄就不報那一項", [fewR.noDate.length, fewR.noIsbn, fewR.problems], [0, 0, 1]);

// ── 亂碼 ──
const latin = Buffer.from(file(B({ Title: "Les Misérables" })), "latin1");
const lp = G.parseBytes(latin), lr = C.check(lp, TODAY);
eq("不是 UTF-8:仍讀得到書並指出", [lp.badBytes, lp.books.length, lr.garbled.length], [true, 1, 1]);
eq("Ã© 還原", G.unMojibake("Les MisÃ©rables"), "Les Misérables");
eq("中文被當西歐編碼讀過", G.unMojibake(new TextDecoder("windows-1252").decode(bytes("紅樓夢"))), "紅樓夢");
eq("正常的重音與中文不誤判", ["Les Misérables", "Señor Ñandú", "紅樓夢", "“Quoted” – dash", "Emma", "Ångström"].map(G.unMojibake), ["", "", "", "", "", ""]);
eq("連續問號", C.check(G.parse(file(B({ Title: "????" }), B({ Title: "What Is Man?" }))), TODAY).garbled.length, 1);

// ── ISBN ──
const isbn = (a, b) => { const r = G.isbnOf(a, b); return [r.state, r.isbn13, r.reason || ""]; };
eq("=\"…\" 是正常寫法", isbn('="0141439580"', '="9780141439587"'), ["ok", "9780141439587", ""]);
eq("空的 =\"\"", isbn('=""', '=""'), ["none", "", ""]);
eq("只有 ISBN-10", isbn("0141439580", ""), ["ok", "9780141439587", ""]);
eq("科學記號、另一欄正常", isbn("0141439580", "9.78014E+12"), ["fixable", "9780141439587", "sci"]);
eq("科學記號、小數逗號、沒得救", isbn("", "9,78014E+12"), ["broken", "", "sci"]);
eq("科學記號湊巧十位數也不當成 ISBN", isbn("", "9.7803167E+12")[0], "broken");
eq("開頭的 0 不見了", isbn("141439580", ""), ["fixable", "9780141439587", "zeros"]);
eq("檢查碼不對", isbn("", "9780141439588"), ["broken", "", "check"]);
eq("長度不對", isbn("", "97801414"), ["broken", "", "length"]);
eq("經過 CSV 解析後的 =\"…\"", G.parse('Title,ISBN,ISBN13,Exclusive Shelf\nEmma,="0141439580",="9780141439587",read\n').books[0].isbn, { state: "ok", isbn13: "9780141439587" });

// ── 日期 ──
const d = (s) => { const x = G.parseDate(s); return x && (x.bad ? "bad" : x.iso); };
eq("日期各種寫法", ["2026/02/14", "2026-2-4", "2/14/2026", "14/2/2026", "2/14/26", "2026/1/5 0:00", "Feb 14, 2026", "2019", "2019/03", ""].map(d),
  ["2026-02-14", "2026-02-04", "2026-02-14", "2026-02-14", "2026-02-14", "2026-01-05", "2026-02-14", "2019", "2019-03", null]);
eq("讀不懂的日期", ["2026/02/30", "2026/13/01", "2026/00/00", "46067", "foo 5", "yesterday", "0026/01/01"].map(d), Array(7).fill("bad"));

// ── 狀態與自訂書架 ──
eq("自訂專屬書架對應", ["did-not-finish", "DNF", "on-hold", "tbr", "棄讀", "wishlist"].map((s) => G.goodreadsStatus(s, false, false)), ["DNF", "DNF", "TBR", "TBR", "DNF", "Want to Read"]);
{ // 跟 app.js 同一份規則:抽出 app.js 的函式逐一比對
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8").replace(/\r\n/g, "\n");
  const grab = (n) => { const i = app.indexOf(`function ${n}(`); return vm.runInNewContext("(" + app.slice(i, app.indexOf("\n}\n", i) + 2) + ")"); };
  const fn = grab("goodreadsStatus"), csv = grab("parseCSVAll");
  let diff = 0, x = 7;
  for (let k = 0; k < 5000; k++) {   // 固定種子的亂數字串,專挑引號、逗號、換行
    let s = "";
    for (let j = 0; j < 24; j++) { x = (x * 48271) % 2147483647; s += '",\r\na ='[x % 7]; }
    if (JSON.stringify(csv(s)) !== JSON.stringify(G.parseCSVAll(s).rows)) diff++;
  }
  eq("CSV 解析跟 app.js 一致(5,000 組亂數字串)", diff, 0);
  const names = ["read", "to-read", "currently-reading", "did-not-finish", "didn't-finish", "didnt finish", "dnf-2024", "Gave Up", "quit", "unfinished", "on hold", "paused", "hiatus", "to-be-read", "暫停", "未讀完", "owned", "", "read-2024", "constructor"];
  const all = (f) => names.flatMap((s) => [[0, 0], [1, 0], [0, 1]].map(([a, b]) => f(s, !!a, !!b)));
  eq("goodreadsStatus 跟 app.js 一致", all(G.goodreadsStatus), all(fn));
}
const shelfR = C.check(G.parse(file(B({ "Exclusive Shelf": "did-not-finish", "Date Read": "" }), B({ "Exclusive Shelf": "constructor", "Date Read": "" }), B({ "Exclusive Shelf": "other", "Date Read": "" }), B({ "Exclusive Shelf": "Read" }))), TODAY);
eq("自訂書架計數(含奇怪的名字)", [shelfR.counts, shelfR.shelves.map((s) => s.name)], [{ read: 1, "currently-reading": 0, "to-read": 0, other: 3 }, ["constructor", "did-not-finish", "other"]]);

// ── 欄位錯位、引號沒關 ──
const bad = G.parse(file(B({})) + "2,Broken,Austen,x\n" + row(B({ Title: "Extra" })) + ",oops\n" + row(B({ Title: "" })) + "\n");
eq("錯位的列分開列、不進檢查", [bad.books.length, bad.badRows.map((x) => [x.row, x.text.slice(0, 6)])], [1, [[2, "Broken"], [3, "Extra"], [4, "1 Jane"]]]);
eq("引號沒關", [G.parse(file(B({})) + '3,"Never closed,Austen').unclosed, normal.unclosed], [true, false]);

// ── 閱讀挑戰檢查 ──
const yp = G.parse(file(
  B({ Title: "in" }), B({ Title: "no date, this year", "Date Read": "" }), B({ Title: "no date, old", "Date Read": "", "Date Added": "2020/01/01" }),
  B({ Title: "typo year", "Date Read": "2025/06/01", "Date Added": "2026/06/02" }), B({ Title: "december", "Date Read": "2025/12/31", "Date Added": "2024/01/01" }),
  B({ Title: "january", "Date Read": "2027/01/01", "Date Added": "2024/01/01" }), B({ Title: "old", "Date Read": "2020/05/05", "Date Added": "2020/05/05" }),
  B({ Title: "not read", "Exclusive Shelf": "to-read", "Date Read": "" }), B({ Title: "unreadable", "Date Read": "soon" })));
const y26 = C.checkYear(yp, 2026), yr = C.check(yp, TODAY);
eq("那一年的本數、沒日期的本數", [y26.inYear, y26.noDate, y26.noDateAdded], [1, 2, 1]);
eq("日期在別年但值得看", y26.near.map((b) => b.title).sort(), ["december", "january", "typo year"]);
eq("預設最近一年、不含未來", [yr.defaultYear, yr.years.map((x) => x.year)], [2026, [2026, 2025, 2024, 2020]]);
eq("沒日期:最近加入的在前", yr.noDate.map((b) => b.title), ["no date, this year", "no date, old"]);
eq("日期不對:未來與讀不懂", yr.badDates.map((x) => x.why), ["future", "unreadable"]);

// ── 範例檔 ──
eq("內建範例 = sample-export.csv", G.sampleText(), src("sample-export.csv"));
const sp = G.parse(G.sampleText()), sr = C.check(sp, TODAY);
eq("範例檔的 ISBN 除了刻意弄壞的 2 本都正確", sp.books.filter((b) => b.isbn.state === "ok").length + sr.isbn.length + sr.noIsbn, 25);
eq("範例檔的結果(說明頁照這組數字寫)", [sr.total, sr.counts, sr.problems, sr.noDate.length, sr.badDates.length, sr.isbn.length, sr.garbled.length, sr.reread.length, sr.noIsbn, C.checkYear(sp, 2026).inYear, C.checkYear(sp, 2026).near.length],
  [25, { read: 12, "currently-reading": 1, "to-read": 10, other: 2 }, 4, 2, 1, 2, 1, 1, 10, 6, 3]);

// ── 抽籤 ──
const pool = T.pool(sp.books);
eq("只留還沒讀的(含 on-hold、不含棄讀)", [pool.length, pool.some((b) => /Monte Cristo/.test(b.title)), pool.some((b) => /Moby/.test(b.title))], [11, true, false]);
const flt = (f) => { const r = T.filterBooks(pool, f, TODAY); return [r.books.length, r.noPages, r.noAdded]; };
eq("300 頁以下", flt({ max: 300 }), [4, 1, 0]);
eq("300 頁以下、含沒頁數", flt({ max: 300, unknown: true }), [5, 0, 0]);
eq("300 頁以下、放超過 1 年", flt({ max: 300, wait: "12" }), [3, 1, 0]);
eq("依書架", flt({ shelf: "science-fiction" }), [3, 0, 0]);
eq("放最久的 10 本", T.filterBooks(pool, { wait: "oldest" }, TODAY).books[0].title, "Walden");
eq("放最久在頁數篩選之後取", T.filterBooks(pool, { wait: "oldest", max: 200 }, TODAY).books.map((b) => b.pages), [144, 192, 128]);
eq("沒有加入日期", T.filterBooks([{ pages: 1, tags: [], dateAdded: null }], { wait: "6" }, TODAY).noAdded, 1);
eq("月底往前推", [T.monthsAgo("2026-08-31", 6), T.monthsAgo("2026-01-15", 12)], ["2026-02-28", "2025-01-15"]);
eq("放了多久", ["2024/09/23", "2024/09/24", "2026/12/23", "2030/01/01"].map((s) => T.waited({ dateAdded: G.parseDate(s) }, TODAY)), [{ y: 2, m: 3 }, { y: 2, m: 2 }, { y: 0, m: 0 }, null]);
eq("貼清單", T.parseList("- Emma\n* Emma\n1. Persuasion\r\n2) Walden\n\n1984\n2001: A Space Odyssey\n  Emma  ").map((b) => b.rawTitle), ["Emma", "Persuasion", "Walden", "1984", "2001: A Space Odyssey"]);
{
  const seen = new Set(), got = [];
  let restarted = 0;
  for (let i = 0; i < 11; i++) { const r = T.pickBooks(pool, 1, seen); got.push(r.books[0]); restarted += r.restarted; }
  eq("一輪內不重複、剛好抽完", [new Set(got).size, restarted], [11, 0]);
  eq("抽完重新一輪", T.pickBooks(pool, 1, seen).restarted, true);
  const s2 = new Set(); let dup = 0;
  for (let i = 0; i < 50; i++) dup += 3 - new Set(T.pickBooks(pool, 3, s2).books).size;
  eq("抽 3 本時彼此不重複(含跨輪)", dup, 0);
  eq("不足 3 本就全給", T.pickBooks(pool.slice(0, 2), 3, new Set()).books.length, 2);
  const n = Array(11).fill(0);
  for (let i = 0; i < 22000; i++) n[pool.indexOf(T.pickBooks(pool, 1, new Set()).books[0])]++;
  eq("機會平均(每本 2000 ± 250)", n.every((x) => Math.abs(x - 2000) < 250), true);
}

// ── 原始碼不碰危險入口 ──
for (const f of ["gr-core.js", "gr-check.js", "tbr.js"]) {
  const code = src(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  eq(f + " 沒有拼 HTML / 連網 / 儲存", code.match(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function|\bfetch\b|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\bimport\(|localStorage|sessionStorage|indexedDB|\.cookie|new Image/g), null);
}
{
  const names = [...(src("gr-core.js") + src("gr-check.js") + src("tbr.js") + src("tools.css")).matchAll(/\b(?:gt|is)-[a-z-]+/g)].map((m) => m[0]);
  eq("class / id 避開會被攔截的字", names.filter((n) => /ad-|-ad\b|\bads?\b|social|banner|sponsor/.test(n)), []);
  const vars = new Set([...fs.readFileSync(path.join(__dirname, "..", "pages.css"), "utf8").matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]));
  eq("樣式只用 pages.css 有的變數、沒有自訂色碼", [[...src("tools.css").matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]).filter((v) => !vars.has(v)), src("tools.css").match(/#[0-9a-f]{3,8}\b|rgb|hsl/gi)], [[], null]);
}

// ══ 假 DOM:跑完整流程 ══
function makePage(lang, tools, opts = {}) {
  const touched = [], events = [], made = [];
  class Node {
    constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.on = {}; this.parent = null; this.text = ""; made.push(this); }
    get firstChild() { return this.kids[0] || null; }
    appendChild(c) {
      if (c.tag === "#fragment") { c.kids.slice().forEach((k) => this.appendChild(k)); c.kids = []; return c; }
      if (c.parent) c.parent.removeChild(c);
      this.kids.push(c); c.parent = this; return c;
    }
    removeChild(c) { this.kids.splice(this.kids.indexOf(c), 1); c.parent = null; return c; }
    set textContent(v) { this.kids.forEach((k) => { k.parent = null; }); this.kids = []; this.text = String(v); }
    get textContent() { return this.text + this.kids.map((k) => k.textContent).join(""); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === "checked") this.checked = true; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(k, f) { (this.on[k] ||= []).push(f); }
    fire(k, e = {}) { (this.on[k] || []).forEach((f) => f({ preventDefault() {}, ...e })); }
    focus() {}
    get classList() { return { add: () => {}, remove: () => {} }; }
    get value() { return this.val !== undefined ? this.val : this.tag === "select" ? this.kids[0]?.attrs.value ?? "" : ""; }
    set value(v) { this.val = String(v); }
    all(f, out = []) { this.kids.forEach((k) => { if (f(k)) out.push(k); k.all(f, out); }); return out; }
  }
  for (const k of ["innerHTML", "outerHTML"]) Object.defineProperty(Node.prototype, k, { set() { throw new Error("不准用 " + k); }, get() { throw new Error("不准用 " + k); } });
  Node.prototype.insertAdjacentHTML = () => { throw new Error("不准用 insertAdjacentHTML"); };
  const mounts = tools.map((n) => { const m = new Node("div"); m.setAttribute("data-tool", n); return m; });
  const document = {
    documentElement: { lang }, readyState: "complete", addEventListener() {},
    createElement: (t) => new Node(t), createDocumentFragment: () => new Node("#fragment"),
    createTextNode: (s) => { const n = new Node("#text"); n.text = String(s); return n; },
    querySelectorAll: (q) => mounts.filter((m) => q === `[data-tool="${m.attrs["data-tool"]}"]`),
  };
  const window = { document };
  if (opts.cstat) window.cstat = opts.cstat(events);
  const ctx = { window, document, setTimeout, TextDecoder, TextEncoder, crypto, console, Promise };
  for (const k of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Image", "localStorage", "sessionStorage", "indexedDB", "navigator"])
    Object.defineProperty(ctx, k, { get() { touched.push(k); return undefined; } });
  vm.createContext(ctx);
  ["gr-core.js", "gr-check.js", "tbr.js"].forEach((f) => vm.runInContext(src(f), ctx, { filename: f }));
  const m = mounts[0], by = (f) => m.all(f), wait = () => new Promise((r) => setTimeout(r, 60));
  return {
    m, by, made, touched, events, wait,
    text: () => m.textContent,
    button: (s) => by((n) => n.tag === "button" && n.textContent === s)[0],
    status: () => by((n) => n.attrs.role === "status")[0].textContent,
    async load(name, content) {
      const input = by((n) => n.attrs.type === "file")[0], b = typeof content === "string" ? bytes(content) : content;
      input.files = [{ name, size: b.length, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }];
      input.fire("change"); await wait();
    },
  };
}
const spy = (events) => ({ track: (e) => events.push(e) });

(async () => {
  // 惡意書名 / 作者 / 書架名 / 檔名 / Book Id
  const X = '<img src=x onerror="alert(1)">', S = "<script>alert(2)</script>";
  const evil = file(
    B({ "Book Id": "javascript:alert(3)", Title: X, Author: S, "Date Read": "", Bookshelves: S + ", x", ISBN: "", ISBN13: X }),
    B({ "Book Id": '1" onclick="alert(4)', Title: "to-read " + X, Author: S, "Exclusive Shelf": "to-read", "Date Read": X, "Date Added": S, Bookshelves: X }),
    B({ "Exclusive Shelf": X, "Date Read": "" })) + X + "\n" + `9,${X.replace(/"/g, "")},too,short\n`;
  const SAFE_TAGS = /^(#text|#fragment|a|button|dd|details|div|dl|dt|fieldset|h3|h4|input|label|legend|li|option|p|section|select|span|summary|textarea|ul)$/;
  for (const [tool, lang] of [["gr-check", "en"], ["gr-check", "zh-Hant"], ["tbr", "en"], ["tbr", "zh-Hant"]]) {
    const p = makePage(lang, [tool], { cstat: spy });
    await p.load(X + ".csv", evil);
    if (tool === "tbr") p.by((n) => n.attrs.class === "btn btn-lg")[0].fire("click");
    const links = p.made.filter((n) => n.tag === "a").map((n) => n.attrs.href);
    eq(`注入測試 ${tool} ${lang}:原字串以文字出現`, p.text().includes(X), true);
    eq(`注入測試 ${tool} ${lang}:沒有多出標籤、on* 屬性或怪連結`, [
      p.made.filter((n) => !SAFE_TAGS.test(n.tag)).map((n) => n.tag),
      p.made.flatMap((n) => Object.keys(n.attrs)).filter((k) => /^on|^src|^style|^srcdoc/i.test(k)),
      links.filter((u) => !/^(https:\/\/www\.goodreads\.com\/book\/show\/\d+|\/|\/\?lang=en)$/.test(u))], [[], [], []]);
    eq(`注入測試 ${tool} ${lang}:沒碰網路和儲存`, p.touched, []);
  }

  // 健檢流程與計數
  let p = makePage("en", ["gr-check"], { cstat: spy });
  p.button("Try it with a sample file").fire("click"); await p.wait();
  eq("範例檔(英)", p.status(), "Checked 25 books in the sample file. 4 things to look at.");
  eq("範例檔不計數", p.events, []);
  await p.load("a.csv", file(B({})));
  eq("乾淨的檔(英、單數)", p.status(), "Checked 1 book in a.csv. These checks found nothing wrong.");
  eq("自己的檔計 1 次", p.events, ["tool_run"]);
  p.by((n) => n.tag === "a" && n.attrs.href === "/?lang=en")[0].fire("click");
  eq("點匯入計 tool_cta", p.events, ["tool_run", "tool_cta"]);
  await p.load("b.csv", "");
  eq("換成空檔:報錯、舊結果清掉、不計數", [p.status(), p.by((n) => n.tag === "section").length, p.events.length], ["This file is empty.", 0, 2]);

  p = makePage("zh-Hant", ["gr-check"]);
  p.button("用範例檔試試看").fire("click"); await p.wait();
  eq("範例檔(中)、沒有 cstat 也不報錯", p.status(), "檢查完「範例檔」，共 25 本書。有 4 項要看一下。");
  const many = file(...Array.from({ length: 23 }, (_, i) => B({ Title: "Book " + i, "Date Read": "" })));
  await p.load("m.csv", many);
  const rows = () => p.by((n) => n.tag === "li").length, before = rows();
  p.button("全部顯示（23）").fire("click");
  eq("長清單先 10 本、按了才全部", [before, rows()], [10, 23]);
  p = makePage("en", ["gr-check"], { cstat: () => ({}) });
  await p.load("a.csv", file(B({})));
  eq("cstat 沒有 track 也不報錯", /^Checked 1 book/.test(p.status()), true);

  // 抽籤流程
  p = makePage("en", ["tbr"], { cstat: spy });
  await p.load("lib.csv", G.sampleText());
  eq("抽籤:載入", p.status(), "11 books waiting to be read in lib.csv.");
  eq("載入還不算使用", p.events, []);
  p.button("Pick for me").fire("click"); p.button("Pick again").fire("click");
  eq("同一份清單只計 1 次、結果 1 本", [p.events, p.by((n) => n.attrs.class === "gt-card").length], [["tool_run"], 1]);
  p.by((n) => n.attrs.type === "radio")[0].checked = false; p.by((n) => n.attrs.type === "radio")[1].checked = true;
  p.button("Pick again").fire("click");
  eq("3 選 1:先 3 本", p.by((n) => n.attrs.class === "gt-card").length, 3);
  p.button("Read this one").fire("click");
  eq("3 選 1:選完剩 1 本", p.by((n) => n.attrs.class === "gt-card").length, 1);
  const max = p.by((n) => n.attrs.type === "number")[1]; max.value = "300"; max.fire("input");
  eq("篩選本數即時更新", p.by((n) => n.attrs.role === "status")[1].textContent, "4 of 11 books match. 1 book left out because the file has no page count.");
  max.value = "10"; max.fire("input"); p.button("Pick again").fire("click");
  eq("沒有符合", p.text().includes("No books match."), true);
  p.by((n) => n.tag === "textarea")[0].value = "Emma\nWalden"; p.button("Use this list").fire("click");
  eq("貼清單:沒有篩選欄", [p.status(), p.by((n) => n.attrs.type === "number").length], ["2 books in your list.", 0]);
  await p.load("done.csv", file(B({})));
  eq("沒有待讀書", p.status(), "There are no unread books in this file.");

  // 大檔
  const big = file(...Array.from({ length: 5000 }, (_, i) => B({ "Book Id": i + 1, Title: "Book " + i, "Exclusive Shelf": i % 3 ? "read" : "to-read", "Date Read": i % 6 ? "2026/03/04" : "", "My Review": 'A "review", with\nlines. '.repeat(40) })));
  const t0 = performance.now(), bp = G.parseBytes(bytes(big)), t1 = performance.now();
  C.check(bp, TODAY); C.checkYear(bp, 2026);
  const t2 = performance.now();
  console.log(`  5,000 本、${(big.length / 1e6).toFixed(1)} MB:解析 ${(t1 - t0).toFixed(0)} ms、檢查 ${(t2 - t1).toFixed(0)} ms`);
  eq("5,000 本都讀到、2 秒內", [bp.books.length, t2 - t0 < 2000], [5000, true]);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
