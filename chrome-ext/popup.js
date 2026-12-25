"use strict";

/* Popup for the YouTube Comment Deleter.

   The popup works on ONE tab: the active one. It reads that tab's URL (the
   activeTab grant from opening the popup makes tab.url readable - no "tabs"
   permission needed), works out which of the three YouTube history pages it
   is showing, and offers a single action for that page. Nothing can be
   started on any other page.

   A run is started by injecting two things into the tab's page, in order:
     1. a small function that leaves the run's options on
        window.__erasureOptions (mode, filters, copy on/off, run id) and
        says which page it ended up in
     2. script.js, which reads and clears them - into that same document and
        no other, so that a page that reloads in between can never get the
        script without its options
   Both land in this extension's isolated world for the page, so they share
   the same window object.

   While a run is going the script broadcasts "erasure:progress" snapshots
   and answers "erasure:status" queries; "erasure:stop" stops it. The popup
   only ever shows what the script reports. */

var DELETION_SCRIPT = "script.js";
var STORAGE_KEY = "erasure.filters.v1";
// how long a started run may take to report before it is called off
var START_TIMEOUT_MS = 10000;
var ELLIPSIS = "\u2026";
var DASH = "\u2014";

// the pages the deletion script may run on, and the words used for each
var PAGES = {
  comments: {
    param: "youtube_comments",
    // youtube.com redirects to the right My Activity page for the signed-in
    // channel (brand accounts get a /b/<id>/ path that a direct link lacks)
    open: "https://www.youtube.com/feed/history/comment_history",
    one: "comment",
    many: "comments",
    deleteAll: "Delete all comments" + ELLIPSIS,
    confirmAll: "Delete every comment in your history?",
  },
  live_chat: {
    param: "youtube_live_chat",
    open: "https://www.youtube.com/feed/history/live_chat_history",
    one: "live chat message",
    many: "live chat messages",
    deleteAll: "Delete all live chats" + ELLIPSIS,
    confirmAll: "Delete every live chat message in your history?",
  },
  posts: {
    param: "youtube_posts_activity",
    open: "https://myactivity.google.com/page?utm_source=my-activity&hl=en&page=youtube_posts_activity",
    one: "item",
    many: "items",
    deleteAll: "Delete all post activity" + ELLIPSIS,
    confirmAll: "Delete all of your activity on community posts?",
  },
};

var state = {
  tabId: null, // the active tab
  url: null, // the address it shows
  kind: null, // key of PAGES it is showing, or null
  snap: null, // latest progress snapshot from the script in that tab
  confirming: null, // the options the "are you sure" card asks about, or null
  starting: null, // run id we are waiting to hear back from, or null
  lastRunId: null, // run id of the last start from this popup
  startError: null, // message when a run could not be started
  stopping: false, // Stop was pressed, waiting for the script to wind down
  loaded: false, // first status answer received (avoids a flash of the wrong view)
};

function $(id) {
  return document.getElementById(id);
}

// screen readers read out every change of the live regions: only write news
function setText(node, text) {
  if (node.textContent !== text) {
    node.textContent = text;
  }
}

// the same for a <ul>: one item per line of text, hidden when there are none
function setList(list, lines) {
  while (list.children.length > lines.length) {
    list.removeChild(list.lastElementChild);
  }
  while (list.children.length < lines.length) {
    list.appendChild(document.createElement("li"));
  }
  lines.forEach(function (text, i) {
    setText(list.children[i], text);
  });
  list.hidden = lines.length === 0;
}

/* Which history page is this URL? Only the three "other activity" pages
   qualify. The main My Activity feed (all Google activity) and everything
   else must never match: the deletion script would happily work there. */
function pageKind(url) {
  var u;
  try {
    u = new URL(url);
  } catch (e) {
    return null;
  }
  if (u.protocol !== "https:" || u.host !== "myactivity.google.com") {
    return null;
  }
  // /page, /u/1/page (second signed-in account), /b/123/page (brand account), or both
  if (!/^\/(?:u\/\d+\/)?(?:b\/\d+\/)?page\/?$/.test(u.pathname)) {
    return null;
  }
  var shown = u.searchParams.getAll("page");
  for (var kind in PAGES) {
    if (shown.length === 1 && shown[0] === PAGES[kind].param) {
      return kind;
    }
  }
  return null;
}

