/* 隱藏書的書評搬進私人筆記:純邏輯單元測試(不需瀏覽器、不碰 Firebase)。跑法:node tests/unit_hidden_review.js
 * 涵蓋:附加不覆蓋、重跑不重複、放不下就不搬、舊筆記沒搬完、別的分頁開著舊表單存檔時不蓋掉搬進來的書評、
 *       改書名前的舊鑰匙、猜舊資料是不是同一本、動態該不該收掉、兩邊星等不同留哪個、書評數不變負數、哪些隱私設定要刪舊動態
 */
const fs = require("fs"), path = require("path"), vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
function grab(name) {
  const i = src.indexOf(`function ${name}(`);
  if (i < 0) throw new Error("找不到函式 " + name);
  return src.slice(i, src.indexOf("\n}\n", i) + 2);
}
const line = re => { const m = src.match(re); if (!m) throw new Error("找不到 " + re); return m[0]; };

// 字典裡真正的那兩條,確認 app.js 的開頭辨識(MOVED_REVIEW_RE)跟字典對得起來
const dictLine = line(/^ {2}"— My former public review \(\{n\}\/5\) —".*$/m);
const DICT = vm.runInNewContext("({" + dictLine + "})");
const ctx = { lang: "en" };
ctx.t = (k, v) => {
  let s = ctx.lang === "en" ? k : DICT[k][ctx.lang];
  for (const x in v || {}) s = s.split(`{${x}}`).join(v[x]);
  return s;
};
vm.createContext(ctx);
vm.runInContext([line(/^const NOTE_MAX\s*=.*$/m), line(/^const MOVED_REVIEW_RE = .*;$/m).replace("const", "var"),
  ...["movedReviewBlock", "appendReviewNote", "keepMovedReviews", "hasReviewText",
      "catalogKeyFor", "normIsbn13", "validISBN13", "validISBN10", "isbn10to13",
      "currentKeys", "bookKeys", "nextOldKeys", "maybeSameBook", "legacyKeysToCheck", "hiddenActivityToDrop", "ratingToKeep", "diffNote", "countAfter",
      "outcomeUnknown", "ownActivityToDrop"].map(grab)].join("\n"), ctx);
const { movedReviewBlock: block, appendReviewNote: add, keepMovedReviews: keep, hasReviewText } = ctx;

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`}`);
};

const en = block(4.5, "Loved it.\n\nTwice."), enNo = block(0, "x");
ctx.lang = "zh-TW";
const zh = block(4, "很好看"), zhNo = block(0, "x");
eq("英文開頭標明出處和星等", en, "— My former public review (4.5/5) —\nLoved it.\n\nTwice.");
eq("中文開頭標明出處和星等", zh, "— 原本的公開書評(4 星)—\n很好看");
eq("四種開頭都認得出來", [en, enNo, zh, zhNo].map(b => (b.match(ctx.MOVED_REVIEW_RE) || []).length), [1, 1, 1, 1]);
eq("開頭不含 ★(舊的筆記清理會吃掉)", /[★☆]/.test(en + zh + enNo + zhNo), false);

eq("沒有筆記 → 就是書評", add({}, "", [zh]), { notes: zh });
eq("有筆記 → 接在後面", add({ notes: "舊筆記" }, "", [zh]), { notes: "舊筆記\n\n" + zh });
eq("重跑一次不重複", add(add({ notes: "舊筆記" }, "", [zh]), "", [zh]), { notes: "舊筆記\n\n" + zh });
eq("兩則不同的書評都進去", add({}, "", [zh, en]), { notes: zh + "\n\n" + en });
eq("同樣文字只是前半段像 → 照樣附加", add({ notes: zh + "極了" }, "", [zh]), { notes: zh + "極了\n\n" + zh });
eq("筆記還在書文件裡沒搬 → 拿來接", add({}, "書裡的舊筆記", [zh]), { notes: "書裡的舊筆記\n\n" + zh });
eq("兩邊都有又不同 → 舊的留底", add({ notes: "新", replaced: "更舊" }, "舊", [zh]), { notes: "新\n\n" + zh, replaced: "更舊\n\n舊" });
eq("兩邊一樣 → 不必留底", add({ notes: "同" }, "同", [zh]), { notes: "同\n\n" + zh });
eq("剛好放得下", add({ notes: "a".repeat(100000 - 2 - zh.length) }, "", [zh]).notes.length, 100000);
eq("多一個字就放不下 → null", add({ notes: "a".repeat(100001 - 2 - zh.length) }, "", [zh]), null);

