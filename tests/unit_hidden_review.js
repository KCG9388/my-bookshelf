/* 隱藏書的書評搬進私人筆記:純邏輯單元測試(不需瀏覽器、不碰 Firebase)。跑法:node tests/unit_hidden_review.js
 * 涵蓋:附加不覆蓋、重跑不重複、放不下就不搬、舊筆記沒搬完、別的分頁開著舊表單存檔時不蓋掉搬進來的書評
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
  for (const x in v || {}) s = s.replace(`{${x}}`, v[x]);
  return s;
};
vm.createContext(ctx);
vm.runInContext([line(/^const NOTE_MAX\s*=.*$/m), line(/^const MOVED_REVIEW_RE = .*;$/m).replace("const", "var"),
  ...["movedReviewBlock", "appendReviewNote", "keepMovedReviews", "hasReviewText"].map(grab)].join("\n"), ctx);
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
