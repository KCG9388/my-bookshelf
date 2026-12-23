/* Concento 前端煙霧測試(smoke test)
 * 用途:不需登入、不碰正式後端,直接在「已載入 app.js 的頁面」裡跑一輪功能回歸。
 * 跑法:
 *   1) 開 https://concento.io(或本機 preview),等 app.js 載入。
 *   2) 把本檔內容貼進 DevTools Console,或由自動化(preview_eval)注入後呼叫 runSmoke()。
 *   3) 看回傳 { total, passed, failed, fails }。failed>0 就是有回歸。
 * 設計:每測獨立 try/catch、跑完還原被動到的全域狀態,不污染正在看的頁面。
 * 限制:這層只測「前端邏輯/DOM 行為」。真・iOS Safari 手感(觸控/聚焦縮放/捲動鏈)
 *      與真後端讀寫,要靠真機 / Firebase Emulator+Playwright,見 [[bookshelf-env]]。
 */
function runSmoke() {
  const pass = [], fail = [];
  const ok  = (n) => pass.push(n);
  const bad = (n, d) => fail.push(n + " — " + d);
  const test = (n, fn) => { try { fn(); } catch (e) { bad(n, "throw: " + e.message); } };

  const bak = { allBooks, booksLoaded, currentLang, currentSort,
                currentFilter: JSON.parse(JSON.stringify(currentFilter)),
                selectedRating, finishStarRating };
  const langSaved = localStorage.getItem("lang"), urlBak = location.href;   // setLang 會寫 localStorage,跑完要放回去

  test("renderGrid 載入中狀態", () => {
    booksLoaded = false; allBooks = []; renderGrid();
    const t = bookGrid.textContent.trim();
    (t.includes("載入") || t.toLowerCase().includes("load")) ? ok("renderGrid 載入中狀態") : bad("renderGrid 載入中狀態", "got: " + t);
  });
  test("renderGrid 真空狀態", () => {
    booksLoaded = true; allBooks = []; renderGrid();
    const t = bookGrid.textContent.trim();
    (t.includes("找不到") || t.toLowerCase().includes("no books")) ? ok("renderGrid 真空狀態") : bad("renderGrid 真空狀態", "got: " + t);
  });
  test("renderGrid 有書渲染", () => {
    booksLoaded = true; allBooks = [{ id: "a", title: "書A", author: "x", status: "Now Reading" }]; renderGrid();
    document.querySelectorAll("#bookGrid .book-card").length === 1 ? ok("renderGrid 有書渲染") : bad("renderGrid 有書渲染", "no card");
  });
  test("版本篩選固定順序", () => {
    allBooks = [{ format: "Borrowed" }, { format: "Audiobook" }, { format: "Physical" }, { format: "Ebook" }];
    rebuildFormatFilter();
    const vals = [...document.getElementById("formatSelect").options].map(o => o.value).filter(v => v !== "all").join(",");
    vals === "Physical,Ebook,Audiobook,Borrowed" ? ok("版本篩選固定順序") : bad("版本篩選固定順序", vals);
  });
  test("狀態排序 status_asc", () => {
    allBooks = [{ id: "1", title: "a", status: "Finished",    createdAt: { seconds: 1 } },
                { id: "2", title: "b", status: "Now Reading", createdAt: { seconds: 1 } },
                { id: "3", title: "c", status: "TBR",         createdAt: { seconds: 1 } }];
    currentSort = "status_asc";
    currentFilter.status = "all"; currentFilter.search = ""; currentFilter.format = "all"; currentFilter.genre = "all"; currentFilter.year = "all";
    const order = filterBooks().map(b => b.status).join(">");
    order === "Now Reading>TBR>Finished" ? ok("狀態排序 status_asc") : bad("狀態排序 status_asc", order);
  });
  test("搜尋 ✕ 顯示/清除", () => {
    const si = document.getElementById("searchInput"), sc = document.getElementById("searchClear");
    si.value = "harry"; syncSearchClear();
    const shown = sc.style.display !== "none";
    sc.click();
    (shown && si.value === "" && currentFilter.search === "") ? ok("搜尋 ✕ 顯示/清除") : bad("搜尋 ✕ 顯示/清除", "shown=" + shown + " val=" + si.value);
  });
  test("詳情星等觸控拖曳", () => {
    document.getElementById("detailModal").classList.add("open");
    const sp = document.getElementById("starPicker"), r = sp.getBoundingClientRect();
    selectedRating = 0;
    const ev = new Event("touchmove", { cancelable: true }); ev.touches = [{ clientX: r.left + r.width * 0.7 }];
    sp.dispatchEvent(ev);
    document.getElementById("detailModal").classList.remove("open");
    selectedRating === 3.5 ? ok("詳情星等觸控拖曳") : bad("詳情星等觸控拖曳", "rating=" + selectedRating);
  });
  test("完成書星等觸控拖曳", () => {
    document.getElementById("finishReviewModal").classList.add("open");
    buildFinishStars();
    const fp = document.getElementById("finishStarInput"), r = fp.getBoundingClientRect();
    const ev = new Event("touchstart", { cancelable: true }); ev.touches = [{ clientX: r.left + r.width * 0.5 }];
    fp.dispatchEvent(ev);
    document.getElementById("finishReviewModal").classList.remove("open");
    (finishStarRating > 0 && ev.defaultPrevented) ? ok("完成書星等觸控拖曳") : bad("完成書星等觸控拖曳", "rating=" + finishStarRating + " prevented=" + ev.defaultPrevented);
  });
  test("i18n 中英切換", () => {
    setLang("zh-TW"); const zh = document.querySelector("#changelogFab .fb-fab-label").textContent;
    setLang("en");    const en = document.querySelector("#changelogFab .fb-fab-label").textContent;
    (zh === "更新日誌" && en === "What's New") ? ok("i18n 中英切換") : bad("i18n 中英切換", "zh=" + zh + " en=" + en);
  });
  test("更新日誌彈窗渲染", () => {
    document.getElementById("changelogFab").click();
    const n = document.querySelectorAll("#changelogList .cl-entry").length;
    document.getElementById("changelogModal").classList.remove("open");
    n >= 5 ? ok("更新日誌彈窗渲染") : bad("更新日誌彈窗渲染", "entries=" + n);
  });
  test("版本欄位選項齊全", () => {
    const v = [...document.getElementById("bookFormat").options].map(o => o.value).join(",");
    v === ",Physical,Ebook,Audiobook,Borrowed" ? ok("版本欄位選項齊全") : bad("版本欄位選項齊全", v);
  });
  test("auth 自救防迴圈守門", () => {
    sessionStorage.removeItem("authRecoverAt");
    const a = recentlyTriedAuthRecovery();
    sessionStorage.setItem("authRecoverAt", String(Date.now()));
    const b = recentlyTriedAuthRecovery();
    sessionStorage.removeItem("authRecoverAt");
    (!a && b) ? ok("auth 自救防迴圈守門") : bad("auth 自救防迴圈守門", "fresh=" + a + " set=" + b);
  });

  test("手機輸入框 16px(防 iOS 聚焦放大)", () => {
    if (window.innerWidth > 600) { ok("手機輸入框 16px [桌面寬度略過]"); return; }
    const ids = ["detailCurrentPage", "detailProgressPct", "progressMode", "bookTitle", "bookTotalPages", "searchInput", "finishReviewText"];
    const small = ids.filter(id => { const el = document.getElementById(id); return el && parseFloat(getComputedStyle(el).fontSize) < 16; });
    small.length === 0 ? ok("手機輸入框 16px(防 iOS 聚焦放大)") : bad("手機輸入框 16px(防 iOS 聚焦放大)", "<16px: " + small.join(","));
  });

  // 匿名計數:換掉 fetch 才測,正式站跑測試也不會真的灌數字
  const withFakeFetch = (fn) => {
    const real = window.fetch; let calls = 0;
    window.fetch = () => { calls++; return Promise.resolve({ ok: true }); };
    try { fn(); } finally { window.fetch = real; }
    return calls;
  };
  test("cstat 存在且 track 不丟錯", () => {
    const n = withFakeFetch(() => cstat.track("visit"));   // 本機/退出計數時 0 次,正式站 1 次
    n <= 1 ? ok("cstat 存在且 track 不丟錯") : bad("cstat 存在且 track 不丟錯", "calls=" + n);
  });
  test("cstat 忽略名單外事件", () => {
    const n = withFakeFetch(() => cstat.track("not_an_event"));
    n === 0 ? ok("cstat 忽略名單外事件") : bad("cstat 忽略名單外事件", "calls=" + n);
  });
  test("cstat 來源分類", () => {
    const cases = [["", "", "src_direct"], [location.origin + "/x", "", "src_direct"],
      ["https://www.google.com.tw/", "", "src_search"], ["https://www.threads.net/@a/post/1", "", "src_threads"],
      ["https://l.threads.com/", "", "src_threads"], ["https://www.google.com/", "?utm_source=ig", "src_ig"],
      ["", "?a=1&utm_source=share", "src_share"], ["", "?utm_source=whatever", "src_other"],
      ["https://example.org/", "", "src_other"]];
    const wrong = cases.filter(c => cstat.bucket(c[0], c[1]) !== c[2]).map(c => c[0] + c[1] + "→" + cstat.bucket(c[0], c[1]));
    wrong.length === 0 ? ok("cstat 來源分類") : bad("cstat 來源分類", wrong.join(" | "));
  });
  test("進度文字中文化", () => {
    setLang("zh-TW");
    const b = { currentPage: 30, totalPages: 120 };
    const got = [progressText(b), readInfoHTML(b), readInfoHTML({ progressPct: 40 })];
    setLang("en");
    const en = progressText(b);
    const want = ["30 / 120 頁(25%)", "📖 依你的進度:已讀 <strong>25%</strong>(30 / 120 頁)", "📖 沒有頁數資料,進度會顯示為 <strong>40%</strong>"];
    (got.join("\n") === want.join("\n") && en === "30 / 120 pages (25%)") ? ok("進度文字中文化") : bad("進度文字中文化", got.join(" | ") + " | " + en);
  });
  test("隱藏書合併 mergeShelf", () => {
    const at = s => ({ seconds: s, nanoseconds: 0 });
    const vis = [{ id: "new", createdAt: null }, { id: "c", createdAt: at(30) }, { id: "dup", title: "舊", createdAt: at(20) }, { id: "a", createdAt: at(10) }];
    const hid = [{ id: "dup", title: "藏", createdAt: at(20) }, { id: "h", hidden: false, createdAt: at(25) }];
    const m = mergeShelf(vis, hid);
    const order = m.map(b => b.id).join(","), flags = m.filter(b => b.hidden).map(b => b.id).join(",");
    (order === "new,c,h,dup,a" && flags === "h,dup" && m.find(b => b.id === "dup").title === "藏")
      ? ok("隱藏書合併 mergeShelf") : bad("隱藏書合併 mergeShelf", order + " / " + flags);
  });
  test("隱藏書不發公開動態 isHiddenKey", () => {
    allBooks = [{ id: "1", title: "A", author: "x", catalogKey: "k1", hidden: true }, { id: "2", title: "B", author: "y", catalogKey: "k2" }];
    (isHiddenKey("k1") && !isHiddenKey("k2") && !isHiddenKey("")) ? ok("隱藏書不發公開動態 isHiddenKey") : bad("隱藏書不發公開動態 isHiddenKey", "wrong");
  });

  // ── 首頁與語言:介紹頁原始碼是中文、預設看得到 ──
  const landing = document.getElementById("landingView"), root = document.documentElement;
  const squash = el => el.textContent.replace(/\s+/g, " ").trim();
  const xhr = new XMLHttpRequest(); xhr.open("GET", "/index.html", false); xhr.send();
  const srcDoc = new DOMParser().parseFromString(xhr.responseText, "text/html"), srcLanding = srcDoc.getElementById("landingView");
  test("介紹頁原始碼中文且看得到", () => {
    const wrong = [...srcLanding.querySelectorAll("[data-i18n-key]")].filter(el => el.textContent.trim() !== (DICT[el.dataset.i18nKey] || {})["zh-TW"]);
    const hiddenSrc = [srcLanding, ...srcLanding.querySelectorAll("[style]")].filter(el => /display\s*:\s*none/.test(el.getAttribute("style") || ""));
    (srcLanding.querySelectorAll("[data-i18n-key]").length > 50 && !wrong.length && !hiddenSrc.length)
      ? ok("介紹頁原始碼中文且看得到") : bad("介紹頁原始碼中文且看得到", wrong.map(el => el.dataset.i18nKey).join(" | ") + " / 藏起來 " + hiddenSrc.length);
  });
  test("首頁站內連結與 hreflang 齊全", () => {
    const has = new Set([...srcLanding.querySelectorAll("a")].map(a => a.getAttribute("href")));
    const miss = ["/lists/", "/lists/taiwan-literature-awards/", "/lists/international-booker/", "/lists/hugo-best-novel/", "/lists/honya-taisho/",
      "/series/", "/series/dune/", "/series/kaga-kyoichiro/", "/series/galileo/", "/series/higashino-keigo/",
      "/guide/", "/guide/similarity/", "/guide/goodreads/", "/guide/goodreads-zh/", "/en/"].filter(u => !has.has(u));
    const alt = [...srcDoc.querySelectorAll('link[rel="alternate"][hreflang]')].map(l => l.hreflang + "=" + new URL(l.href).pathname).join(",");
    (!miss.length && alt === "zh-Hant=/,en=/en/,x-default=/en/") ? ok("首頁站內連結與 hreflang 齊全") : bad("首頁站內連結與 hreflang 齊全", miss.join(",") + " / " + alt);
  });
  test("沒選過語言=中文且不寫入", () => {
    localStorage.removeItem("lang"); initLang();
    (currentLang === "zh-TW" && localStorage.getItem("lang") === null) ? ok("沒選過語言=中文且不寫入") : bad("沒選過語言=中文且不寫入", currentLang + " / " + localStorage.getItem("lang"));
  });
  test("網址 ?lang= 切換並記住", () => {
    const got = ["en", "zh-TW", "fr"].map(l => {
      localStorage.removeItem("lang");
      history.replaceState(history.state, "", "/?keep=1&lang=" + l); initLang();
      return currentLang + "," + localStorage.getItem("lang") + "," + location.search;
    }).join(" ; ");
    got === "en,en,?keep=1 ; zh-TW,zh-TW,?keep=1 ; zh-TW,null,?keep=1&lang=fr" ? ok("網址 ?lang= 切換並記住") : bad("網址 ?lang= 切換並記住", got);
  });
  test("介紹頁中英往返不走樣、標題跟著換", () => {
    const langText = el => { const c = el.cloneNode(true); c.querySelector("#ldLangBtn").remove(); return squash(c); };
    setLang("zh-TW"); const zhT = document.title, want = langText(srcLanding), a = langText(landing);
    setLang("en"); const enT = document.title, en = [...landing.querySelectorAll("*")].filter(el => !el.children.length && !el.closest(".book-card,.ld-enhint,.ld-lang") && /[\u4e00-\u9fff]/.test(el.textContent)).map(squash);
    setLang("zh-TW"); const b2 = langText(landing);
    (a === want && b2 === want && !en.length && zhT === srcDoc.title && document.title === zhT && /^Concento — Track/.test(enT))
      ? ok("介紹頁中英往返不走樣、標題跟著換") : bad("介紹頁中英往返不走樣、標題跟著換", [a === want, b2 === want, en.join("|"), zhT, enT].join(" / "));
  });
  test("英文提示:選了語言就收起", () => {
    const inline = landing.style.display, hint = document.querySelector(".ld-enhint");
    landing.style.display = ""; root.classList.add("hint-en");
    const shown = hint.offsetHeight > 0 && hint.querySelector("a").getAttribute("href") === "/en/";
    localStorage.removeItem("lang"); document.getElementById("ldKeepZh").click();
    const gone = hint.offsetHeight === 0 && localStorage.getItem("lang") === "zh-TW";
    landing.style.display = inline;
    (shown && gone) ? ok("英文提示:選了語言就收起") : bad("英文提示:選了語言就收起", shown + " / " + gone);
  });
  test("首頁新區塊不超出畫面(中英)", () => {
    const inline = landing.style.display; landing.style.display = "";
    const over = ["zh-TW", "en"].flatMap(l => { setLang(l); return [...document.querySelectorAll("#ldIndex *, .ld-footer-links *, .ld-nav *")]
      .filter(el => { const r = el.getBoundingClientRect(); return r.width && (r.right > root.clientWidth + 1 || r.left < -1); }).map(el => l + ":" + squash(el)); });
    landing.style.display = inline;
    !over.length ? ok("首頁新區塊不超出畫面(中英)") : bad("首頁新區塊不超出畫面(中英)", over.slice(0, 5).join(" | "));
  });

  // 還原全域狀態
  allBooks = bak.allBooks; booksLoaded = bak.booksLoaded; currentSort = bak.currentSort;
  currentFilter = bak.currentFilter; selectedRating = bak.selectedRating; finishStarRating = bak.finishStarRating;
  history.replaceState(history.state, "", urlBak);
  if (currentLang !== bak.currentLang) setLang(bak.currentLang);
  langSaved === null ? localStorage.removeItem("lang") : localStorage.setItem("lang", langSaved);
  try { renderGrid(); } catch (e) {}

  return { total: pass.length + fail.length, passed: pass.length, failed: fail.length, fails: fail };
}
if (typeof window !== "undefined") window.runSmoke = runSmoke;
