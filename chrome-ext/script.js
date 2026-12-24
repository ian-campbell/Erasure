(async function () {
  /* What this run should do. The popup leaves an options object on
     window.__erasureOptions just before injecting this file; someone
     pasting the script into the console can set it by hand first:

       window.__erasureOptions = {
         mode: "preview",                       // or "delete" (the default)
         exportCsv: true,                       // save a CSV copy first
         filters: {
           include: ["giveaway", "first!"],     // delete only items with any of these words
           exclude: ["keep"],                   // ...but never items that show any of these
           after: "2022-01-01",                 // posted on or after this day
           before: "2023-01-01",                // posted before this day
         },
       };

     Pasted with no options at all, the script does what it always did:
     delete everything on the list. The options are read once and cleared,
     so a later run never reuses them. */
  function takeOptions() {
    var raw = window.__erasureOptions;
    if (raw === undefined && typeof __erasureOptions !== "undefined") {
      raw = __erasureOptions; // typed into the console with let or const
    }
    window.__erasureOptions = undefined; // in case it cannot be deleted
    delete window.__erasureOptions;
    return raw;
  }

  /* Re-injection guard: clicking the popup's delete button again (or
     re-pasting the script) while a run is active must not start a second,
     interleaved loop. The whole body is inside this IIFE so a duplicate
     injection skips everything. */
  if (window.__erasureRunning) {
    console.log("erasure: already running, ignoring second start.");
    takeOptions(); // the ignored start's options must not leak into a later one
    return;
  }
  window.__erasureRunning = true;

  var RAW_OPTIONS = takeOptions();

  /* Injected by the popup, or pasted into the console? Google's own pages
     can have a chrome.runtime too; only an extension's script has an id. */
  var IS_EXTENSION =
    typeof chrome !== "undefined" && !!chrome && !!chrome.runtime && !!chrome.runtime.id;

  /* The mark a running script leaves on <html>. window.__erasureRunning is
     invisible to a script that does not share this one's variables: one
     pasted into the console, or one injected after the extension was updated
     in the middle of a run. The mark is visible to all of them. */
  var RUN_MARK = "data-erasure-running";

  /* The three history pages this works on: the name the popup uses -> the
     page= value in the address. Any other list on My Activity — the main
     feed above all — looks just the same to the selectors below, and
     emptying it by mistake would be a disaster. */
  var PAGES = {
    comments: "youtube_comments",
    live_chat: "youtube_live_chat",
    posts: "youtube_posts_activity",
  };

  // /page, /u/1/page (second signed-in account), /b/123/page (brand account), or both
  var PAGE_PATH = /^\/(?:u\/\d+\/)?(?:b\/\d+\/)?page\/?$/;

  // the history page at this address, or null
  function pageAt(url) {
    var u = new URL(url);
    var shown = u.searchParams.getAll("page");
    for (var name in PAGES) {
      if (shown.length === 1 && shown[0] === PAGES[name] && PAGE_PATH.test(u.pathname)) {
        return name;
      }
    }
    return null;
  }

  // the one the tab shows right now
  function pageNow() {
    return pageAt(location.href);
  }

  var PAGE = pageNow(); // the page this run was started on, and the only one it may touch

  /* The one this tab was loaded with. My Activity can also move from one
     list to another without loading a page, and then the address may belong
     to the new list while the items on show are still those of the old one. */
  function pageLoaded() {
    var loaded = performance.getEntriesByType("navigation")[0];
    return loaded ? pageAt(loaded.name) : PAGE;
  }

  /* All page selectors live here, each a list of candidates in order of
     preference: the first one that finds something is used. Semantic hooks
     (aria/role) come before Google's minified class names, which change on
     redeploys. `index` picks the Nth match (default 0; -1 = the last).

     NOTE aria-label matching is locale-limited (English UI only) — it is a
     resilience layer on top of the minified classes, not a replacement.

     Verified against the live My Activity comments page (July 2026):
     each comment is a card `div[role="listitem"][jsname="MFYZYe"]`
     (aria-label "Card showing an activity from YouTube") containing one
     `.YxbmAc` and exactly one delete button with
     aria-label "Delete activity item <comment text>". The action-menu
     layout (.VfPpkd-rymPhb-pZXsl) does not exist on this layout at all —
     it is kept only for the older/G-Suite variant. The minified X class
     also matches one non-item button elsewhere on the page, so it is only
     safe scoped within an item (which is how pick() uses it). */
  var SELECTORS = {
    // one activity item (a comment) in the My Activity list
    item: [
      { css: '[jsname="MFYZYe"]' }, // the activity card (verified 2026-07)
      { css: ".YxbmAc" }, // legacy inner container (original selector)
      { css: 'div[role="listitem"][aria-label*="activity" i]' }, // English-locale fallback
    ],
    // an item's own delete button
    deleteControl: [
      { css: 'button[aria-label^="delete activity item" i]' }, // English pages (verified 2026-07)
      { css: ".VfPpkd-rymPhb-pZXsl", index: 1 }, // "Delete" in the action menu (legacy layouts only)
      { css: 'button[aria-label*="delete" i]' },
      { css: ".VfPpkd-Bz112c-LgbsSe" }, // the "X" button, whatever the language
    ],
    /* One-time delete-confirmation dialog (Google shows it at most once per
       account, with a "don't ask again" checkbox). Best-effort: handled if
       it appears, never required. Selectors are unverified against a live
       dialog — it can't be re-triggered on an account that already
       confirmed it; the minified class comes from the project's original
       (pre-2026) handler. */
    consentDialog: [{ css: '[role="alertdialog"], [role="dialog"], dialog[open]' }],
    // the "don't ask again" checkbox inside the dialog
    consentCheckbox: [{ css: 'input[type="checkbox"]' }, { css: '[role="checkbox"]' }],
    // the dialog's confirm/OK action. clicking the wrong button here means
    // "Cancel" (a harmless stall + retry), so precise candidates come first
    consentButton: [
      { css: 'button[data-mdc-dialog-action="ok"]' }, // Material dialog's own "accept" hook
      { css: ".nCP5yc" }, // Material primary (filled) button, from the legacy handler
      { css: "button", index: -1 }, // structural: primary action is last in Material dialogs
    ],
  };

  // deletions kept in flight at once. Google's per-delete latency (~3 s
  // observed live) dominates a sequential run, so overlapping independent
  // deletes multiplies throughput when Google processes them in parallel
  // (and costs nothing when it serializes them). Automatically drops to 1
  // whenever the backoff is active; 1 = old sequential behavior.
  var CONCURRENCY = 3;

  // ms to wait for a clicked item to actually leave the DOM before counting
  // the attempt as failed. scaled by CONCURRENCY: Google has been observed
  // (July 2026 live run) to process an account's deletes one at a time at
  // ~3 s each, so with K clicks in flight the queue tail legitimately takes
  // ~K x 3 s to confirm — a fixed 5 s here causes false timeouts.
  var REMOVAL_TIMEOUT = 5000 * CONCURRENCY;

  // max ms to wait for infinite scroll to deliver more items after scrolling
  // at the end of the list. the moment new items are observed the loop
  // resumes — this is only the give-up fallback. useful for slow cpu/network.
  var NEW_ITEMS_TIMEOUT = 5000;

  // consecutive failed delete attempts before an item is skipped
  var FAILURE_LIMIT = 3;

  // consecutive empty re-checks (scroll + observe, NEW_ITEMS_TIMEOUT each)
  // that find nothing before declaring the run done
  var EMPTY_RECHECK_LIMIT = 3;

  // scroll for the next page (fire-and-forget) whenever fewer than this many
  // deletable items remain, so loading overlaps with the tail of deletions
  var LOW_WATER_MARK = 5;

  // adaptive backoff: when deletions time out (Google throttling or a slow
  // backend), wait between items and grow the wait; on success, shrink it.
  // steady state on a healthy connection is no artificial delay at all.
  var BACKOFF_INITIAL_MS = 1000; // first inter-item wait after a timeout
  var BACKOFF_GROWTH = 2; // multiply the wait by this on each further timeout
  var BACKOFF_MAX_MS = 30000; // never wait longer than this between items

  // a card whose text or date cannot be read yet (still rendering) is looked
  // at again on later passes; once it has been on the page this long (ms) and
  // still cannot be read, it is left alone for good
  var READ_SETTLE_MS = 3000;

  // a card is only clicked once it has been there and said the same for this
  // long (ms): one that is still filling in may yet turn out protected, and
  // when the tab moves to another list, that list can be on the page a moment
  // before the address changes
  var STABLE_MS = 1000;

  // a card that said something else this many times when its turn came is kept
  var CHANGE_LIMIT = 3;

  // how many loaded cards the start-up checks sample
  var SETUP_SAMPLE = 25;

  var CHIP_ID = "erasure-status-chip";

  var attemptCount = 0; // clicks on delete controls this run
  var deletedCount = 0; // confirmed removals
  var totalDeleteMs = 0; // summed click-to-removal time for confirmed removals

  var inFlight = new Set(); // items that were clicked and have not settled yet
  var failures = new WeakMap(); // item -> failed attempts so far
  var retryAt = new WeakMap(); // item without a delete button -> when to look again
  var unconfirmed = new Set(); // clicked, timed out, not (yet) seen to leave the page
  var skippedItems = new Set(); // given up on after FAILURE_LIMIT failures
  var emptyChecks = 0; // consecutive end-of-list re-checks that found nothing
  var backoffMs = 0; // current inter-item wait; 0 while deletions succeed
  var nextStartAt = 0; // performance.now() before which the backoff starts no deletion

  var deletingSince = null; // performance.now() when deleting began
  var stopRequested = false; // set by the popup's Stop button or the chip's
  var fatal = null; // an error that ends the run
  var wake = null; // ends the main loop's current wait early
  var currentState = "running"; // running | scrolling | done | error
  var currentDetail = "";
  var currentPhase = "scan"; // "scan" = only reading, nothing can be clicked | "delete"
  var stoppedByUser = false;
  var currentHint = null; // "english": reloading the page in English may help
  var lastReport = ""; // the last snapshot broadcast, to skip repeats

  // ---- filters, preview and the CSV copy ----
  var decisions = new WeakMap(); // card -> the keep/delete decision for it
  var firstSeen = new WeakMap(); // card -> when it was first looked at
  var changes = new WeakMap(); // card -> how often it had changed when its turn came
  var counts = newCounts();
  var csvRows = []; // one row per card that will be (or would be) deleted
  var csvName = null; // set once the copy has been handed to the browser
  var csvBlobUrl = null;
  var savedKeys = null; // fingerprints of the cards in the saved copy
  var savedCards = new WeakSet(); // the cards themselves
  var chip = null; // the on-page status chip

  function newCounts() {
    return {
      scanned: 0, // cards a final decision was made for
      matched: 0, // ...that match (would be / were deleted)
      kept: 0, // ...that do not match and are never clicked
      // some of the reasons a card is kept, counted because they may surprise:
      undated: 0, // a date filter is on and no date was readable
      unreadable: 0, // a word filter is on and no text was readable
      late: 0, // it turned up after the copy was saved
      changed: 0, // it kept changing whenever it was about to be deleted
    };
  }

  // messages go to the popup; a script pasted into the console has nobody to tell
  var hasExtensionMessaging = IS_EXTENSION && !!chrome.runtime.sendMessage;

  // an error the user should read as it is (anything else is reported as unexpected)
  function plainError(message) {
    var e = new Error(message);
    e.plain = true;
    return e;
  }

  // ---- text and days ----

  // characters that are part of a text but cannot be seen: zero-width
  // spaces, soft hyphens, direction marks, variation selectors, ...
  var INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

  // the same, but for those that make one emoji out of several characters:
  // without them, the flags of Scotland and of England are both a black flag
  var MEANINGLESS = /(?!\u200d\p{Extended_Pictographic}|[\u{e0020}-\u{e007f}])\p{Default_Ignorable_Code_Point}/gu;

  // letters and digits in another shape: full-width ones, half-width kana, and
  // the "mathematical" alphabets that fancy text is made of (a few of their
  // letters have places of their own)
  var OTHER_SHAPES =
    /[\uff01-\uff5e\uff65-\uff9f\u{1d400}-\u{1d7ff}\u2102\u210a-\u210e\u2110-\u2113\u2115\u2119-\u211d\u2124\u2128\u212c\u212d\u212f-\u2131\u2133\u2134]+/gu;

  // what separates two words in a list, whatever the keyboard
  var COMMAS = /[,\uff0c\u3001\u060c\ufe50\ufe51\uff64]/;

  function oneLine(text) {
    return String(text === null || text === undefined ? "" : text).replace(/\s+/g, " ").trim();
  }

  // the visible text of a node, whitespace collapsed
  function textOf(node) {
    return oneLine(node && node.textContent);
  }

  // the usual letters instead of their other shapes
  function plainShape(text) {
    return text.normalize("NFKC");
  }

  // upper and lower case, spacing, and accents typed apart from their letter
  function oneCase(text) {
    return oneLine(
      text
        .toLowerCase()
        // once up and down again: that makes "ss" of a sharp s. The Turkish i
        // without a dot is left out, it would come back with one: another letter
        .replace(/[^\u0131]+/g, function (part) {
          return part.toUpperCase().toLowerCase();
        })
        .replace(/\u03c2/g, "\u03c3") // the sigma at the end of a Greek word
        .replace(/i\u0307/g, "i") // the Turkish dotted I
        .normalize("NFC")
    );
  }

  /* Text as the words to delete are looked for in it. Upper and lower case,
     spacing, invisible characters and the shape of a letter make no
     difference. Everything else does, accents included, and a symbol is not
     the letters it shows: "tm" is not the trade mark sign. */
  function fold(text) {
    return oneCase(
      String(text)
        .replace(MEANINGLESS, "")
        .replace(OTHER_SHAPES, plainShape)
        .replace(/(\p{L})[\u2018\u2019\u02bc\u00b4`](?=\p{L})/gu, "$1'") // the apostrophe in "don't"
    );
  }

  /* A letter or digit in a script that puts spaces between its words.
     Chinese, Japanese, Thai, Lao, Khmer and Burmese do not, and Korean ties
     endings to its words, so that there is no telling where a word ends. */
  var LETTER =
    "(?![\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Bopo}\\p{scx=Hang}\\p{scx=Thai}\\p{scx=Laoo}\\p{scx=Khmr}\\p{scx=Mymr}])" +
    "[\\p{L}\\p{M}\\p{N}]";

  // a place in the middle of a word; "won't" is one, "mom's" is "mom" and an ending
  var INSIDE_WORD = new RegExp("(?<=" + LETTER + ")(?=" + LETTER + "|'t(?!" + LETTER + "))", "uy");

  /* Is `word` in `text` (both folded), and not just as a part of something
     else? "art" is not in "party", nor is one emoji in another that is made
     of several. In a script without spaces between the words it counts
     wherever it is. */
  function hasWord(text, word) {
    var characters = null; // as a reader sees them; each may consist of many
    function isEdge(at) {
      characters = characters || new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text);
      INSIDE_WORD.lastIndex = at;
      return at === text.length || (characters.containing(at).index === at && !INSIDE_WORD.test(text));
    }
    for (var at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
      if (isEdge(at) && isEdge(at + word.length)) {
        return true;
      }
    }
    return false;
  }

  // accents, and the vowel marks of Hebrew and Arabic
  var MARKS = /[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670]/g;

  // letters with a stroke and ligatures, which normalize() leaves as they are
  var PLAIN_LETTERS = {
    "\u00e6": "ae",
    "\u00f8": "o",
    "\u0111": "d",
    "\u0127": "h",
    "\u0131": "i",
    "\u0142": "l",
    "\u0153": "oe",
    "\u0167": "t",
  };

  /* Text as the protective words are looked for in it: anywhere, and as
     loosely as makes sense, because there a looser comparison can only ever
     keep more. Accents are ignored as well, so that "cafe" also protects the
     spelling with an accent, and so are the different kinds of quotes and
     dashes and everything invisible. */
  function foldLoose(text) {
    var plain = String(text)
      .replace(INVISIBLE, "")
      .normalize("NFD")
      .replace(/[\u00b4\u0384\u1fbd\u1fbf]/g, "'") // plainShape() would make an accent on a space of them
      // not single Korean letters: "\u314b\u314b\u315c" must not become a syllable
      .replace(/[^\u3131-\u318e]+/g, plainShape)
      .replace(/["\u201c-\u201f\u301d-\u301f\u00ab\u00bb\u05f4]/g, "''")
      .replace(/[\u2018-\u201b\u2032\u02b9-\u02bd`\u05f3]/g, "'")
      .replace(/[\u2010-\u2015\u2212]/g, "-");
    return oneCase(plain)
      .normalize("NFD")
      .replace(MARKS, "")
      .replace(/[\u00e6-\u0167]/g, function (letter) {
        return PLAIN_LETTERS[letter] || letter;
      })
      .normalize("NFC");
  }

  // year, month (1-12), day -> 20230131, or null if that is not a real date
  function dayNumber(y, m, d) {
    var probe = new Date(y, m - 1, d);
    if (probe.getFullYear() !== y || probe.getMonth() !== m - 1 || probe.getDate() !== d) {
      return null;
    }
    return y * 10000 + m * 100 + d;
  }

  // 20230131 -> "2023-01-31"
  function dayString(n) {
    if (n === null || n === undefined) {
      return "";
    }
    var s = String(n);
    return s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);
  }

  // the calendar day `offset` days after the one `date` falls on
  function dayOf(date, offset) {
    var d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + (offset || 0));
    return dayNumber(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  var FIRST_DAY = 20050101; // YouTube opened in 2005: nothing here can be older

  // ---- options ----

  /* Check and normalize the options. Anything unrecognized is an ERROR,
     never ignored: a mistyped filter that quietly fell back to "delete
     everything" is the worst thing this script could do. For the same
     reason a filter is either absent (or null) or says something: an empty
     list of words is an error, not "no filter". */
  function readOptions(raw) {
    var out = {
      mode: "delete",
      page: null,
      runId: null,
      exportCsv: false,
      include: [],
      exclude: [],
      after: null,
      before: null,
      error: null,
      echo: null,
    };
    function fail(message) {
      throw new Error(message);
    }
    // obj must be a plain { name: value } object with no other names than `allowed`
    function checkShape(obj, allowed, what) {
      var proto =
        typeof obj === "object" && obj !== null && !Array.isArray(obj) ? Object.getPrototypeOf(obj) : undefined;
      if (proto === undefined || (proto !== null && Object.getPrototypeOf(proto) !== null)) {
        fail(what + "s must be written as { name: value }");
      }
      for (var key in obj) {
        if (!Object.prototype.hasOwnProperty.call(obj, key) || allowed.indexOf(key) === -1) {
          fail("unknown " + what + ' "' + key + '"');
        }
        if (obj[key] === undefined) {
          fail(what + ' "' + key + '" has no value');
        }
      }
    }
    // a list of words, or one text with commas in between -> the words; null -> none
    function words(value, name, folded) {
      var result = [];
      if (value === undefined || value === null) {
        return result;
      }
      var list = value;
      if (typeof value === "string") {
        list = value.split(COMMAS).filter(function (word) {
          return /\S/.test(word);
        });
      }
      if (!Array.isArray(list) || list.length === 0) {
        fail('filter "' + name + '" must be a list of words');
      }
      for (var i = 0; i < list.length; i++) {
        var word = typeof list[i] === "string" ? oneLine(list[i]) : "";
        if (!oneLine(word.replace(INVISIBLE, "")) || !folded(word)) {
          fail('filter "' + name + '" contains something that is not a word');
        }
        result.push(word);
      }
      return result;
    }
    // "2023-01-31" -> 20230131; null -> no limit
    function day(value, name) {
      if (value === undefined || value === null) {
        return null;
      }
      var m = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
      var n = m ? dayNumber(+m[1], +m[2], +m[3]) : null;
      if (n === null) {
        fail('filter "' + name + '" must be a date written YYYY-MM-DD');
      }
      // "before next January" is a sensible thing to ask; 1924 or 2206 is a slip
      var lastYear = new Date().getFullYear() + 1;
      if (n < FIRST_DAY || +m[1] > lastYear) {
        fail('the year in filter "' + name + '" must be between 2005 and ' + lastYear);
      }
      return n;
    }
    try {
      if (raw === undefined) {
        if (IS_EXTENSION) {
          /* The popup always sends options. If they are missing, the page
             was replaced between the popup's two steps, and running anyway
             would turn a preview into "delete everything". */
          fail("they did not arrive, so nothing was touched. Start again");
        }
        raw = {};
      }
      checkShape(raw, ["mode", "page", "runId", "exportCsv", "filters"], "option");
      if (IS_EXTENSION) {
        /* The popup always sends these three. One that is not there was lost
           on the way, and doing without it could mean deleting everything. */
        ["mode", "page", "filters"].forEach(function (name) {
          if (raw[name] === undefined || raw[name] === null) {
            fail('"' + name + '" is missing');
          }
        });
      }
      if (raw.mode !== undefined) {
        if (raw.mode !== "delete" && raw.mode !== "preview") {
          fail('mode must be "delete" or "preview"');
        }
        out.mode = raw.mode;
      }
      if (raw.page !== undefined && raw.page !== null) {
        if (typeof raw.page !== "string" || !Object.prototype.hasOwnProperty.call(PAGES, raw.page)) {
          fail('page must be "comments", "live_chat" or "posts"');
        }
        out.page = raw.page;
      }
      if (raw.runId !== undefined && raw.runId !== null) {
        if (typeof raw.runId !== "string") {
          fail("runId must be text");
        }
        out.runId = raw.runId;
      }
      if (raw.exportCsv !== undefined) {
        if (typeof raw.exportCsv !== "boolean") {
          fail("exportCsv must be true or false");
        }
        out.exportCsv = raw.exportCsv;
      }
      var f = raw.filters === undefined ? {} : raw.filters;
      checkShape(f, ["include", "exclude", "after", "before"], "filter");
      var include = words(f.include, "include", fold);
      var exclude = words(f.exclude, "exclude", foldLoose);
      out.include = include.map(fold);
      out.exclude = exclude.map(function (word) {
        return { typed: word, loose: foldLoose(word) };
      });
      out.after = day(f.after, "after");
      out.before = day(f.before, "before");
      if (out.after !== null && out.before !== null && out.after >= out.before) {
        fail('the date range is empty ("after" must be earlier than "before")');
      }
      out.echo = {
        mode: out.mode,
        page: out.page,
        exportCsv: out.exportCsv,
        filters: {
          include: include,
          exclude: exclude,
          after: out.after === null ? null : f.after,
          before: out.before === null ? null : f.before,
        },
      };
    } catch (e) {
      out.error = e.message;
    }
    return out;
  }

  var OPTIONS = readOptions(RAW_OPTIONS);
  var MODE = OPTIONS.mode; // "delete" | "preview"
  var EXPORT = OPTIONS.exportCsv;
  var WORD_FILTER = OPTIONS.include.length > 0 || OPTIONS.exclude.length > 0;
  var DATE_FILTER = OPTIONS.after !== null || OPTIONS.before !== null;
  var FILTERED = WORD_FILTER || DATE_FILTER;
  // whether it matters what a card says (an unfiltered delete takes them all)
  var NEEDS_READ = FILTERED || EXPORT || MODE === "preview";
  // whether the whole list is read before (or instead of) deleting anything
  var READ_FIRST = EXPORT || MODE === "preview";
  if (!READ_FIRST) {
    currentPhase = "delete";
  }

  // ---- finding things on the page ----

  var winners = {}; // selector name -> the css that found something last

  function noteWinner(name, css) {
    if (winners[name] !== css) {
      winners[name] = css;
      console.debug("erasure: selector '%s' matched via %s", name, css);
    }
  }

  /* The first element matching `name`'s candidates inside `root`, tried in
     order, or null. */
  function pick(root, name) {
    var candidates = SELECTORS[name];
    for (var i = 0; i < candidates.length; i++) {
      var nodes = root.querySelectorAll(candidates[i].css);
      var index = candidates[i].index === -1 ? nodes.length - 1 : candidates[i].index || 0;
      if (nodes[index]) {
        noteWinner(name, candidates[i].css);
        return nodes[index];
      }
    }
    return null;
  }

  /* The element that carries `attribute` for this card: the card itself or
     the nearest one around it, or null. If that one holds other cards too, the
     value says nothing about this one, so that counts as null. */
  function holderOf(item, attribute) {
    var holder = item.closest("[" + attribute + "]");
    return holder && (holder === item || holder.querySelectorAll(itemCss()).length === 1) ? holder : null;
  }

  // everything the first successful candidate of `name` matches inside `root`
  function pickAll(root, name) {
    var candidates = SELECTORS[name];
    for (var i = 0; i < candidates.length; i++) {
      var nodes = root.querySelectorAll(candidates[i].css);
      if (nodes.length > 0) {
        noteWinner(name, candidates[i].css);
        return Array.prototype.slice.call(nodes);
      }
    }
    return [];
  }

  // all activity items on show. The page may hold others, out of sight: those
  // of the list that the tab showed before
  function allItems() {
    return pickAll(document, "item").filter(isVisible);
  }

  // the selector that currently finds items, for "is this a card?"
  function itemCss() {
    return winners.item || SELECTORS.item[0].css;
  }

  // a card nobody has looked at yet
  function hasUnseen() {
    return pickAll(document, "item").some(function (item) {
      return !firstSeen.has(item) && isVisible(item);
    });
  }

  // on show, not just present (works for position:fixed dialogs too)
  function isVisible(el) {
    return el.checkVisibility ? el.checkVisibility({ checkVisibilityCSS: true }) : el.getClientRects().length > 0;
  }

  // ---- reading a card ----

  // the pieces of text a card shows, in order; the text inside a button is
  // not among them: it is the name of an icon ("close"), the same on every card
  function textNodesOf(item) {
    var found = [];
    var walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (node.parentElement && !node.parentElement.closest("button")) {
        found.push(node);
      }
    }
    return found;
  }

  // the same as one readable line:
  // "YouTube | nice video | Commented on Some Title | 6:02 PM * Details"
  function linesOf(item, nodes) {
    var parts = [];
    var lastBlock = null;
    nodes.forEach(function (node) {
      var t = oneLine(node.nodeValue);
      if (!t) {
        return;
      }
      var block = node.parentElement;
      // fragments of one line of text (plain words + a link) stay together
      while (block !== item && /^(A|SPAN|B|I|EM|STRONG|U|FONT)$/.test(block.tagName) && block.parentElement) {
        block = block.parentElement;
      }
      if (parts.length && block === lastBlock) {
        parts[parts.length - 1] += " " + t;
      } else {
        parts.push(t);
      }
      lastBlock = block;
    });
    return parts.join(" | ");
  }

  /* The item's own text (the comment / chat message), read from the very
     button that would be clicked. Returns { text, raw, rest }:
       text — the item's text, ONLY when it could be read with certainty
              ("" otherwise). Include words are looked for nowhere else, so
              on a page this cannot read they match nothing.
       raw  — the button's whole label, whatever the language; good enough
              for the CSV copy, never a reason to delete anything.
       rest — the label from the text onwards, for the protective words: a
              card may show a long text cut off that the label has in full.

     Two ways to be certain:
     1. the delete button's English label, "Delete activity item <text>"
        (verified on the live page, July 2026);
     2. on a page in another language the label has a prefix this script
        cannot recognize, so the text is taken from the card's text
        element instead (class QTGV3c — a build artifact, but reported
        unchanged on this page from 2024 through 2026) and accepted only
        if the delete button's label contains exactly that text. Two
        independent places agreeing is the certainty. */
  function readLabel(item) {
    var control = pick(item, "deleteControl");
    var raw = control ? oneLine(control.getAttribute("aria-label")) : "";
    var english = /^delete activity item(?: (.*))?$/i.exec(raw);
    if (english) {
      var own = english[1] || "";
      return { text: own, raw: raw, rest: own };
    }
    var shown = item.querySelectorAll(".QTGV3c");
    var text = shown.length === 1 ? textOf(shown[0]) : "";
    var at = text ? raw.indexOf(text) : -1;
    if (at !== -1 && text.length < raw.length) {
      return { text: text, raw: raw, rest: raw.slice(at) };
    }
    return { text: "", raw: raw, rest: raw };
  }

  /* The day an item was posted, as 20241220, or null when it cannot be read.

     Google attaches it to every entry: each card sits inside a wrapper of
     its own carrying data-date="20241220" (reported for the comments and
     live chat pages by several independent tools, 2024-2026; it does not
     depend on the page's language). A value that is not a real day, or lies
     in the future, is ignored rather than trusted.

     The day headings of the list ("Today", "Dec 20") are deliberately not
     used. Which of them a card belongs to is a guess once cards come and go,
     and a wrong day deletes the wrong item. No date of its own = unknown =
     never deleted by a date filter. */
  function readDay(item) {
    var holder = holderOf(item, "data-date");
    var m = holder ? /^(\d{4})(\d{2})(\d{2})$/.exec(holder.getAttribute("data-date")) : null;
    var day = m ? dayNumber(+m[1], +m[2], +m[3]) : null;
    // tomorrow is possible: the page may be in another time zone than the computer
    return day !== null && day >= FIRST_DAY && day <= dayOf(new Date(), 1) ? day : null;
  }

  // the YouTube link an item points at (the video the comment was left on)
  function readLink(item) {
    var links = item.querySelectorAll("a[href]");
    var first = null;
    for (var i = 0; i < links.length; i++) {
      var href = links[i].href || "";
      if (/^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|youtu\.be)(\/|$)/i.test(href)) {
        // prefer the link that carries a title over a bare thumbnail link
        if (textOf(links[i])) {
          return { href: href, title: textOf(links[i]) };
        }
        first = first || { href: href, title: "" };
      }
    }
    return first || { href: "", title: "" };
  }

  // the time of day at the foot of a card ("6:02 PM * Details"), for the copy only
  function readTime(details) {
    var lines = details.split(" | ");
    for (var i = lines.length - 1; i >= 0; i--) {
      var m = /^([^\u2022]{0,20}\d{1,2}[:.]\d{2}[^\u2022]{0,20})\u2022/.exec(lines[i]);
      if (m) {
        return m[1].trim();
      }
    }
    return "";
  }

  // everything about a card the filters and the CSV copy need
  function readCard(item) {
    var label = readLabel(item);
    var day = readDay(item);
    var nodes = textNodesOf(item);
    var details = linesOf(item, nodes);
    var link = readLink(item);
    // once more without anything in between: markup can split a word in two
    var joined = nodes
      .map(function (node) {
        return node.nodeValue;
      })
      .join("");
    // Google's own id for the entry, when the card's wrapper carries one
    var holder = holderOf(item, "data-token");
    var token = holder ? holder.getAttribute("data-token") : "";
    return {
      text: label.text, // "" unless it could be read with certainty
      raw: label.raw,
      cutOff: label.text !== "" && label.rest !== label.text, // the label may have more of the text
      everything: label.rest + " " + details + " " + joined, // where protective words are looked for
      day: day,
      time: readTime(details),
      video: link.title,
      link: link.href,
      details: details,
      token: token,
      // identifies the item across the scan and the delete phase
      key: token + "\n" + label.raw + "\n" + details + "\n" + (day === null ? "" : day),
    };
  }

  // ---- deciding ----

  /* Decide whether a card is to be deleted. `final` is false while the
     card looks unfinished (nothing readable yet): it is then looked at
     again later instead of being judged on missing information.

     The rule throughout: when in doubt, keep. A card is only a match when
     everything a filter needs was actually read and passed. */
  function decide(item) {
    var now = performance.now();
    var d = { match: false, final: true, why: "", at: now, key: "", card: null };
    if (!firstSeen.has(item)) {
      firstSeen.set(item, now);
    }
    if (!NEEDS_READ) {
      d.key = readLabel(item).raw; // enough to notice another item in the same card
      d.match = true;
      return d;
    }
    var card = (d.card = readCard(item));
    d.key = card.key;
    var loaded = now - firstSeen.get(item) >= READ_SETTLE_MS;
    if (WORD_FILTER) {
      if (!card.text) {
        d.why = "unreadable";
        d.final = loaded;
        return d;
      }
      var own = fold(card.text);
      if (
        OPTIONS.include.length > 0 &&
        !OPTIONS.include.some(function (word) {
          return hasWord(own, word);
        })
      ) {
        d.why = "no word";
        return d;
      }
      /* Protective words are looked for in everything the card shows
         (the video title included), not just the item's own text: the
         wider net can only ever keep more. So does looking twice: a word
         that is there just as it was typed protects, whatever foldLoose()
         makes of it. */
      var loose = OPTIONS.exclude.length > 0 ? foldLoose(card.everything) : "";
      if (
        OPTIONS.exclude.some(function (word) {
          return loose.indexOf(word.loose) !== -1 || card.everything.indexOf(word.typed) !== -1;
        })
      ) {
        d.why = "protected";
        return d;
      }
    }
    if (DATE_FILTER) {
      if (card.day === null) {
        d.why = "undated";
        d.final = loaded;
        return d;
      }
      if (OPTIONS.after !== null && card.day < OPTIONS.after) {
        d.why = "too old";
        return d;
      }
      if (OPTIONS.before !== null && card.day >= OPTIONS.before) {
        d.why = "too new";
        return d;
      }
    }
    /* Once a copy is saved, only what is IN the copy may be deleted. Without
       an id of its own, a later item may look exactly like one that is. */
    if (savedKeys && !(savedKeys.has(card.key) && (card.token || savedCards.has(item)))) {
      d.why = "late";
      return d;
    }
    d.match = true;
    return d;
  }

  function tally(d, sign) {
    counts.scanned += sign;
    if (d.match) {
      counts.matched += sign;
    } else {
      counts.kept += sign;
      if (d.why === "undated" || d.why === "unreadable" || d.why === "late" || d.why === "changed") {
        counts[d.why] += sign;
      }
    }
  }

  // remember and count a final decision
  function settleOn(item, d) {
    d.card = null; // only the copy needs it, and there can be many thousands
    decisions.set(item, d);
    tally(d, +1);
  }

  // the remembered decision for a card, made (and counted) on first sight
  function judge(item) {
    var d = decisions.get(item);
    if (!d) {
      d = decide(item);
      if (d.final) {
        settleOn(item, d);
      }
    }
    return d;
  }

  /* Look at a card again right before it is clicked. If Google re-used the
     element for a different item, or the text changed, the remembered
     decision is stale — and a stale "delete" is the one mistake that
     cannot be taken back. Returns true only if the card still says exactly
     what it said when it was judged. Otherwise it is judged afresh and its
     turn comes again once the new reading has stood for STABLE_MS too; a
     card that keeps changing is left alone. */
  function stillMatches(item) {
    var before = decisions.get(item);
    var now = decide(item);
    if (now.match && now.key === before.key) {
      return true;
    }
    tally(before, -1);
    decisions.delete(item);
    var times = (changes.get(item) || 0) + 1;
    changes.set(item, times);
    if (now.match && times >= CHANGE_LIMIT) {
      now.match = false;
      now.why = "changed";
    }
    if (now.final) {
      settleOn(item, now);
    }
    console.log("erasure: an item changed before it could be deleted — judging it again");
    return false;
  }

  /* Judge (and count) every card on the page that was not judged before.
     Returns how many are still waiting to be deleted. */
  function look() {
    sweepLateRemovals();
    var waiting = allItems().filter(function (item) {
      return judge(item).match && !inFlight.has(item) && !skippedItems.has(item);
    }).length;
    report();
    return waiting;
  }

  // the first card whose turn it is to be deleted, checked just now
  function nextItem() {
    var items = allItems();
    for (var j = 0; j < items.length; j++) {
      var item = items[j];
      if (inFlight.has(item) || skippedItems.has(item) || performance.now() < (retryAt.get(item) || 0)) {
        continue;
      }
      var d = judge(item);
      if (d.match && performance.now() - d.at >= STABLE_MS && stillMatches(item)) {
        return item;
      }
    }
    return null;
  }

  /* The whole list is on the page now: read it once more from the top. What
     was judged while the page was still filling in is judged on what it says
     now, and the counts and the copy are made of these readings alone. */
  function readAgain() {
    decisions = new WeakMap();
    counts = newCounts();
    csvRows = [];
    allItems().forEach(function (item) {
      var d = decide(item);
      if (d.match && EXPORT) {
        csvRows.push(d.card);
        savedCards.add(item);
      }
      settleOn(item, d); // what is still unreadable by now is kept for good
    });
  }

  // ---- the CSV copy ----

  function csvCell(value) {
    var s = value === null || value === undefined ? "" : String(value);
    s = s.replace(/\r\n?/g, "\n");
    // a cell that starts like a formula would be run by a spreadsheet
    if (/^[=+\-@\t\n\uff1d\uff0b\uff0d\uff20]/.test(s)) {
      s = "'" + s;
    }
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function buildCsv(rows) {
    var lines = ["date,time,text,video,link,details"];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      lines.push(
        [
          csvCell(dayString(r.day)),
          csvCell(r.time),
          csvCell(r.text || r.raw),
          csvCell(r.video),
          csvCell(r.link),
          csvCell(r.details + (r.cutOff ? " | " + r.raw : "")),
        ].join(",")
      );
    }
    // the BOM makes spreadsheet programs read the file as UTF-8
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }

  function csvFileName() {
    var now = new Date();
    function two(n) {
      return (n < 10 ? "0" : "") + n;
    }
    return (
      PAGES[PAGE].replace(/_/g, "-") + "-" + dayString(dayOf(now)) + "-" + two(now.getHours()) + two(now.getMinutes()) + ".csv"
    );
  }

  /* Hand the copy to the browser as a download. No "downloads" permission
     is involved, so there is no way to learn whether the file reached the
     disk (the user may have "ask where to save" on). The data therefore
     stays in memory and the chip keeps a "Save copy again" button for as
     long as the page is open. Returns false if the download could not even
     be started — the caller then deletes nothing. */
  function saveCopy() {
    try {
      if (!csvBlobUrl) {
        var blob = new Blob([buildCsv(csvRows)], { type: "text/csv;charset=utf-8" });
        csvBlobUrl = URL.createObjectURL(blob);
      }
      var name = csvName || csvFileName();
      var a = document.createElement("a");
      a.href = csvBlobUrl;
      a.download = name;
      // not part of the page, whose own handling of links could cancel the click
      a.click();
      csvName = name;
      console.log("erasure: saved a copy of %s item(s) as %s", csvRows.length, name);
      return true;
    } catch (e) {
      console.log("erasure: could not save the CSV copy", e);
      return false;
    }
  }

  // ---- waiting ----

  /* The main loop waits here, and nowhere else, until something happens —
     an item left the page or timed out, new cards arrived, the tab came to
     the front, Stop, an error — or until ms have passed. Then it looks at
     everything afresh. Resolves to whether something happened. */
  function waitForEvent(ms) {
    return new Promise(function (resolve) {
      function end(happened) {
        clearTimeout(timer);
        wake = null;
        resolve(happened);
      }
      var timer = setTimeout(end, ms, false);
      wake = function () {
        end(true);
      };
    });
  }

  function somethingHappened() {
    if (wake) {
      wake();
    }
  }

  // an error nobody foresaw: end the run at the loop's next step
  function fail(e) {
    fatal = fatal || e || new Error("unknown");
    somethingHappened();
  }

  // observer callbacks run outside the loop; their errors must end the run too
  function guarded(fn) {
    return function () {
      try {
        fn();
      } catch (e) {
        fail(e);
      }
    };
  }

  // the main loop's first step every time: may the run go on?
  function checkpoint() {
    if (fatal) {
      throw fatal;
    }
    if (pageNow() !== PAGE) {
      /* My Activity can move to another list without reloading, and this
         script would go on emptying that one. */
      throw plainError("the tab moved to another page, so the run stopped");
    }
  }

  // Stop: flag it, and cut short whatever the main loop is waiting on
  function requestStop() {
    if (stopRequested) {
      return;
    }
    stopRequested = true;
    console.log("erasure: stop requested");
    somethingHappened();
    chipUpdate();
  }

  // let the deletions already clicked finish, so that the counts are honest
  async function settle() {
    while (inFlight.size > 0) {
      await waitForEvent(REMOVAL_TIMEOUT);
    }
  }

  /* Resolve true as soon as `element` is removed from the DOM, or false
     after timeoutMs. This is the feedback signal that lets the loop run at
     the page's real speed instead of a fixed delay. */
  function waitForRemoval(element, timeoutMs) {
    return new Promise(function (resolve) {
      if (!element.isConnected) {
        resolve(true);
        return;
      }
      function end(removed) {
        observer.disconnect();
        clearTimeout(timer);
        resolve(removed);
      }
      var observer = new MutationObserver(function () {
        if (!element.isConnected) {
          end(true);
        }
      });
      var timer = setTimeout(end, timeoutMs, false);
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }

  // ---- loading more of the list ----

  /* Scroll to the end of the list so My Activity loads the next page.
     The window is the scroller on the verified layout; an inner scrolling
     container (should Google ever use one) is pushed to its end as well.
     Instantly: a smooth scroll is an animation, and those stand still in a
     tab that is not being drawn. */
  function autoScroll() {
    try {
      var items = allItems();
      var node = items.length ? items[items.length - 1].parentElement : null;
      while (node && node !== document.body && node !== document.documentElement) {
        if (node.scrollHeight > node.clientHeight + 1) {
          var overflowY = getComputedStyle(node).overflowY;
          if (overflowY === "auto" || overflowY === "scroll") {
            node.scrollTop = node.scrollHeight;
          }
        }
        node = node.parentElement;
      }
    } catch (e) {
      // best effort only — the window scroll below is the verified path
    }
    window.scrollTo({
      left: 0,
      top: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
      behavior: "instant",
    });
    if (document.documentElement.scrollHeight <= document.documentElement.clientHeight) {
      // everything fits into the window: nothing moved, so the page was told nothing
      document.dispatchEvent(new Event("scroll", { bubbles: true }));
    }
  }

  /* There is nothing (more) to do with the cards on the page: scroll to the
     end and give the list NEW_ITEMS_TIMEOUT to grow. My Activity shows a
     spinner while it loads, but there is no stable selector for it — cards
     nobody has looked at yet are the source of truth. A check that brings
     none counts towards the end of the list; EMPTY_RECHECK_LIMIT in a row
     are the end. Checks in a background tab never count: Chrome does not
     tell a hidden page that it was scrolled, so its list stops growing long
     before its end. */
  async function loadMore() {
    var hidden = document.hidden;
    setState(
      "scrolling",
      hidden
        ? "the list only loads while this tab is in front"
        : currentPhase === "scan"
          ? "reading the list"
          : "watching for more items (check " + (emptyChecks + 1) + " of " + EMPTY_RECHECK_LIMIT + ")"
    );
    if (emptyChecks > 0 && !hidden) {
      // already at the end: step back, so that the page notices arriving there again
      window.scrollBy({ top: -window.innerHeight, behavior: "instant" });
      await waitForEvent(200);
    }
    autoScroll();
    var giveUpAt = performance.now() + NEW_ITEMS_TIMEOUT;
    while (!hasUnseen() && !stopRequested && !fatal && document.hidden === hidden && performance.now() < giveUpAt) {
      await waitForEvent(giveUpAt - performance.now());
    }
    if (hasUnseen()) {
      emptyChecks = 0;
    } else if (!stopRequested && !hidden && !document.hidden) {
      emptyChecks++;
      console.log("erasure: nothing new after scrolling (check %s of %s)", emptyChecks, EMPTY_RECHECK_LIMIT);
    }
  }

  /* Wake the main loop when new cards arrive or the tab changes sides. And
     when the tab leaves the page, that is the end: Chrome keeps the page, and
     on the way back the run would go on deleting. Returns a stop(). */
  function watchPage() {
    var observer = new MutationObserver(
      guarded(function () {
        if (hasUnseen()) {
          somethingHappened();
        }
      })
    );
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("visibilitychange", somethingHappened);
    window.addEventListener("pagehide", requestStop);
    return function stop() {
      observer.disconnect();
      document.removeEventListener("visibilitychange", somethingHappened);
      window.removeEventListener("pagehide", requestStop);
    };
  }

  // ---- deleting ----

  var warnedNoConfirmButton = false; // once per run

  /* Best-effort handler for Google's one-time delete-confirmation dialog.
     It answers the first click on a delete button, and nothing is deleted
     until it is confirmed: tick its "don't ask again" checkbox and confirm.

     My Activity has other dialogs, one of them permanently on show
     (observed live July 2026), and a click in the wrong one could do
     anything. So only a dialog that opened after the first click is
     considered, only if it has exactly one checkbox and a confirm button,
     and only until the first item has left the page: from then on Google is
     evidently not waiting for an answer. Once answered, only a dialog that
     says the very same is answered again. And none is once the run is to end,
     because the answer is what deletes the items already clicked.
     Returns a stop(). */
  function watchForConsentDialog() {
    var leaveAlone = new Set(); // on show before the first click, or answered already
    var answered = null; // what the dialog said that was answered
    function check() {
      if (stopRequested || fatal || pageNow() !== PAGE) {
        return;
      }
      if (deletedCount > 0 && answered === null) {
        observer.disconnect();
        return;
      }
      leaveAlone.forEach(function (dialog) {
        if (!dialog.isConnected || !isVisible(dialog)) {
          leaveAlone.delete(dialog); // it closed: should it open again, that is news
        }
      });
      pickAll(document, "consentDialog").forEach(function (dialog) {
        if (leaveAlone.has(dialog) || !isVisible(dialog)) {
          return;
        }
        if (attemptCount === 0) {
          leaveAlone.add(dialog);
          return;
        }
        var checkboxes = pickAll(dialog, "consentCheckbox");
        if (checkboxes.length !== 1 || (answered !== null && textOf(dialog) !== answered)) {
          return; // something else, or not complete yet
        }
        var button = pick(dialog, "consentButton");
        if (!button) {
          if (!warnedNoConfirmButton) {
            warnedNoConfirmButton = true;
            console.log(
              "erasure: a dialog with a checkbox appeared but no confirm button matched — if deletions stall, confirm it manually once"
            );
          }
          return;
        }
        leaveAlone.add(dialog);
        answered = textOf(dialog);
        console.log("erasure: consent dialog detected — ticking checkbox and confirming");
        if (checkboxes[0].checked !== true && checkboxes[0].getAttribute("aria-checked") !== "true") {
          checkboxes[0].click();
        }
        button.click();
      });
    }
    var observer = new MutationObserver(guarded(check));
    check(); // what is open now was not opened by this run
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true, // the dialog may be part of the page and merely be shown
      attributeFilter: ["class", "style", "hidden", "aria-hidden", "open"],
    });
    return function stop() {
      observer.disconnect();
    };
  }

  /* Click an item's delete control; returns false if it has none. Nothing
     else in this script deletes anything, so what must never happen is
     ruled out here once more, whatever the code above believes. */
  function deleteClick(item) {
    var d = decisions.get(item);
    if (MODE !== "delete" || currentPhase !== "delete" || !d || !d.match || (EXPORT && !(savedKeys && csvName))) {
      throw new Error("internal error: a delete was attempted that must not happen");
    }
    checkpoint();
    var control = pick(item, "deleteControl");
    if (!control) {
      console.log("erasure: could not find a delete button on item");
      return false;
    }
    attemptCount++;
    control.click();
    return true;
  }

  // one more failed attempt on an item; after FAILURE_LIMIT it is skipped
  function countFailure(item) {
    var n = (failures.get(item) || 0) + 1;
    failures.set(item, n);
    console.log("erasure: delete attempt %s of %s failed for this item", n, FAILURE_LIMIT);
    if (n >= FAILURE_LIMIT) {
      console.log("erasure: skipping an item that won't delete");
      skippedItems.add(item);
    }
  }

  /* Deletions whose confirmation landed after their wait had expired: the
     item was counted as failed (or even skipped) but is gone after all. */
  function sweepLateRemovals() {
    if (pageNow() !== PAGE) {
      return; // everything is gone now, and not because it was deleted
    }
    unconfirmed.forEach(function (item) {
      if (!item.isConnected && !inFlight.has(item)) {
        unconfirmed.delete(item);
        skippedItems.delete(item);
        deletedCount++;
        console.log("erasure: a deletion was confirmed late — the item left the page after its wait had expired");
      }
    });
  }

  /* One deletion attempt: click the item's delete control and wait for the
     DOM to confirm removal. Runs concurrently with up to CONCURRENCY-1
     other attempts. The click happens before this function first waits, so
     nothing can come between the check in nextItem() and the click. */
  async function attempt(item) {
    var started = performance.now();
    if (!deleteClick(item)) {
      // perhaps it is not there yet: look again as late as after a timeout
      countFailure(item);
      retryAt.set(item, started + REMOVAL_TIMEOUT);
      return;
    }
    if (await waitForRemoval(item, REMOVAL_TIMEOUT)) {
      var elapsed = Math.round(performance.now() - started);
      deletedCount++;
      totalDeleteMs += elapsed;
      unconfirmed.delete(item);
      console.debug("erasure: deleted in %s ms", elapsed);
      // recovery: shrink the inter-item wait back toward zero
      backoffMs = backoffMs / 2 < BACKOFF_INITIAL_MS ? 0 : backoffMs / 2;
      return;
    }
    // timed out: while the backoff is active, one item at a time
    unconfirmed.add(item);
    countFailure(item);
    backoffMs = backoffMs === 0 ? BACKOFF_INITIAL_MS : Math.min(backoffMs * BACKOFF_GROWTH, BACKOFF_MAX_MS);
    console.log("erasure: slowing down, waiting %ss", backoffMs / 1000);
    if (!stopRequested) {
      setState("running", "slowing down, waiting " + backoffMs / 1000 + "s");
    }
  }

  // launch an attempt and track it until it settles
  function dispatch(item) {
    inFlight.add(item);
    attempt(item)
      .catch(fail)
      .then(function () {
        inFlight.delete(item);
        nextStartAt = performance.now() + backoffMs;
        somethingHappened();
      });
  }

  /* Main loop: keep up to CONCURRENCY deletions in flight (1 while the
     backoff is active), each confirmed by observed DOM removal; skip items
     that repeatedly won't delete; only finish after repeated empty
     re-checks with nothing left in flight. */
  async function run() {
    var news = true; // did the last wait end because something happened?
    emptyChecks = 0;
    deletingSince = performance.now();
    while (true) {
      checkpoint();
      if (stopRequested) {
        await settle();
        return "stopped";
      }
      var limit = backoffMs > 0 ? 1 : CONCURRENCY;
      while (inFlight.size < limit && performance.now() >= nextStartAt) {
        var item = nextItem();
        if (!item) {
          break;
        }
        emptyChecks = 0;
        setState("running");
        dispatch(item);
      }
      var waiting = look();
      if (waiting === 0 && inFlight.size === 0) {
        if (emptyChecks >= EMPTY_RECHECK_LIMIT) {
          return "complete";
        }
        await loadMore();
        news = true;
        continue;
      }
      if (waiting < LOW_WATER_MARK && news) {
        autoScroll(); // load the next page while the tail drains
      }
      news = await waitForEvent(Math.max(STABLE_MS, nextStartAt - performance.now()));
    }
  }

  /* Read the whole history without clicking anything: scroll to the end
     again and again until nothing more loads, making a keep/delete
     decision for every card on the way. This is all a preview does, and it
     is what runs first when a copy has to be saved before deleting. */
  async function scan() {
    while (true) {
      checkpoint();
      look();
      if (stopRequested) {
        return "stopped";
      }
      if (emptyChecks >= EMPTY_RECHECK_LIMIT) {
        readAgain();
        return "complete";
      }
      await loadMore();
    }
  }

  // the whole run for the chosen mode; returns "complete" or "stopped"
  async function main() {
    if (READ_FIRST) {
      if ((await scan()) === "stopped") {
        return "stopped";
      }
      if (EXPORT && csvRows.length > 0 && !saveCopy()) {
        throw plainError(
          MODE === "preview"
            ? "the preview finished but the CSV copy could not be saved"
            : "the CSV copy could not be saved, so nothing was deleted"
        );
      }
      if (MODE === "preview" || csvRows.length === 0) {
        return "complete";
      }
      // from here on only items that are in the copy may be deleted
      savedKeys = new Set(
        csvRows.map(function (row) {
          return row.key;
        })
      );
    }
    currentPhase = "delete";
    return await run();
  }

  // ---- may this run start at all? ----

  /* Verify the page matches our selectors before touching anything.
     No items at all is NOT fatal (the history may simply be empty — the
     empty re-check flow will confirm and finish). Items with no matching
     delete control anywhere IS fatal: the layout changed and clicking blind
     would be wrong. */
  function selfCheck() {
    var items = allItems().slice(0, SETUP_SAMPLE);
    if (items.length === 0) {
      console.log(
        "erasure: no activity items found at startup — history may be empty, or the page layout changed; watching for items before giving up."
      );
      return true;
    }
    var ok = items.some(function (item) {
      return pick(item, "deleteControl") !== null;
    });
    if (!ok) {
      console.log(
        "erasure: page layout changed — selectors need updating (details: items found via '%s', but no delete-control candidate matched inside the first %s; tried %s)",
        itemCss(),
        items.length,
        JSON.stringify(
          SELECTORS.deleteControl.map(function (c) {
            return c.css;
          })
        )
      );
    }
    return ok;
  }

  /* A filtered run that cannot read what its filters need must delete
     nothing. Sample the cards already on the page: if a word filter is on
     and no text can be read from any of them, or a date filter is on and no
     date can be read from any of them, refuse to start and say why.
     Returns the reason, or null when the run may go ahead. (An empty page
     cannot be checked here; cards that arrive later and cannot be read are
     simply kept and counted.) */
  function filterSetupProblem() {
    var items = allItems().slice(0, SETUP_SAMPLE);
    var what = null;
    if (items.length === 0) {
      return null;
    }
    if (
      WORD_FILTER &&
      !items.some(function (item) {
        return readLabel(item).text !== "";
      })
    ) {
      what = "text of the items";
    } else if (
      DATE_FILTER &&
      !items.some(function (item) {
        return readDay(item) !== null;
      })
    ) {
      what = "dates";
    }
    if (!what) {
      return null;
    }
    var english = /^en(-|$)/i.test(document.documentElement.getAttribute("lang") || "");
    if (!english) {
      currentHint = "english"; // the popup offers to reload the page in English
    }
    return (
      "could not read the " + what + " on this page, so nothing was touched (" +
      (english ? "the page layout may have changed" : "it may work with the page in English") + ")"
    );
  }

  // why this run must not start, or null
  function startProblem() {
    if (OPTIONS.error) {
      return "could not understand the run options: " + OPTIONS.error;
    }
    if (!PAGE) {
      return "this page is not one of the YouTube history lists (comments, live chats, community posts), so nothing was touched";
    }
    if (OPTIONS.page && OPTIONS.page !== PAGE) {
      return "the tab shows a different page than the one this run was meant for, so nothing was touched";
    }
    if (pageLoaded() !== PAGE) {
      return "this tab showed another list before, so nothing was touched. Reload the page, then start again";
    }
    if (MODE === "delete" && !selfCheck()) {
      return "page layout changed — selectors need updating (see console)";
    }
    return filterSetupProblem();
  }

  // ---- reporting ----

  function logSummary() {
    if (MODE === "preview") {
      console.log(
        "erasure: preview — %s item(s) checked, %s match, nothing deleted.",
        counts.scanned,
        counts.matched
      );
    } else {
      console.log(
        "erasure: summary — %s delete attempts made, %s deleted, %s items skipped.",
        attemptCount,
        deletedCount,
        skippedItems.size
      );
    }
    if (FILTERED) {
      console.log(
        "erasure: filters — %s checked, %s matched, %s kept (%s with no readable date, %s with no readable text, %s that kept changing).",
        counts.scanned,
        counts.matched,
        counts.kept,
        counts.undated,
        counts.unreadable,
        counts.changed
      );
    }
    if (counts.late > 0) {
      console.log(
        "erasure: %s item(s) turned up after the copy was saved and were left alone — run again to include them.",
        counts.late
      );
    }
    if (deletedCount > 0) {
      console.log("erasure: average time per deletion: %s ms", Math.round(totalDeleteMs / deletedCount));
      // wall-clock throughput is the honest speed metric under concurrency
      // (per-item latency includes server queue wait when Google serializes)
      var elapsedS = (performance.now() - deletingSince) / 1000;
      console.log(
        "erasure: throughput — %s deletions in %s s (%s per minute)",
        deletedCount,
        Math.round(elapsedS),
        Math.round((deletedCount / elapsedS) * 600) / 10
      );
    }
  }

  function progressSnapshot() {
    return {
      type: "erasure:progress",
      state: currentState,
      detail: currentDetail,
      phase: currentPhase,
      mode: MODE,
      runId: OPTIONS.runId,
      options: OPTIONS.echo,
      filtered: FILTERED,
      stopped: stoppedByUser,
      hint: currentHint,
      deleted: deletedCount,
      skipped: skippedItems.size,
      attempts: attemptCount,
      scanned: counts.scanned,
      matched: counts.matched,
      kept: counts.kept,
      undated: counts.undated,
      unreadable: counts.unreadable,
      changed: counts.changed,
      late: counts.late,
      csvName: csvName,
      csvRows: csvName ? csvRows.length : 0,
    };
  }

  // ---- the on-page status chip ----

  function number(n) {
    return Number(n || 0).toLocaleString();
  }

  // one line saying where the run stands, for the chip
  function statusLine() {
    var finished = currentState === "done" || currentState === "error";
    if (currentState === "error") {
      return "Erasure stopped: " + (currentDetail || "see the console");
    }
    if (MODE === "preview") {
      var found = FILTERED
        ? number(counts.matched) + " of " + number(counts.scanned) + " match"
        : number(counts.scanned) + " found";
      if (finished) {
        return (stoppedByUser ? "Stopped early \u00b7 " : "Preview \u00b7 ") + found + " \u00b7 nothing deleted";
      }
      return "Checking\u2026 " + found;
    }
    if (currentPhase === "scan") {
      if (finished) {
        return stoppedByUser
          ? "Stopped \u00b7 nothing deleted"
          : "Done \u00b7 nothing to delete (" + number(counts.scanned) + " checked)";
      }
      return "Saving a copy first\u2026 " + number(counts.scanned) + " checked";
    }
    var line = number(deletedCount) + " deleted";
    if (skippedItems.size > 0) {
      line += " \u00b7 " + number(skippedItems.size) + " skipped";
    }
    if (FILTERED) {
      line += " \u00b7 " + number(counts.kept) + " kept";
    }
    if (finished) {
      return (stoppedByUser ? "Stopped \u00b7 " : "Done \u00b7 ") + line;
    }
    return line;
  }

  /* A small fixed chip in the corner of the page: the popup closes as soon
     as the page is clicked, so this keeps progress and Stop in view. It
     lives in a shadow root attached to <html> (not <body>), is built with
     DOM calls and inline CSSOM styles only (no innerHTML, no <style> — the
     page's Trusted Types / CSP rules cannot object), and none of the
     loop's own observers can see it. Purely cosmetic: any failure here is
     swallowed and the run carries on. */
  function chipCreate() {
    try {
      var old = document.getElementById(CHIP_ID);
      if (old) {
        old.remove();
      }
      var host = document.createElement("div");
      host.id = CHIP_ID;
      host.style.cssText =
        "all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;";
      var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
      var box = document.createElement("div");
      box.style.cssText =
        "display:flex;align-items:center;gap:10px;max-width:min(560px,calc(100vw - 32px));" +
        "background:#212121;color:#f3f3f3;border-radius:999px;padding:8px 10px 8px 14px;" +
        "font:13px/1.35 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;" +
        "box-shadow:0 6px 20px rgba(0,0,0,.35);";
      var dot = document.createElement("span");
      dot.style.cssText = "width:9px;height:9px;border-radius:50%;background:#4688f1;flex:none;";
      var text = document.createElement("span");
      text.setAttribute("role", "status");
      text.setAttribute("aria-live", "polite");
      text.style.cssText = "flex:1;min-width:0;overflow-wrap:anywhere;";
      function button(label, css) {
        var b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.style.cssText =
          "all:initial;font:600 12.5px/1.35 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;" +
          "cursor:pointer;border-radius:999px;padding:3px 12px;flex:none;" + css;
        return b;
      }
      var stop = button("Stop", "border:1px solid #d93a2f;color:#ff8a80;");
      stop.addEventListener("click", function () {
        requestStop();
      });
      var save = button("Save copy again", "border:1px solid #5a5a5a;color:#f3f3f3;");
      save.addEventListener("click", function () {
        saveCopy();
      });
      var close = button("\u00d7", "color:#b5b5b5;padding:3px 8px;font-size:15px;");
      close.setAttribute("aria-label", "Dismiss");
      close.addEventListener("click", function () {
        host.remove();
      });
      box.appendChild(dot);
      box.appendChild(text);
      box.appendChild(stop);
      box.appendChild(save);
      box.appendChild(close);
      root.appendChild(box);
      document.documentElement.appendChild(host);
      chip = { host: host, dot: dot, text: text, stop: stop, save: save, close: close };
      chipUpdate();
    } catch (e) {
      chip = null;
    }
  }

  function chipUpdate() {
    if (!chip) {
      return;
    }
    try {
      var finished = currentState === "done" || currentState === "error";
      var line = statusLine();
      if (chip.text.textContent !== line) {
        chip.text.textContent = line; // only news: a screen reader reads out every change
      }
      chip.dot.style.background = currentState === "error" ? "#d93a2f" : finished ? "#3fa66b" : "#4688f1";
      chip.stop.style.display = finished ? "none" : "";
      chip.stop.textContent = stopRequested ? "Stopping\u2026" : "Stop";
      chip.stop.disabled = stopRequested;
      chip.save.style.display = csvName ? "" : "none";
      chip.close.style.display = finished ? "" : "none";
    } catch (e) {
      // cosmetic only
    }
  }

  /* Show where the run stands on the chip and tell the popup, if anything
     changed since the last time. The popup is usually closed — a missing
     receiver must never throw or spam the console, so the lastError read
     below deliberately swallows it. */
  function report() {
    var snapshot = progressSnapshot();
    var text = JSON.stringify(snapshot);
    if (text === lastReport) {
      return;
    }
    lastReport = text;
    chipUpdate();
    if (!hasExtensionMessaging) {
      return;
    }
    try {
      chrome.runtime.sendMessage(snapshot, function () {
        void chrome.runtime.lastError;
      });
    } catch (e) {
      // extension context invalidated (e.g. extension reloaded) — keep going
    }
  }

  function setState(state, detail) {
    currentState = state;
    currentDetail = detail || "";
    report();
  }

  /* Popup control channel: "erasure:stop" flips the flag the loop checks
     each iteration; "erasure:status" answers with the current snapshot so
     a (re)opened popup can resume showing progress. The previous run's
     listener (if any) is replaced — the injection guard above guarantees
     no live run owns it. */
  function listen() {
    if (!hasExtensionMessaging || !chrome.runtime.onMessage) {
      return;
    }
    if (window.__erasureOnMessage) {
      chrome.runtime.onMessage.removeListener(window.__erasureOnMessage);
    }
    window.__erasureOnMessage = function (msg, sender, sendResponse) {
      if (msg && msg.type === "erasure:stop") {
        requestStop();
        sendResponse({ ok: true });
      } else if (msg && msg.type === "erasure:status") {
        sendResponse(progressSnapshot());
      }
    };
    chrome.runtime.onMessage.addListener(window.__erasureOnMessage);
  }

  // ---- the run ----

  var root = document.documentElement;
  var otherRun = root.hasAttribute(RUN_MARK);
  var watchers = [];
  try {
    listen();
    if (otherRun) {
      // its chip has the Stop button, so it stays where it is
      throw plainError("Erasure is already running on this page. Use the Stop button at the bottom of the page first");
    }
    root.setAttribute(RUN_MARK, "");
    chipCreate();
    var problem = startProblem();
    if (problem) {
      throw plainError(problem);
    }
    report(); // announce the run to an already-open popup
    watchers.push(watchPage());
    if (MODE === "delete") {
      watchers.push(watchForConsentDialog());
    }
    stoppedByUser = (await main()) === "stopped";
    sweepLateRemovals();
    setState(
      "done",
      stoppedByUser ? "stopped by user" : MODE === "preview" ? "preview finished" : "all items processed"
    );
  } catch (e) {
    await settle();
    sweepLateRemovals();
    setState("error", e && e.plain ? e.message : "unexpected error: " + e);
    console.log("erasure: %s", currentDetail, e && e.plain ? "" : e);
  } finally {
    watchers.forEach(function (stop) {
      stop();
    });
    if (!otherRun) {
      root.removeAttribute(RUN_MARK);
      logSummary();
    }
    window.__erasureRunning = false;
  }
})();
