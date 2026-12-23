<!--meta
{
  "path": "guide/goodreads",
  "alt": "en/guide/goodreads-export",
  "scripts": ["/assets/tools/gr-core.js", "/assets/tools/gr-check.js"],
  "styles": ["/assets/tools/tools.css"],
  "note": "對應 app.js 的 parseGoodreadsCSV / goodreadsStatus / showPreview / startImportBtn 的匯入流程 / ensureProfile（新帳號先私密）；改匯入欄位或流程，要同步改這頁。檢查檔案的段落對應 assets/tools/gr-check.js（行為見 _proposal_1222/seo_data/tool_behavior.md）；判定規則一改，也要同步改。「隱藏的書例外」那句依 _proposal_1222/1223_隱藏書評分定案.md，要跟那個功能一起上線。",
  "title": "怎麼從 Goodreads 搬家：匯出 CSV 與匯入步驟 | Concento",
  "h1": "怎麼從 Goodreads 搬家",
  "crumb": "從 Goodreads 搬家",
  "description": "從 Goodreads 匯出 CSV，再匯入 Concento 的完整步驟，以及哪些資料會跟著過來、哪些不會：評分會放進筆記、類型要自己補、封面另外查。",
  "og_sub": "說明",
  "published": "2026-12-23",
  "updated": "2026-12-23",
  "cta": "準備好 Goodreads 的 CSV 檔，登入後就可以匯入。"
}
-->
<p class="lead">在 Goodreads 記了很多年的書，可以匯出成一個 CSV 檔帶走。這篇寫怎麼匯出、怎麼放進 Concento，以及哪些資料會跟著過來、哪些不會。</p>

<h2>第一步：從 Goodreads 匯出</h2>
<ol>
  <li>用瀏覽器登入 Goodreads 網站，打開 My Books。</li>
  <li>在 Tools 底下找到 Import and export。</li>
  <li>按 Export Library，等檔案產生後，下載 CSV 檔。</li>
</ol>

<h2>匯入前先檢查檔案（可以跳過）</h2>
<p>把剛下載的 CSV 檔放進下面的工具，就會列出已讀、想讀各有幾本，以及哪些地方要看一下。不用登入。檔案只在你的瀏覽器裡讀，不會上傳，也不會存下來。手邊還沒有檔案，可以按「用範例檔試試看」。</p>
<div data-tool="gr-check"></div>
<p>工具會看這些：</p>
<ul>
  <li><strong>讀完日期：</strong>已讀的書有沒有缺日期；日期是不是讀不懂，或比今天還晚。</li>
  <li><strong>ISBN：</strong>有沒有壞掉。用試算表打開再存檔，ISBN 可能變成科學記號，或少了開頭的 0。能推算回來的，會寫出正確的 ISBN13。</li>
  <li><strong>文字和欄位：</strong>書名、作者有沒有變成亂碼，欄位有沒有錯位或缺少。</li>
  <li><strong>某一年讀完幾本：</strong>選一個年份，看讀完日期在那一年的有幾本，並列出日期落在別年、值得看一下的書。這些只是可能的原因，不一定有錯。</li>
</ul>
<p>工具只列出問題，不會改你的檔案，也不會改 Goodreads 上的紀錄。它只認得 Goodreads 的匯出檔。</p>
<p>匯出檔裡每本書只有一個讀完日期。工具會列出讀過不只一次的書，但看不出重讀是哪一天。<a href="https://www.goodreads.com/blog/show/817-rereading-is-here-let-s-say-it-again-rereading-is-here" rel="noopener">Goodreads 的閱讀挑戰會算重讀</a>，所以工具算出的本數可能跟挑戰上的不同。挑戰的目標和計數也不在檔案裡。</p>
<p>檢查和匯入是兩件事。檢查時，檔案不會上傳；匯入會把書和你在 Goodreads 寫的評論存進你的 Concento 帳號。檢查完要匯入，請照下一步在 Concento 裡再選一次檔案。</p>
<p>Concento 跟 Goodreads 沒有合作關係。還沒用過 Goodreads，可以先看<a href="/guide/goodreads-zh/">Goodreads 是什麼、有沒有中文版</a>。</p>