eq("沒有搬移書評 → 照存", keep("舊", "舊", "新"), "新");
eq("別的分頁改過一般筆記 → 照舊以後存的為準", keep("舊", "別人改的", "新"), "新");
eq("表單開著時書評搬進來 → 接回去", keep("舊", "舊\n\n" + zh, "新"), "新\n\n" + zh);
eq("使用者清空筆記,剛搬進來的還是留著", keep("舊", "舊\n\n" + zh, ""), zh);
eq("打開時就看得到,自己刪掉 → 尊重他", keep("舊\n\n" + zh, "舊\n\n" + zh, "舊"), "舊");
eq("原本有一則、又搬進第二則 → 只接第二則", keep(zh, zh + "\n\n" + en, "改過"), "改過\n\n" + en);

eq("空白不算書評文字", [hasReviewText({ text: " \n" }), hasReviewText({}), hasReviewText({ text: "a" })], [false, false, true]);

// ── 書目鑰匙:改過書名的書 ──
const bk = (id, title, o = {}) => ({ id, title, author: "Auth", catalogKey: ctx.catalogKeyFor(title, "Auth"), ...o });
ctx.allBooks = [];
const old = bk("1", "Old"), renamed = bk("1", "New", { oldKeys: ["old_auth"] });
eq("現在的鑰匙:存著的和算出來的,不重複", [ctx.currentKeys(old), ctx.currentKeys(bk("1", "New", { catalogKey: "x_y" }))], [["old_auth"], ["x_y", "new_auth"]]);
eq("改書名 → 記住舊鑰匙", ctx.nextOldKeys(old, bk("1", "New")), ["old_auth"]);
eq("書名沒變 → 不必寫", ctx.nextOldKeys(old, old), null);
eq("只改標點大小寫 → 鑰匙一樣,不必寫", ctx.nextOldKeys(old, { title: "OLD!", author: "auth", catalogKey: "old_auth" }), null);
eq("改回原書名 → 現在的不算舊的,中間那把留著", ctx.nextOldKeys(renamed, bk("1", "Old")), ["new_auth"]);
eq("最多留最近 8 個", ctx.nextOldKeys(bk("1", "T9", { oldKeys: [1, 2, 3, 4, 5, 6, 7, 8].map(n => `t${n}_auth`) }), bk("1", "T10")), [2, 3, 4, 5, 6, 7, 8, 9].map(n => `t${n}_auth`));
ctx.allBooks = [renamed];
eq("舊鑰匙也算這本書的", ctx.bookKeys(renamed), ["new_auth", "old_auth"]);
ctx.allBooks = [renamed, bk("2", "Old")];
eq("原書加回書架 → 舊鑰匙歸那一本", [ctx.bookKeys(renamed), ctx.bookKeys(ctx.allBooks[1])], [["new_auth"], ["old_auth"]]);

const same = (b, c) => ctx.maybeSameBook({ author: "J. K. Rowling", ...b }, "k", c);
eq("作者相同(標點大小寫不計)→ 是候選", same({}, { author: "j.k. rowling" }), true);
eq("作者不同 → 不是", same({}, { author: "Someone" }), false);
eq("作者不同但 ISBN 相同(10 碼 / 13 碼、有沒有連字號)→ 是", same({ isbn13: "978-0-306-40615-7" }, { author: "x", isbn13: "0306406152" }), true);
eq("兩邊都沒作者、都沒 ISBN → 不猜", same({ author: "" }, { author: "" }), false);
eq("他回答過不是同一本 → 不再問", same({ notKeys: ["k"] }, { author: "J.K. Rowling" }), false);

