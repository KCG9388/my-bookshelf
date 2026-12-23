<!--meta
{
  "path": "en/guide/compatibility",
  "lang": "en",
  "alt": "guide/similarity",
  "kind": "guide",
  "note": "對應 app.js 的 computeCompatibility（以及 rarityWeight / fetchPopularity / genreVector / cosineSim / catalogKeyFor / renderCompatHeader）；改演算法、權重或顯示門檻，要同步改這頁和 guide/similarity。頁面上的例子都用 app.js 原函式算過，逐條行號見 en_中文對照.md。",
  "title": "How Concento's Reading Compatibility Score Works",
  "h1": "How the reading compatibility score works",
  "crumb": "Compatibility score",
  "description": "The formula behind Concento's 0–100% score: shared books count for 55%, genres for 45%, and ratings adjust the result. Includes an example and the limits.",
  "og_sub": "Guide",
  "published": "2026-12-23",
  "updated": "2026-12-23",
  "cta": "Add at least 5 books to your shelf, then open another reader's public shelf to see your score."
}
-->
<p class="lead">The score is a number from 0% to 100% that says how much your bookshelf looks like someone else's. Shared books make up 55% of it and genres make up 45%. Books you have both rated then move the result up or down. In the app, the number is labeled “Reading similarity.”</p>

<p class="formula"><span>Shelf overlap × 55%</span> <span>+ genre match × 45%</span> <span>± rating adjustment</span></p>

<h2>Shelf overlap: rare books count more</h2>
<p>If you and someone else both have a huge bestseller on your shelves, that doesn't say much. If you both have a book few people have logged, it might. So each book gets a weight based on how many people have logged it on Open Library, including people who only want to read it:</p>
<div class="table-wrap">
<table>
  <thead><tr><th scope="col">People who logged it</th><th scope="col">Weight</th></tr></thead>
  <tbody>
    <tr><th scope="row">More than 20,000</th><td>0.1</td></tr>
    <tr><th scope="row">8,001–20,000</th><td>0.3</td></tr>
    <tr><th scope="row">3,001–8,000</th><td>0.6</td></tr>
    <tr><th scope="row">801–3,000</th><td>1.2</td></tr>
    <tr><th scope="row">151–800</th><td>1.8</td></tr>
    <tr><th scope="row">1–150</th><td>2.5</td></tr>
    <tr><th scope="row">No data</th><td>1.2</td></tr>
  </tbody>
</table>
</div>
<p>Open Library's log misses a lot of readers, so a book with many editions is bumped up to a minimum count. A book with 40 or more editions, for example, is treated as if at least 9,000 people had logged it.</p>
<p>We add up the weights of the books you share, then divide by the total weight of whichever shelf is lighter. Every book on the shelf counts here, including ones you want to read or didn't finish.</p>

<h2>Genre match: what each of you usually reads</h2>
<p>We count the books in each genre on both shelves and compare the proportions (the math is cosine similarity). A shelf of 30 books and a shelf of 300 can still match closely. Books with no genre are left out of this part.</p>

<h2>Ratings: an adjustment, not a main ingredient</h2>
<p>For books you have both rated, we measure how close the stars are. The same rating is 100% agreement. One star apart is 75%, two is 50%, and five stars against one star is 0%. Rare books carry more weight here too.</p>
<p>The turning point is 80%. Above it, your score goes up, by 7 points at most. Below it, your score goes down. If you gave five stars to everything they gave one star, you lose 28 points. Ratings below one star can push that to about 35. It takes 6 books rated by both of you to reach the full effect. With 3, the effect is half as big.</p>
<p>Why 80% and not 50%? People mostly pick books they expect to like, so we expect ratings to land close together anyway. If agreement counted as a main ingredient, too many people would look like a good match.</p>

