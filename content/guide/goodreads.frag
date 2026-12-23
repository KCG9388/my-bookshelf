<!--meta
{
  "path": "guide/goodreads",
  "note": "對應 app.js 的 parseGoodreadsCSV / showPreview / startImportBtn 的匯入流程 / ensureProfile（新帳號先私密）；改匯入欄位或流程，要同步改這頁。",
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
    <tr><th scope="row">書架狀態</th><td>read：已讀完<br />currently-reading：正在閱讀<br />to-read：想讀<br />自建的棄讀類書架（例如 did-not-finish、dnf）：棄讀<br />自建的暫停類書架（例如 on-hold）：待讀</td></tr>
    <tr><th scope="row">讀完日期、頁數</th><td>讀完日期、總頁數</td></tr>
    <tr><th scope="row">評分、評論</th><td>放進這本書的「筆記」，評分會寫成 ★★★★☆ 這樣的文字</td></tr>
  </tbody>
</table>
</div>

<h2>哪些不會，或要自己補</h2>
<ul>
  <li><strong>評分不會變成正式評分。</strong>它只是筆記裡的文字，不列入<a href="/guide/similarity/">閱讀相似度</a>。想列入，要在書的詳情頁重新送出星等；送出的評分和評論是公開的。隱藏的書例外：評分只留在你自己的書架，不會公開，只有你看得到。</li>
  <li><strong>類型是空白的。</strong>補上之後，相似度才比得到類型。</li>
  <li><strong>自己建的書架名稱不會保留。</strong>看得懂的狀態會照上表對應；看不懂的，有讀完日期或評分就標成「已讀完」，沒有就標成「想讀」。匯入後可以自己改。</li>
  <li><strong>私人筆記、重讀次數不會匯入。</strong></li>
  <li><strong>重複的書會跳過。</strong>ISBN 或書名跟架上的書相同，就算重複。兩本不同的書剛好同名，第二本也會被跳過，要自己加。</li>
</ul>

<h2>封面從哪裡來</h2>
<p>匯出的檔案裡沒有封面。按下「完成」後，Concento 會用書名和作者一本一本去查，這段時間請先不要關掉頁面。不是每本都查得到，中文書尤其可能缺。缺封面的書會先顯示書名，你可以在編輯畫面自己上傳圖片，或貼上圖片網址。</p>

<h2>匯入後誰看得到</h2>
<p>新帳號的書架一開始是私密的，登入後會請你選公開或私密，之後可以在隱私設定更改。選了公開，匯入的書也會跟著公開；不想給別人看的書，可以單獨隱藏。</p>
