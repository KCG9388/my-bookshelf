// Firestore 規則測試:跑在本機模擬器,不碰正式資料庫。
// 跑法(在 bookshelf 資料夾):
//   firebase emulators:exec --only firestore --project demo-concento "node tests/rules/rules.test.mjs"
// 需要 Java 21(模擬器用)與 tests/rules 底下的 node_modules。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from "@firebase/rules-unit-testing";
import {
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, collection,
  increment, serverTimestamp, runTransaction, writeBatch, query, orderBy,
} from "firebase/firestore";

const here = dirname(fileURLToPath(import.meta.url));
const rules = readFileSync(resolve(here, "../../firestore.rules"), "utf8");
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");

const env = await initializeTestEnvironment({
  projectId: "demo-concento",
  firestore: { rules, host, port: Number(port) },
});

let pass = 0, fail = 0; const fails = [];
async function check(name, p) {
  try { await p; pass++; }
  catch (e) { fail++; fails.push(name + " → " + String(e && e.message || e).slice(0, 160)); }
}
const ok   = (name, p) => check(name, assertSucceeds(p));
const deny = (name, p) => check(name, assertFails(p));

// ── 種資料(繞過規則)──────────────────────────────────────────
await env.clearFirestore();
await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, "users/alice"), { displayName: "Alice", shelfPublic: true,  followerCount: 3 });
  await setDoc(doc(db, "users/bob"),   { displayName: "Bob",   shelfPublic: false, followerCount: 0 });
  await setDoc(doc(db, "users/alice/books/b1"), { title: "公開的書", createdAt: new Date(2026, 0, 1) });
  await setDoc(doc(db, "users/alice/books/b2"), { title: "還沒搬走的隱藏書", hidden: true, createdAt: new Date(2026, 0, 2) });
  await setDoc(doc(db, "users/alice/hiddenBooks/h1"), { title: "已鎖住的隱藏書", hidden: true, createdAt: new Date(2026, 0, 3) });
  await setDoc(doc(db, "users/bob/books/x1"), { title: "私人書架的書", createdAt: new Date(2026, 0, 1) });
  await setDoc(doc(db, "users/bob/hiddenBooks/h9"), { title: "Bob 的隱藏書", hidden: true });
});

const anon  = env.unauthenticatedContext().firestore();
const alice = env.authenticatedContext("alice").firestore();
const carol = env.authenticatedContext("carol").firestore();

// ── ① 書架(原有行為不能壞)─────────────────────────────────
await ok  ("沒登入:讀得到公開書架",          getDocs(query(collection(anon,  "users/alice/books"), orderBy("createdAt", "desc"))));
await ok  ("別的使用者:讀得到公開書架",      getDocs(query(collection(carol, "users/alice/books"), orderBy("createdAt", "desc"))));
await deny("沒登入:讀不到私人書架",          getDocs(collection(anon,  "users/bob/books")));
await deny("別的使用者:讀不到私人書架",      getDocs(collection(carol, "users/bob/books")));
await ok  ("本人:讀得到自己的書",            getDocs(collection(alice, "users/alice/books")));
await deny("別的使用者:不能寫別人的書",      setDoc(doc(carol, "users/alice/books/zz"), { title: "x" }));
await deny("沒登入:不能寫書",                setDoc(doc(anon,  "users/alice/books/zz"), { title: "x" }));

// ── ② 隱藏書(新)────────────────────────────────────────────
await deny("沒登入:列不出隱藏書",            getDocs(collection(anon,  "users/alice/hiddenBooks")));
await deny("沒登入:單本也讀不到",            getDoc(doc(anon,  "users/alice/hiddenBooks/h1")));
await deny("別的使用者:列不出隱藏書",        getDocs(collection(carol, "users/alice/hiddenBooks")));
await deny("別的使用者:單本也讀不到",        getDoc(doc(carol, "users/alice/hiddenBooks/h1")));
await deny("別的使用者:不能寫進別人的隱藏區", setDoc(doc(carol, "users/alice/hiddenBooks/zz"), { title: "x" }));
await deny("別的使用者:不能刪別人的隱藏書",  deleteDoc(doc(carol, "users/alice/hiddenBooks/h1")));
await deny("私人書架的隱藏書別人也讀不到",    getDoc(doc(carol, "users/bob/hiddenBooks/h9")));
await ok  ("本人:列得出自己的隱藏書",        getDocs(collection(alice, "users/alice/hiddenBooks")));
await ok  ("本人:讀得到單本",                getDoc(doc(alice, "users/alice/hiddenBooks/h1")));
await ok  ("本人:改得動隱藏書",              updateDoc(doc(alice, "users/alice/hiddenBooks/h1"), { currentPage: 12 }));

// 隱藏 = 同一筆交易「寫進隱藏區 + 從公開區刪掉」
await ok("本人:隱藏(交易搬移)", runTransaction(alice, async (tx) => {
  const src = doc(alice, "users/alice/books/b1");
  const snap = await tx.get(src);
  tx.set(doc(alice, "users/alice/hiddenBooks/b1"), { ...snap.data(), hidden: true });
  tx.delete(src);
}));
await check("搬完後公開區沒有這本", (async () => {
  const s = await getDocs(collection(carol, "users/alice/books"));
  if (s.docs.some(d => d.id === "b1")) throw new Error("b1 還在公開區");
})());
await deny("搬完後別人讀不到這本", getDoc(doc(carol, "users/alice/hiddenBooks/b1")));

