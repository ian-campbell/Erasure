# Tests

```
node tests/run.js              everything (under a minute)
node tests/run.js popup        only tests whose group or name contains "popup"
TEST_DATE=2027-01-01 node tests/run.js      as if it were that day
```

You need Node 22 or newer and Google Chrome. If Chrome is not found, set the
`CHROME` environment variable to its path. There is nothing to install.

Nothing here can reach the internet or a real account. The tests start their
own headless Chrome with an empty profile, in which no host name can be
resolved, and delete items only from a stand-in for Google's history page.

## The three groups

- **script** (`pages/script-tests.js`): the real `script.js` on the stand-in
  page. Time is virtual, so a run that takes minutes of page time takes a
  moment. Page time starts at noon. `pages/random-tests.js` adds hundreds of
  runs with random items, filters and trouble (texts change, cards come and
  go, the tab is hidden or moves to another list, Stop is pressed) and judges
  every single click by a second copy of the rules. The seeds are fixed, so a
  failure can be repeated.
- **popup** (`pages/popup-tests.js`): the real `popup.html` and `popup.js`
  with a fake `chrome.*` API (`pages/popup-host.js`), some of them together
  with the real `script.js`.
- **extension** (`extension-tests.js`): the whole extension, loaded into
  Chrome and started from its toolbar icon, with Chrome's own popup window,
  permissions, script injection, messaging, downloads and Back button. The
  tab believes it is on `myactivity.google.com`, but every request is
  answered from `pages/`. These run in real time, so there are only a few.

## The stand-in page

`pages/standin.js` builds the markup the live page had in July 2026: day
headers, one wrapper per item with its date and id, the card with its delete
button, more items on scrolling, deletions carried out one at a time. It is
served at `/page?page=youtube_comments`, because the script checks the address.
It also has the traps of the real page: another button with the delete button's
class and a dialog that is always open. Every click on anything that is not an
item's delete button fails the test.

**A pass does not say that Google's page still looks like this.** After a
change to how items are found or read, run a Preview on a real history page:
it goes through the same code and never clicks a delete button.

## Adding a test

```js
T.test("what should happen, in words", async function () {
  S.build({ batches: [S.group(T.day(0), ["giveaway", "hello"])] }); // one page of the list, posted today
  finished(await S.run(options({ include: ["giveaway"] })), { deleted: 1, kept: 1 });
  deletedAre(["giveaway"]);
});
```

`S.group(day, items, settings)` takes texts or `{ text, title, stamp, latency,
behavior, ... }`; see `cardEl()` in `pages/standin.js` for all of them. A test
that must see real key presses is registered with `{ realTime: true }`.
