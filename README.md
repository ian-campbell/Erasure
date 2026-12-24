# Erasure

Delete your YouTube comment history: all of it, or only the part you choose.

Add the YouTube Comment Deleter Chrome extension:
https://chromewebstore.google.com/detail/youtube-comment-deleter/lkhceldiinefjkocccdmpgheheeddfmb

It works on three pages of your Google account: your YouTube comments, your
live chat messages, and your activity on community posts. Erasure is free and
open source (MIT).

## How to use it

1. Click the extension icon and press **Open** next to Comments, Live chats or
   Community posts. Your history page opens in a new tab.
2. When the page has loaded, click the icon again and press **Delete all…**.
   You are asked to confirm before anything is deleted.
3. Keep that tab in front while it works: the page only loads more of your
   history while it is showing. Progress is shown in the popup and in a small
   bar at the bottom right of the page; either one has a **Stop** button.

Deleting is permanent. Erasure only presses the same delete button you could
press yourself, one item after another, and waits for Google to confirm each
one.

## Deleting only some items

Open **Only delete some** in the popup:

- **Contains any of these words**: only items whose text contains at least
  one of the words or phrases are deleted. Separate them with commas. Capital
  letters do not matter, but only whole words count: `first` does not match
  `firstly`, so list every form you mean. (Where a script puts no spaces
  between words, as in Chinese or Japanese, and in Korean, a word counts
  wherever it appears.)
- **But keep anything that mentions**: items showing any of these words are
  never deleted. This filter is generous. It looks at everything on the item,
  the video title included, also inside longer words, and it ignores accents:
  `mom` also protects `moment`, and `cafe` protects `café`.
- **Posted on or after / Posted before**: only items inside the date range
  are deleted. The first day is included, the second is not, so
  `2023-01-01` to `2024-01-01` means all of 2023.
- **Preview** goes through your whole history and counts what matches. It
  deletes nothing, so it is a good way to try your filters first.
- **Save a copy (CSV file) first** downloads a spreadsheet of the items
  (date, time, text, video, link) before any of them is deleted. Tick it and
  press Preview to get the copy without deleting anything. If the file does
  not turn up, Chrome may be asking whether the page may download several
  files: allow it, then press **Save copy again** in the bar on the page.

When Erasure cannot tell whether an item matches, it keeps the item. An item
whose text or date cannot be read is left alone and counted in the summary at
the end. Word filters read best when the page is in English; if they cannot
read your page, the popup offers to reload it in English.

## Without the extension

Go to https://www.youtube.com/feed/history/comment_history and paste the whole
of `chrome-ext/script.js` into your browser's JavaScript console. That deletes
your whole comment history. To filter, set the options first:

```js
window.__erasureOptions = {
  mode: "preview",                 // "preview" counts only; "delete" deletes
  exportCsv: false,                // true saves a CSV copy first
  filters: {
    include: ["giveaway", "first!"],
    exclude: ["thanks"],
    after: "2023-01-01",
    before: "2024-01-01",
  },
};
// ...then paste script.js
```

An option that is misspelled, empty or impossible stops the run before it
starts instead of being ignored. The script refuses to run on any page other
than the three history pages.

## Development

There is no build step. Load `chrome-ext/` as an unpacked extension from
`chrome://extensions` (Developer mode). Tests run with `node tests/run.js`
(Node 22 or newer and Google Chrome); they use a stand-in for the history page
and never touch a real account. See CONTRIBUTING.md.

## Updates

2.3.0: Delete only some items (by words or by date), preview before deleting,
save a CSV copy, one page-aware Delete button with a confirm step, and a
progress bar on the page itself.

2.2.1: Add progress bar and rate-limit handling.
