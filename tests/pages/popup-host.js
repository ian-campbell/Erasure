/* Plays the browser for the real popup.

   P.open() loads /chrome-ext/popup.html in a frame. run.js adds one line to
   that page, a call to installFakeChrome() below, just before popup.js runs;
   popup.js itself is untouched. The fake chrome.* API behaves like the real
   one where the popup depends on it: answers arrive later, functions sent
   into the tab are rebuilt from their source (they cannot see the popup's
   variables), a document that was replaced can no longer be reached by its
   id, and the promise of a running script never settles.

   The tab is either just an address (P.tab.url) with a canned answer to
   status questions (P.status), or, after P.openTab(), the stand-in history
   page in a second frame with the real script.js running in it. */
(function () {
  "use strict";

  var T = window.T;

  var P = (T.popup = {
    COMMENTS: "https://myactivity.google.com/page?hl=en&utm_source=youtube&page=youtube_comments",
    LIVE_CHAT: "https://myactivity.google.com/page?hl=en&page=youtube_live_chat",
    FEED: "https://myactivity.google.com/myactivity",
    tab: { id: 7, url: null },
    documentId: "document-1", // of the page in the tab; changes when it is reloaded
    status: null, // what the script in the tab answers; null = there is none
    page: null, // the stand-in page's T.page, once a test opened one
    onExecute: null, // optional: function (injection) -> promise, instead of the normal behaviour
    calls: [], // what the popup asked the browser to do, in order
    listeners: [],
    win: null,
    doc: null,
  });
  P.tab.url = P.COMMENTS;

  function later(fn) {
    setTimeout(fn, 1);
  }

  function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }

  // ---- the fake chrome.* API ----

  window.installFakeChrome = function (win) {
    var runtime = {
      id: "the-extension",
      lastError: undefined,
      getManifest: function () {
        return { version: "9.8.7" };
      },
      onMessage: {
        addListener: function (fn) {
          P.listeners.push(fn);
        },
      },
    };

    // call back with a result, or with chrome.runtime.lastError set
    function answer(callback, error, result) {
      later(function () {
        runtime.lastError = error ? { message: error } : undefined;
        try {
          if (callback) {
            callback(result);
          }
        } finally {
          runtime.lastError = undefined;
        }
      });
    }

    win.chrome = {
      runtime: runtime,
      tabs: {
        query: function (query, callback) {
          answer(callback, null, [clone(P.tab)]);
        },
        get: function (id, callback) {
          answer(callback, id === P.tab.id ? null : "No tab with id: " + id, id === P.tab.id ? clone(P.tab) : undefined);
        },
        create: function (properties, callback) {
          P.calls.push({ what: "create", url: properties.url });
          answer(callback, null, {});
        },
        update: function (id, properties, callback) {
          P.calls.push({ what: "update", id: id, url: properties.url });
          answer(callback, null, {});
        },
        sendMessage: function (id, message, settings, callback) {
          if (typeof settings === "function") {
            callback = settings;
            settings = undefined;
          }
          if (message.type !== "erasure:status") {
            P.calls.push({ what: "message", id: id, type: message.type });
          }
          var reply = null;
          if (P.page) {
            reply = P.page.send(message);
          } else if (P.status) {
            reply = message.type === "erasure:status" ? clone(P.status) : { ok: true };
          }
          answer(callback, reply ? null : "Could not establish connection. Receiving end does not exist.", reply || undefined);
        },
      },
      scripting: {
        executeScript: function (injection) {
          P.calls.push({
            what: "execute",
            target: clone(injection.target),
            files: clone(injection.files),
            args: clone(injection.args),
          });
          return (P.onExecute || P.execute)(injection);
        },
      },
    };
  };

  // what the browser normally does with an injection
  P.execute = function (injection) {
    return new Promise(function (resolve, reject) {
      later(function () {
        var ids = injection.target.documentIds;
        if (ids && ids.indexOf(P.documentId) === -1) {
          reject(new Error("No document with id " + ids[0] + " in tab with id " + injection.target.tabId));
          return;
        }
        if (injection.func) {
          resolve([{ frameId: 0, documentId: P.documentId, result: runInTab(injection.func, injection.args) }]);
          return;
        }
        if (P.page) {
          P.page.inject(); // the real script.js; its promise stays open while it runs
        }
      });
    });
  };

  // run a function in the tab: only its source and JSON copies of its arguments get there
  function runInTab(func, args) {
    var win = P.page ? P.tabWin : {};
    var json = P.page ? P.tabWin.JSON : JSON;
    var run = new Function("window", "location", "args", "return (" + func + ").apply(null, args);");
    return clone(run(win, { href: P.tab.url }, json.parse(JSON.stringify(args || []))));
  }

  // ---- opening things ----

  function openFrame(id, src) {
    return new Promise(function (resolve) {
      var frame = document.createElement("iframe");
      frame.id = id;
      frame.src = src;
      frame.onload = function () {
        resolve(frame.contentWindow);
      };
      document.body.appendChild(frame);
    });
  }

  /* Open the popup. settings: url (the active tab's address), status (what a
     script already in the tab answers), form (the remembered filter form, an
     object or raw text). */
  P.open = async function (settings) {
    settings = settings || {};
    if ("url" in settings) {
      P.tab.url = settings.url;
    }
    P.status = settings.status || null;
    if (settings.form !== undefined) {
      localStorage.setItem("erasure.filters.v1", typeof settings.form === "string" ? settings.form : JSON.stringify(settings.form));
    }
    await P.close();
    P.win = await openFrame("popup", "/chrome-ext/popup.html");
    P.doc = P.win.document;
    await T.sleep(20);
  };

  // popups close as soon as the user clicks anywhere else
  P.close = async function () {
    var old = document.getElementById("popup");
    if (old) {
      old.remove();
      P.listeners = [];
      await T.sleep(1);
    }
  };

  // put the stand-in history page, with these batches, in the tab
  P.openTab = async function (build) {
    P.tabWin = await openFrame("tab", "/page?hl=en&page=youtube_comments");
    P.page = P.tabWin.T.page;
    P.page.build(build(P.page, P.tabWin.T));
    P.page.route = P.push;
  };

  // a progress broadcast from the script in the tab
  P.push = function (message) {
    P.listeners.slice().forEach(function (fn) {
      fn(clone(message), { id: "the-extension", tab: { id: P.tab.id } }, function () {});
    });
  };

  // a snapshot as script.js sends it, with these fields changed
  P.snap = function (changes) {
    return Object.assign(
      {
        type: "erasure:progress", state: "running", detail: "", phase: "delete", mode: "delete", runId: "earlier-run",
        options: {
          mode: "delete", page: "comments", exportCsv: false,
          filters: { include: [], exclude: [], after: null, before: null },
        },
        filtered: false, stopped: false, hint: null, deleted: 0, skipped: 0, attempts: 0, scanned: 0, matched: 0, kept: 0,
        undated: 0, unreadable: 0, changed: 0, late: 0, csvName: null, csvRows: 0,
      },
      changes
    );
  };

  // a finished preview for these filters
  P.previewed = function (filters, matched, scanned, page) {
    return P.snap({
      state: "done", detail: "preview finished", phase: "scan", mode: "preview", filtered: true,
      matched: matched, scanned: scanned, kept: scanned - matched,
      options: {
        mode: "preview", page: page || "comments", exportCsv: false,
        filters: Object.assign({ include: [], exclude: [], after: null, before: null }, filters),
      },
    });
  };

  // ---- looking at the popup and using it ----

  P.el = function (id) {
    return P.doc.getElementById(id);
  };

  // on show for real: what is inside a closed <details> has a box, but nobody sees it
  P.shown = function (id) {
    return P.el(id).checkVisibility({ checkVisibilityCSS: true });
  };

  P.text = function (id) {
    return P.el(id).textContent.replace(/\s+/g, " ").trim();
  };

  // the cards on show, top to bottom
  P.cards = function () {
    return ["offPage", "progressCard", "resultCard", "confirmCard", "actionCard", "filters"].filter(P.shown);
  };

  P.lines = function () {
    return Array.prototype.map.call(P.doc.querySelectorAll("#resultLines li"), function (li) {
      return li.textContent;
    });
  };

  P.click = async function (id) {
    P.el(id).click();
    await T.sleep(5);
  };

  P.type = async function (id, value) {
    P.el(id).value = value;
    P.el(id).dispatchEvent(new P.win.Event("input", { bubbles: true }));
    await T.sleep(5);
  };

  // the injections so far, and the options the last one carried
  P.injections = function () {
    return P.calls.filter(function (call) {
      return call.what === "execute";
    });
  };

  P.sentOptions = function () {
    var withArgs = P.injections().filter(function (call) {
      return call.args && call.args.length;
    });
    return withArgs.length ? withArgs[withArgs.length - 1].args[0] : null;
  };

  P.scriptInjections = function () {
    return P.injections().filter(function (call) {
      return call.files;
    });
  };
})();