// ---- the filter form ----

// zero-width spaces and the like: they come along when text is copied
var INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

// what separates two words, whatever the keyboard (the same in script.js)
var COMMAS = /[,\uff0c\u3001\u060c\ufe50\ufe51\uff64]/;

// "a, B ,a" -> ["a", "B"]: trimmed, blanks and repeats dropped
function splitWords(value) {
  var seen = Object.create(null);
  var out = [];
  String(value || "")
    .split(COMMAS)
    .forEach(function (part) {
      var word = part.trim().replace(/\s+/g, " ");
      var key = word.toLowerCase();
      if (word.replace(INVISIBLE, "").trim() && !seen[key]) {
        seen[key] = true;
        out.push(word);
      }
    });
  return out;
}

function readFilters() {
  return {
    include: splitWords($("includeWords").value),
    exclude: splitWords($("excludeWords").value),
    after: $("afterDate").value || null,
    before: $("beforeDate").value || null,
  };
}

function filterCount(f) {
  return (
    (f.include.length ? 1 : 0) +
    (f.exclude.length ? 1 : 0) +
    (f.after ? 1 : 0) +
    (f.before ? 1 : 0)
  );
}

/* A reason the form cannot be used as it stands, or null. Without these
   checks a run would quietly go ahead WITHOUT the filter the user thinks
   they set: a half-typed date reads as empty, and so does a field that
   holds nothing but commas. */
function formProblem() {
  var words = [$("includeWords"), $("excludeWords")];
  for (var i = 0; i < words.length; i++) {
    if (words[i].value !== "" && splitWords(words[i].value).length === 0) {
      return 'There is no word in "' + words[i].labels[0].textContent + '". Type one, or clear the field.';
    }
  }
  var dates = [$("afterDate"), $("beforeDate")];
  for (i = 0; i < dates.length; i++) {
    if (dates[i].validity.badInput) {
      return "Finish typing the date, or clear it.";
    }
    if (dates[i].validity.rangeUnderflow || dates[i].validity.rangeOverflow) {
      return "Check the year of the date: it has to be between " + dates[i].min.slice(0, 4) + " and " + dates[i].max.slice(0, 4) + ".";
    }
  }
  if (dates[0].value && dates[1].value && dates[0].value >= dates[1].value) {
    return "That date range is empty: the first date has to be earlier than the second.";
  }
  return null;
}

// what the script is told to do: the form as it stands now
function runOptions(mode) {
  var f = readFilters();
  return {
    mode: mode,
    page: state.kind,
    runId: Date.now() + "-" + Math.random().toString(36).slice(2, 10),
    exportCsv: $("exportCsv").checked,
    filters: {
      include: f.include.length ? f.include : null,
      exclude: f.exclude.length ? f.exclude : null,
      after: f.after,
      before: f.before,
    },
  };
}

// one comparable string per filter set, so a preview can be matched to the form
function canon(f) {
  f = f || {};
  function sorted(list) {
    return (list || [])
      .map(function (w) {
        return String(w).toLowerCase();
      })
      .sort();
  }
  return JSON.stringify([sorted(f.include), sorted(f.exclude), f.after || null, f.before || null]);
}

function formatDay(iso) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) {
    return String(iso);
  }
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

// the filters in words, for the confirm step
function describeFilters(f) {
  var parts = [];
  // in quotes, so that it shows where one word ends and the next one begins
  function list(words) {
    return words
      .map(function (word) {
        return "\u201c" + word + "\u201d";
      })
      .join(", ");
  }
  if (f.include.length) {
    parts.push("Containing any of: " + list(f.include));
  }
  if (f.exclude.length) {
    parts.push("Not mentioning: " + list(f.exclude));
  }
  if (f.after) {
    parts.push("Posted on or after " + formatDay(f.after));
  }
  if (f.before) {
    parts.push("Posted before " + formatDay(f.before));
  }
  return parts;
}

function saveForm() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        include: $("includeWords").value,
        exclude: $("excludeWords").value,
        after: $("afterDate").value,
        before: $("beforeDate").value,
        exportCsv: $("exportCsv").checked,
      })
    );
  } catch (e) {
    // storage unavailable: the form simply won't be remembered
  }
}

