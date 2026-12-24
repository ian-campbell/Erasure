"use strict";

/* The real extension in a real Chrome: chrome-ext/ is loaded unpacked, its
   toolbar icon is clicked, and everything after that goes through Chrome's
   own popup, permissions, script injection and messaging. These tests run
   in real time, so there are only a few of them.

   The page is the stand-in. Chrome believes it is on myactivity.google.com,
   but every request of the tab is answered from tests/pages/ and no host
   name can be resolved (see chrome.js), so nothing ever reaches Google. */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { launch } = require("./chrome.js");

const ROOT = path.resolve(__dirname, "..");
const COMMENTS = "https://myactivity.google.com/page?hl=en&page=youtube_comments";
const FEED = "https://myactivity.google.com/myactivity?hl=en";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, ms, check) {
  const giveUp = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) {
      return value;
    }
    if (Date.now() > giveUp) {
      throw new Error("gave up after " + ms / 1000 + " s waiting for " + what);
    }
    await sleep(100);
  }
}

/* Start Chrome with the extension and a tab at `url` showing the stand-in
   with the list that `batches` (a function run in the page) returns. */
async function inChrome(url, batches, fn, windowHeight = 800) {
  const chrome = await launch(["--enable-unsafe-extension-debugging", "--window-size=1000," + windowHeight]);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "erasure-downloads-"));
  const downloads = { folder, started: [] }; // started: { name, at }
  try {
    const { id } = await chrome.send("Extensions.loadUnpacked", { path: path.join(ROOT, "chrome-ext") });
    await chrome.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder, eventsEnabled: true });
    chrome.on((method, params) => {
      if (method === "Browser.downloadWillBegin") {
        downloads.started.push({ name: params.suggestedFilename, at: Date.now() });
      }
    });
    const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
    const page = await chrome.attach(targetId);

    const html = fs
      .readFileSync(path.join(__dirname, "pages", "standin.html"), "utf8")
      .replace("T.run();", "T.page.build({ latency: 300, batches: (" + batches + ")(T.page, T) });");
    page.on((method, params) => {
      if (method !== "Fetch.requestPaused") {
        return;
      }
      const { pathname } = new URL(params.request.url);
      const script = /^\/tests\/pages\/([a-z-]+\.js)$/.exec(pathname);
      const known = script || pathname === "/page" || pathname === "/myactivity" || pathname === "/help";
      const body = script ? fs.readFileSync(path.join(__dirname, "pages", script[1])) : known ? html : "";
      page
        .send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: known ? 200 : 404,
          responseHeaders: [
            { name: "content-type", value: (script ? "text/javascript" : "text/html") + "; charset=utf-8" },
          ],
          body: Buffer.from(body).toString("base64"),
        })
        .catch(() => {});
    });
    await page.send("Page.enable");
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await page.send("Page.navigate", { url });
    await until("the page", 10000, () => page.evaluate("!!(window.T && T.page && T.page.spec)").catch(() => false));

    // click the toolbar icon and wait for the popup to know where it is
    async function openPopup() {
      const tabs = await chrome.send("Target.getTargets", { filter: [{ type: "tab" }] });
      const tab = tabs.targetInfos.find((target) => target.url.startsWith("https://myactivity.google.com/"));
      await chrome.send("Target.activateTarget", { targetId });
      await chrome.send("Extensions.triggerAction", { id, targetId: tab.targetId });
      const target = await until("the popup to open", 10000, async () => {
        const all = await chrome.send("Target.getTargets");
        return all.targetInfos.find((t) => t.url === "chrome-extension://" + id + "/popup.html");
      });
      const popup = await chrome.attach(target.targetId);
      popup.click = (button) => popup.evaluate("document.getElementById(" + JSON.stringify(button) + ").click()");
      popup.text = (element) => popup.evaluate("document.getElementById(" + JSON.stringify(element) + ").textContent.trim()");
      popup.cards = () =>
        popup.evaluate(
          '["offPage", "progressCard", "resultCard", "confirmCard", "actionCard", "filters"].filter(function (id) {' +
            " var card = document.getElementById(id); return card && card.getClientRects().length > 0; })"
        );
      popup.set = (field, value) =>
        popup.evaluate(
          "(function (e) { e.value = " + JSON.stringify(value) + '; e.dispatchEvent(new Event("input", { bubbles: true })); })' +
            "(document.getElementById(" + JSON.stringify(field) + "))"
        );
      // a press of the mouse, `across` of the way along the element: Chrome itself works out what is under it
      popup.press = async (selector, across = 0.5) => {
        const at = await popup.evaluate(
          "(function (box) { return [box.left + box.width * " + across + ", box.top + box.height / 2]; })" +
            "(document.querySelector(" + JSON.stringify(selector) + ").getBoundingClientRect())"
        );
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
          const moving = type === "mouseMoved";
          await popup.send("Input.dispatchMouseEvent", {
            type, x: at[0], y: at[1], button: moving ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: moving ? 0 : 1,
          });
        }
      };
      await until("the popup to be ready", 10000, async () => (await popup.cards()).length > 0);
      return popup;
    }

    // what happened to the page
    page.seen = () =>
      page.evaluate(
        "({ clicks: T.page.clicks.length, removed: T.page.removedIds(), left: T.page.remaining(), foreign: T.page.foreign," +
          " pagesLoaded: T.page.nextBatch," +
          " firstClickAt: T.page.clicks.length ? performance.timeOrigin + T.page.clicks[0].t : null })"
      );
    // the addresses of the open tabs (Chrome lists the open popup as one: left out)
    const tabs = async () =>
      (await chrome.send("Target.getTargets", { filter: [{ type: "tab" }] })).targetInfos
        .map((target) => target.url)
        .filter((address) => !address.startsWith("chrome-extension:"));
    await fn({ page, openPopup, downloads, tabs });
  } finally {
    await chrome.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

const GIVEAWAYS = (S, T) => [
  S.group(T.day(0), ["giveaway 1", "hello", { text: "giveaway 2", title: "Mom cooks" }]),
  S.group(T.date(2024, 3, 2), ["Giveaway 3", "bye"]),
];

test("preview from the toolbar icon", async () => {
  await inChrome(COMMENTS, GIVEAWAYS, async ({ page, openPopup }) => {
    const popup = await openPopup();
    assert.deepEqual(await popup.cards(), ["actionCard", "filters"]);
    assert.equal(await popup.text("deleteButton"), "Delete all comments\u2026");
    await popup.set("includeWords", "giveaway");
    await popup.set("excludeWords", "mom");
    await popup.click("previewButton");
    await until("the preview's result", 40000, async () => (await popup.cards()).includes("resultCard"));
    assert.equal(await popup.text("resultTitle"), "2 of 5 comments match");
    assert.equal(await popup.text("deleteButton"), "Delete 2 matching comments\u2026");
    const seen = await page.seen();
    assert.equal(seen.clicks, 0, "delete clicks");
    assert.equal(seen.left.length, 5, "items left");
    assert.deepEqual(seen.foreign, []);
  });
});

test("delete with filters and a copy, popup closed meanwhile", async () => {
  await inChrome(COMMENTS, GIVEAWAYS, async ({ page, openPopup, downloads }) => {
    // a page may handle clicks on links itself; the copy must not get lost that way
    await page.evaluate(
      "window.addEventListener('click', function (e) { if (e.target.closest('a')) { e.preventDefault(); } }, true)"
    );
    let popup = await openPopup();
    await popup.set("includeWords", "giveaway");
    await popup.set("excludeWords", "mom");
    await popup.click("exportCsv");
    await popup.click("deleteButton");
    assert.deepEqual(await popup.cards(), ["confirmCard"]);
    assert.equal((await page.seen()).clicks, 0, "delete clicks before confirming");
    await popup.click("confirmGo");
    await until("the run to start", 5000, async () => /copy/i.test(await popup.text("progressBig")));
    await popup.evaluate("setTimeout(function () { window.close(); }, 10)");

    await until("both items to go", 40000, async () => (await page.seen()).removed.length === 2);
    popup = await openPopup();
    await until("the result", 40000, async () => (await popup.cards()).includes("resultCard"));
    assert.match(await popup.text("resultTitle"), /^Done.*2 deleted$/);
    const seen = await page.seen();
    assert.deepEqual(seen.removed.sort(), ["Giveaway 3", "giveaway 1"]);
    assert.deepEqual(seen.foreign, []);
    assert.equal(downloads.started.length, 1, "files saved");
    assert.ok(downloads.started[0].at < seen.firstClickAt, "something was deleted before the copy was saved");
    // and the file really is on the disk
    const file = await until("the file", 5000, () => fs.readdirSync(downloads.folder).find((name) => name.endsWith(".csv")));
    assert.equal(file, downloads.started[0].name);
    assert.ok((await popup.text("resultLines")).includes(file), "the popup does not name the file");
    const text = fs.readFileSync(path.join(downloads.folder, file), "utf8");
    assert.equal(text.charCodeAt(0), 0xfeff, "the file starts with a byte order mark");
    assert.equal(text.trim().split("\r\n").length, 3, "lines in the file");
  });
});

test("the page reloads between the popup's two steps: nothing runs", async () => {
  await inChrome(COMMENTS, GIVEAWAYS, async ({ page, openPopup }) => {
    const popup = await openPopup();
    await popup.evaluate(`(function () {
      var real = chrome.scripting.executeScript.bind(chrome.scripting);
      var calls = 0;
      chrome.scripting.executeScript = function (injection) {
        if (++calls !== 2) {
          return real(injection);
        }
        return chrome.tabs.reload(state.tabId).then(function () {
          return new Promise(function (resolve) { setTimeout(resolve, 1500); });
        }).then(function () {
          return real(injection);
        });
      };
    })()`);
    await popup.click("previewButton");
    await until("the popup to give up", 20000, async () => /could not start/i.test(await popup.text("resultTitle")));
    await sleep(5000);
    const seen = await page.seen();
    assert.equal(seen.clicks, 0, "delete clicks");
    assert.deepEqual(seen.left, ["giveaway 1", "hello", "giveaway 2"]); // the first page of the list, untouched
  });
});

test("Stop from the popup", async () => {
  const many = (S, T) => [
    S.group(T.day(0), Array.from({ length: 30 }, (_, i) => ({ text: "item " + i, latency: 500 }))),
  ];
  await inChrome(COMMENTS, many, async ({ page, openPopup }) => {
    const popup = await openPopup();
    await popup.click("deleteButton");
    await popup.click("confirmGo");
    await until("a few deletions", 20000, async () => (await page.seen()).removed.length >= 3);
    await popup.click("stopButton");
    await until("the result", 20000, async () => (await popup.cards()).includes("resultCard"));
    const seen = await page.seen();
    assert.equal(await popup.text("resultTitle"), "Stopped \u2014 " + seen.removed.length + " deleted");
    assert.equal(seen.removed.length, seen.clicks, "every click was carried out");
    assert.ok(seen.left.length >= 15, "items left: " + seen.left.length);
  });
});

test("leaving the page ends the run, also if the page comes back", async () => {
  const many = (S, T) => [
    S.group(T.day(0), Array.from({ length: 30 }, (_, i) => ({ text: "item " + i, latency: 500 }))),
  ];
  await inChrome(COMMENTS, many, async ({ page, openPopup }) => {
    let popup = await openPopup();
    await popup.click("deleteButton");
    await popup.click("confirmGo");
    await until("a few deletions", 20000, async () => (await page.seen()).removed.length >= 2);
    await popup.evaluate("setTimeout(function () { window.close(); }, 10)");
    await page.evaluate("window.wasHere = true; void setTimeout(function () { location.href = '/help'; }, 10)");
    await until("the other page", 10000, () => page.evaluate("location.pathname === '/help'").catch(() => false));
    await sleep(1000);
    await page.evaluate("void setTimeout(function () { history.back(); }, 10)");
    // Chrome keeps such a page whole and lets it go on where it was
    await until("the page as it was", 10000, () => page.evaluate("window.wasHere === true").catch(() => false));
    await sleep(3000); // time for what was under way
    const clicks = (await page.seen()).clicks;
    await sleep(3000);
    const seen = await page.seen();
    assert.equal(seen.clicks, clicks, "clicks after coming back");
    assert.ok(seen.left.length >= 15, "items left: " + seen.left.length);
    popup = await openPopup();
    assert.equal(await popup.text("resultTitle"), "Stopped \u2014 " + seen.removed.length + " deleted");
  });
});

test("a window so tall that the list never fills it", async () => {
  // the page only loads more when it is scrolled, and here there is nothing to scroll
  const pages = (S, T) =>
    [1, 2, 3].map((p) => S.group(T.day(-p), Array.from({ length: 8 }, (_, i) => ({ text: "page " + p + " item " + i, latency: 100 }))));
  await inChrome(
    COMMENTS,
    pages,
    async ({ page, openPopup }) => {
      const popup = await openPopup();
      await popup.click("deleteButton");
      await popup.click("confirmGo");
      await until("the result", 50000, async () => (await popup.cards()).includes("resultCard"));
      const seen = await page.seen();
      assert.equal(seen.pagesLoaded, 3, "pages of the list that were loaded");
      assert.deepEqual(seen.left, []);
      assert.equal(await popup.text("resultTitle"), "Done \u2014 24 deleted");
    },
    2400
  );
});

test("not offered on the main activity feed, nor started on what is left of it", async () => {
  await inChrome(FEED, GIVEAWAYS, async ({ page, openPopup }) => {
    const popup = await openPopup();
    assert.deepEqual(await popup.cards(), ["offPage"]);
    // the tab moves on to the comments without loading a page, and the items have not caught up
    await page.evaluate("history.pushState(null, '', " + JSON.stringify(COMMENTS) + ")");
    await until("the popup to notice", 5000, async () => (await popup.cards()).includes("actionCard"));
    await popup.click("deleteButton");
    await popup.click("confirmGo");
    await until("the result", 20000, async () => (await popup.cards()).includes("resultCard"));
    assert.match(await popup.text("resultLines"), /Reload the page/);
    assert.equal((await page.seen()).clicks, 0, "delete clicks");
  });
});

test("a press anywhere on a row opens its page; Only delete some comes into view", async () => {
  await inChrome(COMMENTS, GIVEAWAYS, async ({ openPopup, tabs }) => {
    const popup = await openPopup();
    const before = await tabs();
    // the row of the page the tab is showing has nothing to open
    await popup.press('#pages li[data-kind="comments"]', 0.05);
    await sleep(500);
    assert.deepEqual(await tabs(), before, "tabs after a press on this tab's row");

    // with the panel open the popup is higher than Chrome lets one get: the panel is scrolled into view
    await popup.press("#filters summary");
    await until("the panel to open", 5000, () => popup.evaluate("document.getElementById('filters').open"));
    await sleep(300);
    const view = await popup.evaluate(
      "({ high: innerHeight, all: document.documentElement.scrollHeight," +
        " preview: Math.round(document.getElementById('previewHint').getBoundingClientRect().bottom) })"
    );
    assert.ok(view.all > view.high, "the popup is " + view.high + " high and holds " + view.all + ": nothing to scroll");
    assert.ok(view.preview <= view.high, "Preview and its hint end at " + view.preview + " of " + view.high);

    // the far left of another row, nowhere near the word Open
    await popup.evaluate("window.scrollTo(0, 0)");
    await popup.press('#pages li[data-kind="live_chat"]', 0.05);
    const wanted = "https://www.youtube.com/feed/history/live_chat_history";
    await until("the live chat history in a new tab", 10000, async () => (await tabs()).includes(wanted));
    assert.deepEqual((await tabs()).sort(), before.concat(wanted).sort(), "tabs after a press on another row");
  });
});

module.exports = tests;
