/* Tests for chrome-ext/popup.html and popup.js in the host page. */
(function () {
  "use strict";

  var T = window.T;
  var P = T.popup;

  // ---- which pages it works on ----

  T.test("only the three history pages count", async function () {
    await P.open();
    var host = "https://myactivity.google.com";
    var pages = {
      comments: [
        P.COMMENTS,
        host + "/page?page=youtube_comments",
        host + "/page/?page=youtube_comments&hl=de",
        host + "/u/1/page?page=youtube_comments",
        host + "/b/123456789/page?page=youtube_comments",
        host + "/u/0/b/123456789/page?hl=en&page=youtube_comments",
        host + "/page?page=youtube_comments#x",
      ],
      live_chat: [P.LIVE_CHAT, host + "/u/2/page?page=youtube_live_chat"],
      posts: [host + "/page?utm_source=my-activity&hl=en&page=youtube_posts_activity"],
      none: [
        P.FEED,
        host + "/",
        host + "/page",
        host + "/page?page=youtube_likes",
        host + "/page?page=youtube_comments&page=youtube_likes",
        host + "/page?page=youtube_likes&page=youtube_comments",
        host + "/page?page=constructor",
        host + "/page?page=__proto__",
        host + "/page?x=youtube_comments",
        host + "/page#?page=youtube_comments",
        host + "/page/more?page=youtube_comments",
        host + "/myactivity?page=youtube_comments",
        host + "/product/youtube?page=youtube_comments",
        host + "/b/123/u/0/page?page=youtube_comments",
        host + "/u/x/page?page=youtube_comments",
        host + ":8443/page?page=youtube_comments",
        "http://myactivity.google.com/page?page=youtube_comments",
        "https://myactivity.google.com.example.com/page?page=youtube_comments",
        "https://example.com/page?page=youtube_comments#" + host + "/page?page=youtube_comments",
        "https://myactivity.google.com@example.com/page?page=youtube_comments",
        "https://notmyactivity.google.com/page?page=youtube_comments",
        "https://www.youtube.com/feed/history/comment_history",
        "view-source:" + P.COMMENTS,
        "chrome://settings",
        "",
        undefined,
        null,
      ],
    };
    for (var kind in pages) {
      pages[kind].forEach(function (url) {
        T.eq(P.win.pageKind(url), kind === "none" ? null : kind, "pageKind(" + url + ")");
      });
    }
  });

  var OPENS = {
    comments: "https://www.youtube.com/feed/history/comment_history",
    live_chat: "https://www.youtube.com/feed/history/live_chat_history",
    posts: "https://myactivity.google.com/page?utm_source=my-activity&hl=en&page=youtube_posts_activity",
  };

  function row(kind) {
    return P.doc.querySelector('#pages li[data-kind="' + kind + '"]');
  }

  T.test("anywhere else there is nothing to press but the three rows", async function () {
    var elsewhere = [P.FEED, "https://www.youtube.com/feed/history/comment_history", "https://example.com/", undefined];
    for (var i = 0; i < elsewhere.length; i++) {
      await P.open({ url: elsewhere[i] });
      T.eq(P.cards(), ["offPage"], "cards on " + elsewhere[i]);
    }
    var buttons = P.doc.querySelectorAll("#pages button");
    T.eq(buttons.length, 3, "buttons in the list");
    for (var b = 0; b < buttons.length; b++) {
      T.eq(buttons[b].disabled, false, "row " + b + " is switched off");
      buttons[b].click();
    }
    T.eq(
      P.calls,
      [
        { what: "create", url: OPENS.comments },
        { what: "create", url: OPENS.live_chat },
        { what: "create", url: OPENS.posts },
      ],
      "what the rows did"
    );
  });

  T.test("a click anywhere on a row opens that row's page", async function () {
    await P.open({ url: P.FEED });
    for (var kind in OPENS) {
      var box = row(kind).getBoundingClientRect();
      var words = row(kind).querySelector(".open").getBoundingClientRect();
      // near each corner (the list's own corners are round), in the middle, and on the word "Open"
      var spots = {
        "top left": [box.left + 5, box.top + 5],
        "top right": [box.right - 5, box.top + 5],
        "bottom left": [box.left + 5, box.bottom - 5],
        "bottom right": [box.right - 5, box.bottom - 5],
        "middle": [box.left + box.width / 2, box.top + box.height / 2],
        "Open": [words.left + words.width / 2, words.top + words.height / 2],
      };
      T.ok(box.width > 350 && box.height >= 40, "the " + kind + " row is " + box.width + " by " + box.height);
      for (var where in spots) {
        var hit = P.doc.elementFromPoint(spots[where][0], spots[where][1]);
        // to the row's one button, that is: the pointer and the highlight follow it
        T.ok(hit && hit.closest("button") === row(kind).querySelector("button"), "the " + where + " of the " + kind + " row belongs to " + (hit && hit.outerHTML.slice(0, 60)));
        P.calls = [];
        hit.click();
        T.eq(P.calls, [{ what: "create", url: OPENS[kind] }], "a click on the " + where + " of the " + kind + " row");
      }
    }
  });

  T.test("the row of the page this tab shows opens nothing", async function () {
    await P.open({ url: P.LIVE_CHAT });
    T.eq(row("live_chat").querySelector(".chip").textContent, "this tab", "what the row says");
    T.eq(
      Array.prototype.map.call(P.doc.querySelectorAll("#pages button"), function (button) {
        return button.disabled;
      }),
      [false, true, false],
      "rows switched off"
    );
    // through the button, and past it: a click on the row itself
    row("live_chat").querySelector(".label").click();
    row("live_chat").querySelector("button").click();
    row("live_chat").click();
    T.eq(P.calls, [], "what clicks on this tab's row did");
    row("comments").click();
    T.eq(P.calls, [{ what: "create", url: OPENS.comments }], "what a click on another row did");
  });

  T.test("a double click on a row opens one tab", async function () {
    await P.open({ url: P.FEED });
    var label = row("posts").querySelector(".label");
    [1, 2, 3].forEach(function (count) {
      label.dispatchEvent(new P.win.MouseEvent("click", { bubbles: true, cancelable: true, detail: count }));
    });
    T.eq(P.calls, [{ what: "create", url: OPENS.posts }], "what three clicks in a row did");
  });

  T.test("the tab moves on while the popup is open", async function () {
    await P.open();
    await P.click("deleteButton");
    T.eq(P.cards(), ["confirmCard"], "cards while confirming");
    P.tab.url = P.LIVE_CHAT;
    await T.sleep(1500);
    T.eq(P.cards(), ["actionCard", "filters"], "cards on the live chat page");
    T.eq(P.text("deleteButton"), "Delete all live chats\u2026", "Delete button");
    P.tab.url = P.FEED;
    await T.sleep(1500);
    T.eq(P.cards(), ["offPage"], "cards on the main feed");
    T.eq(P.injections().length, 0, "injections");
  });

  // ---- starting ----

  T.test("nothing starts before it is confirmed", async function () {
    await P.open();
    T.eq(P.cards(), ["actionCard", "filters"], "cards at first");
    T.eq(P.text("deleteButton"), "Delete all comments\u2026", "Delete button");
    await P.click("deleteButton");
    T.eq(P.cards(), ["confirmCard"], "cards after Delete");
    T.ok(/every comment/i.test(P.text("confirmTitle")), "the question was " + P.text("confirmTitle"));
    T.eq(P.doc.activeElement.id, "confirmCancel", "focus while confirming");
    T.eq(P.injections().length, 0, "injections before confirming");
    await P.click("confirmCancel");
    T.eq(P.cards(), ["actionCard", "filters"], "cards after Cancel");
    T.eq(P.doc.activeElement.id, "deleteButton", "focus after Cancel");
    T.eq(P.injections().length, 0, "injections after Cancel");
    await P.click("deleteButton");
    await P.click("confirmGo");
    T.eq(P.cards(), ["progressCard"], "cards after confirming");
    T.eq(P.injections().length, 2, "injections after confirming");
  });

  T.test("a plain delete says so in its options", async function () {
    await P.open({ url: P.LIVE_CHAT });
    await P.click("deleteButton");
    await P.click("confirmGo");
    var sent = P.sentOptions();
    T.ok(typeof sent.runId === "string" && sent.runId.length > 8, "run id " + sent.runId);
    delete sent.runId;
    T.eq(
      sent,
      { mode: "delete", page: "live_chat", exportCsv: false, filters: { include: null, exclude: null, after: null, before: null } },
      "options"
    );
  });

  T.test("the script goes only into the page that received the options", async function () {
    await P.open();
    await P.click("previewButton");
    var calls = P.injections();
    T.eq(calls[0].target, { tabId: 7 }, "target of the options");
    T.eq(calls[1].files, ["script.js"], "files");
    T.eq(calls[1].target, { tabId: 7, documentIds: ["document-1"] }, "target of the script");
  });

  T.test("filters, copy and preview reach the options", async function () {
    await P.open();
    P.el("filters").open = true;
    await P.type("includeWords", " Giveaway,first!, ,giveaway ,  check   out ");
    await P.type("excludeWords", "mom");
    await P.type("afterDate", "2022-01-01");
    await P.type("beforeDate", "2023-01-01");
    await P.click("exportCsv");
    T.eq(P.text("deleteButton"), "Delete matching comments\u2026", "Delete button");
    T.eq(P.text("filterSummary"), "4 filters on \u00b7 copy on", "summary line");
    var filters = { include: ["Giveaway", "first!", "check out"], exclude: ["mom"], after: "2022-01-01", before: "2023-01-01" };

    await P.click("previewButton");
    var sent = P.sentOptions();
    delete sent.runId;
    T.eq(sent, { mode: "preview", page: "comments", exportCsv: true, filters: filters }, "options of the preview");

    await P.open(); // the form is remembered
    await P.click("deleteButton");
    var question = P.text("confirmCard");
    ["\u201cGiveaway\u201d, \u201cfirst!\u201d, \u201ccheck out\u201d", "\u201cmom\u201d", "2022", "2023", "CSV", "can't be undone"].forEach(function (part) {
      T.ok(question.indexOf(part) !== -1, "the question does not mention " + part + ": " + question);
    });
    await P.click("confirmGo");
    sent = P.sentOptions();
    delete sent.runId;
    T.eq(sent, { mode: "delete", page: "comments", exportCsv: true, filters: filters }, "options of the delete");
  });

  T.test("the comma of another keyboard separates words as well", async function () {
    await P.open();
    P.el("filters").open = true;
    await P.type("includeWords", "\u5988\u5988\uff0c\u7238\u7238\u3001x"); // Chinese, Japanese
    await P.type("excludeWords", "\u0623\u0645\u064a\u060c \u0623\u0628\u064a"); // Arabic
    await P.click("previewButton");
    T.eq(P.sentOptions().filters.include, ["\u5988\u5988", "\u7238\u7238", "x"], "words");
    T.eq(P.sentOptions().filters.exclude, ["\u0623\u0645\u064a", "\u0623\u0628\u064a"], "protective words");
  });

  // ---- forms that cannot be used ----

  T.test("a form that makes no sense disables Delete and Preview", async function () {
    var year = new Date().getFullYear();
    var bad = [
      { after: "2024-02-01", before: "2024-01-01" },
      { after: "2024-02-01", before: "2024-02-01" },
      { after: "0024-06-01" }, // 06/01/24 typed into the date field
      { after: "1999-01-01" },
      { before: year + 3 + "-01-01" },
      { after: "20240-01-01" },
      { include: " , ,\uff0c" },
      { include: "giveaway", exclude: "\u200b" },
    ];
    for (var i = 0; i < bad.length; i++) {
      var what = JSON.stringify(bad[i]);
      await P.open({ form: Object.assign({ include: "", exclude: "", after: "", before: "", exportCsv: false }, bad[i]) });
      T.ok(P.shown("filterError") && P.text("filterError").length > 10, "no explanation for " + what);
      T.eq([P.el("deleteButton").disabled, P.el("previewButton").disabled], [true, true], "Delete, Preview disabled for " + what);
      P.el("filters").open = false; // with the panel closed there still has to be a reason in sight
      T.ok(/filters below/.test(P.text("actionHint")), "under a disabled Delete button it says: " + P.text("actionHint"));
      P.el("deleteButton").disabled = false; // even a click that gets through starts nothing
      P.el("previewButton").disabled = false;
      await P.click("deleteButton");
      await P.click("previewButton");
      T.ok(!P.shown("confirmCard"), "a question was asked for " + what);
      T.eq(P.injections().length, 0, "injections for " + what);
    }
    await P.click("clearFilters");
    T.eq([P.shown("filterError"), P.el("deleteButton").disabled], [false, false], "error shown, Delete disabled after Clear");
    await P.type("beforeDate", new Date(Date.now() + 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10));
    T.eq(P.shown("filterError"), false, "error shown for 'before tomorrow'");
  });

  T.test("a half-typed date is noticed at once", { realTime: true }, async function () {
    await P.open({ form: { include: "giveaway", exclude: "", after: "", before: "", exportCsv: false } });
    P.win.focus();
    P.el("afterDate").focus();
    var keys = ["0", "3"];
    for (var i = 0; i < keys.length; i++) {
      await T.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: keys[i], text: keys[i] });
      await T.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: keys[i] });
    }
    T.eq(P.el("afterDate").validity.badInput, true, "the browser sees an unfinished date");
    T.eq([P.el("deleteButton").disabled, P.shown("filterError")], [true, true], "Delete disabled, error shown");
  });

  T.test("a damaged memory of the form does no harm", async function () {
    var odd = ["{", "[]", "123", "null", '"x"', '{"include":5,"exclude":{"a":1},"after":"soon","before":"2024-13-45","exportCsv":"yes"}'];
    for (var i = 0; i < odd.length; i++) {
      await P.open({ form: odd[i] });
      T.eq(P.cards(), ["actionCard", "filters"], "cards with " + odd[i]);
      T.eq(P.text("deleteButton"), "Delete all comments\u2026", "Delete button with " + odd[i]);
      T.eq([P.el("exportCsv").checked, P.el("deleteButton").disabled], [false, false], "copy, Delete disabled with " + odd[i]);
    }
  });

  T.test("remembered filters are in plain sight", async function () {
    await P.open({ form: { include: "giveaway", exclude: "", after: "", before: "", exportCsv: false } });
    T.eq(P.el("filters").open, true, "the filter panel is open");
    T.eq(P.text("deleteButton"), "Delete matching comments\u2026", "Delete button");
  });

  // ---- Chrome lets a popup get 600px high, and the open panel needs more ----

  // how far down the popup's window an element ends
  function endOf(id) {
    return Math.round(P.el(id).getBoundingClientRect().bottom);
  }

  T.test("Only delete some, opened by hand, comes into view down to Preview", async function () {
    await P.open();
    T.eq(P.win.innerHeight, 600, "height of the popup's window in this test");
    T.eq(P.win.scrollY, 0, "scrolled at first");
    P.doc.querySelector("#filters summary").click();
    await T.sleep(50);
    T.eq(P.el("filters").open, true, "the panel is open");
    T.ok(P.doc.documentElement.scrollHeight > 600, "the popup is now " + P.doc.documentElement.scrollHeight + " high: there is something to scroll");
    T.ok(endOf("previewButton") <= 600 && endOf("previewHint") <= 600, "Preview ends at " + endOf("previewButton") + ", its hint at " + endOf("previewHint"));
    T.ok(P.el("deleteButton").getBoundingClientRect().top >= 0, "the Delete button starts at " + P.el("deleteButton").getBoundingClientRect().top);
    P.doc.querySelector("#filters summary").click();
    await T.sleep(50);
    T.eq([P.el("filters").open, P.win.scrollY], [false, 0], "open, scrolled after closing it again");
  });

  T.test("with remembered filters the popup starts at its top and shows that it scrolls", async function () {
    await P.open({ form: { include: "giveaway", exclude: "thanks", after: "", before: "2024-01-01", exportCsv: true } });
    await T.sleep(50);
    T.eq([P.el("filters").open, P.win.scrollY], [true, 0], "open, scrolled");
    T.ok(endOf("previewButton") > 600, "Preview ends at " + endOf("previewButton") + ": this test needs it out of sight");
    var page = P.doc.documentElement;
    // the bar is always drawn; nothing is behind it, and nothing can be pushed sideways
    T.eq(P.win.innerWidth - page.clientWidth, 8, "width of the scroll bar");
    ["pages", "actionCard", "filters"].forEach(function (id) {
      var box = P.el(id).getBoundingClientRect();
      T.ok(box.left >= 8 && box.right <= page.clientWidth - 8, id + " reaches from " + box.left + " to " + box.right + " of " + page.clientWidth);
    });
    T.eq(P.win.getComputedStyle(page).overflowX, "hidden", "sideways scrolling");
    // and without the panel there is no bar and nothing to scroll
    P.el("filters").open = false;
    await T.sleep(50);
    T.eq([P.win.innerWidth - page.clientWidth, page.scrollHeight <= 600], [0, true], "bar, fits, with the panel closed");
    // only a click by hand moves the popup: opened any other way it stays where it is
    P.el("filters").open = true;
    await T.sleep(50);
    T.eq([P.el("filters").open, P.win.scrollY], [true, 0], "open, scrolled after the panel was opened without a click");
  });

  // ---- when a start goes wrong ----

  T.test("the page moved on just before the start: the script is not injected", async function () {
    await P.open();
    await P.click("deleteButton");
    P.tab.url = P.FEED; // all Google activity
    P.el("confirmGo").click();
    await T.sleep(50);
    T.eq(P.scriptInjections().length, 0, "script injections");
    T.ok(/could not start/i.test(P.text("resultTitle")), "the popup said " + P.text("resultTitle"));
  });

  T.test("the page reloads during the start: nothing runs", async function () {
    await P.openTab(function (S, tabT) {
      return { batches: [S.group(tabT.day(0), ["one", "two"])] };
    });
    await P.open();
    P.onExecute = function (injection) {
      return P.execute(injection).then(function (result) {
        P.documentId = "document-2"; // the options are gone with document-1
        delete P.tabWin.__erasureOptions;
        return result;
      });
    };
    await P.click("previewButton");
    await T.sleep(60000);
    T.eq(P.page.clicks.length, 0, "delete clicks");
    T.eq(P.page.injections, 0, "times the script ran");
    T.ok(/could not start/i.test(P.text("resultTitle")), "the popup said " + P.text("resultTitle"));
  });

  T.test("a page that never answers: the popup gives up, for good", async function () {
    await P.open();
    var release;
    P.onExecute = function (injection) {
      return new Promise(function (resolve) {
        release = function () {
          resolve(P.execute(injection));
        };
      });
    };
    await P.click("deleteButton");
    await P.click("confirmGo");
    T.eq(P.cards(), ["progressCard"], "cards while starting");
    await T.sleep(20000);
    T.eq(P.cards(), ["resultCard", "actionCard", "filters"], "cards after 20 seconds");
    T.ok(/could not start.*reload/i.test(P.text("resultTitle")), "the popup said " + P.text("resultTitle"));
    release(); // the page comes round after all
    await T.sleep(100);
    T.eq(P.scriptInjections().length, 0, "script injections after giving up");
  });

  T.test("the browser refuses the injection", async function () {
    await P.open();
    P.onExecute = function () {
      return Promise.reject(new Error("Cannot access contents of the page."));
    };
    await P.click("previewButton");
    T.ok(/could not start.*cannot access/i.test(P.text("resultTitle")), "the popup said " + P.text("resultTitle"));
    T.eq(P.cards(), ["resultCard", "actionCard", "filters"], "cards");
  });

  T.test("a slow start that reports in late is shown, not an old error", async function () {
    await P.open();
    await P.click("deleteButton");
    await P.click("confirmGo");
    var runId = P.sentOptions().runId;
    await T.sleep(20000);
    T.ok(/could not start/i.test(P.text("resultTitle")), "after 20 seconds the popup said " + P.text("resultTitle"));
    P.status = P.snap({ runId: runId, deleted: 3 });
    P.push(P.status);
    T.eq([P.cards(), P.text("progressBig")], [["progressCard"], "3 deleted"], "cards and count once it reports");
    P.status = P.snap({ runId: runId, state: "done", deleted: 57 });
    P.push(P.status);
    await T.sleep(1500);
    T.ok(/57 deleted/.test(P.text("resultTitle")), "at the end the popup said " + P.text("resultTitle"));
  });

  T.test("an earlier run's result is not mistaken for the new run", async function () {
    await P.open({ status: P.snap({ state: "done", deleted: 12 }) });
    T.ok(/12 deleted/.test(P.text("resultTitle")), "at first the popup said " + P.text("resultTitle"));
    await P.click("deleteButton");
    await P.click("confirmGo");
    await T.sleep(3000); // the old script still answers status questions
    T.eq([P.cards(), P.text("progressBig")], [["progressCard"], "Starting\u2026"], "cards and text while starting");
  });

  // ---- showing a run ----

  T.test("a run in progress", async function () {
    await P.open({ status: P.snap({ deleted: 1234, skipped: 1, kept: 27, filtered: true, detail: "slowing down, waiting 4s" }) });
    T.eq(P.cards(), ["progressCard"], "cards");
    T.eq(P.text("progressBig"), (1234).toLocaleString() + " deleted", "headline");
    T.eq(P.text("progressMeta"), "1 skipped \u00b7 27 kept \u00b7 slowing down, waiting 4s", "details");
    P.push(P.snap({ state: "scrolling", phase: "scan", mode: "preview", filtered: true, matched: 5, scanned: 40 }));
    T.eq(P.text("progressBig"), "5 matching", "headline of a preview");
    P.push(P.snap({ state: "scrolling", phase: "scan", scanned: 40 }));
    T.ok(/copy/i.test(P.text("progressBig")), "headline while reading for the copy: " + P.text("progressBig"));
    await P.click("stopButton");
    T.eq(P.calls, [{ what: "message", id: 7, type: "erasure:stop" }], "what Stop did");
    T.eq([P.el("stopButton").disabled, P.text("progressMeta")], [true, "Stopping\u2026"], "Stop button and details");
  });

  T.test("a run can still be stopped after the tab moved on", async function () {
    await P.open({ url: P.FEED, status: P.snap({ deleted: 40 }) });
    T.eq(P.cards(), ["progressCard"], "cards");
    T.eq(P.el("stopButton").disabled, false, "Stop disabled");
  });

  T.test("a finished run, with everything it left alone", async function () {
    await P.open({
      status: P.snap({
        state: "done", filtered: true, deleted: 37, skipped: 2, matched: 39, scanned: 1249, kept: 1210,
        undated: 4, unreadable: 3, changed: 2, late: 1, csvName: "youtube-comments-2026-12-23-1815.csv", csvRows: 39,
      }),
    });
    T.eq(P.cards(), ["resultCard", "actionCard", "filters"], "cards");
    T.ok(/^Done.*37 deleted$/.test(P.text("resultTitle")), "headline " + P.text("resultTitle"));
    var lines = P.lines().join("\n");
    // 1210 kept in all: 1200 did not match, the other ten have their own lines
    [
      /^2 would not delete/m,
      new RegExp("^" + (1200).toLocaleString() + " kept because they did not match$", "m"),
      /^4 kept because their dates? could not be read/m,
      /^3 kept because their text could not be read/m,
      /^2 kept because they changed/m,
      /^1 kept because it turned up after the copy/m,
      /youtube-comments-2026-12-23-1815\.csv \(39 rows\)/,
    ].forEach(function (part) {
      T.ok(part.test(lines), "no line matches " + part + " in:\n" + lines);
    });
  });

  T.test("runs that were stopped or failed", async function () {
    await P.open({ status: P.snap({ state: "done", stopped: true, deleted: 5 }) });
    T.ok(/^Stopped.*5 deleted$/.test(P.text("resultTitle")), "stopped: " + P.text("resultTitle"));
    await P.open({ status: P.snap({ state: "error", detail: "page layout changed", deleted: 2 }) });
    T.ok(P.el("resultCard").classList.contains("bad"), "an error is not marked as one");
    T.eq(P.lines(), ["page layout changed", "2 deleted before that"], "lines of an error");
    T.eq(P.shown("englishButton"), false, "offers the page in English without a hint");
  });

  T.test("offers the page in English when that may help", async function () {
    var status = P.snap({ state: "error", detail: "could not read the text", hint: "english" });
    await P.open({ url: "https://myactivity.google.com/u/1/page?hl=de&page=youtube_comments", status: status });
    T.eq(P.shown("englishButton"), true, "button on a German page");
    P.win.close = function () {};
    await P.click("englishButton");
    T.eq(P.calls, [{ what: "update", id: 7, url: "https://myactivity.google.com/u/1/page?hl=en&page=youtube_comments" }], "what it did");
    await P.open({ url: P.COMMENTS, status: status });
    T.eq(P.shown("englishButton"), false, "button on a page that already asks for English");
  });

  T.test("screen readers are not told the same thing every second", async function () {
    async function changes(id, status) {
      await P.open({ status: status });
      var n = 0;
      var observer = new P.win.MutationObserver(function (list) {
        n += list.length;
      });
      observer.observe(P.el(id), { childList: true, subtree: true, characterData: true });
      await T.sleep(5000);
      observer.disconnect();
      return n;
    }
    T.eq(await changes("resultCard", P.snap({ state: "done", deleted: 3, skipped: 1 })), 0, "changes to a finished card in 5 s");
    T.eq(await changes("progressCard", P.snap({ deleted: 3 })), 0, "changes to a progress card in 5 s");
  });

  // ---- a preview and the Delete button ----

  T.test("a preview puts its count on the Delete button, for the same filters only", async function () {
    var filters = { include: ["Giveaway", "first!"], after: "2022-01-01" };
    await P.open({
      status: P.previewed(filters, 12, 500),
      form: { include: "first!, giveaway", exclude: "", after: "2022-01-01", before: "", exportCsv: false },
    });
    T.eq(P.text("resultTitle"), "12 of 500 comments match", "headline");
    T.eq(P.text("deleteButton"), "Delete 12 matching comments\u2026", "Delete button");
    await P.type("excludeWords", "mom");
    T.eq(P.text("deleteButton"), "Delete matching comments\u2026", "Delete button after adding a filter");
    await P.type("excludeWords", "");
    T.eq(P.text("deleteButton"), "Delete 12 matching comments\u2026", "Delete button with the filter gone again");
    await P.type("afterDate", "2022-01-02");
    T.eq(P.text("deleteButton"), "Delete matching comments\u2026", "Delete button after changing the date");
  });

  T.test("a preview of another history page does not count", async function () {
    await P.open({
      status: P.previewed({ include: ["giveaway"] }, 5, 9, "live_chat"),
      form: { include: "giveaway", exclude: "", after: "", before: "", exportCsv: false },
    });
    T.eq(P.text("deleteButton"), "Delete matching comments\u2026", "Delete button");
  });

  T.test("a preview that was stopped early does not count", async function () {
    await P.open({
      status: Object.assign(P.previewed({ include: ["giveaway"] }, 0, 20), { stopped: true }),
      form: { include: "giveaway", exclude: "", after: "", before: "", exportCsv: false },
    });
    T.eq(P.text("resultTitle"), "Stopped early: 0 of 20 comments match so far", "headline");
    T.eq([P.text("deleteButton"), P.el("deleteButton").disabled], ["Delete matching comments\u2026", false], "Delete button, disabled");
  });

  T.test("a preview that found nothing leaves nothing to delete", async function () {
    await P.open({
      status: P.previewed({ include: ["giveaway"] }, 0, 500),
      form: { include: "giveaway", exclude: "", after: "", before: "", exportCsv: false },
    });
    T.eq([P.text("deleteButton"), P.el("deleteButton").disabled], ["Nothing matches", true], "Delete button, disabled");
  });

  // ---- popup and script together ----

  T.test("popup and script together: preview, then delete with a copy", async function () {
    await P.openTab(function (S, tabT) {
      return {
        batches: [
          S.group(tabT.date(2024, 3, 2), ["giveaway one", "hello", { text: "giveaway two", title: "Mom cooks" }]),
          S.group(tabT.date(2023, 3, 2), ["Giveaway three", "giveaway four"]),
          S.group(tabT.date(2021, 3, 2), ["giveaway five"]),
        ],
      };
    });
    await P.open({ form: { include: "giveaway", exclude: "mom", after: "2022-01-01", before: "", exportCsv: true } });

    await P.click("previewButton");
    await T.waitFor(function () { return P.shown("resultCard"); }, 120000, "the preview's result");
    T.eq(P.text("resultTitle"), "3 of 6 comments match", "headline of the preview");
    T.eq(P.text("deleteButton"), "Delete 3 matching comments\u2026", "Delete button");
    T.eq(P.page.clicks.length, 0, "delete clicks during the preview");
    T.eq(P.page.downloads.length, 1, "files saved by the preview");

    await P.click("deleteButton");
    await P.click("confirmGo");
    await T.waitFor(function () { return P.shown("progressCard") && !P.el("stopButton").disabled; }, 10000, "the run to start");
    await P.close(); // the run goes on without the popup
    await T.sleep(20000);
    await P.open();
    await T.waitFor(function () { return P.shown("resultCard"); }, 120000, "the result");
    T.sameSet(P.page.removedIds(), ["giveaway one", "Giveaway three", "giveaway four"], "deleted items");
    T.ok(/^Done.*3 deleted$/.test(P.text("resultTitle")), "headline " + P.text("resultTitle"));
    T.eq(P.page.downloads.length, 2, "files saved in all");
    T.ok(P.page.downloads[1].seq < P.page.clicks[0].seq, "something was deleted before the copy was saved");
    T.eq(P.page.foreign, [], "clicks on anything else in the page");
  });
})();
