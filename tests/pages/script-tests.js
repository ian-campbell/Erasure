/* Tests for chrome-ext/script.js on the stand-in history page. Time is
   virtual: a run that takes minutes of page time takes a moment here. */
(function () {
  "use strict";

  var T = window.T;
  var S = T.page;

  // ---- helpers ----

  // options the way the popup sends them
  function options(filters, more) {
    return Object.assign(
      {
        mode: "delete",
        page: "comments",
        runId: "run-1",
        exportCsv: false,
        filters: Object.assign({ include: null, exclude: null, after: null, before: null }, filters),
      },
      more
    );
  }

  function preview(filters, more) {
    return options(filters, Object.assign({ mode: "preview" }, more));
  }

  // the run ended in an error before anything was clicked
  function refused(snap, reason, what) {
    what = what || "the run";
    T.eq(snap && snap.state, "error", what + ": state");
    T.ok(snap && reason.test(snap.detail), what + ": the reason given was " + JSON.stringify(snap && snap.detail));
    T.eq(S.clicks.length, 0, what + ": delete clicks");
  }

  // the run came to its normal end; `counts` are snapshot fields to check
  function finished(snap, counts) {
    T.eq(snap && snap.state, "done", "state (" + (snap && snap.detail) + ")");
    for (var key in counts) {
      T.eq(snap[key], counts[key], key);
    }
  }

  function deletedAre(expected) {
    T.sameSet(S.removedIds(), expected, "deleted items");
  }

  // one page after another, each with these texts, all posted on `day`
  function pagesOf(day, pages) {
    return pages.map(function (texts) {
      return S.group(day, texts);
    });
  }

  function numbered(prefix, n) {
    var out = [];
    for (var i = 1; i <= n; i++) {
      out.push(prefix + " " + i);
    }
    return out;
  }

  var SPANISH = {
    lang: "es",
    cardLabel: "Tarjeta que muestra una actividad de YouTube",
    verb: "Has comentado en ",
    detailsWord: "Detalles",
    label: function (text) {
      return "Eliminar el elemento de actividad " + text;
    },
  };

  // ---- starting a run ----

  T.test("console, no options: deletes everything", async function () {
    S.build({ chrome: "none", batches: [S.group(T.day(0), ["one", "two"]), S.group(T.day(-1), ["three"])] });
    await S.run();
    deletedAre(["one", "two", "three"]);
  });

  T.test("console of a Google page (it has its own chrome.runtime): deletes everything", async function () {
    S.build({ chrome: "webpage", batches: [S.group(T.day(0), ["one", "two"])] });
    await S.run();
    deletedAre(["one", "two"]);
  });

  T.test("console: options typed with const are not overlooked", async function () {
    S.build({ chrome: "none", batches: [S.group(T.day(0), ["one", "two"])] });
    var script = document.createElement("script");
    script.textContent = 'const __erasureOptions = { filters: { include: ["one"] } };';
    document.head.appendChild(script);
    await S.run();
    deletedAre(["one"]);
  });

  T.test("console, not on a history page: touches nothing", async function () {
    var elsewhere = [
      "/page?hl=en",
      "/page?page=youtube_likes",
      "/page?page=youtube_comments&page=youtube_likes",
      "/page?x=youtube_comments",
      "/myactivity?page=youtube_comments",
      "/page/more?page=youtube_comments",
      "/b/12/u/0/page?page=youtube_comments",
      "/?page=youtube_comments",
    ];
    for (var i = 0; i < elsewhere.length; i++) {
      S.build({ chrome: "none", batches: [S.group(T.day(0), ["one", "two"])] });
      history.replaceState(null, "", elsewhere[i]);
      await S.run();
      T.eq(S.clicks.length, 0, "delete clicks at " + elsewhere[i]);
      T.ok(/history/i.test(S.chip().text), "at " + elsewhere[i] + " the chip says " + S.chip().text);
    }
  });

  T.test("the history pages of a second account and of a brand account", async function () {
    var pages = ["/u/1/page?page=youtube_comments", "/b/123456789/page?hl=en&page=youtube_comments", "/u/0/b/12/page/?page=youtube_comments"];
    for (var i = 0; i < pages.length; i++) {
      S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
      history.replaceState(null, "", pages[i]);
      finished(await S.run(options()), { deleted: 2 });
    }
  });

  T.test("extension, no options: touches nothing", async function () {
    // the page reloaded between the popup's two injections: a preview must not become "delete all"
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    refused(await S.run(), /options: they did not arrive.* Start again/);
  });

  T.test("extension, half of the options: touches nothing", async function () {
    // the popup always sends them all; whatever is not there was lost on the way
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    var parts = ["mode", "page", "filters"];
    for (var i = 0; i < parts.length; i++) {
      var some = options({ include: ["one"] });
      delete some[parts[i]];
      refused(await S.run(some), new RegExp("options: .*" + parts[i] + ".* missing"), "no " + parts[i]);
      some[parts[i]] = null;
      refused(await S.run(some), /options/, parts[i] + " set to null");
    }
  });

  T.test("options that make no sense stop the run", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    // complete but for the one thing that is wrong
    function but(changes) {
      return Object.assign({ mode: "delete", page: "comments", filters: {} }, changes);
    }
    function filters(f) {
      return but({ filters: f });
    }
    var shape = /options must be written as/;
    var filterShape = /filters must be written as/;
    var notWords = /"include" must be a list of words/;
    var notAWord = /"(include|exclude)" contains something that is not a word/;
    var notADate = /"(after|before)" must be a date written YYYY-MM-DD/;
    var oddYear = /the year in filter "(after|before)" must be between 2005 and/;
    var bad = [
      ["null instead of options", null, shape],
      ["text instead of options", "preview", shape],
      ["a list instead of options", [], shape],
      ["inherited options", Object.create({ mode: "preview" }), shape],
      ["misspelled option", but({ filter: { include: ["one"] } }), /unknown option "filter"/],
      ["misspelled mode", but({ mode: "Preview" }), /mode must be/],
      ["mode left undefined", but({ mode: undefined }), /option "mode" has no value/],
      ["unknown page", but({ page: "likes" }), /page must be/],
      ["inherited page", but({ page: "constructor" }), /page must be/],
      ["exportCsv as text", but({ exportCsv: "yes" }), /exportCsv must be/],
      ["filters undefined", filters(undefined), /option "filters" has no value/],
      ["filters as a list", filters(["one"]), filterShape],
      ["filters as a Map", filters(new Map([["include", ["one"]]])), filterShape],
      ["inherited filters", filters(Object.create({ include: ["one"] })), filterShape],
      ["misspelled filter", filters({ includes: ["one"] }), /unknown filter "includes"/],
      ["words undefined", filters({ include: undefined }), /filter "include" has no value/],
      ["no words in the list", filters({ include: [] }), notWords],
      ["empty text as words", filters({ include: "" }), notWords],
      ["only commas as words", filters({ include: " , ,\uff0c \u3001" }), notWords],
      ["words as an object", filters({ include: { 0: "one" } }), notWords],
      ["a blank word", filters({ include: ["one", " "] }), notAWord],
      ["a hole in the list", filters({ include: [, "one"] }), notAWord], // eslint-disable-line no-sparse-arrays
      ["an invisible word", filters({ include: ["\u200b\ufeff"] }), notAWord],
      ["an invisible word made of tags", filters({ include: ["\udb40\udc67\udb40\udc62"] }), notAWord],
      ["a number as a word", filters({ include: [5] }), notAWord],
      ["a blank protective word", filters({ exclude: ["\t"] }), notAWord],
      ["a protective word that is only an accent", filters({ exclude: ["\u0301"] }), notAWord],
      ["an empty date", filters({ after: "" }), notADate],
      ["a date object", filters({ after: new Date() }), notADate],
      ["a date as a number", filters({ after: 20240101 }), notADate],
      ["a US style date", filters({ after: "01/31/2024" }), notADate],
      ["a date without zeros", filters({ after: "2024-1-1" }), notADate],
      ["February 30", filters({ before: "2024-02-30" }), notADate],
      ["a two-digit year", filters({ after: "0024-06-01" }), notADate],
      ["a year before YouTube", filters({ after: "1924-06-01" }), oddYear],
      ["a year far ahead", filters({ before: "2206-01-01" }), oddYear],
      ["a range the wrong way round", filters({ after: "2024-02-01", before: "2024-01-01" }), /the date range is empty/],
      ["a range of no days", filters({ after: "2024-02-01", before: "2024-02-01" }), /the date range is empty/],
    ];
    for (var i = 0; i < bad.length; i++) {
      var what = bad[i][0];
      var snap = await S.run(bad[i][1]);
      refused(snap, /could not understand the run options/, what);
      refused(snap, bad[i][2], what);
      T.eq(window.__erasureOptions, undefined, what + ": options left behind");
    }
    T.eq(S.remaining(), ["one", "two"], "items left");
  });

  T.test("console: the documented ways to write options work", async function () {
    S.build({ chrome: "none", batches: [S.group(T.day(0), ["one", "two"]), S.group(T.day(-1), ["three"])] });
    var good = [
      [{ mode: "preview" }, "3 found"],
      [{ mode: "preview", filters: {} }, "3 found"],
      [{ mode: "preview", filters: { include: null, exclude: null, after: null, before: null } }, "3 found"],
      [{ mode: "preview", filters: { include: ["one", "three"] } }, "2 of 3 match"],
      [{ mode: "preview", filters: { include: "one, three" } }, "2 of 3 match"],
      [{ mode: "preview", filters: { include: "one\uff0cthree\u3001" } }, "2 of 3 match"], // commas of a Chinese or Japanese keyboard
      [{ mode: "preview", filters: { exclude: ["one"] } }, "2 of 3 match"],
      [{ mode: "preview", filters: { before: T.day(1).iso } }, "3 of 3 match"],
      [{ mode: "preview", filters: { before: new Date().getFullYear() + 1 + "-01-01" } }, "3 of 3 match"],
      [{ mode: "preview", filters: { after: T.day(0).iso } }, "2 of 3 match"],
      [Object.assign(Object.create(null), { mode: "preview", filters: { include: ["two"] } }), "1 of 3 match"],
    ];
    for (var i = 0; i < good.length; i++) {
      await S.run(good[i][0]);
      T.eq(S.chip().text, "Preview \u00b7 " + good[i][1] + " \u00b7 nothing deleted", "what the chip says about " + JSON.stringify(good[i][0]));
    }
    T.eq(S.clicks.length, 0, "delete clicks");
  });

  T.test("a second run starts fresh", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", "two", "three"])] });
    finished(await S.run(preview({ include: ["one", "two"] })), { matched: 2 });
    T.eq(window.__erasureOptions, undefined, "options after the first run");
    finished(await S.run(options({ include: ["two"] }, { runId: "run-2" })), { runId: "run-2", deleted: 1, scanned: 3 });
    deletedAre(["two"]);
    T.eq(S.chips().length, 1, "status chips on the page");
  });

  T.test("a second start during a run is ignored", async function () {
    S.build({ batches: [S.group(T.day(0), ["giveaway 1", "giveaway 2", "keep me", "giveaway 3"])] });
    S.on("click", function () {
      if (S.injections === 1) {
        S.start({ mode: "delete", runId: "run-2" }); // delete everything
      }
    });
    var snap = await S.run(options({ include: ["giveaway"] }));
    finished(snap, { runId: "run-1", deleted: 3 });
    deletedAre(["giveaway 1", "giveaway 2", "giveaway 3"]);
    T.eq(S.injections, 2, "injections");
    T.eq(window.__erasureOptions, undefined, "the ignored start's options");
  });

  T.test("a second start that cannot see the first one's variables is refused", async function () {
    // pasted into the console during a run, or the extension was updated in the middle of it
    S.build({ batches: [S.group(T.day(0), ["giveaway 1", "giveaway 2", "keep me", "giveaway 3"])] });
    var second = null;
    S.on("click", function () {
      if (S.injections === 1) {
        window.__erasureRunning = undefined;
        S.start(options({}, { runId: "run-2" }));
      }
    });
    S.on("snapshot", function (msg) {
      if (msg.runId === "run-2") {
        second = msg;
      }
    });
    await S.start(options({ include: ["giveaway"] }));
    await T.waitFor(function () { return S.last().runId === "run-1" && S.last().state === "done"; }, 60000, "the first run to end");
    deletedAre(["giveaway 1", "giveaway 2", "giveaway 3"]);
    T.eq(second && second.state, "error", "state of the second start");
    T.ok(second && /already running/.test(second.detail), "it said " + (second && second.detail));
    T.eq(S.chips().length, 1, "status chips on the page");
    // and once the first run is over, the next one may start
    finished(await S.run(options({}, { runId: "run-3" })), { runId: "run-3", deleted: 1 });
  });

  T.test("a run for another history page is refused", async function () {
    S.build({ batches: [S.group(T.day(0), ["one"])] }); // this tab shows youtube_comments
    refused(await S.run(options({}, { page: "live_chat" })), /page/i);
  });

  T.test("a tab that came from another list without loading the page: touches nothing", async function () {
    // for a while the address may already be this page's while the items are still the other one's
    var loadedAs = ["/myactivity?hl=en", "/page?page=youtube_live_chat", "/myactivity?page=youtube_comments"];
    var real = performance.getEntriesByType;
    var from;
    performance.getEntriesByType = function (type) {
      return type === "navigation" ? from : real.call(performance, type);
    };
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    for (var i = 0; i < loadedAs.length; i++) {
      from = [{ name: location.origin + loadedAs[i] }];
      refused(await S.run(options()), /reload/i, "loaded as " + loadedAs[i]);
      refused(await S.run(preview()), /reload/i, "preview, loaded as " + loadedAs[i]);
    }
    from = []; // the browser does not say
    finished(await S.run(options()), { deleted: 2 });
  });

  T.test("the tab moves to another page: nothing more is deleted", async function () {
    var elsewhere = ["/page?hl=en", "/myactivity?page=youtube_comments", "/page?page=youtube_live_chat"];
    for (var i = 0; i < elsewhere.length; i++) {
      S.reset();
      S.build({ batches: [S.group(T.day(0), numbered("item", 10))] });
      history.replaceState(null, "", "/page?page=youtube_comments");
      var movedAt = null;
      S.on("removed", function () {
        if (movedAt === null) {
          movedAt = S.seq;
          history.replaceState(null, "", elsewhere[i]);
        }
      });
      var snap = await S.run(options());
      T.eq(snap.state, "error", "state at " + elsewhere[i]);
      T.ok(/page/.test(snap.detail), "at " + elsewhere[i] + " the reason given was " + snap.detail);
      T.eq(S.clicks.filter(function (c) { return c.seq > movedAt; }).length, 0, "clicks after the move to " + elsewhere[i]);
      T.eq(snap.deleted, S.removed.length, "deletions counted at " + elsewhere[i]);
    }
  });

  T.test("another list turns up just before the address changes: nothing on it is clicked", async function () {
    var ways = {
      "new cards": function () {
        var list = document.getElementById("list");
        list.textContent = "";
        numbered("search", 6).forEach(function (text) {
          list.appendChild(S.cardEl({ text: text, stamp: T.day(0).stamp }));
        });
      },
      "the same cards with other items in them": function () {
        S.remaining().forEach(function (id) {
          S.setText(id, "search instead of " + id);
          S.rec(id).other = true;
        });
      },
    };
    for (var way in ways) {
      S.reset();
      S.build({ batches: [S.group(T.day(0), numbered("item", 12))] });
      history.replaceState(null, "", "/page?page=youtube_comments");
      var wrong = [];
      var turned = false;
      S.on("click", function (rec) {
        if (rec.other || /^search/.test(rec.id)) {
          wrong.push(rec.id);
        }
      });
      S.on("removed", function () {
        if (!turned) {
          turned = true;
          setTimeout(ways[way], 100);
          setTimeout(function () { history.replaceState(null, "", "/myactivity"); }, 200);
        }
      });
      T.eq((await S.run(options())).state, "error", way + ": state");
      T.eq(wrong, [], way + ": clicks on the other list");
    }
  });

  T.test("items of another list that is out of sight are left alone", async function () {
    // the page may keep the list that the tab showed before
    var hidden = ["display:none", "visibility:hidden"];
    for (var i = 0; i < hidden.length; i++) {
      S.reset();
      S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
      var other = S.el("div", { style: hidden[i] });
      other.appendChild(S.cardEl({ text: "search 1", stamp: T.day(0).stamp }));
      other.appendChild(S.cardEl({ text: "search 2", stamp: T.day(0).stamp }));
      document.body.insertBefore(other, document.body.firstChild);
      finished(await S.run(preview()), { scanned: 2 });
      finished(await S.run(options()), { deleted: 2, scanned: 2 });
      deletedAre(["one", "two"]);
      other.remove();
    }
  });

  T.test("a list that only comes into sight later is still read", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    var list = document.getElementById("list");
    list.style.display = "none";
    setTimeout(function () { list.style.display = ""; }, 4000);
    finished(await S.run(options()), { deleted: 2 });
  });

  T.test("a preview also stops when the tab moves to another page", async function () {
    S.build({ batches: pagesOf(T.day(0), [["one"], ["two"], ["three"], ["four"]]) });
    S.on("appended", function () {
      if (S.nextBatch === 2) {
        history.replaceState(null, "", "/page?hl=en");
      }
    });
    refused(await S.run(preview()), /page/i);
  });

  // ---- words ----

  T.test("words: any of them, any case, any spacing", async function () {
    S.build({
      batches: [
        S.group(T.day(0), [
          "Big GIVEAWAY today", "nice video", "First! again", "my giveaways rule",
          "check  out\n my   channel", "check my channel", "unrelated",
        ]),
      ],
    });
    var snap = await S.run(options({ include: ["giveaway", "first!", "Check out  my channel"] }));
    finished(snap, { deleted: 3, matched: 3, kept: 4, scanned: 7 });
    deletedAre(["Big GIVEAWAY today", "First! again", "check  out\n my   channel"]);
  });

  // each of `has` contains the word, none of `hasNot` does
  async function onlyWithWord(word, has, hasNot) {
    S.reset();
    S.build({ batches: [S.group(T.day(0), has.concat(hasNot))] });
    await S.run(options({ include: [word] }));
    T.sameSet(S.removedIds(), has, "deleted for the word " + JSON.stringify(word));
  }

  T.test("part of a longer word does not count", async function () {
    await onlyWithWord(
      "ian",
      ["Ian", "hi @ian_c!", "(IAN)", "Ian's idea", "that was ian\u2019s", "#ian", "ian-b", "brian and ian"],
      ["Italian", "Ianto", "Brian!", "ian2", "2ian", "i an", "\u00eeian", "ian\u0301"]
    );
    await onlyWithWord("won", ["I won!", "won, won"], ["I won't", "I won\u2019t do it", "wonder", "swon"]);
    await onlyWithWord("don't", ["don't", "I DON\u2019T know"], ["dont", "don"]);
    await onlyWithWord("19", ["on 19 May", "19!", "covid-19"], ["2019", "covid19", "190", "19th"]);
    await onlyWithWord("amour", ["l'amour", "L\u2019AMOUR"], ["glamour", "amours"]);
    await onlyWithWord("first!", ["first!", "First!!!", "first!now"], ["first", "unfirst!"]);
    await onlyWithWord("c++", ["c++ rocks", "C++17"], ["c+ +", "abc++"]);
    await onlyWithWord("\u043c\u0438\u0440", ["\u041c\u0418\u0420!"], ["\u043c\u0438\u0440\u043d\u044b\u0439", "\u043a\u0443\u043c\u0438\u0440"]);
  });

  T.test("in a script without spaces between the words, a word counts anywhere", async function () {
    await onlyWithWord("\u5988\u5988", ["\u6211\u7231\u5988\u5988\u505a\u7684\u83dc"], ["\u5988"]); // Chinese
    await onlyWithWord("\u30e9\u30fc\u30e1\u30f3", ["\u7f8e\u5473\u3057\u3044\u30e9\u30fc\u30e1\u30f3\u5c4b"], ["\u30e9\u30fc\u30e1"]); // Japanese
    await onlyWithWord("\uc5c4\ub9c8", ["\uc6b0\ub9ac \uc5c4\ub9c8\ub294"], ["\uc5c4"]); // Korean: endings are attached to the word
    await onlyWithWord("\u0e41\u0e21\u0e48", ["\u0e23\u0e31\u0e01\u0e41\u0e21\u0e48\u0e21\u0e32\u0e01"], ["\u0e41\u0e21"]); // Thai
    await onlyWithWord("line", ["LINE\u3067", "\u79c1\u306eline"], ["online", "liner"]);
    await onlyWithWord("2023", ["2023\u5e74"], ["12023\u5e74"]);
  });

  T.test("an emoji does not count as part of another one", async function () {
    var flag = "\ud83c\udff4"; // black flag; with letters nobody sees it becomes the flag of Scotland, of England
    var scotland = flag + "\udb40\udc67\udb40\udc62\udb40\udc73\udb40\udc63\udb40\udc74\udb40\udc7f";
    var england = flag + "\udb40\udc67\udb40\udc62\udb40\udc65\udb40\udc6e\udb40\udc67\udb40\udc7f";
    var pirates = flag + "\u200d\u2620\ufe0f";
    await onlyWithWord(scotland, ["go " + scotland], [england, pirates, flag]);
    await onlyWithWord(flag, ["a " + flag + "!"], [scotland, england, pirates]);
    var woman = "\ud83d\udc69";
    var family = "\ud83d\udc68\u200d" + woman + "\u200d\ud83d\udc67";
    await onlyWithWord(woman, [woman, "x" + woman + woman], [family, "\ud83d\udc68"]);
    await onlyWithWord(family, ["my " + family], [woman, family + "\u200d\ud83d\udc66"]);
    await onlyWithWord("\u2764", ["I \u2764\ufe0f you", "\u2764\u2764"], ["\u2764\ufe0f\u200d\ud83d\udd25"]); // heart on fire
    var ge = "\ud83c\udde9\ud83c\uddea"; // Germany; Bangladesh and Spain side by side have the same letters in the middle
    await onlyWithWord(ge, [ge, "\ud83c\uddeb\ud83c\uddf7" + ge], ["\ud83c\udde7\ud83c\udde9\ud83c\uddea\ud83c\uddf8"]);
    await onlyWithWord("1", ["1!"], ["1\ufe0f\u20e3"]);
  });

  T.test("a symbol is not the letters it is made of", async function () {
    await onlyWithWord("\u2139\ufe0f", ["\u2139\ufe0f more here"], ["i", "nice i", "I am"]); // the information emoji
    await onlyWithWord("\u2122", ["Lego\u2122"], ["tm", "10 tm"]);
    await onlyWithWord("\u24c2\ufe0f", ["\u24c2\ufe0f"], ["m", "M"]);
    await onlyWithWord("i", ["i!"], ["\u2139\ufe0f"]);
    await onlyWithWord("no", ["No."], ["\u2116 5", "n\u00ba"]);
    await onlyWithWord("\u2014", ["so \u2014 yes", "well\u2014known"], ["so - yes", "well-known", "so \u2013 yes"]); // the long dash
  });

  T.test("words are looked for in the item's own text, not in the video title", async function () {
    S.build({
      batches: [S.group(T.day(0), [{ text: "lovely", title: "Giveaway special" }, "giveaway please", "YouTube is nice"])],
    });
    await S.run(options({ include: ["giveaway", "commented", "details"] }));
    deletedAre(["giveaway please"]);
  });

  T.test("protective words win, wherever the card shows them", async function () {
    S.build({
      batches: [
        S.group(T.day(0), [
          "giveaway for MOM", { text: "giveaway 2", title: "Mom's birthday" }, "giveaway 3", { text: "hello", title: "something else" },
        ]),
      ],
    });
    finished(await S.run(options({ include: ["giveaway"], exclude: ["mom"] })), { deleted: 1, kept: 3 });
    deletedAre(["giveaway 3"]);
  });

  T.test("protective words are found when markup splits them", async function () {
    S.build({ batches: [S.group(T.day(0), [{ text: "one", title: "" }, "two"])] });
    var title = S.rec("one").el.querySelector("a[href]");
    ["Mon", "ster"].forEach(function (part) {
      title.appendChild(S.el("b")).textContent = part;
    });
    await S.run(options({ exclude: ["monster"] }));
    deletedAre(["two"]);
  });

  T.test("the name of an icon in a button protects nothing", async function () {
    S.build({ batches: [S.group(T.day(0), ["hello", "too close to call"])] });
    S.recs.forEach(function (rec) {
      rec.button.appendChild(S.el("i", { class: "google-material-icons" })).textContent = "close";
    });
    finished(await S.run(options({ exclude: ["close"] })), { deleted: 1, kept: 1 });
    deletedAre(["hello"]);
  });

  T.test("protective words alone delete everything else", async function () {
    S.build({ batches: [S.group(T.day(0), ["for mom", "hello", { text: "nice", title: "Mom cooks" }, "bye"])] });
    await S.run(options({ exclude: ["mom"] }));
    deletedAre(["hello", "bye"]);
  });

  T.test("words match across case, width, spacing and invisible characters", async function () {
    var pairs = [
      // text on the page, word typed by the user
      ["visit my\u200b channel", "my channel"],
      ["soft\u00adhyphen", "softhyphen"],
      ["zero\u2060width", "zerowidth"],
      ["\u202eflipped\u202c text", "flipped text"],
      ["\uff26\uff32\uff25\uff25 robux", "free robux"], // full-width letters
      ["\ud835\udcfc\ud835\udcfe\ud835\udceb4\ud835\udcfc\ud835\udcfe\ud835\udceb", "sub4sub"], // script letters
      ["\u210a\ud835\udcbe\ud835\udccb\u212f\ud835\udcb6\ud835\udccc\ud835\udcb6\ud835\udcce", "giveaway"], // some of them have been around for longer
      ["\uff76\uff9e\uff70\uff84\uff9e", "\u30ac\u30fc\u30c9"], // half-width kana
      ["STRASSE", "stra\u00dfe"],
      ["Gro\u00dfe Sache", "GROSSE"],
      ["GRU\u1e9e AN ALLE", "gru\u00df"], // there is a capital sharp s, too
      ["\u039f\u0394\u039f\u03a3 \u03bc\u03bf\u03c5", "\u03bf\u03b4\u03bf\u03c3"], // Greek sigma
      ["\u0130STANBUL", "istanbul"], // Turkish dotted I
      ["cafe\u0301 au lait", "caf\u00e9"], // accent written as a separate character
      ["I \u2764\ufe0f this", "i \u2764 this"],
      ["\u314b\u314b\u315c\u315c", "\u314b\u314b"], // single Korean letters, as in "haha"
      ["Dad\u2019s birthday", "dad's"], // the apostrophe a phone types
    ];
    S.build({
      batches: [
        S.group(T.day(0), pairs.map(function (pair) { return pair[0]; }).concat("nothing special")),
      ],
    });
    for (var i = 0; i < pairs.length; i++) {
      var what = JSON.stringify(pairs[i][1]);
      T.eq((await S.run(preview({ include: [pairs[i][1]] }))).matched, 1, "items containing " + what);
      T.eq((await S.run(preview({ exclude: [pairs[i][1]] }))).matched, pairs.length, "items left unprotected by " + what);
    }
  });

  T.test("accents: exact for deleting, ignored for protecting", async function () {
    S.build({ batches: [S.group(T.day(0), ["Beyonc\u00e9 rocks", "beyonce rocks", "\ub09c \uc88b\uc544", "hello"])] });
    T.eq((await S.run(preview({ include: ["beyonce"] }))).matched, 1, "containing beyonce");
    T.eq((await S.run(preview({ exclude: ["beyonce"] }))).matched, 2, "not protected by beyonce");
    T.eq((await S.run(preview({ exclude: ["beyonc\u00e9"] }))).matched, 2, "not protected by beyonc\u00e9");
    // a Korean syllable is not "part of" another one
    T.eq((await S.run(preview({ exclude: ["\ub098"] }))).matched, 4, "not protected by \ub098");
  });

  T.test("every letter of every alphabet protects its other case and its other spellings", async function () {
    var texts = [];
    var words = [];
    for (var code = 0x41; code < 0x1f000; code++) {
      if (code === 0xac00) {
        code = 0xe000; // thousands of Korean syllables, and halves of characters
      }
      var letter = String.fromCodePoint(code);
      [letter.toUpperCase(), letter.toLowerCase(), letter.normalize("NFD"), letter.normalize("NFC")].forEach(function (other, i, all) {
        if (other !== letter && all.indexOf(other) === i) {
          words.push("no" + words.length + " x" + letter + "x");
          texts.push("no" + texts.length + " x" + other + "x");
        }
      });
    }
    T.ok(texts.length > 4000, "only " + texts.length + " pairs to try");
    S.build({ batches: [S.group(T.day(0), texts.concat("hello"))] });
    finished(await S.run(options({ exclude: words })), { deleted: 1, kept: texts.length });
    deletedAre(["hello"]);
  });

  T.test("a protective word counts anywhere, also in a longer word", async function () {
    S.build({ batches: [S.group(T.day(0), ["what a moment", "MOMMY", "2mom4", { text: "x", title: "Mom's" }, "I \ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67 you", "hello"])] });
    await S.run(options({ exclude: ["mom", "\ud83d\udc69"] }));
    deletedAre(["hello"]);
  });

  T.test("quotes and dashes: exact for deleting, any kind for protecting", async function () {
    var pairs = [
      ["mom's", "mom\u2019s cooking"],
      ["mom\u2019s", "mom's cooking"],
      ["mom`s", "mom\u00b4s cooking"],
      ["well-known", "a well\u2013known fact"],
      ["well\u2014known", "a well-known fact"],
      ["2-3", "2\u22123 = \u22121"], // a real minus sign
      ['"the end"', "\u201cThe End\u201d"],
      ["\u00abthe end\u00bb", '"The End"'],
    ];
    for (var i = 0; i < pairs.length; i++) {
      S.reset();
      S.build({ batches: [S.group(T.day(0), [pairs[i][1], "hello"])] });
      await S.run(options({ exclude: [pairs[i][0]] }));
      T.eq(S.removedIds(), ["hello"], "deleted with the protective word " + pairs[i][0]);
    }
    S.build({ batches: [S.group(T.day(0), ["\u201cThe End\u201d", "a well\u2013known fact"])] });
    T.eq((await S.run(preview({ include: ['"the end"', "well-known"] }))).matched, 0, "containing the plain ones");
  });

  T.test("a protective word that is there exactly as typed always protects", async function () {
    // half-width kana: the second character changes the first one into another letter
    S.build({ batches: [S.group(T.day(0), ["\uff76\uff9e\uff70\uff84\uff9e", "hello"])] });
    T.eq((await S.run(preview({ include: ["\uff76"] }))).matched, 0, "containing the first character");
    T.eq((await S.run(preview({ exclude: ["\uff76"] }))).matched, 1, "not protected by the first character");
  });

  T.test("strokes, ligatures and vowel marks: exact for deleting, ignored for protecting", async function () {
    var pairs = [
      ["Pawe\u0142", "Pawel"],
      ["S\u00f8ren", "Soren"],
      ["\u0110\u1eb9p", "dep"],
      ["s\u0153ur", "soeur"],
      ["\u00c6ble", "aeble"],
      ["s\u0131k s\u0131k", "sik"], // Turkish: "often", and a word somebody may well want to delete
      ["\u0627\u0644\u0644\u0651\u0647", "\u0627\u0644\u0644\u0647"], // Arabic with and without a vowel mark
      ["\u0623\u062d\u0645\u062f", "\u0627\u062d\u0645\u062f"], // the same with a hamza
      ["\u05e9\u05b8\u05c1\u05dc\u05d5\u05b9\u05dd", "\u05e9\u05dc\u05d5\u05dd"], // Hebrew
    ];
    for (var way = 0; way < 2; way++) {
      var texts = pairs.map(function (pair) { return pair[way]; });
      S.build({ batches: [S.group(T.day(0), texts.concat("nothing special"))] });
      for (var i = 0; i < pairs.length; i++) {
        var word = pairs[i][1 - way].split(" ")[0];
        var what = JSON.stringify(word) + " and " + JSON.stringify(texts[i]);
        T.eq((await S.run(preview({ include: [word] }))).matched, 0, "deleted by " + what);
        T.eq((await S.run(preview({ exclude: [word] }))).matched, pairs.length, "not protected by " + what);
      }
    }
  });

  T.test("a page in another language: words are read from the text itself", async function () {
    S.build(Object.assign({ batches: [S.group(T.day(0), ["giveaway time", "hola", "otro"])] }, SPANISH));
    finished(await S.run(options({ include: ["giveaway"] })), { deleted: 1, kept: 2, unreadable: 0 });
    deletedAre(["giveaway time"]);
  });

  T.test("a page in another language: the button's own words are not the item's", async function () {
    S.build(Object.assign({ batches: [S.group(T.day(0), ["giveaway time", "hola"])] }, SPANISH));
    T.eq((await S.run(preview({ include: ["eliminar"] }))).matched, 0, "containing eliminar");
    T.eq((await S.run(preview({ exclude: ["eliminar"] }))).matched, 2, "not protected by eliminar");
  });

  T.test("a page in another language: a protective word in cut-off text still protects", async function () {
    S.build(
      Object.assign(
        {
          batches: [
            S.group(T.day(0), [
              { text: "giveaway for everyone who loves mom", shown: "giveaway for everyone" },
              { text: "giveaway for everyone else", shown: "giveaway for everyone" },
            ]),
          ],
        },
        SPANISH
      )
    );
    await S.run(options({ include: ["giveaway"], exclude: ["mom"] }));
    deletedAre(["giveaway for everyone else"]);
  });

  T.test("a page in another language: text that the button does not repeat is not used", async function () {
    var other = {
      text: "giveaway 2", // what the card shows
      label: function () {
        return "Eliminar el elemento de actividad hola"; // what its button says it deletes
      },
    };
    var bare = {
      text: "giveaway 3",
      label: function (text) {
        return text; // nothing says that this button deletes anything
      },
    };
    S.build(Object.assign({}, SPANISH, { batches: [S.group(T.day(0), ["giveaway 1", other, bare])] }));
    finished(await S.run(options({ include: ["giveaway"] })), { deleted: 1, kept: 2, unreadable: 2 });
    deletedAre(["giveaway 1"]);
  });

  T.test("no text can be read: a word filter refuses to start", async function () {
    var blind = Object.assign({}, SPANISH, { batches: [S.group(T.day(0), [{ text: "one", noTextEl: true }])] });
    S.build(blind);
    var snap = await S.run(options({ include: ["one"] }));
    refused(snap, /text/, "Spanish page");
    T.eq(snap.hint, "english", "hint on a Spanish page");

    S.build(Object.assign({}, blind, { lang: "en" }));
    snap = await S.run(options({ exclude: ["other"] }));
    refused(snap, /text/, "English page");
    T.eq(snap.hint, null, "hint on an English page");
  });

  T.test("no text can be read: deleting everything still works", async function () {
    S.build(Object.assign({}, SPANISH, { batches: [S.group(T.day(0), [{ text: "one", noTextEl: true }, { text: "two", noTextEl: true }])] }));
    finished(await S.run(options()), { deleted: 2 });
  });

  T.test("an item that cannot be read is kept and counted", async function () {
    var odd = {
      text: "giveaway hidden",
      noTextEl: true,
      label: function () {
        return "Remove";
      },
    };
    S.build({ batches: [S.group(T.day(0), ["giveaway 1", odd, "hello"])] });
    finished(await S.run(options({ include: ["giveaway"] })), { deleted: 1, kept: 2, unreadable: 1 });
    deletedAre(["giveaway 1"]);
  });

  T.test("text that loads a little late is still read", async function () {
    S.build({ batches: [S.group(T.day(0), ["hello", { id: "slow", text: "" }])] });
    setTimeout(function () {
      S.setText("slow", "giveaway after all");
    }, 1500);
    finished(await S.run(options({ include: ["giveaway"] })), { deleted: 1, unreadable: 0 });
    deletedAre(["slow"]);
  });

  // ---- dates ----

  T.test("dates: the first day is included, the last is not", async function () {
    S.build({
      batches: [
        S.group(T.date(2024, 1, 1), ["new year 2024"]),
        S.group(T.date(2023, 12, 31), ["last day"]),
        S.group(T.date(2023, 6, 1), ["middle"]),
        S.group(T.date(2023, 1, 1), ["first day"]),
        S.group(T.date(2022, 12, 31), ["day before"]),
      ],
    });
    finished(await S.run(options({ after: "2023-01-01", before: "2024-01-01" })), { deleted: 3, kept: 2, undated: 0 });
    deletedAre(["last day", "middle", "first day"]);
  });

  T.test("dates and words together", async function () {
    S.build({
      batches: [
        S.group(T.date(2023, 5, 5), ["giveaway a", "hello a"]),
        S.group(T.date(2022, 5, 5), ["giveaway b", "hello b"]),
      ],
    });
    await S.run(options({ include: ["giveaway"], before: "2023-01-01" }));
    deletedAre(["giveaway b"]);
  });

  T.test("an item only ever has its own date, never one from its surroundings", async function () {
    var today = T.day(0);
    function put(tag, attrs, text) {
      return S.node(function () {
        var node = S.el(tag, attrs);
        node.textContent = text;
        return node;
      });
    }
    function around(attrs, texts) {
      return S.node(function () {
        var box = S.el("section", attrs);
        texts.forEach(function (text) {
          box.appendChild(S.cardEl(text));
        });
        return box;
      });
    }
    var bare = S.group(today, ["one", "two"], { stamps: "none", header: false });
    var surroundings = {
      "a day heading": S.group(today, ["one", "two"], { stamps: "none" }),
      "a day heading with a data-date": S.group(today, ["one", "two"], { stamps: "header" }),
      "a date in a stray element": [put("div", {}, today.full)].concat(bare),
      "a data-date on an element before the items": [put("div", { "data-date": today.stamp }, "x")].concat(bare),
      "a data-date on a box around several items": [around({ "data-date": today.stamp }, ["one", "two"])],
      "items that are dates themselves": S.group(today, [{ text: "Today", textTag: "h3" }, { text: today.full, textTag: "h3" }], {
        stamps: "none",
        header: false,
      }),
    };
    for (var what in surroundings) {
      S.build({ batches: [surroundings[what]] });
      refused(await S.run(options({ after: today.iso })), /date/, what);
    }
    // a wrapper of its own around the card is fine, however deep the card sits in it
    S.build({ batches: [[around({ "data-date": today.stamp }, ["one"]), around({}, ["two"])]] });
    finished(await S.run(options({ after: today.iso })), { deleted: 1, undated: 1 });
    deletedAre(["one"]);
  });

  T.test("an item without a date stays undated when its neighbours go", async function () {
    S.build({
      batches: [
        S.group(T.day(0), ["today 1", { text: "whose day?", stamp: "" }, "today 2"])
          .concat(S.group(T.day(-1), [{ text: "yesterday 1", stamp: "" }])),
      ],
    });
    finished(await S.run(options({ after: T.day(0).iso })), { deleted: 2, undated: 2 });
    deletedAre(["today 1", "today 2"]);
  });

  T.test("a date that is filled in a little late is still read", async function () {
    S.build({ batches: [S.group(T.day(0), ["today 1", { text: "slow", stamp: "" }])] });
    setTimeout(function () {
      S.rec("slow").el.setAttribute("data-date", T.day(0).stamp);
    }, 1500);
    finished(await S.run(options({ after: T.day(0).iso })), { deleted: 2, undated: 0 });
  });

  T.test("impossible and future data-date values are ignored", async function () {
    var stamps = ["20991231", "20240230", "00000000", "19991231", "2024", "Dec 20", "2024-12-20", "202412201", ""];
    S.build({
      batches: [
        S.group(T.day(-1), stamps.map(function (stamp) { return { text: "stamp " + stamp, stamp: stamp }; })),
      ],
    });
    refused(await S.run(options({ after: "2005-02-14" })), /date/);
  });

  T.test("an item without a date is kept and counted", async function () {
    S.build({
      batches: [[].concat(S.group(T.day(0), ["lost"], { stamps: "none", header: false }), S.group(T.day(0), ["one", "two"]))],
    });
    finished(await S.run(options({ after: T.day(-1).iso })), { deleted: 2, kept: 1, undated: 1 });
    deletedAre(["one", "two"]);
  });

  T.test("no date can be read: a date filter refuses to start", async function () {
    S.build({ lang: "it", batches: [S.group(T.day(0), ["one", "two"], { stamps: "none", label: "Oggi" })] });
    var snap = await S.run(options({ after: "2020-01-01" }));
    refused(snap, /date/, "Italian page");
    T.eq(snap.hint, "english", "hint on an Italian page");
  });

  // ---- preview ----

  T.test("preview counts and clicks nothing", async function () {
    S.build({ batches: pagesOf(T.day(0), [["giveaway 1", "hello"], ["bye", "giveaway 2"], ["giveaway 3"]]) });
    S.showConsent("dialog"); // touching a dialog fails the test as well
    var snap = await S.run(preview({ include: ["giveaway"] }));
    finished(snap, { mode: "preview", scanned: 5, matched: 3, kept: 2, deleted: 0, attempts: 0, filtered: true, csvName: null });
    T.eq(S.clicks.length, 0, "delete clicks");
    T.eq(S.remaining().length, 5, "items left");
    T.eq(S.downloads.length, 0, "files saved");
  });

  T.test("preview can save the copy, still clicking nothing", async function () {
    S.build({ batches: pagesOf(T.day(0), [["giveaway 1", "hello"], ["giveaway 2"]]) });
    var snap = await S.run(preview({ include: ["giveaway"] }, { exportCsv: true }));
    finished(snap, { matched: 2, csvRows: 2 });
    T.eq(S.downloads.length, 1, "files saved");
    T.eq(T.parseCsv(S.downloads[0].text.slice(1)).rows.length, 3, "rows with the header");
    T.eq(S.clicks.length, 0, "delete clicks");
  });

  // ---- the copy ----

  T.test("copy first: the whole list is read and saved before the first delete", async function () {
    S.build({
      batches: [
        S.group(T.date(2024, 3, 1), [{ text: "giveaway 1", title: "Video A", time: "6:02 PM", href: "https://www.youtube.com/watch?v=a&lc=1" }, "hello"]),
        S.group(T.date(2024, 2, 1), ["bye"]),
        S.group(T.date(2023, 1, 9), [{ text: "giveaway 2", title: "Video B", time: "18:45", href: "https://www.youtube.com/watch?v=b&lc=2" }]),
      ],
    });
    var lastPage = null;
    S.on("appended", function () {
      lastPage = ++S.seq;
    });
    var snap = await S.run(options({ include: ["giveaway"] }, { exportCsv: true }));
    finished(snap, { deleted: 2, matched: 2, kept: 2, late: 0, csvRows: 2 });
    deletedAre(["giveaway 1", "giveaway 2"]);
    T.eq(S.downloads.length, 1, "files saved");
    var file = S.downloads[0];
    T.ok(lastPage < file.seq, "the file was saved before the last page was read");
    T.ok(file.seq < S.clicks[0].seq, "something was deleted before the file was saved");
    T.eq(file.name, snap.csvName, "file name in the summary");
    T.ok(/^youtube-comments-\d{4}-\d\d-\d\d-\d{4}\.csv$/.test(file.name), "file name " + file.name);
    T.ok(file.isBlobUrl && file.fetched !== null, "the link leads to the file");
    var csv = T.parseCsv(file.text.slice(1));
    T.eq(csv.error, null, "CSV problems");
    T.eq(
      csv.rows.map(function (row) { return row.slice(0, 5); }),
      [
        ["date", "time", "text", "video", "link"],
        ["2024-03-01", "6:02 PM", "giveaway 1", "Video A", "https://www.youtube.com/watch?v=a&lc=1"],
        ["2023-01-09", "18:45", "giveaway 2", "Video B", "https://www.youtube.com/watch?v=b&lc=2"],
      ],
      "rows"
    );
  });

  T.test("copy first: what turns up later is kept", async function () {
    S.build({ batches: [S.group(T.day(0), ["giveaway 1", "giveaway 2"])] });
    S.on("download", function () {
      S.addCard({ text: "giveaway 3", stamp: T.day(0).stamp });
      S.addCard({ text: "giveaway 1", id: "a second giveaway 1", stamp: T.day(0).stamp }, "end");
    });
    finished(await S.run(options({ include: ["giveaway"] }, { exportCsv: true })), { deleted: 2, late: 2, csvRows: 2 });
    deletedAre(["giveaway 1", "giveaway 2"]);
  });

  T.test("copy first: a late twin of an item is kept, even if nothing tells them apart", async function () {
    var twin = { text: "First!", title: "Live stream", token: "", stamp: T.day(0).stamp, href: "https://www.youtube.com/watch?v=a" };
    S.on("download", function () {
      S.addCard(Object.assign({ id: "late twin" }, twin));
    });
    var ids = [null, "the id of something that holds them all"];
    for (var i = 0; i < ids.length; i++) {
      S.build({ batches: [S.group(T.day(0), [twin, "other"])] });
      var list = document.getElementById("list");
      if (ids[i]) {
        list.setAttribute("data-token", ids[i]);
      }
      finished(await S.run(options({}, { exportCsv: true })), { deleted: 2, late: 1, csvRows: 2 });
      T.eq(S.remaining(), ["late twin"], "items left (" + ids[i] + ")");
      list.removeAttribute("data-token");
    }
  });

  T.test("the copy has all of a text that the card shows cut off", async function () {
    var long = { text: "a long story that goes on until the very end", shown: "a long story that goes on" };
    S.build(Object.assign({ batches: [S.group(T.day(0), [long, "short"])] }, SPANISH));
    finished(await S.run(preview({}, { exportCsv: true })), { csvRows: 2 });
    var rows = T.parseCsv(S.downloads[0].text.slice(1)).rows;
    T.ok(rows[1].join("\n").indexOf(long.text) !== -1, "the first row is " + JSON.stringify(rows[1]));
    T.eq(rows[2][2], "short", "text of the second row");
  });

  T.test("copy first: an item that changed after the copy is kept", async function () {
    S.build({ batches: [S.group(T.day(0), ["giveaway 1", "giveaway 2"])] });
    S.on("download", function () {
      S.setText("giveaway 2", "giveaway, edited");
    });
    finished(await S.run(options({}, { exportCsv: true })), { deleted: 1 });
    deletedAre(["giveaway 1"]);
  });

  T.test("copy first, nothing to delete: later arrivals are not deleted", async function () {
    // with no copy saved there must be nothing that may be deleted
    var cases = [
      { what: "empty history", batches: [[]], filters: {} },
      { what: "nothing matches", batches: [S.group(T.day(0), ["hello", "bye"])], filters: { include: ["giveaway"] } },
    ];
    for (var i = 0; i < cases.length; i++) {
      S.build({ batches: cases[i].batches });
      S.hooks = {};
      var added = false;
      S.on("snapshot", function (msg) {
        if (!added && (msg.phase === "delete" || msg.state === "done")) {
          added = true;
          S.addCard({ text: "giveaway too late", stamp: T.day(0).stamp });
        }
      });
      var snap = await S.run(options(cases[i].filters, { exportCsv: true }));
      finished(snap, { deleted: 0, matched: 0, csvName: null, stopped: false });
      T.eq(S.clicks.length, 0, cases[i].what + ": delete clicks");
      T.ok(!/stopped/i.test(S.chip().text), cases[i].what + ": the chip says " + S.chip().text);
    }
  });

  T.test("copy first: if the copy cannot be made, nothing is deleted", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    S.failCreateObjectURL = true;
    refused(await S.run(options({}, { exportCsv: true })), /copy/);
    T.eq(S.downloads.length, 0, "files saved");
  });

  T.test("the copy holds every kind of text safely", async function () {
    var texts = [
      'say "hi", ok', "a; b\tc", "=1+1", "+1", "-1", "@me", "\uff1dSUM(A1)", "caf\u00e9 \ud83d\ude00 \u65e5\u672c", "'quoted'", ",", '"',
    ];
    S.build({ batches: [S.group(T.date(2024, 3, 1), texts.map(function (text) { return { text: text, title: '=HYPERLINK("x")' }; }))] });
    await S.run(preview({}, { exportCsv: true }));
    var text = S.downloads[0].text;
    T.eq(text.charCodeAt(0), 0xfeff, "first character (marks the file as UTF-8)");
    var csv = T.parseCsv(text.slice(1));
    T.eq(csv.error, null, "CSV problems");
    T.eq(
      csv.rows.slice(1).map(function (row) { return row[2]; }),
      ['say "hi", ok', "a; b c", "'=1+1", "'+1", "'-1", "'@me", "'\uff1dSUM(A1)", "caf\u00e9 \ud83d\ude00 \u65e5\u672c", "'quoted'", ",", '"'],
      "texts"
    );
    csv.rows.slice(1).forEach(function (row) {
      T.eq(row.length, 6, "cells in a row");
      row.forEach(function (cell) {
        T.ok(!/^[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/.test(cell), "a spreadsheet would run the cell " + cell);
      });
    });
  });

  T.test("the copy can be saved again from the chip", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    await S.run(options({}, { exportCsv: true }));
    var chip = S.chip();
    T.ok(chip && chip.shown(chip.save), "there is no Save copy again button");
    chip.save.click();
    T.eq(S.downloads.length, 2, "files saved");
    T.eq(S.downloads[1].text, S.downloads[0].text, "the second file");
    T.eq(S.downloads[1].name, S.downloads[0].name, "the second file's name");
  });

  // ---- deleting ----

  T.test("deletes a long list, three at a time, each item once", async function () {
    var pages = [];
    for (var p = 1; p <= 5; p++) {
      pages.push(numbered("page " + p + " item", 8));
    }
    S.build({ batches: pagesOf(T.day(0), pages) });
    finished(await S.run(options()), { deleted: 40, skipped: 0, attempts: 40 });
    T.eq(S.remaining(), [], "items left");
    T.eq(S.clicks.length, 40, "delete clicks");
    T.eq(S.maxInFlight(), 3, "most deletions under way at once");
  });

  T.test("a match far down the list is found", async function () {
    var pages = [];
    for (var p = 1; p <= 12; p++) {
      pages.push(["hello " + p, "bye " + p]);
    }
    pages.push(["giveaway at last"]);
    S.build({ batches: pagesOf(T.day(0), pages) });
    finished(await S.run(options({ include: ["giveaway"] })), { deleted: 1, kept: 24 });
    // and the counts moved while there was nothing to delete
    var seen = {};
    S.snapshots.forEach(function (s) {
      seen[s.msg.kept] = true;
    });
    T.ok(Object.keys(seen).length >= 10, "the kept count was reported only as " + Object.keys(seen).join(", "));
  });

  T.test("keeps loading more of the list while deletions are under way", async function () {
    var pages = [];
    for (var p = 1; p <= 8; p++) {
      pages.push(["giveaway " + p, "hello " + p]);
    }
    S.build({ batches: pagesOf(T.day(0), pages) });
    var loadedAtFirst = null;
    S.on("removed", function () {
      loadedAtFirst = loadedAtFirst || S.nextBatch;
    });
    finished(await S.run(options({ include: ["giveaway"] })), { deleted: 8, kept: 8 });
    T.ok(loadedAtFirst >= 4, "pages loaded when the first deletion landed: " + loadedAtFirst);
  });

  T.test("a list that loads slowly is not taken for finished", async function () {
    var slow = { loadDelay: 12000, batches: pagesOf(T.day(0), [["one"], ["two"], ["three"]]) };
    S.build(slow);
    T.eq((await S.run(preview())).scanned, 3, "items the preview read");
    S.build(slow);
    finished(await S.run(options()), { deleted: 3 });
  });

  T.test("an item that will not delete is skipped after three tries", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", { text: "stuck", behavior: "stuck" }, "two", "three"])] });
    finished(await S.run(options()), { deleted: 3, skipped: 1 });
    T.eq(S.rec("stuck").clicks, 3, "clicks on the stuck item");
    T.eq(S.remaining(), ["stuck"], "items left");
  });

  T.test("a first try that fails is repeated", async function () {
    S.build({ batches: [S.group(T.day(0), [{ text: "one", failFirst: 1 }, "two"])] });
    finished(await S.run(options()), { deleted: 2, skipped: 0 });
    T.eq(S.rec("one").clicks, 2, "clicks on the item");
  });

  T.test("a removal that lands after its wait still counts", async function () {
    // the item goes while it is tried again, or when it has been given up on already
    var latencies = [20000, 55000];
    for (var i = 0; i < latencies.length; i++) {
      S.build({ serialize: false, batches: [S.group(T.day(0), [{ text: "slow", latency: latencies[i] }, "two"])] });
      finished(await S.run(options()), { deleted: 2, skipped: 0 });
      T.eq(S.rec("slow").clicks, i === 0 ? 2 : 3, "clicks on an item that takes " + latencies[i] + " ms");
    }
  });

  T.test("an item without a delete button is skipped", async function () {
    S.build({ batches: [S.group(T.day(0), [{ text: "no button", behavior: "nobutton" }, "one", "two"])] });
    finished(await S.run(options()), { deleted: 2, skipped: 1 });
    T.eq(S.remaining(), ["no button"], "items left");
  });

  T.test("no delete button anywhere: refuses to start", async function () {
    S.build({
      batches: [S.group(T.day(0), [{ text: "one", behavior: "nobutton" }, { text: "two", behavior: "nobutton" }])],
    });
    refused(await S.run(options()), /layout/);
  });

  T.test("an empty history ends cleanly", async function () {
    S.build({ batches: [[]] });
    finished(await S.run(options()), { deleted: 0, scanned: 0, attempts: 0 });
  });

  T.test("an item that changes before its turn is judged again", async function () {
    S.build({
      batches: [S.group(T.day(0), ["giveaway 1", "giveaway 2", "giveaway 3", "giveaway 4", "giveaway 5"])],
    });
    var changed = false;
    S.on("click", function () {
      if (!changed) {
        changed = true;
        S.setText("giveaway 4", "a note to self");
        S.setText("giveaway 5", "giveaway, edited");
      }
    });
    finished(await S.run(options({ include: ["giveaway"] })), { deleted: 4, kept: 1 });
    deletedAre(["giveaway 1", "giveaway 2", "giveaway 3", "giveaway 5"]);
    T.eq(S.rec("giveaway 4").clicks, 0, "clicks on the item that no longer matches");
  });

  T.test("an item that is still filling in is not deleted on half its text", async function () {
    S.build({ batches: [S.group(T.day(0), ["giveaway 1"]), S.group(T.day(0), [{ text: "giveaway 2", title: "" }])] });
    S.on("appended", function () {
      setTimeout(function () {
        S.rec("giveaway 2").el.querySelector(".SiEggd a").textContent = "Mom cooks";
      }, 700);
    });
    finished(await S.run(options({ include: ["giveaway"], exclude: ["mom"] })), { deleted: 1, kept: 1 });
    deletedAre(["giveaway 1"]);
  });

  T.test("an item that never stops changing is left alone", async function () {
    S.build({ batches: [S.group(T.day(0), ["giveaway 1", "giveaway 2"])] });
    var button = S.rec("giveaway 2").button;
    var reads = 0;
    var real = button.getAttribute;
    button.getAttribute = function (name) {
      return name === "aria-label" ? "Delete activity item giveaway " + ++reads : real.call(this, name);
    };
    finished(await S.run(options({ include: ["giveaway"] })), { deleted: 1, kept: 1, changed: 1 });
    T.eq(S.rec("giveaway 2").clicks, 0, "clicks on it");
    // not even by a run that deletes everything
    finished(await S.run(options()), { deleted: 0, kept: 1, changed: 1 });
    T.eq(S.rec("giveaway 2").clicks, 0, "clicks on it by a run without filters");
  });

  T.test("a tab in the background is not the end of the list", async function () {
    S.build({ batches: pagesOf(T.day(0), [["one"], ["two"], ["three"]]) });
    S.setHidden(true);
    await S.start(options());
    await T.sleep(120000);
    T.eq(window.__erasureRunning, true, "still running after two minutes in the background");
    T.eq(S.removedIds(), ["one"], "deleted in the background");
    S.setHidden(false);
    finished(await S.finished(), { deleted: 3 });
  });

  T.test("a preview in a background tab waits as well", async function () {
    S.build({ batches: pagesOf(T.day(0), [["one"], ["two"]]) });
    S.setHidden(true);
    await S.start(preview());
    await T.sleep(60000);
    T.eq(window.__erasureRunning, true, "still running after a minute in the background");
    S.setHidden(false);
    finished(await S.finished(), { scanned: 2 });
  });

  T.test("an unexpected error ends the run, with what was under way counted", async function () {
    S.build({ batches: [S.group(T.day(0), numbered("item", 9))] });
    S.on("removed", function () {
      if (S.removed.length === 1) {
        var real = document.querySelectorAll;
        document.querySelectorAll = function () {
          document.querySelectorAll = real;
          throw new Error("stand-in: something broke");
        };
      }
    });
    var snap = await S.run(options());
    T.eq(snap.state, "error", "state");
    T.ok(/something broke/.test(snap.detail), "the reason given was " + snap.detail);
    var clicked = S.clicks.length;
    await T.sleep(60000);
    T.eq(S.clicks.length, clicked, "clicks once the run had ended");
    T.eq(S.last().state, "error", "state a minute later");
    T.eq(S.last().deleted, S.removed.length, "deletions counted");
  });

  T.test("an error while an item is read ends the run instead of looping", async function () {
    S.build({ batches: [S.group(T.day(0), ["giveaway 1"])] });
    var button = S.rec("giveaway 1").button;
    var real = button.getAttribute;
    var reads = 0;
    button.getAttribute = function (name) {
      if (name === "aria-label" && ++reads > 2) {
        throw new Error("stand-in: cannot be read");
      }
      return real.call(this, name);
    };
    var snap = await S.run(options({ include: ["giveaway"] }));
    T.eq(snap.state, "error", "state");
    T.eq(S.clicks.length, 0, "delete clicks");
  });

  // ---- Stop ----

  T.test("Stop during a preview", async function () {
    S.build({ batches: pagesOf(T.day(0), [["one"], ["two"], ["three"], ["four"], ["five"]]) });
    var stoppedAt = null;
    S.on("appended", function () {
      if (S.nextBatch === 3) {
        stoppedAt = performance.now();
        T.eq(S.send({ type: "erasure:stop" }), { ok: true }, "answer to stop");
      }
    });
    var snap = await S.run(preview());
    finished(snap, { stopped: true });
    T.ok(snap.scanned >= 2 && snap.scanned < 5, "items checked: " + snap.scanned);
    T.ok(performance.now() - stoppedAt < 1000, "it took " + (performance.now() - stoppedAt) + " ms to stop");
  });

  T.test("Stop while reading for the copy: no file, nothing deleted", async function () {
    S.build({ batches: pagesOf(T.day(0), [["one"], ["two"], ["three"]]) });
    S.on("appended", function () {
      S.send({ type: "erasure:stop" });
    });
    finished(await S.run(options({}, { exportCsv: true })), { stopped: true, deleted: 0, csvName: null });
    T.eq(S.downloads.length, 0, "files saved");
    T.eq(S.clicks.length, 0, "delete clicks");
  });

  T.test("Stop while deleting: what was clicked is counted, nothing more is clicked", async function () {
    S.build({ batches: [S.group(T.day(0), numbered("item", 12))] });
    var stoppedAt = null;
    S.on("removed", function () {
      if (S.removed.length === 2) {
        S.send({ type: "erasure:stop" });
        stoppedAt = S.seq;
      }
    });
    var snap = await S.run(options());
    finished(snap, { stopped: true, deleted: S.clicks.length });
    T.eq(S.removed.length, S.clicks.length, "every click was carried out");
    T.eq(S.clicks.filter(function (c) { return c.seq > stoppedAt; }).length, 0, "clicks after Stop");
    T.ok(S.remaining().length >= 6, "items left: " + S.remaining().length);
  });

  T.test("Stop does not sit out a slow-down", async function () {
    S.build({ batches: [S.group(T.day(0), numbered("stuck", 4).map(function (text) { return { text: text, behavior: "stuck" }; }))] });
    await S.start(options());
    await T.waitFor(function () {
      return S.snapshots.some(function (s) { return /waiting (8|16|30)s/.test(s.msg.detail); });
    }, 600000, "a long slow-down");
    var at = performance.now();
    S.send({ type: "erasure:stop" });
    finished(await S.finished(), { stopped: true, deleted: 0 });
    T.ok(performance.now() - at <= 16000, "it took " + (performance.now() - at) + " ms to stop");
  });

  // ---- Google's one-time confirmation ----

  function answersConsent(name, role, how) {
    T.test("Google's confirmation is answered once: " + name, async function () {
      S.build({ batches: [S.group(T.day(0), ["one", "two", "three", "four"])] });
      var prepared = how.hidden ? S.showConsent(role, { real: true, hidden: true }) : null;
      var shown = false;
      S.on("click", function () {
        if (!shown) {
          shown = true;
          if (prepared) {
            prepared.reveal();
          } else {
            S.showConsent(role, { real: true });
          }
        }
      });
      finished(await S.run(options()), { deleted: 4, skipped: 0 });
      T.eq(S.consent, { confirmed: 1, cancelled: 0, checked: true }, "confirmation");
    });
  }
  answersConsent("role alertdialog", "alertdialog", {});
  answersConsent("role dialog, behind the page's permanent one", "dialog", {});
  answersConsent("already in the page, hidden", "dialog", { hidden: true });

  T.test("a dialog that was open before is not Google's confirmation", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    S.showConsent("dialog");
    finished(await S.run(options()), { deleted: 2 });
  });

  T.test("Google's confirmation is not answered once the run is to end", async function () {
    var ends = {
      "Stop": function () {
        S.send({ type: "erasure:stop" });
      },
      "the tab moved to another page": function () {
        history.replaceState(null, "", "/myactivity");
      },
      "an error": function () {
        var real = document.querySelectorAll;
        document.querySelectorAll = function () {
          document.querySelectorAll = real;
          throw new Error("stand-in: something broke");
        };
        document.body.appendChild(S.el("i")); // makes the script look at the page
      },
    };
    for (var end in ends) {
      S.reset();
      S.build({ batches: [S.group(T.day(0), numbered("item", 6))] });
      history.replaceState(null, "", "/page?page=youtube_comments");
      S.on("click", function () {
        if (S.clicks.length === 1) {
          S.gate = true; // Google deletes nothing until it has its answer
          setTimeout(ends[end], 300);
          setTimeout(function () { S.showConsent("dialog", { real: true }); }, 900);
        }
      });
      var snap = await S.run(options());
      T.eq(S.consentClicks, [], end + ": clicks in the dialog");
      T.eq([S.removedIds(), snap.deleted], [[], 0], end + ": deleted items, deletions counted");
      Array.prototype.forEach.call(document.querySelectorAll(".standin-consent"), function (dialog) { dialog.remove(); });
    }
  });

  T.test("a dialog that opens while a copy is read is not touched", async function () {
    S.build({ batches: pagesOf(T.day(0), [["one"], ["two"]]) });
    S.on("appended", function () {
      S.showConsent("alertdialog");
    });
    finished(await S.run(options({}, { exportCsv: true })), { deleted: 2 });
  });

  T.test("a dialog that opens once items are going is not Google's confirmation", async function () {
    S.build({ batches: [S.group(T.day(0), numbered("item", 6))] });
    S.on("removed", function () {
      if (S.removed.length === 2) {
        S.showConsent("dialog"); // the user opened something
      }
    });
    finished(await S.run(options()), { deleted: 6 });
  });

  T.test("Google's confirmation is answered again if it comes back", async function () {
    S.build({ serialize: false, batches: [S.group(T.day(0), ["one", "two", "three", "four", "five"])] });
    S.on("click", function () {
      if (S.clicks.length === 1 || S.clicks.length === 4) {
        S.showConsent("dialog", { real: true });
      }
    });
    finished(await S.run(options()), { deleted: 5, skipped: 0 });
    T.eq(S.consent.confirmed, 2, "confirmations");
  });

  T.test("after one confirmation, a dialog that says something else is not answered", async function () {
    S.build({ batches: [S.group(T.day(0), numbered("item", 12))] });
    S.on("click", function () {
      if (S.clicks.length === 1) {
        S.showConsent("dialog", { real: true });
      }
    });
    S.on("removed", function () {
      if (S.removed.length === 4) {
        // the user opened it
        var dialog = S.el("div", { role: "dialog", class: "standin-consent" });
        dialog.appendChild(S.el("p")).textContent = "Turn off YouTube History?";
        var label = dialog.appendChild(S.el("label"));
        label.appendChild(S.el("input", { type: "checkbox" }));
        label.appendChild(document.createTextNode("Delete older activity as well"));
        dialog.appendChild(S.el("button", { type: "button", "data-mdc-dialog-action": "ok" })).textContent = "Turn off";
        document.body.appendChild(dialog);
      }
    });
    finished(await S.run(options()), { deleted: 12 });
    T.eq(S.consent.confirmed, 1, "confirmations");
  });

  T.test("a dialog with a list of choices is not Google's confirmation", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", "two"])] });
    var opened = false;
    S.on("click", function () {
      if (opened) {
        return;
      }
      opened = true;
      // "Choose which activity to delete"
      var dialog = S.el("div", { role: "dialog", class: "standin-consent" });
      ["YouTube", "Search", "Maps"].forEach(function (product) {
        var label = dialog.appendChild(S.el("label"));
        label.appendChild(S.el("input", { type: "checkbox" }));
        label.appendChild(document.createTextNode(product));
      });
      dialog.appendChild(S.el("button", { type: "button", "data-mdc-dialog-action": "ok" })).textContent = "Delete all";
      document.body.appendChild(dialog);
    });
    finished(await S.run(options()), { deleted: 2 });
  });

  // ---- what the user sees ----

  T.test("the chip sits outside <body>, shows progress and goes quiet at the end", async function () {
    S.build({ batches: [S.group(T.day(0), ["one", "two", "three", "four"])] });
    var during = null;
    S.on("removed", function () {
      if (S.removed.length === 3) {
        setTimeout(function () {
          var chip = S.chip();
          during = chip && { text: chip.text, stop: chip.shown(chip.stop), save: chip.shown(chip.save) };
        }, 10);
      }
    });
    await S.run(options());
    T.eq(S.chips().map(function (c) { return c.underHtml; }), [true], "chips directly under <html>");
    T.ok(during && /3 deleted/.test(during.text), "during the run it said " + (during && during.text));
    T.eq(during && [during.stop, during.save], [true, false], "Stop shown, Save shown during the run");
    var chip = S.chip();
    T.ok(/done/i.test(chip.text) && /4 deleted/.test(chip.text), "at the end it said " + chip.text);
    T.eq([chip.shown(chip.stop), chip.shown(chip.save)], [false, false], "Stop shown, Save shown at the end");
  });

  T.test("the chip's Stop button stops the run", async function () {
    S.build({ batches: [S.group(T.day(0), numbered("item", 12))] });
    S.on("removed", function () {
      if (S.removed.length === 1) {
        S.chip().stop.click();
      }
    });
    finished(await S.run(options()), { stopped: true, deleted: S.clicks.length });
    T.ok(S.remaining().length >= 6, "items left: " + S.remaining().length);
  });

  // ---- talking to the popup ----

  T.test("status questions get the latest snapshot, options included", async function () {
    S.build({ batches: [S.group(T.day(0), ["giveaway", "hello"])] });
    var asked = options({ include: ["Giveaway", " hello  there "], after: "2020-01-31" }, { runId: "abc" });
    var final = await S.run(asked);
    T.eq(S.send({ type: "erasure:status" }), final, "answer");
    T.eq(S.send({ type: "something else" }), undefined, "answer to anything else");
    T.eq(final.type, "erasure:progress", "type");
    T.eq(final.runId, "abc", "run id");
    T.eq(
      final.options,
      {
        mode: "delete",
        page: "comments",
        exportCsv: false,
        filters: { include: ["Giveaway", "hello there"], exclude: [], after: "2020-01-31", before: null },
      },
      "options echoed"
    );
  });

  T.test("a run survives the extension being reloaded", async function () {
    S.build({ chrome: "throwing", batches: [S.group(T.day(0), ["one", "two"])] });
    await S.run(options());
    deletedAre(["one", "two"]);
  });
})();