function loadForm() {
  var saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
  } catch (e) {
    saved = null;
  }
  if (!saved || typeof saved !== "object") {
    return;
  }
  $("includeWords").value = typeof saved.include === "string" ? saved.include : "";
  $("excludeWords").value = typeof saved.exclude === "string" ? saved.exclude : "";
  $("afterDate").value = typeof saved.after === "string" ? saved.after : "";
  $("beforeDate").value = typeof saved.before === "string" ? saved.before : "";
  $("exportCsv").checked = saved.exportCsv === true;
  // anything that will change what a run does, or prevent it, must be in plain sight
  if (filterCount(readFilters()) > 0 || $("exportCsv").checked || formProblem()) {
    $("filters").open = true;
  }
}

// ---- wording helpers ----

function num(n) {
  return Number(n || 0).toLocaleString();
}

function things(n, page) {
  return num(n) + " " + (Number(n) === 1 ? page.one : page.many);
}

function isRunning(snap) {
  return !!snap && (snap.state === "running" || snap.state === "scrolling");
}

function isFinished(snap) {
  return !!snap && (snap.state === "done" || snap.state === "error");
}

/* The finished preview of this page that describes exactly the filters now
   in the form, if there is one. Change a filter and it no longer applies. */
function previewFor(f) {
  var snap = state.snap;
  if (
    snap &&
    snap.state === "done" &&
    snap.mode === "preview" &&
    !snap.stopped &&
    snap.options &&
    snap.options.page === state.kind &&
    canon(snap.options.filters) === canon(f)
  ) {
    return snap;
  }
  return null;
}

// ---- rendering ----

function render() {
  if (!state.loaded) {
    return;
  }
  var page = state.kind ? PAGES[state.kind] : null;
  var snap = state.snap;
  var running = !!state.starting || isRunning(snap);
  var idle = !!page && !running;

  var rows = $("pages").querySelectorAll("li");
  for (var i = 0; i < rows.length; i++) {
    var here = rows[i].getAttribute("data-kind") === state.kind;
    var chip = rows[i].querySelector(".chip");
    rows[i].classList.toggle("here", here);
    chip.hidden = !here;
    setText(chip, running ? "running" : "this tab");
    rows[i].querySelector(".open").hidden = here;
    // the row is a button that opens its page: there is nothing to open here
    rows[i].querySelector(".page").disabled = here;
  }

  $("offPage").hidden = !!page || running;

  $("progressCard").hidden = !running;
  if (running) {
    renderProgress(snap);
  }

  var showResult = !running && (!!state.startError || isFinished(snap));
  $("resultCard").hidden = !showResult;
  if (showResult) {
    renderResult(snap);
  }

  $("confirmCard").hidden = !(idle && state.confirming);
  $("actionCard").hidden = !(idle && !state.confirming);
  $("filters").hidden = !(idle && !state.confirming);
  if (idle && !state.confirming) {
    renderControls(page);
  }
}

function renderProgress(snap) {
  var big;
  var meta = [];
  if (state.starting || !snap) {
    big = "Starting" + ELLIPSIS;
  } else if (snap.phase === "scan") {
    if (snap.mode === "preview") {
      big = snap.filtered ? num(snap.matched) + " matching" : num(snap.scanned) + " found";
      if (snap.filtered) {
        meta.push(num(snap.scanned) + " checked");
      }
    } else {
      big = "Saving a copy first";
      meta.push(num(snap.scanned) + " checked");
    }
    meta.push("going through your history" + ELLIPSIS);
  } else {
    big = num(snap.deleted) + " deleted";
    if (snap.skipped) {
      meta.push(num(snap.skipped) + " skipped");
    }
    if (snap.filtered) {
      meta.push(num(snap.kept) + " kept");
    }
    if (snap.detail && snap.state === "running") {
      meta.push(snap.detail);
    } else if (snap.state === "scrolling") {
      meta.push("loading more" + ELLIPSIS);
    }
  }
  if (state.stopping) {
    meta = ["Stopping" + ELLIPSIS];
  }
  setText($("progressBig"), big);
  setText($("progressMeta"), meta.join(" \u00b7 "));
  $("stopButton").disabled = !!state.starting || state.stopping;
}

