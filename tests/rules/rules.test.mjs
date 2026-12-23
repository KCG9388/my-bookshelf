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
  increment, arrayUnion, arrayRemove, serverTimestamp, deleteField, runTransaction, writeBatch, query, orderBy,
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

// 靜態頁分類瀏覽 + 工具事件(2026-12 SEO T8)
const NEW_EVENTS = ["pv_series", "pv_tool", "pv_en", "pv_list", "pv_guide", "tool_run", "tool_cta"];
for (const ev of NEW_EVENTS) {
  await check(`${ev}:REST 新建 +1`,          restCommit(`${day}_${ev}`));
  await check(`${ev}:REST 再 +1`,            restCommit(`${day}_${ev}`));
  await check(`${ev}:沒登入讀得到,值是 2`, (async () => {
    const s = await getDoc(S(anon, ev));
    if (s.data().n !== 2) throw new Error("n=" + s.data().n);
  })());
  await deny(`${ev}:不能一次 +2`,            setDoc(S(anon, ev), { n: increment(2) }, { merge: true }));
  await deny(`${ev}:不能直接改成 100`,       setDoc(S(anon, ev), { n: 100 }));
  await deny(`${ev}:不能 -1`,                setDoc(S(anon, ev), { n: increment(-1) }, { merge: true }));
  await deny(`${ev}:不能多塞欄位`,           setDoc(S(anon, ev), { n: increment(1), path: "/series/dune/" }, { merge: true }));
  await deny(`${ev}:不能寫別天`,             inc(anon, ev, "2020-1-1"));
  await deny(`${ev}:不能刪`,                 deleteDoc(S(alice, ev)));
}
for (const ev of ["pv", "pv_", "pv_other", "pv_series_dune", "xpv_series", "PV_SERIES", "tool", "tool_", "tool_run2", "tool_cta_x"])
  await deny(`名單外:${ev}`,                 inc(anon, ev));

// ── ④ 其他原有規則(回歸)────────────────────────────────────
await ok  ("別人可以把粉絲數 +1",              updateDoc(doc(carol, "users/alice"), { followerCount: 4 }));
await deny("別人不能把粉絲數 +5",              updateDoc(doc(carol, "users/alice"), { followerCount: 9 }));
await deny("別人不能改名字",                   updateDoc(doc(carol, "users/alice"), { displayName: "x" }));
await ok  ("意見回饋:匿名可新增",             addDoc(collection(anon, "feedback"), { text: "很好用", createdAt: serverTimestamp() }));
await deny("意見回饋:不可讀",                 getDocs(collection(anon, "feedback")));
await ok  ("公開檔案可讀",                     getDoc(doc(anon, "users/alice")));
await deny("舊扁平書庫鎖死",                   getDocs(collection(alice, "books")));

// ── ⑤ 封鎖(2026-12 S1)──────────────────────────────────────
// alice 封鎖了 mallory。mallory 登入後碰不到 alice 的書架、粉絲名單、粉絲數、評論回覆;
// 沒登入的人照舊讀得到公開書架(規則擋不住,預覽文件有講)。
await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, "users/alice"), { displayName: "Alice", shelfPublic: true, followerCount: 4 });
  await setDoc(doc(db, "users/alice/books/k1"), { title: "封鎖測試用的書", createdAt: new Date(2026, 0, 5) });
  await setDoc(doc(db, "users/alice/blocked/mallory"), { displayName: "Mallory", tag: "6666", createdAt: new Date() });
  await setDoc(doc(db, "users/alice/followers/dave"), { createdAt: new Date() });
  await setDoc(doc(db, "users/alice/followers/mallory"), { createdAt: new Date() });
  await setDoc(doc(db, "users/mallory"), { displayName: "Mallory", shelfPublic: true, followerCount: 0 });
  await setDoc(doc(db, "catalog/bk1"), { title: "一本書" });
  await setDoc(doc(db, "catalog/bk1/reviews/alice"), { uid: "alice", rating: 5 });
  await setDoc(doc(db, "catalog/bk1/reviews/bob"),   { uid: "bob", rating: 3 });
});
const mallory = env.authenticatedContext("mallory").firestore();
const dave    = env.authenticatedContext("dave").firestore();
const bob     = env.authenticatedContext("bob").firestore();

