<!--meta
{
  "path": "en/tools/tbr-picker",
  "lang": "en",
  "kind": "tool",
  "scripts": ["/assets/tools/gr-core.js", "/assets/tools/tbr.js"],
  "styles": ["/assets/tools/tools.css"],
  "note": "對應 assets/tools/tbr.js（行為見 _proposal_1222/seo_data/tool_behavior.md）；範例結果用 assets/tools/sample-export.csv 算出，範例檔或篩選規則一改就要重算。只有英文版，沒有 alt。",
  "title": "TBR Picker for Goodreads: Pick Your Next Book",
  "h1": "TBR picker: let your to-read list choose for you",
  "crumb": "TBR picker",
  "description": "Drop in your Goodreads export and get a random book from your to-read shelf. Filter by page count or time on your list, or paste titles instead. No sign-up.",
  "og_sub": "Free tool",
  "published": "2026-12-23",
  "updated": "2026-12-23",
  "cta": "Picked one? Add it to a Concento shelf and track your progress."
}
-->
<p class="lead">Choose your Goodreads export file and this tool picks a random book from your to-read shelf, also known as your TBR (to be read). You can limit the draw by page count or by how long a book has been waiting. No export file? Paste a list of titles instead. It's free, there's no sign-up, and your file is not uploaded.</p>

<h2>Pick a book</h2>
<div data-tool="tbr"></div>

<h2>How to use it</h2>
<ol>
  <li><strong>Get your file.</strong> On the Goodreads website, go to My Books, then Import and export, then Export Library. The <a href="/en/guide/goodreads-export/">export guide</a> covers phones and missing download links.</li>
  <li><strong>Choose the CSV above.</strong> You don't need to clean it up first. Books you've read, are reading or gave up on are left out.</li>
  <li><strong>Set filters if you want any.</strong> The number of matching books updates as you go.</li>
  <li><strong>Choose “1 book” or “3 to choose from,”</strong> then click “Pick for me.”</li>
</ol>
<p>Not on Goodreads? Paste your list with one title per line. Bullets and numbers at the start of a line are removed, and exact repeats count once. A pasted list has no page counts or dates, so the filters aren't available.</p>

<h2>Example: a draw from the sample file</h2>
<p>You can try the picker without a file of your own: click “Try it with a sample file.” The sample is a list we made up from 25 classic books. Eleven of them are still waiting to be read: 10 on the to-read shelf and 1 on a shelf called on-hold.</p>
<p>Set “Pages, at most” to 300 and 4 of the 11 match:</p>
<div class="table-wrap">
<table>
  <thead><tr><th scope="col">Book</th><th scope="col">Pages</th><th scope="col">On the list since</th></tr></thead>
  <tbody>
    <tr><th scope="row"><cite>The Time Machine</cite></th><td>128</td><td>August 2026</td></tr>
    <tr><th scope="row"><cite>The Strange Case of Dr. Jekyll and Mr. Hyde</cite></th><td>144</td><td>October 2022</td></tr>
    <tr><th scope="row"><cite>The War of the Worlds</cite></th><td>192</td><td>May 2023</td></tr>
    <tr><th scope="row"><cite>Persuasion</cite></th><td>249</td><td>November 2024</td></tr>
  </tbody>
</table>
</div>
<p>Each of the four has a one-in-four chance of coming up first. A fifth book, <cite>The Turn of the Screw</cite>, is left out because the file has no page count for it. Check “Include books with no page count” and it joins the draw.</p>
<p>Now set “On your list for” to “Over 3 years.” As of December 23, 2026, that leaves two: <cite>The War of the Worlds</cite> and <cite>The Strange Case of Dr. Jekyll and Mr. Hyde</cite>. More books will pass the three-year mark as time goes on, so you may see a longer list.</p>

<h2>What the filters do</h2>
<div class="table-wrap">
<table>
  <thead><tr><th scope="col">Filter</th><th scope="col">How it works</th></tr></thead>
  <tbody>
    <tr><th scope="row">Pages</th><td>Set a minimum, a maximum or both. Books with no page count in the file are left out unless you choose to include them.</td></tr>
    <tr><th scope="row">On your list for</th><td>More than 6 months, or more than 1, 2, 3 or 5 years, counted from the day you added the book. You can also draw from only the 10 that have waited longest.</td></tr>
    <tr><th scope="row">Shelf</th><td>Draw from one of your own shelves only, such as a “book-club” shelf.</td></tr>
  </tbody>
</table>
</div>

<h3>Three ways to narrow it down</h3>
<ul>
  <li><strong>For a short trip:</strong> set “Pages, at most” to 250.</li>
  <li><strong>For a list that keeps growing:</strong> draw from the 10 that have waited longest. If you don't want to read the one that comes up, that may be a sign to take it off the list.</li>
  <li><strong>For anyone who argues with the result:</strong> draw three. You still get to choose, just from a much shorter list.</li>
</ul>

<h2>Is it really random?</h2>
<p>Every matching book has the same chance. Ratings and popularity play no part, and nothing is recommended or promoted. A book you've already drawn won't come up again until every other match has had a turn. Changing a filter or loading another file starts over.</p>

<h2>Which books count as to-read</h2>
<p>Everything on your Goodreads to-read shelf does. So do books on an exclusive shelf you made yourself (one that replaces Read or Want to Read), if its name suggests you haven't read them yet, like on-hold or tbr. If the name isn't clear, a book is included only when it has no finish date and no rating. Ordinary shelves don't change this: a to-read book you also put on a “dnf” shelf can still be drawn.</p>

<h2>What it can't do</h2>
<ul>
  <li><strong>Pick by genre or mood.</strong> The Goodreads file has no genre column. If you sort books into your own shelves, use the shelf filter.</li>
  <li><strong>Remember your last draw.</strong> Close or refresh the page and it's gone.</li>
  <li><strong>Update Goodreads.</strong> You'll need to mark the book as currently reading there yourself.</li>
  <li><strong>Read other apps' export files.</strong> It only knows the Goodreads format. For anything else, paste your titles.</li>
</ul>

<p>Concento is not affiliated with Goodreads or StoryGraph.</p>