function renderResult(snap) {
  var title;
  var lines = [];
  var bad = false;
  var ranOn = snap && snap.options && snap.options.page; // not necessarily what the tab shows by now
  var page = PAGES[ranOn] || { one: "item", many: "items" };
  function kept(n, because, becauseMany) {
    if (n > 0) {
      lines.push(num(n) + " kept because " + (n === 1 ? because : becauseMany));
    }
  }
  if (state.startError) {
    title = state.startError;
    bad = true;
  } else if (snap.state === "error") {
    title = "Stopped: something went wrong";
    lines.push(snap.detail || "See the page's console for details.");
    if (snap.deleted) {
      lines.push(num(snap.deleted) + " deleted before that");
    }
    bad = true;
  } else if (snap.mode === "preview") {
    title = snap.filtered
      ? num(snap.matched) + " of " + things(snap.scanned, page) + (snap.matched === 1 ? " matches" : " match")
      : things(snap.scanned, page) + " found";
    if (snap.stopped) {
      title = "Stopped early: " + title + " so far";
    }
    lines.push("Nothing was deleted.");
  } else {
    title = (snap.stopped ? "Stopped" : "Done") + " " + DASH + " " + num(snap.deleted) + " deleted";
    if (snap.skipped) {
      lines.push(num(snap.skipped) + " would not delete and " + (snap.skipped === 1 ? "was" : "were") + " skipped");
    }
    // those kept for another reason have a line of their own below
    kept(snap.kept - snap.undated - snap.unreadable - snap.late - snap.changed, "it did not match", "they did not match");
  }
  if (snap && !state.startError) {
    kept(snap.undated, "its date could not be read", "their dates could not be read");
    kept(snap.unreadable, "its text could not be read", "their text could not be read");
    kept(snap.changed, "it changed just before its turn", "they changed just before their turn");
    kept(
      snap.late,
      "it turned up after the copy was saved. Run it again to include it.",
      "they turned up after the copy was saved. Run it again to include them."
    );
    if (snap.csvName) {
      // the browser does not tell whether the file reached the disk
      lines.push(
        "Copy downloaded as " + snap.csvName + " (" + num(snap.csvRows) + (snap.csvRows === 1 ? " row" : " rows") +
          '). Not there? Use "Save copy again" at the bottom of the page.'
      );
    }
  }
  // the script could not read a non-English page: offer the English one
  $("englishButton").hidden = !(snap && !state.startError && snap.state === "error" && snap.hint === "english" && englishUrl());
  $("resultCard").classList.toggle("bad", bad);
  setText($("resultTitle"), title);
  setList($("resultLines"), lines);
}

/* The same history page with Google's interface language set to English, or
   null if that would change nothing (or this tab is not a history page).
   Word filters read an English label on each item, so this is the way out
   when they cannot. */
function englishUrl() {
  if (!state.kind || !state.url) {
    return null;
  }
  try {
    var u = new URL(state.url);
    if (u.searchParams.get("hl") === "en") {
      return null;
    }
    u.searchParams.set("hl", "en");
    return pageKind(u.href) === state.kind ? u.href : null;
  } catch (e) {
    return null;
  }
}

function renderControls(page) {
  var f = readFilters();
  var active = filterCount(f);
  var copy = $("exportCsv").checked;
  var problem = formProblem();
  var preview = active ? previewFor(f) : null;
  var del = $("deleteButton");
  var nothing = !!preview && preview.matched === 0;

  if (!active) {
    setText(del, page.deleteAll);
  } else if (nothing) {
    setText(del, "Nothing matches");
  } else if (preview) {
    setText(del, "Delete " + num(preview.matched) + " matching " + (preview.matched === 1 ? page.one : page.many) + ELLIPSIS);
  } else {
    setText(del, "Delete matching " + page.many + ELLIPSIS);
  }
  del.disabled = !!problem || nothing;

  setText(
    $("actionHint"),
    problem
      ? "Check the filters below first."
      : active
        ? "Only matches are deleted. You'll be asked to confirm."
        : "You'll be asked to confirm before anything is deleted."
  );

  var summary = [];
  if (active) {
    summary.push(active + (active === 1 ? " filter on" : " filters on"));
  }
  if (copy) {
    summary.push("copy on");
  }
  setText($("filterSummary"), summary.join(" \u00b7 "));

  $("filterError").hidden = !problem;
  setText($("filterError"), problem || "");
  $("previewButton").disabled = !!problem;
  setText(
    $("previewHint"),
    copy
      ? "Preview counts what matches, downloads the copy and deletes nothing."
      : "Preview counts what matches and deletes nothing."
  );
  $("clearFilters").disabled = !active && !copy && !problem;
}