await deny("被封鎖:列不出對方的公開書架",      getDocs(query(collection(mallory, "users/alice/books"), orderBy("createdAt", "desc"))));
await deny("被封鎖:單本也讀不到",              getDoc(doc(mallory, "users/alice/books/k1")));
await ok  ("沒登入:公開書架照舊讀得到",        getDocs(query(collection(anon,  "users/alice/books"), orderBy("createdAt", "desc"))));
await ok  ("沒被封鎖的人:公開書架照舊讀得到",  getDocs(query(collection(carol, "users/alice/books"), orderBy("createdAt", "desc"))));
await ok  ("本人:自己的書架照舊",              getDocs(collection(alice, "users/alice/books")));
await ok  ("被封鎖的人讀別人的書架不受影響",    getDocs(collection(mallory, "users/mallory/books")));
await deny("私人書架:沒被封鎖也讀不到(沒變)", getDocs(collection(mallory, "users/bob/books")));

await ok  ("本人:讀得到自己的封鎖名單",        getDocs(collection(alice, "users/alice/blocked")));
await deny("被封鎖的人:查不到自己有沒有被封鎖", getDoc(doc(mallory, "users/alice/blocked/mallory")));
await deny("別人:讀不到封鎖名單",              getDocs(collection(carol, "users/alice/blocked")));
await deny("沒登入:讀不到封鎖名單",            getDocs(collection(anon,  "users/alice/blocked")));
await ok  ("本人:封鎖一個人",                  setDoc(doc(alice, "users/alice/blocked/eve"), { displayName: "Eve", tag: "0001", photoURL: "", createdAt: serverTimestamp() }));
await ok  ("本人:解除封鎖",                    deleteDoc(doc(alice, "users/alice/blocked/eve")));
await deny("不能封鎖自己",                      setDoc(doc(alice, "users/alice/blocked/alice"), { displayName: "Alice", createdAt: serverTimestamp() }));
await deny("封鎖名單不能塞別的欄位",            setDoc(doc(alice, "users/alice/blocked/eve"), { displayName: "Eve", note: "x" }));
await deny("封鎖名單的名字不能超長",            setDoc(doc(alice, "users/alice/blocked/eve"), { displayName: "x".repeat(81) }));
await deny("別人不能替我封鎖",                  setDoc(doc(carol, "users/alice/blocked/eve"), { displayName: "Eve" }));
await deny("被封鎖的人不能自己解除",            deleteDoc(doc(mallory, "users/alice/blocked/mallory")));

await deny("被封鎖:不能把自己加進對方粉絲",    setDoc(doc(mallory, "users/alice/followers/mallory"), { createdAt: serverTimestamp() }));
await ok  ("沒被封鎖:可以把自己加進粉絲",      setDoc(doc(carol, "users/alice/followers/carol"), { createdAt: serverTimestamp() }));
await deny("不能把別人加進粉絲",                setDoc(doc(carol, "users/alice/followers/dave2"), { createdAt: serverTimestamp() }));
await ok  ("本人:把粉絲移出自己的名單",        deleteDoc(doc(alice, "users/alice/followers/mallory")));
await ok  ("粉絲:自己退出",                    deleteDoc(doc(dave, "users/alice/followers/dave")));
await deny("別人不能移掉第三人的粉絲紀錄",      deleteDoc(doc(mallory, "users/alice/followers/carol")));
await ok  ("粉絲名單公開可讀(沒變)",          getDocs(collection(anon, "users/alice/followers")));

await check("粉絲數現在是 4", (async () => {
  const s = await getDoc(doc(anon, "users/alice"));
  if (s.data().followerCount !== 4) throw new Error("followerCount=" + s.data().followerCount);
})());
await deny("被封鎖:不能動對方粉絲數 +1",       updateDoc(doc(mallory, "users/alice"), { followerCount: 5 }));
await deny("被封鎖:不能動對方粉絲數 -1",       updateDoc(doc(mallory, "users/alice"), { followerCount: 3 }));
await ok  ("沒被封鎖:粉絲數 +1 照舊",          updateDoc(doc(carol, "users/alice"), { followerCount: 5 }));
await ok  ("本人:改自己的粉絲數(封鎖時 -1)",  updateDoc(doc(alice, "users/alice"), { followerCount: 4 }));
await ok  ("被封鎖的人:對別人的粉絲數照舊",    updateDoc(doc(mallory, "users/bob"), { followerCount: 1 }));