// 登入時的批次遷移(set + delete 同一批)
await ok("本人:批次遷移舊的隱藏書", (async () => {
  const b = writeBatch(alice);
  b.set(doc(alice, "users/alice/hiddenBooks/b2"), { title: "還沒搬走的隱藏書", hidden: true });
  b.delete(doc(alice, "users/alice/books/b2"));
  await b.commit();
})());
// 取消隱藏 = 反向搬回
await ok("本人:取消隱藏(交易搬回)", runTransaction(alice, async (tx) => {
  const src = doc(alice, "users/alice/hiddenBooks/b1");
  const snap = await tx.get(src);
  tx.set(doc(alice, "users/alice/books/b1"), { ...snap.data(), hidden: false });
  tx.delete(src);
}));
await check("搬回後公開區看得到", (async () => {
  const s = await getDocs(collection(carol, "users/alice/books"));
  if (!s.docs.some(d => d.id === "b1")) throw new Error("b1 沒回到公開區");
})());

// ── ③ 匿名計數(新)──────────────────────────────────────────
const now = new Date();
const day = `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`;
const S = (db, ev, d = day) => doc(db, "stats", `${d}_${ev}`);
const inc = (db, ev, d) => setDoc(S(db, ev, d), { n: increment(1) }, { merge: true });

await ok  ("沒登入:今天的 visit +1(新建)",   inc(anon, "visit"));
await ok  ("沒登入:再 +1",                    inc(anon, "visit"));
await ok  ("登入者:+1",                       inc(alice, "visit"));
await check("計數值是 3", (async () => {
  const s = await getDoc(S(anon, "visit"));
  if (s.data().n !== 3) throw new Error("n=" + s.data().n);
})());
await ok  ("帶底線的事件名",                   inc(anon, "cmp_friend_done"));
await ok  ("公開可讀",                         getDocs(collection(anon, "stats")));
await deny("不能直接寫成 5",                   setDoc(S(anon, "signup"), { n: 5 }));
await deny("新建不能從 2 開始",                setDoc(S(anon, "follow"), { n: increment(2) }, { merge: true }));
await deny("不能一次 +2",                      setDoc(S(anon, "visit"), { n: increment(2) }, { merge: true }));
await deny("不能 -1",                          setDoc(S(anon, "visit"), { n: increment(-1) }, { merge: true }));
await deny("不能多塞欄位",                     setDoc(S(anon, "visit"), { n: increment(1), who: "x" }, { merge: true }));
await deny("新建不能多塞欄位",                 setDoc(S(anon, "book_add"), { n: 1, who: "x" }));
await deny("不能寫昨天",                       inc(anon, "visit", "2020-1-1"));
await deny("不能寫補零的日期",                 inc(anon, "visit", "2026-01-01"));
await deny("名單外的事件",                     inc(anon, "hacked"));
await deny("名單事件加尾巴",                   inc(anon, "visit_x"));
await deny("沒有日期",                         setDoc(doc(anon, "stats", "visit"), { n: 1 }));
await deny("超長 id",                          setDoc(doc(anon, "stats", day + "_" + "v".repeat(60)), { n: 1 }));
await deny("不能刪",                           deleteDoc(S(anon, "visit")));
await deny("登入者也不能刪",                   deleteDoc(S(alice, "visit")));
await deny("n 不能是字串",                     setDoc(S(anon, "page_view"), { n: "1" }));

// track.js 實際走的路:不經 SDK,直接打 REST commit(transform +1)
const restCommit = async (id) => {
  const base = `http://${host}:${port}/v1/projects/demo-concento/databases/(default)/documents`;
  const r = await fetch(`${base}:commit`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ writes: [{ transform: {
      document: `projects/demo-concento/databases/(default)/documents/stats/${id}`,
      fieldTransforms: [{ fieldPath: "n", increment: { integerValue: "1" } }],
    } }] }),
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
};
await check("REST:landing_cta 新建 +1", restCommit(`${day}_landing_cta`));
await check("REST:再 +1",               restCommit(`${day}_landing_cta`));
await check("REST:計數值是 2", (async () => {
  const s = await getDoc(S(anon, "landing_cta"));
  if (s.data().n !== 2) throw new Error("n=" + s.data().n);
})());
await check("REST:名單外事件被擋", (async () => {
  let denied = false;
  try { await restCommit(`${day}_nope`); } catch { denied = true; }
  if (!denied) throw new Error("名單外事件寫進去了");
})());

// ── ④ 其他原有規則(回歸)────────────────────────────────────
await ok  ("別人可以把粉絲數 +1",              updateDoc(doc(carol, "users/alice"), { followerCount: 4 }));
await deny("別人不能把粉絲數 +5",              updateDoc(doc(carol, "users/alice"), { followerCount: 9 }));
await deny("別人不能改名字",                   updateDoc(doc(carol, "users/alice"), { displayName: "x" }));
await ok  ("意見回饋:匿名可新增",             addDoc(collection(anon, "feedback"), { text: "很好用", createdAt: serverTimestamp() }));
await deny("意見回饋:不可讀",                 getDocs(collection(anon, "feedback")));
await ok  ("公開檔案可讀",                     getDoc(doc(anon, "users/alice")));
await deny("舊扁平書庫鎖死",                   getDocs(collection(alice, "books")));

await env.cleanup();
console.log(`\nrules: ${pass} passed, ${fail} failed`);
for (const f of fails) console.log("  ✗ " + f);
process.exit(fail ? 1 : 0);