// ask first; what is asked about is exactly what "yes" will start
function showConfirm() {
  var page = PAGES[state.kind];
  if (!page || formProblem()) {
    render(); // shows the problem
    return;
  }
  var options = runOptions("delete");
  var filters = describeFilters(readFilters());
  var active = filters.length > 0;
  $("confirmTitle").textContent = active ? "Delete the " + page.many + " that match?" : page.confirmAll;
  setList($("confirmFilters"), filters);
  $("confirmBody").textContent =
    "This removes them from YouTube for good. It can't be undone." +
    (options.exportCsv ? " A copy (CSV file) is downloaded first." : "");
  $("confirmGo").textContent = active ? "Delete matching" : "Delete all";
  state.confirming = options;
  render();
  $("confirmCancel").focus();
}

// ---- talking to the tab ----

function setRunOptions(options) {
  // runs in the tab (isolated world); script.js reads and clears this
  window.__erasureOptions = options;
  return location.href;
}

function failStart(message) {
  state.starting = null;
  state.startError = message;
  render();
}

function startRun(options) {
  if (state.tabId === null || state.kind !== options.page) {
    return;
  }
  var tabId = state.tabId;
  var runId = options.runId;
  state.confirming = null;
  state.startError = null;
  state.stopping = false;
  state.snap = null;
  state.starting = runId;
  state.lastRunId = runId;
  render();

  // the script reports as soon as it starts; give up if it never does
  setTimeout(function () {
    if (state.starting === runId) {
      failStart("Could not start: the page is not responding. Reload it and try again.");
    }
  }, START_TIMEOUT_MS);

  chrome.scripting
    .executeScript({ target: { tabId: tabId }, func: setRunOptions, args: [options] })
    .then(function (results) {
      if (state.starting !== runId) {
        return; // given up on: it must not start after all
      }
      var page = results && results[0];
      if (!page || pageKind(page.result) !== options.page) {
        failStart("Could not start: the tab has moved to another page.");
        return;
      }
      var target = { tabId: tabId };
      if (page.documentId) {
        target.documentIds = [page.documentId];
      }
      /* Not awaited: Chrome settles this promise only when the injected run
         ends, which can be hours away. A rejection matters only while we
         are still waiting for the run to announce itself. */
      return chrome.scripting.executeScript({ target: target, files: [DELETION_SCRIPT] });
    })
    .catch(function (e) {
      if (state.starting === runId) {
        failStart("Could not start on this page: " + ((e && e.message) || e));
      }
    });
}

/* Take a snapshot from the tab's script. While a start is pending, an older
   finished run in the same tab still answers status queries until the new
   script replaces it: that is not the answer we are waiting for. (An older
   run that is still going is: then the new start was ignored.) */
function acceptSnapshot(snap) {
  if (!snap || !snap.state) {
    return;
  }
  if (state.starting && snap.runId !== state.starting && !isRunning(snap)) {
    return;
  }
  state.starting = null;
  if (snap.runId === state.lastRunId) {
    state.startError = null; // it did start, only later than we waited
  }
  state.snap = snap;
  if (!isRunning(snap)) {
    state.stopping = false;
  }
  render();
}

// which page the tab shows; it can move on while the popup is open
function updateTab(tab) {
  var kind = pageKind(tab.url);
  if (kind !== state.kind) {
    state.confirming = null; // the question was about the other page
  }
  state.url = tab.url || null;
  state.kind = kind;
}