const reply = (db, reviewer, uid) => addDoc(collection(db, `catalog/bk1/reviews/${reviewer}/replies`), { uid, text: "回覆", createdAt: serverTimestamp() });
await deny("被封鎖:不能回覆對方的評論",        reply(mallory, "alice", "mallory"));
await ok  ("沒被封鎖:可以回覆",                reply(carol,   "alice", "carol"));
await ok  ("被封鎖的人回覆別人的評論不受影響",  reply(mallory, "bob",   "mallory"));
await deny("回覆不能冒名(沒變)",              reply(carol,   "alice", "alice"));
await ok  ("評論作者回自己的評論",              reply(alice,   "alice", "alice"));
await ok  ("回覆公開可讀(沒變)",              getDocs(collection(anon, "catalog/bk1/reviews/alice/replies")));

// 檢舉走既有的意見回饋(feedback):只能新增、沒人讀得到
await ok  ("檢舉:登入者可送出",                addDoc(collection(carol, "feedback"), { text: "【檢舉】騷擾 · 對象 Mallory#6666", kind: "report", reason: "harassment", targetUid: "mallory", targetPath: "catalog/bk1/reviews/mallory", uid: "carol", createdAt: serverTimestamp() }));
await deny("檢舉:送出後別人讀不到",            getDocs(collection(mallory, "feedback")));

// ── ⑥ 私人筆記 bookNotes(2026-12 S2)──────────────────────────
// 書架公開也好、私密也好,筆記都只有本人讀寫得到。
const note = (db, id, owner = "alice") => doc(db, `users/${owner}/bookNotes/${id}`);
await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(note(db, "k1"), { notes: "只有我看得到", updatedAt: new Date() });
  await setDoc(note(db, "x1", "bob"), { notes: "Bob 的筆記", updatedAt: new Date() });
  await setDoc(doc(db, "users/alice/books/m1"), { title: "帶舊筆記的書", notes: "舊筆記", createdAt: new Date(2026, 0, 6) });
  await setDoc(doc(db, "users/alice/books/m2"), { title: "帶太長筆記的書", notes: "x".repeat(100001), createdAt: new Date(2026, 0, 7) });
});
await check("前提:alice 的書架是公開的", (async () => {
  const s = await getDoc(doc(anon, "users/alice"));
  if (s.data().shelfPublic !== true) throw new Error("shelfPublic=" + s.data().shelfPublic);
})());
await ok  ("公開書架:別人讀得到那本書",          getDoc(doc(carol, "users/alice/books/k1")));
await deny("公開書架:別的使用者讀不到筆記",      getDoc(note(carol, "k1")));
await deny("公開書架:別的使用者列不出筆記",      getDocs(collection(carol, "users/alice/bookNotes")));
await deny("公開書架:沒登入讀不到筆記",          getDoc(note(anon, "k1")));
await deny("公開書架:沒登入列不出筆記",          getDocs(collection(anon, "users/alice/bookNotes")));
await deny("私人書架:別人讀不到筆記",            getDoc(note(carol, "x1", "bob")));
await deny("別的使用者:不能新增別人的筆記",      setDoc(note(carol, "zz"), { notes: "x" }));
await deny("別的使用者:不能改別人的筆記",        updateDoc(note(carol, "k1"), { notes: "x" }));
await deny("別的使用者:不能刪別人的筆記",        deleteDoc(note(carol, "k1")));
await deny("沒登入:不能寫筆記",                  setDoc(note(anon, "zz"), { notes: "x" }));
await ok  ("本人:列得出自己的筆記",              getDocs(collection(alice, "users/alice/bookNotes")));
await ok  ("本人:讀得到單則",                    getDoc(note(alice, "k1")));
await ok  ("本人:新增筆記",                      setDoc(note(alice, "n1"), { notes: "新的", updatedAt: serverTimestamp() }));
await ok  ("本人:改筆記",                        updateDoc(note(alice, "n1"), { notes: "改過", updatedAt: serverTimestamp() }));
await ok  ("本人:留底欄位可以寫",                updateDoc(note(alice, "n1"), { replaced: "被換掉的那份" }));
await ok  ("本人:刪筆記",                        deleteDoc(note(alice, "n1")));
await ok  ("筆記剛好到上限可以寫",                setDoc(note(alice, "n2"), { notes: "字".repeat(100000) }));
await deny("筆記超過上限被拒",                    setDoc(note(alice, "n2"), { notes: "字".repeat(100001) }));
await deny("留底超過上限被拒",                    updateDoc(note(alice, "n2"), { replaced: "x".repeat(100001) }));
await deny("筆記不是文字被拒",                    setDoc(note(alice, "n3"), { notes: 123 }));
await deny("沒有 notes 欄位被拒",                 setDoc(note(alice, "n3"), { updatedAt: serverTimestamp() }));
await deny("多塞別的欄位被拒",                    setDoc(note(alice, "n3"), { notes: "x", title: "y" }));