// ── 動態、星等、書評數 ──
const keys = new Set(["k", "old"]), drop = (type, key, gone) => ctx.hiddenActivityToDrop({ type, bookKey: key }, keys, gone ? [] : ["k", "old"], new Set(["k"]));
eq("舊鑰匙還沒確認是同一本 → 三種動態都先不動,確認後才收", [drop("finished", "old", false), drop("now_reading", "old", false), drop("review", "old", false), drop("finished", "old", true), drop("review", "old", true)], [false, false, false, true, true]);
eq("候選:回答過不是的不佔名額", ctx.legacyKeysToCheck(["a_auth", "b_auth"], [{ author: "Auth", notKeys: ["a_auth"] }]), ["b_auth"]);
eq("候選:作者對得上的全部都查", ctx.legacyKeysToCheck(Array.from({ length: 70 }, (_, i) => `b${i}_auth`), [{ author: "Auth" }]).length, 70);
const many = Array.from({ length: 80 }, (_, i) => `b${i}_other`);
eq("候選:作者對得上的不會被擠掉,其餘最多 20 把", [ctx.legacyKeysToCheck([...many, "old_auth"], [{ author: "Auth" }])[0], ctx.legacyKeysToCheck([...many, "old_auth"], [{ author: "Auth" }]).length, ctx.legacyKeysToCheck(many, [{ author: "" }]).length], ["old_auth", 21, 20]);
eq("讀完 / 正在讀一律收掉,書評要等公開書評確定不在", [drop("finished", "k", false), drop("now_reading", "k", false), drop("review", "k", false), drop("review", "k", true)], [true, true, false, true]);
eq("別本書的動態不碰", [drop("finished", "z", true), drop("review", "z", true)], [false, false]);
eq("現場隱藏 → 留公開的", [ctx.ratingToKeep(2, 5, 0, true), ctx.ratingToKeep(0, 5, 0, true), ctx.ratingToKeep(4, 4, 0, true)], [5, 5, 0]);
eq("早就隱藏 → 留書架的,沒有才補", [ctx.ratingToKeep(2, 5, 0, false), ctx.ratingToKeep(0, 3, 0, false)], [0, 3]);
eq("改名前的評分只補空的", [ctx.ratingToKeep(2, 0, 5, true), ctx.ratingToKeep(0, 0, 5, true), ctx.ratingToKeep(0, 4, 5, true)], [0, 5, 4]);
ctx.lang = "en";
eq("星等不同才要講兩個數字", [ctx.diffNote({ pub: 4, shelf: 4 }), ctx.diffNote({ pub: 4, shelf: 0 }), ctx.diffNote({ removed: 0 })], ["", "", ""]);
eq("留公開的 / 留書架的各一句", [ctx.diffNote({ pub: 5, shelf: 2 }), ctx.diffNote({ pub: 5, shelf: 2 }, "T")],
  ["Your public rating (5/5) was removed and saved to your shelf. Your shelf used to say 2/5.", '"T": your public rating (5/5) was removed. Your shelf rating (2/5) is kept.']);
const me = n => ({ exists: n !== undefined, data: () => ({ reviewCount: n }) });
eq("書評數到 0 為止", [ctx.countAfter(me(0), -3), ctx.countAfter(me(2), -3), ctx.countAfter(me(9), -3), ctx.countAfter(me(undefined), 1), ctx.countAfter(me(null), 1)], [0, 0, 6, 1, 1]);
eq("我們自己擋下的 = 一定沒寫;逾時、斷線、伺服器忙 = 不知道", ["review-text", "note-full", "permission-denied", "timeout", "unavailable", "aborted"].map(code => ctx.outcomeUnknown({ code })), [false, false, false, true, true, true]);
const prune = p => { ctx.myProfile = p; return ctx.ownActivityToDrop(); };
eq("沒選過隱私設定 → 不刪", [prune({}), prune({ showReading: false })], [[], []]);
eq("私密 → 兩種都刪;公開但不顯示在讀 → 只刪正在讀;公開 → 不刪", [prune({ shelfPublic: false }), prune({ shelfPublic: true, showReading: false }), prune({ shelfPublic: true, showReading: true })],
  [["finished", "now_reading"], ["now_reading"], []]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