function poll() {
  chrome.tabs.get(state.tabId, function (tab) {
    if (!chrome.runtime.lastError && tab) {
      updateTab(tab);
      render();
    }
  });
  // the script runs in the page itself, never in a frame of it
  chrome.tabs.sendMessage(state.tabId, { type: "erasure:status" }, { frameId: 0 }, function (resp) {
    var gone = !!chrome.runtime.lastError || !resp;
    state.loaded = true;
    if (gone) {
      // no script in the tab (never started, or the page was reloaded)
      if (!state.starting && state.snap) {
        state.snap = null;
        state.stopping = false;
      }
    } else {
      acceptSnapshot(resp);
    }
    render();
  });
}

chrome.runtime.onMessage.addListener(function (msg, sender) {
  if (msg && msg.type === "erasure:progress" && sender && sender.tab && sender.tab.id === state.tabId) {
    acceptSnapshot(msg);
  }
});

// ---- wiring ----

$("version").textContent = "v" + chrome.runtime.getManifest().version;
// the same limits as in script.js: a year outside them is a slip of the keyboard
["afterDate", "beforeDate"].forEach(function (id) {
  $(id).min = "2005-01-01";
  $(id).max = new Date().getFullYear() + 1 + "-12-31";
});
loadForm();

["includeWords", "excludeWords", "afterDate", "beforeDate", "exportCsv"].forEach(function (id) {
  function changed() {
    saveForm();
    render();
  }
  $(id).addEventListener("input", changed);
  $(id).addEventListener("change", changed);
  // a half-typed date is no change yet, but it is a problem to point out
  $(id).addEventListener("keyup", render);
  $(id).addEventListener("blur", render);
});

$("clearFilters").addEventListener("click", function () {
  $("includeWords").value = "";
  $("excludeWords").value = "";
  $("afterDate").value = "";
  $("beforeDate").value = "";
  $("exportCsv").checked = false;
  saveForm();
  render();
});

/* A click anywhere on a row opens that row's history page in a new tab. The
   row of the page this tab already shows opens nothing, and neither does the
   second click of a double click: one tab is enough. */
$("pages").addEventListener("click", function (event) {
  var row = event.target.closest ? event.target.closest("li[data-kind]") : null;
  if (!row || event.detail > 1) {
    return;
  }
  var kind = row.getAttribute("data-kind");
  if (PAGES[kind] && kind !== state.kind) {
    chrome.tabs.create({ active: true, url: PAGES[kind].open });
  }
});

/* Chrome stops a popup at 600px, and with "Only delete some" open this one is
   taller than that. Opened by hand, the panel is scrolled into view, down to
   its Preview button. Opened because filters were remembered, the popup
   starts at its top like every other time. */
var filtersOpenedByHand = false;
$("filters").querySelector("summary").addEventListener("click", function () {
  filtersOpenedByHand = true;
});
$("filters").addEventListener("toggle", function () {
  if (filtersOpenedByHand && $("filters").open) {
    $("filters").scrollIntoView({ block: "nearest" });
  }
  filtersOpenedByHand = false;
});

$("deleteButton").addEventListener("click", showConfirm);

$("confirmCancel").addEventListener("click", function () {
  state.confirming = null;
  render();
  $("deleteButton").focus();
});

$("confirmGo").addEventListener("click", function () {
  if (state.confirming) {
    startRun(state.confirming);
  }
});

$("previewButton").addEventListener("click", function () {
  if (formProblem()) {
    render(); // shows the problem
    return;
  }
  startRun(runOptions("preview"));
});

$("englishButton").addEventListener("click", function () {
  var url = englishUrl();
  if (!url || state.tabId === null) {
    return;
  }
  // the page has to load again; the filters are remembered for next time
  chrome.tabs.update(state.tabId, { url: url }, function () {
    void chrome.runtime.lastError;
    window.close();
  });
});

$("stopButton").addEventListener("click", function () {
  if (state.tabId === null) {
    return;
  }
  state.stopping = true;
  render();
  chrome.tabs.sendMessage(state.tabId, { type: "erasure:stop" }, { frameId: 0 }, function () {
    void chrome.runtime.lastError; // nothing running any more is fine
  });
});

chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
  var tab = tabs && tabs[0];
  if (!tab) {
    state.loaded = true;
    render();
    return;
  }
  state.tabId = tab.id;
  updateTab(tab);
  poll();
  // broadcasts can be missed (popup just opened, tab reloaded): keep asking
  setInterval(poll, 1000);
});
