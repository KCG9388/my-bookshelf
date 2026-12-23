/* Concento 匿名每日計數(window.cstat)
 * 只送「今天某事件 +1」,不送任何個人或裝置識別;跨日判斷用的日期只存在本機 localStorage("cst")。
 * 無相依、不需要 Firebase SDK,靜態頁也能直接載入。
 * 不計數:本機開發 / 自動化瀏覽器 / DNT / GPC / localStorage.noTrack=1(網址 ?notrack=1 開、?notrack=0 關)。
 */
(function () {
  "use strict";
  var DB  = "projects/my-bookshelf-5bfa2/databases/(default)/documents";
  var KEY = "AIzaSyAKmsuwxb2xnty_hsO0rT-aI_egWgcWXGY";   // 網頁用公開金鑰,同 firebase-config.js
  // 必須跟 firestore.rules 的名單完全一致
  var EVENTS = ("visit visit_new back_d1_14 back_act cmp_back_act " +
    "src_direct src_search src_threads src_ig src_fb src_line src_share src_pwa src_other " +
    "landing_cta signup login_day book_add import_done first_book five_books " +
    "pubshelf_view compat_view review_post follow " +
    "cmp_open cmp_start cmp_done cmp_share cmp_friend_open cmp_friend_done cmp_reply_open cmp_to_signup cmp_want_add " +
    "page_view page_cta " +
    "pv_series pv_tool pv_en pv_list pv_guide tool_run tool_cta").split(" ");

  function today() { return Math.floor(Date.now() / 86400000); }
  function load() {
    try { var s = JSON.parse(localStorage.getItem("cst") || "{}"); return s && typeof s === "object" ? s : {}; }
    catch (e) { return {}; }
  }
  function save(s) { try { localStorage.setItem("cst", JSON.stringify(s)); } catch (e) {} }

  // 不該計數就回 true;讀不到 localStorage 也算(無法得知是否選擇退出,也無法去重)
  function off() {
    try {
      var h = location.hostname;
      return !h || h === "localhost" || h === "127.0.0.1" || navigator.webdriver === true ||
        navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true ||
        localStorage.getItem("noTrack") === "1";
    } catch (e) { return true; }
  }

  function track(ev) {
    if (EVENTS.indexOf(ev) < 0 || off()) return;
    try {
      var d = new Date();
      var id = d.getUTCFullYear() + "-" + (d.getUTCMonth() + 1) + "-" + d.getUTCDate() + "_" + ev;
      // body 是字串 → 預設 text/plain,不觸發 CORS 預檢(keepalive 才穩)
      fetch("https://firestore.googleapis.com/v1/" + DB + ":commit?key=" + KEY, {
        method: "POST", keepalive: true,
        body: JSON.stringify({ writes: [{ transform: {
          document: DB + "/stats/" + id,
          fieldTransforms: [{ fieldPath: "n", increment: { integerValue: "1" } }]
        } }] })
      }).catch(function () {});
    } catch (e) {}
  }

  // 來源分類(純函式):utm_source 優先,否則看 referrer 網域
  function bucket(referrer, search) {
    var utm = (/[?&]utm_source=([^&#]*)/.exec(search || "") || [])[1];
    if (utm) {
      try { utm = decodeURIComponent(utm); } catch (e) {}
      return { threads: "src_threads", ig: "src_ig", instagram: "src_ig", fb: "src_fb", facebook: "src_fb",
               line: "src_line", pwa: "src_pwa", share: "src_share", cmp: "src_share",
               google: "src_search", bing: "src_search" }[utm.toLowerCase()] || "src_other";
    }
    if (!referrer) return "src_direct";
    var h;
    try { h = new URL(referrer).hostname.toLowerCase(); } catch (e) { return "src_other"; }
    if (h === location.hostname) return "src_direct";
    if (/(^|\.)(google|bing|duckduckgo|yahoo)\./.test(h)) return "src_search";
    if (/(^|\.)threads\.(net|com)$/.test(h)) return "src_threads";
    if (/(^|\.)instagram\.com$/.test(h)) return "src_ig";
    if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(h)) return "src_fb";
    if (/(^|\.)line\.me$/.test(h)) return "src_line";
    return "src_other";
  }

  function within14(from, day) { return from != null && day - from >= 1 && day - from <= 14; }

  // 使用者做了一件真的事(加書、更新進度、評論…)
  function action() {
    if (off()) return;
    var s = load(), day = today();
    var a = within14(s.first, day) && !s.act, c = within14(s.cmp, day) && !s.cmpBack;
    if (!a && !c) return;
    if (a) s.act = 1;
    if (c) s.cmpBack = 1;
    save(s);
    if (a) track("back_act");
    if (c) track("cmp_back_act");
  }

  // 比完一次。cmp_done 每個瀏覽器只算第一次(= 關卡的分母);
  // 之後再比一次算「回來做了一件事」,交給 action() 判斷要不要記 cmp_back_act。
  // 呼叫時機:這個瀏覽器「實際看到雙方的比較結果」時(不是選完書、不是產生連結)。
  // pairId = 那一份結果的短代碼(只存在本機):同一份結果隔天重看不算回訪,新的一份才算。
  function cmpDone(pairId) {
    if (off()) return;
    var s = load();
    if (pairId != null) {
      var seen = s.pairs || [], id = String(pairId);
      if (seen.indexOf(id) >= 0) return;
      seen.push(id); if (seen.length > 30) seen.shift();
      s.pairs = seen; save(s);
    }
    if (s.cmp == null) { s.cmp = today(); save(s); track("cmp_done"); return; }
    action();
  }

  // 書架從不到 5 本變成 5 本以上:每個瀏覽器只算一次
  function five(before, after) {
    if (off() || !(before < 5 && after >= 5)) return;
    var s = load();
    if (s.five) return;
    s.five = 1; save(s);
    track("five_books");
  }

  // 今天(UTC)第一次呼叫回 true,之後回 false
  function oncePerDay(key) {
    if (off()) return false;
    var s = load(), day = today(), k = "day_" + key;
    if (s[k] === day) return false;
    s[k] = day; save(s);
    return true;
  }

  function init() {
    try {
      var m = /[?&]notrack=([01])(?:&|$)/.exec(location.search);
      if (m && m[1] === "1") localStorage.setItem("noTrack", "1");
      if (m && m[1] === "0") localStorage.removeItem("noTrack");
    } catch (e) {}
    if (off()) return;
    var s = load(), day = today(), evs = [];
    if (s.first == null) { s.first = day; evs.push("visit_new"); }
    if (s.last !== day) {
      s.last = day;
      evs.push("visit", bucket(document.referrer, location.search));
      if (within14(s.first, day) && !s.back) { s.back = 1; evs.push("back_d1_14"); }
    }
    if (!evs.length) return;
    save(s);
    evs.forEach(track);
  }

  // 靜態頁分類瀏覽:<body data-pv="series|tool|en|list|guide"> → pv_<分類>。
  // 只送分類,不送網址或頁名;沒有這個屬性、或值不在名單內就不送(track 會擋)。
  // 工具頁自己呼叫 cstat.track("tool_run") / cstat.track("tool_cta"),一樣只有次數、不帶任何檔案內容。
  function pageKind() {
    var b = document.body, kind = b && b.getAttribute("data-pv");
    if (kind) track("pv_" + kind);
  }

  window.cstat = { track: track, action: action, cmpDone: cmpDone, five: five, oncePerDay: oncePerDay, bucket: bucket, init: init };
  init();
  if (document.body) pageKind();
  else if (document.addEventListener) document.addEventListener("DOMContentLoaded", pageKind);   // 放在 <head> 載入時
})();
