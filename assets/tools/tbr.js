/* 待讀書抽籤。掛載點:<div data-tool="tbr"></div>。要先載入 gr-core.js。
 * 篩選與抽籤是純函式,畫面在 draw()。每本機會相同;抽過的不重複,直到符合的書都出現過一輪。
 */
(function (root) {
  "use strict";
  var G = typeof module === "object" && module.exports ? require("./gr-core.js") : root.GRCore;
  if (!G) return;

  // ══ 判定(純函式)══

  // 還沒讀的書:to-read,加上意思是還沒讀的自訂專屬書架
  function pool(books) { return books.filter(function (b) { return b.status === "Want to Read" || b.status === "TBR"; }); }

  // 貼上的清單:一行一本,去掉行首項目符號、空行、重複行
  function parseList(text) {
    var seen = new Set(), out = [];
    String(text || "").split(/\r\n|\r|\n/).forEach(function (line) {
      var s = line.replace(/^\s*(?:[-*•‧・]\s+|\d{1,4}[.)、]\s+)/, "").replace(/\s+/g, " ").trim();
      if (!s || seen.has(s)) return;
      seen.add(s);
      out.push({ id: "", rawTitle: s, author: "", pages: 0, dateAdded: null, shelf: "", tags: [] });
    });
    return out;
  }

  // today 往前 n 個月(月底對齊到該月最後一天)
  function monthsAgo(today, n) {
    var y = +today.slice(0, 4), m = +today.slice(5, 7) - 1 - n, d = +today.slice(8, 10);
    var last = new Date(y, m + 1, 0).getDate();
    return G.toISO(new Date(y, m, Math.min(d, last)));
  }
  function addedISO(b) { return b.dateAdded && !b.dateAdded.bad ? b.dateAdded.iso : ""; }

  /* f = { min, max, unknown, wait, shelf };wait = "" | 月數字串 | "oldest"
   * 回傳 { books, noPages, noAdded }:後兩個是因為檔案沒寫頁數 / 加入日期而排除的本數 */
  function filterBooks(books, f, today) {
    var r = { books: [], noPages: 0, noAdded: 0 };
    var limit = f.wait && f.wait !== "oldest" ? monthsAgo(today, +f.wait) : "";
    books.forEach(function (b) {
      if (f.shelf && b.shelf !== f.shelf && b.tags.indexOf(f.shelf) < 0) return;
      if (f.min || f.max) {
        if (!b.pages) { if (!f.unknown) { r.noPages++; return; } }
        else if ((f.min && b.pages < f.min) || (f.max && b.pages > f.max)) return;
      }
      if (f.wait && !addedISO(b)) { r.noAdded++; return; }
      if (limit && addedISO(b) > limit) return;
      r.books.push(b);
    });
    if (f.wait === "oldest") r.books = r.books.slice().sort(function (a, b) { return addedISO(a) < addedISO(b) ? -1 : addedISO(a) > addedISO(b) ? 1 : 0; }).slice(0, 10);
    return r;
  }

  // 0 ~ n-1 的均勻亂數(丟掉會造成偏差的尾段)
  function randomInt(n) {
    var max = Math.floor(4294967296 / n) * n, a = new Uint32Array(1);
    do { crypto.getRandomValues(a); } while (a[0] >= max);
    return a[0] % n;
  }
  // 從 books 抽 n 本;seen 是這一輪出現過的書。restarted = 剩下的不夠,重新開始一輪
  function pickBooks(books, n, seen, rnd) {
    rnd = rnd || randomInt;
    n = Math.min(n, books.length);
    var left = books.filter(function (b) { return !seen.has(b); }), got = [], restarted = false;
    while (got.length < n) {
      if (!left.length) {
        restarted = true; seen.clear();
        got.forEach(function (b) { seen.add(b); });
        left = books.filter(function (b) { return !seen.has(b); });
      }
      var b = left.splice(rnd(left.length), 1)[0];
      got.push(b); seen.add(b);
    }
    return { books: got, restarted: restarted };
  }

  // 放了多久:{ y, m };不到一個月是 0、0
  function waited(b, today) {
    var a = addedISO(b);
    if (!a || a > today.slice(0, a.length)) return null;
    a = (a + "-01-01").slice(0, 10);
    var n = (+today.slice(0, 4) - +a.slice(0, 4)) * 12 + +today.slice(5, 7) - +a.slice(5, 7) - (today.slice(8) < a.slice(8) ? 1 : 0);
    n = Math.max(0, n);
    return { y: Math.floor(n / 12), m: n % 12 };
  }

  var api = { pool: pool, parseList: parseList, monthsAgo: monthsAgo, filterBooks: filterBooks, pickBooks: pickBooks, randomInt: randomInt, waited: waited };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.GRTbr = api;
  if (typeof document === "undefined") return;

  // ══ 畫面 ══

  function num(n) { return n.toLocaleString("en-US"); }
  function nb(n) { return num(n) + (n === 1 ? " book" : " books"); }
  function unit(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }
  var STR = {
    en: {
      loaded: function (v) { return nb(v.n) + " waiting to be read in " + v.name + "."; },
      pasted: function (v) { return nb(v.n) + " in your list."; },
      none: "There are no unread books in this file.",
      noFile: "No file? Paste a list instead", listLabel: "One book per line", useList: "Use this list", listEmpty: "The list is empty. Type or paste at least one book.",
      narrow: "Narrow it down (optional)", min: "Pages, at least", max: "Pages, at most",
      unknown: "Include books with no page count",
      wait: "On your list for", any: "Any length of time", w6: "Over 6 months", w12: "Over 1 year", w24: "Over 2 years", w36: "Over 3 years", w60: "Over 5 years", oldest: "Only the 10 that have waited longest",
      shelf: "Shelf", anyShelf: "Any shelf",
      match: function (v) {
        return num(v.m) + " of " + nb(v.n) + (v.m === 1 ? " matches." : " match.") +
          (v.p ? " " + nb(v.p) + " left out because the file has no page count." : "") +
          (v.a ? " " + nb(v.a) + " left out because the file has no added date." : "");
      },
      how: "How many", one: "1 book", three: "3 to choose from", pick: "Pick for me", again: "Pick again",
      noMatch: "No books match. Try loosening a filter.", restarted: "You've seen every book that matches, so this starts a new round.",
      take: "Read this one", taken: "Your next book:",
      pages: function (v) { return num(v.n) + (v.n === 1 ? " page" : " pages"); }, noPages: "Page count not in the file",
      waited: function (v) { return "On your list for " + (v.y || v.m ? [v.y ? unit(v.y, "year") : "", v.m ? unit(v.m, "month") : ""].filter(Boolean).join(" ") : "less than a month"); }
    },
    zh: {
      loaded: function (v) { return v.name + "裡有 " + num(v.n) + " 本還沒讀的書。"; },
      pasted: function (v) { return "清單裡有 " + num(v.n) + " 本書。"; },
      none: "這個檔案裡沒有還沒讀的書。",
      noFile: "沒有檔案？直接貼清單", listLabel: "一行一本書", useList: "用這份清單", listEmpty: "清單是空的，請至少輸入一本書。",
      narrow: "縮小範圍（可不填）", min: "最少幾頁", max: "最多幾頁",
      unknown: "包含沒有頁數的書",
      wait: "放了多久", any: "不限", w6: "超過 6 個月", w12: "超過 1 年", w24: "超過 2 年", w36: "超過 3 年", w60: "超過 5 年", oldest: "只從放最久的 10 本抽",
      shelf: "書架", anyShelf: "不限",
      match: function (v) {
        return num(v.n) + " 本裡有 " + num(v.m) + " 本符合。" +
          (v.p ? "有 " + num(v.p) + " 本因為檔案沒寫頁數而排除。" : "") +
          (v.a ? "有 " + num(v.a) + " 本因為檔案沒寫加入日期而排除。" : "");
      },
      how: "抽幾本", one: "1 本", three: "3 本，再自己選", pick: "幫我抽", again: "再抽一次",
      noMatch: "沒有符合的書，請放寬條件。", restarted: "符合的書都出現過了，重新開始一輪。",
      take: "就讀這本", taken: "下一本就讀：",
      pages: function (v) { return num(v.n) + " 頁"; }, noPages: "檔案沒寫頁數",
      waited: function (v) { return "在清單上放了" + (v.y || v.m ? (v.y ? " " + v.y + " 年" : "") + (v.m ? " " + v.m + " 個月" : "") : "不到一個月"); }
    }
  };

  function draw(box) {
    var ui = G.ui, h = ui.h, t = ui.translator(STR);
    var panel = h("div", { "class": "gt-out" });
    var load = ui.loader(t, function (p, src) {
      var books = pool(p.books);
      if (!books.length) { load.say(t("none"), true); return; }
      load.say(t("loaded", { n: books.length, name: src.name }));
      open(books, { file: true, sample: src.sample });
    }, function () { ui.clear(panel); });

    // 貼清單
    var listId = ui.newId("list"), area = h("textarea", { id: listId, "class": "gt-field", rows: "6" });
    var use = h("button", { type: "button", "class": "btn gt-second", text: t("useList") });
    use.addEventListener("click", function () {
      load.cancel(); ui.clear(panel);
      var books = parseList(area.value);
      if (!books.length) { load.say(t("listEmpty"), true); area.focus(); return; }
      load.say(t("pasted", { n: books.length }));
      open(books, { file: false, sample: false });
    });
    box.appendChild(load.el);
    box.appendChild(h("details", { "class": "gt-paste" }, h("summary", { text: t("noFile") }),
      h("label", { "for": listId, text: t("listLabel") }), area, use));
    box.appendChild(load.status); box.appendChild(panel);

    function field(label, ctl, id) { return h("div", { "class": "gt-cell" }, h("label", { "for": id, text: label }), ctl); }

    function open(books, src) {
      var today = G.toISO(new Date()), seen = new Set(), counted = src.sample, match = null;
      var read = function () { return { books: books, noPages: 0, noAdded: 0 }; };

      if (src.file) {
        var ids = { min: ui.newId("min"), max: ui.newId("max"), unk: ui.newId("unknown"), wait: ui.newId("wait"), shelf: ui.newId("shelf") };
        var min = h("input", { id: ids.min, "class": "gt-field", type: "number", min: "0", step: "1", inputmode: "numeric" });
        var max = h("input", { id: ids.max, "class": "gt-field", type: "number", min: "0", step: "1", inputmode: "numeric" });
        var unk = h("input", { id: ids.unk, type: "checkbox" });
        var wait = h("select", { id: ids.wait, "class": "gt-field" });
        [["", "any"], ["6", "w6"], ["12", "w12"], ["24", "w24"], ["36", "w36"], ["60", "w60"], ["oldest", "oldest"]]
          .forEach(function (x) { wait.appendChild(h("option", { value: x[0], text: t(x[1]) })); });
        var names = new Map();
        books.forEach(function (b) { [b.shelf].concat(b.tags).forEach(function (s) { if (s) names.set(s, (names.get(s) || 0) + 1); }); });
        var shelf = h("select", { id: ids.shelf, "class": "gt-field" }, h("option", { value: "", text: t("anyShelf") }));
        Array.from(names.keys()).sort().forEach(function (s) { shelf.appendChild(h("option", { value: s, text: s + " (" + names.get(s) + ")" })); });
        read = function () {
          return filterBooks(books, { min: parseInt(min.value, 10) || 0, max: parseInt(max.value, 10) || 0,
            unknown: unk.checked, wait: wait.value, shelf: shelf.value }, today);
        };
        panel.appendChild(h("fieldset", { "class": "gt-set" }, h("legend", { text: t("narrow") }),
          h("div", { "class": "gt-grid" }, field(t("min"), min, ids.min), field(t("max"), max, ids.max),
            field(t("wait"), wait, ids.wait), field(t("shelf"), shelf, ids.shelf)),
          h("p", { "class": "gt-opt" }, unk, h("label", { "for": ids.unk, text: t("unknown") }))));
        [min, max].forEach(function (e) { e.addEventListener("input", refresh); });
        [unk, wait, shelf].forEach(function (e) { e.addEventListener("change", refresh); });
      }

      var count = h("p", { "class": "gt-text", role: "status", "aria-live": "polite" });
      var name = ui.newId("how"), one = h("input", { type: "radio", name: name, id: name + "-1", checked: true }),
          three = h("input", { type: "radio", name: name, id: name + "-3" });
      var go = h("button", { type: "button", "class": "btn btn-lg", text: t("pick") });
      var result = h("div", { "class": "gt-result", "aria-live": "polite" });
      if (src.file) panel.appendChild(count);
      panel.appendChild(h("fieldset", { "class": "gt-set" }, h("legend", { text: t("how") }),
        h("p", { "class": "gt-opt" }, one, h("label", { "for": name + "-1", text: t("one") })),
        h("p", { "class": "gt-opt" }, three, h("label", { "for": name + "-3", text: t("three") }))));
      panel.appendChild(go); panel.appendChild(result);
      if (src.file) panel.appendChild(ui.ctaLine(t));

      function refresh() {
        match = read(); seen.clear();
        count.textContent = t("match", { m: match.books.length, n: books.length, p: match.noPages, a: match.noAdded });
      }
      function card(b, many) {
        var w = waited(b, today), facts = [];
        if (src.file) facts.push(b.pages ? t("pages", { n: b.pages }) : t("noPages"));
        if (w) facts.push(t("waited", w));
        var c = h("li", { "class": "gt-card" }, ui.bookTitle(b), b.author ? h("span", { "class": "gt-by", text: b.author }) : null);
        facts.forEach(function (s) { c.appendChild(h("span", { "class": "gt-soft", text: s })); });
        if (many) {
          var take = h("button", { type: "button", "class": "btn gt-second", text: t("take") });
          take.addEventListener("click", function () {
            ui.clear(result);
            result.appendChild(h("p", { "class": "gt-text", text: t("taken") }));
            result.appendChild(h("ul", { "class": "gt-cards" }, card(b, false)));
            go.focus();
          });
          c.appendChild(take);
        }
        return c;
      }
      go.addEventListener("click", function () {
        ui.clear(result);
        if (!match.books.length) { result.appendChild(h("p", { "class": "gt-text", text: t("noMatch") })); return; }
        var got = pickBooks(match.books, three.checked ? 3 : 1, seen), many = got.books.length > 1;
        if (got.restarted) result.appendChild(h("p", { "class": "gt-text", text: t("restarted") }));
        result.appendChild(h.apply(null, ["ul", { "class": "gt-cards" + (many ? " is-many" : "") }].concat(got.books.map(function (b) { return card(b, many); }))));
        go.textContent = t("again");
        if (!counted) { counted = true; ui.track("tool_run"); }
      });
      refresh();
    }
  }

  G.ui.mount("tbr", draw);
})(typeof window === "object" ? window : this);