<h2>A worked example</h2>
<p>These two shelves are made up. You have 8 books and Sam has 6. You share 3 of them:</p>
<div class="table-wrap">
<table>
  <thead><tr><th scope="col">Shared book</th><th scope="col">Weight</th><th scope="col">You</th><th scope="col">Sam</th><th scope="col">Agreement</th></tr></thead>
  <tbody>
    <tr><th scope="row">A lesser-known fantasy novel</th><td>1.8</td><td>5 stars</td><td>5 stars</td><td>100%</td></tr>
    <tr><th scope="row">A popular sci-fi novel</th><td>0.6</td><td>4 stars</td><td>3 stars</td><td>75%</td></tr>
    <tr><th scope="row">A huge bestseller</th><td>0.1</td><td>4 stars</td><td>2 stars</td><td>50%</td></tr>
  </tbody>
</table>
</div>
<ul>
  <li><strong>Shelf overlap: 37%.</strong> The shared books weigh 2.5 in total. Your whole shelf weighs 7.4 and Sam's weighs 6.7, so we divide 2.5 by 6.7.</li>
  <li><strong>Genre match: 82%.</strong> You have 3 fiction, 2 fantasy, 2 mystery and 1 sci-fi. Sam has 2 fiction, 2 fantasy and 2 sci-fi.</li>
  <li><strong>Rating adjustment: +2 points.</strong> Weighted agreement is 92%, which is above 80%. Only 3 books are rated by both of you, so the effect is halved.</li>
  <li><strong>Final score: 59%.</strong> That is 20.5 points from overlap, 36.7 from genres and 2.1 from ratings.</li>
</ul>
<p>The two-star gap barely matters here, because it's on a bestseller with a weight of 0.1.</p>

<h2>When the score can mislead you</h2>
<ul>
  <li><strong>Very short shelves.</strong> Overlap is measured against the lighter shelf. If someone has one book on their shelf and you have it too, that's 100% overlap, which is worth 55 points on its own.</li>
  <li><strong>Missing genres.</strong> With no genres on one of the shelves, the genre part is zero. Two identical shelves with no genres and no ratings score 55%, not 100%. Missing genres are common after a <a href="/en/guide/goodreads-export/">Goodreads import</a>, because the export file has no genre column.</li>
  <li><strong>Genres spelled differently.</strong> Genre names have to match exactly. “Sci-Fi” and “Science Fiction” count as two different genres.</li>
  <li><strong>No books in common.</strong> You can still get a score of up to 45%, based on genres alone. The app tells you when that is the case.</li>
  <li><strong>Only one or two shared ratings.</strong> These hardly move the score. If you gave a book 5 stars and they gave it 1, and it's the only book you both rated, you lose less than 5 points.</li>
  <li><strong>One title, two spellings.</strong> When a book is added, we look for a match by ISBN first, then by title and author. A subtitle or a different spelling of the author's name can make one book look like two.</li>
</ul>
<p>So read the percentage together with the number of shared books shown next to it. A 60% built on 20 shared books tells you more than a 60% built on 2. We show the count instead of folding it into the score.</p>

<h2>What it doesn't look at</h2>
<ul>
  <li>The text of your reviews. Only the stars are used.</li>
  <li>Books the other person has hidden. Those are stored where only they can read them.</li>
  <li>Page counts, finish dates and follower counts.</li>
</ul>

<h2>Common questions</h2>
<h3>Why don't I see a score?</h3>
<p>You need to be signed in, with at least 5 books on your own shelf. The other person's shelf has to be public and can't be empty.</p>
<h3>What counts as a good score?</h3>
<p>We don't have a tested answer. The number changes color at 30% and 55%, but those are display choices, not research-backed cutoffs. It works better for comparing one reader with another than as a grade.</p>
<h3>Do we both see the same number?</h3>
<p>Not always. Your hidden books count in the score you see, but not in the one the other person sees. The score is worked out in your browser each time you open a shelf. It isn't saved, and the other person isn't notified.</p>
<h3>Do my Goodreads ratings count?</h3>
<p>Not right away. When you import a Goodreads file, each rating is saved as text in that book's notes. To make it count, rate the book again on its page in Concento. That rating is public unless you've hidden the book.</p>

<p>Concento is not affiliated with Goodreads or Open Library.</p>
