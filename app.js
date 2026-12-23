// ── 登入診斷檢視(免開 DevTools)──
// 在網址加 ?diag=auth(例:concento.io/?diag=auth)→ 直接把登入事件黑盒子印在畫面上,
// 讓非技術的 Eri 能一鍵截圖回傳,不必開開發者工具。登出狀態也能看(不依賴 Firebase)。
(function () {
  if (!/[?&]diag=auth/.test(location.search)) return;
  function render() {
    var log, drop;
    try { log = localStorage.getItem("authLog") || "[]"; } catch (e) { log = "(讀不到 localStorage)"; }
    try { drop = localStorage.getItem("lastAuthDrop") || "(無)"; } catch (e) { drop = "(讀不到)"; }
    var pretty; try { pretty = JSON.stringify(JSON.parse(log), null, 2); } catch (e) { pretty = log; }
    var pre = document.createElement("pre");
    pre.style.cssText = "position:fixed;inset:0;z-index:99999;margin:0;padding:16px;background:#181818;color:#c9f7c9;font:12px/1.55 monospace;white-space:pre-wrap;word-break:break-all;overflow:auto";
    pre.textContent =
      "=== Concento 登入診斷（把整頁截圖給 KC）===\n現在時間: " + new Date().toString() +
      "\n目前在線: " + navigator.onLine +
      "\n瀏覽器: " + navigator.userAgent +
      "\n\n--- 最近登入事件 authLog ---\n" + pretty +
      "\n\n--- 最後一次掉線 lastAuthDrop ---\n" + drop +
      "\n\n關閉此頁：把網址結尾的 ?diag=auth 刪掉再前往。";
    document.body.appendChild(pre);
  }
  if (document.body) render(); else document.addEventListener("DOMContentLoaded", render);
})();

// ── Firebase Init ──
firebase.initializeApp(firebaseConfig);
const db   = firebase.firestore();
const auth = firebase.auth();
// 明確要求登入狀態存 IndexedDB(本就是預設,寫死防環境差異/未來 SDK 變更把 token 存不住)
auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});
// 本機測試用:在 localhost 開 ?emu=1 → 改連本機模擬器(Firestore 8085 / Auth 9099),完全不碰正式資料。
// 只認本機網域,線上網址加這個參數沒有作用。跑法見 tests/rules/README.md。
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /[?&]emu=1(&|$)/.test(location.search)) {
  db.useEmulator("127.0.0.1", 8085);
  auth.useEmulator("http://127.0.0.1:9099", { disableWarnings: true });
}

// Google 圖書的簡介全文不長期存在我們的資料庫(2026-12),看書頁時即時取。
// 這個開關 = 登入的人打開一本書時,順手把共享書庫裡以前存的非維基簡介欄位拿掉;設成 false 就完全不刪。
const PURGE_STORED_GB_DESC = true;

// ── State ──
let allBooks = [];
let currentUser  = null;
let booksCol     = null;
let booksUnsub   = null;
// 隱藏的書另存 users/{uid}/hiddenBooks(規則只准本人讀寫);自己的書架 = books + hiddenBooks 合併
let hiddenCol    = null;
let hiddenUnsub  = null;
let hiddenIds    = new Set();   // 目前「實際存放在 hiddenBooks」的 doc id(bookDoc 靠它決定寫哪邊)
// 私人筆記另存 users/{uid}/bookNotes(同書的 id,只准本人讀寫);載入時併回每本書的 b.notes
let notesCol     = null;
let notesUnsub   = null;
const NOTE_MAX   = 100000;      // 筆記字數上限,跟 firestore.rules 的 bookNotes 一致
let booksLoaded  = false;   // 首次書庫 snapshot 是否已回來(用來分辨「載入中」vs「真的沒書」,避免 bookmark 開啟閃「沒有書」)
let currentFilter = { status: "all", year: "all", genre: "all", search: "", format: "all" };
let currentSort   = "createdAt_desc";
let currentDetailId = null;
// ── Phase B-3 狀態 ──
let activeCatalogKey = null;
let detailMode    = "shelf";   // "shelf" | "catalog"
let currentView   = "shelf";   // "shelf" | "explore"
let exploreBooks  = [];
let exploreLoaded = false;
let viewingPublicUid = null;
let lastPublicShelf = null;   // 快取目前看的公開書架 {books,name,state} → 語言切換時重渲染面板
let myProfile = {};   // 快取本人 profile(含 shelfPublic/showReading,給動態判斷)
let feedSubtab = "following";
// ── 安全(封鎖 / 檢舉)狀態;函式在檔案後段「安全」那一節 ──
let blkMap = new Map();         // 我封鎖的人:uid -> { uid, displayName, tag, photoURL }
let rptPaths = new Set();       // 我檢舉過的內容位置(存本機,依帳號分開);這些內容在我的畫面收起
let lastReviews = [];           // 目前這本書最近一份評論(未過濾),封鎖 / 檢舉後就地重畫用

// ── DOM ──
const bookGrid      = document.getElementById("bookGrid");
const bookCountEl   = document.getElementById("bookCount");
const searchInput   = document.getElementById("searchInput");
const addModal      = document.getElementById("addModal");
const detailModal   = document.getElementById("detailModal");
const fetchStatus   = document.getElementById("fetchStatus");
const coverPreview  = document.getElementById("coverPreview");
const authModal     = document.getElementById("authModal");

// ══════════════════════════════════════════
//  AUTH
// ══════════════════════════════════════════

// 信箱驗證分界線：帳號建立早於此一律放行（grandfather 既有/demo 帳號，
// 它們用假信箱收不到驗證信；只有此刻之後新註冊的 email/密碼帳號才強制驗證）
const EMAIL_VERIFY_CUTOFF = Date.UTC(2026, 5, 10, 0, 0, 0);

function needsEmailVerify(user) {
  if (user.emailVerified) return false;
  // 只擋 email/密碼註冊；Google 等第三方登入的信箱天生已驗證
  const isPassword = (user.providerData || []).some(p => p.providerId === "password");
  if (!isPassword) return false;
  // grandfather：分界線之前建立的舊帳號（含 demo 假信箱）放行
  const created = Date.parse((user.metadata && user.metadata.creationTime) || "");
  if (created && created < EMAIL_VERIFY_CUTOFF) return false;
  return true;
}

let everEnteredApp = false;        // 這次頁面載入是否曾真正進過 app(判斷 null 是「主動登出」還是「階段被異常丟掉」)
let userInitiatedSignOut = false;  // 使用者按了登出鈕才設 true

// 60 秒內已嘗試過自救重整 → 不再重整(防迴圈:session 真的死掉時別一直 reload)
function recentlyTriedAuthRecovery() {
  try {
    const t = parseInt(sessionStorage.getItem("authRecoverAt") || "0", 10);
    return t && (Date.now() - t < 60000);
  } catch (_) { return false; }
}

// ── 登入事件黑盒子 ──
// 滾動保留最近 20 筆驗證事件到 localStorage("authLog"),含時間/類型/錯誤碼/是否救回。
// 下次 Eri 又被登出時,叫她在該分頁 console 貼 localStorage.getItem("authLog") 就能看到「幾點、什麼原因、有沒有自救」,
// 不用再靠她口頭描述。lastAuthDrop 保留給舊版相容。
function logAuthEvent(type, extra) {
  try {
    const arr = JSON.parse(localStorage.getItem("authLog") || "[]");
    arr.push(Object.assign({ t: new Date().toISOString(), type, online: navigator.onLine }, extra || {}));
    while (arr.length > 20) arr.shift();
    localStorage.setItem("authLog", JSON.stringify(arr));
  } catch (_) {}
}

// ── Token 主動保活 ──
// 每小時 ID token 到期由 SDK 自動換新;但若換新那一刻正好撞到分頁在背景/網路瞬斷,
// 換新失敗就會被丟回 landing(=「被登出」)。這裡在「使用者回到分頁 / 視窗取得焦點 / 網路恢復」時,
// 主動確認並提前換新 token — 趁 Eri 剛回來、還沒動手操作前就把邊界問題解掉,失敗也記進黑盒子。
let _lastTokenPoke = 0;
function pokeToken(reason) {
  const u = auth.currentUser;
  if (!u) return;
  const now = Date.now();
  if (now - _lastTokenPoke < 30000) return;   // 30 秒節流,避免頻繁切分頁狂打
  _lastTokenPoke = now;
  // forceRefresh=false:SDK 只在接近到期時才真的換,平時走快取、不浪費配額
  u.getIdToken(false).catch(err => logAuthEvent("token_refresh_fail", { code: (err && err.code) || String(err), reason }));
}

auth.onAuthStateChanged(user => {
  currentUser = user;
  if (user) {
    if (needsEmailVerify(user)) { showVerifyGate(user); return; }
    everEnteredApp = true;
    enterApp(user);
  } else {
    // 不是使用者主動登出、原本又在 app 內、且有網路 → 多半是 token 刷新/階段還原暫時失敗
    // (手機 + 約 1 小時 token 邊界最常見)。先重整一次讓 Firebase 從 IndexedDB 重新還原 session;
    // 暫時性 blip 會無痛救回,真的掉了才落到 landing(60 秒守門防迴圈)。
    if (!userInitiatedSignOut && everEnteredApp && navigator.onLine && !recentlyTriedAuthRecovery()) {
      logAuthEvent("auth_drop", { recovered: true });   // 掉線但即將自救重整
      try { localStorage.setItem("lastAuthDrop", JSON.stringify({ at: Date.now(), online: navigator.onLine, ua: navigator.userAgent.slice(0, 160) })); } catch (_) {}
      try { sessionStorage.setItem("authRecoverAt", String(Date.now())); } catch (_) {}
      location.reload();
      return;
    }
    // 走到這裡:主動登出、或自救過仍失敗 → 真的落到 landing
    markSignedIn(false);
    if (everEnteredApp && !userInitiatedSignOut) logAuthEvent("auth_drop", { recovered: false });
    userInitiatedSignOut = false;
    everEnteredApp = false;
    closeVerifyGate();
    resetSafetyState();     // 選擇彈窗 / 封鎖名單 / 檢舉紀錄都跟著帳號走,登出就清
    hideApp();
    showLanding();          // 未登入 → 產品介紹首頁(按 CTA 才彈登入框)
    if (booksUnsub) { booksUnsub(); booksUnsub = null; }
    if (hiddenUnsub) { hiddenUnsub(); hiddenUnsub = null; }
    if (notesUnsub) { notesUnsub(); notesUnsub = null; }
    resetShelfState();
    allBooks = [];
    booksLoaded = false;
  }
});

// 回到分頁 / 視窗取得焦點 / 網路恢復 → 主動保活 token(見 pokeToken 說明)
document.addEventListener("visibilitychange", () => { if (!document.hidden) pokeToken("visible"); });
window.addEventListener("focus",  () => pokeToken("focus"));
window.addEventListener("online",  () => pokeToken("online"));

// ── Landing(未登入首頁)──
// 介紹頁在原始碼裡就看得到;登入過的人由 index.html <head> 那段先加 html.wait-auth 收起來,等這裡定案才解除。
const landingView = document.getElementById("landingView");
function showLanding() {
  landingView.style.display = "";
  document.documentElement.classList.remove("wait-auth");
  playHeroVideo();
}
function hideLanding() {
  landingView.style.display = "none";
  document.documentElement.classList.remove("wait-auth");
  document.querySelector(".ld-hero-bg").pause();
}
// 本機登入痕跡("1" 登入中 / "0" 已登出):只用來決定下次開站要不要先收起介紹頁,不代表真的有登入
function markSignedIn(yes) { try { localStorage.setItem("signedIn", yes ? "1" : "0"); } catch (_) {} }
// 首頁影片 2.2 MB:確定要顯示介紹頁、而且整頁載完了才開始抓;登入的人完全不抓
function playHeroVideo() {
  if (document.readyState !== "complete") { window.addEventListener("load", playHeroVideo, { once: true }); return; }
  if (landingView.style.display !== "none") document.querySelector(".ld-hero-bg").play().catch(() => {});
}
["ldSignInBtn", "ldCtaHero", "ldCtaBottom"].forEach(id =>
  document.getElementById(id).addEventListener("click", () => { window.cstat && cstat.track("landing_cta"); showAuthModal(); }));
// 從 landing 打開登入框後,點背景可關回 landing
document.getElementById("authModal").addEventListener("click", e => {
  if (e.target.id === "authModal" && !currentUser) closeAuthModal();
});
// 「看看怎麼運作」平滑捲到特色區
document.getElementById("ldLearnBtn").addEventListener("click", () =>
  document.getElementById("ldFeatures").scrollIntoView({ behavior: "smooth" }));
// 區塊捲動進場動畫
const ldObserver = new IntersectionObserver(
  entries => entries.forEach(en => { if (en.isIntersecting) en.target.classList.add("in"); }),
  { threshold: 0.12 });
// 只動畫「內容物」,不動 section 本身(section 帶背景色,整塊藏起來會露出深底閃爍)
// 介紹頁現在比 app.js 先出現:已經在畫面裡的不加動畫,否則會消失再淡入
document.querySelectorAll(
  "#landingView .ld-shot-frame, #landingView .ld-feature, #landingView .ld-features .ld-section-title," +
  "#landingView .ld-eyebrow.on-light, #landingView .ld-showcase-text, #landingView .ld-cta-card"
).forEach(el => {
  const top = el.getBoundingClientRect().top;
  if (landingView.offsetParent !== null && top < innerHeight) return;
  el.classList.add("ld-reveal");
  ldObserver.observe(el);
});

// 通過驗證關卡後正式進入 app
function enterApp(user) {
  closeVerifyGate();
  closeAuthModal();
  markSignedIn(true);
  hideLanding();
  showApp();
  booksCol = db.collection("users").doc(user.uid).collection("books");
  hiddenCol = db.collection("users").doc(user.uid).collection("hiddenBooks");
  notesCol = db.collection("users").doc(user.uid).collection("bookNotes");
  if (window.cstat && cstat.oncePerDay("login")) cstat.track("login_day");
  updateUserUI(user);
  loadSafetyState(user.uid);   // 封鎖名單 / 檢舉紀錄:越早載入越好,載完會重畫
  startBooksListener();
  ensureProfile(user)
    .then(() => backfillCatalog(user.uid))
    .then(() => migrateRatingsOnce(user.uid))
    .then(() => cleanupRatingNotesOnce(user.uid))
    .then(() => {   // 上面兩個一次性整理會讀寫舊筆記 → 等它們跑完才搬
      if (currentUser?.uid !== user.uid) return;
      notesMoveReady = true;
      moveNotesOnce();
      sweepHiddenReviewsOnce();
    });
}

// ── 待驗證關卡 UI ──
let _resendCooldown = false;
function showVerifyGate(user) {
  closeAuthModal();
  hideApp();
  showLanding();
  const sub = document.getElementById("verifySub");
  if (sub) sub.innerHTML = `${escHtml(t("We sent a verification link to:"))}<br><strong>${escHtml(user.email || "")}</strong>`;
  const msg = document.getElementById("verifyMsg");
  if (msg) msg.style.display = "none";
  document.getElementById("verifyModal").classList.add("open");
}
function closeVerifyGate() {
  const m = document.getElementById("verifyModal");
  if (m) m.classList.remove("open");
}
function showVerifyMsg(msg, ok = false) {
  const el = document.getElementById("verifyMsg");
  el.textContent = msg;
  el.style.display = "";
  el.classList.toggle("is-ok", ok);
}

document.getElementById("verifyContinueBtn").addEventListener("click", async () => {
  const u = auth.currentUser;
  if (!u) { closeVerifyGate(); showAuthModal(); return; }
  const btn = document.getElementById("verifyContinueBtn");
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = t("Checking...");
  try {
    await u.reload();
    if (!needsEmailVerify(auth.currentUser)) {
      enterApp(auth.currentUser);
    } else {
      showVerifyMsg(t("Not verified yet. Please click the link in your email."), false);
    }
  } catch (e) {
    showVerifyMsg(getAuthErrorMessage(e.code), false);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
});

document.getElementById("resendVerifyBtn").addEventListener("click", async () => {
  const u = auth.currentUser;
  if (!u || _resendCooldown) return;
  const btn = document.getElementById("resendVerifyBtn");
  try {
    await u.sendEmailVerification();
    showVerifyMsg(t("✓ Verification email resent. Check your inbox."), true);
    _resendCooldown = true; btn.disabled = true;
    setTimeout(() => { _resendCooldown = false; btn.disabled = false; }, 30000);
  } catch (e) {
    showVerifyMsg(getAuthErrorMessage(e.code), false);
  }
});

document.getElementById("verifySignOutBtn").addEventListener("click", () => { userInitiatedSignOut = true; auth.signOut(); });

function showApp() {
  document.getElementById("appHeader").style.display = "";
  document.getElementById("sidebar").style.display   = "";
  document.getElementById("appBody").style.display   = "";
  setViewClass(currentView || "shelf");   // 進 app 立刻套分頁背景(書架=散物紙紋)
}
function hideApp() {
  document.getElementById("appHeader").style.display = "none";
  document.getElementById("sidebar").style.display   = "none";
  document.getElementById("appBody").style.display   = "none";
  setViewClass(null);                     // 回登入/landing → 還原預設暖紙背景
}
// 分頁背景 class(view-shelf / view-explore / view-feed),CSS 依此切換背景圖
function setViewClass(v) {
  document.body.classList.remove("view-shelf", "view-explore", "view-feed");
  if (v) document.body.classList.add("view-" + v);
}
function showAuthModal() { authModal.classList.add("open"); }
function closeAuthModal() { authModal.classList.remove("open"); }

function updateUserUI(user) {
  const userInfo        = document.getElementById("userInfo");
  const userDisplayName = document.getElementById("userDisplayName");
  const userAvatarSm    = document.getElementById("userAvatarSm");

  userInfo.style.display = "";
  const name = user.displayName || user.email.split("@")[0];
  userDisplayName.textContent = name;

  if (user.photoURL) {
    userAvatarSm.innerHTML = `<img src="${user.photoURL}" alt="${escHtml(name)}" />`;
  } else {
    userAvatarSm.textContent = name.slice(0, 2).toUpperCase();
  }

  // 自動填入評論者姓名
  const reviewerNameEl = document.getElementById("reviewerName");
  if (reviewerNameEl && !reviewerNameEl.value) {
    reviewerNameEl.value = name;
  }
}

// 開始監聽使用者書庫
function startBooksListener() {
  if (booksUnsub) booksUnsub();
  if (hiddenUnsub) { hiddenUnsub(); hiddenUnsub = null; }
  if (notesUnsub) { notesUnsub(); notesUnsub = null; }
  resetShelfState();
  booksLoaded = false;   // 重新訂閱 → 回到「載入中」,等第一筆 snapshot
  backfillChecked = false;
  booksUnsub = booksCol.orderBy("createdAt", "desc").onSnapshot(snapshot => {
    booksSnapDocs = snapshot.docs;
    applyShelf();
    migrateHiddenOnce();
    moveNotesOnce();
    sweepHiddenReviewsOnce();
  });
  startHiddenListener();
  startNotesListener();
}

// ── 隱藏書:第二個子集合的監聽 / 合併 / 搬移 ──
let booksSnapDocs    = null;        // books 最新一筆 snapshot 的 docs(null = 還沒回來)
let hiddenDocs       = [];          // hiddenBooks 最新內容
let hiddenAnswered   = false;       // hiddenBooks 有回應了(成功或被拒都算)
let hiddenErr        = "";          // hiddenBooks 監聽失敗的錯誤碼(空字串 = 正常)
let hiddenMigrated   = false;       // 這次登入已試過搬移舊的 hidden:true
const movingBooks    = new Map();   // 切換隱藏中的書:id -> { book, hidden, done };撐過兩個 snapshot 之間的空檔
const lateHides      = new Map();   // 逾時或斷線、不知道有沒有隱藏成功的書:id -> { got: 收回了什麼 };看到它真的隱藏了再補收尾

function resetShelfState() {
  booksSnapDocs = null; hiddenDocs = []; hiddenAnswered = false; hiddenMigrated = false;
  hiddenIds = new Set(); movingBooks.clear(); lateHides.clear();
  notesById = new Map(); oldNotesById = new Map(); notesAnswered = false;
  notesMoveReady = false; notesMoveTried = false; hiddenMoveBusy = false;
  hiddenSweepTried = false;
}

// 規則還沒上線時會 permission-denied → 當作沒有隱藏書;監聽器被拒後就死了,不自動重試(搬移成功、或要公開書評前才重開)。
// 回傳的 Promise 在第一次有回應時完成(成功或失敗都算)
function startHiddenListener() {
  hiddenErr = "";
  return new Promise(answered => {
    hiddenUnsub = hiddenCol.onSnapshot(snapshot => {
      hiddenDocs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      hiddenAnswered = true;
      applyShelf();
      migrateHiddenOnce();
      moveNotesOnce();
      sweepHiddenReviewsOnce();
      answered();
    }, err => {
      console.warn("hiddenBooks listener:", err.code || err);
      hiddenUnsub = null;
      hiddenErr = err.code || "unknown";
      hiddenAnswered = true;
      applyShelf();
      moveNotesOnce();
      answered();
    });
  });
}

// ── 私人筆記:第三個子集合的監聽 / 存 / 刪 / 舊資料搬移 ──
let notesById      = new Map();   // 書 id -> 筆記文字(bookNotes 最新內容)
let oldNotesById   = new Map();   // 書 id -> 搬移時兩邊內容不同、另外留底的那份(bookNotes 的 replaced)
let notesAnswered  = false;       // bookNotes 有回應了(成功或被拒都算)
let notesMoveReady = false;       // 登入後的一次性整理都跑完了,可以開始搬
let notesMoveTried = false;       // 這次登入已試過搬移
let hiddenMoveBusy = false;       // 隱藏書正在搬(搬書會用到整份舊資料)→ 筆記等它搬完

function startNotesListener() {
  notesUnsub = notesCol.onSnapshot(snapshot => {
    notesById = new Map(snapshot.docs.map(d => [d.id, d.data().notes || ""]));
    oldNotesById = new Map(snapshot.docs.filter(d => d.data().replaced).map(d => [d.id, d.data().replaced]));
    notesAnswered = true;
    applyShelf();
    moveNotesOnce();
    sweepHiddenReviewsOnce();
  }, err => {   // 規則還沒上線 → 筆記照舊讀書文件裡的那份
    console.warn("bookNotes listener:", err.code || err);
    notesUnsub = null;
    notesAnswered = true;
    applyShelf();
  });
}

function checkNoteLength(notes) {
  if (notes.length > NOTE_MAX) throw new Error(t("Notes are too long (max {n} characters).", { n: NOTE_MAX }));
}
// 把一本書的筆記放進批次(或交易);清空 = 刪掉那份。有另外留底的舊筆記時只清文字,不能連留底一起刪
function putNote(batch, id, notes, keepDoc = oldNotesById.has(id)) {
  if (notes || keepDoc) batch.set(notesCol.doc(id), { notes, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
  else batch.delete(notesCol.doc(id));
}
// bookNotes 被拒而且監聽也被拒、又從沒搬成功過 = 規則還沒上線 → 才准退回舊做法(筆記寫在書文件裡)
function notesRulesMissing(e) { return e.code === "permission-denied" && !notesUnsub && !myProfile.notesMoved; }
// 之前被拒、現在寫得進去 = 規則剛上線 → 重開監聽
function reviveNotesListener() { if (!notesUnsub && currentUser) startNotesListener(); }

// 新增一本書:書和筆記同一個批次。book 可以帶 notes,不會寫進書文件
async function addBook({ notes = "", ...book }) {
  checkNoteLength(notes);
  const ref = booksCol.doc();
  if (!notes) { await ref.set(book); return ref; }
  try {
    const batch = db.batch();
    batch.set(ref, book);
    putNote(batch, ref.id, notes);
    await batch.commit();
    reviveNotesListener();
  } catch (e) {
    if (!notesRulesMissing(e)) throw e;
    await ref.set({ ...book, notes });
  }
  return ref;
}
// 編輯一本書並改筆記(同一筆交易,順手拿掉書文件裡的舊欄位);筆記沒動過就傳 null,完全不碰筆記。
// base = 打開表單時的筆記:表單開著時,別的分頁可能剛把公開書評搬進這則筆記 → 重讀一次,不把它蓋掉
async function updateBook(id, book, notes, base = "") {
  const ref = bookDoc(id), cur = allBooks.find(b => b.id === id);
  const old = cur && nextOldKeys(cur, { ...cur, ...book });
  if (old) book = { ...book, oldKeys: old };
  if (notes === null) { await ref.update(book); return; }
  checkNoteLength(notes);
  try {
    await db.runTransaction(async tx => {
      const cur  = (await tx.get(notesCol.doc(id))).data() || {};
      const next = keepMovedReviews(base, cur.notes || "", notes);
      checkNoteLength(next);
      tx.update(ref, { ...book, notes: firebase.firestore.FieldValue.delete() });
      putNote(tx, id, next, !!cur.replaced);
    });
    reviveNotesListener();
  } catch (e) {
    if (!notesRulesMissing(e)) throw e;
    await ref.update({ ...book, notes });
  }
}
// 刪一本書:筆記一起刪
async function deleteBook(id) {
  const ref = bookDoc(id);
  try {
    const batch = db.batch();
    batch.delete(ref);
    batch.delete(notesCol.doc(id));
    await batch.commit();
  } catch (e) {
    if (!notesRulesMissing(e)) throw e;
    await ref.delete();
  }
}

// 自己全部的筆記(id -> 文字),給一次性整理工作用;規則沒上線時回空的
async function getOwnNotes() {
  try { return new Map((await notesCol.get()).docs.map(d => [d.id, d.data().notes || ""])); }
  catch (e) { if (e.code === "permission-denied") return new Map(); throw e; }
}

// 每次登入一次:把還留在書文件裡的 notes 搬到 bookNotes。找舊欄位只看監聽已載入的資料,不多花讀取;
// 就算以前搬完過(notesMoved),舊版網頁又寫回來的也會在這裡補搬。
// 每批一個交易:重讀最新內容後「寫新位置 + 拿掉舊欄位」一起生效,失敗就整批留在原處、下次登入再試。
async function moveNotesOnce() {
  if (notesMoveTried || !notesMoveReady || !booksSnapDocs || !hiddenAnswered || !notesUnsub || !notesAnswered
      || hiddenMoveBusy || !currentUser) return;
  notesMoveTried = true;
  const uid = currentUser.uid, dst = notesCol, FV = firebase.firestore.FieldValue;
  const todo = booksSnapDocs.map(d => ({ ref: d.ref, data: d.data() }))
    .concat(hiddenDocs.map(b => ({ ref: hiddenCol.doc(b.id), data: b })))
    .filter(x => "notes" in x.data);
  const chunks = [];
  let size = 0;
  for (const x of todo) {   // 每批最多 100 本(200 筆寫入),文字總量也設限,別超過單次請求上限
    const len = String(x.data.notes || "").length;
    if (!chunks.length || chunks[chunks.length - 1].length >= 100 || size + len > 1000000) { chunks.push([]); size = 0; }
    chunks[chunks.length - 1].push(x.ref);
    size += len;
  }
  let done = !!hiddenUnsub;   // 隱藏書讀不到 → 不能說全部搬完
  for (const refs of chunks) {
    if (notesCol !== dst || !booksSnapDocs) return;   // 期間登出 / 換了帳號
    try {
      const left = await db.runTransaction(async tx => {
        const rows = await Promise.all(refs.map(async ref => {
          const book = await tx.get(ref);
          const old  = book.exists ? book.data().notes : undefined;
          return { ref, exists: book.exists, old, note: old ? await tx.get(dst.doc(ref.id)) : null };
        }));
        let n = 0;
        for (const { ref, exists, old, note } of rows) {
          if (!exists) { n++; continue; }          // 剛被刪掉或搬去另一邊 → 下次登入再看
          if (old === undefined) continue;         // 別台裝置搬過了
          if (old) {
            const text = String(old), cur = note.exists ? note.data() : {};
            if (!cur.notes) {
              if (text.length > NOTE_MAX) { n++; continue; }   // 太長放不進去 → 留在原處,不截斷
              tx.set(note.ref, { notes: text, updatedAt: FV.serverTimestamp() }, { merge: true });
            } else if (cur.notes !== text) {       // 新位置已有不同內容 → 以它為準,被換掉的那份留底
              const kept = [cur.replaced, text].filter(Boolean).join("\n\n");
              if (kept.length > NOTE_MAX) { n++; continue; }
              tx.update(note.ref, { replaced: kept });
            }
          }
          tx.update(ref, { notes: FV.delete() });
        }
        return n;
      });
      if (left) { done = false; console.warn(`moveNotes: ${left} left in place`); }
    } catch (e) { done = false; console.warn("moveNotes:", e.code || e); }
  }
  if (!done || myProfile.notesMoved || notesCol !== dst || currentUser?.uid !== uid) return;
  try {
    await db.collection("users").doc(uid).set({ notesMoved: true }, { merge: true });
    if (currentUser?.uid === uid) myProfile.notesMoved = true;
  } catch (e) { console.warn("moveNotes flag:", e.code || e); }
}

// 純函式:合併兩邊的書。同 id 以隱藏那份為準、隱藏那份一律 hidden:true;createdAt 新→舊(null = 剛寫入,排最前)
function mergeShelf(visible, hidden) {
  const ids = new Set(hidden.map(b => b.id));
  const ms  = b => b.createdAt === null ? Infinity
                 : b.createdAt?.seconds != null ? b.createdAt.seconds * 1000 + (b.createdAt.nanoseconds || 0) / 1e6 : -Infinity;
  return visible.filter(b => !ids.has(b.id))
    .concat(hidden.map(b => ({ ...b, hidden: true })))
    .sort((a, b) => { const x = ms(a), y = ms(b); return x === y ? 0 : (x < y ? 1 : -1); });
}

// 由兩邊最新資料重算 allBooks / hiddenIds 並重畫(取代原本 books snapshot 後那串動作)
function applyShelf() {
  // books 或筆記還沒回來 → 等它,不先畫半套書架(筆記沒到就能編輯的話,會把看不到的舊筆記蓋掉)
  if (!booksSnapDocs || !notesAnswered) return;
  let visible = booksSnapDocs.map(doc => ({ id: doc.id, ...doc.data() }));
  let hidden  = hiddenDocs;
  const ids   = new Set(hidden.map(b => b.id));
  for (const [id, mv] of movingBooks) {
    const v = visible.find(b => b.id === id), h = hidden.find(b => b.id === id);
    if (mv.done && (mv.hidden ? (h && !v) : (v && !h))) { movingBooks.delete(id); continue; }   // 兩邊都到位 → 收掉
    // 實際存放處:交易完成後看目標;還沒完成則看哪一邊有它(兩邊都有/都沒有 = 交易已生效、只到了一個 snapshot)
    const inHidden = (!mv.done && !!v !== !!h) ? !!h : mv.hidden;
    if (inHidden) ids.add(id); else ids.delete(id);
    const book = (mv.hidden ? h : v) || mv.book;
    visible = visible.filter(b => b.id !== id);
    hidden  = hidden.filter(b => b.id !== id);
    if (mv.hidden) hidden = hidden.concat(book);
    else visible.push({ ...book, hidden: false });
  }
  hiddenIds   = ids;
  allBooks    = mergeShelf(visible, hidden).map(b => notesById.has(b.id) ? { ...b, notes: notesById.get(b.id) } : b);
  booksLoaded = hiddenAnswered;   // 兩邊都回應過 → 之後若空才是「真的沒書」
  rebuildSidebarFilters();
  rebuildFormatFilter();
  refreshLayout();
  if (detailModal.classList.contains("open")) {   // 別的分頁剛隱藏 / 取消隱藏、或逾時之後才生效 → 開著的書頁跟著換
    paintHiddenBook();
    const open = allBooks.find(b => b.id === currentDetailId);
    if (open) updateHideToggleUI(open.hidden);
  }
  finishLateHides();
  maybeShowFirstBookPrivacyNotice();
  if (hiddenAnswered) maybeMonthlyBackfill();   // 一個月只跑一次 → 等隱藏書也到齊才跑
}

// 自己某本書的 doc:依實際存放處指到 books 或 hiddenBooks(讀/改/刪都走這裡;新增一律 booksCol.add)
function bookDoc(id) { return (hiddenIds.has(id) ? hiddenCol : booksCol).doc(id); }

// 自己「全部」的書(含隱藏),給一次性整理工作用;規則沒上線時只回 books
async function getAllBookDocs() {
  const docs = (await booksCol.get()).docs;
  try { return docs.concat((await hiddenCol.get()).docs); }
  catch (e) { if (e.code === "permission-denied") return docs; throw e; }
}

// 切換單本隱藏:交易內把 doc 搬到另一個子集合(同 id),不會兩邊都有或兩邊都沒有。
// 隱藏時,本人的公開評分 / 書評在同一筆交易裡收回(見 retirePublicReview);回傳它的結果。
async function setBookHidden(book, hidden, consent = NO_CONSENT) {
  const id = book.id, from = bookDoc(id), to = (hidden ? hiddenCol : booksCol).doc(id);
  if (from.path === to.path) { await from.update({ hidden }); return { removed: 0 }; }   // 還留在 books 的舊隱藏書要公開 → 原地改
  const run = { got: { removed: 0 } };   // 回應掉了 SDK 會自動重跑,第二次已經沒有書評可收 → 只記「真的有收回」的那一次
  const mv = { book, hidden, done: false };
  movingBooks.set(id, mv);
  applyShelf();
  try {
    await withTimeout(db.runTransaction(async tx => {
      const src = await tx.get(from), dst = await tx.get(to);
      const snap = src.exists ? src : dst;   // 只剩目標那邊有 = 其實已經搬好了(回應掉了自動重跑,或別的分頁先做了)
      if (!snap.exists) throw Object.assign(new Error("Book not found"), { code: "not-found" });
      const got  = hidden ? await retirePublicReview(tx, snap, consent, true) : { removed: 0 };
      const data = { ...snap.data(), hidden };
      if (got.rating) data.rating = got.rating;
      if (got.moved)  delete data.notes;     // 舊筆記已經併進 bookNotes
      tx.set(to, data);
      if (src.exists) tx.delete(from);
      if (got.removed > 0) run.got = got;
    }));
  } catch (e) {
    if (movingBooks.get(id) === mv) {
      movingBooks.delete(id);
      if (hidden && outcomeUnknown(e) && !lateHides.get(id)?.got.removed) lateHides.set(id, run);   // 重按時,書評可能是前一次搬走的
    }
    applyShelf();
    if (hidden && e.code === "permission-denied" && !(await ownPublicReviews(book)).length) {   // 規則還沒上線 → 舊做法
      await from.update({ hidden });
      return run.got;
    }
    throw e;
  }
  lateHides.delete(id);
  if (movingBooks.get(id) !== mv) return run.got;   // 期間登出 / 換帳號 / 刪書
  mv.done = true;
  if (run.got.rating) mv.book = { ...book, rating: run.got.rating };   // 監聽到之前,畫面上先用新的星等
  applyShelf();
  if (!hiddenUnsub) startHiddenListener();   // 之前被拒、現在寫得進去 = 規則剛上線 → 重開監聽
  setTimeout(() => {                         // 保險:snapshot 一直沒對上也不留殘影
    if (movingBooks.get(id) === mv) { movingBooks.delete(id); applyShelf(); }
  }, 10000);
  return run.got;
}
// 這個錯誤之後,寫入有沒有生效說不準(逾時、斷線、伺服器忙)。其他的是我們自己擋下或被拒,一定沒寫
function outcomeUnknown(e) {
  return !["review-text", "review-old", "note-full", "not-ready", "not-found", "permission-denied", "signed-out"].includes(e.code);
}
// 不知道成敗的隱藏,監聽看到它真的隱藏了 → 補上收尾,也讓他知道
function finishLateHides() {
  for (const [id, run] of lateHides) {
    const b = allBooks.find(x => x.id === id);
    if (!b || !b.hidden || movingBooks.has(id)) continue;
    lateHides.delete(id);
    if (hidAsk && hidAsk.hide && hidAsk.books[0]?.id === id) {   // 詢問視窗還開著 → 不必再問了
      const m = document.getElementById("hidRevModal");
      hidAsk.books = []; hidAsk.same = [];
      if (m.classList.contains("open") && !m.dataset.busy) closeSheet("hidRevModal");
    }
    showNote(t(run.got.moved ? "This book is now hidden. Your review was moved to your private notes." : "This book is now hidden."), t(NOT_SURE));
    if (diffNote(run.got)) showNote(diffNote(run.got));
    afterHide(b);
  }
}
const NOT_SURE = "Not sure yet whether this was saved. The connection is slow. Check again in a moment before retrying.";

// ── 隱藏的書不留公開評分 / 書評 ──
// 原則:一本書不能同時「隱藏」又「留著公開書評」。隱藏書的評分只寫自己的書架。
function codedError(code) { return Object.assign(new Error(t("Couldn't save — please try again.")), { code }); }
// 斷線或卡住時不要一直等;逾時一律當失敗(之後就算成功也沒關係,交易是整筆生效,重試也不會重複)
function withTimeout(p, ms = 20000) {
  let timer;
  return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(codedError("timeout")), ms); })])
    .finally(() => clearTimeout(timer));
}

// 一本書現在的書目鑰匙(存著的 + 依書名作者算的)
function currentKeys(b) { return [...new Set([b.catalogKey, catalogKeyFor(b.title, b.author)])].filter(Boolean); }
// 一本書對得到的全部鑰匙:現在的 + 改書名之前的(oldKeys)。舊鑰匙如果是書架上另一本書現在的,就歸那一本。
// 判斷「這則書評 / 動態是不是這本書的」全站都用這一支
function bookKeys(b) {
  const now = currentKeys(b);
  const old = (b.oldKeys || []).filter(k => !now.includes(k));
  return now.concat(old.filter(k => !allBooks.some(x => x.id !== b.id && currentKeys(x).includes(k))));
}
// 純函式:改書名 / 作者之後,這本書要記住哪些舊鑰匙(留最近 8 個);不必改就回 null
function nextOldKeys(cur, next) {
  const now = currentKeys(next), had = cur.oldKeys || [];
  const old = [...new Set([...had, ...currentKeys(cur)])].filter(k => !now.includes(k)).slice(-8);
  return old.join("\n") === had.join("\n") ? null : old;
}

// 自己書架上這本書的評分;同一把鑰匙有好幾本時,先看隱藏的那本
function shelfRating(key) {
  const mine = allBooks.filter(b => b.rating > 0 && bookKeys(b).includes(key));
  return (mine.find(b => b.hidden) || mine[0] || {}).rating || 0;
}

// 隱藏書評分:只寫自己書架上隱藏的那本(同鑰匙有好幾本隱藏的就都寫;沒隱藏的那本不寫,它的文件別人讀得到)
async function saveHiddenRating(key, rating) {
  const mine = allBooks.filter(b => b.hidden && bookKeys(b).includes(key));
  if (!mine.length) throw codedError("not-found");
  const batch = db.batch();
  mine.forEach(b => batch.update(bookDoc(b.id), { rating }));
  await withTimeout(batch.commit());
}

// 搬進私人筆記的書評,第一行標明出處。兩種語言的開頭都要認得(使用者可能換過語言);不用 ★,舊的筆記清理會把它吃掉
const MOVED_REVIEW_RE = /^— (?:My former public review|原本的公開書評)/gm;
function movedReviewBlock(rating, text) {
  return (rating > 0 ? t("— My former public review ({n}/5) —", { n: rating }) : t("— My former public review —")) + "\n" + text;
}
// 純函式:書評接在筆記後面。note = bookNotes 現在的內容,old = 還留在書文件裡、沒搬完的舊筆記
// (兩邊都有又不同時跟 moveNotesOnce 一樣:以 bookNotes 為準,舊的進 replaced 留底)。放不下回 null
function appendReviewNote(note, old, blocks) {
  let notes = note.notes || old, replaced = note.replaced || "";
  if (note.notes && old && old !== note.notes) replaced = [replaced, old].filter(Boolean).join("\n\n");
  for (const b of blocks) {
    if (`\n\n${notes}\n\n`.includes(`\n\n${b}\n\n`)) continue;   // 已經有一模一樣的 → 不重複附加
    notes = notes ? `${notes}\n\n${b}` : b;
  }
  if (notes.length > NOTE_MAX || replaced.length > NOTE_MAX) return null;
  return replaced ? { notes, replaced } : { notes };
}
// 純函式:存筆記時,cur(現在的筆記)裡有 base(打開表單時)沒有的搬移書評 → 接回 next 後面
function keepMovedReviews(base, cur, next) {
  const heads = [...cur.matchAll(MOVED_REVIEW_RE)].map(m => m.index);
  const at = heads.find((h, i) => !base.includes(cur.slice(h, heads[i + 1]).trim()));
  if (at === undefined) return next;
  const tail = cur.slice(at).trim();
  if (next.includes(tail)) return next;
  return next ? `${next}\n\n${tail}` : tail;
}
// 使用者文件上的書評數加減之後是多少(以前的版本算錯過 → 到 0 為止,不變負數)
function countAfter(me, by) { return Math.max(0, ((me.exists && me.data().reviewCount) || 0) + by); }
function hasReviewText(r) { return !!String(r.text || "").trim(); }

// 這本書目前自己公開的評分 / 書評:[{ key, data, viaOld }],viaOld = 用改名前的舊鑰匙找到的(直接問伺服器;斷線會丟錯,不能當成「沒有」)
async function ownPublicReviews(book) {
  const uid = currentUser.uid, keys = bookKeys(book);
  const snaps = await withTimeout(Promise.all(keys.map(key =>
    db.collection("catalog").doc(key).collection("reviews").doc(uid).get({ source: "server" }))));
  const now = currentKeys(book);
  return keys.flatMap((key, i) => snaps[i].exists ? [{ key, data: snaps[i].data(), viaOld: !now.includes(key) }] : []);
}

// 本人同意了什麼:text = 可以把公開書評搬進筆記;old = 他說「是同一本」的舊鑰匙。兩件事分開問,同意一件不代表同意另一件
const NO_CONSENT = { text: false, old: [] };

// 交易的一段:收回這本書的公開評分。書評文字接進私人筆記、公開那份刪掉、平均分與 reviewCount 扣回,同一筆交易一起生效,
// 筆記寫不進去就整筆不動。snap = 書的文件;回傳 { removed, rating(書架要改成幾星,0 = 不動), pub / shelf(原本兩邊各幾星),
// moved(有搬文字), left(沒問過本人、沒動的鑰匙) },書文件由呼叫端寫。要先問本人的有兩種:用舊鑰匙找到的、有寫文字的。沒問過時:
// 正要隱藏(hiding)→ 丟錯、整筆不動,呼叫端去問;早就隱藏的書 → 那幾則不動,其他照收
async function retirePublicReview(tx, snap, consent, hiding) {
  const uid = currentUser.uid, book = snap.data(), FV = firebase.firestore.FieldValue, now = currentKeys(book);
  const found = (await Promise.all(bookKeys({ ...book, id: snap.id }).map(async key => {
    const cat = db.collection("catalog").doc(key);
    return { key, viaOld: !now.includes(key), cat: await tx.get(cat), rev: await tx.get(cat.collection("reviews").doc(uid)) };
  }))).filter(r => r.rev.exists);
  const wait = found.filter(r => r.viaOld ? !consent.old.includes(r.key) : !consent.text && hasReviewText(r.rev.data()));
  if (wait.length && hiding) throw codedError(wait.some(r => r.viaOld) ? "review-old" : "review-text");
  const rows = found.filter(r => !wait.includes(r)), left = wait.map(r => r.key);
  if (!rows.length) return { removed: 0, left };
  const revs = rows.map(r => r.rev.data()), written = revs.filter(hasReviewText);
  let note = null, next = null;
  if (written.length) {
    note = await tx.get(notesCol.doc(snap.id));
    next = appendReviewNote(note.data() || {}, String(book.notes || ""), written.map(r => movedReviewBlock(r.rating, r.text)));
    if (!next) throw codedError("note-full");
  }
  const me = await tx.get(db.collection("users").doc(uid));
  if (note) tx.set(note.ref, { ...next, updatedAt: FV.serverTimestamp() }, { merge: true });
  rows.forEach(r => dropReview(tx, r.cat, r.rev));
  tx.set(me.ref, { reviewCount: countAfter(me, -rows.length) }, { merge: true });
  const star = list => list.map(r => r.rev.data().rating).find(n => n > 0) || 0;
  const pub = star(rows.filter(r => !r.viaOld)), shelf = book.rating > 0 ? book.rating : 0;
  return { removed: rows.length, left, moved: written.length > 0, pub, shelf,
           rating: ratingToKeep(shelf, pub, star(rows.filter(r => r.viaOld)), hiding) };
}
// 純函式:收回公開評分時,書架要改成幾星(0 = 不動)。以他當下在畫面上看到的為準:正要隱藏 → 看到的是公開的那個;
// 早就隱藏 → 看到的是書架的,只在書架沒評分時才補。改名前的舊評分(old)只用來補空的
function ratingToKeep(shelf, pub, old, hiding) {
  if (pub && pub !== shelf && (hiding || !shelf)) return pub;
  return shelf || pub ? 0 : old;
}
// 公開和書架的星等不一樣 → 兩個數字都講出來。title 有值 = 書早就隱藏(留書架的),沒有 = 剛按隱藏(留公開的)
function diffNote(got, title) {
  if (!got.pub || !got.shelf || got.pub === got.shelf) return "";
  return title ? t("\"{title}\": your public rating ({pub}/5) was removed. Your shelf rating ({shelf}/5) is kept.", { title, ...got })
               : t("Your public rating ({pub}/5) was removed and saved to your shelf. Your shelf used to say {shelf}/5.", got);
}

// 已經隱藏的書(舊資料):收回公開評分,書留在原處。回傳 retirePublicReview 的結果;書已經不是隱藏的 → null
async function retireHiddenBook(book, consent) {
  const ref = bookDoc(book.id);
  let out = { removed: 0, left: [] };   // 同 setBookHidden:自動重跑時不要被 0 蓋掉
  const gone = await withTimeout(db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || (ref.parent.id === "books" && snap.data().hidden !== true)) return true;   // 剛刪掉或取消隱藏
    const got = await retirePublicReview(tx, snap, consent, false), patch = {};
    if (got.rating) patch.rating = got.rating;
    if (got.moved)  patch.notes = firebase.firestore.FieldValue.delete();
    if (Object.keys(patch).length) tx.update(ref, patch);
    if (got.removed > 0) out = got;
    return false;
  }));
  return gone ? null : out;
}

// 舊資料:改書名時還沒有記舊鑰匙,只能猜。從自己的書評動態找出「書架上沒有任何一本對得到」的鑰匙,
// 公開書評還在、而且 ISBN 相同或作者相同的 → 是候選,要問本人。docs = 自己的動態。回傳 [{ book, key, data, title, viaOld:false }]
async function legacyCandidates(books, docs) {
  if (!books.length) return [];
  const uid = currentUser.uid, shelf = new Set(allBooks.flatMap(b => bookKeys(b)));
  const loose = [...new Set(docs.map(d => d.data()).filter(a => a.type === "review" && a.bookKey && !shelf.has(a.bookKey)).map(a => a.bookKey))];
  const keys = legacyKeysToCheck(loose, books);
  const out = [];
  for (let i = 0; i < keys.length && out.length < 20; i += 20) {   // 限制的是問幾題,不是查幾把:書評早就刪掉、只剩動態的不能佔名額
    const rows = await withTimeout(Promise.all(keys.slice(i, i + 20).map(async key => {
      const cat = db.collection("catalog").doc(key), rev = await cat.collection("reviews").doc(uid).get({ source: "server" });
      return rev.exists ? { key, data: rev.data(), cat: (await cat.get({ source: "server" })).data() || {} } : null;
    })));
    out.push(...books.flatMap(book => rows.filter(r => r && maybeSameBook(book, r.key, r.cat))
      .map(r => ({ book, key: r.key, data: r.data, title: r.cat.title || r.key, viaOld: false }))));
  }
  return out.slice(0, 20);
}
// 純函式:先查哪幾把。鑰匙的後半就是作者 → 作者對得上的先查、全部都查;其餘只能靠 ISBN,最多 20 把
function legacyKeysToCheck(keys, books) {
  const ends = [...new Set(books.map(b => catalogKeyFor("", b.author)))].filter(e => e.length > 1);
  keys = keys.filter(k => !books.every(b => (b.notKeys || []).includes(k)));   // 都回答過「不是」的不佔名額 → 下次輪到後面的
  const likely = keys.filter(k => ends.some(e => k.endsWith(e)));
  return [...likely, ...keys.filter(k => !likely.includes(k)).slice(0, 20)];
}
// 純函式:書目 cat 會不會是 book 改名之前的那一本(只是候選,一定要問本人)
function maybeSameBook(book, key, cat) {
  if ((book.notKeys || []).includes(key)) return false;   // 他回答過不是
  const isbn = normIsbn13(book.isbn13), who = a => catalogKeyFor("", a).slice(1);
  return (!!isbn && isbn === normIsbn13(cat.isbn13)) || (!!who(book.author) && who(book.author) === who(cat.author));
}
// 舊鑰匙找到的書評 → 要問「是不是同一本」的題目(書名去書目查)
async function oldReviewQuestions(book, revs) {
  return Promise.all(revs.filter(r => r.viaOld).map(async r => {
    const cat = await withTimeout(db.collection("catalog").doc(r.key).get({ source: "server" }));
    return { ...r, book, title: (cat.exists && cat.data().title) || r.key };
  }));
}

// 隱藏書檢查過的記號(這台裝置):書 id -> 時間。只有「伺服器確認沒有公開書評」而且「動態也刪乾淨」才寫
const HIDDEN_OK_MS = 86400 * 1000;   // 一天內不重查
function hiddenMarks(uid) { try { return JSON.parse(localStorage.getItem("hiddenRevOk:" + uid)) || {}; } catch (_) { return {}; } }
function saveHiddenMarks(uid, m) { try { localStorage.setItem("hiddenRevOk:" + uid, JSON.stringify(m)); } catch (_) {} }

// 每次登入一次:隱藏的書如果還留著公開評分(以前的版本留下的)→ 只有星等的直接收回,有文字的問本人;
// 動態牆上的也一起收掉。查過沒問題的書一天內不重查(每本要花 1~2 次讀取);force = 剛發現有漏網的,全部重查。
let hiddenSweepTried = false;
async function sweepHiddenReviewsOnce(force) {
  if (!currentUser || !notesMoveReady || !booksSnapDocs || !hiddenAnswered || !hiddenUnsub || !notesAnswered || hiddenMoveBusy) return;
  if (hiddenSweepTried && !force) return;
  hiddenSweepTried = true;
  dropHiddenFav();
  const uid = currentUser.uid, col = hiddenCol, ok = hiddenMarks(uid);
  const still = () => currentUser?.uid === uid && hiddenCol === col;
  const fresh = id => !force && Date.now() - (ok[id] || 0) < HIDDEN_OK_MS;
  const todo  = allBooks.filter(b => b.hidden && !fresh(b.id) && !movingBooks.has(b.id));
  const ask = [], clean = [], diffs = [], live = new Set();   // live = 還有公開書評的鑰匙;diffs = 兩邊星等不同,各講一句(最多 3 本,其餘算進本數)
  let same = [];   // 要問「是不是同一本」的
  let n = 0;
  for (let i = 0; i < todo.length; i += 10) {
    await Promise.all(todo.slice(i, i + 10).map(async b => {
      try {
        const revs = await ownPublicReviews(b);
        if (!still()) return;
        const old = await oldReviewQuestions(b, revs), now = revs.filter(r => !r.viaOld);
        same.push(...old); old.forEach(r => live.add(r.key));
        if (now.some(r => hasReviewText(r.data))) { ask.push(b); now.forEach(r => live.add(r.key)); return; }
        const got = now.length ? await retireHiddenBook(b, NO_CONSENT) : { removed: 0, left: [] };
        if (!got) return;
        if (got.removed) { if (diffs.length < 3 && diffNote(got, b.title)) diffs.push(diffNote(got, b.title)); else n++; }
        const late = got.left.filter(k => !old.some(r => r.key === k));   // 查完到寫入之間,別的分頁剛寫了文字 → 也要問
        late.forEach(k => live.add(k));
        (late.length ? ask : clean).push(b);
      } catch (e) {
        console.warn("sweepHidden:", e.code || e);   // 下次登入再試
      }
    }));
    if (!still()) return;
  }
  // 等他回答的書:現在書名的讀完 / 正在讀照刪,書評動態跟還公開著的書評一致,先不動
  let docs = null;
  try { if (todo.length) docs = await ownActivityDocs(uid); } catch (e) { console.warn("sweepHidden activity:", e.code || e); }
  if (!still()) return;
  const purged = !!docs && await purgeHiddenActivity([...clean, ...ask], [...live], docs);
  let guessed = !!docs;
  try { if (docs) { const more = await legacyCandidates([...clean, ...ask], docs); same.push(...more); guessed = more.length < 20; } } catch (e) { guessed = false; console.warn("sweepHidden old titles:", e.code || e); }
  if (!still()) return;
  const marks = hiddenMarks(uid), keep = {};   // 重讀一次:等的時候按了隱藏的書,記號會被拿掉
  allBooks.forEach(b => { if (b.hidden && marks[b.id]) keep[b.id] = marks[b.id]; });
  todo.forEach(b => delete keep[b.id]);
  if (purged && guessed) clean.forEach(b => { if (!same.some(q => q.book.id === b.id)) keep[b.id] = Date.now(); });   // 還有問題沒回答的 → 下次再查
  saveHiddenMarks(uid, keep);
  if (n) showNote(t("Public ratings were removed from {n} hidden books. Your own ratings are kept.", { n }));
  diffs.forEach(d => showNote(d));
  if (!ask.length && !same.length) return;
  maybeShowFirstBookPrivacyNotice();   // 該跳的登入提示先跳,下面再排隊等它關掉
  if (!await whenQuiet(still, force)) return;
  const stays = b => allBooks.some(x => x.id === b.id && x.hidden);   // 等的時候可能取消隱藏 / 刪掉了
  const left = ask.filter(stays);
  if (left.length) {
    openHidAsk(left, false);
    if (!same.length || !await whenQuiet(still, force)) return;
  }
  same = same.filter(q => stays(q.book)).slice(0, 3);   // 一次登入最多問 3 題,其餘下次
  if (same.length) openHidAsk([same[0].book], false, same);
}

// 等畫面上沒有任何彈窗、而且安靜一秒(有些彈窗要隔一趟網路才跳),再輪到自己 → 不會疊在一起。
// overDetail = 剛從書頁送出就發現的,要馬上問 → 開著的書頁不算
async function whenQuiet(still, overDetail) {
  const busy = `.modal-overlay.open${overDetail ? ":not(#detailModal)" : ""}, .bsr-overlay.open, .more-menu.open, body.side-open`;
  for (let calm = 0; calm < 4;) {
    await new Promise(r => setTimeout(r, 250));
    if (!still()) return false;
    calm = document.querySelector(busy) ? 0 : calm + 1;
  }
  return true;
}

// 每次登入一次:把還留在 books 的 hidden:true 搬進 hiddenBooks。同一批 set+delete,中斷也不會兩邊都沒有。
// 等 hiddenBooks 監聽成功才搬(= 規則已上線);被拒就不搬,這次登入不再試。
async function migrateHiddenOnce() {
  if (hiddenMigrated || !booksSnapDocs || !hiddenAnswered || !hiddenUnsub) return;
  const docs = booksSnapDocs.filter(d => d.data().hidden === true && !d.metadata.hasPendingWrites && !movingBooks.has(d.id));
  if (!docs.length) return;
  hiddenMigrated = true;
  hiddenMoveBusy = true;
  const src = booksCol, dst = hiddenCol;
  try {
    for (let i = 0; i < docs.length; i += 200) {
      if (hiddenCol !== dst || !booksSnapDocs) return;   // 期間登出 / 換了帳號
      const chunk = new Set(docs.slice(i, i + 200).map(d => d.id));
      // 用「此刻」最新的 snapshot 資料搬:等前一批時被改過、刪掉或取消隱藏的都不會被舊資料蓋回去
      const live  = booksSnapDocs.filter(d => chunk.has(d.id) && d.data().hidden === true && !movingBooks.has(d.id));
      if (!live.length) continue;
      const batch = db.batch();
      for (const d of live) {
        if (!hiddenIds.has(d.id)) batch.set(dst.doc(d.id), { ...d.data(), hidden: true });   // 兩邊都有 → 以隱藏那份為準,只刪舊的
        batch.delete(src.doc(d.id));
      }
      await batch.commit();
    }
  } catch (e) { console.warn("migrateHidden:", e.code || e); }
  finally {
    if (hiddenCol === dst) { hiddenMoveBusy = false; moveNotesOnce(); sweepHiddenReviewsOnce(); }
  }
}

// 某把書目鑰匙是不是自己藏起來的書(隱藏書不發公開動態)
function isHiddenKey(key) {
  return !!key && allBooks.some(b => b.hidden && bookKeys(b).includes(key));
}

// 自己全部的公開動態(直接問伺服器:斷線會丟錯,不會被當成「沒有」)。只用 uid 一個條件,不必建複合索引
async function ownActivityDocs(uid) {
  return (await withTimeout(db.collection("activity").where("uid", "==", uid).get({ source: "server" }))).docs;
}
// 按隱藏時找「改名前的舊書評」用:十分鐘內沿用同一份,連續隱藏很多本才不會每本都把全部動態讀一遍。
// 只拿來找候選(書評還在不在,每次都重新問伺服器);漏掉剛寫的,下次登入的檢查會補
let recentActivity = null;
async function recentActivityDocs(uid) {
  if (!recentActivity || recentActivity.uid !== uid || Date.now() - recentActivity.at > 600000)
    recentActivity = { uid, docs: await ownActivityDocs(uid), at: Date.now() };
  return recentActivity.docs;
}
// 自己關於這幾把鑰匙的動態(兩個相等條件,不必建複合索引)
async function ownActivityOf(uid, keys) {
  const snaps = await withTimeout(Promise.all([...keys].map(key =>
    db.collection("activity").where("uid", "==", uid).where("bookKey", "==", key).get({ source: "server" }))));
  return snaps.flatMap(s => s.docs);
}
// 刪掉一批自己的動態,等伺服器確認;中途換了帳號就停
async function dropActivity(uid, docs) {
  for (let i = 0; i < docs.length; i += 400) {
    if (currentUser?.uid !== uid) throw codedError("signed-out");
    const batch = db.batch();
    docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
    await withTimeout(batch.commit());
  }
  const ids = new Set(docs.map(d => d.id)), kept = feedCache.filter(a => !ids.has(a.id));
  if (kept.length !== feedCache.length) {
    feedCache = kept;
    if (currentView === "feed") renderFeed();
  }
}
// 隱藏的書不留公開動態。live = 公開書評還在(等本人回答)的鑰匙:書評動態先不動;改名前的舊鑰匙還沒確認是不是這本書,三種都先不動。
// docs = 剛查過的全部動態(沒給就只查這幾本的)。回傳有沒有刪乾淨;失敗不吵,沒寫記號的書下次登入會再試
async function purgeHiddenActivity(books, live, docs) {
  if (!currentUser) return false;
  if (!books.length) return true;
  const uid = currentUser.uid, keys = new Set(books.flatMap(b => bookKeys(b))), now = new Set(books.flatMap(b => currentKeys(b)));
  try {
    docs = docs || await ownActivityOf(uid, keys);
    await dropActivity(uid, docs.filter(d => hiddenActivityToDrop(d.data(), keys, live, now)));
    return true;
  } catch (e) { console.warn("purgeHiddenActivity:", e.code || e); return false; }
}
// 純函式:這則動態該不該跟著隱藏的書收掉
function hiddenActivityToDrop(a, keys, live, now) {
  return keys.has(a.bookKey) && (!live.includes(a.bookKey) || (a.type !== "review" && now.has(a.bookKey)));
}

// 匿名計數:手動加一本書(before = 加之前書架本數;書架還沒載完就不判斷第一本/第五本)
function trackBookAdd(before, loaded) {
  if (!window.cstat) return;
  cstat.track("book_add");
  cstat.action();
  if (!loaded) return;
  if (before === 0) cstat.track("first_book");
  cstat.five(before, before + 1);
}

// 每月一次的書架回填:缺封面 / 缺流行度 / 缺 ISBN 的書走書目代理補齊(代理有快取,配額壓力小)。
// 上次跑的日期記在 localStorage(每台裝置各自算;最壞就是多跑幾次,每一步都是冪等的:有值就不覆蓋)。
// 一批最多 150 本保護 Google Books 配額;寫入會觸發 onSnapshot,靠 backfillChecked 擋住重入。
let backfillChecked = false;
function maybeMonthlyBackfill() {
  if (backfillChecked || !currentUser || !allBooks.length || coverFetchRunning || importPhase !== "idle") return;
  backfillChecked = true;
  const key = "coverBackfill:" + currentUser.uid;
  let last = 0;
  try { last = parseInt(localStorage.getItem(key) || "0", 10) || 0; } catch {}
  if (Date.now() - last < 30 * 86400 * 1000) return;
  try { localStorage.setItem(key, String(Date.now())); } catch {}
  queueCoverFetch(allBooks, true, { limit: 150 });
}

// 書架出現第一本書時，提醒「公開」狀態的使用者：你的書庫目前公開、可改私密。
// 只對「預設公開」時期註冊的人跳，且一輩子只跳一次(profile 旗標 shelfPublicNoticeSeen;2026-12 起的新帳號在選擇彈窗就設好了)。
function maybeShowFirstBookPrivacyNotice() {
  if (!currentUser || allBooks.length < 1) return;
  if (!myProfile || myProfile.shelfPublic !== true) return;   // 私密的人不必提醒
  if (myProfile.shelfPublicNoticeSeen) return;                // 已看過 → 不再跳
  myProfile.shelfPublicNoticeSeen = true;                     // 先設記憶體旗標，擋住快照連發重複跳
  const m = document.getElementById("shelfPublicNoticeModal");
  if (m) m.classList.add("open");
  db.collection("users").doc(currentUser.uid)
    .set({ shelfPublicNoticeSeen: true }, { merge: true })
    .catch(() => {});                                          // 持久化：跨裝置也只跳一次
}

// ── 舊書庫自動匯入已移除（多人版修正）──
//   原本會在「每個新用戶」第一次登入時，問要不要把舊的 189 本複製進他帳號，
//   這在多人版是錯的：新用戶書庫就該是 0，自己匯入或輸入。
//   那 189 本舊書保留在 Firestore，Phase B 會拿來當「共享書目」的種子。

// ══════════════════════════════════════════
//  PHASE B-1 — 共享書庫 catalog + 使用者檔案
// ══════════════════════════════════════════

// 產生 catalog 鑰匙：正規化「書名+作者」（支援中英日文，去空白/標點/大小寫）
function catalogKeyFor(title, author) {
  const norm = s => (s || "")
    .toString()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")        // 去除重音記號
    .replace(/[^\p{L}\p{N}]+/gu, "");        // 只留字母與數字（Unicode）
  const k = (norm(title) + "_" + norm(author)).slice(0, 400);
  return k || "unknown";
}

// ISBN 正規化:剝掉 Goodreads 的 ="978…" 包裝與連字號,ISBN-10 轉 13,檢查碼不對就回空字串。
// ISBN 是「同一本書」唯一可靠的鑰匙(書名/作者字串會因譯名、拼音、副標而分裂成好幾份 catalog)。
function normIsbn13(raw) {
  const s = String(raw || "").replace(/[^0-9Xx]/g, "").toUpperCase();
  if (s.length === 13) return validISBN13(s) ? s : "";
  if (s.length === 10) return validISBN10(s) ? isbn10to13(s) : "";
  return "";
}
// 匯入去重用的書名鑰匙(只看書名;跟 catalogKeyFor 同一套正規化,標點/空白/大小寫不敏感)
function normTitleKey(title) { return catalogKeyFor(title, "").replace(/_$/, ""); }
// 兩個書名是否指同一本:正規化後相等,或只差「副標」(長的以短的開頭、緊接冒號/括號/破折號)。
// 單純空格接下一個字不算(Dune ≠ Dune Messiah),否則會把系列作的 ISBN 誤塞給第一集。
function sameTitle(a, b) {
  const x = normTitleKey(a), y = normTitleKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const ra = String(a || "").trim().toLowerCase(), rb = String(b || "").trim().toLowerCase();
  const [s, l] = ra.length <= rb.length ? [ra, rb] : [rb, ra];
  return l.startsWith(s) && /^\s*[:：(（\-–—|]/.test(l.slice(s.length));
}

// 洗掉 Google Books 簡介裡夾帶的 HTML 標籤,只留純文字;
// 太短的多半是「Originally published: ...」之類的出版 metadata,不是真簡介 → 不採用
function cleanDesc(d) {
  const txt = String(d || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .trim();
  return txt.length >= 60 ? txt : "";
}

// 把一本書 upsert 進共享 catalog（匿名，不含任何使用者資訊）。
// 有 ISBN 時先用 ISBN 找既有書目:同一本書的另一個譯名/作者拼音版本會被指回同一份 catalog
//(相容度才算得到「共讀」);沒命中才用書名+作者鑰匙。既有書目缺 isbn13 就順手補上,之後別人再匯入就對得起來。
// 簡介不從這裡寫:Google 圖書的簡介全文不存,只有維基百科的會存(見 loadDescription)。
async function upsertCatalog(book) {
  let key = catalogKeyFor(book.title, book.author);
  const isbn13 = normIsbn13(book.isbn13);
  if (isbn13) {
    try {
      const hit = await db.collection("catalog").where("isbn13", "==", isbn13).limit(1).get();
      if (!hit.empty) key = hit.docs[0].id;
    } catch (e) { console.warn("catalog isbn lookup failed:", e); }
  }
  const ref = db.collection("catalog").doc(key);
  try {
    const snap = await ref.get();
    if (!snap.exists) {
      await ref.set({
        title:      book.title  || "",
        author:     book.author || "",
        genre:      book.genre  || "",
        totalPages: book.totalPages || 0,
        cover:      book.cover  || "",
        isbn13,
        ratingCount: 0,
        ratingSum:   0,
        createdAt:  firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt:  firebase.firestore.FieldValue.serverTimestamp(),
      });
    } else {
      // 已存在：只補「原本沒有的封面/ISBN」，絕不覆蓋評分聚合
      const cur   = snap.data();
      const patch = { updatedAt: firebase.firestore.FieldValue.serverTimestamp() };
      if (!cur.cover && book.cover) patch.cover = book.cover;
      if (!cur.isbn13 && isbn13)    patch.isbn13 = isbn13;
      await ref.set(patch, { merge: true });
    }
  } catch (e) { console.warn("catalog upsert failed:", e); }
  return key;
}

// 四碼鑑別碼(0000–9999):同名使用者靠它區分，全站顯示成 name#tag
function genTag() {
  return String(Math.floor(Math.random() * 10000)).padStart(4, "0");
}
// 輕量查重:撈同名使用者已用掉的 tag 盡量避開;查詢失敗(規則/網路)就退回純隨機(碰撞機率極低)
async function uniqueTag(name) {
  let tag = genTag();
  try {
    const snap = await db.collection("users").where("displayName", "==", name).limit(50).get();
    const used = new Set(snap.docs.map(d => d.data().tag).filter(Boolean));
    for (let i = 0; i < 20 && used.has(tag); i++) tag = genTag();
  } catch (e) { /* 退回純隨機 */ }
  return tag;
}
// 顯示名:有鑑別碼就接 #tag
function fmtName(p) {
  if (!p) return "Reader";
  const n = p.displayName || "Reader";
  return p.tag ? `${n}#${p.tag}` : n;
}
// 去正規化資料(評論/動態/討論)用:名稱 + 可選 #tag(舊資料沒 tag 就只顯示名稱)
function nameTag(name, tag) { return tag ? `${name || "Reader"}#${tag}` : (name || "Reader"); }
// 寫入去正規化資料時要帶上的本人鑑別碼(沒有就 null)
function myTag() { return (myProfile && myProfile.tag) || null; }
// 本人頭像來源:一律以 profile photoURL 為準(自訂 base64 頭像也走這裡),退回 Auth 照片
function myPhoto() { return (myProfile && myProfile.photoURL) || (currentUser && currentUser.photoURL) || ""; }

// 把使用者選的圖在瀏覽器端壓成小頭像(最長邊 128px、JPEG)→ 回傳 base64 data URL
// 這樣頭像直接存進 Firestore profile,免開 Firebase Storage / 免 Blaze 綁卡
function resizeImageToDataURL(file, maxSide = 128, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let w = img.naturalWidth, h = img.naturalHeight;
      const scale = Math.min(1, maxSide / Math.max(w, h));
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      try { resolve(canvas.toDataURL("image/jpeg", quality)); }
      catch (e) { reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("image load failed")); };
    img.src = url;
  });
}
// ensureProfile 拿到(含 tag 的)profile 後,把右上角名字補上 #tag、頭像換成 profile 的 photoURL
function refreshIdentityUI() {
  const nameEl = document.getElementById("userDisplayName");
  const avEl   = document.getElementById("userAvatarSm");
  if (nameEl) nameEl.textContent = fmtName(myProfile);
  if (avEl) {
    const url = myProfile.photoURL || (currentUser && currentUser.photoURL) || "";
    const nm  = myProfile.displayName || "R";
    if (url) avEl.innerHTML = `<img src="${url}" alt="${escHtml(nm)}" />`;
    else     avEl.textContent = nm.slice(0, 2).toUpperCase();
  }
}

// 確保使用者公開檔案存在（顯示名稱/頭像/隱私開關；email 不放這裡）
async function ensureProfile(user) {
  const ref = db.collection("users").doc(user.uid);
  const base = {
    displayName: user.displayName || (user.email ? user.email.split("@")[0] : "Reader"),
    photoURL:    user.photoURL || "",
  };
  try {
    const snap = await ref.get();
    if (!snap.exists) {
      const init = {
        ...base,
        tag:          await uniqueTag(base.displayName),  // 四碼鑑別碼
        bio:          "",
        discord:      "",
        discordPublic: true,  // Discord 是否在公開檔案顯示(預設開)
        favBook:      null,   // 年度最愛的書 {key,title,cover}
        shelfPublic:  false,  // 新帳號先私密,由本人在選擇彈窗決定(2026-12)
        showReading:  false,
        visibilityChosen: false,   // 只有新帳號有這欄;舊帳號沒有 → 永遠不會被問
        followerCount: 0,     // 初始化 → discovery 的 orderBy(followerCount) 才排得到
        reviewCount:   0,
        createdAt:    firebase.firestore.FieldValue.serverTimestamp(),
      };
      await ref.set(init);
      myProfile = init;
      window.cstat && cstat.track("signup");
    } else {
      const d = snap.data();
      const patch = { ...base };               // 只更新名稱/頭像，不動隱私開關
      if (d.followerCount == null) patch.followerCount = 0;   // 自我修復:補上缺的計數欄
      if (d.reviewCount   == null) patch.reviewCount   = 0;   //  → 公開後在 discovery 排得到
      if (d.tag == null) patch.tag = await uniqueTag(d.displayName || base.displayName);  // 老帳號補鑑別碼
      await ref.set(patch, { merge: true });
      myProfile = { ...d, ...patch };
    }
    refreshIdentityUI();
    applySortPref();   // 套用雲端記住的書架排序(跨裝置同步)
    maybeAskVisibility();
    pruneOwnActivity(user.uid);   // 不等它:早就設成私密、但不會再進設定的舊帳號,登入時順手清乾淨
  } catch (e) { console.warn("ensureProfile failed:", e); }
}

// 一次性：把使用者現有書架的書補進 catalog（冪等，用 profile 的 catalogSeeded 旗標守門）
async function backfillCatalog(uid) {
  const profRef = db.collection("users").doc(uid);
  try {
    const prof = await profRef.get();
    if (prof.exists && prof.data().catalogSeeded) return;
    const docs = await getAllBookDocs();
    for (const d of docs) {
      const b   = d.data();
      const key = await upsertCatalog(b);
      if (!b.catalogKey) d.ref.update({ catalogKey: key }).catch(() => {});
    }
    await profRef.set({ catalogSeeded: true }, { merge: true });
    if (docs.length) console.log(`[catalog] 已把 ${docs.length} 本書補進共享書庫`);
  } catch (e) { console.warn("backfillCatalog failed:", e); }
}

// 一次性（僅限站長本人）：把舊書 notes 裡的 ★ 星等，轉成社群評分種子。
//   只認 SEED_OWNER_UID，避免測試帳號（持有 189 本複製品）污染評分。
const SEED_OWNER_UID = "oIogb2mbGdNPAZHvue0XMhOAi863";
async function migrateRatingsOnce(uid) {
  if (uid !== SEED_OWNER_UID) return;
  const profRef = db.collection("users").doc(uid);
  try {
    const prof = await profRef.get();
    if (prof.exists && prof.data().ratingsMigrated) return;   // 已遷移過
    const displayName = (prof.exists && prof.data().displayName) || "Reader";
    const photoURL    = (prof.exists && prof.data().photoURL)    || "";
    const snap  = await booksCol.get();   // 這裡會寫「公開評分」→ 刻意不含隱藏書
    const notes = await getOwnNotes();
    let migrated = 0;
    for (const d of snap.docs) {
      const b     = d.data();
      if (b.hidden) continue;
      const stars = ((notes.get(d.id) || b.notes || "").match(/★/g) || []).length;   // 數實心星 = 星等
      if (stars < 1) continue;
      const key   = b.catalogKey || catalogKeyFor(b.title, b.author);
      // 用「讀完日期」當評分時間（沒有就用現在）
      let createdAt = firebase.firestore.FieldValue.serverTimestamp();
      if (b.finishDate) {
        const dt = new Date(b.finishDate);
        if (!isNaN(dt.getTime())) createdAt = firebase.firestore.Timestamp.fromDate(dt);
      }
      await applyReviewToCatalog(key, uid, {
        uid, reviewerName: displayName, rating: stars, text: "",
        readPercent: null, photoURL, createdAt,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        seededFromNotes: true,
      });
      migrated++;
    }
    await profRef.set({ ratingsMigrated: true }, { merge: true });
    if (migrated) console.log(`[ratings] 已把 ${migrated} 本書的星等轉成社群評分種子`);
  } catch (e) { console.warn("migrateRatingsOnce failed:", e); }
}

// ── Sign Out ──
document.getElementById("signOutBtn").addEventListener("click", () => {
  if (confirm(t("Are you sure you want to sign out?"))) { userInitiatedSignOut = true; auth.signOut(); }
});

// ── Auth Modal 邏輯 ──
let authMode = "signin";

document.querySelectorAll(".auth-tab").forEach(tab => {
  tab.addEventListener("click", () => {
    authMode = tab.dataset.mode;
    document.querySelectorAll(".auth-tab").forEach(t => t.classList.remove("active"));
    tab.classList.add("active");

    const isSignup = authMode === "signup";
    document.getElementById("authConfirmWrap").style.display    = isSignup ? "" : "none";
    document.getElementById("authDisplayNameWrap").style.display = isSignup ? "" : "none";
    document.getElementById("authTermsWrap").style.display       = isSignup ? "flex" : "none";
    document.getElementById("authSubmitBtn").textContent         = isSignup ? "Create Account" : "Sign In";
    document.getElementById("forgotPasswordBtn").style.display   = isSignup ? "none" : "";
    document.getElementById("authPassword").autocomplete = isSignup ? "new-password" : "current-password";
    clearAuthError();
  });
});

// Google 登入
document.getElementById("googleSignInBtn").addEventListener("click", async () => {
  const provider = new firebase.auth.GoogleAuthProvider();
  try {
    await auth.signInWithPopup(provider);
  } catch (e) {
    if (e.code !== "auth/popup-closed-by-user") {
      showAuthError(getAuthErrorMessage(e.code));
    }
  }
});

// Email 登入 / 註冊
document.getElementById("authSubmitBtn").addEventListener("click", handleAuthSubmit);
["authEmail","authPassword","authConfirmPassword","authDisplayName"].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.addEventListener("keydown", e => { if (e.key === "Enter") handleAuthSubmit(); });
});

async function handleAuthSubmit() {
  const email    = document.getElementById("authEmail").value.trim();
  const password = document.getElementById("authPassword").value;
  clearAuthError();

  if (!email || !password) { showAuthError("Please enter email and password."); return; }

  const btn = document.getElementById("authSubmitBtn");
  btn.disabled = true;
  btn.textContent = "...";

  try {
    if (authMode === "signup") {
      const confirmPw    = document.getElementById("authConfirmPassword").value;
      const displayName  = document.getElementById("authDisplayName").value.trim();
      if (password !== confirmPw) {
        showAuthError("Passwords do not match."); return;
      }
      if (password.length < 6) {
        showAuthError("Password must be at least 6 characters."); return;
      }
      if (!document.getElementById("authAgreeTerms").checked) {
        showAuthError(t("Please agree to the Terms of Use and Privacy Policy to continue.")); return;
      }
      const cred = await auth.createUserWithEmailAndPassword(email, password);
      if (displayName) await cred.user.updateProfile({ displayName });
      // 寄驗證信；onAuthStateChanged 會接手把新帳號擋進待驗證關卡
      cred.user.sendEmailVerification().catch(() => {});
    } else {
      await auth.signInWithEmailAndPassword(email, password);
    }
  } catch (e) {
    showAuthError(getAuthErrorMessage(e.code));
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === "signup" ? "Create Account" : "Sign In";
  }
}

// 忘記密碼
document.getElementById("forgotPasswordBtn").addEventListener("click", async () => {
  const email = document.getElementById("authEmail").value.trim();
  if (!email) { showAuthError("Enter your email address first."); return; }
  try {
    await auth.sendPasswordResetEmail(email);
    showAuthError("✓ Password reset email sent! Check your inbox.", true);
  } catch (e) {
    showAuthError(getAuthErrorMessage(e.code));
  }
});

function showAuthError(msg, isSuccess = false) {
  const el = document.getElementById("authError");
  el.textContent = msg;
  el.style.display = "";
  el.classList.toggle("is-ok", isSuccess);
}
function clearAuthError() {
  const el = document.getElementById("authError");
  el.style.display = "none";
  el.textContent = "";
}
function getAuthErrorMessage(code) {
  const msgs = {
    "auth/user-not-found":        "No account found with this email.",
    "auth/wrong-password":        "Incorrect password.",
    "auth/invalid-credential":    "Incorrect email or password.",
    "auth/email-already-in-use":  "This email is already registered.",
    "auth/invalid-email":         "Invalid email address.",
    "auth/weak-password":         "Password must be at least 6 characters.",
    "auth/too-many-requests":     "Too many attempts. Please try again later.",
    "auth/network-request-failed":"Network error. Check your connection.",
  };
  return msgs[code] || "An error occurred. Please try again.";
}

// ══════════════════════════════════════════
//  RENDER
// ══════════════════════════════════════════

// 「依閱讀狀態」排序的優先序(數字小=排前):正在讀 → TBR → 想讀 → 完成 →（DNF 最後)
const STATUS_SORT = { "Now Reading": 0, "TBR": 1, "Want to Read": 2, "Finished": 3, "DNF": 4 };

function filterBooks() {
  const { status, year, genre, search, format } = currentFilter;
  let books = allBooks.filter(b => {
    if (status !== "all" && b.status !== status) return false;
    if (year   !== "all" && String(b.startYear) !== year) return false;
    if (genre  !== "all" && (b.genre || "").toLowerCase() !== genre.toLowerCase()) return false;
    if (format !== "all" && (b.format || "").toLowerCase() !== format.toLowerCase()) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!(b.title || "").toLowerCase().includes(q) && !(b.author || "").toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const [field, dir] = currentSort.split("_");
  // 進度排序只顯示「正在讀」的書:否則永遠只看到 100% 讀完的(會議結論)
  if (field === "progress") {
    books = books.filter(b => {
      if (b.status === "Now Reading") return true;
      const p = bookPct(b);
      return p !== null && p > 0 && p < 100 && b.status !== "Finished" && b.status !== "DNF";
    });
  }
  books.sort((a, b) => {
    if (field === "status") {
      // 依閱讀狀態分群排;同狀態內照加入日期(新→舊)
      const pa = STATUS_SORT[a.status] ?? 9, pb = STATUS_SORT[b.status] ?? 9;
      if (pa !== pb) return pa - pb;
      return (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0);
    }
    let va, vb;
    if (field === "title" || field === "author") {
      va = (a[field] || "").toLowerCase(); vb = (b[field] || "").toLowerCase();
    } else if (field === "finishDate") {
      va = a.finishDate || ""; vb = b.finishDate || "";
    } else if (field === "progress") {
      va = bookPct(a) ?? -1;
      vb = bookPct(b) ?? -1;
    } else if (field === "totalPages") {
      va = a.totalPages || 0; vb = b.totalPages || 0;
    } else {
      va = a.createdAt?.seconds || 0; vb = b.createdAt?.seconds || 0;
    }
    if (va < vb) return dir === "asc" ? -1 : 1;
    if (va > vb) return dir === "asc" ? 1  : -1;
    return 0;
  });
  return books;
}

function renderGrid() {
  const books = filterBooks();
  bookCountEl.textContent = t(books.length === 1 ? "{n} book" : "{n} books", { n: books.length });

  if (books.length === 0) {
    // 還沒載入完 → 顯示「載入中」,別誤報「沒有書」(bookmark/PWA 開啟的載入空檔最明顯)
    bookGrid.innerHTML = `<div class="empty-state">${booksLoaded ? t("No books found.") : t("Loading...")}</div>`;
    updateShelfNav();
    return;
  }

  bookGrid.innerHTML = books.map(b => {
    const pct = bookPct(b);
    const coverHTML = b.cover
      ? `<div class="book-cover"><img loading="lazy" decoding="async" ${coverAttrs(b.cover)} alt="${escHtml(b.title)}" referrerpolicy="no-referrer" onerror="if(window.__coverFallback(this))return; if(window.__retryProxy(this))return; window.__coverEmpty(this)" /></div>`
      : `<div class="no-cover"><div class="no-cover-icon"></div><div class="no-cover-title">${escHtml(b.title)}</div></div>`;
    return `
      <div class="book-card" data-id="${b.id}">
        ${coverHTML}
        <div class="book-info">
          <div class="book-title">${escHtml(b.title)}</div>
          <div class="book-author">${escHtml(b.author || "")}</div>
          <div class="book-genre">${escHtml(genreLabel(b.genre))}</div>
          ${bookStatusRow(b.status, pct)}
        </div>
      </div>`;
  }).join("");

  bookGrid.querySelectorAll(".book-card").forEach(card => {
    card.addEventListener("click", () => openDetail(card.dataset.id));
  });

  // 渲染完用真實卡片高度修正排數,再同步箭頭/頁碼
  requestAnimationFrame(() => { applyShelfRows(); updateShelfNav(); });
}

// 線條圖示(assets/icons.svg,Lucide);名稱對照 icons.svg 的 id="i-…"。只收寫死的名稱,不要塞使用者資料
function icon(name) {
  return `<svg class="ic" aria-hidden="true"><use href="assets/icons.svg#i-${name}"/></svg>`;
}
// 圖示 + 文字的按鈕:key 是 DICT 的英文 key(記在 data-i18n-key,切語言時會跟著換)
function setIconLabel(el, name, key) {
  el.innerHTML = `${icon(name)}<span data-i18n-key="${escHtml(key)}">${escHtml(t(key))}</span>`;
}

// 書卡底部狀態列:小圓點 + 狀態;讀到一半才接百分比與進度條(固定一行高,不影響排數計算)
function bookStatusRow(status, pct) {
  const mid = pct > 0 && pct < 100;
  return `<div class="book-status-row">${status ? `<span class="status-badge status-${escHtml(status)}">${escHtml(t(status))}</span>` : ""}${mid
    ? `<span class="progress-pct">${pct}%</span><span class="progress-bar"><span class="progress-fill" style="width:${pct}%"></span></span>` : ""}</div>`;
}

// ══ 書架捲動引擎:桌面=橫向書牆(拖曳+慣性+箭頭+頁碼),手機=原生直向捲動 ══
const SHELF_MOBILE = window.matchMedia("(max-width: 600px)");
function shelfHorizontal() { return !SHELF_MOBILE.matches; }

// 直欄排數:依可視高度塞得下幾排(桌面橫向用;手機排版交給 CSS)
// 微縮救排:只差一點點就能塞兩排時(縮 ≤15% 且不低於 ZMIN),自動微縮封面把第二排救回來
// (1080p 實測差距常只有幾 px,排數對瀏覽體驗的影響遠大於封面差幾 px)
function applyShelfRows(grid) {
  grid = grid || bookGrid;   // 預設主書架;公開書架傳 #exploreGrid 進來(同樣吃 --card-w-fit)
  const root = document.documentElement.style;
  const base = getCardW();
  if (!shelfHorizontal()) { root.setProperty("--card-w-fit", base + "px"); return; }
  const cs   = getComputedStyle(grid);
  const gap  = parseFloat(cs.rowGap) || 20;
  const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const innerH = grid.clientHeight - padY;
  // 卡高 = 封面(寬×1.5)+ 資訊區(固定高,量測)+ 邊框等雜項
  const info  = grid.querySelector(".book-info");
  const infoH = info ? info.getBoundingClientRect().height : 150;
  const card  = grid.querySelector(".book-card");
  const extra = card ? Math.max(0, card.getBoundingClientRect().height - card.getBoundingClientRect().width * 1.5 - infoH) : 2;
  const cardH = w => w * 1.5 + infoH + extra;
  let rows  = Math.max(1, Math.floor((innerH + gap) / (cardH(base) + gap)));
  let dispW = base;
  if (rows === 1) {
    const maxH = (innerH + gap) / 2 - gap;                       // 塞兩排時一張卡的高度上限
    const wFit = Math.floor((maxH - infoH - extra) / 1.5);
    if (wFit >= Math.max(ZMIN, Math.round(base * 0.85))) { rows = 2; dispW = wFit; }
  } else {
    // 撐滿救空:排數固定後,把封面放大到剛好填滿高度(上限=縮放值的 +18%,免得架空縮放控制)
    const maxH = (innerH + gap) / rows - gap;
    const wFit = Math.floor((maxH - infoH - extra) / 1.5);
    dispW = Math.max(base, Math.min(wFit, Math.round(base * 1.18), ZMAX));
  }
  root.setProperty("--shelf-rows", rows);
  root.setProperty("--card-w-fit", dispW + "px");
}

// 一欄寬 / 一頁寬(=最接近一個畫面的整欄數)
function shelfColW() {
  const card = bookGrid.querySelector(".book-card");
  const gap  = parseFloat(getComputedStyle(bookGrid).columnGap) || 20;
  return (card ? card.getBoundingClientRect().width : getCardW()) + gap;
}
function shelfPageW() {
  // 欄數取捨去:一頁只算「完整看得到的欄」,翻頁才不會跳過半欄的書
  const cw = shelfColW();
  return Math.max(1, Math.floor(bookGrid.clientWidth / cw)) * cw;
}

// 側邊箭頭 + 頁碼列:跟著捲動位置同步;頁=一個畫面寬
function updateShelfNav() {
  const pg  = document.getElementById("pagination");
  const bar = document.getElementById("shelfBottomBar");
  const prevBtn = document.getElementById("flipPrevBtn");
  const nextBtn = document.getElementById("flipNextBtn");
  const max = bookGrid.scrollWidth - bookGrid.clientWidth;
  if (!shelfHorizontal() || max <= 4) {
    bar.style.display = "none";
    prevBtn.classList.remove("show"); nextBtn.classList.remove("show");
    return;
  }
  prevBtn.classList.toggle("show", bookGrid.scrollLeft > 4);
  nextBtn.classList.toggle("show", bookGrid.scrollLeft < max - 4);
  bar.style.display = "flex";

  // 迷你指示條:寬=可視比例(下限 8% 免得細到看不見),位置=捲動進度
  const thumb = document.getElementById("scrollIndThumb");
  const frac  = Math.max(0.08, bookGrid.clientWidth / bookGrid.scrollWidth);
  thumb.style.width = (frac * 100) + "%";
  thumb.style.left  = (bookGrid.scrollLeft / max) * (1 - frac) * 100 + "%";

  const pageW = shelfPageW();
  const total = Math.max(1, Math.ceil(bookGrid.scrollWidth / pageW));
  let cur = Math.round(bookGrid.scrollLeft / pageW) + 1;
  if (bookGrid.scrollLeft >= max - 4) cur = total;   // 捲到底就算最後一頁
  cur = Math.min(cur, total);
  const key = total + ":" + cur;
  if (pg.dataset.state === key) return;   // 頁數/所在頁沒變就不重建 DOM
  pg.dataset.state = key;

  const show   = new Set([1, total, cur, cur-1, cur+1, cur-2, cur+2].filter(p => p >= 1 && p <= total));
  const sorted = [...show].sort((a, b) => a - b);
  let html = `<button class="page-btn" ${cur===1?"disabled":""} aria-label="${t("Previous page")}" onclick="goShelfPage(${cur-1})">${icon("chevron-left")}</button>`;
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) html += `<span class="page-info">…</span>`;
    html += `<button class="page-btn ${p===cur?"active":""}" onclick="goShelfPage(${p})">${p}</button>`;
    prev = p;
  }
  html += `<button class="page-btn" ${cur===total?"disabled":""} aria-label="${t("Next page")}" onclick="goShelfPage(${cur+1})">${icon("chevron-right")}</button>`;
  html += `<span class="page-info">${cur} / ${total}</span>`;
  pg.innerHTML = html;
}
function goShelfPage(p) {
  const max = bookGrid.scrollWidth - bookGrid.clientWidth;
  bookGrid.scrollTo({ left: Math.max(0, Math.min(max, (p - 1) * shelfPageW())), behavior: "smooth" });
}
let shelfNavPending = false;
bookGrid.addEventListener("scroll", () => {
  if (shelfNavPending) return;
  shelfNavPending = true;
  requestAnimationFrame(() => { shelfNavPending = false; updateShelfNav(); });
}, { passive: true });

// 箭頭:平滑捲一個畫面,並對齊整欄(不會停在半張卡片)
function scrollShelfPage(dir) {
  const cw = shelfColW();
  const target = Math.max(0, Math.round((bookGrid.scrollLeft + dir * shelfPageW()) / cw) * cw);
  bookGrid.scrollTo({ left: target, behavior: "smooth" });
}
document.getElementById("flipNextBtn").addEventListener("click", () => scrollShelfPage(1));
document.getElementById("flipPrevBtn").addEventListener("click", () => scrollShelfPage(-1));

// 滑鼠拖曳捲動 + 放手慣性(桌面橫向、手機直向;觸控由原生處理,不攔截)
let shelfDrag = null, shelfMomentum = 0, suppressCardClick = false;
function stopShelfMomentum() { cancelAnimationFrame(shelfMomentum); }
bookGrid.addEventListener("pointerdown", e => {
  if (e.pointerType !== "mouse" || e.button !== 0) return;
  stopShelfMomentum();
  shelfDrag = { lastX: e.clientX, lastY: e.clientY, lastT: performance.now(), moved: 0, v: 0 };
});
window.addEventListener("pointermove", e => {
  if (!shelfDrag) return;
  const horiz = shelfHorizontal();
  const now = performance.now();
  const d   = horiz ? e.clientX - shelfDrag.lastX : e.clientY - shelfDrag.lastY;
  const dt  = Math.max(1, now - shelfDrag.lastT);
  shelfDrag.v = 0.8 * shelfDrag.v + 0.2 * (d / dt * 16);   // 平滑化的每幀速度
  if (horiz) bookGrid.scrollLeft -= d; else bookGrid.scrollTop -= d;
  shelfDrag.moved += Math.abs(d);
  shelfDrag.lastX = e.clientX; shelfDrag.lastY = e.clientY; shelfDrag.lastT = now;
  if (shelfDrag.moved > 5) { bookGrid.classList.add("dragging"); suppressCardClick = true; }
});
window.addEventListener("pointerup", () => {
  if (!shelfDrag) return;
  let v = shelfDrag.v;
  shelfDrag = null;
  bookGrid.classList.remove("dragging");
  setTimeout(() => { suppressCardClick = false; }, 50);   // 點擊事件在 pointerup 後同步發出,50ms 後保險歸位
  if (Math.abs(v) > 2) {                                  // 放手夠快才有慣性
    const horiz = shelfHorizontal();
    let prevPos = -1;
    const glide = () => {
      if (horiz) bookGrid.scrollLeft -= v; else bookGrid.scrollTop -= v;
      const pos = horiz ? bookGrid.scrollLeft : bookGrid.scrollTop;
      v *= 0.95;
      if (Math.abs(v) > 0.4 && pos !== prevPos) {
        prevPos = pos;
        shelfMomentum = requestAnimationFrame(glide);
      }
    };
    shelfMomentum = requestAnimationFrame(glide);
  }
});
// 滾輪:桌面把直滾輪轉成橫向捲(書牆是橫的);觸控板橫滑原生就會動
bookGrid.addEventListener("wheel", e => {
  stopShelfMomentum();
  if (!shelfHorizontal()) return;
  const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
  if (Math.abs(dy) > Math.abs(e.deltaX)) { e.preventDefault(); bookGrid.scrollLeft += dy; }
}, { passive: false });
// 拖過的那一下放手不算點書(攔在捕獲階段,卡片 listener 收不到)
bookGrid.addEventListener("click", e => {
  if (suppressCardClick) { e.stopPropagation(); e.preventDefault(); suppressCardClick = false; }
}, true);
bookGrid.addEventListener("dragstart", e => e.preventDefault());   // 擋瀏覽器原生拖圖

function calcPct(current, total) {
  if (!total || total <= 0) return null;
  if (!current || current <= 0) return 0;
  return Math.min(100, Math.round((current / total) * 100));
}
// 一本書的完成度 %:優先用獨立的 progressPct(電子書/手動 % 用,不需頁數),否則用頁數推算
function bookPct(b) {
  if (b && b.progressPct != null && b.progressPct !== "") {
    const p = Math.round(Number(b.progressPct));
    return isNaN(p) ? null : Math.max(0, Math.min(100, p));
  }
  return calcPct(b ? b.currentPage : 0, b ? b.totalPages : 0);
}

function escHtml(str) {
  return String(str || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

// ── Sidebar filters ──
function rebuildSidebarFilters() {
  const years  = [...new Set(allBooks.map(b => b.startYear).filter(Boolean))].sort((a,b) => b-a);
  const genres = [...new Set(allBooks.map(b => b.genre).filter(Boolean))].sort();

  const yearFilter = document.getElementById("yearFilter");
  yearFilter.innerHTML = `<option value="all">${t("All Years")}</option>` +
    years.map(y => `<option value="${y}">${y}</option>`).join("");
  yearFilter.value = currentFilter.year;
  yearFilter.onchange = () => setFilter("year", yearFilter.value);

  const genreFilter = document.getElementById("genreFilter");
  genreFilter.innerHTML = `<option value="all">${t("All Genres")}</option>` +
    genres.map(g => `<option value="${escHtml(g)}">${escHtml(genreLabel(g))}</option>`).join("");
  genreFilter.value = currentFilter.genre;
  genreFilter.onchange = () => setFilter("genre", genreFilter.value);
}

function setFilter(key, val) {
  currentFilter[key] = val;
  bookGrid.scrollLeft = 0; bookGrid.scrollTop = 0;   // 換條件就捲回開頭
  renderGrid();
  updateActiveFilters();
}

document.getElementById("statusFilter").querySelectorAll("li").forEach(li => {
  li.addEventListener("click", () => {
    setFilter("status", li.dataset.filter);
    document.getElementById("statusFilter").querySelectorAll("li").forEach(x => x.classList.remove("active"));
    li.classList.add("active");
  });
});

const searchClear = document.getElementById("searchClear");
function syncSearchClear() { if (searchClear) searchClear.style.display = searchInput.value ? "" : "none"; }
searchInput.addEventListener("input", e => {
  currentFilter.search = e.target.value.trim();
  syncSearchClear();
  bookGrid.scrollLeft = 0; bookGrid.scrollTop = 0;   // 換條件就捲回開頭
  renderGrid();
});
// 搜尋框清除鈕:清掉打的字 → 直接回原本(未搜尋)的畫面(ERI 要求)
if (searchClear) searchClear.addEventListener("click", () => {
  searchInput.value = "";
  currentFilter.search = "";
  syncSearchClear();
  bookGrid.scrollLeft = 0; bookGrid.scrollTop = 0;
  renderGrid();
  searchInput.focus();
});

// ── Filter Bar ──
document.getElementById("sortSelect").addEventListener("change", e => {
  currentSort = e.target.value;
  localStorage.setItem("sortPref", currentSort);                       // 本地即時快取
  if (myProfile) myProfile.sortPref = currentSort;
  if (currentUser) db.collection("users").doc(currentUser.uid)         // 寫進 Firebase → 跨裝置同步
    .set({ sortPref: currentSort }, { merge: true }).catch(() => {});
  bookGrid.scrollLeft = 0; bookGrid.scrollTop = 0;   // 換條件就捲回開頭
  renderGrid();
});

// 套用「記住的排序」:優先用 Firebase 個人檔案(跨裝置同步),退回本地 localStorage(登入前即時)。
// 在腳本載入時(用本地值)與 ensureProfile 取到雲端值後各呼叫一次。
function applySortPref() {
  const pref = (myProfile && myProfile.sortPref) || localStorage.getItem("sortPref");
  if (!pref) return;
  const sel = document.getElementById("sortSelect");
  if (!sel || ![...sel.options].some(o => o.value === pref)) return;   // 無效/舊值 → 略過
  localStorage.setItem("sortPref", pref);                              // 雲端值回寫本地快取
  if (currentSort === pref && sel.value === pref) return;              // 已是該排序就不重排
  currentSort = pref;
  sel.value = pref;
  if (currentView === "shelf" && allBooks.length) renderGrid();        // 已渲染過 → 立即重排
}
applySortPref();   // 載入即套用本地快取(雲端值稍後 ensureProfile 再覆蓋)

document.getElementById("formatSelect").addEventListener("change", e => {
  currentFilter.format = e.target.value;
  bookGrid.scrollLeft = 0; bookGrid.scrollTop = 0;   // 換條件就捲回開頭
  renderGrid();
  updateActiveFilters();
});

document.getElementById("clearFiltersBtn").addEventListener("click", () => {
  currentFilter = { ...currentFilter, status: "all", year: "all", genre: "all", format: "all", search: "" };
  document.getElementById("searchInput").value = "";
  syncSearchClear();
  document.getElementById("formatSelect").value = "all";
  // 排序是「記住的偏好」,清篩選不動它(由 sortSelect 自己維持)
  bookGrid.scrollLeft = 0; bookGrid.scrollTop = 0;   // 換條件就捲回開頭
  document.querySelectorAll("#statusFilter li").forEach(li => li.classList.remove("active"));
  document.querySelector("#statusFilter li[data-filter='all']").classList.add("active");
  document.getElementById("yearFilter").value  = "all";
  document.getElementById("genreFilter").value = "all";
  renderGrid();
  updateActiveFilters();
});

// 排序 / 版本浮層:點按鈕開關、點外面關閉
(function setupSortPopover() {
  const btn = document.getElementById("sortToggleBtn");
  const pop = document.getElementById("sortPopover");
  if (!btn || !pop) return;
  btn.addEventListener("click", e => {
    e.stopPropagation();
    pop.style.display = pop.style.display === "none" ? "" : "none";
  });
  document.addEventListener("click", e => {
    if (pop.style.display !== "none" && !pop.contains(e.target) && e.target !== btn)
      pop.style.display = "none";
  });
})();

// ── 書卡縮放 + 依比例自動填滿頁面 ──
const ZMIN = 120, ZMAX = 260, ZDEF = 160, ZSTEP = 16;
function getCardW() {
  return parseInt(getComputedStyle(document.documentElement).getPropertyValue("--card-w"), 10) || ZDEF;
}

// 初次/縮放/resize 後:先用估計值定排數再渲染(渲染完 renderGrid 會用真卡高修正)
function refreshLayout() {
  if (currentView === "shelf") { applyShelfRows(bookGrid); renderGrid(); return; }
  // 公開書架(探索→某人書架)也用同一套 .book-grid → 縮放/resize 時也要重算欄寬,
  // 但不重渲染書卡(那是 renderPublicShelf 的事、且需要 books 資料)
  if (currentView === "explore" && document.getElementById("exploreGrid").offsetParent) {
    applyShelfRows(document.getElementById("exploreGrid"));
  }
}

// 只改卡片大小(便宜的 CSS 變更,拖曳時即時用)
function applyCardW(w) {
  w = Math.max(ZMIN, Math.min(ZMAX, Math.round(w)));
  document.documentElement.style.setProperty("--card-w", w + "px");
  localStorage.setItem("cardW", w);
  const range = document.getElementById("zoomRange");
  if (range && +range.value !== w) range.value = w;
  return w;
}
// 改大小 + 重算每頁填滿(按鈕/放開拖曳時用)
function setZoom(w) { applyCardW(w); refreshLayout(); }

(function setupZoom() {
  const saved = applyCardW(parseInt(localStorage.getItem("cardW"), 10) || ZDEF);
  const range = document.getElementById("zoomRange");
  const out   = document.getElementById("zoomOutBtn");
  const inn   = document.getElementById("zoomInBtn");
  if (range) {
    range.value = saved;
    range.addEventListener("input",  () => {                          // 拖曳中:即時縮放(只調欄寬、不重渲染)
      applyCardW(+range.value);
      applyShelfRows((currentView === "explore" && document.getElementById("exploreGrid").offsetParent) ? document.getElementById("exploreGrid") : bookGrid);
    });
    range.addEventListener("change", () => refreshLayout());          // 放開:重算填滿
  }
  if (out) out.addEventListener("click", () => setZoom(getCardW() - ZSTEP));
  if (inn) inn.addEventListener("click", () => setZoom(getCardW() + ZSTEP));
  let t; window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(refreshLayout, 150); });
})();

function updateActiveFilters() {
  const clearBtn = document.getElementById("clearFiltersBtn");
  if (!clearBtn) return;
  const anyActive = currentFilter.format !== "all" || currentFilter.status !== "all"
    || currentFilter.year !== "all" || currentFilter.genre !== "all" || currentFilter.search;
  clearBtn.style.display = anyActive ? "" : "none";
}

const FORMAT_ORDER = ["Physical", "Ebook", "Audiobook", "Borrowed"];   // 固定順序:實體書→電子書→有聲書→借閱(ERI 要求:別隨新增的書亂跳)
function rebuildFormatFilter() {
  const present = new Set(allBooks.map(b => b.format).filter(Boolean));
  const known = FORMAT_ORDER.filter(f => present.has(f));               // 已知版本照固定順序
  const extra = [...present].filter(f => !FORMAT_ORDER.includes(f)).sort();   // 非標準值(舊資料)補在後面
  const formats = [...known, ...extra];
  const sel = document.getElementById("formatSelect");
  const cur = sel.value;
  sel.innerHTML = `<option value="all">${t("All Formats")}</option>` + formats.map(f => `<option value="${escHtml(f)}">${escHtml(t(f))}</option>`).join("");
  if (formats.includes(cur)) sel.value = cur;
}

// ── 手機抽屜選單(漢堡鈕開、遮罩關;選狀態/開彈窗後自動收回)──
document.getElementById("menuBtn").addEventListener("click", () =>
  document.body.classList.toggle("side-open"));
document.getElementById("sideBackdrop").addEventListener("click", () =>
  document.body.classList.remove("side-open"));
document.getElementById("sidebar").addEventListener("click", (e) => {
  if (e.target.closest("#statusFilter li, .add-btn, .import-btn, .filter-clear-btn"))
    document.body.classList.remove("side-open");
});

// ── 手機:把次要 header 控制項搬進抽屜,讓頂列只剩 [選單][分頁][搜尋],永不爆寬 ──
// 關鍵:搬「同一個 DOM 節點」(append 會移動而非複製)→ 載入時綁的監聽器跟著走,
// 且不會產生重複 id(app.js 大量用 getElementById,複製會壞 #bookCount/#signOutBtn 等)。
// 桌面/手機切換(改視窗寬/轉向)即時還原,與書架引擎共用同一個 SHELF_MOBILE。
(function setupHeaderRelocate() {
  const hdrActions = document.querySelector(".hdr-actions");
  const drawerTools = document.getElementById("drawerTools");
  const drawerId = document.getElementById("drawerIdentity");
  if (!hdrActions || !drawerTools || !drawerId) return;
  const tools = [
    document.getElementById("bookCount"),
    document.querySelector(".sort-pop-wrap"),
    document.getElementById("refreshBtn"),
    document.getElementById("openPrivacyBtn"),
    document.getElementById("langToggle"),
  ].filter(Boolean);
  const identity = document.getElementById("userInfo");
  function sync() {
    if (SHELF_MOBILE.matches) {
      tools.forEach(n => drawerTools.appendChild(n));
      if (identity) drawerId.appendChild(identity);
    } else {
      // 還原回 header,維持原本順序:書數→排序→重整→設定→語言→使用者
      tools.forEach(n => hdrActions.appendChild(n));
      if (identity) hdrActions.appendChild(identity);
    }
  }
  sync();
  SHELF_MOBILE.addEventListener("change", sync);
  // 保險:少數環境(部分 in-app 瀏覽器/模擬器)matchMedia change 不觸發,resize 補位
  let _rzT;
  window.addEventListener("resize", () => { clearTimeout(_rzT); _rzT = setTimeout(sync, 150); });
})();

// ── Refresh Button ──
document.getElementById("refreshBtn").addEventListener("click", async () => {
  if (!booksCol) return;
  const btn = document.getElementById("refreshBtn");
  btn.classList.add("spinning");

  const seen = new Map();
  const toDelete = [];
  for (const b of allBooks) {
    const key = b.title.trim().toLowerCase();
    if (seen.has(key)) toDelete.push(b.id);
    else seen.set(key, b.id);
  }

  if (toDelete.length > 0) {
    const ok = confirm(t(toDelete.length === 1 ? "Found {n} duplicate book. Remove them?" : "Found {n} duplicate books. Remove them?", { n: toDelete.length }));
    if (ok) {
      for (const id of toDelete) await deleteBook(id);
    }
  }

  const missing = allBooks.filter(b => !b.cover && !toDelete.includes(b.id));
  if (missing.length) queueCoverFetch(missing);

  btn.classList.remove("spinning");
  if (toDelete.length === 0 && missing.length === 0) {
    alert(t("✓ Library is up to date. No duplicates or missing covers found."));
  }
});

// ══════════════════════════════════════════
//  ADD / EDIT MODAL
// ══════════════════════════════════════════

document.getElementById("openAddModal").addEventListener("click", () => openAddModal());
document.getElementById("closeAddModal").addEventListener("click", closeAddModal);
document.getElementById("cancelAdd").addEventListener("click", closeAddModal);

function openAddModal(prefill) {
  resetAddForm();
  if (prefill) {
    fillForm(prefill);
  } else {
    addModal.dataset.mode = "add";
    currentDetailId = null;
    document.querySelector("#addModal .modal-header h2").textContent = t("Add Book");
  }
  addModal.classList.add("open");
}
function closeAddModal() { addModal.classList.remove("open"); }

// ── Fetch book info ──
document.getElementById("fetchBookBtn").addEventListener("click", fetchBookInfo);
document.getElementById("bookSearchInput").addEventListener("keydown", e => { if (e.key === "Enter") fetchBookInfo(); });

// ── Google 圖書的來源標示(API 規定:要標明來源,並連到那本書的 Google 圖書頁)──
// Google 圖書頁網址:有 Google 編號用編號,沒有就用 ISBN(會轉到對的書),都沒有回空字串
function googleBookUrl(gbId, isbn13) {
  if (gbId)   return "https://books.google.com/books?id=" + encodeURIComponent(gbId);
  if (isbn13) return "https://books.google.com/books?vid=ISBN" + encodeURIComponent(isbn13);
  return "";
}

async function fetchBookInfo() {
  const query = document.getElementById("bookSearchInput").value.trim();
  if (!query) return;
  fetchStatus.textContent = t("Searching...");

  const isISBN    = /^[\d\-X]{10,17}$/.test(query.replace(/\s/g, ""));
  const cleanISBN = query.replace(/[\s\-]/g, "");
  let results     = [];

  // 先走書目代理(GB+OL 合併去重、有快取、中文介面 CJK 書名優先);代理失敗或沒結果才退回下面的直打路徑
  try {
    const r = await apiJSON("/v1/search", { q: query, lang: currentLang || "" });
    results = (r.items || []).map(b => ({ isbn13: b.isbn13 || "", title: b.title || "", author: b.author || "", genre: b.genre || "",
      totalPages: b.pages || "", cover: b.cover || "", year: b.year || "",
      src: b.source === "gb" ? "google" : b.source === "ol" ? "openlibrary" : "proxy", gbId: "" }));   // 代理目前不回 Google 編號
  } catch {}

  // 主來源 Google Books(封面/metadata 最齊)。抓多筆,讓使用者自己挑,不再盲填第一筆(=之前跳成別本書的根因)
  if (!results.length) try {
    const apiQuery = isISBN ? `isbn:${cleanISBN}` : encodeURIComponent(query);
    const res  = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${apiQuery}&maxResults=12&key=${GBOOKS_KEY}`);
    const data = await res.json();
    (data.items || []).forEach(it => {
      const info = it.volumeInfo || {};
      const ids  = info.industryIdentifiers || [];
      results.push({
        isbn13: normIsbn13((ids.find(x => x.type === "ISBN_13") || ids.find(x => x.type === "ISBN_10") || {}).identifier),
        title: info.title || "",
        author: (info.authors || []).join(", "),
        genre: (info.categories || []).join(", "),
        totalPages: info.pageCount || "",
        cover: info.imageLinks ? tidyCover(info.imageLinks.thumbnail || info.imageLinks.smallThumbnail || "") : "",
        year: (info.publishedDate || "").slice(0, 4),
        src: "google",
        gbId: it.id || "",
      });
    });
  } catch {}

  // 補:Open Library(Google 沒結果時)
  if (!results.length) {
    try {
      const url = isISBN
        ? `https://openlibrary.org/search.json?isbn=${cleanISBN}&limit=8`
        : `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=8`;
      const res  = await fetch(url);
      const data = await res.json();
      (data.docs || []).forEach(doc => {
        results.push({
          isbn13: (doc.isbn || []).map(normIsbn13).find(Boolean) || "",
          title: doc.title || "",
          author: (doc.author_name || []).slice(0, 2).join(", "),
          genre: (doc.subject || []).slice(0, 2).join(", "),
          totalPages: doc.number_of_pages_median || "",
          cover: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : "",
          year: doc.first_publish_year || "",
          src: "openlibrary",
          gbId: "",
        });
      });
    } catch {}
  }

  if (!results.length) { fetchStatus.textContent = t("No results found. Fill in manually."); return; }
  fetchStatus.textContent = t("Pick the right book:");
  renderSearchResults(results);
}

// 列出搜尋結果:開浮窗網格(蓋在編輯視窗上,空間大、一眼多本),點一筆填表並關窗
function renderSearchResults(list) {
  const overlay = document.getElementById("bsrOverlay");
  const grid    = document.getElementById("bsrGrid");
  const fromGoogle = r => r.src !== "openlibrary";   // proxy(來源不明的代理結果)上游也是 Google
  const link = (url, text, cls = "") => `<a${cls ? ` class="${cls}"` : ""} href="${escHtml(url)}" target="_blank" rel="noopener">${escHtml(text)}</a>`;
  grid.innerHTML = list.map((r, i) => {
    const gUrl = fromGoogle(r) ? googleBookUrl(r.gbId, r.isbn13) : "";
    return `
    <div class="bsr-item" data-i="${i}">
      ${r.cover ? `<img class="bsr-cover" ${coverAttrs(r.cover)} alt="" loading="lazy" referrerpolicy="no-referrer" onerror="if(window.__coverFallback(this))return; if(window.__retryProxy(this))return; this.style.display='none'">` : `<div class="bsr-cover bsr-nocover">${icon("book-open")}</div>`}
      <div class="bsr-meta">
        <div class="bsr-title">${escHtml(r.title)}</div>
        <div class="bsr-sub">${escHtml(r.author || "?")}${r.year ? " · " + escHtml(String(r.year)) : ""}${r.totalPages ? " · " + r.totalPages + "p" : ""}</div>
        ${gUrl ? link(gUrl, "Google Books", "bsr-gb") : ""}
      </div>
    </div>`;
  }).join("");
  document.getElementById("bsrSource").innerHTML = [
    list.some(fromGoogle) ? link("https://books.google.com/", "Powered by Google") : "",
    list.some(r => r.src === "openlibrary") ? link("https://openlibrary.org/", "Open Library") : "",
  ].filter(Boolean).join("<span>·</span>");
  grid.querySelectorAll(".bsr-gb").forEach(a => a.addEventListener("click", e => e.stopPropagation()));   // 開 Google 圖書頁不等於選這本
  grid.querySelectorAll(".bsr-item").forEach(item => item.addEventListener("click", () => {
    const r = list[parseInt(item.dataset.i)];
    fillForm({ title: r.title, author: r.author, genre: r.genre, totalPages: r.totalPages, cover: r.cover, isbn13: r.isbn13 });
    closeSearchResults();
    fetchStatus.textContent = t("Selected") + `: "${r.title}"`;
  }));
  overlay.classList.add("open");
  grid.scrollTop = 0;
}
function closeSearchResults() {
  document.getElementById("bsrOverlay").classList.remove("open");
  document.getElementById("bsrGrid").innerHTML = "";
}
document.getElementById("bsrClose").addEventListener("click", closeSearchResults);
document.getElementById("bsrOverlay").addEventListener("click", e => {
  if (e.target === document.getElementById("bsrOverlay")) closeSearchResults();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && document.getElementById("bsrOverlay").classList.contains("open")) closeSearchResults();
});

function fillForm({ title="", author="", genre="", totalPages="", cover="", isbn13="" } = {}) {
  document.getElementById("bookIsbn").value = normIsbn13(isbn13);   // 每次填表都重設:換挑別本書時不能殘留上一本的 ISBN
  if (title)      document.getElementById("bookTitle").value      = title;
  if (author)     document.getElementById("bookAuthor").value     = author;
  if (genre)      document.getElementById("bookGenre").value      = genre;
  if (totalPages) document.getElementById("bookTotalPages").value = totalPages;
  if (cover)      setCover(cover);
  syncGenreSelect(document.getElementById("bookGenre").value);   // 下拉跟著選到對的項/開自訂框
}

// ── Cover Picker ──
const GALLERY_GRADIENTS = [
  "linear-gradient(135deg,#667eea,#764ba2)",
  "linear-gradient(135deg,#f093fb,#f5576c)",
  "linear-gradient(135deg,#4facfe,#00f2fe)",
  "linear-gradient(135deg,#43e97b,#38f9d7)",
  "linear-gradient(135deg,#fa709a,#fee140)",
  "linear-gradient(135deg,#f7971e,#ffd200)",
  "linear-gradient(135deg,#ff6b6b,#feca57)",
  "linear-gradient(135deg,#a8edea,#fed6e3)",
  "linear-gradient(135deg,#d299c2,#fef9d7)",
  "linear-gradient(135deg,#0f0c29,#302b63,#24243e)",
  "linear-gradient(135deg,#2d3436,#636e72)",
  "linear-gradient(135deg,#11998e,#38ef7d)",
  "linear-gradient(135deg,#ee0979,#ff6a00)",
  "linear-gradient(135deg,#1a1a2e,#16213e,#0f3460)",
  "linear-gradient(135deg,#fc5c7d,#6a3093)",
  "linear-gradient(135deg,#c94b4b,#4b134f)",
  "linear-gradient(135deg,#e0c3fc,#8ec5fc)",
  "linear-gradient(135deg,#fddb92,#d1fdff)",
];

// 封面載入容錯:外部圖載入失敗時(多半是台灣電商防盜連擋外站),
// 自動改走 images.weserv.nl 圖片代理重試一次(代理 server 端抓圖、無 referrer,可繞過防盜連)。
// 只對 http(s) 外部圖生效、每張只重試一次;data:/漸層 不碰。回傳 true=已換代理(略過原本的 No Cover 後援)。
window.__retryProxy = function (img) {
  const orig = img.dataset.orig || img.getAttribute("src") || "";
  if (img.dataset.proxied || !/^https?:\/\//i.test(orig)) return false;
  img.dataset.orig = orig;
  img.dataset.proxied = "1";
  img.src = "https://images.weserv.nl/?url=" + encodeURIComponent(orig);
  return true;
};

// 書架封面最後一關:換成「無封面」方塊,書名取自 img 的 alt。
// 書名是使用者資料(匯入檔也會帶進來),不能拼進 onerror 字串:屬性會先被解碼一次,跳脫過的 < 和 ' 又變回來
window.__coverEmpty = function (img) {
  const box = img.parentElement, title = img.alt;
  if (!box) return;
  box.innerHTML = `<div class="no-cover"><div class="no-cover-icon"></div><div class="no-cover-title"></div></div>`;
  box.querySelector(".no-cover-title").textContent = title;
};

// 封面網址清洗:Google Books 縮圖常帶 edge=curl(圖上畫假翻角)→ 拿掉;http→https。
// 顯示端統一過這層,既有資料庫裡的舊網址不用遷移。
function tidyCover(u) {
  if (!u || !/^https?:\/\//i.test(u)) return u || "";
  u = u.replace(/^http:\/\//i, "https://");
  if (/books\.google/i.test(u)) u = u.replace(/([?&])edge=curl&?/i, "$1").replace(/[?&]$/, "");
  return u;
}
// 顯示用高解析版。注意:Google Books 不能升 zoom:沒有高解析版時它回 200 的
// 「image not available」佔位圖(甚至內頁掃描)而非 404 → onerror 退回機制不會觸發,
// 書架會掛滿佔位圖(2026-06-12 實爆過)。只升 OpenLibrary(-M→-L,加 default=false 讓缺圖回 404 走退回)。
function hiCover(u) {
  const t = tidyCover(u);
  if (/covers\.openlibrary\.org\/b\//i.test(t)) return t.replace(/-M\.jpg$/i, "-L.jpg?default=false");
  return t;
}
// img onerror 第一關:有 data-fb(高解析失敗的退路)就換上去,每張只退一次。
window.__coverFallback = function (img) {
  const fb = img.dataset.fb;
  if (!fb || img.dataset.fbDone || img.getAttribute("src") === fb) return false;
  img.dataset.fbDone = "1";
  img.src = fb;
  return true;
};
// 模板共用:回傳 src(高解析)+ data-fb(原版退路)屬性字串
function coverAttrs(u) {
  const hi = hiCover(u), lo = tidyCover(u);
  return `src="${escHtml(hi)}"${hi !== lo ? ` data-fb="${escHtml(lo)}"` : ""}`;
}

function setCover(value) {
  document.getElementById("coverUrl").value = value;
  if (!value) {
    coverPreview.innerHTML = `<span data-i18n-key="No Cover">${t("No Cover")}</span>`;
    coverPreview.style.background = "";
  } else if (value.startsWith("linear-gradient") || value.startsWith("#")) {
    coverPreview.innerHTML = "";
    coverPreview.style.background = value;
  } else {
    coverPreview.style.background = "";
    coverPreview.innerHTML = `<img ${coverAttrs(value)} alt="cover" referrerpolicy="no-referrer" onerror="if(window.__coverFallback(this))return; if(window.__retryProxy(this))return; this.parentElement.innerHTML='<span>${t("No Cover").replace(/"/g,"")}</span>'" />`;
  }
}

const galleryGrid = document.getElementById("galleryGrid");
GALLERY_GRADIENTS.forEach(g => {
  const sw = document.createElement("div");
  sw.className = "gallery-swatch";
  sw.style.background = g;
  sw.title = "Use this gradient";
  sw.addEventListener("click", () => { setCover(g); closePicker(); });
  galleryGrid.appendChild(sw);
});

const pickerPanel = document.getElementById("coverPickerPanel");
document.getElementById("btnChangeCover").addEventListener("click", () => {
  pickerPanel.style.display = pickerPanel.style.display === "none" ? "" : "none";
});
document.getElementById("pickerCloseBtn").addEventListener("click", closePicker);
document.getElementById("pickerRemoveBtn").addEventListener("click", () => { setCover(""); closePicker(); });
function closePicker() { pickerPanel.style.display = "none"; }

document.querySelectorAll(".picker-tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".picker-tab").forEach(t => t.classList.remove("active"));
    tab.classList.add("active");
    document.querySelectorAll(".picker-pane").forEach(p => p.style.display = "none");
    document.getElementById("pane-" + tab.dataset.tab).style.display = "";
  });
});

const coverDropZone  = document.getElementById("coverDropZone");
const coverFileInput = document.getElementById("coverFileInput");
coverDropZone.addEventListener("dragover",  e => { e.preventDefault(); coverDropZone.classList.add("drag-over"); });
coverDropZone.addEventListener("dragleave", () => coverDropZone.classList.remove("drag-over"));
coverDropZone.addEventListener("drop",      e => { e.preventDefault(); coverDropZone.classList.remove("drag-over"); handleCoverFile(e.dataTransfer.files[0]); });
coverFileInput.addEventListener("change",   e => handleCoverFile(e.target.files[0]));

function handleCoverFile(file) {
  if (!file || !file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = ev => { setCover(ev.target.result); closePicker(); };
  reader.readAsDataURL(file);
}

document.addEventListener("paste", e => {
  if (pickerPanel.style.display === "none") return;
  const item = [...e.clipboardData.items].find(i => i.type.startsWith("image/"));
  if (item) handleCoverFile(item.getAsFile());
});

document.getElementById("coverLinkSubmit").addEventListener("click", () => {
  const url = document.getElementById("coverLinkInput").value.trim();
  if (url) { setCover(url); closePicker(); document.getElementById("coverLinkInput").value = ""; }
});
document.getElementById("coverLinkInput").addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("coverLinkSubmit").click();
});

document.getElementById("refetchCoverBtn").addEventListener("click", async () => {
  const btn    = document.getElementById("refetchCoverBtn");
  const title  = document.getElementById("bookTitle").value.trim();
  const author = document.getElementById("bookAuthor").value.trim();
  if (!title) { alert("Please enter a title first."); return; }
  btn.classList.add("loading"); btn.disabled = true;
  const cover = await fetchCoverUrl(title, author);
  btn.classList.remove("loading"); btn.disabled = false;
  if (cover) setCover(cover);
  else alert("No cover found. Try a different title or use the Link / Upload tab.");
});

// ── Screenshot Capture & Crop ──
let cropStart = null, cropRect = null, screenshotImageData = null;
const overlay    = document.getElementById("screenshotOverlay");
const canvas     = document.getElementById("screenshotCanvas");
const ctx        = canvas.getContext("2d");
const selBox     = document.getElementById("screenshotSelection");
const confirmBox = document.getElementById("screenshotConfirm");

document.getElementById("startScreenshotBtn").addEventListener("click", async () => {
  closePicker();
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: "always" }, audio: false });
    const video  = document.createElement("video");
    video.srcObject = stream;
    await video.play();
    canvas.width  = video.videoWidth;
    canvas.height = video.videoHeight;
    ctx.drawImage(video, 0, 0);
    stream.getTracks().forEach(t => t.stop());
    screenshotImageData = canvas.toDataURL("image/png");
    overlay.style.display = "flex";
    selBox.style.display = "none";
    confirmBox.style.display = "none";
    cropStart = null; cropRect = null;
  } catch (e) {
    if (e.name !== "NotAllowedError") alert("Screenshot failed: " + e.message);
  }
});

document.getElementById("screenshotCancel").addEventListener("click", () => { overlay.style.display = "none"; });

canvas.addEventListener("mousedown", e => {
  const r = canvas.getBoundingClientRect();
  cropStart = { x: e.clientX - r.left, y: e.clientY - r.top };
  selBox.style.display = "none";
  confirmBox.style.display = "none";
  cropRect = null;
});
canvas.addEventListener("mousemove", e => {
  if (!cropStart) return;
  const r  = canvas.getBoundingClientRect();
  const cx = e.clientX - r.left, cy = e.clientY - r.top;
  const x  = Math.min(cropStart.x, cx), y = Math.min(cropStart.y, cy);
  const w  = Math.abs(cx - cropStart.x), h = Math.abs(cy - cropStart.y);
  selBox.style.cssText = `display:block;left:${r.left+x}px;top:${r.top+y}px;width:${w}px;height:${h}px;`;
  cropRect = { x, y, w, h, scaleX: canvas.width/r.width, scaleY: canvas.height/r.height };
});
canvas.addEventListener("mouseup", () => {
  if (!cropRect || cropRect.w < 10 || cropRect.h < 10) { cropStart = null; return; }
  cropStart = null;
  confirmBox.style.display = "flex";
});

document.getElementById("screenshotUse").addEventListener("click", () => {
  const { x, y, w, h, scaleX, scaleY } = cropRect;
  const tmp = document.createElement("canvas");
  tmp.width  = w * scaleX; tmp.height = h * scaleY;
  tmp.getContext("2d").drawImage(canvas, x*scaleX, y*scaleY, w*scaleX, h*scaleY, 0, 0, tmp.width, tmp.height);
  setCover(tmp.toDataURL("image/png"));
  overlay.style.display = "none";
});
document.getElementById("screenshotRetry").addEventListener("click", () => {
  selBox.style.display = "none";
  confirmBox.style.display = "none";
  cropRect = null; cropStart = null;
});

function resetAddForm() {
  ["bookSearchInput","bookTitle","bookAuthor","bookGenre","bookCurrentPage","bookStartDate","bookFinishDate","bookNotes","bookIsbn"]
    .forEach(id => document.getElementById(id).value = "");
  document.getElementById("bookTotalPages").value = "";
  document.getElementById("bookStatus").value = "Want to Read";
  document.getElementById("bookFormat").value = "";
  setCover(""); closePicker();
  fetchStatus.textContent = "";
  closeSearchResults();
  syncGenreSelect("");
}

// ── Save Book ──
document.getElementById("saveBook").addEventListener("click", async () => {
  if (!booksCol) { alert(t("Please sign in first.")); return; }
  const title = document.getElementById("bookTitle").value.trim();
  if (!title) { alert(t("Title is required.")); return; }

  const isEdit   = currentDetailId && addModal.dataset.mode === "edit";
  const existing = isEdit ? allBooks.find(b => b.id === currentDetailId) : null;

  const startDate = document.getElementById("bookStartDate").value;
  const book = {
    title,
    author:      document.getElementById("bookAuthor").value.trim(),
    genre:       document.getElementById("bookGenre").value.trim(),
    totalPages:  parseInt(document.getElementById("bookTotalPages").value) || 0,
    currentPage: parseInt(document.getElementById("bookCurrentPage").value) || 0,
    status:      document.getElementById("bookStatus").value,
    format:      document.getElementById("bookFormat").value || "",
    cover:       document.getElementById("coverUrl").value.trim(),
    isbn13:      normIsbn13(document.getElementById("bookIsbn").value) || (existing?.isbn13 || ""),
    startDate,
    finishDate:  document.getElementById("bookFinishDate").value,
    // 年份只跟「開始讀日期」走;編輯時沒填日期 → 保留原年份，不要被刷成今年
    startYear:   startDate ? new Date(startDate).getFullYear()
                          : (existing?.startYear ?? new Date().getFullYear()),
    userId:      currentUser?.uid || null,
  };
  const notes = document.getElementById("bookNotes").value.trim();   // 另存 bookNotes,不放進書文件
  // 有打上進度(頁數)→ 自動視為「正在閱讀」:只升級「還沒開始」的狀態(Want to Read / TBR),
  // 不覆蓋使用者明確選的 Finished / DNF / Now Reading;滿頁則視為已讀完
  if (book.currentPage > 0 && (book.status === "Want to Read" || book.status === "TBR")) {
    book.status = (book.totalPages > 0 && book.currentPage >= book.totalPages) ? "Finished" : "Now Reading";
  }
  // createdAt(加入時間)只在「新增」蓋章;編輯不動它，否則加入日期會被刷成現在
  if (!isEdit) book.createdAt = firebase.firestore.FieldValue.serverTimestamp();

  try {
    const statusChanged = !existing || existing.status !== book.status;
    book.catalogKey = await upsertCatalog(book);   // 同步進共享書庫，並記下指向 catalog 的鑰匙
    if (isEdit) {
      await updateBook(currentDetailId, book, notes === editNotesBase ? null : notes, editNotesBase);
      if (window.cstat && (statusChanged || (existing.currentPage || 0) !== book.currentPage)) cstat.action();
    } else {
      const before = allBooks.length, loaded = booksLoaded;
      const ref = await addBook({ ...book, notes });
      trackBookAdd(before, loaded);
      // 新增書:背景補 popularity(+缺封面也補)→ 相容度算得準。失敗回 -1 不擋流程
      queueCoverFetch([{ id: ref.id, title: book.title, author: book.author, cover: book.cover, isbn13: book.isbn13, popularity: null }], true);
    }
    // 動態事件(依隱私旗標)
    if (statusChanged) {
      const ctx = { key: book.catalogKey, title: book.title, cover: book.cover, hidden: !!(existing && existing.hidden) };
      if (book.status === "Finished" && myProfile.shelfPublic)      logActivity("finished", ctx);
      else if (book.status === "Now Reading" && myProfile.shelfPublic && myProfile.showReading) logActivity("now_reading", ctx);
    }
    closeAddModal();
    // 編輯表單把書改成「完成」也邀請評分(已評過的書靠 maybePromptFinishReview 的 snap.exists 守門)
    if (isEdit && book.status === "Finished" && statusChanged) maybePromptFinishReview(currentDetailId);
  } catch (e) {
    alert(t("Failed to save") + ": " + e.message);
  }
});

// ══════════════════════════════════════════
//  DETAIL MODAL
// ══════════════════════════════════════════

// ── 簡介:渲染(折疊 + 顯示更多 + 出處連結)。desc = { text, source: "wikipedia" | "google", url } 或 null ──
function renderDescription(desc) {
  const card = document.getElementById("detailDescCard");
  const p    = document.getElementById("detailDesc");
  const btn  = document.getElementById("descMoreBtn");
  const src  = document.getElementById("descSrc");
  const txt  = ((desc && desc.text) || "").trim();
  card.style.display = txt ? "" : "none";
  p.classList.remove("expanded");
  p.textContent = txt;
  btn.textContent = t("Read more");
  btn.style.display = "none";
  if (src) {
    const label = desc && desc.source === "wikipedia" ? "Source: Wikipedia (CC BY-SA)" : "Source: Google Books";
    src.style.display = txt && desc.url ? "" : "none";
    src.href = (desc && desc.url) || "#";
    src.dataset.i18nKey = label;   // 出處會隨書換,切語言時要認現在這一個
    src.textContent = t(label);
  }
  if (!txt) return;
  // 等版面排好才量得到高度 → 折疊後有溢出才需要「顯示更多」鈕
  requestAnimationFrame(() => {
    if (p.scrollHeight > p.clientHeight + 2) btn.style.display = "";
  });
}

document.getElementById("descMoreBtn").addEventListener("click", () => {
  const p   = document.getElementById("detailDesc");
  const btn = document.getElementById("descMoreBtn");
  const open = p.classList.toggle("expanded");
  btn.textContent = open ? t("Show less") : t("Read more");
});

// ── 簡介:Google Books 沒料時的第二資料源 → 中文維基百科(中文書常只有 wiki 有簡介)
//   一次請求同時做「搜尋 + 取首段摘要」,再用基底書名比對挑對條目:
//   排除作者頁、電影/電視/遊戲等改編作品條目,避免抓到同名不同物
async function fetchWikiDesc(title, author) {
  try {
    const auth = (author || "").split(",")[0].trim();
    const q = encodeURIComponent(title + (auth ? " " + auth : ""));
    const url = `https://zh.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${q}&gsrlimit=5&prop=extracts&exintro=1&explaintext=1&exlimit=max&variant=zh-tw&format=json&origin=*`;
    const data  = await (await fetch(url)).json();
    const pages = Object.values(data.query?.pages || {}).sort((a, b) => (a.index || 99) - (b.index || 99));
    const norm  = s => (s || "").replace(/\s+/g, "").toLowerCase();
    const bookT = norm(title);
    for (const pg of pages) {
      const base   = norm(pg.title.replace(/\s*\(([^)]*)\)\s*$/, ""));
      const suffix = (pg.title.match(/\(([^)]*)\)\s*$/) || [])[1] || "";
      if (!base || norm(pg.title) === norm(auth)) continue;                       // 作者本人的條目
      if (!(bookT.includes(base) || base.includes(bookT))) continue;             // 書名對不上(含副標情況)
      if (/電影|电影|電視|电视|遊戲|游戏|動畫|动画|專輯|专辑|歌曲|樂團|乐团/.test(suffix)) continue; // 改編/同名作品
      const ex = cleanDesc(pg.extract || "");
      if (ex) return { text: ex, url: "https://zh.wikipedia.org/wiki/" + encodeURIComponent(pg.title) };
    }
  } catch {}
  return null;
}

// ── 簡介:載入。共享書庫只存維基百科的簡介;Google 圖書的不存,每次開站第一次看這本書時即時取:
//   書庫裡的維基簡介 → 書目代理 → Google Books → 中文維基(維基查到就寫回書庫,之後全站直接讀)
let descReqKey = null;     // 防止快速連點兩本書時,慢的那筆回來蓋掉新的
const descCache = new Map();   // 書的 key → 簡介(null = 真的查無);只活在這次開站,同一本重開不重打 API
// 書目資料裡存著的簡介能不能用:只有明確記著來自維基百科的才算數(沒記來源的舊資料都是 Google 來的)
function storedWikiDesc(c) {
  const text = c && c.descSource === "wikipedia" ? cleanDesc(c.description) : "";
  return text ? { text, source: "wikipedia", url: c.descUrl || "" } : null;
}
// b = 書目資料 { title, author, isbn13, description?, descSource?, descUrl? }(自己書架上的書沒有後三個)
async function loadDescription(key, b) {
  descReqKey = key;
  const title = b.title || "", firstAuthor = (b.author || "").split(",")[0].trim();
  let desc = storedWikiDesc(b) || descCache.get(key);
  if (desc !== undefined) { renderDescription(desc); return; }
  renderDescription(null);
  const ref = db.collection("catalog").doc(key);
  let isbn13 = normIsbn13(b.isbn13), failed = false;
  try {
    const snap = await ref.get();
    if (snap.exists) {
      const c = snap.data();
      desc = storedWikiDesc(c);
      isbn13 = isbn13 || normIsbn13(c.isbn13);
      if (PURGE_STORED_GB_DESC && currentUser && c.description && c.descSource !== "wikipedia") {
        // 只拿掉這一個欄位,評分聚合、封面等都不碰
        ref.update({ description: firebase.firestore.FieldValue.delete() })
          .catch(e => console.warn("purge stored description:", e.code || e));
      }
    }
  } catch {}
  const fromGoogle = (text, gbId, isbn) => ({ text, source: "google",
    url: googleBookUrl(gbId, isbn) || "https://www.google.com/search?tbm=bks&q=" + encodeURIComponent(title) });
  if (!desc && title) {
    try {   // 先問書目代理(有快取):只採用書名對得上的那筆的簡介
      const r = await apiJSON("/v1/search", { q: `${title} ${firstAuthor}`.trim(), lang: currentLang || "" });
      const m = (r.items || []).find(x => x.description && sameTitle(title, x.title));
      if (m) desc = fromGoogle(m.description, "", normIsbn13(m.isbn13) || isbn13);
    } catch {}
    if (!desc) try {
      const q   = encodeURIComponent(`intitle:"${title}"` + (firstAuthor ? ` inauthor:"${firstAuthor}"` : ""));
      const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${q}&maxResults=5&key=${GBOOKS_KEY}`);
      if (!res.ok) throw new Error("google books " + res.status);
      // 第一筆常是沒有簡介的舊版本 → 拿前 5 筆裡第一個「書名對得上又有簡介」的,都沒有才看第一筆
      const items = (await res.json()).items || [];
      const text  = x => cleanDesc(x?.volumeInfo?.description);
      const it    = items.find(x => text(x) && sameTitle(title, x.volumeInfo.title)) || items[0];
      if (text(it)) desc = fromGoogle(text(it), it.id, isbn13);
    } catch { failed = true; }   // 配額用完 / 斷線:這次不記成「查無」,下次打開再試
    if (!desc) {
      const wiki = await fetchWikiDesc(title, b.author);
      if (wiki) {
        desc = { text: wiki.text, source: "wikipedia", url: wiki.url };
        if (currentUser) ref.set({ description: wiki.text, descSource: "wikipedia", descUrl: wiki.url }, { merge: true }).catch(() => {});
      }
    }
  }
  if (desc || !failed) descCache.set(key, desc || null);
  if (descReqKey === key) renderDescription(desc);
}

// ── 手機版分頁籤:評論 / 讀書會 切換(桌面雙欄並排,籤列隱藏)──
function setSocialTab(showClub) {
  document.querySelector("#detailModal .modal-detail").classList.toggle("disc-open", showClub);
  document.getElementById("tabReviews").classList.toggle("active", !showClub);
  document.getElementById("tabClub").classList.toggle("active", showClub);
}
document.getElementById("tabReviews").addEventListener("click", () => setSocialTab(false));
document.getElementById("tabClub").addEventListener("click", () => setSocialTab(true));

// 詳情頁的兩段進度文字(openDetail 與切換語言共用)
function progressText(b) {
  const pct = bookPct(b);
  if (pct === null) return t("No page info");
  if (b.progressPct != null && b.progressPct !== "") return `${pct}%`;   // 這本是用 % 追蹤
  return t("{a} / {b} pages ({pct}%)", { a: b.currentPage || 0, b: b.totalPages, pct });
}
// 顯示用:句首的書本符號換成線條圖示(readInfoHTML 的原字串 tests/smoke.js 會逐字比對,不改)
function readInfoIcon(b) { return readInfoHTML(b).replace("📖", icon("book-open")); }
function readInfoHTML(b) {
  const pct = bookPct(b) ?? 0;
  return b.totalPages
    ? t("📖 Based on your progress: <strong>{pct}%</strong> read ({a} / {b} pages)", { pct, a: b.currentPage || 0, b: b.totalPages })
    : t("📖 No page data — your progress will be shown as <strong>{pct}%</strong>", { pct });
}

function openDetail(id) {
  currentDetailId = id;
  const b = allBooks.find(x => x.id === id);
  if (!b) return;

  // 書架模式:還原私人書架專屬區塊、隱藏「加入書架」鈕
  detailMode = "shelf";
  activeCatalogKey = b.catalogKey || catalogKeyFor(b.title, b.author);
  document.querySelectorAll(".detail-shelf-only").forEach(el => el.style.display = "");
  updateHideToggleUI(b.hidden);   // 反映這本書目前是否對別人隱藏
  const addShelfBtn = document.getElementById("addToShelfBtn");
  if (addShelfBtn) addShelfBtn.style.display = "none";
  document.getElementById("detailCover").style.display = "";

  document.getElementById("detailTitle").textContent  = b.title;
  document.getElementById("detailAuthor").textContent = b.author || "";
  document.getElementById("detailGenre").textContent  = genreLabel(b.genre);

  const statusEl = document.getElementById("detailStatus");
  statusEl.innerHTML = `<span class="status-badge status-${escHtml(b.status)}">${escHtml(t(b.status))}</span>`;

  const fmtEl = document.getElementById("detailFormat");
  if (fmtEl) {
    if (b.format) { fmtEl.innerHTML = `${icon("library")}<span>${escHtml(t(b.format))}</span>`; fmtEl.style.display = ""; }
    else fmtEl.style.display = "none";
  }

  const pct = bookPct(b);
  const byPct = b.progressPct != null && b.progressPct !== "";   // 這本是用 % 追蹤?
  document.getElementById("detailProgressBar").style.width  = pct !== null ? pct + "%" : "0%";
  document.getElementById("detailProgressText").textContent = progressText(b);

  // 進度編輯:依「頁數 / %」模式切換輸入框
  const mode = byPct || !b.totalPages ? "pct" : "page";   // 沒頁數(電子書)預設用 %
  document.getElementById("progressMode").value              = mode;
  document.getElementById("detailCurrentPage").value         = b.currentPage || 0;
  document.getElementById("detailTotalPages").textContent    = t("/ {n} pages", { n: b.totalPages || "?" });
  document.getElementById("detailProgressPct").value         = byPct ? pct : (pct ?? 0);
  setProgressMode(mode);

  const coverEl = document.getElementById("detailCover");
  if (b.cover) {
    const hi = hiCover(b.cover), lo = tidyCover(b.cover);
    let triedLo = (hi === lo);
    coverEl.onerror = () => {
      if (!triedLo) { triedLo = true; coverEl.src = lo; return; }   // 高解析沒有 → 退回原版
      coverEl.src = ""; coverEl.style.display = "none";
    };
    coverEl.src = hi;
    coverEl.style.display = "";
  } else {
    coverEl.style.display = "none";
  }

  const dates = [];
  if (b.startDate)  dates.push(t("Started: {d}",  { d: b.startDate }));
  if (b.finishDate) dates.push(t("Finished: {d}", { d: b.finishDate }));
  document.getElementById("detailDates").textContent = dates.join("  ·  ");
  document.getElementById("detailNotes").textContent = b.notes || "";
  const oldNotes = document.getElementById("detailOldNotes");
  oldNotes.hidden = !oldNotesById.has(b.id); oldNotes.open = false;
  oldNotes.querySelector(".detail-notes").textContent = oldNotesById.get(b.id) || "";

  detailModal.classList.add("open");
  setSocialTab(false);
  loadDescription(activeCatalogKey, { title: b.title, author: b.author, isbn13: b.isbn13 });
  loadReviews(b.catalogKey || catalogKeyFor(b.title, b.author));
  loadDiscussion(b.catalogKey || catalogKeyFor(b.title, b.author));

  // Reset review form
  selectedRating = 0;
  renderStars(0);
  updateStarLabel(0, true);
  document.getElementById("reviewText").value = "";

  // Auto-fill reviewer name from current user
  if (currentUser) {
    const name = currentUser.displayName || currentUser.email.split("@")[0];
    document.getElementById("reviewerName").value = name;
  }

  // Auto read %
  const reviewPct = bookPct(b) ?? 0;
  document.getElementById("reviewPct").value = reviewPct;
  document.getElementById("reviewReadInfo").innerHTML = readInfoIcon(b);
  paintHiddenBook(true);
}

// 書頁:隱藏的書評分只留星星(存自己書架),討論區提醒留言是公開的。一律看 isHiddenKey → 從書架或探索打開都一樣。
// opened = 剛打開這本書 → 星星預填書架上的評分;否則保留他正在選的
function paintHiddenBook(opened) {
  const box = document.querySelector(".write-review"), on = isHiddenKey(activeCatalogKey);
  const changed = box.classList.contains("is-private") !== on;
  // 字打到一半,書被隱藏了 → 換成私人版,但文字欄和說明留著,直到這一頁關掉
  if (opened || (changed && !on)) box.classList.remove("keep-draft");
  else if (on && changed && document.getElementById("reviewText").value.trim()) box.classList.add("keep-draft");
  box.classList.toggle("is-private", on);
  document.getElementById("discHiddenNote").style.display = on ? "" : "none";
  const btn = document.getElementById("submitReviewBtn");
  if (!btn.disabled) setKeyText(btn, on ? "Save rating" : "Submit Review");
  if (opened || !on) prefilled = 0;
  if (on && (opened || !selectedRating || selectedRating === prefilled)) {   // 他自己點過的不蓋掉
    const own = shelfRating(activeCatalogKey);
    if (opened || changed || own !== selectedRating) { selectedRating = own; renderStars(own); updateStarLabel(own, true); }
    prefilled = own;
  }
  if (on || changed) renderTripleRating(...lastTriple);
}
// 按鈕文字會隨情況換 → 連 key 一起記,切語言才認得現在這一個
function setKeyText(el, key) { el.dataset.i18nKey = key; el.textContent = t(key); }

document.getElementById("closeDetailModal").addEventListener("click", () => {
  detailModal.classList.remove("open");
  if (reviewsUnsub) { reviewsUnsub(); reviewsUnsub = null; }
});
detailModal.addEventListener("click", e => {
  if (e.target === detailModal) {
    detailModal.classList.remove("open");
    if (reviewsUnsub) { reviewsUnsub(); reviewsUnsub = null; }
  }
});

// ══════════════════════════════════════════
//  REVIEWS
// ══════════════════════════════════════════

let selectedRating = 0;
let prefilled      = 0;   // 隱藏的書:星星先帶出書架上的評分,這是帶出來的那個數字
let reviewsUnsub   = null;
// 公開書架主人(看別人書時才有值)→ 三評分面板的「他的評分」來源
let publicShelfOwner = { uid: null, name: "", rating: null };

// 三評分並列:他的自評(看別人書架時)/ 我的評分 / 平均分。資料優先用 catalog reviews,缺則回退書架自評。
let lastTriple = [[], 0, 0];
function renderTripleRating(reviews, avg, count) {
  lastTriple = [reviews, avg, count];
  const el = document.getElementById("tripleRating");
  if (!el) return;
  const star = v => (v > 0 ? `★ ${Number(v).toFixed(1)}` : "—");
  // 我的評分:我的 review,否則我書架上同一本的自評(隱藏的書反過來:先看書架)
  let myRating = 0;
  const myReview = currentUser && reviews.find(r => r.uid === currentUser.uid || r.id === currentUser.uid);
  const pubRating = (myReview && myReview.rating > 0) ? myReview.rating : 0;
  myRating = isHiddenKey(activeCatalogKey) ? (shelfRating(activeCatalogKey) || pubRating) : (pubRating || shelfRating(activeCatalogKey));
  // 他的評分:只在「正在看別人公開書架」時顯示
  let ownerRating = null, ownerName = "";
  if (detailMode === "catalog" && viewingPublicUid && publicShelfOwner.uid === viewingPublicUid && !isMuted(viewingPublicUid)) {
    ownerName = publicShelfOwner.name || t("them");
    const oRev = reviews.find(r => r.uid === viewingPublicUid);
    ownerRating = (oRev && oRev.rating > 0) ? oRev.rating : (publicShelfOwner.rating || 0);
  }
  const cell = (label, val, cls) => `<div class="tr-cell ${cls||""}"><div class="tr-label">${escHtml(label)}</div><div class="tr-val">${val}</div></div>`;
  let html = "";
  if (ownerRating !== null) html += cell(ownerName, star(ownerRating), "tr-owner");
  html += cell(t("You"), star(myRating), "tr-me");
  html += cell(t("Average"), avg > 0 ? `${star(avg)} <span class="tr-count">(${count||0})</span>` : "—", "tr-avg");
  el.innerHTML = html;
  // 完全無資料就不顯示
  el.style.display = (ownerRating || myRating || avg > 0) ? "flex" : "none";
}

// Build quarter-star picker
(function buildStarPicker() {
  const picker = document.getElementById("starPicker");
  picker.innerHTML = "";
  for (let i = 1; i <= 5; i++) {
    const unit = document.createElement("span");
    unit.className    = "star-unit";
    unit.dataset.star = i;
    unit.innerHTML    = `<span class="star-bg">★</span><span class="star-fg">★</span>`;
    picker.appendChild(unit);
  }

  function eventClientX(e) {
    if (e.touches && e.touches[0]) return e.touches[0].clientX;
    if (e.changedTouches && e.changedTouches[0]) return e.changedTouches[0].clientX;
    return e.clientX;
  }
  function ratingFromEvent(e) {
    const rect      = picker.getBoundingClientRect();
    const x         = Math.max(0, eventClientX(e) - rect.left);
    const starWidth = rect.width / 5;
    const starIdx   = Math.min(4, Math.floor(x / starWidth));
    const fraction  = (x - starIdx * starWidth) / starWidth;
    const quarter   = Math.ceil(+(fraction / 0.25).toFixed(6)) * 0.25 || 0.25;   // toFixed:吃掉浮點誤差,剛好半星不會跳成 3.75
    return Math.min(5, +(starIdx + quarter).toFixed(2));
  }

  picker.addEventListener("mousemove",  e => { renderStars(ratingFromEvent(e)); updateStarLabel(ratingFromEvent(e), false); });
  picker.addEventListener("mouseleave", () => { renderStars(selectedRating); updateStarLabel(selectedRating, true); });
  picker.addEventListener("click",      e => {
    selectedRating = ratingFromEvent(e);
    renderStars(selectedRating);
    updateStarLabel(selectedRating, true);
  });
  // 觸控:手指拖過星星即時設定評分;preventDefault 擋住彈窗/頁面跟著捲動(手機「拖不動」的主因)
  const onStarTouch = e => {
    e.preventDefault();
    selectedRating = ratingFromEvent(e);
    renderStars(selectedRating);
    updateStarLabel(selectedRating, true);
  };
  picker.addEventListener("touchstart", onStarTouch, { passive: false });
  picker.addEventListener("touchmove",  onStarTouch, { passive: false });
})();

function renderStars(rating) {
  document.querySelectorAll("#starPicker .star-unit").forEach((unit, i) => {
    const fg   = unit.querySelector(".star-fg");
    const diff = rating - i;
    if (diff >= 1)     fg.style.width = "100%";
    else if (diff > 0) fg.style.width = (diff * 100).toFixed(0) + "%";
    else               fg.style.width = "0%";
  });
}

function updateStarLabel(rating, committed) {
  const el = document.getElementById("starPickLabel");
  if (!rating) { el.textContent = t("Select rating"); el.style.color = "var(--ink-faint)"; return; }
  const label =
    rating <= 1 ? t("Didn't like it") :
    rating <= 2 ? t("It was ok")       :
    rating <= 3 ? t("Liked it")        :
    rating <= 4 ? t("Really liked it") :
                  t("Amazing!");
  el.textContent = `${rating} — ${label}`;
  el.style.color = committed ? "var(--gold-ink)" : "var(--ink-soft)";
}

function starsHTML(rating) {
  if (!rating) return "";
  let html = "";
  for (let i = 1; i <= 5; i++) {
    const diff = rating - (i - 1);
    if      (diff >= 1)    html += `<span style="color:var(--gold)">★</span>`;
    else if (diff >= 0.75) html += `<span style="color:var(--gold);opacity:.85">★</span>`;
    else if (diff >= 0.5)  html += `<span style="color:var(--gold);opacity:.6">★</span>`;
    else if (diff >= 0.25) html += `<span style="color:var(--gold);opacity:.35">★</span>`;
    else                   html += `<span style="color:var(--line-strong)">★</span>`;
  }
  return html;
}

// 目前詳情 Modal 對應的 catalog 鑰匙(書架模式與探索模式共用)
function currentCatalogKey() { return activeCatalogKey; }

// 書架上對得到這把鑰匙、沒隱藏的書:公開書評送出時要在同一筆交易裡一起檢查
function guardBookIds(key) { return allBooks.filter(b => !b.hidden && bookKeys(b).includes(key)).map(b => b.id); }

// 新增/編輯公開評論（一人一書一則：用 uid 當文件 id），並用交易同步更新平均分。
// guardIds = 書架上的這本書(見 guardBookIds):交易裡先讀它。別的分頁剛把它隱藏 → 丟 now-hidden,整筆不寫;
// 沒有的話評分同時寫回書架。兩邊都改同一份書文件,所以「隱藏」和「公開書評」不可能同時成功。
// activity = 要一起寫的書評動態;放在同一筆交易,才不會在書被隱藏、動態清完之後才冒出來。
// seen = 他看過的自己的文字(陣列:畫面預填的、這個視窗送過的)。伺服器上其實是別的內容(沒載到 / 別台裝置剛寫)→ 空白就沿用原文,有打字就丟 unseen-review 讓他決定
// 站長的一次性遷移不傳這三個(只寫公開評分,不加 reviewCount)
async function applyReviewToCatalog(catalogKey, uid, reviewData, guardIds = [], activity = null, seen = null) {
  const catRef = db.collection("catalog").doc(catalogKey);
  const revRef = catRef.collection("reviews").doc(uid);
  const actRef = db.collection("activity").doc();   // 在交易外先建好 → 自動重跑時還是同一則
  const FV = firebase.firestore.FieldValue, shelf = booksCol, away = hiddenCol;
  let isNew = false;
  await db.runTransaction(async tx => {
    const catSnap = await tx.get(catRef);
    const revSnap = await tx.get(revRef);
    isNew = !revSnap.exists;
    const mine = [];
    for (const id of guardIds) {
      const b = await tx.get(shelf.doc(id));
      if (b.exists ? b.data().hidden === true : (await tx.get(away.doc(id))).exists) throw nowHiddenError();
      if (b.exists) mine.push(b);   // 兩邊都沒有 = 剛刪掉 → 略過
    }
    const me = activity && isNew ? await tx.get(db.collection("users").doc(uid)) : null;
    let sum   = (catSnap.exists && catSnap.data().ratingSum)   || 0;
    let count = (catSnap.exists && catSnap.data().ratingCount) || 0;
    const newR = reviewData.rating || 0;
    if (revSnap.exists) {
      sum = sum - (revSnap.data().rating || 0) + newR;   // 編輯：調整差額
    } else {
      sum += newR; count += 1;                            // 新增
    }
    const data = { ...reviewData };
    const old = (revSnap.exists && revSnap.data().text) || "";
    if (seen !== null && old && !seen.includes(old) && data.text !== old) {
      if (data.text) throw Object.assign(new Error("unseen-review"), { code: "unseen-review", text: old });
      data.text = old;
    }
    if (revSnap.exists && revSnap.data().createdAt) data.createdAt = revSnap.data().createdAt; // 編輯保留原始時間
    tx.set(revRef, data);
    tx.set(catRef, {
      ratingSum: sum, ratingCount: count,
      updatedAt: FV.serverTimestamp(),
    }, { merge: true });
    // 評分寫回自己書架 → 相容度②(評分一致)即時吃得到。ratedAt 讓同分數重評也一定改到書文件,隱藏那邊才擋得到
    // 用改名前的舊書名評分 → 只擋隱藏,不改書架上的星等
    mine.forEach(b => tx.update(b.ref, { ...(currentKeys(b.data()).includes(catalogKey) && { rating: newR }), ratedAt: FV.serverTimestamp() }));
    if (me) tx.set(me.ref, { reviewCount: countAfter(me, 1) }, { merge: true });   // discovery 排序用
    if (activity) tx.set(actRef, activity);
  });
  return { isNew };
}

// 送出公開書評;要蓋掉他沒看到的原文時,先把原文給他看、問過才換。回 null = 他不換,什麼都沒寫
async function postReview(title, seen, catalogKey, uid, ...rest) {
  for (;;) {
    try { return await applyReviewToCatalog(catalogKey, uid, ...rest, seen); }
    catch (e) {
      if (e.code !== "unseen-review") throw e;
      if (currentUser?.uid !== uid || !confirm(t("You already reviewed “{title}”:\n\n{text}\n\nReplace it with the new review?", { title, text: e.text }))) return null;
      seen = [...seen, e.text];
    }
  }
}

// 交易的寫入段:刪掉一則公開評論,平均分扣回去
function dropReview(tx, catSnap, revSnap) {
  const c = catSnap.data() || {};
  tx.delete(revSnap.ref);
  if (!catSnap.exists) return;
  tx.set(catSnap.ref, {
    ratingSum:   Math.max(0, (c.ratingSum || 0) - (revSnap.data().rating || 0)),
    ratingCount: Math.max(0, (c.ratingCount || 0) - 1),
    updatedAt:   firebase.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
}

// 刪除自己的公開評論，並用交易回扣平均分
async function removeReviewFromCatalog(catalogKey, uid) {
  const catRef = db.collection("catalog").doc(catalogKey);
  const revRef = catRef.collection("reviews").doc(uid);
  let removed = false;
  await db.runTransaction(async tx => {
    const revSnap = await tx.get(revRef);
    const catSnap = await tx.get(catRef);
    if (!revSnap.exists) return;
    const me = await tx.get(db.collection("users").doc(uid));
    removed = true;
    dropReview(tx, catSnap, revSnap);
    tx.set(me.ref, { reviewCount: countAfter(me, -1) }, { merge: true });
  });
  return { removed };
}

// 讀取某本書的「全站公開評論」
function loadReviews(catalogKey) {
  if (reviewsUnsub) reviewsUnsub();
  lastTriple = [[], 0, 0];
  if (!catalogKey) { renderReviews([]); return; }
  const reviewsCol = db.collection("catalog").doc(catalogKey).collection("reviews");
  reviewsUnsub = reviewsCol.orderBy("createdAt", "desc").onSnapshot(
    snap => renderReviews(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
    err  => { console.warn("loadReviews:", err); renderReviews([]); }
  );
}

function renderReviews(reviews) {
  const aggScore    = document.getElementById("aggScore");
  const aggStars    = document.getElementById("aggStars");
  const aggCount    = document.getElementById("aggCount");
  const ratingBars  = document.getElementById("ratingBars");
  const reviewsList = document.getElementById("reviewsList");
  lastReviews = reviews;
  reviews = reviews.filter(r => !isGone(r.uid || r.id, reviewPath(currentCatalogKey(), r.uid || r.id)));   // 封鎖的人 / 我檢舉過的 → 連平均與則數一起不算

  // 評論區置頂規則:有自己的評論→表單隱藏(自己的卡會在列表最上面);沒寫過且已登入→表單置頂引導填寫
  const myUid = currentUser && currentUser.uid;
  const hasOwnReview = !!(myUid && reviews.some(r => r.uid === myUid || r.id === myUid));
  const writeReviewBox = document.querySelector(".write-review");
  if (writeReviewBox) writeReviewBox.style.display = hasOwnReview ? "none" : "";

  // 沒人評論時藏掉「平均分/星等/長條」彙總列,讓「寫評論」表單成為最上面那一欄
  const reviewsAggregate = document.getElementById("reviewsAggregate");
  const showAggregate = show => {
    if (reviewsAggregate) reviewsAggregate.style.display = show ? "" : "none";
    if (ratingBars)       ratingBars.style.display       = show ? "" : "none";
  };

  if (!reviews.length) {
    showAggregate(false);
    reviewsList.innerHTML = `<div class="reviews-empty">${t("No reviews yet — be the first!")}</div>`;
    renderTripleRating([], 0, 0);
    return;
  }
  showAggregate(true);

  // 自己的評論置頂(一眼看到自己評過沒);其餘維持原本 createdAt 倒序。slice 不動原陣列
  if (myUid) {
    const own = r => (r.uid === myUid || r.id === myUid) ? 1 : 0;
    reviews = reviews.slice().sort((a, b) => own(b) - own(a));
  }

  const withRating = reviews.filter(r => r.rating > 0);
  const avg = withRating.length ? withRating.reduce((s,r) => s+r.rating, 0) / withRating.length : 0;
  aggScore.textContent = avg.toFixed(1);
  aggStars.innerHTML   = starsHTML(avg);
  aggCount.textContent = t(reviews.length === 1 ? "{n} review" : "{n} reviews", { n: reviews.length });
  renderTripleRating(reviews, avg, withRating.length);

  const counts = [0,0,0,0,0,0];
  withRating.forEach(r => { const n = Math.round(r.rating); if (n >= 1 && n <= 5) counts[n]++; });
  ratingBars.innerHTML = [5,4,3,2,1].map(n => {
    const pct = withRating.length ? Math.round((counts[n]/withRating.length)*100) : 0;
    return `<div class="rating-bar-row">
      <span class="bar-label">${n}★</span>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
      <span class="bar-count">${counts[n]}</span>
    </div>`;
  }).join("");

  reviewsList.innerHTML = reviews.map(r => {
    const isOwn    = currentUser && (r.uid === currentUser.uid || r.id === currentUser.uid);
    const initials = (r.reviewerName || "?").slice(0, 2).toUpperCase();
    const date     = r.createdAt?.toDate
      ? r.createdAt.toDate().toLocaleDateString("en-US", { year:"numeric", month:"short", day:"numeric" })
      : "";
    return `<div class="review-card${isOwn ? " review-card-own" : ""}">
      <div class="review-top">
        <div class="reviewer-avatar">${escHtml(initials)}</div>
        <div class="reviewer-name clickable" data-uid="${escHtml(r.uid || r.id || "")}">${escHtml(nameTag(r.reviewerName || "Anonymous", r.tag))}</div>
        ${isOwn ? `<span class="review-own-tag">${t("Your review")}</span>` : ""}
        ${r.rating ? `<div class="review-stars">${starsHTML(r.rating)}<span class="review-score">${r.rating}</span></div>` : ""}
        ${r.readPercent != null ? `<div class="review-read-badge">${escHtml(t("Read {n}%", { n: r.readPercent }))}</div>` : ""}
        ${isOwn ? `<button class="btn-delete-review" data-id="${r.id}" title="${t("Delete your review")}" aria-label="${t("Delete your review")}">${icon("trash-2")}</button>` : ""}
        ${moreBtnHtml("review", { uid: r.uid || r.id, displayName: r.reviewerName, tag: r.tag, path: reviewPath(currentCatalogKey(), r.uid || r.id), excerpt: r.text || (r.rating ? `★ ${r.rating}` : "") })}
      </div>
      ${r.text ? `<div class="review-text">${escHtml(r.text)}</div>` : ""}
      <div class="review-date">${date}</div>
      <div class="review-replies" data-rev="${escHtml(r.uid || r.id || "")}">
        <button class="review-reply-toggle" data-rev="${escHtml(r.uid || r.id || "")}">${icon("message-square")}<span>${t("Reply")}</span></button>
      </div>
    </div>`;
  }).join("");

  // Bind delete buttons
  reviewsList.querySelectorAll(".btn-delete-review").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (btn.disabled || !confirm(t("Delete your review?"))) return;
      btn.disabled = true;
      try {
        const key = currentCatalogKey(), uid = currentUser.uid;
        await dropActivity(uid, (await ownActivityOf(uid, [key])).filter(d => d.data().type === "review"));   // 動態牆上的全文也一起刪;放前面 → 失敗時書評還在,再按一次就好
        await removeReviewFromCatalog(key, uid);
      } catch(e) { alert(t("Failed to delete") + ": " + e.message); }
      btn.disabled = false;
    });
  });

  // Bind 評論者名稱 → 看對方公開書架
  reviewsList.querySelectorAll(".reviewer-name.clickable").forEach(el => {
    el.addEventListener("click", () => {
      const uid = el.dataset.uid;
      if (uid) { detailModal.classList.remove("open"); loadPublicShelf(uid); }
    });
  });

  // Bind 回覆展開
  reviewsList.querySelectorAll(".review-reply-toggle").forEach(btn => {
    btn.addEventListener("click", () => {
      btn.style.display = "none";
      expandReplies(btn.dataset.rev, btn.closest(".review-replies"));
    });
  });
}

// 送出評分前:書架(含隱藏書)載完才知道這本是不是隱藏的。回傳 true = 隱藏、false = 公開;
// 跟表單現在的樣子對不上(別的分頁剛切換)→ 回 null,呼叫端換成對的表單,讓他看過再按一次
async function ratingIsPrivate(key, shown) {
  for (let i = 0; !booksLoaded && i < 40; i++) await new Promise(r => setTimeout(r, 200));
  if (!booksLoaded) throw codedError("timeout");
  let known = true;
  if (!hiddenUnsub) {   // 隱藏書清單的監聽斷了 → 重開再等一次。permission-denied = 規則還沒上線 = 隱藏書都還在 books 裡,照本機判斷
    try { await withTimeout(startHiddenListener(), 8000); known = !hiddenErr || hiddenErr === "permission-denied"; }
    catch (e) { known = false; if (hiddenUnsub) { hiddenUnsub(); hiddenUnsub = null; } }
  }
  const now = isHiddenKey(key);
  if (!now && !known) throw new Error(t("Can't check your hidden books right now. Please reload and try again."));
  return now === shown ? now : null;
}
function nowHiddenError() {
  return Object.assign(new Error(t("This book was just hidden (maybe from another tab or device), so your review was not posted. Your text is still below. Copy it to your private notes if you want to keep it.")), { code: "now-hidden" });
}
// 伺服器說這本書隱藏了,等這個分頁也收到(最多 5 秒)
async function waitHiddenKey(key) {
  for (let i = 0; i < 25 && !isHiddenKey(key); i++) await new Promise(r => setTimeout(r, 200));
  return isHiddenKey(key);
}
// 公開書評送出之後的第二道檢查。送出時書架上沒有這本書(例如從探索評分)→ 沒有書文件可以在交易裡檢查,
// 回頭向伺服器確認它是不是剛在別處加進書架又隱藏了;是的話立刻收回 / 詢問
async function recheckAfterPost(key, guardIds) {
  const uid = currentUser.uid, col = hiddenCol;
  if (!guardIds.length) {
    try {
      const snap = await withTimeout(col.get({ source: "server" }));
      if (!snap.docs.some(d => bookKeys({ id: d.id, ...d.data() }).includes(key))) return;
      await waitHiddenKey(key);
    } catch (e) { console.warn("recheckAfterPost:", e.code || e); }   // 查不到 → 下次登入的檢查會補
  }
  if (currentUser?.uid === uid && isHiddenKey(key)) sweepHiddenReviewsOnce(true);
}

document.getElementById("submitReviewBtn").addEventListener("click", async () => {
  if (!currentUser) { alert(t("Please sign in first.")); return; }
  if (document.querySelector(".write-review").classList.contains("is-private")) { submitHiddenRating(); return; }
  const name = document.getElementById("reviewerName").value.trim();
  const text = document.getElementById("reviewText").value.trim();
  const pct  = parseInt(document.getElementById("reviewPct").value);
  if (!name)           { alert(t("Please enter your name or nickname.")); return; }
  if (!selectedRating) { alert(t("Please select a star rating.")); return; }

  const catalogKey = currentCatalogKey();
  if (!catalogKey)     { alert(t("Cannot locate this book in the catalog.")); return; }

  const btn = document.getElementById("submitReviewBtn");
  const about = { key: catalogKey, title: document.getElementById("detailTitle").textContent, cover: document.getElementById("detailCover").src };
  const rating = selectedRating;
  btn.disabled = true; btn.textContent = t("Submitting...");
  try {
    if (await ratingIsPrivate(catalogKey, false) === null) { btn.disabled = false; paintHiddenBook(); return; }
    const guardIds = guardBookIds(catalogKey);
    const posted = await postReview(about.title, [], catalogKey, currentUser.uid, {
      uid:          currentUser.uid,
      reviewerName: name,
      tag:          myTag(),
      rating,
      text,
      readPercent:  Number.isFinite(pct) ? pct : null,
      photoURL:     myPhoto(),
      createdAt:    firebase.firestore.FieldValue.serverTimestamp(),
      updatedAt:    firebase.firestore.FieldValue.serverTimestamp(),
    }, guardIds, activityData("review", about, { rating, text }));
    if (!posted) { btn.disabled = false; paintHiddenBook(); return; }   // 他選擇留著原本那則 → 打好的字留在表單
    if (window.cstat) { if (posted.isNew) cstat.track("review_post"); cstat.action(); }
    if (currentCatalogKey() === catalogKey) {   // 送出途中換到別本書 → 那裡正在打的字不能清
      document.getElementById("reviewText").value = "";
      selectedRating = 0; renderStars(0); updateStarLabel(0, true);
    }
    recheckAfterPost(catalogKey, guardIds);
  } catch(e) {
    if (e.code !== "now-hidden") alert(t("Failed") + ": " + e.message);
    else if (currentCatalogKey() === catalogKey) {   // 剛被隱藏 → 什麼都沒公開;他打的字留在畫面上
      document.querySelector(".write-review").classList.add("keep-draft");
      await waitHiddenKey(catalogKey);
    } else showNote(e.message);
  }
  btn.disabled = false; paintHiddenBook();
});

// 隱藏的書:只把星等存到自己書架,不寫共享書庫、不加 reviewCount、不記動態
async function submitHiddenRating() {
  const key = currentCatalogKey(), rating = selectedRating;
  if (!rating) { alert(t("Please select a star rating.")); return; }
  const btn = document.getElementById("submitReviewBtn");
  btn.disabled = true; btn.textContent = t("Saving...");
  try {
    if (await ratingIsPrivate(key, true)) {
      await saveHiddenRating(key, rating);
      window.cstat && cstat.action();
      showNote(t("Rating saved."));
    }
  } catch (e) { alert(t("Failed") + ": " + e.message); }
  btn.disabled = false; paintHiddenBook();
}

// ── 讀完一本書 → 邀請評分+評論(鼓勵發表內容)──
let finishStarRating = 0;
let finishReviewCtx  = null;

function buildFinishStars() {
  const picker = document.getElementById("finishStarInput");
  const label  = document.getElementById("finishStarLabel");
  picker.innerHTML = "";
  for (let i = 1; i <= 5; i++) {
    const unit = document.createElement("span");
    unit.className    = "star-unit";
    unit.dataset.star = i;
    unit.innerHTML    = `<span class="star-bg">★</span><span class="star-fg">★</span>`;
    picker.appendChild(unit);
  }
  // 與主評論框同一套 0.25 粒度演算法(滑鼠位置→四分之一顆)
  const ratingFromEvent = e => {
    const rect      = picker.getBoundingClientRect();
    const cx        = (e.touches && e.touches[0]) ? e.touches[0].clientX
                    : (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientX
                    : e.clientX;
    const x         = Math.max(0, cx - rect.left);
    const starWidth = rect.width / 5;
    const starIdx   = Math.min(4, Math.floor(x / starWidth));
    const fraction  = (x - starIdx * starWidth) / starWidth;
    const quarter   = Math.ceil(+(fraction / 0.25).toFixed(6)) * 0.25 || 0.25;   // toFixed:吃掉浮點誤差,剛好半星不會跳成 3.75
    return Math.min(5, +(starIdx + quarter).toFixed(2));
  };
  const paint = rating => {
    picker.querySelectorAll(".star-unit").forEach((unit, i) => {
      const fg = unit.querySelector(".star-fg");
      const diff = rating - i;
      fg.style.width = diff >= 1 ? "100%" : diff > 0 ? (diff * 100).toFixed(0) + "%" : "0%";
    });
  };
  const showLabel = rating => { label.textContent = rating ? (rating + " ★") : t("Tap to rate"); };
  picker.onmousemove  = e => { const r = ratingFromEvent(e); paint(r); showLabel(r); };
  picker.onmouseleave = () => { paint(finishStarRating); showLabel(finishStarRating); };
  picker.onclick      = e => { finishStarRating = ratingFromEvent(e); paint(finishStarRating); showLabel(finishStarRating); };
  // 觸控拖曳:手指拖過星星即時設定;preventDefault 擋彈窗捲動。
  // 去重(buildFinishStars 每次開彈窗會重跑)→ 先移除上一輪的 listener 再加,避免累積。
  if (picker._onTouch) {
    picker.removeEventListener("touchstart", picker._onTouch);
    picker.removeEventListener("touchmove",  picker._onTouch);
  }
  const onTouch = e => { e.preventDefault(); finishStarRating = ratingFromEvent(e); paint(finishStarRating); showLabel(finishStarRating); };
  picker._onTouch = onTouch;
  picker.addEventListener("touchstart", onTouch, { passive: false });
  picker.addEventListener("touchmove",  onTouch, { passive: false });
  // 畫出呼叫端先設好的 finishStarRating(新書=0;已評過=預填原星等),不要永遠歸零
  paint(finishStarRating);
  showLabel(finishStarRating);
}

// 標記讀完後呼叫:一律跳出評分窗讓使用者在原地評分(不必滑到下面)。
// 已評過的書 → 預先填入原本的星等+評語,讓他直接確認或調整(不再「已評過就不跳」)。
async function maybePromptFinishReview(bookId) {
  if (!currentUser) return;
  const b = allBooks.find(x => x.id === bookId);
  if (!b) return;
  const key = b.catalogKey || catalogKeyFor(b.title, b.author);   // 與 openDetail 同一把鑰匙
  if (!key) return;
  let existing = null;
  const priv = isHiddenKey(key);
  if (priv) existing = { rating: b.rating || shelfRating(key) };   // 隱藏的書:預填書架上的評分,不看共享書庫
  else try {
    const snap = await db.collection("catalog").doc(key).collection("reviews").doc(currentUser.uid).get();
    if (snap.exists) existing = snap.data();
  } catch (e) {}   // 查不到 → 空白邀請;其實有寫過的話,送出時 postReview 會擋
  finishReviewCtx = { key, title: b.title, cover: b.cover, seen: [(existing && existing.text) || ""] };
  finishStarRating = (existing && existing.rating) || 0;          // 已評過 → 預填原星等
  buildFinishStars();                                            // 會依 finishStarRating 畫好星星+標籤
  document.getElementById("finishReviewText").value = (existing && existing.text) || "";
  document.getElementById("finishReviewBookTitle").textContent = t("How was {title}?", { title: b.title });
  setFinishPrivate(priv);
  document.getElementById("finishReviewModal").classList.remove("keep-draft");
  document.getElementById("finishReviewModal").classList.add("open");
}
// 隱藏的書:評分視窗只留星星和一行說明,沒有文字欄
function setFinishPrivate(on) {
  document.getElementById("finishReviewModal").classList.toggle("is-private", on);
  setKeyText(document.getElementById("finishReviewSubmit"), on ? "Save rating" : "Post review");
}

(function setupFinishReview() {
  const modal = document.getElementById("finishReviewModal");
  if (!modal) return;
  const close = () => modal.classList.remove("open");
  document.getElementById("finishReviewClose").addEventListener("click", close);
  document.getElementById("finishReviewSkip").addEventListener("click", close);
  modal.addEventListener("click", e => { if (e.target.id === "finishReviewModal") close(); });
  document.getElementById("finishReviewSubmit").addEventListener("click", async () => {
    if (!currentUser || !finishReviewCtx) return;
    if (!finishStarRating) {
      document.getElementById("finishStarLabel").textContent = t("Please tap a star to rate");
      return;
    }
    const btn = document.getElementById("finishReviewSubmit");
    const shown = modal.classList.contains("is-private");
    btn.disabled = true; btn.textContent = t(shown ? "Saving..." : "Submitting...");
    try {
      const priv = await ratingIsPrivate(finishReviewCtx.key, shown);
      if (priv === null) {   // 按鈕文字由 finally 補
        if (!shown && document.getElementById("finishReviewText").value.trim()) modal.classList.add("keep-draft");
        modal.classList.toggle("is-private", !shown);
        return;
      }
      if (priv) {
        await saveHiddenRating(finishReviewCtx.key, finishStarRating);
        window.cstat && cstat.action();
        showNote(t("Rating saved."));
        if (!modal.classList.contains("keep-draft") || !document.getElementById("finishReviewText").value.trim()) close();   // 還有沒複製走的字 → 留著,由他自己關
        return;
      }
      const ctx = finishReviewCtx, rating = finishStarRating, guardIds = guardBookIds(ctx.key);
      const text = document.getElementById("finishReviewText").value.trim(), seen = ctx.seen;
      ctx.seen = [...seen, text];   // 報失敗也可能其實寫進去了 → 他改過再送時,這份算他看過的
      const posted = await postReview(ctx.title, seen, ctx.key, currentUser.uid, {
        uid:          currentUser.uid,
        reviewerName: (currentUser.displayName || (myProfile && myProfile.displayName) || "Reader"),
        tag:          myTag(),
        photoURL:     myPhoto(),
        rating,
        text,
        readPercent:  100,
        // 沒有 createdAt 的評論不會出現在書頁(loadReviews 依 createdAt 排序)→ 這條路之前漏了
        createdAt:    firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt:    firebase.firestore.FieldValue.serverTimestamp(),
      }, guardIds, activityData("review", ctx, { rating }));
      if (!posted) return;   // 他選擇留著原本那則 → 視窗和打好的字都留著
      if (window.cstat) { if (posted.isNew) cstat.track("review_post"); cstat.action(); }
      close();
      recheckAfterPost(ctx.key, guardIds);
    } catch (e) {
      if (e.code !== "now-hidden") alert(t("Failed") + ": " + e.message);
      else {   // 剛被隱藏 → 什麼都沒公開;他打的字留在畫面上
        modal.classList.add("keep-draft");
        if (await waitHiddenKey(finishReviewCtx.key)) modal.classList.add("is-private");
      }
    } finally {
      btn.disabled = false; setFinishPrivate(modal.classList.contains("is-private"));
    }
  });
})();

// 切換「頁數 / %」進度輸入框的顯示
function setProgressMode(mode) {
  const isPct = mode === "pct";
  document.getElementById("detailCurrentPage").style.display = isPct ? "none" : "";
  document.getElementById("detailTotalPages").style.display  = isPct ? "none" : "";
  document.getElementById("detailProgressPct").style.display = isPct ? "" : "none";
  document.getElementById("detailPctSign").style.display     = isPct ? "" : "none";
}
document.getElementById("progressMode").addEventListener("change", e => setProgressMode(e.target.value));

document.getElementById("updatePageBtn").addEventListener("click", async () => {
  if (!currentDetailId || !booksCol) return;
  const b = allBooks.find(x => x.id === currentDetailId);
  const mode = document.getElementById("progressMode").value;
  const updates = {};
  if (mode === "pct") {
    // 用 % 追蹤(電子書/無固定頁數):存獨立 progressPct
    let pct = parseInt(document.getElementById("detailProgressPct").value) || 0;
    pct = Math.max(0, Math.min(100, pct));
    updates.progressPct = pct;
    if (pct >= 100) updates.status = "Finished";
    else if (pct > 0 && b && b.status !== "Now Reading") updates.status = "Now Reading";   // 有進度=正在閱讀
  } else {
    // 用頁數:存 currentPage,並清掉 progressPct(回到頁數推算)
    const newPage = parseInt(document.getElementById("detailCurrentPage").value) || 0;
    updates.currentPage = newPage;
    updates.progressPct = null;
    if (b && b.totalPages && newPage >= b.totalPages) updates.status = "Finished";
    else if (newPage > 0 && b && b.status !== "Now Reading") updates.status = "Now Reading";   // 有進度=正在閱讀
  }
  // 用頁數/% 把書讀到完(手機最常走這條),也要邀請評分——只在「剛從未完成→完成」時觸發
  const finishedNow = updates.status === "Finished" && (!b || b.status !== "Finished");
  const fid = currentDetailId;
  await bookDoc(currentDetailId).update(updates);
  window.cstat && cstat.action();
  openDetail(currentDetailId);
  if (finishedNow) maybePromptFinishReview(fid);
});

// 進度輸入框按 Enter = 按下「更新」鈕
["detailCurrentPage", "detailProgressPct"].forEach(id => {
  document.getElementById(id).addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); document.getElementById("updatePageBtn").click(); }
  });
});

// 一鍵「已完成」:不必填到 100%,直接標讀完(會議結論)
document.getElementById("markDoneBtn").addEventListener("click", async () => {
  if (!currentDetailId || !booksCol) return;
  const b = allBooks.find(x => x.id === currentDetailId);
  const updates = { status: "Finished" };
  if (b && b.totalPages > 0) { updates.currentPage = b.totalPages; updates.progressPct = null; }
  else { updates.progressPct = 100; }
  const finishedId = currentDetailId;
  await bookDoc(currentDetailId).update(updates);
  window.cstat && cstat.action();
  openDetail(currentDetailId);
  maybePromptFinishReview(finishedId);   // 讀完→邀請評分+評論
});

let editNotesBase = "";   // 打開編輯表單時的筆記;存檔時一樣 = 沒動過,不寫筆記
document.getElementById("editBookBtn").addEventListener("click", () => {
  const b = allBooks.find(x => x.id === currentDetailId);
  if (!b) return;
  detailModal.classList.remove("open");
  addModal.dataset.mode = "edit";
  openAddModal({ title: b.title, author: b.author, genre: b.genre, totalPages: b.totalPages, cover: b.cover, isbn13: b.isbn13 });
  document.getElementById("bookCurrentPage").value = b.currentPage || 0;
  document.getElementById("bookStatus").value       = b.status || "Want to Read";
  document.getElementById("bookFormat").value       = b.format || "";
  document.getElementById("bookStartDate").value    = b.startDate || "";
  document.getElementById("bookFinishDate").value   = b.finishDate || "";
  document.getElementById("bookNotes").value        = b.notes || "";
  editNotesBase = document.getElementById("bookNotes").value.trim();
  document.querySelector("#addModal .modal-header h2").textContent = t("Edit Book");
});

document.getElementById("deleteBookBtn").addEventListener("click", async () => {
  if (!currentDetailId || !booksCol) return;
  const notes = [allBooks.find(x => x.id === currentDetailId)?.notes, oldNotesById.get(currentDetailId)].join("\n").trim();   // 另外保存的那份也會一起刪
  if (!confirm(t(notes.search(MOVED_REVIEW_RE) >= 0
      ? "Delete this book? Its private notes include a review you moved there. They will be deleted too and can't be recovered."
      : notes ? "Delete this book? Its private notes will be deleted too." : "Delete this book?"))) return;
  const deleting = deleteBook(currentDetailId);   // 先決定要刪哪一邊,再收掉暫存
  movingBooks.delete(currentDetailId);   // 剛切過隱藏就刪 → 別讓暫存的那份又冒出來
  await deleting;
  detailModal.classList.remove("open");
});

// 個別書籍「隱藏」:即便整個書架公開,也能單獨把某本書藏起來不給別人看
function updateHideToggleUI(hidden) {
  const btn = document.getElementById("toggleHideBtn");
  if (!btn) return;
  btn.classList.toggle("is-hidden", !!hidden);
  const lbl = btn.querySelector(".hide-label");
  if (lbl) lbl.textContent = hidden ? t("Hidden") : t("Visible");
  btn.title = hidden ? t("Hidden from others — click to show")
                     : t("Others can see this book — click to hide");
}

let hideBusy = false;
document.getElementById("toggleHideBtn").addEventListener("click", async () => {
  if (!currentDetailId || !booksCol || hideBusy) return;
  const b = allBooks.find(x => x.id === currentDetailId);
  if (!b || movingBooks.get(b.id)?.done === false) return;   // 上一次切換還沒完成 → 忽略連點
  const newHidden = !b.hidden;
  let wrote = false;   // 開始寫了沒(還在查就逾時 = 一定沒寫)
  hideBusy = true;
  try {
    if (newHidden && await askBeforeHide(b)) return;
    if (currentDetailId === b.id) updateHideToggleUI(newHidden);   // 不必問 → 馬上反映,體感順
    wrote = true;
    if (newHidden) await hideBook(b); else await setBookHidden(b, false);
  } catch (e) {
    const now = allBooks.find(x => x.id === b.id);
    if (now && currentDetailId === b.id) updateHideToggleUI(now.hidden);   // 失敗還原(以資料為準)
    if (wrote && outcomeUnknown(e) && now?.hidden === newHidden) return;    // 說失敗其實有做成 → 收尾由 finishLateHides 做
    // 查完到寫入之間,別的分頁剛寫了書評 / 改了書名 → 重新問
    if ((e.code === "review-text" || e.code === "review-old") && await askBeforeHide(b).catch(() => false)) return;
    if (wrote && e.code === "timeout") showNote(t(NOT_SURE));
    else alert(t("Failed") + ": " + e.message);
  } finally { hideBusy = false; }
});
// 隱藏之前要不要先問本人:可能是改名前寫的書評 → 問是不是同一本;寫過公開書評 → 問要不要移到筆記。有問就回 true
async function askBeforeHide(b) {
  const uid = currentUser.uid;
  const [revs, docs] = await Promise.all([ownPublicReviews(b), recentActivityDocs(uid)]);
  const same = [...await oldReviewQuestions(b, revs), ...await legacyCandidates([b], docs)];
  if (currentUser?.uid !== uid) return true;
  const text = revs.some(r => !r.viaOld && hasReviewText(r.data));
  if (same.length || text) openHidAsk([b], true, same, text);
  return same.length > 0 || text;
}
// 隱藏一本書:公開評分一起收回,動態牆上的也收掉
async function hideBook(b, consent = NO_CONSENT) {
  const uid = currentUser.uid, marks = hiddenMarks(uid);
  if (marks[b.id]) { delete marks[b.id]; saveHiddenMarks(uid, marks); }   // 之前隱藏時的記號作廢 → 下面有哪一步沒做成,下次登入會補
  const got = await setBookHidden(b, true, consent);
  if (currentDetailId === b.id) updateHideToggleUI(true);
  if (diffNote(got)) showNote(diffNote(got));
  else if (got.removed && !got.moved) showNote(t("Your public rating for this book was removed. It's still on your shelf."));
  await afterHide(b);
}
// 隱藏成功之後的收尾(書評在那筆交易裡已經收回);這裡失敗不擋隱藏,下次登入會補
async function afterHide(b) {
  await Promise.all([purgeHiddenActivity([b], []), dropHiddenFav()]);
}
// 公開個人檔上的年度最愛是隱藏的書 → 拿掉。隱藏之後、每次登入各檢查一次
const FAV_REMOVED = "This book was your favorite of the year on your public profile. It has been removed from there.";
async function dropHiddenFav() {
  const uid = currentUser?.uid, fav = myProfile.favBook;
  if (!uid || !fav || !isHiddenKey(fav.key)) return;
  try {
    await withTimeout(db.collection("users").doc(uid).update({ favBook: null }));
    if (currentUser?.uid !== uid) return;
    if (myProfile.favBook === fav) myProfile.favBook = null;
    showNote(t(FAV_REMOVED));
  } catch (e) { console.warn("dropHiddenFav:", e.code || e); }
}

// ── 詢問:公開書評移到私人筆記 ──
// hide = true:正要隱藏這一本;false:登入時發現已經隱藏的書還留著公開書評(可能好幾本)
// same = 要先問「這是同一本書嗎」的題目,一次一題;text = 問完之後還要不要問「移到筆記並隱藏」;old = 已經回答「是」的舊鑰匙
let hidAsk = null;
function openHidAsk(books, hide, same = [], text = true) {
  hidAsk = { books, hide, msg: "", same, text, old: [], since: Date.now() };
  paintHidAsk();
  openSheet("hidRevModal", document.getElementById("hidRevCancel"));
}
function paintHidAsk() {
  if (!hidAsk) return;
  const { books, hide, msg, same: [q] } = hidAsk, $ = id => document.getElementById(id);
  const busy = $("hidRevModal").dataset.busy === "1";
  const v = q && { old: q.title, title: q.book.title, n: q.data.rating || 0 };
  $("hidRevTitle").textContent = t(q ? "Is this the same book?" : hide ? "Hide this book?" : "Public reviews of hidden books");
  $("hidRevDesc").textContent = q ? (hasReviewText(q.data)
      ? t("You posted a public review under the title \"{old}\" ({n}/5). Is that this book, \"{title}\"? If yes, the review moves to this book's private notes and is no longer public.", v)
      : t("You gave a public rating under the title \"{old}\" ({n}/5). Is that this book, \"{title}\"? If yes, the public rating is removed. Your shelf rating is kept.", v))
    : hide
    ? t("You've posted a public review of this book. If you hide it, your review moves to your private notes and is no longer public. Replies under it will no longer be shown.")
    : t("{n} of your hidden books still have a public review. To keep a review public, unhide that book.", { n: books.length });
  $("hidRevList").innerHTML = books.map(b => `<li>${escHtml(b.title)}</li>`).join("");
  $("hidRevList").style.display = hide || q ? "none" : "";
  $("hidRevStatus").textContent = msg ? t(msg) : "";
  $("hidRevCancel").textContent = t(hide ? "Cancel" : "Not now");
  $("hidRevNo").textContent = t("No, a different book");
  $("hidRevNo").style.display = q ? "" : "none";
  $("hidRevOk").textContent = busy ? t("Saving...") : t(q ? "Yes, same book" : hide ? "Move and hide" : "Move to private notes");
  $("hidRevCancel").disabled = $("hidRevNo").disabled = $("hidRevOk").disabled = busy;
}
(function setupHidAsk() {
  const modal = document.getElementById("hidRevModal"), FV = firebase.firestore.FieldValue;
  document.getElementById("hidRevCancel").addEventListener("click", () => {
    if (hidAsk && hidAsk.turned && Date.now() - hidAsk.since < 700) return;   // 換題後按鈕會移位 → 連點的第二下不算取消
    closeSheet("hidRevModal");
  });
  document.getElementById("hidRevOk").addEventListener("click", () => answer(true));
  document.getElementById("hidRevNo").addEventListener("click", () => answer(false));

  async function answer(yes) {
    const ask = hidAsk;
    if (!ask || modal.dataset.busy || Date.now() - ask.since < 700) return;   // 剛換題 → 連點的第二下不算回答,他還沒看到這一題
    modal.dataset.busy = "1"; ask.msg = ""; paintHidAsk();
    try {
      if (!notesMoveReady) throw codedError("not-ready");   // 登入後的一次性筆記整理還沒跑完 → 請他再試
      if (ask.same.length) await answerSame(ask, yes);
      else await moveAll(ask, { text: true, old: ask.old });
    } catch (e) {
      console.warn("move review:", e.code || e);
      ask.msg = failText(e, ask.hide);
      if (e.code === "review-text") ask.msg = "";   // 剛剛才冒出書評文字 → 換成問那一題
      if (e.code === "review-old") {                // 視窗開著時別的分頁改了書名 → 重新查一次再問
        delete modal.dataset.busy;
        if (hidAsk === ask && await askBeforeHide(ask.books[0]).catch(() => false)) return;
      }
    }
    delete modal.dataset.busy;
    if (hidAsk !== ask) return;   // 期間登出了
    if (!ask.books.length) { closeSheet("hidRevModal"); return; }
    ask.since = Date.now(); ask.turned = true;
    paintHidAsk();
    if (!modal.classList.contains("open")) { if (ask.msg) showNote(t(ask.msg)); }   // 做到一半按了上一頁 → 結果還是要讓他知道
    else document.getElementById("hidRevCancel").focus();   // 還有下一題或沒成功 → 焦點回到最安全的那顆
  }
  // 「這是同一本書嗎」:是 → 記住舊鑰匙,正要隱藏的等全部問完再一起處理、早就隱藏的馬上收回;不是 → 記住不再問,那則書評不動
  async function answerSame(ask, yes) {
    const q = ask.same[0], ref = bookDoc(q.book.id);
    const on = yes ? "oldKeys" : "notKeys", off = yes ? "notKeys" : "oldKeys";
    const cur = allBooks.find(b => b.id === q.book.id) || q.book, had = (cur[off] || []).includes(q.key);
    await withTimeout(ref.update({ [on]: FV.arrayUnion(q.key), ...(had && { [off]: FV.arrayRemove(q.key) }) }));
    const book = { ...cur, [on]: [...new Set([...(cur[on] || []), q.key])] };   // 監聽可能還沒到 → 自己先算好
    if (had) book[off] = cur[off].filter(k => k !== q.key);
    if (yes) ask.old.push(q.key);
    if (!ask.hide && yes) {
      const got = await retireHiddenBook(book, { text: false, old: ask.old });
      if (got) await purgeHiddenActivity([book], got.left);
    }
    ask.same.shift();
    ask.same.forEach(x => { if (x.book.id === book.id) x.book = book; });
    if (yes && !ask.hide) ask.same = ask.same.filter(x => x.key !== q.key);   // 同一則不必再問別本
    if (ask.hide) {
      ask.books = [book];
      if (!ask.same.length && !ask.text) await moveAll(ask, { text: false, old: ask.old });
    } else ask.books = ask.same.map(x => x.book);
  }
  // 把 ask.books 一本一本處理掉;沒成功的留在 ask.books,最後丟出其中一個錯誤
  async function moveAll(ask, consent) {
    const left = [];
    let err = null;
    for (const b of ask.books) {
      try {
        if (ask.hide) await hideBook(b, consent);
        else {
          const got = await retireHiddenBook(b, consent);
          if (got && diffNote(got, b.title)) showNote(diffNote(got, b.title));
          if (got) await purgeHiddenActivity([b], got.left);
        }
      } catch (e) {
        if (ask.hide && outcomeUnknown(e) && allBooks.some(x => x.id === b.id && x.hidden)) continue;   // 說失敗其實有做成
        left.push(b); if (!err || e.code === "note-full") err = e; }
    }
    ask.books = left;
    if (err) throw err;
  }
  function failText(e, hide) {
    if (e.code === "timeout") return NOT_SURE;
    if (e.code !== "note-full") return "Couldn't save — please try again.";
    return hide ? "Your private note for this book is full. Shorten it first, then hide the book."
                : "The private notes for these books are full. Shorten them first, then try again.";
  }
})();

// 畫面下方的短訊息,幾秒後自己消失。前一則還在 → 接在下面,不互相蓋掉;instead = 這則要換掉的那一則
let noteTimer = null, noteLines = [];
function showNote(text, instead) {
  let el = document.getElementById("noteHint");
  if (!el) {
    el = document.createElement("div");
    el.id = "noteHint"; el.className = "exit-hint note-hint"; el.dataset.userText = ""; el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  noteLines = noteLines.filter(l => l !== text && l !== instead).concat(text);
  el.textContent = noteLines.join("\n");
  requestAnimationFrame(() => el.classList.add("show"));
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { noteLines = []; el.classList.remove("show"); },
    Math.max(6000, el.textContent.length * (currentLang === "en" ? 70 : 180)));   // 句子長就留久一點,讀得完
}

// ══════════════════════════════════════════
//  IMPORT MODAL
// ══════════════════════════════════════════

const importModal     = document.getElementById("importModal");
const importFileInput = document.getElementById("importFileInput");
const importDropZone  = document.getElementById("importDropZone");
const startImportBtn  = document.getElementById("startImportBtn");
let parsedBooks = [];
// 匯入生命週期狀態機：idle → writing(逐本寫入) → awaitingDone(寫完待按Done) → updating(抓封面中) → idle
let importPhase    = "idle";
let importedIds    = [];      // 本次匯入寫進去的 doc id，供「中途跳出→回滾」用
let importCancelled = false;  // 通知寫入迴圈中止

document.getElementById("openImportModal").addEventListener("click", () => {
  resetImport(); importPhase = "idle"; importedIds = []; importCancelled = false;
  importModal.classList.add("open");
});
document.getElementById("closeImportModal").addEventListener("click", closeImport);
document.getElementById("cancelImport").addEventListener("click", closeImport);
importModal.addEventListener("click", e => { if (e.target === importModal) closeImport(); });

// 中途跳出守門：寫入中 / 待按Done 時，用 X、取消、點背景關閉 → 先確認，確定就回滾清掉這次匯入的書
async function closeImport() {
  if (importPhase === "writing" || importPhase === "awaitingDone") {
    if (!confirm(t("Import isn't finished — covers haven't been updated yet. Leaving now will remove the books you just imported. Exit anyway?"))) return;
    if (importPhase === "writing") importCancelled = true;   // 迴圈會自行回滾
    else await rollbackImport();                              // 已寫完，這裡直接回滾
  }
  importModal.classList.remove("open");
  resetImport();
}

// 回滾：刪掉本次匯入新增的書(連同筆記)
async function rollbackImport() {
  const ids = importedIds.slice();
  importedIds = []; importPhase = "idle"; importCancelled = false;
  if (!ids.length || !booksCol) return;
  toast.classList.add("visible");
  toastFill.style.width = "100%";
  toastLabel.textContent = t("Cancelling import — removing {n} books...", { n: ids.length });
  for (const id of ids) { try { await deleteBook(id); } catch {} }
  toastLabel.textContent = t("Import cancelled. {n} books removed.", { n: ids.length });
  setTimeout(() => toast.classList.remove("visible"), 3000);
}

// 離開頁面前，若匯入流程還沒結束，觸發瀏覽器原生「確定離開?」提示
window.addEventListener("beforeunload", e => {
  if (importPhase !== "idle") { e.preventDefault(); e.returnValue = ""; }
});

function resetImport() {
  parsedBooks = [];
  importFileInput.value = "";
  document.getElementById("importPreview").style.display  = "none";
  document.getElementById("importProgress").style.display = "none";
  document.getElementById("importDropZone").style.display = "";
  importDropZone.innerHTML = `<div class="upload-icon">${icon("upload")}</div><div class="upload-text">${t("Drag & drop your CSV file here")}<br/><span>${t("or click to browse")}</span></div><input type="file" id="importFileInput" accept=".csv,.txt" style="display:none" />`;
  bindFileInput();
  startImportBtn.disabled  = true;
  startImportBtn.textContent = t("Import Books");
  startImportBtn.onclick = null;   // 清掉 Done 的臨時 handler，還原成預設匯入流程
  // 網頁匯入面板歸零 + 依目前分頁恢復顯示狀態
  const wu = document.getElementById("webImportUrl"), wt = document.getElementById("webImportText"), ws = document.getElementById("webImportStatus");
  if (wu) wu.value = ""; if (wt) wt.value = ""; if (ws) ws.textContent = "";
  updateImportTabUI();
}

function bindFileInput() {
  const fi = document.getElementById("importFileInput");
  importDropZone.addEventListener("click",    () => fi.click());
  fi.addEventListener("change",               e  => handleFile(e.target.files[0]));
  importDropZone.addEventListener("dragover", e  => { e.preventDefault(); importDropZone.classList.add("drag-over"); });
  importDropZone.addEventListener("dragleave",() => importDropZone.classList.remove("drag-over"));
  importDropZone.addEventListener("drop",     e  => { e.preventDefault(); importDropZone.classList.remove("drag-over"); handleFile(e.dataTransfer.files[0]); });
}
bindFileInput();

function handleFile(file) {
  if (!file || !/\.(csv|txt)$/i.test(file.name)) { alert(t("Please upload a .csv or .txt file.")); return; }
  const reader = new FileReader();
  reader.onload = e => parseAnyCSV(e.target.result, file.name);
  reader.readAsText(file, "UTF-8");
}

// ── 來源嗅探:看標題列特徵自動分流(Goodreads 一定有 Book Id + Exclusive Shelf;
//    其他一律走通用解析器——Notion 匯出是它的子集,選錯分頁也能正確匯入)──
function parseAnyCSV(text, filename) {
  const head = (text.split(/\r?\n/, 1)[0] || "").toLowerCase();
  if (head.includes("exclusive shelf") && head.includes("book id")) parseGoodreadsCSV(text, filename);
  else parseFlexibleCSV(text, filename);
}

// ── 整檔逐字元解析(欄位可含換行的引號內容,逐行切會壞;delim 支援逗號/Tab)──
function parseCSVAll(text, delim = ",") {
  const rows = []; let row = [], cur = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    }
    else if (ch === '"') inQ = true;
    else if (ch === delim) { row.push(cur); cur = ""; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = "";
      if (row.length > 1 || (row[0] && row[0].trim())) rows.push(row);
      row = [];
    }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const CJK_RE = /[぀-ヿ㐀-䶿一-鿿]/;
// Goodreads 的 Exclusive Shelf 除了三個內建值,使用者可以自建(例如 did-not-finish、on-hold)。
// 自建的不能一律當成已讀完:認得的照意思對應,認不得的看有沒有讀完的證據(讀完日期或評分)。
function goodreadsStatus(shelf, hasReadDate, hasRating) {
  const s = String(shelf || "").trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (s === "to-read") return "Want to Read";
  if (s === "currently-reading") return "Now Reading";
  if (s === "read") return "Finished";
  if (/(^|-)(dnf|did-?not-?finish(ed)?|didn-?t-finish|didn['’]t-finish|abandoned|gave-up|given-up|unfinished|not-finished|quit)(-|$)|棄讀|弃读|沒讀完|未讀完/.test(s)) return "DNF";
  if (/(^|-)(on-hold|paused?|on-pause|hiatus|set-aside|tbr|to-be-read)(-|$)|暫停|待讀/.test(s)) return "TBR";
  return hasReadDate || hasRating ? "Finished" : "Want to Read";
}

function parseGoodreadsCSV(text, filename) {
  const rows = parseCSVAll(text);
  if (rows.length < 2) { alert("CSV appears empty."); return; }
  const headers = rows[0].map(h => h.trim().toLowerCase());
  const idx = n => headers.indexOf(n);
  const I = { title: idx("title"), author: idx("author"), addl: idx("additional authors"),
              rating: idx("my rating"), publisher: idx("publisher"), pages: idx("number of pages"),
              read: idx("date read"), added: idx("date added"), shelf: idx("exclusive shelf"),
              review: idx("my review"), isbn13: idx("isbn13"), isbn: idx("isbn") };
  if (I.title === -1 || I.shelf === -1) { alert("Could not recognize this Goodreads CSV."); return; }

  parsedBooks = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    const get = i => (i >= 0 && cells[i] != null ? String(cells[i]).trim() : "");

    // 書名:去掉「(系列名, #N)」和「(Traditional Chinese Edition)」尾巴
    const title = get(I.title)
      .replace(/\s*\([^()]*#\d+[^()]*\)\s*$/, "")
      .replace(/\s*\((traditional|simplified) chinese edition\)\s*$/i, "")
      .trim();
    if (!title) continue;

    // 作者:中文書的 Author 欄常是羅馬拼音、中文名藏在 Additional Authors(後面接譯者)。
    // 啟用條件:Author 非中日文 + Additional 有中日文名 + 書名或出版社是中日文(確認是中文版書)。
    // 多筆=第一筆是作者中文名;單筆通常只是譯者,除非 Author 欄本身像拼音(帶變音符/連字號)。
    let author = get(I.author).replace(/\s{2,}/g, " ");
    const cjkAddl = get(I.addl).split(",").map(s => s.trim()).filter(s => CJK_RE.test(s));
    if (!CJK_RE.test(author) && cjkAddl.length &&
        (CJK_RE.test(title) || CJK_RE.test(get(I.publisher))) &&
        (cjkAddl.length >= 2 || /[^\x00-\x7F]|\p{L}+-\p{L}+/u.test(author))) {
      author = cjkAddl[0];
    }

    const status     = goodreadsStatus(get(I.shelf), !!get(I.read), (parseInt(get(I.rating)) || 0) > 0);
    const totalPages = parseInt(get(I.pages)) || 0;
    const finishDate = parseNotionDate(get(I.read));
    const addedDate  = parseNotionDate(get(I.added));
    const stars      = parseInt(get(I.rating)) || 0;
    const notes      = [stars > 0 ? `Rating: ${"★".repeat(stars)}${"☆".repeat(5 - stars)}` : "", get(I.review)]
                         .filter(Boolean).join("\n");

    parsedBooks.push({
      title, author, genre: "",
      isbn13: normIsbn13(get(I.isbn13)) || normIsbn13(get(I.isbn)),   // Goodreads 給的是 ="978…" 包裝,normIsbn13 會剝
      status,
      currentPage: status === "Finished" ? totalPages : 0,   // 已讀完=進度滿;閱讀中頁數 GR 沒給,進來再更新
      totalPages,
      finishDate, startDate: "",
      startYear: (finishDate ? new Date(finishDate).getFullYear() : null)
              || (addedDate  ? new Date(addedDate).getFullYear()  : null)
              || new Date().getFullYear(),
      cover: "", notes,
      userId: currentUser?.uid || null,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  }
  showPreview(filename);
}

// ── 通用 CSV/TXT 解析器(Notion 匯出是子集;也吃 Goodreads 範例格式、中文標頭、Tab 分隔)──
function parseFlexibleCSV(text, filename) {
  const delim = (text.split(/\r?\n/, 1)[0] || "").includes("\t") ? "\t" : ",";
  const rows  = parseCSVAll(text, delim);
  if (rows.length < 2) { alert("CSV appears empty."); return; }
  const headers = rows[0].map(h => h.trim().toLowerCase());

  const col = name => {
    const aliases = {
      title:       ["title", "書名"],
      author:      ["author", "authors", "作者"],
      genre:       ["genre", "category", "類型", "分類"],
      status:      ["status", "exclusive shelf", "shelves", "shelf", "bookshelves", "狀態"],
      currentpage: ["current page", "currentpage", "current_page", "目前頁數"],
      totalpages:  ["total pages", "totalpages", "total_pages", "number of pages", "pages", "總頁數", "頁數"],
      finishdate:  ["date finished", "finish date", "finishdate", "date_finished", "date read", "完成日期", "讀完日期"],
      startdate:   ["date started", "start date", "startdate", "date_started", "開始日期"],
      rating:      ["rate", "rating", "my rating", "評分"],
      review:      ["my review", "review", "notes", "筆記", "心得"],
      isbn13:      ["isbn13", "isbn-13", "isbn 13"],
      isbn:        ["isbn", "isbn10", "isbn-10"],
    };
    for (const a of (aliases[name] || [name])) { const i = headers.indexOf(a); if (i !== -1) return i; }
    return -1;
  };

  if (col("title") === -1) { alert(t("Could not find a 'Title' column.")); return; }

  parsedBooks = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    const get = name => { const i = col(name); return i >= 0 && cells[i] != null ? String(cells[i]).trim() : ""; };

    const title = cleanNotionCell(get("title"));
    if (!title) continue;

    const finishDate = parseNotionDate(cleanNotionCell(get("finishdate")));
    const startDate  = parseNotionDate(cleanNotionCell(get("startdate")));
    const ratingRaw  = cleanNotionCell(get("rating"));
    const stars      = Math.min(5, (ratingRaw.match(/★/g) || []).length || Math.round(parseFloat(ratingRaw)) || 0);
    const notes      = [stars > 0 ? `Rating: ${"★".repeat(stars)}${"☆".repeat(5 - stars)}` : "", get("review")]
                         .filter(Boolean).join("\n");
    const status     = normalizeShelfStatus(get("status"), !!finishDate || stars > 0);
    const totalPages = parseInt(cleanNotionCell(get("totalpages"))) || 0;
    let currentPage  = parseInt(cleanNotionCell(get("currentpage"))) || 0;
    if (status === "Finished" && !currentPage) currentPage = totalPages;

    parsedBooks.push({
      title,
      isbn13: normIsbn13(get("isbn13")) || normIsbn13(get("isbn")),
      author: cleanNotionCell(get("author")),
      genre:  cleanNotionCell(get("genre")),
      status, currentPage, totalPages,
      finishDate, startDate,
      startYear: (startDate ? new Date(startDate).getFullYear() : null)
              || (finishDate ? new Date(finishDate).getFullYear() : null)
              || new Date().getFullYear(),
      cover: "", notes,
      userId:    currentUser?.uid || null,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  }
  showPreview(filename);
}

// 狀態正規化:吃各家寫法(中英、Goodreads shelf 清單);認不出來時看「有完成日/評分」推定
function normalizeShelfStatus(raw, looksFinished) {
  const v = (raw || "").toLowerCase();
  if (/currently-reading|now reading|閱讀中|在讀/.test(v)) return "Now Reading";
  if (/to-read|to read|want|wish|想讀|待讀/.test(v)) return "Want to Read";
  if (/\bread\b|finished|done|已讀|讀完|完成/.test(v)) return "Finished";
  if (/\breading\b/.test(v)) return "Now Reading";
  return looksFinished ? "Finished" : "Want to Read";
}

function cleanNotionCell(str) {
  if (!str) return "";
  return str.replace(/\s*\(https?:\/\/[^)]+\)/g, "").trim();
}
function parseNotionDate(str) {
  if (!str) return "";
  const d = new Date(str);
  if (isNaN(d)) return "";
  // 用本地日期組字串;toISOString 是 UTC,在台灣(+8)會把日期倒退一天
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
// ── 來源分頁:Goodreads / Notion / 通用 CSV / 網頁 ──
let importSrc = "goodreads";
function updateImportTabUI() {
  document.querySelectorAll("#importTabs .import-tab").forEach(b =>
    b.classList.toggle("active", b.dataset.src === importSrc));
  document.querySelectorAll(".import-src").forEach(p =>
    p.style.display = p.dataset.pane === importSrc ? "" : "none");
  if (importPhase === "idle") {
    const isWeb = importSrc === "web";
    document.getElementById("importDropZone").style.display = isWeb ? "none" : "";
    document.getElementById("importWebPane").style.display  = isWeb ? "" : "none";
  }
}
document.querySelectorAll("#importTabs .import-tab").forEach(b => {
  b.addEventListener("click", () => {
    if (importPhase !== "idle") return;   // 寫入中不准切
    importSrc = b.dataset.src;
    parsedBooks = [];                     // 切來源=重來,清掉已解析的預覽
    document.getElementById("importPreview").style.display = "none";
    startImportBtn.disabled = true;
    updateImportTabUI();
  });
});

// ── 範例 CSV 模板下載(通用分頁;BOM 讓 Excel 正確顯示中文)──
document.getElementById("downloadSampleCsv").addEventListener("click", e => {
  e.preventDefault();
  const sample = [
    "Title,Author,Status,Total Pages,Current Page,Genre,Date Finished,Rating",
    "克拉拉與太陽,石黑一雄,Finished,352,352,Fiction,2026-01-15,4",
    "Project Hail Mary,Andy Weir,Now Reading,476,120,Sci-Fi,,",
    "範例:想讀的書,某作者,Want to Read,,,,,",
  ].join("\r\n");
  const blob = new Blob(["﻿" + sample], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "concento_import_sample.csv";
  a.click();
  URL.revokeObjectURL(a.href);
});

// ══ 網頁匯入:貼網址(走 CORS 代理抓頁面)或直接貼內容 → 萃取 ISBN → Google Books 解書 ══
// 比 Goodreads 強的點:登入牆內的頁面(自己的願望清單等)複製內容貼上就能解析,不要求頁面公開。
function validISBN13(s) {
  if (!/^\d{13}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += (+s[i]) * (i % 2 ? 3 : 1);
  return sum % 10 === 0;
}
function validISBN10(s) {
  if (!/^\d{9}[\dX]$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (s[i] === "X" ? 10 : +s[i]) * (10 - i);
  return sum % 11 === 0;
}
function isbn10to13(s) {
  const core = "978" + s.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += (+core[i]) * (i % 2 ? 3 : 1);
  return core + ((10 - sum % 10) % 10);
}
function extractISBNs(text) {
  const out = new Set();
  const re = /97[89][-\s]?(?:\d[-\s]?){9}\d|\b\d{9}[\dXx]\b/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const clean = m[0].replace(/[^0-9Xx]/g, "").toUpperCase();
    if (clean.length === 13) { if (validISBN13(clean)) out.add(clean); }
    else if (clean.length === 10 && validISBN10(clean)) {
      // ISBN-10 誤判率高(任意 10 位數約 9% 會過檢查碼):附近要有 isbn 字樣或像書店商品網址才收
      const ctx = text.slice(Math.max(0, m.index - 80), m.index + 90).toLowerCase();
      if (/isbn|\/dp\/|\/gp\/product|book/.test(ctx)) out.add(isbn10to13(clean));
    }
  }
  return [...out];
}
async function fetchPageForISBNs(url) {
  const proxies = [   // 純前端抓跨站頁面必經代理;一個掛了換下一個。自家 Worker 優先(第三方代理隨時會死)
    ...(API_BASE ? [u => API_BASE + "/v1/fetch?url=" + encodeURIComponent(u)] : []),
    u => "https://api.allorigins.win/raw?url=" + encodeURIComponent(u),
    u => "https://r.jina.ai/" + u,
  ];
  for (const p of proxies) {
    try {
      const r = await fetch(p(url));
      if (r.ok) { const t = await r.text(); if (t && t.length > 50) return t; }
    } catch {}
  }
  return "";
}
async function runWebImport(rawText) {
  const status = document.getElementById("webImportStatus");
  const isbns  = extractISBNs(rawText).slice(0, 120);   // 安全上限
  if (!isbns.length) { status.textContent = t("No valid ISBNs found on that page."); return; }
  // ISBN → 書目:先走書目代理批次(一次 10 本、有快取、不吃前端金鑰配額);代理不可用才逐本直打 Google Books
  const found = {};   // isbn13 → { title, author, genre, pages, cover, isbn13 }
  let viaProxy = true;
  try {
    for (let i = 0; i < isbns.length; i += 10) {
      status.textContent = t("Looking up {i} / {n}...", { i: Math.min(i + 10, isbns.length), n: isbns.length });
      const r = await apiJSON("/v1/batch", null, { method: "POST", body: { isbns: isbns.slice(i, i + 10) }, timeout: 20000 });
      for (const [k, v] of Object.entries(r.results || {})) if (v?.book?.title) found[k] = v.book;
    }
  } catch { viaProxy = false; }
  if (!viaProxy) {
    for (let i = 0; i < isbns.length; i++) {
      status.textContent = t("Looking up {i} / {n}...", { i: i + 1, n: isbns.length });
      try {
        const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbns[i]}&maxResults=1&key=${GBOOKS_KEY}`);
        const v = (await res.json()).items?.[0]?.volumeInfo;
        if (v && v.title) found[isbns[i]] = { title: v.title, author: (v.authors || []).join(", "), genre: v.categories?.[0] || "",
          pages: v.pageCount || 0, cover: v.imageLinks?.thumbnail || "",
          isbn13: (v.industryIdentifiers || []).find(x => x.type === "ISBN_13")?.identifier || "" };
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
  }
  const books = isbns.filter(k => found[k]).map(k => { const b = found[k]; return {
    isbn13: normIsbn13(b.isbn13) || k,
    title:  b.title,
    author: b.author || "",
    genre:  (b.genre || "").split(",")[0].trim(),
    status: "Want to Read", currentPage: 0,
    totalPages: b.pages || 0,
    finishDate: "", startDate: "",
    startYear: new Date().getFullYear(),
    cover: tidyCover(b.cover || ""),
    notes: "",
    userId:    currentUser?.uid || null,
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
  }; });
  status.textContent = t("Found {n} ISBNs → resolved {m} books. Review below.", { n: isbns.length, m: books.length });
  if (!books.length) return;
  parsedBooks = books;
  showPreview(t("Web page import"));
}
document.getElementById("webImportFetchBtn").addEventListener("click", async () => {
  const url    = document.getElementById("webImportUrl").value.trim();
  const status = document.getElementById("webImportStatus");
  if (!/^https?:\/\//.test(url)) { status.textContent = t("Please enter a valid http(s) URL."); return; }
  status.textContent = t("Fetching page...");
  const text = await fetchPageForISBNs(url);
  if (!text) { status.textContent = t("Could not fetch that page — paste its content below instead."); return; }
  runWebImport(text);
});
document.getElementById("webImportParseBtn").addEventListener("click", () => {
  const txt = document.getElementById("webImportText").value;
  if (txt.trim()) runWebImport(txt);
});

function showPreview(filename) {
  importDropZone.innerHTML = `<div class="upload-icon">${icon("circle-check")}</div><div class="upload-text"><div class="upload-filename">${escHtml(filename)}</div><span class="upload-change">${t("Click to change file")}</span></div><input type="file" id="importFileInput" accept=".csv" style="display:none" />`;
  bindFileInput();

  const preview = document.getElementById("importPreview");
  document.getElementById("previewSummary").textContent = t("Found {n} books ready to import.", { n: parsedBooks.length });

  const sample = parsedBooks.slice(0, 5);
  const table  = document.getElementById("previewTable");
  table.innerHTML = `
    <thead><tr><th>Title</th><th>Author</th><th>Genre</th><th>Status</th><th>Pages</th></tr></thead>
    <tbody>${sample.map(b => `<tr>
      <td title="${escHtml(b.title)}">${escHtml(b.title)}</td>
      <td title="${escHtml(b.author)}">${escHtml(b.author)}</td>
      <td>${escHtml(b.genre)}</td><td>${escHtml(b.status)}</td>
      <td>${escHtml(b.totalPages || "—")}</td>
    </tr>`).join("")}
    ${parsedBooks.length > 5 ? `<tr><td colspan="5" class="preview-more">... and ${parsedBooks.length - 5} more</td></tr>` : ""}
    </tbody>`;

  preview.style.display   = "";
  startImportBtn.disabled = false;
}

// ══════════════════════════════════════════
//  BACKGROUND COVER FETCHER
// ══════════════════════════════════════════

const GBOOKS_KEY = "AIzaSyBBMm9HLyzazJ3HzWIA7hCc3ehNYV_qxUQ";

// ── 書目代理(Cloudflare Worker,原始碼在 worker/):集中查 Google Books/Open Library + 快取 + 藏金鑰。
//    前端一律「先打代理、失敗退回直打」→ 代理掛了網站照常運作。API_BASE 留空字串 = 停用代理。
const API_BASE = "https://concento-api.concento.workers.dev";   // 2026-09-24 搬到獨立免費帳號(超量只回錯誤、不扣錢)
async function apiJSON(path, params, opts = {}) {
  if (!API_BASE) throw new Error("api disabled");
  const url = API_BASE + path + (params ? "?" + new URLSearchParams(params) : "");
  const ac  = new AbortController();
  const t   = setTimeout(() => ac.abort(), opts.timeout || 9000);
  try {
    const r = await fetch(url, { method: opts.method || "GET", signal: ac.signal,
      headers: opts.body ? { "Content-Type": "application/json" } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined });
    if (!r.ok) throw new Error("api " + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
let coverFetchQueue   = [];
let coverFetchRunning = false;

const toast      = document.getElementById("coverFetchToast");
const toastFill  = document.getElementById("toastFill");
const toastLabel = document.getElementById("toastLabel");
document.getElementById("toastClose").addEventListener("click", () => toast.classList.remove("visible"));

// withPop=true 時,除了缺封面,也把「缺 popularity / 缺 ISBN」的書排進來(新增/匯入後與每月回填呼叫;一般 load 不帶以免每次狂抓)
function queueCoverFetch(books, withPop = false, opts = {}) {
  let items = books
    .filter(b => b.title && (!b.cover || (withPop && (b.popularity == null || !b.isbn13))))
    .map(b => ({ id: b.id, title: b.title, author: b.author || "",
                 needCover: !b.cover, needPop: withPop && b.popularity == null, needIsbn: withPop && !b.isbn13 }));
  if (opts.limit) items = items.slice(0, opts.limit);
  if (!items.length) return;
  coverFetchQueue.push(...items);
  if (!coverFetchRunning) runCoverFetch();
}

async function runCoverFetch() {
  if (!booksCol) return;
  coverFetchRunning = true;
  toast.classList.add("visible");
  const total = coverFetchQueue.length;
  let done = 0;

  while (coverFetchQueue.length > 0) {
    const item = coverFetchQueue.shift();
    const live = allBooks.find(b => b.id === item.id);
    const updates = {};
    if ((item.needCover && !live?.cover) || (item.needIsbn && !live?.isbn13)) {
      const found = await lookupBook(item.title, item.author);
      if (item.needCover && found.cover && !live?.cover) updates.cover = found.cover;
      if (found.isbn13 && !live?.isbn13) updates.isbn13 = found.isbn13;   // 回填 ISBN(只在書名對得上時才信;有值不覆蓋)
    }
    if (item.needPop && (live ? live.popularity == null : true)) {
      updates.popularity = await fetchPopularity(item.title, item.author);   // 失敗回 -1(未知),仍寫入避免重抓
    }
    // 排隊期間書可能被刪或搬到 hiddenBooks → 單本失敗就跳過,別讓整條佇列卡死
    if (Object.keys(updates).length) await bookDoc(item.id).update(updates).catch(e => console.warn("cover update:", e.code || e));

    done++;
    const pct = Math.round((done / total) * 100);
    toastFill.style.width  = pct + "%";
    toastLabel.textContent = t("Updating covers (keep this page open)") + ` — ${done}/${total} ${item.title}`;
    await new Promise(r => setTimeout(r, 350));
  }

  toastLabel.textContent = t("✓ Finished updating covers!");
  toastFill.style.width  = "100%";
  setTimeout(() => toast.classList.remove("visible"), 3500);
  coverFetchRunning = false;
  if (importPhase === "updating") importPhase = "idle";   // 更新完成 → 解除離開頁面警告
}

// 全球流行度:OL readinglog 系統性低估暢銷書 → edition_count 知名度地板補。失敗回 -1(rarityWeight 當未知 1.2)。
// 取數:含作者查詢當主力(已被作者約束,常見字書名如 Pond 也能命中真書);
//   注意:只有主查詢「退化」(ed≤2 且 rl 低 = 作者文字害匹配失敗,如三體 CJK 作者名)才用純書名救援,
//   避免常見字書名的純書名查詢誤匹配到同名熱門書。
async function olSignals(query) {                                   // 取前5筆 max
  const url = "https://openlibrary.org/search.json?" +
    new URLSearchParams({ q: query, limit: "5", fields: "readinglog_count,edition_count" });
  const docs = (await fetch(url).then(r => r.json())).docs || [];
  return { n:  docs.length,
           rl: Math.max(0, ...docs.map(x => x.readinglog_count || 0), 0),
           ed: Math.max(0, ...docs.map(x => x.edition_count   || 0), 0) };
}
const _TITLE_STOP = new Set(["the","a","an","of","and","or","to","in","on","for"]);
function distinctiveTitle(title) {   // 去掉冠詞/介系詞後 ≥2 個實詞(≥3字)= 獨特多字書名
  const toks = (title || "").toLowerCase().normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ").split(/\s+/)
    .filter(w => w.length >= 3 && !_TITLE_STOP.has(w));
  return toks.length >= 2;
}
async function fetchPopularity(title, author) {
  try {   // 先走書目代理(30 天快取;繁中書查無的 -1 也會快取,不必每次再問 OL)
    const r = await apiJSON("/v1/popularity", { title, author: author || "" });
    if (typeof r.popularity === "number" && !r.error) return r.popularity;
  } catch {}
  try {
    let { rl, ed, n } = await olSignals(`${title} ${author}`.trim());
    // 純書名救援只給「獨特多字書名」(如三體):它的純書名查詢都指向同一本,安全;
    // 單字/常見書名(如 Pond)的純書名查詢會誤匹配同名熱門書 → 不救援,只信含作者查詢。
    if (ed <= 2 && rl < 50 && distinctiveTitle(title)) {
      const alt = await olSignals(title);
      rl = Math.max(rl, alt.rl); ed = Math.max(ed, alt.ed); n += alt.n;
    }
    if (n === 0) return -1;   // OL 根本沒這本(繁中書幾乎都是)→ 是「未知」不是「冷門」,別給最高稀有權重
    const floor = ed >= 40 ? 9000 : ed >= 20 ? 3000 : ed >= 12 ? 1000 : 0;   // 版本數知名度地板,只墊高
    return Math.max(rl, floor);
  } catch { return -1; }
}

// 書名+作者 → Google Books 第一筆 → 回 { cover, isbn13 }。
// 封面照舊拿第一筆;isbn13 只在「書名對得上」(sameTitle)時才給——錯的 ISBN 會讓 catalog 把兩本不同的書黏成一本,寧缺勿錯。
async function lookupBook(title, author) {
  const out = { cover: "", isbn13: "" };
  try {   // 先走書目代理(快取、GB+OL 已合併);代理有回應就以它為準,只有代理不可用才退回下面直打
    const r     = await apiJSON("/v1/search", { q: `${title} ${author}`.trim(), lang: currentLang || "" });
    const items = r.items || [];
    const same  = items.find(b => sameTitle(title, b.title));
    const best  = same || items[0];
    if (best?.cover)   out.cover  = best.cover;
    if (same?.isbn13)  out.isbn13 = same.isbn13;
    return out;
  } catch {}
  try {
    const q    = encodeURIComponent(`${title} ${author}`.trim());
    const res  = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${q}&maxResults=1&key=${GBOOKS_KEY}`);
    const info = (await res.json()).items?.[0]?.volumeInfo;
    if (info) {
      const imgs = info.imageLinks;
      if (imgs) out.cover = tidyCover(imgs.extraLarge || imgs.large || imgs.thumbnail || "");
      if (sameTitle(title, info.title)) {
        const ids = info.industryIdentifiers || [];
        out.isbn13 = normIsbn13((ids.find(x => x.type === "ISBN_13") || ids.find(x => x.type === "ISBN_10") || {}).identifier);
      }
    }
  } catch {}
  if (!out.cover) {
    try {
      const res  = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(title)}&limit=1`);
      const data = await res.json();
      const coverId = data.docs?.[0]?.cover_i;
      if (coverId) out.cover = `https://covers.openlibrary.org/b/id/${coverId}-L.jpg`;
    } catch {}
  }
  return out;
}
async function fetchCoverUrl(title, author) { return (await lookupBook(title, author)).cover; }

startImportBtn.addEventListener("click", async () => {
  if (importPhase !== "idle") return;   // 防重入：寫入中/待Done/抓封面中不再觸發匯入
  if (!parsedBooks.length || !booksCol) return;
  importPhase = "writing"; importedIds = []; importCancelled = false;
  startImportBtn.disabled = true;
  document.getElementById("importPreview").style.display  = "none";
  document.getElementById("importDropZone").style.display = "none";

  const progressEl = document.getElementById("importProgress");
  const fillEl     = document.getElementById("importProgressFill");
  const labelEl    = document.getElementById("importProgressLabel");
  const logEl      = document.getElementById("importLog");
  progressEl.style.display = "";

  // 去重兩層:ISBN 相同 = 同一本(最可靠);沒 ISBN 才退回「書名正規化後相同」(標點/空白/大小寫不敏感)
  const existingIsbns  = new Set(allBooks.map(b => b.isbn13).filter(Boolean));
  const existingTitles = new Set(allBooks.map(b => normTitleKey(b.title)));
  const isDup = b => (b.isbn13 && existingIsbns.has(b.isbn13)) || existingTitles.has(normTitleKey(b.title));
  let success = 0, skipped = 0, failed = 0;
  const before = allBooks.length, loaded = booksLoaded;   // 匿名計數用

  for (let i = 0; i < parsedBooks.length; i++) {
    if (importCancelled) break;   // 使用者中途確認跳出
    const pct  = Math.round(((i + 1) / parsedBooks.length) * 100);
    fillEl.style.width  = pct + "%";
    labelEl.textContent = t("Importing {i} / {total}...", { i: i + 1, total: parsedBooks.length });
    const book = parsedBooks[i];

    if (isDup(book)) {
      skipped++;
      const line = document.createElement("div");
      line.className    = "is-skip";
      line.textContent  = `— skipped (duplicate): ${book.title}`;
      logEl.appendChild(line);
      logEl.scrollTop = logEl.scrollHeight;
      continue;
    }

    try {
      book.catalogKey = await upsertCatalog(book);   // 匯入的書也進共享書庫
      const ref = await addBook(book);
      importedIds.push(ref.id);                       // 記下來，跳出時可回滾
      existingTitles.add(normTitleKey(book.title)); if (book.isbn13) existingIsbns.add(book.isbn13);
      success++;
      const line = document.createElement("div");
      line.className   = "is-ok";
      line.textContent = `✓ ${book.title}`;
      logEl.appendChild(line);
    } catch(e) {
      failed++;
      const line = document.createElement("div");
      line.className   = "is-bad";
      line.textContent = `✗ ${book.title}: ${e.message}`;
      logEl.appendChild(line);
    }
    logEl.scrollTop = logEl.scrollHeight;
    if (i % 10 === 9) await new Promise(r => setTimeout(r, 200));
  }

  if (importCancelled) { await rollbackImport(); return; }   // 寫到一半被取消 → 清掉已寫的

  importPhase = "awaitingDone";
  labelEl.textContent = t("Done! ✓ {ok} imported", { ok: success })
    + (skipped ? t(", {n} skipped", { n: skipped }) : "")
    + (failed ? t(", ✗ {n} failed", { n: failed }) : "") + ".";
  labelEl.classList.add("is-ok");
  startImportBtn.textContent = t("Done");
  startImportBtn.disabled    = false;
  // 按下 Done = 正式完成:保留資料、關閉視窗、開始背景抓封面(此後不再回滾)
  startImportBtn.onclick = () => {
    importPhase = "updating"; importedIds = []; startImportBtn.onclick = null;
    if (window.cstat && success) {
      cstat.track("import_done"); cstat.action();
      if (loaded) cstat.five(before, before + success);
    }
    importModal.classList.remove("open");
    resetImport();
    queueCoverFetch(allBooks, true);   // 匯入完:補封面 + 補 popularity(順手回填整庫缺 pop 的書)
  };
});

// ══════════════════════════════════════════
//  PHASE B-3 — 探索頁 / 隱私設定 / 公開書架
// ══════════════════════════════════════════

// ── 頁面切換:我的書架 / 探索 ──
function switchView(view) {
  currentView = view;
  setViewClass(view);
  document.querySelectorAll(".nav-tab").forEach(t =>
    t.classList.toggle("active", t.dataset.view === view));
  document.querySelectorAll(".shelf-only").forEach(el =>
    el.style.display = view === "shelf" ? "" : "none");
  document.getElementById("sidebar").style.display = view === "shelf" ? "" : "none";
  document.getElementById("shelfView").style.display   = view === "shelf"   ? "" : "none";
  document.getElementById("exploreView").style.display = view === "explore" ? "" : "none";
  document.getElementById("feedView").style.display    = view === "feed"    ? "" : "none";
  if (view === "shelf") refreshLayout();   // 回自己書架:重算欄寬,蓋掉剛才在公開書架縮放留下的 --card-w-fit
  if (view === "explore") {
    viewingPublicUid = null;
    lastPublicShelf = null;
    switchExploreSubtab(exploreSubtab || "people");
  }
  if (view === "feed") loadFeed();
  if (window.__backReconcile) window.__backReconcile();   // 同步「探索/動態層」→ 上一頁回書架
}

// ── 探索子頁:書評人(找人) / 書籍(共享書庫) ──
let exploreSubtab = "people";
let peopleList = [];
let peopleCursor = null, peopleHasMore = false, peopleLoading = false;
const PEOPLE_PAGE = 24;
function setExploreMode(mode) {   // 'people' | 'books' | 'shelf'
  const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? "" : "none"; };
  show("exploreSubtabBar", mode !== "shelf");
  show("exPeople",  mode === "people");
  show("exBooksBar", mode === "books");
  show("exploreGrid", mode !== "people");
  if (mode !== "shelf") {
    document.getElementById("publicBanner").style.display = "none";   // 整合 header(含相似度)一起藏
  }
}
function switchExploreSubtab(which) {
  exploreSubtab = which;
  document.querySelectorAll("#exploreSubtabBar .feed-subtab").forEach(b =>
    b.classList.toggle("active", b.dataset.esub === which));
  setExploreMode(which);
  if (which === "people") loadPeople();
  else if (exploreBooks && exploreBooks.length) renderExplore();
  else loadExplore();
}
// 載入公開使用者:server 端 where(公開)+orderBy(粉絲數)+limit 分頁,只讀一頁(免撈全庫)。
// 顯示時頁內再以完整人氣分(追蹤+評論*5)次排序,保留「獎勵發言」語意;搜尋只搜已載入頁(規模大需搜尋服務)。
// 探索頁不顯示的帳號(測試/種子);要再藏就往這 Set 加 uid
const DISCOVERY_HIDE = new Set([
  "g4fu6FZzRMNlqSSJk5E2IF7BNaE2",   // DVE(test@test.com)純測試帳號
]);
async function loadPeople(reset = true) {
  const grid = document.getElementById("peopleGrid");
  const se = document.getElementById("peopleSearch"); if (se) se.placeholder = t("Search curators...");
  if (peopleLoading) return;
  peopleLoading = true;
  if (reset) { peopleList = []; peopleCursor = null; peopleHasMore = false;
    grid.innerHTML = `<div class="loading">${t("Loading...")}</div>`; }
  try {
    let q = db.collection("users").where("shelfPublic", "==", true)
              .orderBy("followerCount", "desc").limit(PEOPLE_PAGE);
    if (peopleCursor) q = q.startAfter(peopleCursor);
    const snap = await q.get();
    const me = currentUser ? currentUser.uid : null;
    snap.docs.forEach(d => {
      if (d.id === me || DISCOVERY_HIDE.has(d.id) || peopleList.some(u => u.uid === d.id)) return;
      const u = { uid: d.id, ...d.data() };
      u._score = (u.followerCount || 0) + (u.reviewCount || 0) * 5;
      peopleList.push(u);
    });
    if (snap.docs.length) peopleCursor = snap.docs[snap.docs.length - 1];
    peopleHasMore = snap.docs.length === PEOPLE_PAGE;
    renderPeople();
  } catch (e) {
    grid.innerHTML = `<div class="loading">${t("Failed to load")}: ${escHtml(e.message)}</div>`;
  } finally { peopleLoading = false; }
}
function fmtCount(n) { return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : "" + n; }
function renderPeople() {
  const grid = document.getElementById("peopleGrid");
  const q = (document.getElementById("peopleSearch").value || "").trim().toLowerCase();
  const sorted = [...peopleList].sort((a, b) => b._score - a._score);   // 頁內依完整人氣分排
  let list = sorted.filter(u => !isMuted(u.uid) && (!q || (u.displayName || "").toLowerCase().includes(q)));
  if (!list.length) {
    grid.innerHTML = `<div class="loading">${t("No curators found")}</div>`;
  } else {
    grid.innerHTML = list.map(u => {
      const initial = (u.displayName || "?").trim().charAt(0).toUpperCase();
      const avatar = u.photoURL
        ? `<img class="pcard-av" src="${escHtml(u.photoURL)}" alt="" loading="lazy" />`
        : `<div class="pcard-av pcard-av-ph">${escHtml(initial)}</div>`;
      const stats = [u.followerCount ? `<span class="stat">${icon("users")}${fmtCount(u.followerCount)}</span>` : "",
                     u.reviewCount   ? `<span class="stat">${icon("message-square")}${escHtml(String(u.reviewCount))}</span>` : ""].filter(Boolean).join("");
      return `<div class="pcard" data-uid="${escHtml(u.uid)}">
        ${avatar}
        <div class="pcard-body">
          <div class="pcard-name">${escHtml(fmtName(u))}</div>
          <div class="pcard-stats">${stats || t("New reader")}</div>
        </div>
        <span class="pcard-go">${icon("chevron-right")}</span>
      </div>`;
    }).join("");
    grid.querySelectorAll(".pcard").forEach(c =>
      c.addEventListener("click", () => loadPublicShelf(c.dataset.uid)));
    // 點頭像 → 直接開唯讀個人檔案(不進書架)
    grid.querySelectorAll(".pcard-av").forEach(av =>
      av.addEventListener("click", e => {
        e.stopPropagation();
        const card = av.closest(".pcard");
        const u = card && peopleList.find(x => x.uid === card.dataset.uid);
        if (u) openPublicProfile(u);
      }));
  }
  // 「載入更多」鈕(搜尋中隱藏,因為搜尋只涵蓋已載入頁)
  let more = document.getElementById("peopleMore");
  if (!more) {
    more = document.createElement("button");
    more.id = "peopleMore"; more.className = "people-more";
    more.addEventListener("click", () => loadPeople(false));
    grid.parentNode.appendChild(more);
  }
  more.textContent = peopleLoading ? t("Loading...") : t("Load more");
  more.style.display = (peopleHasMore && !q) ? "" : "none";
}
document.querySelectorAll("#exploreSubtabBar .feed-subtab").forEach(b =>
  b.addEventListener("click", () => switchExploreSubtab(b.dataset.esub)));
(() => { const se = document.getElementById("peopleSearch"); if (se) se.addEventListener("input", renderPeople); })();
document.querySelectorAll(".nav-tab").forEach(tab =>
  tab.addEventListener("click", () => switchView(tab.dataset.view)));
document.getElementById("exploreSortSelect").addEventListener("change", renderExplore);

// ── 共享書庫平均分 ──
function avgOf(c) {
  const n = c.ratingCount || 0;
  return n > 0 ? (c.ratingSum || 0) / n : 0;
}

// ── 載入共享書庫 ──
async function loadExplore() {
  const grid = document.getElementById("exploreGrid");
  grid.innerHTML = `<div class="loading">${t("Loading...")}</div>`;
  try {
    const snap = await db.collection("catalog").get();
    exploreBooks = snap.docs.map(d => ({ key: d.id, ...d.data() }));
    renderExplore();
  } catch (e) {
    grid.innerHTML = `<div class="loading">${t("Failed to load")}: ${escHtml(e.message)}</div>`;
  }
}

function renderExplore() {
  const grid = document.getElementById("exploreGrid");
  const sort = document.getElementById("exploreSortSelect").value;
  let list = [...exploreBooks];
  if (sort === "rating")        list.sort((a,b) => avgOf(b) - avgOf(a) || (b.ratingCount||0) - (a.ratingCount||0));
  else if (sort === "popular")  list.sort((a,b) => (b.ratingCount||0) - (a.ratingCount||0));
  else                          list.sort((a,b) => (b.createdAt?.seconds||0) - (a.createdAt?.seconds||0));

  document.getElementById("exploreCount").textContent = t("{n} books", { n: list.length });
  if (!list.length) { grid.innerHTML = `<div class="loading">${t("No books in the shared library yet")}</div>`; return; }

  grid.innerHTML = list.map(c => {
    const avg   = avgOf(c);
    const cover = c.cover
      ? `<div class="book-cover"><img ${coverAttrs(c.cover)} alt="" loading="lazy" referrerpolicy="no-referrer" onerror="if(window.__coverFallback(this))return; if(window.__retryProxy(this))return; this.parentElement.innerHTML='<div class=no-cover><div class=no-cover-icon></div></div>'" /></div>`
      : `<div class="no-cover"><div class="no-cover-icon"></div><div class="no-cover-title">${escHtml(c.title||"")}</div></div>`;
    const rating = c.ratingCount
      ? `<div class="card-rating"><span class="cr-star">${starsHTML(avg)}</span><span>${avg.toFixed(1)}</span><span class="cr-count">(${c.ratingCount})</span></div>`
      : `<div class="card-rating cr-empty">${t("No ratings yet")}</div>`;
    return `<div class="book-card" data-key="${escHtml(c.key)}">
      ${cover}
      <div class="book-info">
        <div class="book-title">${escHtml(c.title||"")}</div>
        <div class="book-author">${escHtml(c.author||"")}</div>
        ${rating}
      </div>
    </div>`;
  }).join("");

  requestAnimationFrame(() => applyShelfRows(grid));   // 依這個 grid 重算欄寬,否則沿用主書架的值、第二排會被裁掉
  grid.querySelectorAll(".book-card").forEach(card =>
    card.addEventListener("click", () => {
      const c = exploreBooks.find(x => x.key === card.dataset.key);
      if (c) openCatalogDetail(c);
    }));
}

// ── 開啟共享書(探索)詳情:重用詳情 Modal,隱藏私人書架專屬區塊 ──
function openCatalogDetail(c) {
  detailMode       = "catalog";
  activeCatalogKey = c.key;
  currentDetailId  = null;

  document.getElementById("detailTitle").textContent  = c.title  || "";
  document.getElementById("detailAuthor").textContent = c.author || "";
  document.getElementById("detailGenre").textContent  = genreLabel(c.genre);
  document.getElementById("detailStatus").innerHTML   = "";
  const coverImg = document.getElementById("detailCover");
  if (c.cover) {
    const hi = hiCover(c.cover), lo = tidyCover(c.cover);
    let triedLo = (hi === lo);
    coverImg.onerror = () => {
      if (!triedLo) { triedLo = true; coverImg.src = lo; return; }   // 高解析沒有 → 退回原版
      coverImg.src = ""; coverImg.style.display = "none";
    };
    coverImg.src = hi;
    coverImg.style.display = "";
  } else {
    coverImg.src = "";
    coverImg.style.display = "none";
  }

  // 隱藏私人書架專屬區塊,顯示「加入我的書架」
  document.querySelectorAll(".detail-shelf-only").forEach(el => el.style.display = "none");
  const addBtn  = document.getElementById("addToShelfBtn");
  const onShelf = allBooks.some(b => (b.catalogKey || catalogKeyFor(b.title, b.author)) === c.key);
  addBtn.style.display = "";
  addBtn.disabled      = onShelf;
  setIconLabel(addBtn, onShelf ? "check" : "plus", onShelf ? "Already on your shelf" : "Add to My Shelf");

  const readInfo = document.getElementById("reviewReadInfo");
  if (readInfo) readInfo.innerHTML = "";
  document.getElementById("reviewPct").value = 0;
  if (currentUser) {
    document.getElementById("reviewerName").value =
      currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "");
  }
  selectedRating = 0; renderStars(0); updateStarLabel(0, true);
  document.getElementById("reviewText").value = "";

  detailModal.classList.add("open");
  setSocialTab(false);
  loadDescription(c.key, c);
  loadReviews(c.key);
  loadDiscussion(c.key);
  paintHiddenBook(true);
}

// ── 從探索把書加入我的書架 ──
document.getElementById("addToShelfBtn").addEventListener("click", async () => {
  if (!currentUser || !booksCol) { alert(t("Please sign in first.")); return; }
  const c = exploreBooks.find(x => x.key === activeCatalogKey)
         || (viewingPublicUid ? { key: activeCatalogKey } : null);
  if (!c) return;
  const btn = document.getElementById("addToShelfBtn");
  btn.disabled = true; btn.textContent = t("Adding...");
  const before = allBooks.length, loaded = booksLoaded;
  try {
    await booksCol.add({
      title: c.title || document.getElementById("detailTitle").textContent || "",
      author: c.author || document.getElementById("detailAuthor").textContent || "",
      genre: c.genre || "", totalPages: c.totalPages || 0, currentPage: 0,
      status: "Want to Read", cover: c.cover || document.getElementById("detailCover").src || "",
      startDate: "", finishDate: "",
      startYear: new Date().getFullYear(),
      userId: currentUser.uid, catalogKey: c.key, isbn13: c.isbn13 || "",
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    trackBookAdd(before, loaded);
    setIconLabel(btn, "check", "Added to shelf");
  } catch (e) {
    alert(t("Failed to add") + ": " + e.message);
    btn.disabled = false; setIconLabel(btn, "plus", "Add to My Shelf");
  }
});

// ── 隱私設定 ──
// 書架私密時「顯示正在閱讀」沒有意義 → 取消勾選並鎖住;同一次開面板裡再改回公開,就還原剛才的勾選
let readingPrefKept = false;
function syncReadingPref() {
  const pub = document.getElementById("prefShelfPublic").checked;
  const box = document.getElementById("prefShowReading");
  if (!pub && !box.disabled)     { readingPrefKept = box.checked; box.checked = false; }
  else if (pub && box.disabled)  { box.checked = readingPrefKept; }
  box.disabled = !pub;
  box.closest(".privacy-row").classList.toggle("is-locked", !pub);
}
document.getElementById("prefShelfPublic").addEventListener("change", syncReadingPref);

document.getElementById("openPrivacyBtn").addEventListener("click", async () => {
  if (!currentUser) { alert(t("Please sign in first.")); return; }
  let d = myProfile;   // 讀不到最新的就用手上這份,不能留空:空的 = 私密,按下存檔會把動態刪掉
  try {
    const snap = await db.collection("users").doc(currentUser.uid).get();
    d = snap.exists ? snap.data() : {};
  } catch (e) { console.warn(e); }
  document.getElementById("prefShelfPublic").checked = !!d.shelfPublic;
  document.getElementById("prefShowReading").checked = !!(d.shelfPublic && d.showReading);
  document.getElementById("prefShowReading").disabled = false;
  syncReadingPref();
  renderBlkList();
  document.getElementById("privacyModal").classList.add("open");
});
function closePrivacy() { document.getElementById("privacyModal").classList.remove("open"); }
document.getElementById("closePrivacyModal").addEventListener("click", closePrivacy);
document.getElementById("cancelPrivacy").addEventListener("click", closePrivacy);
document.getElementById("privacyModal").addEventListener("click", e => {
  if (e.target.id === "privacyModal") closePrivacy();
});

// 首本書「書架已公開」一次性提示 modal 的按鈕
(function setupShelfPublicNotice() {
  const m = document.getElementById("shelfPublicNoticeModal");
  if (!m) return;
  const close = () => m.classList.remove("open");
  document.getElementById("shelfNoticeClose").addEventListener("click", close);
  document.getElementById("shelfNoticeOkBtn").addEventListener("click", close);
  document.getElementById("shelfNoticeSettingsBtn").addEventListener("click", () => {
    close();
    document.getElementById("openPrivacyBtn").click();   // 帶他去隱私設定面板
  });
  m.addEventListener("click", e => { if (e.target.id === "shelfPublicNoticeModal") close(); });
})();
document.getElementById("savePrivacyBtn").addEventListener("click", async () => {
  if (!currentUser) return;
  const uid = currentUser.uid;
  const btn = document.getElementById("savePrivacyBtn");
  btn.disabled = true; btn.textContent = t("Saving...");
  try {
    const shelfPublic = document.getElementById("prefShelfPublic").checked;
    const patch = { shelfPublic, showReading: shelfPublic && document.getElementById("prefShowReading").checked };
    await db.collection("users").doc(uid).set(patch, { merge: true });
    if (currentUser && currentUser.uid === uid) {
      Object.assign(myProfile, patch);   // 存成功才改手上這份
      pruneOwnActivity(uid, true);       // 不等它:每次存檔都跑,已經是私密的人再按一次也會清
    }
    closePrivacy();
  } catch (e) { alert(t("Failed to save") + ": " + e.message); }
  btn.disabled = false; btn.textContent = t("Save");
});

// ── 個人檔案設定(版本A:右上角點名字進入) ──
(function setupProfileModal() {
  const modal = document.getElementById("profileModal");
  if (!modal) return;
  const $ = id => document.getElementById(id);
  let pickedFav = null;   // 暫存選定的年度最愛 {key,title,cover}

  function open() {
    if (!currentUser) { alert(t("Please sign in first.")); return; }
    const p = myProfile || {};
    renderAvatar(p);
    $("pfDisplayName").value = p.displayName || "";
    $("pfTag").textContent   = p.tag ? "#" + p.tag : "";
    $("pfBio").value     = p.bio || "";
    $("pfDiscord").value = p.discord || "";
    $("pfDiscordPublic").checked = p.discordPublic !== false;   // 預設開(填了就是想被找到)
    pickedFav = p.favBook || null;
    renderFav();
    $("pfFavSearch").value = "";
    $("pfFavResults").innerHTML = "";
    renderLinks();
    hideErr();
    modal.classList.add("open");
  }
  function close() { modal.classList.remove("open"); }

  function renderAvatar(p) {
    const av  = $("pfAvatar");
    const url = (p && p.photoURL) || (currentUser && currentUser.photoURL) || "";
    const nm  = (p && p.displayName) || "R";
    if (url) av.innerHTML = `<img src="${escHtml(url)}" alt="${escHtml(nm)}" />`;
    else { av.innerHTML = ""; av.textContent = nm.slice(0, 2).toUpperCase(); }
  }

  function renderFav() {
    const wrap = $("pfFavPicked");
    if (pickedFav && pickedFav.title) {
      wrap.style.display = "";
      const cov = $("pfFavCover");
      cov.src = pickedFav.cover || "";
      cov.style.display = pickedFav.cover ? "" : "none";
      $("pfFavTitle").textContent = pickedFav.title;
    } else { wrap.style.display = "none"; }
  }

  function renderLinks() {
    const providers = (currentUser && currentUser.providerData) || [];
    const hasGoogle = providers.some(x => x.providerId === "google.com");
    const hasEmail  = providers.some(x => x.providerId === "password");
    const dc = ($("pfDiscord").value || "").trim();
    const row = (label, value, on) =>
      `<div class="pf-link-row"><span class="pf-link-name">${label}</span>`
      + `<span class="pf-link-val ${on ? "is-on" : ""}">${escHtml(value)}</span></div>`;
    $("pfLinks").innerHTML =
        row("Google",  hasGoogle ? (currentUser.email || t("Linked")) : t("Not linked"), hasGoogle)
      + row("Email",   hasEmail  ? (currentUser.email || "")           : t("Not linked"), hasEmail)
      + row("Discord", dc || t("Not linked"), !!dc);
  }

  function showErr(msg) { const e = $("pfError"); e.textContent = msg; e.style.display = ""; }
  function hideErr() { $("pfError").style.display = "none"; }

  // 年度最愛:從自己書架 allBooks 即時搜尋
  $("pfFavSearch").addEventListener("input", () => {
    const q = $("pfFavSearch").value.trim().toLowerCase();
    const box = $("pfFavResults");
    if (!q) { box.innerHTML = ""; return; }
    const hits = allBooks.filter(b => !b.hidden && (   // 年度最愛會放在公開個人檔上 → 隱藏的書不能選
      (b.title || "").toLowerCase().includes(q) ||
      (b.author || "").toLowerCase().includes(q))
    ).slice(0, 6);
    box.innerHTML = hits.length ? hits.map(b => {
      const key = b.catalogKey || catalogKeyFor(b.title, b.author);
      return `<button class="pf-fav-hit" data-key="${escHtml(key)}" data-title="${escHtml(b.title || "")}" data-cover="${escHtml(b.cover || "")}">`
        + (b.cover ? `<img src="${escHtml(b.cover)}" alt="" />` : `<span class="pf-fav-noimg">${icon("book-open")}</span>`)
        + `<span class="pf-fav-hit-t">${escHtml(b.title || "Untitled")}</span></button>`;
    }).join("") : `<div class="pf-fav-empty">${t("No matches in your shelf.")}</div>`;
  });
  $("pfFavResults").addEventListener("click", e => {
    const btn = e.target.closest(".pf-fav-hit");
    if (!btn) return;
    pickedFav = { key: btn.dataset.key, title: btn.dataset.title, cover: btn.dataset.cover || "" };
    renderFav();
    $("pfFavSearch").value = "";
    $("pfFavResults").innerHTML = "";
  });
  $("pfFavClear").addEventListener("click", () => { pickedFav = null; renderFav(); });

  // Discord 欄位即時反映到「已連結帳號」摘要
  $("pfDiscord").addEventListener("input", renderLinks);

  // 頭像:瀏覽器端壓成 ~128px 小圖,base64 存進 profile(免 Storage / 免 Blaze;Google 使用者也能換)
  $("pfChangeAvatarBtn").addEventListener("click", () => $("pfAvatarFile").click());
  $("pfAvatarFile").addEventListener("change", async e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) { showErr(t("Please choose an image file.")); e.target.value = ""; return; }
    if (file.size > 8 * 1024 * 1024) { showErr(t("Image too large (max 8 MB).")); e.target.value = ""; return; }
    hideErr();
    const btn = $("pfChangeAvatarBtn");
    btn.disabled = true; btn.textContent = t("Uploading...");
    try {
      const dataUrl = await resizeImageToDataURL(file, 128, 0.82);
      await db.collection("users").doc(currentUser.uid).set({ photoURL: dataUrl }, { merge: true });
      myProfile.photoURL = dataUrl;        // 全站頭像統一讀 profile photoURL → 立即生效
      renderAvatar(myProfile);
      refreshIdentityUI();
    } catch (err) { showErr(t("Couldn't process that image. Try another.")); }
    btn.disabled = false; btn.textContent = t("Change photo");
    e.target.value = "";
  });

  // 儲存
  $("pfSaveBtn").addEventListener("click", async () => {
    if (!currentUser) return;
    hideErr();
    const newName = $("pfDisplayName").value.trim();
    const bio     = $("pfBio").value.trim();
    const discord = $("pfDiscord").value.trim();
    const discordPublic = $("pfDiscordPublic").checked;
    if (!newName) { showErr(t("Name can't be empty.")); return; }

    if (pickedFav && isHiddenKey(pickedFav.key)) {   // 視窗開著的時候,這本書被隱藏了
      pickedFav = null; renderFav();
      showNote(t(FAV_REMOVED));
    }
    const patch = { bio, discord, discordPublic, favBook: pickedFav || null };
    const curName = (myProfile && myProfile.displayName) || "";
    let nameChanged = false;
    if (newName !== curName) {
      const last = myProfile && myProfile.nameChangedAt;
      let lastMs = 0;
      if (last && typeof last.toMillis === "function") lastMs = last.toMillis();
      else if (last && last.seconds) lastMs = last.seconds * 1000;
      if (lastMs && Date.now() - lastMs < 24 * 3600 * 1000) {
        const hrs = Math.ceil((24 * 3600 * 1000 - (Date.now() - lastMs)) / 3600000);
        showErr(t("You can only change your name once a day. Try again in {h}h.", { h: hrs }));
        return;
      }
      patch.displayName  = newName;
      patch.nameChangedAt = firebase.firestore.FieldValue.serverTimestamp();
      nameChanged = true;
    }

    const btn = $("pfSaveBtn");
    btn.disabled = true; btn.textContent = t("Saving...");
    try {
      await db.collection("users").doc(currentUser.uid).set(patch, { merge: true });
      if (nameChanged) await currentUser.updateProfile({ displayName: newName });
      myProfile.bio = bio; myProfile.discord = discord; myProfile.discordPublic = discordPublic; myProfile.favBook = patch.favBook;
      if (nameChanged) {
        myProfile.displayName  = newName;
        myProfile.nameChangedAt = { toMillis: () => Date.now() };  // 本地近似,下次重載取真值
      }
      refreshIdentityUI();
      close();
    } catch (e) { showErr(t("Failed to save") + ": " + e.message); }
    btn.disabled = false; btn.textContent = t("Save");
  });

  // 開窗入口:右上角名字 + 頭像(真節點搬進手機抽屜後監聽仍在)
  const nameEl = document.getElementById("userDisplayName");
  const avEl   = document.getElementById("userAvatarSm");
  if (nameEl) { nameEl.style.cursor = "pointer"; nameEl.title = "Profile settings"; nameEl.addEventListener("click", open); }
  if (avEl)   { avEl.style.cursor = "pointer"; avEl.addEventListener("click", open); }

  // 關窗
  $("closeProfileModal").addEventListener("click", close);
  $("pfCancelBtn").addEventListener("click", close);
  modal.addEventListener("click", e => { if (e.target.id === "profileModal") close(); });
})();

// ── 一次性:清掉私人書架 notes 裡的舊星等文字(只保留真正的筆記) ──
async function cleanupRatingNotesOnce(uid) {
  const profRef = db.collection("users").doc(uid);
  try {
    const prof = await profRef.get();
    if (prof.exists && prof.data().notesCleaned) return;
    const strip = notes => notes.replace(/Rating:\s*[★☆]+/g, "").replace(/[★☆]+/g, "").trim();
    let cleaned = 0;
    for (const d of await getAllBookDocs()) {   // 還沒搬走的舊筆記
      const notes = d.data().notes || "";
      if (!/[★☆]/.test(notes)) continue;
      await d.ref.update({ notes: strip(notes) }); cleaned++;
    }
    for (const [id, notes] of await getOwnNotes()) {   // 已經在 bookNotes 的
      if (!/[★☆]/.test(notes)) continue;
      const batch = db.batch();
      putNote(batch, id, strip(notes));
      await batch.commit(); cleaned++;
    }
    await profRef.set({ notesCleaned: true }, { merge: true });
    if (cleaned) console.log(`[notes] 已清理 ${cleaned} 本書的舊星等文字`);
  } catch (e) { console.warn("cleanupRatingNotesOnce failed:", e); }
}

// ── 看某使用者的公開書架(B3c)──
async function loadPublicShelf(uid) {
  // 直接切到探索容器(不走 switchView,避免它非同步載入 catalog 後覆蓋掉公開書架)
  currentView = "explore";
  if (window.__backReconcile) window.__backReconcile();   // 進公開書架也算「探索層」→ 上一頁回書架
  setViewClass("explore");
  document.querySelectorAll(".nav-tab").forEach(t => t.classList.toggle("active", t.dataset.view === "explore"));
  document.querySelectorAll(".shelf-only").forEach(el => el.style.display = "none");
  document.getElementById("sidebar").style.display = "none";
  document.getElementById("shelfView").style.display   = "none";
  document.getElementById("feedView").style.display    = "none";   // 從動態點人名進來時要藏動態,否則兩層疊一起
  document.getElementById("exploreView").style.display = "";
  exploreLoaded = true;
  viewingPublicUid = uid;
  setExploreMode("shelf");
  const grid   = document.getElementById("exploreGrid");
  grid.innerHTML = `<div class="loading">${t("Loading...")}</div>`;
  try {
    const prof  = await db.collection("users").doc(uid).get();
    const pdata = prof.exists ? prof.data() : {};
    const name  = fmtName(pdata);   // 身分顯示一律帶 #tag(全站一致)
    const profile = { ...pdata, uid };   // 完整檔案 → banner 頭像 + 唯讀個人檔案視窗
    if (viewingPublicUid !== uid) return;   // 等資料時已經離開 / 換看別人 → 別蓋掉現在的畫面
    publicShelfOwner = { uid, name, rating: null, profile };   // 供三評分面板的「他的評分」
    setupFollowButton(uid);
    if (isMuted(uid)) {
      lastPublicShelf = { state: "muted", name, profile };      // 我封鎖的人:不讀書架,只給解除封鎖
    } else if (!pdata.shelfPublic) {
      lastPublicShelf = { state: "private", name, profile };
    } else {
      let snap = null;
      // 讀書架被規則拒絕(對方封鎖了我、或剛改成私密)→ 一律當成「沒有公開」,畫面不透露原因
      try { snap = await db.collection("users").doc(uid).collection("books").orderBy("createdAt","desc").get(); }
      catch (e) { if (e.code !== "permission-denied") throw e; }
      if (viewingPublicUid !== uid) return;
      lastPublicShelf = snap
        ? { state: "ok", books: snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(b => !b.hidden), name, profile }   // 別人看不到被隱藏的書
        : { state: "private", name, profile };
    }
  } catch (e) {
    if (viewingPublicUid !== uid) return;
    lastPublicShelf = { state: "error" };
  }
  renderPublicShelfView();
  // 匿名計數放這裡(不放 render 裡):切語言重畫不會重複算
  if (window.cstat && lastPublicShelf && lastPublicShelf.state === "ok" && !(currentUser && uid === currentUser.uid)) {
    cstat.track("pubshelf_view");
    if (lastCompat) cstat.track("compat_view");   // renderCompatHeader 沒算分數時會設回 null
  }
}

// 從 lastPublicShelf 快取重畫 banner+書架+相容度面板(初次載入 & 語言切換共用 → 切語言面板不再凍結)
function renderPublicShelfView() {
  const c = lastPublicShelf;
  if (!c) return;
  const grid    = document.getElementById("exploreGrid");
  const banner  = document.getElementById("publicBanner");
  const nameEl  = document.getElementById("phName");
  const subEl   = document.getElementById("phSub");
  const gaugeEl = document.getElementById("phGauge");
  const factsEl = document.getElementById("phFacts");
  banner.style.display = "flex";   // .public-header 用 flex-direction:column 疊「身分列 + 共同書列」
  // 頭像:點開對方唯讀個人檔案
  paintBannerAvatar(c.profile);
  paintMoreBtn(document.getElementById("publicMoreBtn"), c.profile);
  // 名字(#tag 灰字)
  const p = c.profile || {};
  if (nameEl) nameEl.innerHTML = escHtml(p.displayName || "Reader")
    + (p.tag ? ` <span class="ph-tag">#${escHtml(p.tag)}</span>` : "");
  // 預設先藏儀表/共同書(各狀態再決定)
  if (gaugeEl) gaugeEl.style.display = "none";
  if (factsEl) factsEl.style.display = "none";
  if (c.state === "muted") {
    subEl.innerHTML = icon("circle-slash") + t("You blocked this reader");
    grid.innerHTML = mutedPanelHtml(viewingPublicUid);
  } else if (c.state === "private") {
    subEl.innerHTML = icon("lock") + t("Library is private");
    grid.innerHTML = `<div class="loading">${t("This user has no public library")}</div>`;
  } else if (c.state === "error") {
    subEl.innerHTML = icon("lock") + t("Cannot load this shelf");
    grid.innerHTML = `<div class="loading">${t("Could not load — they may have made it private")}</div>`;
  } else {
    subEl.textContent = t("Library · {n} books", { n: c.books.length });
    renderPublicShelf(c.books);
    renderCompatHeader(c.books, c.name);
  }
}

// 公開書架 banner 上的小頭像(點開對方唯讀個人檔案)
function paintBannerAvatar(profile) {
  const btn = document.getElementById("publicAvatarBtn");
  if (!btn) return;
  if (!profile) { btn.style.display = "none"; return; }
  const url = profile.photoURL || "";
  const nm  = profile.displayName || "R";
  btn.innerHTML = url ? `<img src="${escHtml(url)}" alt="" />` : "";
  if (!url) btn.textContent = nm.slice(0, 2).toUpperCase();
  btn.title = t("View profile"); btn.setAttribute("aria-label", btn.title);
  btn.style.display = "";
  btn.onclick = () => openPublicProfile(profile);
}

// 唯讀個人檔案視窗:把別人填的頭像/自介/年度最愛/Discord 秀出來
function openPublicProfile(p) {
  if (!p) return;
  const $ = id => document.getElementById(id);
  shownProfile = p;
  const muted = isMuted(p.uid);
  paintMoreBtn($("ppMoreBtn"), p);
  $("ppMuted").innerHTML = muted ? mutedPanelHtml(p.uid) : "";
  $("ppShelfBtn").style.display = muted ? "none" : "";
  const url = p.photoURL || "";
  const nm  = p.displayName || "Reader";
  if (url) $("ppAvatar").innerHTML = `<img src="${escHtml(url)}" alt="" />`;
  else { $("ppAvatar").innerHTML = ""; $("ppAvatar").textContent = nm.slice(0, 2).toUpperCase(); }
  $("ppName").textContent = fmtName(p);
  const stats = [p.followerCount ? `<span class="stat">${icon("users")}${fmtCount(p.followerCount)}</span>` : "",
                 p.reviewCount   ? `<span class="stat">${icon("message-square")}${escHtml(String(p.reviewCount))}</span>` : ""].filter(Boolean).join("");
  $("ppStats").innerHTML = stats; $("ppStats").style.display = stats && !muted ? "" : "none";
  const bio = muted ? "" : (p.bio || "").trim();
  $("ppBio").textContent = bio; $("ppBio").style.display = bio ? "" : "none";
  if (!muted && p.favBook && p.favBook.title) {
    $("ppFav").style.display = "";
    const cov = $("ppFavCover");
    cov.src = p.favBook.cover || ""; cov.style.display = p.favBook.cover ? "" : "none";
    $("ppFavTitle").textContent = p.favBook.title;
  } else $("ppFav").style.display = "none";
  // Discord 只在對方設為公開時才顯示(discordPublic !== false = 顯示;舊資料無此欄預設顯示)
  const dc = (p.discord || "").trim();
  if (dc && !muted && p.discordPublic !== false) { $("ppDiscord").style.display = ""; $("ppDiscordVal").textContent = dc; }
  else $("ppDiscord").style.display = "none";
  // 「查看書架」:從探索卡點進來時帶你去他書架;已在他書架就只關閉
  $("ppShelfBtn").onclick = () => { closePublicProfile(); if (p.uid && p.uid !== viewingPublicUid) loadPublicShelf(p.uid); };
  document.getElementById("publicProfileModal").classList.add("open");
}
function closePublicProfile() { document.getElementById("publicProfileModal").classList.remove("open"); }
(function setupPublicProfileModal() {
  const m = document.getElementById("publicProfileModal");
  if (!m) return;
  document.getElementById("closePublicProfile").addEventListener("click", closePublicProfile);
  m.addEventListener("click", e => { if (e.target.id === "publicProfileModal") closePublicProfile(); });
})();

// ══════════════════════════════════════════
//  閱讀相容度引擎(口味比對)
// ══════════════════════════════════════════
// 流行度(Open Library 閱讀記錄人數,存在 book.popularity;-1/未知=當中段)→ 稀有度權重(6級)。
// 冷門書權重高、國民書幾乎不算 → 共鳴在冷門書上才是真品味。
function rarityWeight(pop) {
  if (pop == null || pop <= 0) return 1.2;  // 未知 → 中段,不爆掉。0 也算未知:OL 對繁中書幾乎沒資料,舊資料的 0 全是「查無」不是「沒人讀」
                                            //(2026-09-18 前查無回 0 → 台灣讀者整個書架被當冷門、權重全拉平;現在查無回 -1)
  if (pop > 20000) return 0.1;              // 國民書(原子習慣/哈利波特級)
  if (pop > 8000)  return 0.3;              // 很熱門(1984 級)
  if (pop > 3000)  return 0.6;              // 熱門(沙丘/大亨小傳級)
  if (pop > 800)   return 1.2;              // 中段
  if (pop > 150)   return 1.8;              // 較少人讀
  return 2.5;                               // 冷門
}
function compatKeyOf(b) { return b.catalogKey || catalogKeyFor(b.title, b.author); }
function genreVector(books) {
  const v = {};
  books.forEach(b => { const g = (b.genre || "").trim(); if (g) v[g] = (v[g] || 0) + 1; });
  return v;
}
function cosineSim(a, b) {
  let dot = 0, na = 0, nb = 0;
  new Set([...Object.keys(a), ...Object.keys(b)]).forEach(k => { dot += (a[k]||0) * (b[k]||0); });
  Object.values(a).forEach(x => na += x*x);
  Object.values(b).forEach(y => nb += y*y);
  return (na && nb) ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}
// 核心:我的書庫 vs 對方書庫 → 相容度 + 信心 + 拆解
function computeCompatibility(mine, theirs) {
  const myMap = new Map(), thMap = new Map();
  mine.forEach(b => { const k = compatKeyOf(b); if (k && !myMap.has(k)) myMap.set(k, b); });
  theirs.forEach(b => { const k = compatKeyOf(b); if (k && !thMap.has(k)) thMap.set(k, b); });

  // ① 書名重疊(流行度加權)。分母 = 較專精(權重較小)那邊的書庫
  //    → 答「他讀的東西跟我多合」(=該不該信他的推薦),不被廣讀者的大書庫稀釋。
  let myWeight = 0; myMap.forEach(b => myWeight += rarityWeight(b.popularity));
  let theirWeight = 0; thMap.forEach(b => theirWeight += rarityWeight(b.popularity));
  const shared = [];
  myMap.forEach((b, k) => { if (thMap.has(k)) shared.push({ book: b, them: thMap.get(k), w: rarityWeight(b.popularity) }); });
  const sharedWeight = shared.reduce((s, x) => s + x.w, 0);
  const denom = Math.min(myWeight, theirWeight) || 1;
  const titleOverlap = Math.min(1, sharedWeight / denom);

  // ③ 類型輪廓相似(補書名稀疏)
  const genreSim = cosineSim(genreVector([...myMap.values()]), genreVector([...thMap.values()]));

  // ② 評分一致(兩人都評過分的共同書;星差越小越合,冷門書加權;含負向=他愛你恨拖低)
  const rated = shared.filter(x => x.book.rating > 0 && x.them.rating > 0);
  let agreeW = 0, agreeNum = 0;
  rated.forEach(x => { agreeW += x.w; agreeNum += x.w * (1 - Math.abs(x.book.rating - x.them.rating) / 4); });
  const ratingAgreement = agreeW > 0 ? agreeNum / agreeW : 0;
  const coRated = rated.length;

  // 合成:①③ 是「拉得開」的核心鑑別訊號;② 評分一致只當「以基線(0.8)為中心的微調」。
  //   理由:人只評讀過又偏愛的書,一致度天生高基線(~0.85),當正項混入會把大家一起拉高、壓掉高低差。
  //   所以只有「高於基線(在分歧書上也合)」才加分,「真分歧(他愛你恨)」才扣分;幅度隨評分資料量縮放。
  const base = 0.55 * titleOverlap + 0.45 * genreSim;
  const ratingAdj = coRated ? (ratingAgreement - 0.8) * Math.min(coRated / 6, 1) * 0.35 : 0;
  const score = Math.max(0, Math.min(1, base + ratingAdj));

  // 信心 ≠ 分數:共同書 + 共同評分書越多越有把握(分開、不相乘)
  const confidence = Math.min(1, (shared.length + coRated) / 15);

  shared.sort((a, b) => b.w - a.w);   // 權重高(越冷門)排前 → 最強共鳴
  const bothLoved = rated.filter(x => x.book.rating >= 4 && x.them.rating >= 4)
                         .sort((a, b) => b.w - a.w).map(x => x.book.title);
  let topClash = null, maxDiff = 0;
  rated.forEach(x => { const d = Math.abs(x.book.rating - x.them.rating);
    if (d > maxDiff) { maxDiff = d; topClash = { title: x.book.title, mine: x.book.rating, theirs: x.them.rating }; } });
  return {
    score, confidence, sharedCount: shared.length,
    myCount: myMap.size, theirCount: thMap.size,
    coRated, ratingAgreement,
    nicheShared: shared.filter(x => x.w >= 1.5).slice(0, 3).map(x => x.book.title),
    topShared:   shared.slice(0, 4).map(x => x.book.title),
    bothLoved:   bothLoved.slice(0, 2),
    topClash:    maxDiff >= 2 ? topClash : null,   // 差 ≥2 星才算「分歧」
    // #6 共同書比對:bookKey + 兩人私人評分(免額外讀;評論文字點開時才 lazy 抓)
    sharedKeys:  shared.map(x => ({
      key: compatKeyOf(x.book), title: x.book.title,
      cover: x.book.cover || x.them.cover || "",
      myRating: x.book.rating || 0, theirRating: x.them.rating || 0,
    })),
  };
}
// 相似度分級配色:>=55 苔綠 / 30~54 金 / <30 陶土
function tierColor(pct) { return pct >= 55 ? "var(--moss)" : pct >= 30 ? "var(--gold-ink)" : "var(--clay)"; }
// 270° 開口拱形儀表(底部缺口),依 pct 畫填充弧 → 比滿環矮、較有文學感
function arcGaugeSVG(pct, color) {
  const r = 19, C = 2 * Math.PI * r;                 // 119.4
  const arc = C * 0.75;                              // 270° 軌道
  const fill = arc * Math.max(0, Math.min(100, pct)) / 100;
  const cx = 23, cy = 23, rot = `rotate(135 ${cx} ${cy})`;   // 轉 135° → 缺口落在正下方
  return `<svg class="ph-arc" width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">`
    + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" style="stroke:var(--line)" stroke-width="5" stroke-linecap="round" stroke-dasharray="${arc.toFixed(1)} ${C.toFixed(1)}" transform="${rot}"/>`
    + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" style="stroke:${color}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${fill.toFixed(1)} ${C.toFixed(1)}" transform="${rot}"/>`
    + `</svg>`;
}
// 最近一次算出的相容度明細(供「並排比對」視窗頂部顯示評分一致度/冷門共讀/品味衝突)
let lastCompat = null;
// 整合 header 的相似度區:儀表 + 大字% + 共同書列(填進 #phGauge / #phFacts)
function renderCompatHeader(theirBooks, name) {
  const gaugeEl = document.getElementById("phGauge");
  const factsEl = document.getElementById("phFacts");
  if (!gaugeEl || !factsEl) return;
  const mine = (typeof allBooks !== "undefined") ? allBooks : [];
  // 沒登入 / 看自己 / 自己書太少 / 對方沒書 → 只留身分列,不算相似度
  if (!currentUser || viewingPublicUid === currentUser.uid || mine.length < 5 || !theirBooks.length) {
    gaugeEl.style.display = "none";
    factsEl.style.display = "none";
    lastCompat = null;
    return;
  }
  const r = computeCompatibility(mine, theirBooks);
  lastCompat = r;
  const pct = Math.round(r.score * 100);
  const color = tierColor(pct);
  gaugeEl.style.display = "flex";
  gaugeEl.innerHTML = arcGaugeSVG(pct, color)
    + `<div class="ph-gnum"><span class="ph-gpct" style="color:${color}">${pct}<span class="ph-gpctsign">%</span></span>`
    + `<span class="ph-glabel">${t("Reading similarity")}</span></div>`;
  factsEl.style.display = "flex";
  if (r.sharedCount) {
    factsEl.classList.add("ph-facts-link");
    factsEl.classList.remove("ph-facts-dim");
    factsEl.innerHTML = `<span class="ph-facts-ico">${icon("library")}</span>`
      + `<span class="ph-facts-txt">${t("{n} books in common", { n: r.sharedCount })}${r.topShared.length ? ` — ${r.topShared.map(escHtml).join("、")}${r.sharedCount > 4 ? "…" : ""}` : ""}</span>`
      + `<span class="ph-facts-go">${icon("chevron-right")}</span>`;
    factsEl.onclick = () => { if (r.sharedKeys && r.sharedKeys.length) openSharedReviews(r.sharedKeys, viewingPublicUid, name); };
  } else {
    factsEl.classList.remove("ph-facts-link");
    factsEl.classList.add("ph-facts-dim");
    factsEl.innerHTML = `<span class="ph-facts-txt">${t("No overlap yet — taste match is based on genres only")}</span>`;
    factsEl.onclick = null;
  }
}

// 手機:捲動瀏覽書架時自動把相容度面板縮成一條(回頂端再展開);只綁一次。
// 防禦性同時聽 #mainContent 與 #exploreGrid(不確定哪個是實際捲動容器,聽不到也只是不自動縮、手動鈕照常)。
let _cpScrollBound = false;
function setupCompatScrollCollapse() {
  if (_cpScrollBound) return;
  _cpScrollBound = true;
  let lastY = 0;
  const onScroll = (e) => {
    const p = document.getElementById("compatPanel");
    if (!p || p.style.display === "none" || !window.matchMedia("(max-width: 600px)").matches) return;
    const y = e.target.scrollTop || 0;
    if (y <= 4) p.classList.remove("cp-collapsed");
    else if (y > lastY + 6) p.classList.add("cp-collapsed");
    lastY = y;
  };
  ["mainContent", "exploreGrid"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("scroll", onScroll, { passive: true });
  });
}

// ── #6 共同書比對:點「共同讀過 N 本」→ 並排看兩人對每本的評分+評論 ──
// 讀 catalog/{key}/reviews/{uid}(同 loadReviews 的路徑,規則允許);評分用私人書架值當後備。
async function openSharedReviews(sharedKeys, theirUid, theirName) {
  const modal = document.getElementById("sharedReviewsModal");
  const body  = document.getElementById("sharedReviewsBody");
  if (!modal || !body || !currentUser || !theirUid || isMuted(theirUid)) return;
  document.getElementById("sharedReviewsTitle").textContent = t("Shared books with {name}", { name: theirName });
  body.innerHTML = `<div class="loading">${t("Loading...")}</div>`;
  modal.classList.add("open");   // 返回鍵層由全域 overlay 觀察器自動登記
  const myUid = currentUser.uid;
  const rows = await Promise.all((sharedKeys || []).map(async sk => {
    let mine = null, theirs = null;
    try {
      const [a, b] = await Promise.all([
        db.collection("catalog").doc(sk.key).collection("reviews").doc(myUid).get(),
        db.collection("catalog").doc(sk.key).collection("reviews").doc(theirUid).get(),
      ]);
      mine   = a.exists ? a.data() : null;
      theirs = b.exists && !rptPaths.has(reviewPath(sk.key, theirUid)) ? b.data() : null;   // 我檢舉過的書評不再顯示
    } catch (e) {}
    return { sk, mine, theirs };
  }));
  const col = (rev, fallbackRating, who) => {
    const rating = (rev && rev.rating) ? rev.rating : fallbackRating;
    const stars  = rating
      ? `<div class="sr-stars">${starsHTML(rating)}<span class="sr-score">${rating}</span></div>`
      : `<div class="sr-stars sr-norate">${t("Not rated")}</div>`;
    const text = (rev && rev.text)
      ? `<div class="sr-text">${escHtml(rev.text)}</div>`
      : rating
        ? `<div class="sr-text sr-empty">${t("Rated only — no written review")}</div>`
        : `<div class="sr-text sr-empty">${t("Hasn't reviewed this book")}</div>`;
    return `<div class="sr-col"><div class="sr-who">${escHtml(who)}</div>${stars}${text}</div>`;
  };
  const cards = rows.map(({ sk, mine, theirs }) => {
    const coverHtml = sk.cover
      ? `<img class="sr-cover" ${coverAttrs(sk.cover)} alt="" referrerpolicy="no-referrer" onerror="if(window.__coverFallback(this))return;if(window.__retryProxy(this))return;this.style.display='none'">`
      : `<div class="sr-cover sr-nocover">${icon("book-open")}</div>`;
    const diff = (sk.myRating && sk.theirRating) ? Math.abs(sk.myRating - sk.theirRating) : 0;
    const tag = diff >= 2 ? `<span class="sr-tag sr-clash">${t("Differ")}</span>`
              : (sk.myRating && sk.theirRating && diff === 0) ? `<span class="sr-tag sr-agree">${t("Agree")}</span>` : "";
    return `<div class="sr-card">
      <div class="sr-bookhead">${coverHtml}<div class="sr-booktitle">${escHtml(sk.title)}${tag}</div></div>
      <div class="sr-cols">${col(mine, sk.myRating, t("You"))}${col(theirs, sk.theirRating, theirName)}</div>
    </div>`;
  }).join("") || `<div class="loading">${t("No shared books")}</div>`;
  // 頂部:相似度明細(評分一致度/冷門共讀/都評高分/品味衝突)——從 header 搬進來
  body.innerHTML = compatFactsHTML(lastCompat) + cards;
}

// 相似度明細摘要(顯示在「並排比對」視窗頂部)
function compatFactsHTML(r) {
  if (!r) return "";
  const pct = Math.round(r.score * 100);
  const color = tierColor(pct);
  const rows = [];
  if (r.coRated) rows.push(`<div class="sr-fact">${icon("target")}<span>${t("Rating agreement")}: <b>${Math.round(r.ratingAgreement * 100)}%</b> ${t("over {n} co-rated", { n: r.coRated })}</span></div>`);
  if (r.nicheShared && r.nicheShared.length) rows.push(`<div class="sr-fact">${icon("flame")}<span>${t("You both read niche")}: <b>${r.nicheShared.map(escHtml).join("、")}</b></span></div>`);
  if (r.bothLoved && r.bothLoved.length) rows.push(`<div class="sr-fact">${icon("heart")}<span>${t("You both rated highly")}: <b>${r.bothLoved.map(escHtml).join("、")}</b></span></div>`);
  if (r.topClash) rows.push(`<div class="sr-fact sr-fact-clash">${icon("zap")}<span>${t("Taste clash")}: ${escHtml(r.topClash.title)} — ${t("them")} ${"★".repeat(r.topClash.theirs)} / ${t("you")} ${"★".repeat(r.topClash.mine)}</span></div>`);
  return `<div class="sr-facts"><div class="sr-facts-score" style="color:${color}">${pct}% · ${t("Reading similarity")}</div>${rows.join("")}</div>`;
}
function closeSharedReviews() {
  document.getElementById("sharedReviewsModal").classList.remove("open");
}
document.getElementById("closeSharedReviews").addEventListener("click", closeSharedReviews);
document.getElementById("sharedReviewsModal").addEventListener("click", (e) => {
  if (e.target.id === "sharedReviewsModal") closeSharedReviews();   // 點遮罩關
});

function renderPublicShelf(books) {
  const grid = document.getElementById("exploreGrid");
  document.getElementById("exploreCount").textContent = "";
  if (!books.length) { grid.innerHTML = `<div class="loading">${t("This shelf is empty")}</div>`; return; }
  grid.innerHTML = books.map(b => {
    const cover = b.cover
      ? `<div class="book-cover"><img ${coverAttrs(b.cover)} alt="" loading="lazy" referrerpolicy="no-referrer" onerror="if(window.__coverFallback(this))return; if(window.__retryProxy(this))return; this.parentElement.innerHTML='<div class=no-cover><div class=no-cover-icon></div></div>'" /></div>`
      : `<div class="no-cover"><div class="no-cover-icon"></div><div class="no-cover-title">${escHtml(b.title||"")}</div></div>`;
    const pct = (b.totalPages && b.currentPage) ? Math.min(100, Math.round(b.currentPage / b.totalPages * 100)) : 0;
    return `<div class="book-card" data-key="${escHtml(b.catalogKey || catalogKeyFor(b.title, b.author))}">
      ${cover}
      <div class="book-info">
        <div class="book-title">${escHtml(b.title||"")}</div>
        <div class="book-author">${escHtml(b.author||"")}</div>
        ${bookStatusRow(b.status, pct)}
      </div>
    </div>`;
  }).join("");
  // 公開書架也吃 --card-w-fit → 進場/縮放都要依「這個 grid」重算欄寬,否則沿用主書架舊值、縮放沒反應
  requestAnimationFrame(() => applyShelfRows(grid));
  grid.querySelectorAll(".book-card").forEach(card =>
    card.addEventListener("click", async () => {
      try {
        const key = card.dataset.key;
        // 記下這本書在「主人書架上的自評」→ 三評分面板顯示「他的評分」
        const ob = books.find(x => (x.catalogKey || catalogKeyFor(x.title, x.author)) === key);
        publicShelfOwner.rating = ob ? (ob.rating || 0) : 0;
        const snap = await db.collection("catalog").doc(key).get();
        if (snap.exists) {
          openCatalogDetail({ key, ...snap.data() });
        } else if (ob) {
          // catalog 文件還沒建(早期用腳本灌的種子帳號,書沒 upsert 進共享書庫)→
          // 改用書本身資料開詳情,並順手補建 catalog(自我修復;catalog 寫入規則允許任何登入者)。
          openCatalogDetail({ key, title: ob.title || "", author: ob.author || "",
            genre: ob.genre || "", cover: ob.cover || "", totalPages: ob.totalPages || 0 });
          upsertCatalog(ob).catch(() => {});
        }
      } catch (e) { console.warn("open public book failed:", e); }
    }));
}

document.getElementById("publicBackBtn").addEventListener("click", () => {
  viewingPublicUid = null;
  lastPublicShelf = null;
  switchExploreSubtab(exploreSubtab || "people");
});

// ══════════════════════════════════════════
//  i18n — 多語系(英文當 key + 繁中;沒選過語言一律中文,可切換)
//  App 介面的原始碼是英文;介紹頁(#landingView)的原始碼是中文,用 data-i18n-key 標出英文 key。
// ══════════════════════════════════════════
const LANGS = ["en", "zh-TW"];
let currentLang = "en";

const DICT = {
  // 圖示按鈕的 aria-label / title
  "Menu": { "zh-TW": "選單" }, "Clear search": { "zh-TW": "清除搜尋" }, "Sort & filter": { "zh-TW": "排序與篩選" },
  "Refresh library": { "zh-TW": "重新整理書庫" }, "Privacy settings": { "zh-TW": "隱私設定" }, "Switch language": { "zh-TW": "切換語言" },
  "Scroll left": { "zh-TW": "往左翻" }, "Scroll right": { "zh-TW": "往右翻" }, "Smaller cards": { "zh-TW": "縮小書卡" },
  "Larger cards": { "zh-TW": "放大書卡" }, "Card size": { "zh-TW": "書卡大小" }, "Previous page": { "zh-TW": "上一頁" },
  "Next page": { "zh-TW": "下一頁" }, "Remove": { "zh-TW": "移除" }, "Delete your review": { "zh-TW": "刪除你的評論" },
  "Re-search cover": { "zh-TW": "重新搜尋封面" }, "Hide this book from others": { "zh-TW": "對別人隱藏這本書" }, "Fetching covers...": { "zh-TW": "正在抓取封面..." },
  // 個人檔案設定(版本A)
  "Profile settings": { "zh-TW": "個人檔案設定" },
  "Display name": { "zh-TW": "顯示名稱" },
  "About me": { "zh-TW": "自我介紹" },
  "My favorite book this year": { "zh-TW": "我的年度最愛" },
  "Linked accounts": { "zh-TW": "已連結帳號" },
  "Change photo": { "zh-TW": "更換頭像" },
  "Show my Discord on my public profile": { "zh-TW": "在公開檔案顯示我的 Discord" },
  "When off, only you can see it — book friends won't.": { "zh-TW": "關閉時只有你看得到,書友看不到。" },
  "View shelf": { "zh-TW": "查看書架" },
  "View profile": { "zh-TW": "查看個人檔案" },
  "Reading similarity": { "zh-TW": "閱讀相似度" },
  "Library · {n} books": { "zh-TW": "書庫 {n} 本" },
  "Library is private": { "zh-TW": "此書庫不公開" },
  "Linked": { "zh-TW": "已連結" },
  "Not linked": { "zh-TW": "未連結" },
  "Uploading...": { "zh-TW": "上傳中..." },
  "Upload failed": { "zh-TW": "上傳失敗" },
  "You can change your name once a day. The #number stays the same.": { "zh-TW": "名稱一天只能改一次,#數字不會變。" },
  "Shown on your profile so book friends can find you on Discord.": { "zh-TW": "顯示在你的檔案上,書友可以在 Discord 找到你。" },
  "JPG or PNG — we'll resize it for you.": { "zh-TW": "JPG 或 PNG,我們會自動幫你縮圖。" },
  "You can change this anytime in settings.": { "zh-TW": "日後可在設定隨時更改。" },
  "Name can't be empty.": { "zh-TW": "名稱不能空白。" },
  "No matches in your shelf.": { "zh-TW": "你的書架沒有相符的書。" },
  "Please choose an image file.": { "zh-TW": "請選擇圖片檔。" },
  "Image too large (max 8 MB).": { "zh-TW": "圖片太大(上限 8 MB)。" },
  "Couldn't process that image. Try another.": { "zh-TW": "這張圖處理失敗,換一張試試。" },
  "You can only change your name once a day. Try again in {h}h.": { "zh-TW": "名稱一天只能改一次,請 {h} 小時後再試。" },
  // placeholder
  "Your name": { "zh-TW": "你的名字" },
  "A line or two about what you read…": { "zh-TW": "簡單寫幾句你都讀些什麼…" },
  "Search your shelf…": { "zh-TW": "搜尋你的書架…" },
  "e.g. yourname or yourname#0000": { "zh-TW": "例如 yourname 或 yourname#0000" },
  // 信箱驗證關卡
  "Verify your email": { "zh-TW": "驗證你的信箱" },
  "We sent a verification link to your email.": { "zh-TW": "我們已寄出驗證連結至你的信箱。" },
  "We sent a verification link to:": { "zh-TW": "我們已寄出驗證連結至:" },
  "I've verified — continue": { "zh-TW": "我已驗證,繼續" },
  "Resend verification email": { "zh-TW": "重寄驗證信" },
  "Use a different account": { "zh-TW": "改用其他帳號" },
  "Not verified yet. Please click the link in your email.": { "zh-TW": "尚未驗證,請點擊信中的連結。" },
  "✓ Verification email resent. Check your inbox.": { "zh-TW": "✓ 驗證信已重寄,請查收信箱。" },
  "Checking...": { "zh-TW": "檢查中..." },
  // 導覽 / 側欄
  "My Shelf": { "zh-TW": "我的書架" }, "Explore": { "zh-TW": "探索" }, "Feed": { "zh-TW": "動態" },
  "104 books": { "zh-TW": "104 本書" },   // landing demo 頂欄
  "Status": { "zh-TW": "狀態" },
 
  "Year": { "zh-TW": "年份" }, "All Years": { "zh-TW": "所有年份" },
  "Genre": { "zh-TW": "類型" }, "All Genres": { "zh-TW": "所有類型" },
  "New Book": { "zh-TW": "新增書籍" },
  // 匯入中心
  "Web Page": { "zh-TW": "網頁匯入" },
  "Download sample CSV template": { "zh-TW": "下載範例 CSV 模板" },
  "Fetch": { "zh-TW": "抓取" },
  "Find books in pasted text": { "zh-TW": "從貼上的內容找書" },
  "Fetching page...": { "zh-TW": "抓取頁面中..." },
  "Looking up {i} / {n}...": { "zh-TW": "查書中 {i} / {n}..." },
  "No valid ISBNs found on that page.": { "zh-TW": "找不到有效的 ISBN。" },
  "Found {n} ISBNs → resolved {m} books. Review below.": { "zh-TW": "找到 {n} 組 ISBN → 解析出 {m} 本書,請在下方確認。" },
  "Please enter a valid http(s) URL.": { "zh-TW": "請輸入有效的 http(s) 網址。" },
  "Could not fetch that page — paste its content below instead.": { "zh-TW": "抓不到這個頁面——改把頁面內容複製貼到下方吧。" },
  "Web page import": { "zh-TW": "網頁匯入" },
  "Could not find a 'Title' column.": { "zh-TW": "找不到「Title / 書名」欄位。" },
  "Please upload a .csv or .txt file.": { "zh-TW": "請上傳 .csv 或 .txt 檔。" },
  "https:// page URL with ISBNs": { "zh-TW": "https:// 含 ISBN 的頁面網址" },
  "Paste page content / any text containing ISBNs": { "zh-TW": "貼上頁面內容/任何含 ISBN 的文字" },
  "Sign out": { "zh-TW": "登出" },
  // 篩選列
  "Sort by": { "zh-TW": "排序" },
  "Date Added ↓": { "zh-TW": "加入日期 ↓" }, "Date Added ↑": { "zh-TW": "加入日期 ↑" },
  "Status (reading → done)": { "zh-TW": "依閱讀狀態(正在讀 → 完成)" },
  "Title A → Z": { "zh-TW": "書名 A → Z" }, "Title Z → A": { "zh-TW": "書名 Z → A" },
  "Author A → Z": { "zh-TW": "作者 A → Z" }, "Date Finished ↓": { "zh-TW": "讀完日期 ↓" },
  "Progress ↓": { "zh-TW": "進度 ↓" }, "Pages ↓": { "zh-TW": "頁數 ↓" },
  "Progress ↓ (currently reading)": { "zh-TW": "進度 ↓(正在讀)" },
  "Format": { "zh-TW": "版本" }, "All Formats": { "zh-TW": "所有版本" },
  "Unspecified": { "zh-TW": "未指定" }, "Physical": { "zh-TW": "實體書" },
  "Ebook": { "zh-TW": "電子書" }, "Audiobook": { "zh-TW": "有聲書" }, "Borrowed": { "zh-TW": "借閱" },
  "Clear filters": { "zh-TW": "清除篩選" },
  "Rating ↓": { "zh-TW": "評分 ↓" }, "Popularity ↓": { "zh-TW": "熱度 ↓" }, "Recently Added": { "zh-TW": "最新加入" },
  "Search books...": { "zh-TW": "搜尋書籍..." }, "No books found.": { "zh-TW": "找不到書。" },
  // 截圖 / Toast
  "Drag to select the area you want as the cover": { "zh-TW": "拖曳選取要當封面的區域" },
  "Use this area": { "zh-TW": "使用此區域" }, "Re-select": { "zh-TW": "重選" },
  // 新增書籍 Modal
  "Add Book": { "zh-TW": "新增書籍" }, "Edit Book": { "zh-TW": "編輯書籍" },
  "Enter ISBN or book title...": { "zh-TW": "輸入 ISBN 或書名..." }, "Search": { "zh-TW": "搜尋" },
  "Searching...": { "zh-TW": "搜尋中..." }, "No results found. Fill in manually.": { "zh-TW": "找不到結果,請手動填寫。" },
  "Pick the right book:": { "zh-TW": "點選正確的那一本:" }, "Selected": { "zh-TW": "已選" },
  "Cover": { "zh-TW": "封面" }, "No Cover": { "zh-TW": "無封面" }, "Use this gradient": { "zh-TW": "使用這個漸層" },
  "Change Cover": { "zh-TW": "更換封面" }, "Re-fetch": { "zh-TW": "重新抓取" },
  "Gallery": { "zh-TW": "圖庫" }, "Upload": { "zh-TW": "上傳" }, "Link": { "zh-TW": "連結" }, "Screenshot": { "zh-TW": "截圖" },
  "click to browse": { "zh-TW": "點擊瀏覽" }, "or Ctrl+V to paste an image": { "zh-TW": "或按 Ctrl+V 貼上圖片" },
  "Paste an image URL...": { "zh-TW": "貼上圖片網址..." }, "Submit": { "zh-TW": "送出" },
  "Paste the image's URL (not the product page). Right-click a book's cover image, choose Copy image address, then paste it above.": { "zh-TW": "請貼「圖片本身」的網址,不是商品頁網址。在博客來、誠品等網站的書封圖片上按右鍵 →「複製圖片位址」,再貼到上方欄位即可。" },
  "Capture any area of your screen as a book cover.": { "zh-TW": "擷取螢幕任一區域當作書封。" },
  "Start Screen Capture": { "zh-TW": "開始截取螢幕" },
  "Remove cover": { "zh-TW": "移除封面" }, "Close": { "zh-TW": "關閉" },
  "Title *": { "zh-TW": "書名 *" }, "Book title": { "zh-TW": "書名" }, "Author *": { "zh-TW": "作者 *" }, "Author name": { "zh-TW": "作者名" },
  "e.g. Fantasy, Mystery": { "zh-TW": "例:奇幻、推理" }, "Total Pages": { "zh-TW": "總頁數" }, "e.g. 400": { "zh-TW": "例:400" },
  "Pages": { "zh-TW": "頁數" },
  "Want to Read": { "zh-TW": "想讀" }, "TBR": { "zh-TW": "待讀" }, "Now Reading": { "zh-TW": "正在閱讀" }, "Finished": { "zh-TW": "已讀完" }, "DNF": { "zh-TW": "棄讀" },
  "Current Page": { "zh-TW": "目前頁數" }, "e.g. 120": { "zh-TW": "例:120" },
  "Start Date": { "zh-TW": "開始日期" }, "Finish Date": { "zh-TW": "讀完日期" },
  "Notes": { "zh-TW": "筆記" }, "Your thoughts...": { "zh-TW": "你的想法..." },
  "Cancel": { "zh-TW": "取消" }, "Save Book": { "zh-TW": "儲存書籍" }, "Save": { "zh-TW": "儲存" },
  // Landing(未登入首頁)
  "Social reading, built on trust": { "zh-TW": "從你的書架開始的社群閱讀" },
  "Track your books, share reviews, and see how compatible another reader's taste is with yours — before you take their recommendations.": { "zh-TW": "建立自己的書架,用自己的標準評分;再讓書架與評分,帶你連結品味相近的讀者。" },
  "See how it works": { "zh-TW": "看看怎麼運作" },
  "How it works": { "zh-TW": "怎麼運作" },
  "The trust score": { "zh-TW": "閱讀相似度" },
  "One minute to set up. Free for readers.": { "zh-TW": "一分鐘完成設定,讀者免費使用。" },
  "Get started — free": { "zh-TW": "免費開始使用" },
  "Create a free account": { "zh-TW": "免費註冊帳號" },
  "Why Concento?": { "zh-TW": "為什麼選 Concento?" },
  "Reading compatibility": { "zh-TW": "閱讀相似度" },
  "A trust score between you and any reviewer — see how well their taste matches yours before following their picks.": { "zh-TW": "你和任何書評人之間都有一個相似度分數——先看品味合不合,再決定要不要參考他的書單。" },
  "Your shelf": { "zh-TW": "你的書架" },
  "Track what you've read, are reading, and want to read — with progress and ratings.": { "zh-TW": "記錄讀過、正在讀、想讀的每一本書,附進度與評分。" },
  "Discover reviewers": { "zh-TW": "探索書評人" },
  "Browse public shelves and follow curators whose taste you actually trust.": { "zh-TW": "瀏覽公開書架,追蹤品味跟你對頻的選書人。" },
  "Book clubs": { "zh-TW": "讀書會" },
  "Chapter-by-chapter discussions with spoiler protection, on every book.": { "zh-TW": "每本書都有分章節討論區,防爆雷設計,讀到哪聊到哪。" },
  "Know who to trust": { "zh-TW": "品味合不合,數字告訴你" },
  "Concento compares shared books, genres, and ratings to show a compatibility score with any reader — recommendations finally come with context.": { "zh-TW": "Concento 比對你們的共同書目、類型與評分,算出你跟任何讀者的閱讀相似度——推薦終於有了脈絡。" },
  "Start building your shelf today": { "zh-TW": "今天就開始建立你的書架" },
  // 頁尾 / 法律頁
  "Reading lists": { "zh-TW": "書單" }, "How similarity works": { "zh-TW": "相似度怎麼算" },
  "Privacy Policy": { "zh-TW": "隱私權政策" }, "Terms of Service": { "zh-TW": "服務條款" },
  "Privacy": { "zh-TW": "隱私權" }, "Terms": { "zh-TW": "條款" }, "Contact": { "zh-TW": "聯絡我們" },
  // 詳情 / 評論
  "About this book": { "zh-TW": "簡介" },
  "Read {n}%": { "zh-TW": "讀到 {n}%" }, "Read more": { "zh-TW": "顯示更多" }, "Show less": { "zh-TW": "收合" },
  "Source: Wikipedia (CC BY-SA)": { "zh-TW": "資料來源:維基百科(CC BY-SA)" },
  "Source: Google Books": { "zh-TW": "資料來源:Google 圖書" },
  "Reviews": { "zh-TW": "評論" }, "Book Club": { "zh-TW": "讀書會" },
  "Book Detail": { "zh-TW": "書籍詳情" }, "Progress": { "zh-TW": "進度" },
  "Update current page:": { "zh-TW": "更新目前頁數:" }, "Update": { "zh-TW": "更新" },
  "Update progress:": { "zh-TW": "更新進度:" }, "By page": { "zh-TW": "用頁數" }, "By %": { "zh-TW": "用 %" },
  "No page info": { "zh-TW": "尚無進度資料" },
  "{a} / {b} pages ({pct}%)": { "zh-TW": "{a} / {b} 頁({pct}%)" },
  "📖 Based on your progress: <strong>{pct}%</strong> read ({a} / {b} pages)": { "zh-TW": "📖 依你的進度:已讀 <strong>{pct}%</strong>({a} / {b} 頁)" },
  "📖 No page data — your progress will be shown as <strong>{pct}%</strong>": { "zh-TW": "📖 沒有頁數資料,進度會顯示為 <strong>{pct}%</strong>" },
  "/ {n} pages": { "zh-TW": "/ {n} 頁" },
  "Started: {d}": { "zh-TW": "開始:{d}" }, "Finished: {d}": { "zh-TW": "讀完:{d}" },
  "Delete this book?": { "zh-TW": "要刪除這本書嗎?" },
  "Delete this book? Its private notes will be deleted too.": { "zh-TW": "要刪除這本書嗎?這本書的私人筆記也會一起刪除。" },
  "Delete this book? Its private notes include a review you moved there. They will be deleted too and can't be recovered.": { "zh-TW": "要刪除這本書嗎?私人筆記裡有你搬進來的書評,會一起刪除,刪了救不回來。" },
  "This book was your favorite of the year on your public profile. It has been removed from there.": { "zh-TW": "這本書原本是你公開個人檔上的年度最愛,已經從那裡拿掉。" },
  "You already reviewed “{title}”:\n\n{text}\n\nReplace it with the new review?": { "zh-TW": "你之前評論過《{title}》:\n\n{text}\n\n要換成新的這則嗎?" },
  "Earlier note (saved separately)": { "zh-TW": "先前的筆記(另外保存的一份)" },
  "Delete your review?": { "zh-TW": "要刪除你的評論嗎?" },
  "Failed to delete": { "zh-TW": "刪除失敗" },
  "Are you sure you want to sign out?": { "zh-TW": "確定要登出嗎？" },
  "✓ Library is up to date. No duplicates or missing covers found.": { "zh-TW": "✓ 書庫已是最新,沒有重複的書或缺少的封面。" },
  "Edit": { "zh-TW": "編輯" }, "Delete": { "zh-TW": "刪除" }, "Add to My Shelf": { "zh-TW": "加入我的書架" },
  "Write a Review": { "zh-TW": "寫評論" }, "Your name or nickname": { "zh-TW": "你的名字或暱稱" },
  "Select rating": { "zh-TW": "選擇評分" }, "Share your thoughts... (optional)": { "zh-TW": "分享你的想法...(選填)" }, "Submit Review": { "zh-TW": "送出評論" },
  "You finished a book!": { "zh-TW": "讀完一本書了!" },
  "How was {title}?": { "zh-TW": "《{title}》讀起來如何?" },
  "Tap to rate": { "zh-TW": "點星星評分" }, "Please tap a star to rate": { "zh-TW": "請先點星星給個評分" },
  "Post review": { "zh-TW": "送出評分" }, "Maybe later": { "zh-TW": "稍後再說" },
  // 隱私
  "When your shelf is public, readers with similar taste can find you. You can change this anytime.": { "zh-TW": "書架公開時,口味相近的讀者才找得到你。隨時可以改。" },
  "Should your shelf be public?": { "zh-TW": "你的書架要公開嗎?" },
  "Public shelf": { "zh-TW": "公開" }, "Private shelf": { "zh-TW": "私密" },
  "Other readers can see your shelf (books, status, progress) and compare reading similarity with you. You'll also appear in Explore.": { "zh-TW": "其他讀者看得到你的書架(書、狀態、進度),可以跟你比閱讀相似度,你也會出現在「探索」裡。" },
  "Only you can see your shelf. You won't appear in Explore, and others can't compare reading similarity with you.": { "zh-TW": "只有你看得到自己的書架。你不會出現在「探索」裡,別人也沒辦法跟你比閱讀相似度。" },
  "Either way: the reviews, replies and discussion comments you write are public. Books you mark as hidden, and your ratings of them, are only visible to you. You can change this anytime in Settings.": { "zh-TW": "不管選哪個:你寫的書評、回覆和討論區留言都是公開的;你標成「隱藏」的書和你給它的評分,只有你看得到。之後隨時可以在設定裡改。" },
  // 隱藏書的評分與書評
  "This book is hidden. Your rating stays private.": { "zh-TW": "這本書是隱藏的,評分只有你看得到。" },
  "Want to write something? Use your private notes.": { "zh-TW": "想寫點什麼,可以寫在私人筆記。" },
  "This book was just hidden (maybe from another tab or device), so your review was not posted. Your text is still below. Copy it to your private notes if you want to keep it.": { "zh-TW": "這本書剛剛被設成隱藏(可能是你在別的分頁或裝置按的),所以書評沒有公開。你打的文字還在下面,想保留請複製到私人筆記。" },
  "Can't check your hidden books right now. Please reload and try again.": { "zh-TW": "現在讀不到你的隱藏書清單,請重新整理再試一次。" },
  "Save rating": { "zh-TW": "儲存評分" }, "Rating saved.": { "zh-TW": "評分已儲存。" },
  "Hide this book?": { "zh-TW": "要隱藏這本書嗎?" }, "Public reviews of hidden books": { "zh-TW": "隱藏的書還有公開書評" },
  "You've posted a public review of this book. If you hide it, your review moves to your private notes and is no longer public. Replies under it will no longer be shown.": { "zh-TW": "你替這本書寫過公開書評。隱藏之後,書評會移到你的私人筆記、不再公開,底下的回覆也不會再顯示。" },
  "Following your privacy settings, {n} older reading updates were removed from the activity feed. Your reviews are not affected.": { "zh-TW": "依照你的隱私設定,動態牆上 {n} 則舊的閱讀動態已經移除。書評不受影響。" },
  "Not sure yet whether this was saved. The connection is slow. Check again in a moment before retrying.": { "zh-TW": "還不確定有沒有存好,連線比較慢。請等一下再看,先不要重按。" },
  "This book is now hidden.": { "zh-TW": "這本書已經隱藏了。" },
  "This book is now hidden. Your review was moved to your private notes.": { "zh-TW": "這本書已經隱藏了,書評已移到你的私人筆記。" },
  "Your public rating ({pub}/5) was removed and saved to your shelf. Your shelf used to say {shelf}/5.": { "zh-TW": "這本書的公開評分({pub} 星)已移除,並存到你的書架。書架上原本是 {shelf} 星。" },
  "\"{title}\": your public rating ({pub}/5) was removed. Your shelf rating ({shelf}/5) is kept.": { "zh-TW": "「{title}」:公開評分({pub} 星)已移除,保留你書架上的 {shelf} 星。" },
  "Is this the same book?": { "zh-TW": "這是同一本書嗎?" },
  "You posted a public review under the title \"{old}\" ({n}/5). Is that this book, \"{title}\"? If yes, the review moves to this book's private notes and is no longer public.": { "zh-TW": "你用「{old}」這個書名寫過公開書評({n} 星)。它就是「{title}」這本書嗎?是的話,書評會移到這本書的私人筆記,不再公開。" },
  "You gave a public rating under the title \"{old}\" ({n}/5). Is that this book, \"{title}\"? If yes, the public rating is removed. Your shelf rating is kept.": { "zh-TW": "你用「{old}」這個書名打過公開評分({n} 星)。它就是「{title}」這本書嗎?是的話,公開評分會移除,你書架上的評分還在。" },
  "Yes, same book": { "zh-TW": "是,同一本" }, "No, a different book": { "zh-TW": "不是同一本" },
  "Move and hide": { "zh-TW": "移到筆記並隱藏" }, "Move to private notes": { "zh-TW": "移到私人筆記" }, "Not now": { "zh-TW": "先不要" },
  "Your public rating for this book was removed. It's still on your shelf.": { "zh-TW": "這本書的公開評分已移除,你書架上的評分還在。" },
  "Public ratings were removed from {n} hidden books. Your own ratings are kept.": { "zh-TW": "已移除 {n} 本隱藏書的公開評分,你自己的評分還在。" },
  "{n} of your hidden books still have a public review. To keep a review public, unhide that book.": { "zh-TW": "你有 {n} 本隱藏的書還留著公開書評。想保留公開書評,請把那本書取消隱藏。" },
  "This book is hidden on your shelf, but comments here are public.": { "zh-TW": "這本書在你的書架上是隱藏的,但這裡的留言是公開的。" },
  "Your private note for this book is full. Shorten it first, then hide the book.": { "zh-TW": "這本書的私人筆記放不下了,請先刪短一點再隱藏。" },
  "The private notes for these books are full. Shorten them first, then try again.": { "zh-TW": "這幾本書的私人筆記放不下了,請先刪短一點再試。" },
  "— My former public review ({n}/5) —": { "zh-TW": "— 原本的公開書評({n} 星)—" }, "— My former public review —": { "zh-TW": "— 原本的公開書評 —" },
  "More options": { "zh-TW": "更多選項" }, "Report": { "zh-TW": "檢舉" }, "Block this person": { "zh-TW": "封鎖這個人" }, "Block": { "zh-TW": "封鎖" }, "Unblock": { "zh-TW": "解除封鎖" },
  "You blocked this reader": { "zh-TW": "你已封鎖這個人" },
  "Their shelf, reviews, comments and activity are hidden from you.": { "zh-TW": "對方的書架、書評、留言和動態都不會出現在你的畫面。" },
  "Blocked readers": { "zh-TW": "封鎖名單" },
  "You haven't blocked anyone. To block someone, use the ⋯ menu on their shelf or next to something they wrote.": { "zh-TW": "目前沒有封鎖任何人。想封鎖某個人,可以從對方書架或留言旁邊的 ⋯ 選單操作。" },
  "Block {name}?": { "zh-TW": "封鎖 {name}?" }, "Once blocked:": { "zh-TW": "封鎖後:" },
  "You won't see their reviews, comments or activity anymore.": { "zh-TW": "你不會再看到對方的書評、留言和動態。" },
  "While signed in, they can't see your shelf, follow you, or reply to your reviews.": { "zh-TW": "對方登入時看不到你的書架、不能追蹤你、不能回覆你的書評。" },
  "They can still see your public reviews and comments, and a public shelf can still be viewed by anyone who is signed out.": { "zh-TW": "對方仍看得到你公開的書評和留言;書架如果是公開的,對方登出後也還看得到。" },
  "They won't be notified. You can unblock them anytime in Settings.": { "zh-TW": "對方不會收到通知。你可以隨時在設定裡解除。" },
  "Can't block right now — please try again later.": { "zh-TW": "目前無法封鎖,請稍後再試。" },
  "Can't unblock right now — please try again later.": { "zh-TW": "目前無法解除封鎖,請稍後再試。" },
  "This reply can't be posted right now.": { "zh-TW": "目前無法送出這則回覆。" },
  "You're reporting": { "zh-TW": "你要檢舉的是" },
  "{name}'s review": { "zh-TW": "{name} 的書評" }, "{name}'s reply": { "zh-TW": "{name} 的回覆" }, "{name}'s comment": { "zh-TW": "{name} 的討論留言" }, "{name}'s profile": { "zh-TW": "{name} 的個人檔案" },
  "What's wrong with it?": { "zh-TW": "有什麼問題?" },
  "Spam or advertising": { "zh-TW": "垃圾訊息或廣告" }, "Harassment or personal attack": { "zh-TW": "騷擾或人身攻擊" }, "Hate or discrimination": { "zh-TW": "仇恨或歧視" },
  "Sexual or inappropriate content": { "zh-TW": "色情或不當內容" }, "Shares someone's personal information": { "zh-TW": "公開他人個資" }, "Copyright infringement": { "zh-TW": "侵害著作權" }, "Something else": { "zh-TW": "其他" },
  "Anything else we should know? (optional)": { "zh-TW": "補充說明(選填)" }, "Send report": { "zh-TW": "送出檢舉" },
  "Got it — we'll take care of it.": { "zh-TW": "已收到,我們會處理。" },
  "Got it — we'll take care of it. This is now hidden from your view.": { "zh-TW": "已收到,我們會處理。這則內容已經從你的畫面收起。" },
  "You already reported this. We'll take care of it.": { "zh-TW": "你已經檢舉過了,我們會處理。" },
  "You've sent several reports already. Please come back later.": { "zh-TW": "你已經送出好幾則檢舉了,請稍後再來。" },
  "Also block this person": { "zh-TW": "同時封鎖這個人" }, "Done": { "zh-TW": "完成" },
  "Confirm": { "zh-TW": "確定" }, "Couldn't save — please try again.": { "zh-TW": "沒存成功,請再試一次。" },
  "Make my library public": { "zh-TW": "公開我的書庫" },
  "Your shelf is public": { "zh-TW": "你的書架目前是公開的" },
  "Heads up — your shelf is public by default, so readers with similar taste can discover you and you can find each other's books. You can make it private anytime in Settings.": { "zh-TW": "提醒你——你的書架預設為公開,這樣口味相近的讀者才能發現你、彼此找到好書。隨時可到設定改為私密。" },
  "Got it": { "zh-TW": "知道了" },
  "Make it private in Settings": { "zh-TW": "想改私密?到設定關閉公開" },
  "Visible": { "zh-TW": "公開可見" }, "Hidden": { "zh-TW": "已隱藏" },
  "Others can see this book — click to hide": { "zh-TW": "別人看得到這本書,點一下隱藏" },
  "Hidden from others — click to show": { "zh-TW": "別人看不到這本書,點一下公開" },
  "When on, others can browse the books you've read / are reading / want to read, with status and progress. When off, your \"finished\" and \"now reading\" updates are removed from the activity feed; your reviews stay public.": { "zh-TW": "開啟後,別人可以瀏覽你讀過/在讀/想讀的書,以及狀態與進度。關閉後,你「讀完」和「正在讀」的動態會從動態牆移除;書評仍然公開。" },
  "Show \"Now Reading\"": { "zh-TW": "顯示「正在閱讀」" },
  "Highlight what you're currently reading on your public library (requires public library). Off and locked while your library is private.": { "zh-TW": "在你的公開書庫醒目顯示目前正在讀的書(需先公開書庫)。書庫私密時會自動關閉並鎖住。" },
  "Your public ratings/reviews are always public regardless of this setting — they only disappear if you delete them.": { "zh-TW": "你的公開評分/評論一律公開,不受此設定影響——刪除才會消失。" },
  // 匯入
  "Importing...": { "zh-TW": "匯入中..." }, "Import Books": { "zh-TW": "匯入書籍" },
  "Found {n} books ready to import.": { "zh-TW": "找到 {n} 本書可匯入。" },
  "Found {n} duplicate books. Remove them?": { "zh-TW": "找到 {n} 本重複的書,要移除嗎?" },
  "Found {n} duplicate book. Remove them?": { "zh-TW": "找到 {n} 本重複的書,要移除嗎?" },
  "Drag & drop your CSV file here": { "zh-TW": "拖曳你的 CSV 檔到這裡" },
  "or click to browse": { "zh-TW": "或點擊瀏覽" },
  "Click to change file": { "zh-TW": "點擊更換檔案" }, "Importing {i} / {total}...": { "zh-TW": "匯入中 {i} / {total}..." },
  "Done! ✓ {ok} imported": { "zh-TW": "完成!✓ 已匯入 {ok} 本" }, ", {n} skipped": { "zh-TW": ",跳過 {n} 本" }, ", ✗ {n} failed": { "zh-TW": ",✗ 失敗 {n} 本" },
  "Done": { "zh-TW": "完成" }, 
  "Import isn't finished — covers haven't been updated yet. Leaving now will remove the books you just imported. Exit anyway?": { "zh-TW": "匯入還沒完成——封面尚未更新。現在離開會清除你剛匯入的書。確定要跳出嗎?" },
  "Cancelling import — removing {n} books...": { "zh-TW": "取消匯入中——正在移除 {n} 本書..." },
  "Import cancelled. {n} books removed.": { "zh-TW": "已取消匯入,移除了 {n} 本書。" },
  "Updating covers (keep this page open)": { "zh-TW": "更新封面中(請勿關閉此頁面)" },
  "✓ Finished updating covers!": { "zh-TW": "✓ 封面更新完成!" },
  // 閱讀相容度
  "Reading compatibility with {name}": { "zh-TW": "與 {name} 的閱讀相似度" },
  "Confidence": { "zh-TW": "信心" }, "High": { "zh-TW": "高" }, "Medium": { "zh-TW": "中" },
  "Low — for reference only": { "zh-TW": "低 — 僅供參考" },
  "You both read niche": { "zh-TW": "你們都讀過冷門的" },
  "{n} books in common": { "zh-TW": "共同讀過 {n} 本" },
  "No overlap yet — taste match is based on genres only": { "zh-TW": "尚無共同書 — 相似度僅依類型推估" },
  "Rating agreement": { "zh-TW": "評分一致度" }, "over {n} co-rated": { "zh-TW": "(共 {n} 本都評過)" },
  "You both rated highly": { "zh-TW": "你們都給高分" }, "Taste clash": { "zh-TW": "品味分歧" },
  "them": { "zh-TW": "他" }, "you": { "zh-TW": "你" },
  "You": { "zh-TW": "我的評分" }, "Average": { "zh-TW": "平均" },
  // 書評人探索
  "Curators": { "zh-TW": "書評人" }, "Books": { "zh-TW": "書籍" },
  "Search curators...": { "zh-TW": "搜尋書評人…" },
  "No curators found": { "zh-TW": "找不到符合的書評人" }, "New reader": { "zh-TW": "新讀者" },
  "Load more": { "zh-TW": "載入更多" },
  // 登入
  "Find readers who read like you": { "zh-TW": "找到跟你閱讀同頻的人" },
  "Continue with Google": { "zh-TW": "使用 Google 繼續" }, "or continue with email": { "zh-TW": "或使用 Email 繼續" },
  "Sign In": { "zh-TW": "登入" }, "Create Account": { "zh-TW": "建立帳號" },
  "Username (e.g. Lena the lit omnivore)": { "zh-TW": "使用者名稱(例:文學雜食者 Lena)" }, "Email address": { "zh-TW": "Email 地址" },
  "Password": { "zh-TW": "密碼" }, "Confirm password": { "zh-TW": "確認密碼" }, "Forgot password?": { "zh-TW": "忘記密碼?" },
  // 動態字串(JS 用 t() 取)
  "Loading...": { "zh-TW": "載入中..." }, "{n} books": { "zh-TW": "{n} 本書" }, "{n} book": { "zh-TW": "{n} 本書" },
  "No reviews yet": { "zh-TW": "尚無評論" }, "No reviews yet — be the first!": { "zh-TW": "還沒有評論——當第一個!" },
  "{n} reviews": { "zh-TW": "{n} 則評論" }, "{n} review": { "zh-TW": "{n} 則評論" },
  "Your review": { "zh-TW": "你的評論" },
  "Compare your reviews": { "zh-TW": "比對你們的評論" },
  "Shared books with {name}": { "zh-TW": "和 {name} 的共同書" },
  "You": { "zh-TW": "你" }, "Not rated": { "zh-TW": "未評分" },
  "Rated only — no written review": { "zh-TW": "只給了分,沒寫評論" },
  "Hasn't reviewed this book": { "zh-TW": "還沒評論這本書" },
  "No shared books": { "zh-TW": "沒有共同書" },
  "Differ": { "zh-TW": "分歧" }, "Agree": { "zh-TW": "一致" },
  "Press back again to leave": { "zh-TW": "再按一次返回鍵即離開" },
  "Feedback": { "zh-TW": "意見回饋" },
  "What's New": { "zh-TW": "更新日誌" },
  "Recent updates to Concento.": { "zh-TW": "Concento 最近的更新。" },
  "Spotted a bug or have an idea? Tell us — we read every message.": { "zh-TW": "發現 bug 或有點子?跟我們說——每則我們都會看。" },
  "Send": { "zh-TW": "送出" },
  "Type your feedback…": { "zh-TW": "寫下你的意見…" },
  "Email (optional, if you want a reply)": { "zh-TW": "信箱(選填,想收到回覆再填)" },
  "Please write a bit more.": { "zh-TW": "再多寫一點吧。" },
  "Sending…": { "zh-TW": "送出中…" },
  "Thanks! Got it. 🙏": { "zh-TW": "收到了,謝謝!🙏" },
  "Failed to send — please try again.": { "zh-TW": "送出失敗,請再試一次。" },
  "Please wait {s}s before sending again.": { "zh-TW": "請等 {s} 秒再送出。" },
  "Thanks for all the feedback! Please come back later.": { "zh-TW": "感謝你的多則回饋!想再送請晚點再來。" },
  "No ratings yet": { "zh-TW": "尚無評分" }, "No books in the shared library yet": { "zh-TW": "共享書庫還沒有書" },
  "Failed to load": { "zh-TW": "載入失敗" }, "Already on your shelf": { "zh-TW": "已在你的書架" },
  "Notes are too long (max {n} characters).": { "zh-TW": "筆記太長了(上限 {n} 字)。" },
  "Failed": { "zh-TW": "失敗" }, "Failed to save": { "zh-TW": "儲存失敗" },
  "Follow": { "zh-TW": "追蹤" }, "Following": { "zh-TW": "已追蹤" },
  "Back to Explore": { "zh-TW": "回探索" },
  "All": { "zh-TW": "全部" },
  "No activity yet": { "zh-TW": "還沒有動態" }, "No activity from people you follow yet": { "zh-TW": "你追蹤的人還沒有動態" },
  "{name} reviewed {book}": { "zh-TW": "{name} 評論了《{book}》" },
  "{name} is now reading {book}": { "zh-TW": "{name} 正在讀《{book}》" },
  "{name} finished {book}": { "zh-TW": "{name} 讀完了《{book}》" },
  "Reply": { "zh-TW": "回覆" }, "Write a reply...": { "zh-TW": "寫回覆..." }, "Send": { "zh-TW": "送出" },
  "No replies yet": { "zh-TW": "還沒有回覆" },
  "Book Club Discussion": { "zh-TW": "讀書會討論" }, "Join the discussion...": { "zh-TW": "加入討論..." },
  "Be the first to start the discussion!": { "zh-TW": "搶第一個開始討論吧!" },
  "Chapter (e.g. 1-3 or 4-8)": { "zh-TW": "請填寫章節(範例:1-3或4-8)" }, "I've read up to:": { "zh-TW": "我讀到:" },
  "{n} comments": { "zh-TW": "{n}則討論" },
  "Please agree to the Terms of Use and Privacy Policy to continue.": { "zh-TW": "請先勾選同意使用者規範與隱私權政策。" },
  "— not started —": { "zh-TW": "— 還沒開始 —" }, "Whole book": { "zh-TW": "全書" },
  "Whole book (general)": { "zh-TW": "全書討論(未分章)" },
  "may contain spoilers — click to open": { "zh-TW": "可能含爆雷,點開查看" },
  "Adding...": { "zh-TW": "加入中..." }, "Added to shelf": { "zh-TW": "已加入書架" }, "Failed to add": { "zh-TW": "加入失敗" },
  "Submitting...": { "zh-TW": "送出中..." }, "Saving...": { "zh-TW": "儲存中..." },
  "Please sign in first.": { "zh-TW": "請先登入。" }, "Cannot locate this book in the catalog.": { "zh-TW": "找不到這本書的書庫資料。" },
  "{name}'s library is private": { "zh-TW": "{name} 的書庫未公開" },
  "This user has no public library": { "zh-TW": "這位使用者沒有公開書庫" },
  "{name}'s library ({n} books)": { "zh-TW": "{name} 的書庫({n} 本)" },
  "This shelf is empty": { "zh-TW": "這個書架是空的" }, "Cannot load this shelf": { "zh-TW": "無法載入此書架" },
  "Could not load — they may have made it private": { "zh-TW": "對方可能未公開書架" },
  "Title is required.": { "zh-TW": "請填書名。" }, "Please select a star rating.": { "zh-TW": "請選擇星等評分。" },
  "Please enter your name or nickname.": { "zh-TW": "請輸入你的名字或暱稱。" },
  "Didn't like it": { "zh-TW": "不喜歡" }, "It was ok": { "zh-TW": "普通" }, "Liked it": { "zh-TW": "喜歡" },
  "Really liked it": { "zh-TW": "很喜歡" }, "Amazing!": { "zh-TW": "超讚!" },
};

// 含 HTML 標籤的整塊內容(無法用純文字翻)
const HTML_DICT = {
  "agree-terms": {
    "zh-TW": `我已閱讀並同意本站的 <a href="terms.html" target="_blank">使用者規範</a> 與 <a href="privacy.html" target="_blank">隱私權政策</a>。`
  },
  // 介紹頁(ld-*)的中文寫在 index.html,這裡只放英文
  "ld-headline": {
    "en": `Find readers who <em>read like you</em>`
  },
  "ld-compat-demo": {
    "en": `<div class="cp-head"><span class="cp-title">Reading compatibility with Alex</span></div><div class="cp-facts"><div class="cp-row">${icon("library")}<span>12 books in common — Circe, Project Hail Mary, Klara and the Sun…</span></div><div class="cp-row">${icon("target")}<span>Rating agreement: <b>86%</b> (9 co-rated)</span></div><div class="cp-row">${icon("flame")}<span>You both read niche: <b>Piranesi</b></span></div></div>`
  },
  "ld-index": {
    "en": `<h2 class="ld-section-title">Tools and guides</h2>
    <div class="ld-index-grid">
      <div class="ld-index-col">
        <h3>Tools</h3>
        <p>Use your Goodreads export. The file stays in your browser.</p>
        <ul>
          <li><a href="/en/tools/tbr-picker/">TBR picker</a></li>
        </ul>
      </div>
      <div class="ld-index-col">
        <h3>Guides</h3>
        <p>How the score is calculated, and how to bring your books over.</p>
        <ul>
          <li><a href="/en/guide/compatibility/">How the compatibility score works</a></li>
          <li><a href="/en/guide/goodreads-export/">Exporting from Goodreads</a></li>
        </ul>
      </div>
      <div class="ld-index-col">
        <h3>In Chinese</h3>
        <p>Award winners and series in order, matched to their Taiwan editions.</p>
        <ul>
          <li><a href="/lists/" hreflang="zh-Hant">Award reading lists</a></li>
          <li><a href="/series/" hreflang="zh-Hant">Series in order</a></li>
        </ul>
      </div>
    </div>`
  },
  "ld-footer": {
    "en": `<a href="/en/tools/tbr-picker/">TBR picker</a><span>·</span>
      <a href="/en/guide/goodreads-export/">Goodreads export</a><span>·</span>
      <a href="/en/guide/compatibility/">How compatibility works</a><span>·</span>
      <a href="privacy.html" target="_blank">Privacy Policy</a><span>·</span>
      <a href="terms.html" target="_blank">Terms of Service</a><span>·</span>
      <a href="mailto:contact@concento.io">Contact</a>`
  },
  "cover-upload-browse": {
    "zh-TW": `拖放圖片到此,或 <label for="coverFileInput" class="upload-browse">點擊瀏覽</label>`
  },
  "cover-screenshot-note": {
    "zh-TW": `瀏覽器會詢問要分享哪個視窗/畫面。<br/>截取後,拖曳框選你要當封面的區域。`
  },
  "import-steps-gr": {
    "zh-TW": `<li>Goodreads → <strong>My Books</strong> → <strong>Import and export</strong></li><li>點 <strong>Export Library</strong>,下載 CSV 檔</li><li>在下方上傳 <code>.csv</code> 檔</li>`
  },
  "import-steps-notion": {
    "zh-TW": `<li>在 Notion 打開書籍資料庫 → <strong>⋯</strong> → <strong>Export</strong> → 格式選 <strong>CSV</strong></li><li>在下方上傳 <code>.csv</code> 檔</li>`
  },
  "import-steps-generic": {
    "zh-TW": `<li>任何逗號或 Tab 分隔的 CSV / TXT,至少要有 <code>Title / 書名</code> 欄位</li><li>選填欄位:作者、狀態、總頁數、類型、讀完日期、評分、Shelves…(中英欄名都認得)</li><li>用 Excel 整理的話,先另存成 <strong>CSV</strong>(不直接支援 .xls)</li>`
  },
  "import-steps-web": {
    "zh-TW": `<li>貼上任何<strong>公開</strong>書單頁面的網址(書店清單、願望清單…),頁面要含 <strong>ISBN</strong></li><li>頁面要登入才看得到?<strong>直接複製頁面內容</strong>(Ctrl+A、Ctrl+C)貼到下方文字框即可</li><li>每組 ISBN 都會驗證,並自動查書名/作者/封面——匯入前可先確認</li>`
  },
  "import-cols": {
    "zh-TW": `${icon("triangle-alert")} 你的資料庫必須包含這些欄位:<br/><code>Title</code>、<code>Author</code>、<code>Status</code>、<code>Total Pages</code>、<code>Current Page</code>、<code>Genre</code>、<code>Date Finished</code>`
  },
  "mark-done": { "zh-TW": "已完成" },
  "privacy-title": { "zh-TW": "隱私設定" },
  "import-upload": {
    "zh-TW": `拖曳你的 CSV 檔到這裡<br/><span>或點擊瀏覽</span>`
  },
};

// 開站用哪個語言:網址 ?lang=(要記住)> 存過的選擇 > 中文(不看瀏覽器語言,也不寫入,
// 否則「View in English」提示下次就不見了)
function initLang() {
  const url = new URL(location.href), asked = url.searchParams.get("lang");
  if (LANGS.includes(asked)) {
    url.searchParams.delete("lang");   // 留著的話,切換語言後重新整理又會被拉回來
    try { history.replaceState(history.state, "", url); } catch (_) {}
    return setLang(asked);
  }
  const saved = localStorage.getItem("lang");
  setLang(LANGS.includes(saved) ? saved : "zh-TW", false);
}

// 取翻譯;vars 可帶 {n}、{name} 等變數
function t(en, vars) {
  let s = (currentLang !== "en" && DICT[en] && DICT[en][currentLang]) ? DICT[en][currentLang] : en;
  if (vars) for (const k in vars) s = s.split("{" + k + "}").join(vars[k]);
  return s;
}

// 常見類型英文→中文「顯示」對照(資料底層仍存英文;不在表內的冷門/自創類型原樣顯示)
const GENRE_DICT = {
  "Fantasy": "奇幻", "Mystery": "推理", "Thriller": "驚悚", "Romance": "愛情",
  "Literary Fiction": "文學小說", "Historical Fiction": "歷史小說", "Historic": "歷史",
  "History": "歷史", "Sci-Fi": "科幻", "Science Fiction": "科幻", "Horror": "恐怖",
  "Myth": "神話", "Mythology": "神話", "Memoir": "回憶錄", "Biography": "傳記",
  "Self Growth": "自我成長", "Self-Help": "自我成長", "Anthropology": "人類學",
  "Philosophy": "哲學", "Poetry": "詩集", "Non-Fiction": "非虛構", "Nonfiction": "非虛構",
  "Fiction": "小說", "Classics": "經典", "Young Adult": "青少年", "Contemporary": "當代",
  "Graphic Novel": "圖像小說", "Dystopian": "反烏托邦", "Crime": "犯罪",
  "Business": "商業", "Psychology": "心理學",
};
function genreLabel(g) {
  if (!g) return "";
  if (currentLang === "en") return g;
  const k = g.trim();
  return GENRE_DICT[k] || g;
}

// ── 類型下拉(常用選項可用選的 + 保留自訂輸入)──
// value 一律存英文 key,genreLabel 負責顯示成當前語言,側欄 #genreFilter 也靠 key 維持一致
const COMMON_GENRES = ["Fiction","Literary Fiction","Fantasy","Sci-Fi","Mystery","Thriller",
  "Romance","Horror","Historical Fiction","History","Non-Fiction","Memoir","Biography",
  "Self-Help","Philosophy","Psychology","Poetry","Classics","Young Adult","Graphic Novel",
  "Crime","Dystopian","Business"];
function buildGenreSelect() {
  const sel = document.getElementById("bookGenreSelect");
  if (!sel) return;
  const keep = sel.value;
  const ph     = currentLang === "en" ? "Select genre…" : "選擇類型…";
  const custom = currentLang === "en" ? "Custom…"       : "自訂…";
  sel.innerHTML = `<option value="">${ph}</option>`
    + COMMON_GENRES.map(g => `<option value="${escHtml(g)}">${escHtml(genreLabel(g))}</option>`).join("")
    + `<option value="__custom">${custom}</option>`;
  sel.value = keep;
}
// 依 #bookGenre 的實際值,把下拉與自訂框調到對的狀態(fillForm / 編輯 / 重置都用)
function syncGenreSelect(genre) {
  const sel = document.getElementById("bookGenreSelect");
  const inp = document.getElementById("bookGenre");
  if (!sel || !inp) return;
  const g = (genre || "").trim();
  if (g && COMMON_GENRES.includes(g)) { sel.value = g;          inp.style.display = "none"; }
  else if (g)                         { sel.value = "__custom"; inp.style.display = "";     }
  else                                { sel.value = "";         inp.style.display = "none"; }
}
(function wireGenreSelect() {
  const sel = document.getElementById("bookGenreSelect");
  const inp = document.getElementById("bookGenre");
  if (!sel || !inp) return;
  buildGenreSelect();
  sel.addEventListener("change", () => {
    if (sel.value === "__custom") { inp.style.display = ""; inp.value = ""; inp.focus(); }
    else { inp.value = sel.value; inp.style.display = "none"; }   // #bookGenre 永遠是存檔來源
  });
})();

// 翻譯靜態 DOM(葉節點文字 + placeholder),跳過動態書格與使用者資料
function translateStatic(lang) {
  // 含 HTML 標籤的整塊內容:字典沒有這個語言 = 原始碼就是這個語言,用原文
  document.querySelectorAll("[data-i18n-html]").forEach(el => {
    const key = el.dataset.i18nHtml;
    if (!el.dataset.i18nOrig) el.dataset.i18nOrig = el.innerHTML;
    el.innerHTML = (HTML_DICT[key] && HTML_DICT[key][lang]) || el.dataset.i18nOrig;
  });
  document.querySelectorAll("button, label, span, option, li, h1, h2, h3, p, div, a, summary").forEach(el => {
    if (el.children.length) return;
    if (el.closest("[data-i18n-html], [data-user-text], #bookGrid, #exploreGrid, #reviewsList, #galleryGrid, #previewTable, #importLog, .filter-chips, #yearFilter, #genreFilter, #formatSelect")) return;
    const key = el.dataset.i18nKey || el.textContent.trim();
    if (!key || (!DICT[key] && !el.dataset.i18nKey)) return;
    el.dataset.i18nKey = key;
    el.textContent = (lang !== "en" && DICT[key] && DICT[key][lang]) ? DICT[key][lang] : key;
  });
  document.querySelectorAll("input[placeholder], textarea[placeholder]").forEach(el => {
    const key = el.dataset.i18nPh || el.getAttribute("placeholder");
    if (!key || (!DICT[key] && !el.dataset.i18nPh)) return;
    el.dataset.i18nPh = key;
    el.setAttribute("placeholder", (lang !== "en" && DICT[key] && DICT[key][lang]) ? DICT[key][lang] : key);
  });
  // aria-label / title(圖示按鈕的唸法與提示)。key 記在 data-;若 JS 事後改過值就以新值重新認 key
  ["aria-label", "title"].forEach(attr => {
    const slot = attr === "title" ? "i18nTitle" : "i18nAria";
    document.querySelectorAll(`[${attr}]`).forEach(el => {
      if (el.closest("#bookGrid, #exploreGrid, #previewTable")) return;
      const cur = el.getAttribute(attr);
      let key = el.dataset[slot];
      if (!key || (cur !== key && cur !== (DICT[key] && DICT[key]["zh-TW"]))) key = cur;
      if (!DICT[key]) return;
      el.dataset[slot] = key;
      el.setAttribute(attr, (lang !== "en" && DICT[key][lang]) ? DICT[key][lang] : key);
    });
  });
}

// 首頁標題與描述:中文 = index.html 原文
const metaDesc = document.querySelector('meta[name="description"]');
const PAGE_META = {
  "zh-TW": { title: document.title, desc: metaDesc.content },
  "en": { title: "Concento — Track your books and compare reading taste",
          desc: "Track your books, compare reading compatibility, and find readers whose taste matches yours. Free, in English and Traditional Chinese." },
};

// remember = 這是使用者自己選的 → 存起來,並收掉「View in English」提示
function setLang(lang, remember = true) {
  currentLang = lang;
  const root = document.documentElement;
  if (remember) { localStorage.setItem("lang", lang); root.classList.remove("hint-en"); }
  root.lang = lang === "zh-TW" ? "zh-TW" : "en";
  document.title = PAGE_META[lang].title;
  metaDesc.content = PAGE_META[lang].desc;
  translateStatic(lang);
  root.classList.remove("wait-lang");
  const btn = document.getElementById("langToggle");
  if (btn) btn.textContent = lang === "en" ? "中" : "EN";
  const ldBtn = document.getElementById("ldLangBtn");   // 真連結(爬蟲、關 JS、開新分頁都能用);一般點擊就地切換
  ldBtn.textContent = lang === "en" ? "中文" : "English";
  ldBtn.href = lang === "en" ? "/?lang=zh-TW" : "/en/";
  ldBtn.lang = ldBtn.hreflang = lang === "en" ? "zh-Hant" : "en";
  // 重新渲染含動態文字的可見區塊
  try {
    if (window.__fbSetPlaceholders) window.__fbSetPlaceholders();   // 回饋框 placeholder 跟著語言
    if (window.__safetyRelang) window.__safetyRelang();             // 封鎖 / 檢舉視窗裡帶名字的句子
    const openBook = detailMode === "shelf" && detailModal.classList.contains("open") && allBooks.find(b => b.id === currentDetailId);
    if (openBook) {   // 詳情頁開著 → 進度文字跟著語言
      document.getElementById("detailProgressText").textContent = progressText(openBook);
      document.getElementById("reviewReadInfo").innerHTML = readInfoIcon(openBook);
    }
    buildGenreSelect();   // 類型下拉選項跟著語言重標(保留當前選擇)
    if (allBooks.length) { rebuildSidebarFilters(); rebuildFormatFilter(); }
    if (currentView === "explore" && viewingPublicUid && lastPublicShelf) renderPublicShelfView();
    else if (currentView === "explore" && !viewingPublicUid) renderExplore();
    else renderGrid();
  } catch (e) {}
}

document.getElementById("langToggle").addEventListener("click", () =>
  setLang(currentLang === "en" ? "zh-TW" : "en"));
document.getElementById("ldLangBtn").addEventListener("click", e => {
  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  setLang(currentLang === "en" ? "zh-TW" : "en");
});
// ?. = 剛部署時,快取裡的舊 index.html 可能配到新 app.js(舊頁沒有這顆),不能讓整支程式停在這裡
document.getElementById("ldKeepZh")?.addEventListener("click", () => setLang("zh-TW"));

initLang();
window.__appReady = true;   // 給 index.html <head> 那段看:app.js 有跑起來,收起來的介紹頁由這裡負責解除

// ══════════════════════════════════════════
//  PHASE B-4a — 追蹤系統(單向)
// ══════════════════════════════════════════
async function isFollowing(targetUid) {
  if (!currentUser) return false;
  try {
    const snap = await db.collection("users").doc(currentUser.uid).collection("following").doc(targetUid).get();
    return snap.exists;
  } catch (e) { return false; }
}

async function toggleFollow(targetUid) {
  const meRef   = db.collection("users").doc(currentUser.uid).collection("following").doc(targetUid);
  const themRef = db.collection("users").doc(targetUid).collection("followers").doc(currentUser.uid);
  const profRef = db.collection("users").doc(targetUid);
  const inc = d => profRef.update({ followerCount: firebase.firestore.FieldValue.increment(d) }).catch(() => {});
  const snap = await meRef.get();
  if (snap.exists) {
    // 對方可能已經把我移出粉絲名單(封鎖過我)→ 那時已經扣過數,不能再扣一次
    const counted = await themRef.get().then(s => s.exists, () => false);
    await meRef.delete();
    await themRef.delete().catch(() => {});
    if (counted) inc(-1);   // 取消追蹤 → 對方 followerCount −1(窄規則允許;種子底數之上即時遞減)
    return false;
  }
  const ts = firebase.firestore.FieldValue.serverTimestamp();
  await meRef.set({ createdAt: ts });
  const listed = await themRef.set({ createdAt: ts, displayName: currentUser.displayName || "", tag: myTag(), photoURL: myPhoto() }).then(() => true, () => false);
  if (listed) inc(1);      // 有進到對方粉絲名單才 +1,名單與數字才對得起來
  return true;
}

function paintFollowBtn(following) {
  const btn = document.getElementById("publicFollowBtn");
  btn.classList.toggle("following", following);
  btn.textContent = following ? t("Following") : t("Follow");
}

// 進入某人公開書架時設定追蹤鈕(本人/未登入則隱藏)
async function setupFollowButton(uid) {
  const btn = document.getElementById("publicFollowBtn");
  if (!currentUser || uid === currentUser.uid || isMuted(uid)) { btn.style.display = "none"; return; }
  btn.style.display = "";
  btn.dataset.target = uid;
  paintFollowBtn(await isFollowing(uid));
}

document.getElementById("publicFollowBtn").addEventListener("click", async () => {
  const btn = document.getElementById("publicFollowBtn");
  const target = btn.dataset.target;
  if (!target || !currentUser) return;
  btn.disabled = true;
  try {
    const nowFollowing = await toggleFollow(target);
    paintFollowBtn(nowFollowing);
    if (nowFollowing && window.cstat) cstat.track("follow");
  } catch (e) { alert(t("Failed") + ": " + e.message); }
  btn.disabled = false;
});

// ══════════════════════════════════════════
//  PHASE B-4b — 動態牆(全站事件流)
// ══════════════════════════════════════════
let feedCache = [];
let feedCoverCache = {};   // bookKey -> 封面網址(""=查過但沒有,避免重複讀)

// 一筆公開動態的內容
function activityData(type, book, extra) {
  return {
    uid:         currentUser.uid,
    displayName: currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "Reader"),
    tag:         myTag(),
    photoURL:    myPhoto(),
    type,
    bookKey:   (book && book.key)   || "",
    bookTitle: (book && book.title) || "",
    bookCover: (book && book.cover) || "",
    rating: (extra && extra.rating) || null,
    text:   (extra && extra.text)   || "",
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
  };
}
// 寫一筆公開動態事件(書評的動態不走這裡,跟書評同一筆交易寫,見 applyReviewToCatalog)
async function logActivity(type, book, extra) {
  if (!currentUser) return;
  if (book && (book.hidden || isHiddenKey(book.key))) return;   // 隱藏的書不留公開動態
  try { await db.collection("activity").add(activityData(type, book, extra)); }
  catch (e) { console.warn("logActivity:", e); }
}

// 依自己現在的隱私設定,哪幾類動態不該留著(書評一律保留)
function ownActivityToDrop() {
  if (myProfile.shelfPublic == null) return [];   // 沒有這欄 = 他沒選過,不替他刪(畫面上本來就不顯示);等他存過設定再照他選的
  if (!myProfile.shelfPublic) return ["finished", "now_reading"];
  return myProfile.showReading === false ? ["now_reading"] : [];
}
// 刪掉自己不該再公開的舊動態。文件任何人都讀得到,只在畫面上藏起來不夠,要由本人的瀏覽器刪。
// 這台裝置用同一組設定清過就不重跑(force = 剛按了存檔,一定跑);失敗不記「清過了」,下次登入會再試。
async function pruneOwnActivity(uid, force) {
  if (!currentUser || currentUser.uid !== uid) return;
  const drop = ownActivityToDrop();
  const mark = "feedPrune:" + uid, sig = drop.join(",") || "none";
  try {
    if (!force && localStorage.getItem(mark) === sig) return;
    localStorage.removeItem(mark);
  } catch (_) {}
  try {
    if (drop.length) {
      const docs = (await ownActivityDocs(uid)).filter(d => drop.includes(d.data().type));
      await dropActivity(uid, docs);
      if (docs.length && !force) showNote(t("Following your privacy settings, {n} older reading updates were removed from the activity feed. Your reviews are not affected.", { n: docs.length }));   // 按存檔那次不必,設定頁已經講了
    }
    // 等待期間又改了設定 → 不記,交給後面那一次
    if (currentUser && currentUser.uid === uid && (ownActivityToDrop().join(",") || "none") === sig) {
      try { localStorage.setItem(mark, sig); } catch (_) {}
    }
  } catch (e) { console.warn("pruneOwnActivity:", e.code || e); }
}

// 動態牆的第二層:書架已私密、但還沒重新登入過(舊動態還在)的人,這裡先不顯示。
let feedOwnerPrefs = new Map();   // uid -> { pub, reading };null = 讀失敗(先不顯示,重開動態牆再試)
function feedOwnerPref(uid) {
  if (currentUser && uid === currentUser.uid && myProfile.displayName)   // 自己的以手上最新的為準
    return { pub: !!myProfile.shelfPublic, reading: myProfile.showReading !== false };
  return feedOwnerPrefs.get(uid);
}
function isShelfActivity(a) { return a.type === "finished" || a.type === "now_reading"; }
async function loadFeedOwnerPrefs(items) {
  const need = [...new Set(items.filter(a => isShelfActivity(a) && feedOwnerPref(a.uid) === undefined).map(a => a.uid))];
  for (let i = 0; i < need.length; i += 40) {   // 一輪最多同時讀 40 個;動態牆只載 80 則,最多兩輪
    await Promise.all(need.slice(i, i + 40).map(async uid => {
      try {
        const s = await db.collection("users").doc(uid).get();
        const d = s.exists ? s.data() : {};
        feedOwnerPrefs.set(uid, { pub: !!d.shelfPublic, reading: d.showReading !== false });
      } catch (e) { feedOwnerPrefs.set(uid, null); }
    }));
  }
}
function feedAllowed(a) {
  if (!isShelfActivity(a)) return true;
  const p = feedOwnerPref(a.uid);
  return !!p && p.pub && (a.type !== "now_reading" || p.reading);
}

async function loadFeed() {
  const list = document.getElementById("feedList");
  list.innerHTML = `<div class="loading">${t("Loading...")}</div>`;
  feedOwnerPrefs.forEach((v, uid) => { if (!v) feedOwnerPrefs.delete(uid); });
  try {
    const snap = await db.collection("activity").orderBy("createdAt", "desc").limit(80).get();
    feedCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderFeed();
  } catch (e) {
    list.innerHTML = `<div class="feed-empty">${t("Failed to load")}: ${escHtml(e.message)}</div>`;
  }
}

async function getFollowingSet() {
  if (!currentUser) return new Set();
  try {
    const snap = await db.collection("users").doc(currentUser.uid).collection("following").get();
    return new Set(snap.docs.map(d => d.id));
  } catch (e) { return new Set(); }
}

let feedPaintSeq = 0;
async function renderFeed() {
  const list = document.getElementById("feedList");
  const seq = ++feedPaintSeq;   // 等資料時又重畫過(例如剛封鎖了誰)→ 舊的那次不要蓋上去
  // 封鎖的人不顯示;我檢舉過的書評,在動態牆上的同一則也收起
  let items = feedCache.filter(a => !isGone(a.uid, a.type === "review" ? reviewPath(a.bookKey, a.uid) : ""));
  if (feedSubtab === "following") {
    const set = await getFollowingSet();
    if (currentUser) set.add(currentUser.uid);   // 動態牆也含自己
    items = items.filter(a => set.has(a.uid));
    if (seq !== feedPaintSeq) return;
  }
  await loadFeedOwnerPrefs(items);
  if (seq !== feedPaintSeq) return;
  items = items.filter(feedAllowed);
  if (!items.length) {
    list.innerHTML = `<div class="feed-empty">${t(feedSubtab === "following" ? "No activity from people you follow yet" : "No activity yet")}</div>`;
    return;
  }
  // 舊事件沒存 bookCover → 從 catalog 補查封面(只讀不寫、結果快取、一輪最多 30 本)
  const missingKeys = [...new Set(
    items.filter(a => !a.bookCover && a.bookKey && feedCoverCache[a.bookKey] === undefined)
         .map(a => a.bookKey)
  )].slice(0, 30);
  if (missingKeys.length) {
    await Promise.all(missingKeys.map(async k => {
      try {
        const s = await db.collection("catalog").doc(k).get();
        feedCoverCache[k] = (s.exists && s.data().cover) || "";
      } catch (e) { feedCoverCache[k] = ""; }
    }));
    if (seq !== feedPaintSeq) return;
  }
  list.innerHTML = items.map(a => {
    const initials = (a.displayName || "?").slice(0, 2).toUpperCase();
    const avatar = a.photoURL
      ? `<div class="feed-avatar" data-uid="${escHtml(a.uid)}"><img src="${escHtml(a.photoURL)}" alt=""></div>`
      : `<div class="feed-avatar" data-uid="${escHtml(a.uid)}">${escHtml(initials)}</div>`;
    const nameHtml = `<span class="feed-name" data-uid="${escHtml(a.uid)}">${escHtml(nameTag(a.displayName, a.tag))}</span>`;
    const bookHtml = `<span class="feed-book" data-key="${escHtml(a.bookKey)}">${escHtml(a.bookTitle || "")}</span>`;
    let line;
    if (a.type === "review")        line = t("{name} reviewed {book}", { name: nameHtml, book: bookHtml }) + (a.rating ? ` <span style="color:var(--gold)">${starsHTML(a.rating)}</span>` : "");
    else if (a.type === "now_reading") line = t("{name} is now reading {book}", { name: nameHtml, book: bookHtml });
    else if (a.type === "finished")    line = t("{name} finished {book}", { name: nameHtml, book: bookHtml });
    else line = `${nameHtml} · ${bookHtml}`;
    const date  = a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().toLocaleDateString() : "";
    const coverUrl = a.bookCover || feedCoverCache[a.bookKey] || "";
    const cover = coverUrl ? `<img class="feed-cover" data-key="${escHtml(a.bookKey)}" ${coverAttrs(coverUrl)} alt="" referrerpolicy="no-referrer" onerror="if(window.__coverFallback(this))return; if(window.__retryProxy(this))return; this.style.display='none'">` : "";
    return `<div class="feed-item">
      ${avatar}
      <div class="feed-body">
        <div class="feed-text">${line}</div>
        ${a.text ? `<div class="feed-review-text">${escHtml(a.text)}</div>` : ""}
        <div class="feed-meta">${date}</div>
      </div>
      ${cover}
    </div>`;
  }).join("");

  list.querySelectorAll(".feed-name, .feed-avatar").forEach(el => el.addEventListener("click", () => {
    if (el.dataset.uid) loadPublicShelf(el.dataset.uid);
  }));
  list.querySelectorAll(".feed-book, .feed-cover").forEach(el => el.addEventListener("click", async () => {
    const key = el.dataset.key;
    if (!key) return;
    try { const snap = await db.collection("catalog").doc(key).get(); if (snap.exists) openCatalogDetail({ key, ...snap.data() }); } catch (e) {}
  }));
}

document.querySelectorAll(".feed-subtab").forEach(btn => btn.addEventListener("click", () => {
  feedSubtab = btn.dataset.feed;
  document.querySelectorAll(".feed-subtab").forEach(b => b.classList.toggle("active", b === btn));
  renderFeed();
}));

// ══════════════════════════════════════════
//  PHASE B-4c — 評論回覆
// ══════════════════════════════════════════
function myDisplayName() {
  return currentUser ? (currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "Reader")) : "Reader";
}

async function expandReplies(reviewUid, container) {
  if (!container || container.dataset.expanded === "1") return;
  container.dataset.expanded = "1";
  container.insertAdjacentHTML("beforeend",
    `<div class="replies-list" id="replies-${reviewUid}"><div class="replies-empty">${t("Loading...")}</div></div>` +
    (currentUser ? `<div class="reply-input-row">
        <input type="text" class="reply-input" placeholder="${escHtml(t("Write a reply..."))}" maxlength="300">
        <button class="reply-send">${escHtml(t("Send"))}</button>
      </div>` : ""));
  await renderReplies(reviewUid);
  const sendBtn = container.querySelector(".reply-send");
  const input   = container.querySelector(".reply-input");
  async function send() {
    const text = input.value.trim();
    if (!text) return;
    sendBtn.disabled = true;
    try {
      await db.collection("catalog").doc(currentCatalogKey()).collection("reviews").doc(reviewUid).collection("replies").add({
        uid: currentUser.uid, displayName: myDisplayName(), tag: myTag(), photoURL: myPhoto(),
        text, createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      input.value = "";
      await renderReplies(reviewUid);
    } catch (e) {
      // 被這則書評的作者封鎖時規則會拒絕;只說送不出去,不透露原因
      alert(e.code === "permission-denied" ? t("This reply can't be posted right now.") : t("Failed") + ": " + e.message);
    }
    sendBtn.disabled = false;
  }
  if (sendBtn) sendBtn.addEventListener("click", send);
  if (input)   input.addEventListener("keydown", e => { if (e.key === "Enter") send(); });
}

async function renderReplies(reviewUid) {
  const el = document.getElementById("replies-" + reviewUid);
  if (!el) return;
  const repCol = db.collection("catalog").doc(currentCatalogKey()).collection("reviews").doc(reviewUid).collection("replies");
  let docs;
  try { docs = (await repCol.orderBy("createdAt", "asc").get()).docs; }
  catch (e) { el.innerHTML = `<div class="replies-empty">${t("Failed to load")}</div>`; return; }
  docs = docs.filter(d => !isGone(d.data().uid, repCol.path + "/" + d.id));
  if (!docs.length) { el.innerHTML = `<div class="replies-empty">${t("No replies yet")}</div>`; return; }
  el.innerHTML = docs.map(d => {
    const r = d.data();
    const date = r.createdAt && r.createdAt.toDate ? r.createdAt.toDate().toLocaleDateString() : "";
    const mine = currentUser && r.uid === currentUser.uid;
    return `<div class="reply-item">
      <span class="reply-name clickable" data-uid="${escHtml(r.uid)}">${escHtml(nameTag(r.displayName, r.tag))}</span>
      <span class="reply-text">${escHtml(r.text)}</span>
      <span class="reply-date">${date}</span>
      ${mine ? `<button class="reply-del" data-id="${d.id}" title="${t("Delete")}" aria-label="${t("Delete")}">${icon("trash-2")}</button>` : ""}
      ${moreBtnHtml("reply", { uid: r.uid, displayName: r.displayName, tag: r.tag, path: repCol.path + "/" + d.id, excerpt: r.text })}
    </div>`;
  }).join("");
  el.querySelectorAll(".reply-del").forEach(b => b.addEventListener("click", async () => {
    try { await repCol.doc(b.dataset.id).delete(); await renderReplies(reviewUid); } catch (e) {}
  }));
  el.querySelectorAll(".reply-name.clickable").forEach(n => n.addEventListener("click", () => {
    if (n.dataset.uid) { detailModal.classList.remove("open"); loadPublicShelf(n.dataset.uid); }
  }));
}

// ══════════════════════════════════════════
//  PHASE B-4d — 讀書會討論
// ══════════════════════════════════════════
// 章節排序鍵:從標籤抓第一個數字 → 有數字依數字(第1-5章→1);空標籤=全書放最前;
// 沒數字的(結局/後記)沉到最後 = 最會爆雷的尾段。讓「自由標籤」也能排出前→後。
function discSectionOrder(label) {
  if (!label) return -Infinity;
  const m = String(label).match(/\d+/);
  return m ? parseInt(m[0]) : Infinity;
}

let discSections    = [];      // [{label, posts, order}] 已排序
let discReadUpToIdx = 0;       // 讀者目前讀到第幾段(含)展開,之後摺疊
let discCurrentKey  = null;
let discPosts       = [];      // 這本書全部留言(未過濾)→ 封鎖 / 檢舉後就地重畫用

async function loadDiscussion(catalogKey) {
  const list = document.getElementById("discussionList");
  const progRow = document.getElementById("discProgressRow");
  if (!list) return;
  if (!catalogKey) { list.innerHTML = ""; if (progRow) progRow.style.display = "none"; return; }
  if (catalogKey !== discCurrentKey) { discReadUpToIdx = 0; discCurrentKey = catalogKey; }  // 換書重置進度
  list.innerHTML = `<div class="discussion-empty">${t("Loading...")}</div>`;
  try { discPosts = (await db.collection("catalog").doc(catalogKey).collection("discussion").orderBy("createdAt", "asc").get()).docs.map(d => ({ id: d.id, ...d.data() })); }
  catch (e) { discPosts = []; list.innerHTML = `<div class="discussion-empty">${t("Failed to load")}</div>`; if (progRow) progRow.style.display = "none"; return; }
  paintDiscussion(catalogKey);
}

function discPath(catalogKey, id) { return `catalog/${catalogKey}/discussion/${id}`; }

// 用 discPosts 畫出討論區。keepProgress:就地重畫(少了幾則)時,讀者的進度照章節對回去,不能照順位 → 免得後面的章節被打開而爆雷
function paintDiscussion(catalogKey, keepProgress) {
  const list = document.getElementById("discussionList");
  const progRow = document.getElementById("discProgressRow");
  const readUpTo = keepProgress ? discSections[discReadUpToIdx] : null;
  const docs = discPosts.filter(m => !isGone(m.uid, discPath(catalogKey, m.id)));   // 封鎖的人 / 我檢舉過的不進分組、章節建議與則數

  // 既有標籤 → datalist 建議(降低填法不一)
  const labelsUsed = [...new Set(docs.map(m => (m.section || "").trim()).filter(Boolean))]
                       .sort((a, b) => discSectionOrder(a) - discSectionOrder(b));
  const dl = document.getElementById("discSectionOptions");
  if (dl) dl.innerHTML = labelsUsed.map(l => `<option value="${escHtml(l)}">`).join("");

  if (!docs.length) {
    list.innerHTML = `<div class="discussion-empty">${t("Be the first to start the discussion!")}</div>`;
    if (progRow) progRow.style.display = "none";
    return;
  }

  // 依章節標籤分組
  const groups = new Map();
  docs.forEach(m => {
    const label = (m.section || "").trim();
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(m);
  });
  discSections = [...groups.entries()]
    .map(([label, posts]) => ({ label, posts, order: discSectionOrder(label) }))
    .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  if (readUpTo) {
    const same = discSections.findIndex(s => s.label === readUpTo.label);
    discReadUpToIdx = same >= 0 ? same : discSections.filter(s => s.order <= readUpTo.order).length - 1;
  }

  // 進度下拉(只有多於一段才需要)
  if (progRow) {
    if (discSections.length > 1) {
      progRow.style.display = "";
      const sel = document.getElementById("discussionProgress");
      sel.innerHTML = `<option value="-1">${t("— not started —")}</option>` +
        discSections.map((s, i) => `<option value="${i}">${escHtml(s.label || t("Whole book"))}</option>`).join("");
      if (discReadUpToIdx >= discSections.length) discReadUpToIdx = 0;
      sel.value = String(discReadUpToIdx);
      sel.onchange = () => { discReadUpToIdx = parseInt(sel.value); renderDiscussionGroups(catalogKey); };
    } else {
      progRow.style.display = "none";
      discReadUpToIdx = 0;
    }
  }
  renderDiscussionGroups(catalogKey);
}

function discItemHtml(m, catalogKey) {
  const initials = (m.displayName || "?").slice(0, 2).toUpperCase();
  const date = m.createdAt && m.createdAt.toDate ? m.createdAt.toDate().toLocaleDateString() : "";
  const mine = currentUser && m.uid === currentUser.uid;
  const avatar = m.photoURL
    ? `<div class="disc-avatar" data-uid="${escHtml(m.uid)}"><img src="${escHtml(m.photoURL)}" alt=""></div>`
    : `<div class="disc-avatar" data-uid="${escHtml(m.uid)}">${escHtml(initials)}</div>`;
  return `<div class="disc-item">
    ${avatar}
    <div class="disc-body">
      <div class="disc-head"><span class="disc-name clickable" data-uid="${escHtml(m.uid)}">${escHtml(nameTag(m.displayName, m.tag))}</span><span class="disc-date">${date}</span>${mine ? `<button class="disc-del" data-id="${m.id}" title="${t("Delete")}" aria-label="${t("Delete")}">${icon("trash-2")}</button>` : ""}${moreBtnHtml("discussion", { uid: m.uid, displayName: m.displayName, tag: m.tag, path: discPath(catalogKey, m.id), excerpt: m.text })}</div>
      <div class="disc-text">${escHtml(m.text)}</div>
    </div>
  </div>`;
}

function renderDiscussionGroups(catalogKey) {
  const list = document.getElementById("discussionList");
  if (!list) return;
  list.innerHTML = discSections.map((s, i) => {
    const open   = i <= discReadUpToIdx;     // 後段預設摺疊
    const header = `${s.label || t("Whole book (general)")} · ${t("{n} comments", { n: s.posts.length })}`;
    const warn   = open ? "" : `<span class="disc-spoiler-warn">${icon("triangle-alert")}${t("may contain spoilers — click to open")}</span>`;
    const body   = s.posts.map(m => discItemHtml(m, catalogKey)).join("");
    return `<div class="disc-group ${open ? "open" : ""}" data-idx="${i}">
      <div class="disc-group-head"><span class="disc-group-toggle">${icon("chevron-right")}</span><span class="disc-group-label">${escHtml(header)}</span>${warn}</div>
      <div class="disc-group-body">${body}</div>
    </div>`;
  }).join("");
  // 點標頭摺疊/展開(覆寫預設)
  list.querySelectorAll(".disc-group-head").forEach(h => h.addEventListener("click", () => {
    const g = h.closest(".disc-group");
    g.classList.toggle("open");
    const w = h.querySelector(".disc-spoiler-warn");
    if (w && g.classList.contains("open")) w.remove();
  }));
  list.querySelectorAll(".disc-del").forEach(b => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    try { await db.collection("catalog").doc(catalogKey).collection("discussion").doc(b.dataset.id).delete(); loadDiscussion(catalogKey); } catch (e) {}
  }));
  list.querySelectorAll(".disc-name.clickable, .disc-avatar").forEach(n => n.addEventListener("click", (e) => {
    e.stopPropagation();
    if (n.dataset.uid) { detailModal.classList.remove("open"); loadPublicShelf(n.dataset.uid); }
  }));
}

async function sendDiscussion() {
  if (!currentUser) { alert(t("Please sign in first.")); return; }
  const input   = document.getElementById("discussionInput");
  const secInput = document.getElementById("discussionSection");
  const text    = input.value.trim();
  const section = (secInput?.value || "").trim();
  const key     = currentCatalogKey();
  if (!text || !key) return;
  const btn = document.getElementById("discussionSend");
  btn.disabled = true;
  try {
    await db.collection("catalog").doc(key).collection("discussion").add({
      uid: currentUser.uid, displayName: myDisplayName(), tag: myTag(), photoURL: myPhoto(),
      text, section, createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    input.value = "";   // 保留 section,方便連續發同章節
    await loadDiscussion(key);
  } catch (e) { alert(t("Failed") + ": " + e.message); }
  btn.disabled = false;
}
document.getElementById("discussionSend").addEventListener("click", sendDiscussion);
document.getElementById("discussionInput").addEventListener("keydown", e => { if (e.key === "Enter") sendDiscussion(); });

// ══════════════════════════════════════════
//  安全 — 新帳號選公開 / 私密、封鎖、檢舉
// ══════════════════════════════════════════
function resetSafetyState() {
  myProfile = {};
  blkMap = new Map();
  rptPaths = new Set();
  lastReviews = [];
  discPosts = [];
  shownProfile = null;
  hidAsk = null;
  ["visModal", "blkModal", "rptModal", "hidRevModal", "publicProfileModal", "moreMenu", "detailModal", "addModal", "finishReviewModal", "profileModal"].forEach(id => document.getElementById(id).classList.remove("open"));
  document.querySelectorAll("#detailModal .detail-notes").forEach(el => { el.textContent = ""; });   // 私人筆記不留在畫面上
}
async function loadSafetyState(uid) {
  blkMap = new Map();
  rptPaths = new Set(rptRead(uid));
  try {
    const snap = await db.collection("users").doc(uid).collection("blocked").get();
    if (!currentUser || currentUser.uid !== uid) return;
    snap.docs.forEach(d => blkMap.set(d.id, { ...d.data(), uid: d.id }));
  } catch (e) { console.warn("blocked list:", e.code || e); }   // 讀不到(規則還沒發布 / 斷線)→ 當空名單,頁面照常
  if (blkMap.size) repaintPeopleContent();
}

// ── 過濾:所有顯示別人內容的地方都走這幾支 ──
function isMuted(uid) { return !!uid && blkMap.has(uid); }
function isGone(uid, path) { return isMuted(uid) || rptPaths.has(path); }
function reviewPath(catalogKey, uid) { return `catalog/${catalogKey}/reviews/${uid}`; }

// 名單有變 → 把正在看的畫面就地重畫。uid 有給:那個人的書架 / 檔案開著時也一起重載
function repaintPeopleContent(uid) {
  if (peopleList.length) renderPeople();
  if (currentView === "feed") renderFeed();
  if (detailModal.classList.contains("open") && currentCatalogKey()) {
    repaintReviews();
    if (discPosts.length && discCurrentKey === currentCatalogKey()) paintDiscussion(discCurrentKey, true);
  }
  if (document.getElementById("privacyModal").classList.contains("open")) renderBlkList();
  if (viewingPublicUid && (viewingPublicUid === uid || (!uid && isMuted(viewingPublicUid)))) loadPublicShelf(viewingPublicUid);
  if (shownProfile && document.getElementById("publicProfileModal").classList.contains("open")) openPublicProfile(shownProfile);
}
// 重畫評論,但展開中的回覆與打到一半的字要留著
function repaintReviews() {
  const boxes = () => [...document.querySelectorAll("#reviewsList .review-replies")];
  const opened = boxes().filter(c => c.dataset.expanded === "1")
    .map(c => ({ rev: c.dataset.rev, draft: (c.querySelector(".reply-input") || {}).value || "" }));
  renderReviews(lastReviews);
  opened.forEach(o => {
    const c = boxes().find(x => x.dataset.rev === o.rev);
    if (!c) return;
    c.querySelector(".review-reply-toggle").style.display = "none";
    expandReplies(o.rev, c);
    const input = c.querySelector(".reply-input");
    if (input) input.value = o.draft;
  });
}

// ── 小視窗共用:開 / 關、焦點還原、點背景與 Esc 關閉 ──
let sheetOpener = null;
function openSheet(id, focusEl) {
  sheetOpener = sheetOpener || document.activeElement;
  document.getElementById(id).classList.add("open");
  if (focusEl) focusEl.focus();
}
function closeSheet(id) {
  document.getElementById(id).classList.remove("open");
  const el = sheetOpener; sheetOpener = null;
  if (el && el.isConnected && el.focus) el.focus();
}
["blkModal", "rptModal", "hidRevModal"].forEach(id => {   // data-busy = 正在寫入,先不給關
  const m = document.getElementById(id);
  trapTab(m);
  m.addEventListener("click", e => { if (e.target === m && !m.dataset.busy) closeSheet(id); });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && m.classList.contains("open")) { e.stopImmediatePropagation(); if (!m.dataset.busy) closeSheet(id); }
  }, true);
});

// ── ⋯ 選單(檢舉 / 封鎖)──
// 每顆 ⋯ 把對象寫在 data-*;沒登入、或是自己的內容 → 不出現
function moreBtnHtml(kind, o) {
  if (!currentUser || !o.uid || o.uid === currentUser.uid) return "";
  const label = escHtml(t("More options"));
  return `<button type="button" class="more-btn" data-more="${kind}" data-uid="${escHtml(o.uid)}" data-name="${escHtml(o.displayName || "Reader")}" data-tag="${escHtml(o.tag || "")}" data-path="${escHtml(o.path)}" data-excerpt="${escHtml(String(o.excerpt || "").slice(0, 200))}" title="${label}" aria-label="${label}" aria-haspopup="menu">${icon("ellipsis")}</button>`;
}
// 書架頁首 / 個人檔案彈窗那兩顆是固定的,換人看時改寫對象
function paintMoreBtn(btn, p) {
  const show = !!(currentUser && p && p.uid && p.uid !== currentUser.uid);
  btn.style.display = show ? "" : "none";
  if (!show) return;
  Object.assign(btn.dataset, { more: "profile", uid: p.uid, name: p.displayName || "Reader", tag: p.tag || "", path: "users/" + p.uid, excerpt: String(p.bio || "").slice(0, 200) });
}
(function setupMoreMenu() {
  const menu = document.getElementById("moreMenu");
  const rpt = document.getElementById("moreReport"), mute = document.getElementById("moreMute");
  let from = null;
  const close = back => {
    if (!menu.classList.contains("open")) return;
    menu.classList.remove("open");
    if (back && from && from.isConnected) from.focus();
  };
  function open(btn) {
    from = btn;
    setIconLabel(rpt, "triangle-alert", "Report");
    setIconLabel(mute, "circle-slash", isMuted(btn.dataset.uid) ? "Unblock" : "Block this person");
    menu.classList.add("open");
    const b = btn.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(b.right - w, innerWidth - w - 8)) + "px";
    menu.style.top  = (b.bottom + 4 + h > innerHeight - 8 ? Math.max(8, b.top - h - 4) : b.bottom + 4) + "px";
    rpt.focus();
  }
  const target = () => ({ kind: from.dataset.more, uid: from.dataset.uid, displayName: from.dataset.name, tag: from.dataset.tag, path: from.dataset.path, excerpt: from.dataset.excerpt });
  rpt.addEventListener("click", () => { const o = target(); close(true); openReport(o); });
  mute.addEventListener("click", () => { const o = target(); close(true); isMuted(o.uid) ? unmute(o.uid) : openBlkConfirm(o); });
  document.addEventListener("click", e => {
    const btn = e.target.closest && e.target.closest("[data-more]");
    if (btn) { e.stopPropagation(); menu.classList.contains("open") && from === btn ? close(true) : open(btn); }
    else if (!menu.contains(e.target)) close(false);
  }, true);
  document.addEventListener("keydown", e => {
    if (!menu.classList.contains("open")) return;
    if (e.key === "Escape") { e.stopImmediatePropagation(); close(true); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); (document.activeElement === rpt ? mute : rpt).focus(); }
    else if (e.key === "Tab") close(true);
  }, true);
  window.addEventListener("resize", () => close(false));
  document.addEventListener("scroll", () => close(false), true);
})();

// ── 封鎖 ──
let shownProfile = null;   // 個人檔案彈窗現在顯示誰
let blkTarget = null;
function mutedPanelHtml(uid) {
  return `<div class="mut-panel">
    <p class="mut-title">${escHtml(t("You blocked this reader"))}</p>
    <p class="mut-desc">${escHtml(t("Their shelf, reviews, comments and activity are hidden from you."))}</p>
    <button type="button" class="btn-light mut-undo" data-uid="${escHtml(uid)}">${escHtml(t("Unblock"))}</button>
  </div>`;
}
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest(".mut-undo");
  if (b) unmute(b.dataset.uid, b);
});
function renderBlkList() {
  const box = document.getElementById("blkList");
  box.innerHTML = blkMap.size
    ? [...blkMap.values()].map(p => `<div class="blk-row"><span class="blk-name" data-user-text>${escHtml(nameTag(p.displayName, p.tag))}</span><button type="button" class="btn-light mut-undo" data-uid="${escHtml(p.uid)}">${escHtml(t("Unblock"))}</button></div>`).join("")
    : `<p class="privacy-desc">${escHtml(t("You haven't blocked anyone. To block someone, use the ⋯ menu on their shelf or next to something they wrote."))}</p>`;
}
function openBlkConfirm(p) {
  if (!currentUser || !p.uid || p.uid === currentUser.uid) return;
  blkTarget = p;
  paintBlkTitle();
  document.getElementById("blkStatus").textContent = "";
  openSheet("blkModal", document.getElementById("blkCancel"));
}
function paintBlkTitle() {
  if (blkTarget) document.getElementById("blkTitle").textContent = t("Block {name}?", { name: nameTag(blkTarget.displayName, blkTarget.tag) });
}
// 名單與「移出我的粉絲、粉絲數 −1」放同一筆交易:寫不進去就整個不動,不會只做一半
async function muteUser(p) {
  const me = db.collection("users").doc(currentUser.uid);
  const folRef = me.collection("followers").doc(p.uid);
  const photo = String(p.photoURL || "");
  const rec = {
    displayName: String(p.displayName || "Reader").slice(0, 80),
    tag:         String(p.tag || "").slice(0, 8),
    photoURL:    photo.length <= 500 ? photo : "",   // 自訂頭像是整張圖的字串,規則不收
  };
  await db.runTransaction(async tx => {
    const fol = await tx.get(folRef), mine = await tx.get(me);
    tx.set(me.collection("blocked").doc(p.uid), { ...rec, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
    if (fol.exists) {
      tx.delete(folRef);
      tx.update(me, { followerCount: Math.max(0, ((mine.data() || {}).followerCount || 0) - 1) });
    }
  });
  blkMap.set(p.uid, { ...rec, uid: p.uid });
  try { if (await isFollowing(p.uid)) await toggleFollow(p.uid); }   // 只在真的有追蹤時呼叫,免得變成追蹤
  catch (e) { console.warn("unfollow after block:", e); }
}
async function unmute(uid, btn) {
  if (!currentUser) return;
  if (btn) btn.disabled = true;
  try {
    await db.collection("users").doc(currentUser.uid).collection("blocked").doc(uid).delete();
    blkMap.delete(uid);
    repaintPeopleContent(uid);
  } catch (e) {
    console.warn("unblock:", e);
    if (btn) btn.disabled = false;
    alert(t("Can't unblock right now — please try again later."));
  }
}
(function setupBlkConfirm() {
  const ok = document.getElementById("blkOk"), status = document.getElementById("blkStatus");
  document.getElementById("blkCancel").addEventListener("click", () => closeSheet("blkModal"));
  ok.addEventListener("click", async () => {
    if (!blkTarget || !currentUser) return;
    const p = blkTarget;
    ok.disabled = true; status.className = "fb-status"; status.textContent = "";
    try {
      await muteUser(p);
      closeSheet("blkModal");
      repaintPeopleContent(p.uid);
    } catch (e) {
      console.warn("block:", e);
      status.textContent = t("Can't block right now — please try again later."); status.classList.add("err");
    }
    ok.disabled = false;
  });
})();

// ── 檢舉:寫進 feedback(本機常駐程式會推到站長手機,只看得到 text → 重點都放 text)──
const RPT_REASONS = { spam: "垃圾訊息或廣告", harassment: "騷擾或人身攻擊", hate: "仇恨或歧視", sexual: "色情或不當內容", privacy: "公開他人個資", copyright: "侵害著作權", other: "其他" };
const RPT_TYPES   = { review: "書評", reply: "回覆", discussion: "討論留言", profile: "個人檔案" };
const RPT_WHAT    = { review: "{name}'s review", reply: "{name}'s reply", discussion: "{name}'s comment", profile: "{name}'s profile" };
const RPT_MAX_PER_SESSION = 5;
let rptTarget = null;
function rptRead(uid) { try { const a = JSON.parse(localStorage.getItem("rpt_" + uid) || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function rptCount() { try { return parseInt(sessionStorage.getItem("rptSent")) || 0; } catch (e) { return 0; } }
function rptRemember(path) {
  rptPaths.add(path);
  try {
    localStorage.setItem("rpt_" + currentUser.uid, JSON.stringify([...rptPaths].slice(-500)));
    sessionStorage.setItem("rptSent", String(rptCount() + 1));
  } catch (e) {}
}
function paintRptWho() {
  if (!rptTarget) return;
  document.getElementById("rptWho").textContent = t(RPT_WHAT[rptTarget.kind], { name: nameTag(rptTarget.displayName, rptTarget.tag) });
}
function showRptDone(msgKey) {
  document.getElementById("rptForm").style.display = "none";
  document.getElementById("rptDone").style.display = "";
  const msg = document.getElementById("rptDoneMsg");
  msg.dataset.i18nKey = msgKey; msg.textContent = t(msgKey);
  document.getElementById("rptAlsoMute").style.display = isMuted(rptTarget.uid) ? "none" : "";
}
function openReport(o) {
  if (!currentUser || !o.uid || o.uid === currentUser.uid) return;
  rptTarget = o;
  document.querySelectorAll('input[name="rptReason"]').forEach(r => { r.checked = false; });
  document.getElementById("rptNote").value = "";
  document.getElementById("rptSend").disabled = true;
  document.getElementById("rptStatus").textContent = "";
  paintRptWho();
  const quote = document.getElementById("rptQuote");
  quote.textContent = o.excerpt || ""; quote.style.display = o.excerpt && o.kind !== "profile" ? "" : "none";
  document.getElementById("rptForm").style.display = "";
  document.getElementById("rptDone").style.display = "none";
  if (rptPaths.has(o.path)) showRptDone("You already reported this. We'll take care of it.");
  openSheet("rptModal", document.getElementById("rptClose"));
}
(function setupReport() {
  const send = document.getElementById("rptSend"), status = document.getElementById("rptStatus");
  const fail = msg => { status.className = "fb-status err"; status.textContent = msg; };
  document.querySelectorAll('input[name="rptReason"]').forEach(r => r.addEventListener("change", () => { send.disabled = false; }));
  document.getElementById("rptClose").addEventListener("click", () => closeSheet("rptModal"));
  document.getElementById("rptDoneBtn").addEventListener("click", () => closeSheet("rptModal"));
  document.getElementById("rptAlsoMute").addEventListener("click", () => {
    const o = rptTarget;
    document.getElementById("rptModal").classList.remove("open");
    openBlkConfirm(o);
  });
  send.addEventListener("click", async () => {
    const picked = document.querySelector('input[name="rptReason"]:checked');
    const o = rptTarget;
    if (!picked || !o || !currentUser) return;
    if (rptPaths.has(o.path)) { showRptDone("You already reported this. We'll take care of it."); return; }
    if (rptCount() >= RPT_MAX_PER_SESSION) { fail(t("You've sent several reports already. Please come back later.")); return; }
    const wait = fbWaitSec();
    if (wait) { fail(t("Please wait {s}s before sending again.", { s: wait })); return; }
    const note = document.getElementById("rptNote").value.trim().slice(0, 500);
    const excerpt = String(o.excerpt || "").slice(0, 200);
    send.disabled = true; status.className = "fb-status"; status.textContent = t("Sending…");
    try {
      await db.collection("feedback").add({
        text: [`【檢舉】${RPT_REASONS[picked.value]}`, `對象:${nameTag(o.displayName, o.tag)}(${o.uid})`, `類型:${RPT_TYPES[o.kind]}`,
               `位置:${o.path}`, `內容:${excerpt || "(無)"}`, `補充:${note || "(無)"}`].join("|").slice(0, 3000),
        kind: "report", reason: picked.value, targetType: o.kind, targetUid: o.uid, targetPath: o.path, excerpt, note,
        uid: currentUser.uid,
        displayName: nameTag(myDisplayName(), myTag()),
        page: currentView || "", lang: currentLang,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      fbLastSent = Date.now();
      rptRemember(o.path);
      status.textContent = "";
      showRptDone(o.kind === "profile" ? "Got it — we'll take care of it." : "Got it — we'll take care of it. This is now hidden from your view.");
      document.getElementById("rptDoneBtn").focus();
      repaintPeopleContent();
    } catch (e) {
      console.warn("report:", e);
      fail(t("Failed to send — please try again."));
    }
    send.disabled = false;
  });
})();
window.__safetyRelang = () => { paintBlkTitle(); paintRptWho(); paintHidAsk(); repaintPeopleContent(); };   // 已經畫出來的評論 / 回覆 / 討論 / 動態(含 ⋯ 的說明)跟著換語言

// Tab 只在彈窗裡面繞:背後的頁面不能用鍵盤操作到
function trapTab(modal) {
  modal.addEventListener("keydown", e => {
    if (e.key !== "Tab") return;
    const items = [...modal.querySelectorAll("button, input, textarea")].filter(x => !x.disabled && x.offsetParent);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

// ── 新帳號:選書架要不要公開 ──
// 一定要用 === false:舊帳號沒有這個欄位(undefined),不能被問到
function maybeAskVisibility() {
  if (!currentUser || !myProfile || myProfile.visibilityChosen !== false) return;
  const m = document.getElementById("visModal");
  if (m.classList.contains("open")) return;
  m.querySelectorAll('input[name="visChoice"]').forEach(r => { r.checked = false; });
  document.getElementById("visConfirm").disabled = true;
  document.getElementById("visStatus").textContent = "";
  m.classList.add("open");
  m.querySelector(".modal").focus();
}
(function setupVisibilityChoice() {
  const m = document.getElementById("visModal");
  const btn = document.getElementById("visConfirm");
  const status = document.getElementById("visStatus");
  trapTab(m);
  m.querySelectorAll('input[name="visChoice"]').forEach(r =>
    r.addEventListener("change", () => { btn.disabled = false; status.textContent = ""; }));
  btn.addEventListener("click", async () => {
    const picked = m.querySelector('input[name="visChoice"]:checked');
    if (!picked || !currentUser) return;
    const pub = picked.value === "public";
    const patch = { shelfPublic: pub, showReading: pub, visibilityChosen: true, shelfPublicNoticeSeen: true };
    btn.disabled = true; btn.textContent = t("Saving..."); status.className = "fb-status"; status.textContent = "";
    try {
      await db.collection("users").doc(currentUser.uid).set(patch, { merge: true });
      Object.assign(myProfile, patch);
      m.classList.remove("open");
    } catch (e) {
      console.warn("visibility choice:", e);
      status.textContent = t("Couldn't save — please try again."); status.classList.add("err");
    }
    btn.disabled = false; btn.textContent = t("Confirm");
  });
})();

// ══════════════════════════════════════════
//  #7 返回鍵管理:上一頁/手機左滑 = 關掉最上層彈窗(而非離站)
//  作法:把開著的彈窗(.modal-overlay/.bsr-overlay/抽屜)數量「鏡射」成 history 深度。
//  - 開一個 → pushState 一筆;按上一頁 → popstate 關掉最上層;程式關掉 → 自動撤掉對應筆。
//  - 用「對賬(reconcile)」而非逐一掛鉤 → 換頁(詳情→編輯,一關一開)淨深度不變,不會亂跳。
//  - 根部什麼都沒開時按上一頁 → 顯示「再按一次離開」提示(不綁秒數),再按才放行離站。
//  排除:verifyModal(信箱驗證 gate)、visModal(新帳號選公開 / 私密)、內嵌封面裁切器。
// ══════════════════════════════════════════
(function setupBackButton() {
  const body = document.body;
  // 受監看的「層」:每個有 isOpen()/close() 的彈窗或抽屜
  const watched = [];
  document.querySelectorAll(".modal-overlay, .bsr-overlay, .more-menu").forEach(el => {
    if (el.id === "verifyModal" || el.id === "visModal") return;   // 這兩個不能用上一頁關掉
    watched.push({ el, isOpen: () => el.classList.contains("open"), close: () => el.classList.remove("open") });
  });
  // 手機抽屜(body.side-open)
  watched.push({ el: body, drawer: true, isOpen: () => body.classList.contains("side-open"), close: () => body.classList.remove("side-open") });
  // 「不在書架」(探索/動態)也當一層 → 按上一頁先回我的書架,不直接離站
  watched.push({ view: true, el: body, isOpen: () => typeof currentView !== "undefined" && !!currentView && currentView !== "shelf",
                 close: () => { if (typeof switchView === "function") switchView("shelf"); } });

  let stack = [];          // 目前開著的層(LIFO)
  let histDepth = 0;       // 已 push 的 history 筆數(=層數)
  let ignorePop = 0;       // 接下來要忽略幾次 popstate(來自我們自己的 history.go)
  let exitArmed = false;
  let queued = false;

  function openLayers() { return watched.filter(w => w.isOpen()); }

  function reconcile() {
    queued = false;
    const open = openLayers();
    // 保留仍開著的(維持原順序),補上新開的
    const still = stack.filter(s => open.includes(s));
    open.forEach(w => { if (!still.includes(w)) still.push(w); });
    stack = still;
    const target = stack.length;
    if (target > histDepth) {
      while (histDepth < target) { histDepth++; try { history.pushState({ cdDepth: histDepth }, ""); } catch (e) {} }
      exitArmed = false; hideExitHint();
    } else if (target < histDepth) {
      const delta = histDepth - target;
      histDepth = target;
      ignorePop += delta;
      try { history.go(-delta); } catch (e) { ignorePop -= delta; }
    }
  }
  function schedule() { if (!queued) { queued = true; Promise.resolve().then(reconcile); } }

  watched.forEach(w => {
    new MutationObserver(schedule).observe(w.el, { attributes: true, attributeFilter: ["class"] });
  });

  window.addEventListener("popstate", () => {
    if (ignorePop > 0) { ignorePop--; return; }
    if (histDepth > 0) {            // 有彈窗開著 → 關最上層,人留在站內
      histDepth--;
      const top = stack.pop();
      if (top) { try { top.close(); } catch (e) {} }   // 移除 .open → 觀察器 reconcile(target 已等於 histDepth,無動作)
      return;
    }
    // 根部:第一次按 → 武裝+提示+留下;第二次按 → 放行離站
    if (!exitArmed) {
      exitArmed = true;
      showExitHint();
      try { history.pushState({ cdRoot: true }, ""); } catch (e) {}
    } else {
      exitArmed = false; hideExitHint();
      try { history.back(); } catch (e) {}
    }
  });

  // 載入時壓一筆 sentinel,讓第一次「上一頁」有東西可退、不直接離站
  try { history.pushState({ cdRoot: true }, ""); } catch (e) {}
  window.__backReconcile = schedule;   // 換頁(switchView/loadPublicShelf)時呼叫,同步「探索層」
})();

function showExitHint() {
  let el = document.getElementById("exitHint");
  if (!el) { el = document.createElement("div"); el.id = "exitHint"; el.className = "exit-hint"; document.body.appendChild(el); }
  el.textContent = t("Press back again to leave");
  el.classList.add("show");
}
function hideExitHint() {
  const el = document.getElementById("exitHint");
  if (el) el.classList.remove("show");
}

// 意見回饋與檢舉都寫進 feedback,共用同一個冷卻(回傳還要等幾秒,0 = 可以送)
let fbLastSent = 0;
const FB_COOLDOWN_MS = 15000;
function fbWaitSec() { return Math.max(0, Math.ceil((fbLastSent + FB_COOLDOWN_MS - Date.now()) / 1000)); }

// ── 意見回饋小工具:寫進 Firestore feedback/(Telegram 推播由本機 watcher 接;見 PROJECT_CONTEXT)──
(function setupFeedback() {
  const fab = document.getElementById("feedbackFab");
  const modal = document.getElementById("feedbackModal");
  const closeBtn = document.getElementById("feedbackClose");
  const textEl = document.getElementById("feedbackText");
  const emailEl = document.getElementById("feedbackEmail");
  const sendBtn = document.getElementById("feedbackSend");
  const statusEl = document.getElementById("feedbackStatus");
  if (!fab || !modal) return;

  function setPlaceholders() {
    textEl.placeholder = t("Type your feedback…");
    emailEl.placeholder = t("Email (optional, if you want a reply)");
  }
  setPlaceholders();
  window.__fbSetPlaceholders = setPlaceholders;   // 供 setLang 切語言時重設 placeholder

  // 觸發鈕在左側欄;開啟時順手收起手機抽屜,modal z-index 已壓過抽屜
  const open  = () => { document.body.classList.remove("side-open"); modal.classList.add("open"); textEl.focus(); };
  const close = () => modal.classList.remove("open");
  fab.addEventListener("click", () => modal.classList.contains("open") ? close() : open());
  closeBtn.addEventListener("click", close);
  document.addEventListener("keydown", e => { if (e.key === "Escape" && modal.classList.contains("open")) close(); });
  modal.addEventListener("click", e => { if (e.target.id === "feedbackModal") close(); });   // 點背景遮罩關閉

  // 前端冷卻:擋手滑連送與隨手洗版(真正的防灌爆在 watcher 端節流)
  let sentCount = 0;
  const FB_MAX_PER_SESSION = 12;

  sendBtn.addEventListener("click", async () => {
    const text = textEl.value.trim();
    statusEl.className = "fb-status";
    if (text.length < 3) { statusEl.textContent = t("Please write a bit more."); statusEl.classList.add("err"); return; }
    if (sentCount >= FB_MAX_PER_SESSION) {
      statusEl.textContent = t("Thanks for all the feedback! Please come back later."); statusEl.classList.add("err"); return;
    }
    const wait = fbWaitSec();
    if (wait) {
      statusEl.textContent = t("Please wait {s}s before sending again.", { s: wait });
      statusEl.classList.add("err"); return;
    }
    sendBtn.disabled = true; statusEl.textContent = t("Sending…");
    try {
      await db.collection("feedback").add({
        text: text.slice(0, 3000),
        email: (emailEl.value || "").trim().slice(0, 200) || null,
        uid: (currentUser && currentUser.uid) || null,
        displayName: (currentUser && (currentUser.displayName || currentUser.email)) || null,
        page: (typeof currentView !== "undefined" && currentView) || "landing",
        lang: currentLang,
        userAgent: navigator.userAgent.slice(0, 300),
        url: location.href.slice(0, 300),
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      fbLastSent = Date.now(); sentCount++;
      statusEl.textContent = t("Thanks! Got it. 🙏"); statusEl.classList.add("ok");
      textEl.value = "";
      setTimeout(() => { close(); statusEl.textContent = ""; statusEl.className = "fb-status"; }, 1600);
    } catch (e) {
      statusEl.textContent = t("Failed to send — please try again."); statusEl.classList.add("err");
    }
    sendBtn.disabled = false;
  });
})();

// ── 更新日誌:資料驅動。新增更新 → 在最上面加一個 { date, zh:[...], en:[...] } 即可 ──
const CHANGELOG = [
  { date: "2026-12-23", zh: [
      "新增「相似度怎麼算」「怎麼從 Goodreads 搬家」兩篇說明,以及書單頁",
      "新增系列小說順序(沙丘、加賀恭一郎、伽利略、東野圭吾)與「Goodreads 是什麼」說明頁",
      "新增免費小工具:檢查 Goodreads 匯出檔(不用註冊,檔案不會上傳)",
      "首頁改版;英文介紹另有專屬網址 /en/,想看英文介面可以按右上角的 English",
      "書架設為私密後,動態牆不再出現你的「讀完」「正在讀」,過去的紀錄也會移除",
      "私人筆記改存到只有你自己讀得到的位置",
      "隱藏的書,評分只有你自己看得到;之前公開的評分會收回",
      "用 Google 圖書搜尋時標示資料來源;書籍簡介改成即時讀取",
      "重寫書評前,如果你先前已經寫過,會先給你看原文再問要不要換掉",
      "書頁上看得到另外保存的先前筆記;清空筆記時不會一起刪掉",
    ], en: [
      "New pages: how similarity is calculated, how to move from Goodreads, and book lists (in Chinese)",
      "New pages: series reading orders and a guide to Goodreads (in Chinese)",
      "New free tools: a Goodreads export checker and a random to-read picker (no sign-up, nothing is uploaded)",
      "Refreshed home page, with an English introduction at /en/",
      "When your shelf is private, “finished” and “now reading” no longer appear in the activity feed, and earlier entries are removed",
      "Private notes are now stored where only you can read them",
      "Ratings on hidden books are visible only to you; ratings that were public are withdrawn",
      "Google Books results now show their source, and book descriptions are loaded live",
      "Before replacing a review you already wrote, you now see the original and are asked first",
      "Earlier notes that were saved separately now show on the book page, and clearing a note no longer deletes them",
    ] },
  { date: "2026-12-23", zh: [
      "整站外觀重新整理:顏色、字體、按鈕與圖示統一成同一套,書牆封面更大、畫面更乾淨",
      "新帳號註冊後由你自己選擇書架公開或私密,選擇之前一律是私密(已註冊的帳號設定不變)",
      "可以封鎖使用者:封鎖後你不會再看到對方的書評、留言與動態,對方登入時也看不到你的書架、不能追蹤你或回覆你的書評",
      "可以檢舉不當的書評、留言或個人檔案",
      "修正:登入後頁首搜尋框會蓋到書本數量",
      "隱藏的書現在真的只有你自己讀得到:隱藏後會移到私人區,不會出現在公開書架、相似度比對與動態牆",
      "修正:讀完一本書後從彈出視窗寫的評論,之前不會出現在書籍頁",
      "中文介面補上幾處漏翻的英文(閱讀進度、刪除確認)",
      "隱私權政策更新:說明匿名的使用次數統計(只有加總數字,不記你讀了什麼)",
    ], en: [
      "Refreshed look across the whole site: one consistent set of colours, type, buttons and icons, with larger covers on the shelf",
      "New accounts now choose whether their shelf is public or private; it stays private until you choose (existing accounts keep their settings)",
      "You can block a user: you no longer see their reviews, comments or activity, and while signed in they cannot see your shelf, follow you or reply to your reviews",
      "You can report an inappropriate review, comment or profile",
      "Fixed: the header search box overlapped the book count when signed in",
      "Hidden books are now truly private: hiding a book moves it to a private area, off your public shelf, compatibility comparisons and the activity feed",
      "Fixed: reviews written from the pop-up after finishing a book did not appear on the book page",
      "Chinese interface: translated a few strings that were still in English",
      "Privacy policy updated to describe anonymous usage counts (totals only; never what you read)",
    ] },
  { date: "2026-06-26", zh: [
      "書本可標記「版本」:實體書 / 電子書 / 有聲書 / 借閱,並能依版本篩選",
      "書架新增「依閱讀狀態」排序,設定會跨裝置記住",
      "標上閱讀進度(頁數或 %)會自動把書轉成「正在閱讀」",
      "可把網站加到手機主畫面,像 App 一樣開啟",
      "介面細修:搜尋框可一鍵清除、版本篩選改成固定順序",
    ], en: [
      "Tag each book's format — physical, ebook, audiobook, or borrowed — and filter by it",
      "New “by reading status” shelf sort, remembered across your devices",
      "Logging progress (pages or %) now auto-moves a book to “Now Reading”",
      "Add the site to your phone home screen and open it like an app",
      "Polish: one-tap clear in the search box, and a fixed order for the format filter",
    ] },
  { date: "2026-06-16", zh: [
      "公開書架改版:把「閱讀相似度」和個人資料整合成一條精簡的頂部資訊",
      "修正公開書架的封面縮放",
    ], en: [
      "Public shelves: reading-similarity and profile merged into one compact header",
      "Fixed cover zoom on public shelves",
    ] },
  { date: "2026-06-15", zh: [
      "個人檔案:自訂頭像、自介、#識別碼、年度最愛書、Discord",
      "從別人的書架點頭像,就能看對方的唯讀個人檔案(含 Discord 隱私開關)",
    ], en: [
      "Profiles: custom avatar, bio, #handle, favorite book of the year, Discord",
      "Tap an avatar on someone's shelf to view their read-only profile (with a Discord privacy switch)",
    ] },
  { date: "2026-06-14", zh: [
      "讀完一本書會跳出評分與評論邀請",
      "評論區重排:自己的評論置頂",
      "Google 登入改用自有網域 auth.concento.io",
    ], en: [
      "Finishing a book now invites you to rate and review it",
      "Reviews reordered so your own review sits on top",
      "Google sign-in now uses our own domain, auth.concento.io",
    ] },
  { date: "2026-06-13", zh: [
      "手機版大改版:側欄收進漢堡選單,各種手機都不再爆出畫面",
    ], en: [
      "Big mobile revamp: sidebar tucked into a hamburger menu, no more overflow on any phone",
    ] },
  { date: "2026-06-12", zh: [
      "探索頁:瀏覽書評人、依類型篩選",
      "匯入中心改版:支援 Goodreads、通用 CSV、網頁 ISBN 多來源匯入",
    ], en: [
      "Explore page: browse reviewers and filter by genre",
      "Revamped import center: Goodreads, generic CSV, and web-page ISBN sources",
    ] },
  { date: "2026-06-11", zh: [
      "桌面書架改成橫向書牆,可拖曳與滾輪翻頁",
    ], en: [
      "Desktop shelf became a horizontal book wall with drag and scroll paging",
    ] },
];
(function setupChangelog() {
  const fab = document.getElementById("changelogFab");
  const modal = document.getElementById("changelogModal");
  const closeBtn = document.getElementById("changelogClose");
  const list = document.getElementById("changelogList");
  if (!fab || !modal || !list) return;

  function render() {
    const lang = currentLang === "zh-TW" ? "zh" : "en";
    list.innerHTML = CHANGELOG.map(e => {
      const items = (e[lang] || e.en).map(s => `<li>${escHtml(s)}</li>`).join("");
      return `<div class="cl-entry"><div class="cl-date">${escHtml(e.date)}</div><ul class="cl-items">${items}</ul></div>`;
    }).join("");
  }
  const open  = () => { document.body.classList.remove("side-open"); render(); modal.classList.add("open"); };
  const close = () => modal.classList.remove("open");
  fab.addEventListener("click", () => modal.classList.contains("open") ? close() : open());
  closeBtn.addEventListener("click", close);
  document.addEventListener("keydown", e => { if (e.key === "Escape" && modal.classList.contains("open")) close(); });
  modal.addEventListener("click", e => { if (e.target.id === "changelogModal") close(); });   // 點背景遮罩關閉
})();

// ── PWA「加到主畫面」提示(Android 一鍵安裝 / iOS Safari 給手動步驟)──
(function setupInstallHint() {
  const standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (standalone) return;                                         // 已在 App 模式 → 不提示
  if (localStorage.getItem("installHintDismissed") === "1") return;
  if (!window.matchMedia("(max-width: 600px)").matches) return;   // 只在手機提示

  const ua = navigator.userAgent || "";
  const isIOS = /iPhone|iPad|iPod/.test(ua);
  const isiOSSafari = isIOS && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|GSA/.test(ua);
  let deferred = null, banner = null;

  function build(mode) {
    if (banner) return;
    const zh = (typeof currentLang !== "undefined" && currentLang !== "en");
    const title = zh ? "把 Concento 加到主畫面" : "Add Concento to your home screen";
    const sub = mode === "ios"
      ? (zh ? `點下方 分享 ${icon("share")} → 加入主畫面` : `Tap Share ${icon("share")} → Add to Home Screen`)
      : (zh ? "像 App 一樣一鍵打開" : "Open it like an app");
    banner = document.createElement("div");
    banner.className = "install-hint";
    banner.innerHTML =
      `<img src="icon-192.png" alt="" class="ih-icon"/>` +
      `<div class="ih-txt"><b>${title}</b><span>${sub}</span></div>` +
      (mode === "android" ? `<button class="ih-go" type="button">${zh ? "安裝" : "Install"}</button>` : "") +
      `<button class="ih-x" type="button" aria-label="${zh ? "關閉" : "Close"}">${icon("x")}</button>`;
    document.body.appendChild(banner);
    banner.querySelector(".ih-x").addEventListener("click", dismiss);
    const go = banner.querySelector(".ih-go");
    if (go) go.addEventListener("click", async () => {
      if (!deferred) return dismiss();
      deferred.prompt();
      try { await deferred.userChoice; } catch (_) {}
      deferred = null; dismiss();
    });
    requestAnimationFrame(() => banner.classList.add("show"));
  }
  function dismiss() {
    localStorage.setItem("installHintDismissed", "1");
    if (banner) { banner.classList.remove("show"); setTimeout(() => banner && banner.remove(), 320); }
  }

  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e; build("android"); });
  if (isiOSSafari) setTimeout(() => build("ios"), 2500);   // iOS 沒有 beforeinstallprompt
})();
