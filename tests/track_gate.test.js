// 跑法:node tests/track_gate.test.js
// ① 靜態頁分類瀏覽 / 工具事件 / 不追蹤開關 / 名單跟 firestore.rules 一致(檔尾)
// ② track.js: cmp_done 每個瀏覽器只算一次;再比一次 / 做事 → cmp_back_act 只算一次,且只在第 1~14 天
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(process.argv[2] || require("path").join(__dirname, "..", "track.js"), "utf8");
function browser(o = {}) {
  const store = { ...(o.store || {}) }, sent = [], bodies = [], ready = [];
  const mkBody = () => ({ getAttribute: k => (k === "data-pv" && o.pv !== undefined ? o.pv : null) });
  let now = Date.UTC(2027, 0, 10, 3);
  const ctx = {
    location: { hostname: o.host || "concento.io", search: o.search || "" }, navigator: o.nav || {},
    document: { referrer: "", body: o.head ? null : mkBody(), addEventListener: (t, f) => { if (t === "DOMContentLoaded") ready.push(f); } },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    fetch: (u, o) => { bodies.push(o.body); sent.push(JSON.parse(o.body).writes[0].transform.document.split("_").slice(1).join("_")); return Promise.resolve(); },
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } },
    JSON, Math, URL, decodeURIComponent,
  };
  ctx.window = ctx;
  vm.createContext(ctx); vm.runInContext(src, ctx);
  return { c: ctx.cstat, sent, bodies, store, domReady: () => { ctx.document.body = mkBody(); ready.forEach(f => f()); }, days: n => { now += n * 86400000; }, n: ev => sent.filter(x => x === ev).length };
}
let b = browser();
b.c.cmpDone(); b.c.cmpDone(); b.c.cmpDone();                 // 同一天比三次
assert.equal(b.n("cmp_done"), 1, "same-day repeats");
assert.equal(b.n("cmp_back_act"), 0, "same day is not a return");
b.days(3); b.c.cmpDone();                                    // 第 3 天再比一次 = 回來
assert.equal(b.n("cmp_done"), 1); assert.equal(b.n("cmp_back_act"), 1);
b.days(1); b.c.action(); b.c.cmpDone();                      // 之後不再重複算
assert.equal(b.n("cmp_back_act"), 1);

b = browser(); b.c.cmpDone(); b.days(15); b.c.cmpDone(); b.c.action();   // 第 15 天才回來:不算
assert.equal(b.n("cmp_done"), 1); assert.equal(b.n("cmp_back_act"), 0);

b = browser(); b.c.cmpDone(); b.days(14); b.c.action();                  // 第 14 天加書:算
assert.equal(b.n("cmp_back_act"), 1);

b = browser(); b.c.action(); b.c.action();                                 // 沒比過的人做事:不算 cmp_back_act
assert.equal(b.n("cmp_back_act"), 0);

b = browser(); b.c.cmpDone("p1"); b.days(2); b.c.cmpDone("p1");            // 隔天重看同一份結果:不算回訪
assert.equal(b.n("cmp_done"), 1); assert.equal(b.n("cmp_back_act"), 0);
b.c.cmpDone("p2");                                                         // 同一天換一位朋友比:算回訪
assert.equal(b.n("cmp_done"), 1); assert.equal(b.n("cmp_back_act"), 1);
console.log("cmp sim: 5 browsers OK");

// ── 靜態頁分類瀏覽 / 工具事件 ────────────────────────────────
const pvs = b => b.sent.filter(x => x.startsWith("pv_"));
for (const k of ["series", "tool", "en", "list", "guide"]) {
  b = browser({ pv: k });
  assert.deepEqual(pvs(b), ["pv_" + k], "data-pv=" + k);                   // 剛好一次、只有自己那一類
  assert.equal(b.n("visit"), 1, "原本的造訪計數不受影響");
}
b = browser({ pv: "series", store: { cst: JSON.stringify({ first: 1, last: Math.floor(Date.UTC(2027, 0, 10) / 86400000) }) } });
assert.equal(b.n("visit"), 0); assert.deepEqual(pvs(b), ["pv_series"]);    // 今天來過了,看另一頁仍算瀏覽
b = browser({ pv: "tool", head: true });                                   // 放在 <head>:body 出現後才送,只送一次
assert.deepEqual(pvs(b), []); b.domReady(); assert.deepEqual(pvs(b), ["pv_tool"]);
for (const pv of [undefined, "", "xxx", "Series", "series ", "../users/a", "constructor"])
  assert.deepEqual(pvs(browser({ pv })), [], "不該送:" + pv);              // App 首頁沒有屬性;名單外一律不送

b = browser({ pv: "tool" });
b.c.track("tool_run"); b.c.track("tool_run"); b.c.track("tool_cta"); b.c.track("tool_x");
assert.equal(b.n("tool_run"), 2); assert.equal(b.n("tool_cta"), 1); assert.equal(b.n("tool_x"), 0);
// 送出去的內容:只有「哪一天的哪個事件 +1」,沒有別的欄位
for (const raw of b.bodies) {
  const id = JSON.parse(raw).writes[0].transform.document.split("/").pop();
  assert.match(id, /^\d{4}-\d{1,2}-\d{1,2}_[a-z0-9_]+$/);
  assert.deepEqual(JSON.parse(raw), { writes: [{ transform: {
    document: "projects/my-bookshelf-5bfa2/databases/(default)/documents/stats/" + id,
    fieldTransforms: [{ fieldPath: "n", increment: { integerValue: "1" } }] } }] });
}

// 不追蹤開關對新事件一樣有效
for (const [why, o] of Object.entries({
  "?notrack=1": { search: "?notrack=1" }, "之前按過 notrack": { store: { noTrack: "1" } },
  DNT: { nav: { doNotTrack: "1" } }, GPC: { nav: { globalPrivacyControl: true } },
  "自動化瀏覽器": { nav: { webdriver: true } }, "本機": { host: "localhost" } })) {
  b = browser({ pv: "series", ...o }); b.c.track("tool_run"); b.c.track("tool_cta");
  assert.deepEqual(b.sent, [], "不該計數:" + why);
}
b = browser({ pv: "series", search: "?notrack=0", store: { noTrack: "1" } });
assert.deepEqual(pvs(b), ["pv_series"], "?notrack=0 重新開啟");

// ── 名單跟 firestore.rules 完全一致;最長日期 + 事件不超過 40 字 ──
const evs = [...src.match(/var EVENTS = \(([\s\S]*?)\)\.split/)[1].matchAll(/"([^"]*)"/g)].map(m => m[1]).join("").split(" ");
const rules = fs.readFileSync(require("path").join(__dirname, "..", "firestore.rules"), "utf8");
const allowed = rules.match(/matches\('\^\(([a-z0-9_|]+)\)\$'\)/)[1].split("|");
assert.deepEqual(evs, allowed, "track.js 與 firestore.rules 名單不一致");
assert.equal(new Set(evs).size, evs.length, "名單有重複");
for (const e of evs) assert.ok(("2027-12-31_" + e).length <= 40, "超過 40 字:" + e);
console.log("page kind / tool events / opt-out / whitelist (" + evs.length + ") OK");