<h2>第二步：在 Concento 匯入</h2>
<ol>
  <li>登入後，在「我的書架」按「匯入書籍」，停在第一個分頁 Goodreads。</li>
  <li>把 CSV 檔拖進去，或點一下選檔。檔案不用先整理。</li>
  <li>看預覽：會寫找到幾本書，並列出前 5 本的書名、作者、狀態和頁數。</li>
  <li>沒問題就按「匯入書籍」，跑完再按「完成」。還沒按「完成」就關掉視窗，這次匯入的書會被移除。</li>
</ol>

<h2>哪些資料會過來</h2>
<div class="table-wrap">
<table>
  <thead><tr><th scope="col">Goodreads 的資料</th><th scope="col">到 Concento 之後</th></tr></thead>
  <tbody>
    <tr><th scope="row">書名</th><td>書名，結尾括號裡的系列名與集數會去掉</td></tr>
    <tr><th scope="row">作者</th><td>作者；中文書的作者欄如果是拼音，會盡量換成檔案裡附的中文名</td></tr>
    <tr><th scope="row">ISBN</th><td>保留，用來認出同一本書</td></tr>
    <tr><th scope="row">書架狀態</th><td>read：已讀完<br />currently-reading：正在閱讀<br />to-read：想讀<br />自建的棄讀類專屬書架（例如 did-not-finish、dnf）：棄讀<br />自建的暫停類專屬書架（例如 on-hold）：待讀</td></tr>
    <tr><th scope="row">讀完日期、頁數</th><td>讀完日期、總頁數</td></tr>
    <tr><th scope="row">評分、評論</th><td>放進這本書的「筆記」，評分會寫成 ★★★★☆ 這樣的文字</td></tr>
  </tbody>
</table>
</div>
<p>專屬書架（exclusive shelf）是用來取代 read、to-read 的書架，一本書只會在其中一個。匯入只看它來決定狀態。如果一本書還在 read，只是另外放進一般的 dnf 書架，匯入後是「已讀完」，要自己改成棄讀。</p>

<h2>哪些不會，或要自己補</h2>
<ul>
  <li><strong>評分不會變成正式評分。</strong>它只是筆記裡的文字，不列入<a href="/guide/similarity/">閱讀相似度</a>。想列入，要在書的詳情頁重新送出星等；送出的評分和評論是公開的。隱藏的書例外：評分只留在你自己的書架，不會公開，只有你看得到。</li>
  <li><strong>類型是空白的。</strong>補上之後，相似度才比得到類型。</li>
  <li><strong>自己建的書架名稱不會保留。</strong>專屬書架的名稱看得懂，就照上表對應；看不懂的，有讀完日期或評分就標成「已讀完」，沒有就標成「想讀」。一般書架不影響狀態。匯入後可以自己改。</li>
  <li><strong>私人筆記、重讀次數不會匯入。</strong></li>
  <li><strong>重複的書會跳過。</strong>ISBN 或書名跟架上的書相同，就算重複。兩本不同的書剛好同名，第二本也會被跳過，要自己加。</li>
</ul>

<h2>封面從哪裡來</h2>
<p>匯出的檔案裡沒有封面。按下「完成」後，Concento 會用書名和作者一本一本去查，這段時間請先不要關掉頁面。不是每本都查得到，中文書尤其可能缺。缺封面的書會先顯示書名，你可以在編輯畫面自己上傳圖片，或貼上圖片網址。</p>

<h2>匯入後誰看得到</h2>
<p>新帳號的書架一開始是私密的，登入後會請你選公開或私密，之後可以在隱私設定更改。選了公開，匯入的書也會跟著公開；不想給別人看的書，可以單獨隱藏。</p>