// 搬舊筆記 = 同一批「寫新位置 + 拿掉書文件的欄位」;新位置被拒,舊欄位就要原封不動
const moveNote = (id, text) => {
  const b = writeBatch(alice);
  b.set(note(alice, id), { notes: text, updatedAt: serverTimestamp() });
  b.update(doc(alice, `users/alice/books/${id}`), { notes: deleteField() });
  return b.commit();
};
await ok  ("搬舊筆記(同一批)", moveNote("m1", "舊筆記"));
await check("搬完:別人讀公開的書,文件裡沒有筆記", (async () => {
  const s = await getDoc(doc(carol, "users/alice/books/m1"));
  if (!s.exists() || "notes" in s.data()) throw new Error(JSON.stringify(s.data()));
})());
await deny("新位置被拒 → 整批失敗", moveNote("m2", "x".repeat(100001)));
await check("整批失敗後舊筆記還在書文件裡", (async () => {
  const s = await getDoc(doc(alice, "users/alice/books/m2"));
  if ((s.data().notes || "").length !== 100001) throw new Error("筆記不見了");
})());

// ── ⑦ 隱藏一本書 + 收回自己的公開評分(同一筆交易,2026-12 S2)──────────
// 寫入形狀跟 app.js 的 setBookHidden / retirePublicReview 一樣。每個案例自己一本書,互不影響。
const REVIEW = "很好看 ★\n第二段 <&> 📚";
const at = (db, p) => doc(db, p);
async function seedRetire(id, { noteOwner = "alice", oldNote } = {}) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(at(db, "users/alice"), { reviewCount: 5 }, { merge: true });
    await setDoc(at(db, `users/alice/books/${id}`), { title: id, catalogKey: id, rating: 4, createdAt: new Date(2026, 1, 1) });
    await setDoc(at(db, `catalog/${id}`), { title: id, ratingSum: 7, ratingCount: 2 });
    await setDoc(at(db, `catalog/${id}/reviews/alice`), { uid: "alice", rating: 4, text: REVIEW, createdAt: new Date() });
    await setDoc(at(db, `catalog/${id}/reviews/bob`),   { uid: "bob",   rating: 3, text: "Bob 的書評", createdAt: new Date() });
    if (oldNote) await setDoc(at(db, `users/${noteOwner}/bookNotes/${id}`), { notes: oldNote });
  });
}
// victim = 要刪誰的書評;noteOwner = 寫進誰的筆記;notes = 筆記內容
const hideAndRetire = (id, { db = alice, me = "alice", victim = me, noteOwner = me, notes = "— 原本的公開書評(4 星)—\n" + REVIEW, extra } = {}) =>
  runTransaction(db, async (tx) => {
    const src = at(db, `users/${me}/books/${id}`), cat = at(db, `catalog/${id}`);
    const book = await tx.get(src), c = await tx.get(cat), rev = await tx.get(at(db, `catalog/${id}/reviews/${victim}`));
    if (noteOwner === me) await tx.get(at(db, `users/${me}/bookNotes/${id}`));   // 別人的筆記連讀都不行 → 只測寫入那一下
    tx.set(at(db, `users/${noteOwner}/bookNotes/${id}`), { notes, updatedAt: serverTimestamp(), ...extra }, { merge: true });
    tx.delete(rev.ref);
    tx.set(cat, { ratingSum: Math.max(0, c.data().ratingSum - rev.data().rating), ratingCount: Math.max(0, c.data().ratingCount - 1), updatedAt: serverTimestamp() }, { merge: true });
    tx.set(at(db, `users/${me}`), { reviewCount: increment(-1) }, { merge: true });
    tx.set(at(db, `users/${me}/hiddenBooks/${id}`), { ...book.data(), hidden: true });
    tx.delete(src);
  });
