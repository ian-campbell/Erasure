# Erasure

Delete your YouTube comment history.

Add the YouTube Comment Deleter Chrome extension:
https://chromewebstore.google.com/detail/youtube-comment-deleter/lkhceldiinefjkocccdmpgheheeddfmb

It works on three pages of your Google account: your YouTube comments, your
live chat messages, and your activity on community posts. Erasure is free and
open source (MIT).

## How to use it

1. Click the extension icon, then click **Comments**, **Live chats** or
   **Community posts**. Your history page opens in a new tab.
2. When the page has loaded, click the icon again and press **Delete all…**.
   You are asked to confirm before anything is deleted.
3. Keep that tab in front while it works: the page only loads more of your
   history while it is showing. Progress is shown in the popup and in a small
   bar at the bottom right of the page; either one has a **Stop** button.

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
