/* 讀 Goodreads 匯出檔的共用程式(window.GRCore)。健檢、抽籤、之後的兩份比對共用。
 * 解析與 goodreadsStatus 是從 app.js 複製出來的(拿掉跳視窗、登入、資料庫);app.js 改規則時這裡要跟著改。
 * 純前端:不發網路請求、不寫任何瀏覽器儲存。檔案來的文字一律用 textContent 輸出,不拼 HTML。
 */
(function (root) {
  "use strict";

  // ══ 解析(純函式,node 也能跑)══

  // 整檔逐字元解析;欄位可含換行與引號。unclosed = 讀到檔尾還在引號裡
  function parseCSVAll(text, delim) {
    delim = delim || ",";
    var rows = [], row = [], cur = "", inQ = false;
    function endRow() {
      row.push(cur); cur = "";
      if (row.length > 1 || row[0].trim()) rows.push(row);
      row = [];
    }
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inQ) {
        // 引號裡整段跳到下一個引號(長評論多的大檔差很多)
        var end = text.indexOf('"', i);
        if (end < 0) { cur += text.slice(i); break; }
        cur += text.slice(i, end);
        if (text[end + 1] === '"') { cur += '"'; i = end + 1; } else { inQ = false; i = end; }
      }
      else if (ch === '"') inQ = true;
      else if (ch === delim) { row.push(cur); cur = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        endRow();
      }
      else cur += ch;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return { rows: rows, unclosed: inQ };
  }

  function validISBN13(s) {
    if (!/^\d{13}$/.test(s)) return false;
    var sum = 0;
    for (var i = 0; i < 13; i++) sum += (+s[i]) * (i % 2 ? 3 : 1);
    return sum % 10 === 0;
  }
  function validISBN10(s) {
    if (!/^\d{9}[\dX]$/.test(s)) return false;
    var sum = 0;
    for (var i = 0; i < 10; i++) sum += (s[i] === "X" ? 10 : +s[i]) * (10 - i);
    return sum % 11 === 0;
  }
  function isbn10to13(s) {
    var core = "978" + s.slice(0, 9), sum = 0;
    for (var i = 0; i < 12; i++) sum += (+core[i]) * (i % 2 ? 3 : 1);
    return core + ((10 - sum % 10) % 10);
  }

  // 單一欄位的 ISBN:null = 空的;{isbn13} = 正常;{bad, fix, raw} = 壞掉(fix 可能是空字串)
  function readIsbn(raw, len) {
    var s = String(raw || "").replace(/^=/, "").replace(/"/g, "").trim();
    if (!s || /^0+$/.test(s)) return null;
    if (/^\d([.,]\d+)?E\+?\d+$/i.test(s)) return { bad: "sci", fix: "", raw: s };
    var d = s.replace(/[\s\-‐-―]/g, "").toUpperCase();
    if (validISBN13(d)) return { isbn13: d };
    if (validISBN10(d)) return { isbn13: isbn10to13(d) };
    if (len === 10 && /^\d{6,8}[\dX]$/.test(d)) {
      var p = ("0000" + d).slice(-10);
      if (validISBN10(p)) return { bad: "zeros", fix: isbn10to13(p), raw: s };
    }
    return { bad: /^(\d{13}|\d{9}[\dX])$/.test(d) ? "check" : "length", fix: "", raw: s };
  }
  // 兩欄合起來看。state: none | ok | fixable | broken
  function isbnOf(raw10, raw13) {
    var a = readIsbn(raw10, 10), b = readIsbn(raw13, 13);
    if (!a && !b) return { state: "none", isbn13: "" };
    var isbn13 = (b && b.isbn13) || (a && a.isbn13) || (a && a.fix) || (b && b.fix) || "";
    var bad = b && b.bad ? b : a && a.bad ? a : null;
    if (!bad) return { state: "ok", isbn13: isbn13 };
    return { state: isbn13 ? "fixable" : "broken", isbn13: isbn13, reason: bad.bad, raw: bad.raw };
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function toISO(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }

  // 日期:null = 空的;{raw, bad:true} = 讀不懂;{raw, iso, year, native}。
  // iso 可能只到年或月(2024、2024-03);native = 是 Goodreads 原本的 YYYY/MM/DD
  function parseDate(raw) {
    raw = String(raw || "").trim();
    if (!raw) return null;
    var s = raw.replace(/\s+\d{1,2}:\d{2}(:\d{2})?$/, ""), m, y, mo, d;
    if ((m = /^(\d{4})(?:[\/.\-](\d{1,2})(?:[\/.\-](\d{1,2}))?)?$/.exec(s))) {
      y = +m[1]; mo = m[2] ? +m[2] : 0; d = m[3] ? +m[3] : 0;
    } else if ((m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})$/.exec(s))) {
      y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; mo = +m[1]; d = +m[2];
      if (mo > 12 && d <= 12) { var x = mo; mo = d; d = x; }   // 13/02/2024 只可能是日/月
    } else if (/[a-z]{3}/i.test(s) && /\b(19|20)\d\d\b/.test(s) && !isNaN(new Date(s))) {
      var t = new Date(s);
      y = t.getFullYear(); mo = t.getMonth() + 1; d = t.getDate();
    } else return { raw: raw, bad: true };
    var ok = y >= 1900 && y <= 2999;
    if (ok && m && m[2] !== undefined) {
      ok = mo >= 1 && mo <= 12;
      if (ok && d === 0 && m[3] !== undefined) ok = false;
      if (ok && d) ok = d <= new Date(y, mo, 0).getDate();
    }
    if (!ok) return { raw: raw, bad: true };
    return { raw: raw, year: y, iso: y + (mo ? "-" + pad2(mo) : "") + (d ? "-" + pad2(d) : ""),
             native: /^\d{4}\/\d{2}\/\d{2}$/.test(raw) };
  }

  // 自訂的 Exclusive Shelf 照意思對應;跟 app.js 的 goodreadsStatus 一致
  function goodreadsStatus(shelf, hasReadDate, hasRating) {
    var s = String(shelf || "").trim().toLowerCase().replace(/[\s_]+/g, "-");
    if (s === "to-read") return "Want to Read";
    if (s === "currently-reading") return "Now Reading";
    if (s === "read") return "Finished";
    if (/(^|-)(dnf|did-?not-?finish(ed)?|didn-?t-finish|didn['’]t-finish|abandoned|gave-up|given-up|unfinished|not-finished|quit)(-|$)|棄讀|弃读|沒讀完|未讀完/.test(s)) return "DNF";
    if (/(^|-)(on-hold|paused?|on-pause|hiatus|set-aside|tbr|to-be-read)(-|$)|暫停|待讀/.test(s)) return "TBR";
    return hasReadDate || hasRating ? "Finished" : "Want to Read";
  }

  // UTF-8 被當成 Windows-1252 讀過(é → Ã©):能完整還原回去才算,回傳還原後的字;不是就回空字串
  var CP1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
  function unMojibake(s) {
    if (!/[^\x00-\x7f]/.test(s)) return "";
    var bytes = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i), k = c > 0x7f ? CP1252.indexOf(s[i]) : -1;
      if (k >= 0) c = 0x80 + k;
      if (c > 0xff) return "";
      bytes[i] = c;
    }
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (e) { return ""; }
  }

  // 位元組 → 文字。badBytes = 不是合法 UTF-8 / UTF-16;zip = 其實是 .xlsx
  function decode(buf) {
    var b = new Uint8Array(buf);
    if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4) return { zip: true, text: "" };
    var enc = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : "utf-8";
    try { return { text: new TextDecoder(enc, { fatal: true }).decode(b), badBytes: false }; }
    catch (e) { return { text: new TextDecoder(enc).decode(b), badBytes: true }; }
  }

  var CJK_RE = /[぀-ヿ㐀-䶿一-鿿]/;
  var COLUMNS = { id: "Book Id", title: "Title", author: "Author", addl: "Additional Authors", isbn: "ISBN",
    isbn13: "ISBN13", rating: "My Rating", publisher: "Publisher", pages: "Number of Pages", read: "Date Read",
    added: "Date Added", tags: "Bookshelves", shelf: "Exclusive Shelf", count: "Read Count" };
  var OPTIONAL = ["author", "isbn", "isbn13", "pages", "read", "added", "tags", "count"];   // 缺了會少做檢查的欄

  /* 匯出檔文字 → { ok, error, missing, books, badRows, unclosed, has }
   * error: empty | noRows | notGoodreads。評論與私人筆記的內容不放進結果。 */
  function parse(text) {
    text = String(text || "").replace(/^\uFEFF/, "");
    if (!text.trim()) return { ok: false, error: "empty", missing: [], books: [] };
    var line = text.split(/\r?\n|\r/, 1)[0], delim = ",";
    [";", "\t"].forEach(function (c) { if (line.split(c).length > line.split(delim).length) delim = c; });
    var csv = parseCSVAll(text, delim), rows = csv.rows;
    var headers = rows[0].map(function (h) { return h.trim().toLowerCase(); });
    var I = {}, has = {};
    Object.keys(COLUMNS).forEach(function (k) { I[k] = headers.indexOf(COLUMNS[k].toLowerCase()); has[k] = I[k] >= 0; });
    var names = function (ks) { return ks.filter(function (k) { return !has[k]; }).map(function (k) { return COLUMNS[k]; }); };
    var must = names(["title", "shelf"]);
    if (must.length) return { ok: false, error: "notGoodreads", missing: must, books: [] };

    var books = [], badRows = [];
    for (var r = 1; r < rows.length; r++) {
      var cells = rows[r];
      var get = function (k) { var i = I[k]; return i >= 0 && cells[i] != null ? cells[i].trim() : ""; };
      if (!cells.some(function (c) { return c.trim(); })) continue;
      var rawTitle = get("title").replace(/\s+/g, " ");
      if (!rawTitle || cells.length <= I.shelf || cells.slice(headers.length).some(function (c) { return c.trim(); })) {
        badRows.push({ row: r, text: (rawTitle || cells.join(" ").trim()).replace(/\s+/g, " ").slice(0, 80) });
        continue;
      }
      // 書名去掉「(系列名, #N)」和「(Traditional Chinese Edition)」尾巴
      var title = rawTitle.replace(/\s*\([^()]*#\d+[^()]*\)\s*$/, "")
        .replace(/\s*\((traditional|simplified) chinese edition\)\s*$/i, "").trim() || rawTitle;
      // 中文書的 Author 常是拼音,中文名在 Additional Authors(判斷條件同 app.js)
      var author = get("author").replace(/\s{2,}/g, " ");
      var cjk = get("addl").split(",").map(function (s) { return s.trim(); }).filter(function (s) { return CJK_RE.test(s); });
      if (!CJK_RE.test(author) && cjk.length && (CJK_RE.test(title) || CJK_RE.test(get("publisher"))) &&
          (cjk.length >= 2 || /[^\x00-\x7F]|\p{L}+-\p{L}+/u.test(author))) author = cjk[0];

      var shelf = get("shelf").replace(/\s+/g, " ").replace(/^(read|currently-reading|to-read)$/i, function (s) { return s.toLowerCase(); }), rating = parseInt(get("rating"), 10) || 0;
      var id = get("id");
      books.push({
        row: r, id: /^\d{1,12}$/.test(id) ? id : "",
        title: title, rawTitle: rawTitle, author: author,
        isbn: isbnOf(get("isbn"), get("isbn13")),
        shelf: shelf, status: goodreadsStatus(shelf, !!get("read"), rating > 0),
        tags: get("tags").split(",").map(function (s) { return s.trim(); }).filter(function (s) { return s && s !== shelf; }),
        rating: rating, pages: parseInt(get("pages").replace(/,/g, ""), 10) || 0,
        dateRead: parseDate(get("read")), dateAdded: parseDate(get("added")),
        readCount: parseInt(get("count"), 10) || 0
      });
    }
    if (!books.length && !badRows.length) return { ok: false, error: "noRows", missing: [], books: [] };
    return { ok: true, error: "", missing: names(OPTIONAL), books: books, badRows: badRows, unclosed: csv.unclosed, has: has };
  }

  // 位元組 → 解析結果(工具用這支)
  function parseBytes(buf) {
    var d = decode(buf);
    if (d.zip) return { ok: false, error: "xlsx", missing: [], books: [] };
    var p = parse(d.text);
    p.badBytes = !!d.badBytes;
    return p;
  }

  // ══ 範例檔(內容 = sample-export.csv,單元測試會比對)══
  /* sample:start */
  var SAMPLE = [
    "Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies",
    ",Pride and Prejudice,Jane Austen,\"Austen, Jane\",,=\"0141439513\",=\"9780141439518\",5,0.00,Penguin Classics,Paperback,480,,1813,2026/02/14,2025/12/28,\"favorites, classics\",,read,,,,2,0",
    ",Jane Eyre,Charlotte Brontë,\"Brontë, Charlotte\",,=\"0141441143\",=\"9780141441146\",4,0.00,Penguin Classics,Paperback,532,,1847,2026/04/03,2026/03/01,classics,,read,,,,1,0",
    ",Wuthering Heights,Emily Brontë,\"Brontë, Emily\",,=\"0141439556\",=\"9780141439556\",3,0.00,Penguin Classics,Paperback,416,,1847,,2026/05/11,gothic,,read,,,,1,0",
    ",Great Expectations,Charles Dickens,\"Dickens, Charles\",,=\"0141439564\",=\"9780141439563\",4,0.00,Penguin Classics,Paperback,544,,1861,,2023/08/19,classics,,read,,,,1,0",
    ",Frankenstein,Mary Shelley,\"Shelley, Mary\",,=\"0141439475\",=\"9780141439471\",5,0.00,Penguin Classics,Paperback,352,,1818,2025/12/30,2025/12/01,gothic,,read,\"Finished on the train.",
    "The letters at the start are easy to skip, but don't. \"\"Beware\"\" indeed.\",,,1,0",
    ",Dracula,Bram Stoker,\"Stoker, Bram\",,=\"014143984X\",=\"9780141439846\",4,0.00,Penguin Classics,Paperback,512,,1897,2025/10/31,2026/10/20,gothic,,read,,,,1,0",
    ",Emma,Jane Austen,\"Austen, Jane\",,141439580,9.78014E+12,4,0.00,Penguin Classics,Paperback,512,,1815,2026/06/21,2026/05/30,classics,,read,,,,1,0",
    ",The Picture of Dorian Gray,Oscar Wilde,\"Wilde, Oscar\",,=\"0141439572\",=\"9780141439570\",5,0.00,Penguin Classics,Paperback,304,,1890,2026/07/09,2026/07/01,gothic,,read,,,,1,0",
    ",Crime and Punishment,Fyodor Dostoevsky,\"Dostoevsky, Fyodor\",,,9.78014E+12,4,0.00,Penguin Classics,Paperback,720,,1866,2026/08/28,2026/07/15,classics,,read,,,,1,0",
    ",A Tale of Two Cities,Charles Dickens,\"Dickens, Charles\",,=\"0141439602\",=\"9780141439600\",3,0.00,Penguin Classics,Paperback,544,,1859,2062/03/14,2026/03/02,classics,,read,,,,1,0",
    ",Les MisÃ©rables,Victor Hugo,\"Hugo, Victor\",,=\"\",=\"\",5,0.00,,,1232,,1862,2024/09/01,2024/01/05,classics,,read,,,,1,0",
    ",老殘遊記,劉鶚,劉鶚,,=\"\",=\"\",4,0.00,,,320,,1907,2026/09/15,2026/09/01,,,read,,,,1,0",
    ",Middlemarch,George Eliot,\"Eliot, George\",,=\"0141439548\",=\"9780141439549\",0,0.00,Penguin Classics,Paperback,880,,1872,,2026/11/02,\"currently-reading, classics\",,currently-reading,,,,1,0",
    ",\"Moby-Dick; or, The Whale\",Herman Melville,\"Melville, Herman\",,=\"0142437247\",=\"9780142437247\",0,0.00,Penguin Classics,Paperback,720,,1851,,2022/06/10,did-not-finish,,did-not-finish,,,,0,0",
    ",The Count of Monte Cristo,Alexandre Dumas,\"Dumas, Alexandre\",,=\"\",=\"\",0,0.00,,,1276,,1846,,2020/07/04,on-hold,,on-hold,,,,0,0",
    ",Sense and Sensibility,Jane Austen,\"Austen, Jane\",,=\"0141439661\",=\"9780141439662\",0,0.00,Penguin Classics,Paperback,409,,1811,,2021/04/18,\"to-read, classics\",,to-read,,,,0,0",
    ",Persuasion,Jane Austen,\"Austen, Jane\",,=\"0141439688\",=\"9780141439686\",0,0.00,Penguin Classics,Paperback,249,,1817,,2024/11/30,\"to-read, classics\",,to-read,,,,0,0",
    ",Oliver Twist,Charles Dickens,\"Dickens, Charles\",,=\"0141439742\",=\"9780141439747\",0,0.00,Penguin Classics,Paperback,608,,1838,,2020/01/12,\"to-read, classics\",,to-read,,,,0,0",
    ",The Time Machine,H.G. Wells,\"Wells, H.G.\",,=\"\",=\"\",0,0.00,,,128,,1895,,2026/08/08,\"to-read, science-fiction\",,to-read,,,,0,0",
    ",The War of the Worlds,H.G. Wells,\"Wells, H.G.\",,=\"\",=\"\",0,0.00,,,192,,1898,,2023/05/27,\"to-read, science-fiction\",,to-read,,,,0,0",
    ",The Strange Case of Dr. Jekyll and Mr. Hyde,Robert Louis Stevenson,\"Stevenson, Robert Louis\",,=\"\",=\"\",0,0.00,,,144,,1886,,2022/10/05,\"to-read, gothic\",,to-read,,,,0,0",
    ",Walden,Henry David Thoreau,\"Thoreau, Henry David\",,=\"\",=\"\",0,0.00,,,352,,1854,,2019/09/09,to-read,,to-read,,,,0,0",
    ",The Turn of the Screw,Henry James,\"James, Henry\",,=\"\",=\"\",0,0.00,,,,,1898,,2025/10/13,\"to-read, gothic\",,to-read,,,,0,0",
    ",紅樓夢,曹雪芹,曹雪芹,,=\"\",=\"\",0,0.00,,,1200,,1791,,2021/02/11,to-read,,to-read,,,,0,0",
    ",Twenty Thousand Leagues Under the Sea,Jules Verne,\"Verne, Jules\",,=\"\",=\"\",0,0.00,,,448,,1870,,2025/03/22,\"to-read, science-fiction\",,to-read,,,,0,0"
  ];
  /* sample:end */

  // ══ 畫面共用(只在瀏覽器用)══

  var MAX_BYTES = 50 * 1024 * 1024;
  var STR = {
    en: {
      choose: "Choose your Goodreads CSV", another: "Choose another file", drop: "or drop the file here",
      local: "The file is read in your browser. It is not uploaded.",
      sample: "Try it with a sample file", sampleName: "the sample file", reading: "Reading the file…",
      empty: "This file is empty.",
      noRows: "This file has column names but no books.",
      xlsx: "This is an Excel workbook, not a CSV. Save it as CSV, or download the export from Goodreads again.",
      notGoodreads: "This doesn't look like a Goodreads export. Missing: {cols}.",
      tooBig: "This file is larger than 50 MB, which is too big for this page.",
      failed: "Your browser couldn't read this file. Please try choosing it again.",
      cta: "Import your books into Concento", ctaNote: "You'll choose the file again after signing in.", comma: ", "
    },
    zh: {
      choose: "選擇 Goodreads 的 CSV 檔", another: "換一個檔案", drop: "或把檔案拖到這裡",
      local: "檔案只在你的瀏覽器裡讀取，不會上傳。",
      sample: "用範例檔試試看", sampleName: "範例檔", reading: "正在讀取檔案…",
      empty: "這個檔案是空的。",
      noRows: "這個檔案只有欄位名稱，沒有任何一本書。",
      xlsx: "這是 Excel 活頁簿，不是 CSV。請另存成 CSV，或回 Goodreads 重新匯出。",
      notGoodreads: "這看起來不是 Goodreads 的匯出檔，缺少欄位：{cols}。",
      tooBig: "檔案超過 50 MB，這個頁面處理不了。",
      failed: "瀏覽器讀不到這個檔案，請再選一次。",
      cta: "把書匯入 Concento", ctaNote: "登入後需要再選一次檔案。", comma: "、"
    }
  };

  function lang() { return /^zh/i.test(document.documentElement.lang || "") ? "zh" : "en"; }
  // 取字並代入 {名稱};值是函式就呼叫(英文單複數)
  function translator(own) {
    var L = lang();
    return function (key, vars) {
      var s = own[L][key] !== undefined ? own[L][key] : STR[L][key];
      if (typeof s === "function") return s(vars || {});
      return s.replace(/\{(\w+)\}/g, function (_, k) { return vars[k]; });
    };
  }

  // 建元素。文字一律走 textContent / createTextNode;屬性名不收 on 開頭
  function h(tag, props) {
    var e = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === "text") e.textContent = v;
      else if (/^on/i.test(k)) throw new Error("no inline handlers");
      else e.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return e;
  }
  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }

  function track(ev) { try { if (window.cstat && window.cstat.track) window.cstat.track(ev); } catch (e) {} }

  // 書名(有 Book Id 就連到 Goodreads;id 在 parse 已驗過只有數字)
  function bookTitle(b) {
    if (!b.id) return h("span", { "class": "gt-title", text: b.rawTitle });
    return h("a", { "class": "gt-title", href: "https://www.goodreads.com/book/show/" + b.id,
      target: "_blank", rel: "noopener noreferrer nofollow", text: b.rawTitle });
  }

  function ctaLine(t) {
    var a = h("a", { href: lang() === "zh" ? "/" : "/?lang=en", text: t("cta") });
    a.addEventListener("click", function () { track("tool_cta"); });
    return h("p", { "class": "gt-foot" }, a, " ", h("span", { "class": "gt-soft", text: t("ctaNote") }));
  }

  var uid = 0;
  function newId(name) { return "gt-" + name + "-" + (++uid); }

  /* 選檔區 + 狀態列。cb(parsed, {name, sample}) 只在讀得懂時呼叫;onReset 在開始讀新檔時呼叫 */
  function loader(t, cb, onReset) {
    var id = newId("file"), noteId = newId("note"), turn = 0;
    var input = h("input", { type: "file", id: id, "class": "gt-file", accept: ".csv,.txt,text/csv", "aria-describedby": noteId });
    var label = h("label", { "for": id, "class": "btn", text: t("choose") });
    var sample = h("button", { type: "button", "class": "gt-link", text: t("sample") });
    var drop = h("div", { "class": "gt-drop" }, input, label,
      h("span", { "class": "gt-soft gt-drop-hint", text: t("drop") }),
      h("p", { id: noteId, "class": "gt-soft", text: t("local") }), sample);
    var status = h("p", { "class": "gt-status", role: "status", "aria-live": "polite" });

    function say(text, bad) {
      status.textContent = text;
      status.setAttribute("class", "gt-status" + (bad ? " is-bad" : ""));
    }
    function start(name, isSample, getBytes) {
      var mine = ++turn;
      onReset();
      say(t("reading"));
      // 先讓「正在讀取」畫出來再解析
      return new Promise(function (r) { setTimeout(r, 20); }).then(getBytes).then(function (buf) {
        if (mine !== turn) return;
        var p = parseBytes(buf);
        if (!p.ok) { say(t(p.error, { cols: p.missing.join(t("comma")) }), true); return; }
        label.textContent = t("another");
        cb(p, { name: name, sample: isSample });
      }).catch(function () { if (mine === turn) say(t("failed"), true); });
    }
    function take(file) {
      if (!file) return;
      if (file.size > MAX_BYTES) { turn++; onReset(); say(t("tooBig"), true); return; }
      start(file.name, false, function () { return file.arrayBuffer(); });
    }
    input.addEventListener("change", function () {
      var f = input.files[0];
      take(f);
      input.value = "";   // 同一個檔改過再選一次也要觸發
    });
    sample.addEventListener("click", function () {
      start(t("sampleName"), true, function () { return new TextEncoder().encode(SAMPLE.join("\n") + "\n"); });
    });
    drop.addEventListener("dragover", function (e) { e.preventDefault(); drop.classList.add("is-over"); });
    drop.addEventListener("dragleave", function () { drop.classList.remove("is-over"); });
    drop.addEventListener("drop", function (e) {
      e.preventDefault(); drop.classList.remove("is-over");
      take(e.dataTransfer.files[0]);
    });
    return { el: drop, status: status, say: say, cancel: function () { turn++; } };
  }

  // 找到所有掛載點並畫一次;不管程式檔用哪種方式載入都能啟動
  function mount(name, draw) {
    function run() {
      Array.prototype.forEach.call(document.querySelectorAll('[data-tool="' + name + '"]'), function (el) {
        if (el.getAttribute("data-ready")) return;
        el.setAttribute("data-ready", "1");
        el.classList.add("gt");
        draw(el);
      });
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
    else run();
  }

  var api = {
    parseCSVAll: parseCSVAll, parse: parse, parseBytes: parseBytes, decode: decode, parseDate: parseDate,
    isbnOf: isbnOf, validISBN13: validISBN13, goodreadsStatus: goodreadsStatus, unMojibake: unMojibake, toISO: toISO,
    sampleText: function () { return SAMPLE.join("\n") + "\n"; },
    ui: { h: h, clear: clear, translator: translator, track: track, bookTitle: bookTitle, ctaLine: ctaLine,
          loader: loader, newId: newId, mount: mount }
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.GRCore = api;
})(typeof window === "object" ? window : this);
