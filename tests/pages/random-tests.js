/* Random pages, random filters and random trouble: texts and dates change,
   cards come and go, the tab is hidden for a while, Google asks for its
   confirmation, Stop is pressed, the tab moves to another list. Every delete
   click is judged at the moment it happens, by the rules written down once
   more in shouldGo() below, independently of script.js.

   The seeds are fixed, so a failure can be repeated: its message names a
   runId such as "random-200003", and randomRun(200003) is that run alone. To
   look for new trouble, raise RUNS for a while. */
(function () {
  "use strict";

  var T = window.T;
  var S = T.page;

  var RUNS = 120; // per part
  var WORDS = ["giveaway", "hello", "mom", "first", "nice", "CAFE", "caf\u00e9", "win", "moment", "winner", "no-win"];

  [1, 2, 3, 4].forEach(function (part) {
    T.test("random pages, random trouble: never a wrong click, part " + part, async function () {
      for (var i = 0; i < RUNS && T.failures.length === 0; i++) {
        await randomRun(part * 100000 + i);
      }
    });
  });

  function generator(seed) {
    return function () {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }

  async function randomRun(seed) {
    var random = generator(seed);
    function chance(p) {
      return random() < p;
    }
    function below(n) {
      return Math.floor(random() * n);
    }
    function oneOf(list) {
      return list[below(list.length)];
    }

    // ---- the page ----

    var made = 0;
    function card() {
      var n = ++made;
      var spec = {
        kind: "card",
        id: "card " + n,
        text: oneOf(WORDS) + " " + oneOf(WORDS) + " #" + n,
        title: chance(0.15) ? "Mom cooks" : "video " + n,
        stamp: chance(0.08) ? "" : T.day(-below(12)).stamp,
      };
      if (chance(0.05)) {
        spec.behavior = oneOf(["stuck", "nobutton"]);
      }
      if (chance(0.08)) {
        spec.failFirst = 1;
      }
      if (chance(0.1)) {
        spec.latency = 100 + below(20000);
      }
      if (chance(0.1)) {
        spec.token = ""; // no id of its own
      }
      return spec;
    }
    var batches = [];
    for (var b = below(5); b >= 0; b--) {
      var batch = [];
      var size = below(9) + (batches.length ? 0 : 3);
      if (batches.length > 2 && batches[batches.length - 1].length + batches[batches.length - 2].length === 0) {
        size += 1; // three empty pages in a row would be the end of the list
      }
      for (; size > 0; size--) {
        batch.push(card());
      }
      batches.push(batch);
    }
    var page = { batches: batches, latency: 300, loadDelay: 200 + below(3000) };
    if (chance(0.2)) {
      page.lang = "es";
      page.label = function (text) {
        return "Eliminar el elemento de actividad " + text;
      };
    }
    S.reset();
    history.replaceState(null, "", "/page?page=youtube_comments");
    document.querySelectorAll(".standin-other").forEach(function (old) { old.remove(); });
    S.build(page);

    // the cards of another list: nobody may click them
    function otherList(attributes, n) {
      var box = S.el("div", Object.assign({ class: "standin-other" }, attributes));
      for (; n > 0; n--) {
        box.appendChild(S.cardEl(Object.assign(card(), { elsewhere: true })));
      }
      return box;
    }
    if (chance(0.15)) {
      document.body.insertBefore(otherList({ style: "display:none" }, 3), document.body.firstChild);
    }

    // ---- the run ----

    var filters = { include: null, exclude: null, after: null, before: null };
    if (chance(0.6)) {
      filters.include = chance(0.4) ? [oneOf(WORDS), oneOf(WORDS)] : [oneOf(WORDS)];
    }
    if (chance(0.5)) {
      filters.exclude = [oneOf(WORDS)];
    }
    if (chance(0.5)) {
      filters.after = T.day(-below(12)).iso;
    }
    if (chance(0.4)) {
      filters.before = T.day(1 - below(8)).iso;
    }
    if (filters.after && filters.before && filters.after >= filters.before) {
      filters.before = null;
    }
    var options = {
      mode: chance(0.2) ? "preview" : "delete",
      page: "comments",
      runId: "random-" + seed,
      exportCsv: chance(0.4),
      filters: filters,
    };
    var what = JSON.stringify(options);

    // ---- the rules, once more ----

    function plain(text) {
      return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    }
    function shouldGo(rec) {
      var spec = rec.spec;
      var own = spec.text.toLowerCase();
      var ownWords = own.split(/[ #-]+/).concat(own.split(/[ #]+/)); // "no-win" is one word, and two
      var shown = plain("YouTube " + spec.text + " Commented on " + spec.title + " 6:02 PM \u2022 Details");
      var day = spec.stamp.replace(/^(....)(..)(..)$/, "$1-$2-$3");
      return (
        !spec.elsewhere &&
        (!filters.include || filters.include.some(function (word) { return ownWords.indexOf(word.toLowerCase()) !== -1; })) &&
        (!filters.exclude || !filters.exclude.some(function (word) { return shown.indexOf(plain(word)) !== -1; })) &&
        (!filters.after || (day !== "" && day >= filters.after)) &&
        (!filters.before || (day !== "" && day < filters.before))
      );
    }
    function inTheCopy(rec) {
      return S.downloads.length > 0 && S.downloads[0].text.indexOf(rec.spec.text) !== -1;
    }

    var stopped = false;
    S.on("click", function (rec) {
      var which = " " + rec.id + ' ("' + rec.spec.text + '", ' + rec.spec.stamp + ', "' + rec.spec.title + '") in ' + what;
      T.ok(options.mode === "delete", "a preview clicked" + which);
      T.ok(shouldGo(rec), "clicked" + which);
      T.ok(!stopped, "clicked after Stop:" + which);
      T.ok(rec.clicks <= 3, "clicked " + rec.clicks + " times:" + which);
      T.ok(!options.exportCsv || inTheCopy(rec), "clicked, but not in the copy:" + which);
    });

    // ---- the trouble ----

    if (chance(0.15)) {
      var asked = false;
      S.on("click", function () {
        if (!asked) {
          asked = true;
          S.showConsent("alertdialog", { real: true });
        }
      });
    }
    var running = true;
    var vanished = 0; // cards that left the page after a click, but not because of it
    (async function () {
      while (made < 80) {
        await T.sleep(50 + below(4000));
        if (!running) {
          return;
        }
        var alive = S.recs.filter(function (rec) { return rec.el.isConnected && !rec.spec.elsewhere; });
        var rec = alive.length ? oneOf(alive) : null;
        var dice = random();
        if (dice < 0.3 && rec) {
          S.setText(rec.id, oneOf(WORDS) + " " + oneOf(WORDS) + " changed" + below(1000));
          rec.changed = true;
        } else if (dice < 0.35 && rec) {
          rec.spec.stamp = T.day(-below(12)).stamp;
          rec.el.setAttribute("data-date", rec.spec.stamp);
          rec.changed = true;
        } else if (dice < 0.45 && rec && !rec.pending) {
          vanished += rec.clicks > 0 ? 1 : 0;
          rec.el.remove();
        } else if (dice < 0.6) {
          S.addCard(card(), oneOf(["start", "end"]));
          S.recs[S.recs.length - 1].cameAt = performance.now();
        } else if (dice < 0.65) {
          S.setHidden(true);
          await T.sleep(below(9000));
          S.setHidden(false);
        } else if (dice < 0.75) {
          await T.sleep(30000); // a while of peace, or no run would ever end
        }
      }
    })();
    if (chance(0.15)) {
      setTimeout(function () {
        if (running) {
          S.send({ type: "erasure:stop" });
          stopped = true;
        }
      }, 500 + below(30000));
    }
    var moved = false;
    if (chance(0.1)) {
      setTimeout(function () {
        if (!running) {
          return;
        }
        // another list takes the place of this one, and a moment later the address changes
        moved = true;
        var list = document.getElementById("list");
        list.textContent = "";
        list.appendChild(otherList({}, 5));
        setTimeout(function () { history.replaceState(null, "", "/myactivity"); }, below(900));
      }, 500 + below(40000));
    }

    // ---- afterwards ----

    var snap = await S.run(options);
    running = false;
    var endedAt = performance.now();
    var clicks = S.clicks.length;
    var lastReport = S.snapshots[S.snapshots.length - 1].seq;
    var gone = S.removed.filter(function (removal) {
      return removal.seq < lastReport; // one may still land a moment later
    }).length;
    var pagesLoaded = S.nextBatch;
    S.setHidden(false);
    await T.sleep(60000);
    T.eq(S.clicks.length, clicks, "clicks a minute after the end of " + what);
    if (moved) {
      return; // it need not have noticed, if that was at the very end
    }
    if (snap.state === "error") {
      // nothing readable among the first cards, or no delete button on any of them
      T.ok(/could not read|page layout changed/.test(snap.detail), snap.detail + ", in " + what);
      T.eq(clicks, 0, "clicks of a run that refused to start, " + what);
      return;
    }
    T.eq(snap.state, "done", "state of " + what);
    T.eq(snap.matched + snap.kept, snap.scanned, "matched + kept of " + what);
    T.ok(
      snap.deleted >= gone && snap.deleted <= gone + vanished,
      "counted " + snap.deleted + " deletions, but " + gone + " were carried out (" + vanished + " more vanished), in " + what
    );
    if (stopped) {
      return;
    }
    T.eq(pagesLoaded, batches.length, "pages of the list that were loaded by " + what);
    S.recs.forEach(function (rec) {
      // what matched all along and was there in time must be gone now
      var inTime = !rec.changed && !(endedAt - rec.cameAt < 30000);
      if (options.mode === "delete" && rec.el.isConnected && inTime && shouldGo(rec) && !rec.spec.behavior) {
        T.ok(options.exportCsv && !inTheCopy(rec), "left over: " + rec.id + ' ("' + rec.spec.text + '") by ' + what);
      }
    });
  }
})();