const readRetire = async (id) => {
  let out;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore(), g = async (p) => (await getDoc(at(db, p))).data();
    out = { book: await g(`users/alice/books/${id}`), hid: await g(`users/alice/hiddenBooks/${id}`),
            note: await g(`users/alice/bookNotes/${id}`), noteBob: await g(`users/bob/bookNotes/${id}`), noteCarol: await g(`users/carol/bookNotes/${id}`),
            cat: await g(`catalog/${id}`), mine: await g(`catalog/${id}/reviews/alice`), bob: await g(`catalog/${id}/reviews/bob`),
            count: (await g("users/alice")).reviewCount };
  });
  return out;
};
const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
// 整筆被拒之後:每一份文件都要跟種資料時一樣
const untouched = async (id, note) => {
  const r = await readRetire(id);
  same("books 還在", !!r.book, true); same("沒進 hiddenBooks", !!r.hid, false);
  same("自己的書評還在", r.mine && r.mine.text, REVIEW); same("別人的書評還在", r.bob && r.bob.text, "Bob 的書評");
  same("平均分沒動", [r.cat.ratingSum, r.cat.ratingCount], [7, 2]); same("reviewCount 沒動", r.count, 5);
  same("自己的筆記沒動", r.note && r.note.notes, note); same("別人的筆記沒被寫", [!!r.noteBob, !!r.noteCarol], [false, false]);
};

await seedRetire("r1", { oldNote: "舊筆記" });
await ok   ("隱藏 + 收回自己的書評(同一筆交易)", hideAndRetire("r1", { notes: "舊筆記\n\n" + REVIEW }));
await check("收回後:搬到隱藏區、筆記有全文、平均分與 reviewCount 各扣一次、別人的書評不動", (async () => {
  const r = await readRetire("r1");
  same("books", !!r.book, false); same("hiddenBooks", [r.hid.hidden, r.hid.rating], [true, 4]);
  same("公開書評", !!r.mine, false); same("筆記", r.note.notes, "舊筆記\n\n" + REVIEW);
  same("平均分", [r.cat.ratingSum, r.cat.ratingCount], [3, 1]); same("reviewCount", r.count, 4); same("Bob", r.bob.rating, 3);
})());

await seedRetire("r2");
await deny ("同一筆但刪的是別人的書評",       hideAndRetire("r2", { victim: "bob" }));
await check("被拒後整筆沒動(刪別人的書評)", untouched("r2"));
await seedRetire("r3");
await deny ("同一筆但寫的是別人的筆記",       hideAndRetire("r3", { noteOwner: "bob" }));
await check("被拒後整筆沒動(寫別人的筆記)", untouched("r3"));
await seedRetire("r4", { oldNote: "舊筆記" });
await deny ("同一筆但筆記超過上限",           hideAndRetire("r4", { notes: "字".repeat(100001) }));
await check("被拒後整筆沒動(筆記太長)",     untouched("r4", "舊筆記"));
await seedRetire("r5");
await deny ("同一筆但筆記多塞欄位",           hideAndRetire("r5", { extra: { title: "x" } }));
await check("被拒後整筆沒動(多塞欄位)",     untouched("r5"));

