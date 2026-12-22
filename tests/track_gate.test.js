// 跑法:node tests/track_gate.test.js
// track.js: cmp_done 每個瀏覽器只算一次;再比一次 / 做事 → cmp_back_act 只算一次,且只在第 1~14 天
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(process.argv[2] || require("path").join(__dirname, "..", "track.js"), "utf8");
function browser() {
  const store = {}, sent = [];
  let now = Date.UTC(2027, 0, 10, 3);
  const ctx = {
    location: { hostname: "concento.io", search: "" }, navigator: {}, document: { referrer: "" },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    fetch: (u, o) => { sent.push(JSON.parse(o.body).writes[0].transform.document.split("_").slice(1).join("_")); return Promise.resolve(); },
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } },
    JSON, Math, URL, decodeURIComponent,
  };
  ctx.window = ctx;
  vm.createContext(ctx); vm.runInContext(src, ctx);
  return { c: ctx.cstat, sent, days: n => { now += n * 86400000; }, n: ev => sent.filter(x => x === ev).length };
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
