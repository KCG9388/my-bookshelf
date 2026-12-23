/* Goodreads 匯出檔健檢。掛載點:<div data-tool="gr-check"></div>。要先載入 gr-core.js。
 * 只診斷、不改檔。判定條件寫在 check()(純函式),畫面在 draw()。
 */
(function (root) {
  "use strict";
  var G = typeof module === "object" && module.exports ? require("./gr-core.js") : root.GRCore;
  if (!G) return;

  // ══ 判定(純函式)══

  function garbled(b) {
    var s = b.rawTitle + " " + b.author;
    if (/\uFFFD|\?{3,}/.test(s)) return { fix: "" };
    var t = G.unMojibake(b.rawTitle), a = G.unMojibake(b.author);
    return t || a ? { fix: (t || b.rawTitle) + (b.author ? " / " + (a || b.author) : "") } : null;
  }

  // 比今天晚(iso 可能只有年或月,就只比到那一段)
  function inFuture(d, today) { return d.iso > today.slice(0, d.iso.length); }

  function check(p, today) {
    var out = { total: p.books.length, counts: { read: 0, "currently-reading": 0, "to-read": 0, other: 0 },
      noDate: [], badDates: [], isbn: [], noIsbn: 0, garbled: [], reread: [], oddFormat: 0,
      shelves: [], tags: [], years: [], defaultYear: 0 };
    var shelves = new Map(), tags = new Map(), years = {}, thisYear = +today.slice(0, 4);
    var hasIsbn = p.has.isbn || p.has.isbn13;

    p.books.forEach(function (b) {
      var isRead = b.shelf === "read";
      if (/^(read|currently-reading|to-read)$/.test(b.shelf)) out.counts[b.shelf]++;
      else {
        out.counts.other++;
        var s = shelves.get(b.shelf);
        if (!s) shelves.set(b.shelf, s = { name: b.shelf, n: 0, status: {} });
        s.n++; s.status[b.status] = (s.status[b.status] || 0) + 1;
      }
      b.tags.forEach(function (t) { tags.set(t, (tags.get(t) || 0) + 1); });

      if (isRead && p.has.read && !b.dateRead) out.noDate.push(b);
      [["read", b.dateRead], ["added", b.dateAdded]].forEach(function (x) {
        var d = x[1];
        if (!d) return;
        if (d.bad || inFuture(d, today)) out.badDates.push({ book: b, field: x[0], raw: d.raw, why: d.bad ? "unreadable" : "future" });
        else if (!d.native) out.oddFormat++;
      });
      if (isRead) [b.dateRead, b.dateAdded].forEach(function (d, i) {
        if (!d || d.bad || d.year > thisYear) return;
        years[d.year] = (years[d.year] || 0) + (i === 0 ? 1 : 0);
      });

      if (b.isbn.state === "none") out.noIsbn += hasIsbn ? 1 : 0;
      else if (b.isbn.state !== "ok") out.isbn.push(b);
      var g = garbled(b);
      if (g) out.garbled.push({ book: b, fix: g.fix });
      if (b.readCount > 1) out.reread.push(b);
    });

    var byN = function (a, b) { return b.n - a.n || (a.name < b.name ? -1 : 1); };
    shelves.forEach(function (s) { out.shelves.push(s); });
    tags.forEach(function (n, name) { out.tags.push({ name: name, n: n }); });
    out.shelves.sort(byN); out.tags.sort(byN);
    out.years = Object.keys(years).map(Number).sort(function (a, b) { return b - a; })
      .map(function (y) { return { year: y, n: years[y] }; });
    out.defaultYear = out.years.length ? out.years[0].year : 0;
    // 沒日期的:最近加入的排前面(最可能是今年漏填的)
    out.noDate.sort(function (a, b) { return isoOf(b.dateAdded) < isoOf(a.dateAdded) ? -1 : isoOf(b.dateAdded) > isoOf(a.dateAdded) ? 1 : 0; });
    out.problems = ["noDate", "badDates", "isbn", "garbled"].filter(function (k) { return out[k].length; }).length +
      (p.badRows.length ? 1 : 0) + (p.unclosed ? 1 : 0) + (p.badBytes ? 1 : 0) + (p.missing.length ? 1 : 0);
    return out;
  }
  function isoOf(d) { return d && !d.bad ? d.iso : ""; }

  // 某一年:日期落在那年的本數、落在別年但值得看的書、沒日期的本數
  function checkYear(p, year) {
    var r = { inYear: 0, near: [], noDate: 0, noDateAdded: 0 };
    p.books.forEach(function (b) {
      if (b.shelf !== "read") return;
      var a = b.dateAdded && !b.dateAdded.bad ? b.dateAdded : null, d = b.dateRead;
      if (!d) { r.noDate++; if (a && a.year === year) r.noDateAdded++; return; }
      if (d.bad) return;
      if (d.year === year) { r.inYear++; return; }
      var edge = d.iso.slice(0, 7) === (year - 1) + "-12" || d.iso.slice(0, 7) === (year + 1) + "-01";
      if (edge || (a && a.year === year)) r.near.push(b);
    });
    r.near.sort(function (x, y) { return Math.abs(x.dateRead.year - year) - Math.abs(y.dateRead.year - year) || (x.dateRead.iso < y.dateRead.iso ? 1 : -1); });
    return r;
  }

  var api = { check: check, checkYear: checkYear };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.GRCheck = api;
  if (typeof document === "undefined") return;

  // ══ 畫面 ══

  function nb(n) { return n.toLocaleString("en-US") + (n === 1 ? " book" : " books"); }
  var STR = {
    en: {
      done: function (v) { return "Checked " + nb(v.n) + " in " + v.name + ". " + (v.k ? v.k + (v.k === 1 ? " thing" : " things") + " to look at." : "These checks found nothing wrong."); },
      read: "Read", current: "Currently reading", want: "Want to read", other: "Other shelves",
      books: function (v) { return nb(v.n); },
      all: function (v) { return "Show all " + v.n.toLocaleString("en-US"); },
      noDate: "Read, but no finish date",
      noDateText: "These are on your Read shelf with an empty Date Read. This is a common reason a book is missing from a Reading Challenge. Most recently added first.",
      added: "Added {d}", finished: "Finished {d}", noAdded: "No added date",
      badDates: "Dates that look wrong",
      badDatesText: "The date can't be read, or it is later than today.",
      f_read: "Date Read: {d}", f_added: "Date Added: {d}", unreadable: "can't be read", future: "in the future",
      isbn: "Damaged ISBNs",
      isbnText: "Usually this happens when the file was opened and saved in a spreadsheet. A fresh export from Goodreads should have the original numbers.",
      sci: "{r} was turned into scientific notation", zeros: "{r} lost its leading zeros", length: "{r} has the wrong length", check: "{r} fails the ISBN check digit",
      fix: "Should be {i}", nofix: "Can't be recovered from this file",
      garbled: "Garbled text",
      garbledText: "The letters in these titles or authors were damaged when the file was saved. Download the export again rather than fixing them by hand.",
      maybe: "Probably: {t}", lost: "The original text can't be recovered from this file",
      badBytes: "File encoding",
      badBytesText: "This file is not valid UTF-8, so accented letters and non-Latin titles may be damaged. This usually happens when a spreadsheet saves the file. Download the export from Goodreads again.",
      badRows: "Rows that don't line up",
      badRowsText: "These rows have no title, or too many or too few columns. They are left out of every other check.",
      row: "Row {r}",
      unclosed: "A quotation mark never closes",
      unclosedText: "The file ends in the middle of a quoted field, so it may be cut off or some books may have been swallowed. Download the export again.",
      missing: "Missing columns",
      missingText: "A full Goodreads export has these columns, and this file doesn't: {c}. Checks that need them were skipped.",
      year: "Reading Challenge check", yearPick: "Year", yearOpt: "{y} ({n})",
      inYear: function (v) { return (v.n === 1 ? "1 book on your Read shelf has" : v.n.toLocaleString("en-US") + " books on your Read shelf have") + " a finish date in " + v.y + ". Compare this with the number Goodreads shows for your challenge."; },
      near: "Dated in another year, but worth a look",
      nearText: "Either you added the book in {y} but the finish date is in a different year, or you finished it in the December before or the January after.",
      noNear: "No books dated just outside {y}.",
      yearNoDate: function (v) { return (v.n === 1 ? "1 more has" : v.n.toLocaleString("en-US") + " more have") + " no finish date at all; " + v.m.toLocaleString("en-US") + " of them " + (v.m === 1 ? "was" : "were") + " added in " + v.y + "."; },
      yearLimit: "The export holds one finish date per book and nothing about the challenge itself, so re-reads can't be checked here.",
      shelves: "Your own exclusive shelves",
      shelvesText: "Shelves you made to use instead of Read, Currently Reading or Want to Read. After the arrow is the status those books get if you import them into Concento.",
      Finished: "Finished", "Now Reading": "Now Reading", "Want to Read": "Want to Read", TBR: "TBR", DNF: "DNF",
      tags: "Other shelves used as tags", noName: "(no name)",
      reread: "Read more than once",
      rereadText: "The export only keeps one finish date for each of these.",
      times: "Read {n} times",
      notes: "Also worth knowing",
      noIsbn: function (v) { return nb(v.n) + (v.n === 1 ? " has" : " have") + " no ISBN. That is normal for many e-books and older editions."; },
      odd: function (v) { return (v.n === 1 ? "1 date is" : v.n.toLocaleString("en-US") + " dates are") + " not in Goodreads' own YYYY/MM/DD format, so the file was probably saved in a spreadsheet. A date like 3/4/2026 is read here as month/day/year."; }
    },
    zh: {
      done: function (v) { return "檢查完「" + v.name + "」，共 " + v.n.toLocaleString("en-US") + " 本書。" + (v.k ? "有 " + v.k + " 項要看一下。" : "這些檢查沒有發現問題。"); },
      read: "已讀", current: "正在讀", want: "想讀", other: "其他書架",
      books: function (v) { return v.n.toLocaleString("en-US") + " 本"; },
      all: function (v) { return "全部顯示（" + v.n.toLocaleString("en-US") + "）"; },
      noDate: "已讀，但沒有讀完日期",
      noDateText: "這些書在 Read 書架上，但 Date Read 是空的。閱讀挑戰少算書，這是常見的原因。最近加入的排前面。",
      added: "{d} 加入", finished: "{d} 讀完", noAdded: "沒有加入日期",
      badDates: "看起來不對的日期",
      badDatesText: "日期讀不懂，或比今天還晚。",
      f_read: "讀完日期：{d}", f_added: "加入日期：{d}", unreadable: "讀不懂", future: "在未來",
      isbn: "壞掉的 ISBN",
      isbnText: "通常是檔案用試算表打開又存過。回 Goodreads 重新匯出，應該就會是原本的號碼。",
      sci: "{r} 被改成科學記號", zeros: "{r} 開頭的 0 不見了", length: "{r} 長度不對", check: "{r} 檢查碼不對",
      fix: "應該是 {i}", nofix: "這個檔案裡找不回來",
      garbled: "變成亂碼的文字",
      garbledText: "這些書名或作者在存檔時壞掉了。建議重新匯出，不要手動一本一本改。",
      maybe: "原文可能是：{t}", lost: "這個檔案裡找不回原文",
      badBytes: "檔案編碼",
      badBytesText: "這個檔案不是正確的 UTF-8，中文和有重音符號的字可能已經壞掉。通常是試算表另存造成的。請回 Goodreads 重新匯出。",
      badRows: "欄位對不齊的列",
      badRowsText: "這些列沒有書名，或欄位太多、太少，其他檢查都沒有算進去。",
      row: "第 {r} 列",
      unclosed: "有引號沒有關",
      unclosedText: "檔案在引號中間就結束了，可能沒下載完整，或有些書被吃掉。請重新匯出。",
      missing: "缺少的欄位",
      missingText: "完整的 Goodreads 匯出檔會有這些欄位，這個檔案沒有：{c}。用到它們的檢查已跳過。",
      year: "閱讀挑戰檢查", yearPick: "年份", yearOpt: "{y} 年（{n} 本）",
      inYear: function (v) { return "Read 書架上，讀完日期在 " + v.y + " 年的有 " + v.n.toLocaleString("en-US") + " 本。可以跟 Goodreads 上閱讀挑戰的數字比一下。"; },
      near: "日期在別年，但值得看一下",
      nearText: "{y} 年加入、讀完日期卻在別年；或讀完日期在前一年 12 月、後一年 1 月。",
      noNear: "沒有日期剛好落在 {y} 年外面的書。",
      yearNoDate: function (v) { return "另外有 " + v.n.toLocaleString("en-US") + " 本完全沒有讀完日期，其中 " + v.m.toLocaleString("en-US") + " 本是 " + v.y + " 年加入的。"; },
      yearLimit: "匯出檔裡每本書只有一個讀完日期，也沒有閱讀挑戰本身的資料，所以這裡看不出重讀。",
      shelves: "自己建的專屬書架",
      shelvesText: "用來取代 Read、Currently Reading、Want to Read 的書架。箭頭後面是匯入 Concento 時會變成的狀態。",
      Finished: "已讀完", "Now Reading": "正在閱讀", "Want to Read": "想讀", TBR: "待讀", DNF: "棄讀",
      tags: "當作標籤用的其他書架", noName: "（沒有名稱）",
      reread: "讀過不只一次的書",
      rereadText: "匯出檔只會留下其中一個讀完日期。",
      times: "讀過 {n} 次",
      notes: "順便一提",
      noIsbn: function (v) { return "有 " + v.n.toLocaleString("en-US") + " 本沒有 ISBN。很多電子書和舊版本來就沒有，這是正常的。"; },
      odd: function (v) { return "有 " + v.n.toLocaleString("en-US") + " 個日期不是 Goodreads 原本的 YYYY/MM/DD 格式，檔案可能用試算表存過。像 3/4/2026 這種日期，這裡當成「月/日/年」讀。"; }
    }
  };
  var FIRST = 10;

  function draw(box) {
    var ui = G.ui, h = ui.h, t = ui.translator(STR);
    var out = h("div", { "class": "gt-out" });
    var load = ui.loader(t, show, function () { ui.clear(out); });
    box.appendChild(load.el); box.appendChild(load.status); box.appendChild(out);

    // 清單:先放 10 列,按鈕才放其餘
    function list(items, row) {
      var ul = h("ul", { "class": "gt-list" }), wrap = h("div", {}, ul);
      items.slice(0, FIRST).forEach(function (x) { ul.appendChild(row(x)); });
      if (items.length > FIRST) {
        var more = h("button", { type: "button", "class": "gt-link", text: t("all", { n: items.length }) });
        more.addEventListener("click", function () {
          var rest = document.createDocumentFragment();
          items.slice(FIRST).forEach(function (x) { rest.appendChild(row(x)); });
          var firstNew = rest.firstChild;
          ul.appendChild(rest);
          wrap.removeChild(more);
          firstNew.setAttribute("tabindex", "-1"); firstNew.focus();   // 按鈕消失後,鍵盤焦點接到新的第一列
        });
        wrap.appendChild(more);
      }
      return wrap;
    }
    function bookRow(b, lines) {
      return h.apply(null, ["li", { "class": "gt-row" },
        h("div", { "class": "gt-what" }, ui.bookTitle(b), b.author ? h("span", { "class": "gt-soft", text: b.author }) : null),
        h.apply(null, ["div", { "class": "gt-why" }].concat(lines.map(function (s) { return h("span", { text: s }); })))]);
    }
    function nameRow(name, right) {
      return h("li", { "class": "gt-row" }, h("span", { "class": "gt-what", text: name || t("noName") }), h("span", { "class": "gt-why", text: right }));
    }
    function sec(title, n, text) {
      var s = h("section", { "class": "gt-sec" },
        h("h3", {}, title, " ", n === null ? null : h("span", { "class": "gt-n", text: t("books", { n: n }) })),
        text ? h("p", { "class": "gt-text", text: text }) : null);
      for (var i = 3; i < arguments.length; i++) if (arguments[i]) s.appendChild(arguments[i]);
      out.appendChild(s);
      return s;
    }

    function show(p, src) {
      var r = check(p, G.toISO(new Date()));
      var c = r.counts;
      out.appendChild(h.apply(null, ["dl", { "class": "gt-stats" }].concat(
        [["read", c.read], ["current", c["currently-reading"]], ["want", c["to-read"]], ["other", c.other]].map(function (x) {
          return h("div", {}, h("dt", { text: t(x[0]) }), h("dd", { text: x[1].toLocaleString("en-US") }));
        }))));

      if (p.badBytes) sec(t("badBytes"), null, t("badBytesText"));
      if (p.unclosed) sec(t("unclosed"), null, t("unclosedText"));
      if (p.missing.length) sec(t("missing"), null, t("missingText", { c: p.missing.join(t("comma")) }));
      if (p.badRows.length) sec(t("badRows"), null, t("badRowsText"), list(p.badRows, function (x) { return nameRow(x.text, t("row", { r: x.row })); }));
      if (r.noDate.length) sec(t("noDate"), r.noDate.length, t("noDateText"), list(r.noDate, function (b) {
        return bookRow(b, [isoOf(b.dateAdded) ? t("added", { d: b.dateAdded.raw }) : t("noAdded")]);
      }));
      if (r.badDates.length) sec(t("badDates"), null, t("badDatesText"), list(r.badDates, function (x) {
        return bookRow(x.book, [t("f_" + x.field, { d: x.raw }), t(x.why)]);
      }));
      if (r.isbn.length) sec(t("isbn"), r.isbn.length, t("isbnText"), list(r.isbn, function (b) {
        return bookRow(b, [t(b.isbn.reason, { r: b.isbn.raw }), b.isbn.isbn13 ? t("fix", { i: b.isbn.isbn13 }) : t("nofix")]);
      }));
      if (r.garbled.length) sec(t("garbled"), r.garbled.length, t("garbledText"), list(r.garbled, function (x) {
        return bookRow(x.book, [x.fix ? t("maybe", { t: x.fix }) : t("lost")]);
      }));
      if (r.years.length && p.has.read) yearSec(p, r);
      if (r.shelves.length) sec(t("shelves"), null, t("shelvesText"), list(r.shelves, function (s) {
        var st = Object.keys(s.status).map(function (k) { return t(k); }).join(" / ");
        return nameRow(s.name, t("books", { n: s.n }) + " → " + st);
      }));
      if (r.tags.length) sec(t("tags"), null, "", list(r.tags, function (s) { return nameRow(s.name, t("books", { n: s.n })); }));
      if (r.reread.length) sec(t("reread"), r.reread.length, t("rereadText"), list(r.reread, function (b) { return bookRow(b, [t("times", { n: b.readCount })]); }));
      if (r.noIsbn || r.oddFormat) sec(t("notes"), null, "",
        r.noIsbn ? h("p", { "class": "gt-text", text: t("noIsbn", { n: r.noIsbn }) }) : null,
        r.oddFormat ? h("p", { "class": "gt-text", text: t("odd", { n: r.oddFormat }) }) : null);
      out.appendChild(ui.ctaLine(t));

      load.say(t("done", { n: r.total, name: src.name, k: r.problems }));
      if (!src.sample) ui.track("tool_run");
    }

    function yearSec(p, r) {
      var id = ui.newId("year"), body = h("div", { "aria-live": "polite" });
      var pick = h("select", { id: id, "class": "gt-field" });
      r.years.forEach(function (y) { pick.appendChild(h("option", { value: String(y.year), text: t("yearOpt", { y: y.year, n: y.n }) })); });
      pick.value = String(r.defaultYear);
      function fill() {
        var y = +pick.value, v = checkYear(p, y);
        ui.clear(body);
        body.appendChild(h("p", { "class": "gt-text", text: t("inYear", { n: v.inYear, y: y }) }));
        if (v.noDate) body.appendChild(h("p", { "class": "gt-text", text: t("yearNoDate", { n: v.noDate, m: v.noDateAdded, y: y }) }));
        if (v.near.length) {
          body.appendChild(h("h4", {}, t("near"), " ", h("span", { "class": "gt-n", text: t("books", { n: v.near.length }) })));
          body.appendChild(h("p", { "class": "gt-text", text: t("nearText", { y: y }) }));
          body.appendChild(list(v.near, function (b) {
            return bookRow(b, [t("finished", { d: b.dateRead.raw }), isoOf(b.dateAdded) ? t("added", { d: b.dateAdded.raw }) : t("noAdded")]);
          }));
        } else body.appendChild(h("p", { "class": "gt-text", text: t("noNear", { y: y }) }));
      }
      pick.addEventListener("change", fill);
      fill();
      sec(t("year"), null, "", h("p", { "class": "gt-pick" }, h("label", { "for": id, text: t("yearPick") }), pick), body,
        h("p", { "class": "gt-text gt-soft", text: t("yearLimit") }));
    }
  }

  G.ui.mount("gr-check", draw);
})(typeof window === "object" ? window : this);