// 舊資料:書已經在隱藏區,只收回書評
await seedRetire("r6");
await env.withSecurityRulesDisabled(async (ctx) => {
  await setDoc(at(ctx.firestore(), "users/alice/hiddenBooks/r6"), { title: "r6", hidden: true, rating: 2 });
  await deleteDoc(at(ctx.firestore(), "users/alice/books/r6"));
});
await ok("已隱藏的書:只收回書評", runTransaction(alice, async (tx) => {
  const rev = await tx.get(at(alice, "catalog/r6/reviews/alice"));
  tx.set(at(alice, "users/alice/bookNotes/r6"), { notes: rev.data().text, updatedAt: serverTimestamp() }, { merge: true });
  tx.delete(rev.ref);
  tx.set(at(alice, "catalog/r6"), { ratingSum: 3, ratingCount: 1 }, { merge: true });
  tx.set(at(alice, "users/alice"), { reviewCount: increment(-1) }, { merge: true });
  tx.update(at(alice, "users/alice/hiddenBooks/r6"), { notes: deleteField() });
}));

// 改書名留下的舊鑰匙(oldKeys)、「不是同一本」的記號(notKeys)
await seedRetire("k1");
await ok  ("本人在 books 寫 oldKeys",        updateDoc(at(alice, "users/alice/books/k1"), { oldKeys: arrayUnion("old_auth") }));
await ok  ("本人在 hiddenBooks 寫 oldKeys / notKeys", updateDoc(at(alice, "users/alice/hiddenBooks/r6"), { oldKeys: arrayUnion("a_b"), notKeys: arrayRemove("a_b") }));
await deny("別人改我的 oldKeys",             updateDoc(at(bob, "users/alice/books/k1"), { oldKeys: ["x"] }));
await deny("別人改我隱藏書的 notKeys",       updateDoc(at(bob, "users/alice/hiddenBooks/r6"), { notKeys: ["x"] }));

// 公開書評送出:先讀自己的書(沒被隱藏才寫),書評、平均分、書架評分、書評數、一則動態同一筆交易
const postReview = (id, { db = alice, me = "alice", owner = me } = {}) => runTransaction(db, async (tx) => {
  const cat = await tx.get(at(db, `catalog/${id}`)), rev = await tx.get(at(db, `catalog/${id}/reviews/${me}`));
  const book = await tx.get(at(db, `users/${me}/books/${id}`)), user = await tx.get(at(db, `users/${me}`));
  tx.set(rev.ref, { uid: me, rating: 5, text: "新的書評", createdAt: serverTimestamp() });
  tx.set(cat.ref, { ratingSum: cat.data().ratingSum + 5, ratingCount: cat.data().ratingCount + 1, updatedAt: serverTimestamp() }, { merge: true });
  if (book.exists()) tx.update(book.ref, { rating: 5, ratedAt: serverTimestamp() });
  tx.set(user.ref, { reviewCount: (user.data()?.reviewCount || 0) + 1 }, { merge: true });
  tx.set(at(db, `activity/post_${id}_${me}`), { uid: owner, type: "review", bookKey: id, rating: 5, text: "新的書評", createdAt: serverTimestamp() });
});
await seedRetire("p1");
await env.withSecurityRulesDisabled((ctx) => deleteDoc(at(ctx.firestore(), "catalog/p1/reviews/alice")));
await deny("送出書評:動態掛別人的名字 → 整筆被拒", postReview("p1", { owner: "bob" }));
await check("被拒後書評、書架評分、平均分都沒動", (async () => {
  const r = await readRetire("p1");
  same("書評", !!r.mine, false); same("書架", [r.book.rating, !!r.book.ratedAt], [4, false]); same("平均分", [r.cat.ratingSum, r.cat.ratingCount], [7, 2]); same("reviewCount", r.count, 5);
})());
await ok  ("送出書評:五份文件同一筆交易", postReview("p1"));
await check("送出後:書評、書架評分、平均分、書評數一起生效", (async () => {
  const r = await readRetire("p1");
  same("書評", r.mine.text, "新的書評"); same("書架", [r.book.rating, !!r.book.ratedAt], [5, true]); same("平均分", [r.cat.ratingSum, r.cat.ratingCount], [12, 3]); same("reviewCount", r.count, 6);
})());

await env.cleanup();
console.log(`\nrules: ${pass} passed, ${fail} failed`);
for (const f of fails) console.log("  ✗ " + f);
process.exit(fail ? 1 : 0);
