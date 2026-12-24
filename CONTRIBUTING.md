# Contributing to Erasure

The extension lives in `chrome-ext/` and has no build step and no
dependencies.

- `script.js` is injected into the history page and does the work: it reads
  each item, decides whether it matches the filters, deletes, and reports
  progress.
- `popup.html` / `popup.js` are the popup: they check that the active tab is
  one of the three history pages, collect the filters, and start, show and
  stop a run.

To try a change, load `chrome-ext/` as an unpacked extension from
`chrome://extensions`, or paste `script.js` into the console on the history
page.

Run the tests with `node tests/run.js` before sending a pull request. They
run the real `script.js`, the real popup and the whole extension against a
stand-in page in headless Chrome; see `tests/README.md`.

Two rules for anything that decides what gets deleted:

1. When in doubt, keep the item. Text or a date that cannot be read is never
   a match.
2. An option the script does not understand stops the run. It must never
   fall back to deleting everything.

If you change one of these decisions, add a test that fails without your
change.

## Ideas

1. Know the delete button's label in more languages, so that word filters do
   not depend on the page's own text element there.
2. A Firefox version (issue #11).
