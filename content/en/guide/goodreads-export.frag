<!--meta
{
  "path": "en/guide/goodreads-export",
  "lang": "en",
  "alt": "guide/goodreads",
  "kind": "tool",
  "scripts": ["/assets/tools/gr-core.js", "/assets/tools/gr-check.js"],
  "styles": ["/assets/tools/tools.css"],
  "note": "健檢段落對應 assets/tools/gr-check.js（行為見 _proposal_1222/seo_data/tool_behavior.md）；範例結果用 assets/tools/sample-export.csv 算出，範例檔或判定規則一改就要重算。匯入 Concento 的段落對應 app.js 的 parseGoodreadsCSV / goodreadsStatus。Goodreads 登入後的匯出畫面沒有實測。",
  "title": "Goodreads Export to CSV: Steps + Free File Checker",
  "h1": "How to export your Goodreads library and check the file",
  "crumb": "Goodreads export",
  "description": "Export your Goodreads library to a CSV in four steps, then check it for missing finish dates, damaged ISBNs and books dated in another year. No upload.",
  "og_sub": "Guide + free tool",
  "published": "2026-12-23",
  "updated": "2026-12-23",
  "cta": "Want to see your books on a shelf? Sign in to Concento and import the same CSV."
}
-->
<p class="lead">On the Goodreads website, go to My Books, then Import and export, then Export Library. You get one CSV file with your books, shelves, ratings and dates. Once you have it, drop it into the checker below to see what's missing or damaged. Your file is not uploaded.</p>

<h2>Export your library in four steps</h2>
<ol>
  <li>Sign in to Goodreads in a web browser and open <strong>My Books</strong>.</li>
  <li>In the left sidebar, under Tools, click <strong>Import and export</strong>.</li>
  <li>Click <strong>Export Library</strong>. A large library can take a few minutes.</li>
  <li>When a link with today's date appears on the page, click it to download the CSV. According to Books of Brilliance, the link starts with “Your export from.”</li>
</ol>
<p>These steps come from published guides (<a href="https://booksofbrilliance.com/2026/12/17/export-goodreads-library-csv/" rel="noopener">Books of Brilliance</a>, December 2026, and <a href="https://pickupreader.com/blog/how-to-export-goodreads-library-2026" rel="noopener">Pick Up</a>, August 2026). We have not tested the signed-in Goodreads screens ourselves, so a label may look a little different.</p>

<h3>On a phone</h3>
<p>According to the same guides, the Goodreads app has no export button. Open goodreads.com in your phone's browser and ask for the desktop version of the site. If the export button still doesn't show up, use a computer.</p>

<h3>No download link?</h3>
<p>Wait a few minutes and refresh the Import and export page. Check the date on the link before you click it, because an older export may still be listed there.</p>

<h2>Check your export file</h2>
<p>Choose the CSV you just downloaded. The checker reads it in your browser, and you don't need an account. It only reports what it finds. It doesn't change the file or anything on Goodreads.</p>
<div data-tool="gr-check"></div>

<h2>Example: what a check looks like</h2>
<p>No export yet? Click “Try it with a sample file” in the checker. The sample is a list we made up from 25 classic books: 12 read, 1 currently reading, 10 to read and 2 on other shelves. The checker finds four things to look at:</p>
<div class="table-wrap">
<table>
  <thead><tr><th scope="col">What it finds</th><th scope="col">Books in the sample</th></tr></thead>
  <tbody>
    <tr><th scope="row">Read, but no finish date</th><td><cite>Wuthering Heights</cite> and <cite>Great Expectations</cite></td></tr>
    <tr><th scope="row">Dates that look wrong</th><td><cite>A Tale of Two Cities</cite> was “finished” on 2062/03/14, which is in the future</td></tr>
    <tr><th scope="row">Damaged ISBNs</th><td><cite>Emma</cite> and <cite>Crime and Punishment</cite> both show 9.78014E+12. The checker can work out the right number for <cite>Emma</cite> (9780141439587) from the file's other ISBN column. The other one can't be recovered from this file.</td></tr>
    <tr><th scope="row">Garbled text</th><td>“Les MisÃ©rables” is probably <cite>Les Misérables</cite></td></tr>
  </tbody>
</table>
</div>
<p>For the 2026 reading challenge, it counts 6 books with a finish date that year. It also lists 3 books dated in another year that are worth a look:</p>
<ul>
  <li><cite>Frankenstein</cite>, finished December 30, 2025, just before the year began</li>
  <li><cite>Dracula</cite>, added in October 2026 but dated as finished in October 2025</li>
  <li><cite>A Tale of Two Cities</cite>, added in March 2026 but dated 2062</li>
</ul>
<p>The two books with no finish date aren't in the 6 either. One of them, <cite>Wuthering Heights</cite>, was added in 2026. If you had really finished <cite>Dracula</cite>, <cite>A Tale of Two Cities</cite> and <cite>Wuthering Heights</cite> in 2026, fixing those dates on Goodreads would bring the number of books dated 2026 from 6 to 9.</p>

<h2>What the checker looks for</h2>
<div class="table-wrap">
<table>
  <thead><tr><th scope="col">It flags</th><th scope="col">What that means</th></tr></thead>
  <tbody>
    <tr><th scope="row">Read, but no finish date</th><td>The book is on your Read shelf and the Date Read column is empty.</td></tr>
    <tr><th scope="row">Dates that look wrong</th><td>A date is in the future or can't be read as a date.</td></tr>
    <tr><th scope="row">Damaged ISBNs</th><td>The number turned into something like 9.78014E+12, lost its leading zero, has the wrong length, or fails its check digit. If the correct ISBN can be worked out, the checker shows it.</td></tr>
    <tr><th scope="row">Garbled text</th><td>A title or author has broken characters, such as MisÃ©rables instead of Misérables.</td></tr>
    <tr><th scope="row">File encoding</th><td>The file isn't valid UTF-8, so accented letters and non-Latin titles may be damaged.</td></tr>
    <tr><th scope="row">Broken rows or columns</th><td>A row has shifted columns, a quotation mark is never closed, or a column is missing from the file.</td></tr>
  </tbody>
</table>
</div>
<p>It also lists your custom shelves, books you've read more than once, and dates in an unusual format. Those are for your information and don't count as problems. Neither does a book with no ISBN at all, which is normal for many e-books and older editions.</p>

<h3>Why ISBNs and dates break</h3>
<p>Usually it's a spreadsheet. If you open the CSV in Excel or a similar program and save it, long numbers can be rounded, leading zeros can be dropped and dates can be rewritten. Keep the original download and work on a copy. If the file is already damaged, the easiest fix is to export again.</p>

<h2>Reading challenge short a few books?</h2>
<p>Check the finish dates first. A book needs a finish date in the challenge year to count, according to <a href="https://www.goodreads.com/blog/show/817-rereading-is-here-let-s-say-it-again-rereading-is-here" rel="noopener">a 2017 Goodreads post</a>. One with a blank date or the wrong year <a href="https://booksofbrilliance.com/2026/12/16/goodreads-reading-challenge-not-counting-book/" rel="noopener">can be left out</a>.</p>
<p>Pick a year in the checker and it shows how many books on your Read shelf have a finish date in that year. Compare that with the number on Goodreads. If you reread books, the two may not match: Goodreads counts rereads, but the file keeps only one finish date per book.</p>
<p>Then it lists books that are dated in another year but worth a second look:</p>
<ul>
  <li>books you added that year but finished, according to the file, in a different one</li>
  <li>books finished in the December before or the January after</li>
</ul>
<p>It also tells you how many Read books have no finish date at all, and how many of those you added that year.</p>
<p>These are possible causes, not confirmed errors. The export file doesn't include your challenge goal or its count, so the checker can't see what Goodreads counted.</p>

<h2>The main columns in the file</h2>
<div class="table-wrap">
<table>
  <thead><tr><th scope="col">Type of data</th><th scope="col">Columns</th></tr></thead>
  <tbody>
    <tr><th scope="row">The book</th><td>Title, Author, Additional Authors, ISBN, ISBN13, Publisher, Binding, Number of Pages, Year Published, Original Publication Year</td></tr>
    <tr><th scope="row">Your shelves</th><td>Exclusive Shelf (read, currently-reading, to-read, or one you made) and Bookshelves (your other shelves, and sometimes the exclusive one again)</td></tr>
    <tr><th scope="row">Your reading</th><td>My Rating, Date Read, Date Added, Read Count, My Review, Private Notes</td></tr>
  </tbody>
</table>
</div>
<p>Private Notes are in there too, so think twice before you send the raw file to someone.</p>

<h3>What's not in the file</h3>
<ul>
  <li><strong>Earlier rereads.</strong> Each book has only one Date Read, even if Read Count is higher.</li>
  <li><strong>Your reading challenge.</strong> Neither the goal nor the result is included.</li>
  <li><strong>Genres and cover images.</strong> There is no column for either.</li>
  <li><strong>Friends, comments and progress updates.</strong></li>
</ul>

<h2>Bringing the file into Concento</h2>
<p>Sign in, click Import Books on your shelf and choose the CSV. You'll see a preview; click Import Books again to add the books. Unlike the checker, this step saves the books, and any Goodreads reviews, to your Concento account. Here is what to expect:</p>
<ul>
  <li><strong>These come over:</strong> titles, authors, ISBNs, page counts, finish dates and reading status.</li>
  <li><strong>Star ratings and reviews go into each book's notes as text.</strong> They don't count as Concento ratings, so they don't affect your <a href="/en/guide/compatibility/">compatibility score</a> until you rate the book again.</li>
  <li><strong>Genres are blank</strong> until you fill them in.</li>
  <li><strong>Private notes and read counts are not imported.</strong> Neither are the names of your custom shelves.</li>
  <li><strong>An exclusive shelf you made decides the status by its name.</strong> That's a shelf that replaces Read or Want to Read. One called did-not-finish becomes DNF, and one called on-hold becomes TBR. If a book is on your Read shelf and also on an ordinary “dnf” shelf, it comes in as Finished.</li>
  <li><strong>Books already on your shelf are skipped,</strong> matched by ISBN or title. Two different books with the same title count as duplicates, so you'd have to add the second one yourself.</li>
</ul>
<p>The checker can't pass your file to the app. You'll choose it again after you sign in.</p>

<h2>Just looking for your next read?</h2>
<p>The <a href="/en/tools/tbr-picker/">TBR picker</a> takes the same file and draws a book from your to-read shelf.</p>

<p>Concento is not affiliated with Goodreads. The checker only reads Goodreads export files.</p>
