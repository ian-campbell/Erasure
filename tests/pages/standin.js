/* The stand-in for a Google My Activity "YouTube comments" page.

   It builds the markup described for the live page (July 2026): a flat list
   of day headers (div.CW0isc[data-date] > h2) and one <c-wiz data-token
   data-date> per item, each holding the card div[role=listitem]
   [jsname=MFYZYe] with a single delete button whose aria-label is
   "Delete activity item <text>". Around the list sit the two decoys the
   live page has: one more button with the delete button's class outside any
   card, and a permanently visible role="dialog" with no buttons.

   Behaviour: clicking a delete button removes that item's <c-wiz> after
   `latency` ms, one item at a time (Google handles an account's deletes
   serially); scrolling to the bottom appends the next batch after
   `loadDelay` ms. A page that fits into the window cannot be scrolled, and
   then nothing more loads until it is sent a scroll event. Everything the
   script under test does to the page is recorded on T.page with one shared
   sequence number, so tests can ask "what happened first". chrome.runtime is
   a stub that records every message; the CSV download (<a download
   href=blob:...>.click()) is intercepted and its text captured.

   The same page is used by the "extension" tests, where the real extension
   works on it from its own isolated world: there the script does not see
   any of the stubs below, only the DOM. */
(function () {
  "use strict";

  var T = window.T;

  var S = (T.page = {
    spec: null,
    seq: 0,
    clicks: [], // delete-button clicks: { seq, t, id, n }
    removed: [], // items the page removed: { seq, t, id }
    foreign: [], // clicks on anything the script has no business clicking
    consentClicks: [], // clicks inside a confirmation dialog a test expects to be used
    downloads: [], // { seq, t, name, href, isBlobUrl, text, fetched }
    snapshots: [], // chrome.runtime.sendMessage calls: { seq, t, msg }
    scrolls: [], // window.scrollTo calls: { seq, t, top, bottom }
    logs: [],
    listeners: [], // chrome.runtime.onMessage listeners
    recs: [], // every card ever built
    hooks: {},
    injections: 0,
    nextBatch: 0,
    loading: false,
    queue: [],
    busy: false,
    gate: false, // true while a confirmation dialog holds deletions back
    gated: [],
    consent: { confirmed: 0, cancelled: 0, checked: null },
    allowForeign: false,
    failCreateObjectURL: false,
    route: null, // optional: forward every sent message somewhere (popup tests)
  });

  var list = null;
  var byButton = new WeakMap();
  var expected = new WeakSet();
  var cardCount = 0;

  function now() {
    return performance.now();
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    for (var key in attrs || {}) {
      node.setAttribute(key, attrs[key]);
    }
    return node;
  }

  S.on = function (type, fn) {
    (S.hooks[type] = S.hooks[type] || []).push(fn);
  };

  function fire(type, arg) {
    (S.hooks[type] || []).slice().forEach(function (fn) {
      fn(arg);
    });
  }

  // ---- building the page ----

  function labelFor(spec) {
    var make = spec.label || S.spec.label || function (text) {
      return "Delete activity item " + text;
    };
    return make(spec.text);
  }

  function headerEl(entry) {
    var div = el("div", { class: "CW0isc" });
    if (entry.stamp) {
      div.setAttribute("data-date", entry.stamp);
    }
    var h = el("h2", { class: "rp10kf" });
    h.textContent = entry.label;
    div.appendChild(h);
    return div;
  }

  function cardEl(spec) {
    var n = ++cardCount;
    var rec = { id: spec.id !== undefined ? spec.id : spec.text, spec: spec, clicks: 0, pending: false };
    var token = spec.token === undefined ? "token" + n : spec.token;
    var wiz = el("c-wiz", { class: "xDtZAf" });
    if (token) {
      wiz.setAttribute("data-token", token);
    }
    if (spec.stamp) {
      wiz.setAttribute("data-date", spec.stamp);
    }
    var card = el("div", {
      role: "listitem",
      jsname: "MFYZYe",
      "aria-label": S.spec.cardLabel || "Card showing an activity from YouTube",
      class: "GqCJpe u2cbPc LDk2Pd",
    });
    var outer = el("div", { class: "k2bP7e YYajNd" });
    var middle = el("div", { class: "ztN3hd" });
    var inner = el("div", { class: "YxbmAc" });
    var product = el("div", { class: "hJ7x8b" });
    product.textContent = "YouTube";
    inner.appendChild(product);
    if (spec.behavior !== "nobutton") {
      var button = el("button", { class: "VfPpkd-Bz112c-LgbsSe", "aria-label": labelFor(spec), type: "button" });
      button.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
      button.addEventListener("click", function () {
        onDelete(rec);
      });
      byButton.set(button, rec);
      rec.button = button;
      inner.appendChild(button);
    }
    var textEl = el(spec.textTag || "div", { class: spec.noTextEl ? "standin-other" : "QTGV3c", jsname: "r4nke" });
    textEl.textContent = spec.shown !== undefined ? spec.shown : spec.text;
    inner.appendChild(textEl);
    var where = el("div", { class: "SiEggd" });
    where.appendChild(document.createTextNode(S.spec.verb || "Commented on "));
    var link = el("a", { href: spec.href || "https://www.youtube.com/watch?v=video" + n + "&lc=" + (token || "c" + n) });
    link.textContent = spec.title !== undefined ? spec.title : "Video number " + n;
    where.appendChild(link);
    inner.appendChild(where);
    var foot = el("div", { class: "wlgrwd" });
    var line = el("div", { class: "H3Q9vf" });
    line.appendChild(document.createTextNode((spec.time || "6:02 PM") + " • "));
    var details = el("a", { class: "WFTFcf" });
    details.textContent = S.spec.detailsWord || "Details";
    line.appendChild(details);
    foot.appendChild(line);
    inner.appendChild(foot);
    middle.appendChild(inner);
    outer.appendChild(middle);
    card.appendChild(outer);
    wiz.appendChild(card);
    rec.el = wiz;
    rec.textEl = textEl;
    rec.link = link.href;
    S.recs.push(rec);
    return wiz;
  }

  function appendBatch(entries) {
    var frag = document.createDocumentFragment();
    entries.forEach(function (entry) {
      if (entry.kind === "header") {
        frag.appendChild(headerEl(entry));
      } else if (entry.kind === "node") {
        frag.appendChild(entry.make());
      } else {
        frag.appendChild(cardEl(entry));
      }
    });
    list.appendChild(frag);
    fire("appended", entries);
  }

  /* One day of the list: a header and its cards. `cards` are texts or card
     specs. opts.stamps says where data-date is written: "both" (the live
     page), "header", "card" or "none". opts.label overrides the header
     text; opts.header === false leaves the header out. */
  S.group = function (day, cards, opts) {
    opts = opts || {};
    var stamps = opts.stamps || "both";
    var out = [];
    if (opts.header !== false) {
      var label = opts.label;
      if (label === undefined) {
        label = day.offset === 0 ? "Today" : day.offset === -1 ? "Yesterday" : day.full;
      }
      out.push({ kind: "header", label: label, stamp: stamps === "both" || stamps === "header" ? day.stamp : null });
    }
    cards.forEach(function (card) {
      var spec = typeof card === "string" ? { text: card } : Object.assign({}, card);
      if (spec.stamp === undefined) {
        spec.stamp = stamps === "both" || stamps === "card" ? day.stamp : null;
      }
      spec.kind = "card";
      out.push(spec);
    });
    return out;
  };

  // anything else in the list: make() returns the element (it may hold S.cardEl cards)
  S.node = function (make) {
    return { kind: "node", make: make };
  };

  S.el = el;
  S.cardEl = function (spec) {
    return cardEl(Object.assign({ kind: "card" }, typeof spec === "string" ? { text: spec } : spec));
  };

  // forget what happened so far, for a test that uses several pages one after another
  S.reset = function () {
    ["clicks", "removed", "foreign", "consentClicks", "downloads", "snapshots", "scrolls", "logs", "queue", "gated"].forEach(function (name) {
      S[name] = [];
    });
    S.hooks = {};
    S.busy = S.loading = S.gate = false;
  };

  S.build = function (spec) {
    S.spec = Object.assign({ latency: 3000, serialize: true, loadDelay: 400, batches: [[]], lang: "en", chrome: "stub" }, spec);
    document.documentElement.setAttribute("lang", S.spec.lang);
    list = document.getElementById("list");
    list.textContent = "";
    S.recs = [];
    installChrome(S.spec.chrome);
    S.nextBatch = 0;
    appendBatch(S.spec.batches[S.nextBatch++] || []);
  };

  // a card that turns up on its own (a new comment at the top, by default)
  S.addCard = function (spec, where) {
    var node = cardEl(Object.assign({ kind: "card" }, spec));
    if (where === "end") {
      list.appendChild(node);
    } else {
      list.insertBefore(node, list.firstChild);
    }
    return node;
  };

  S.rec = function (id) {
    for (var i = 0; i < S.recs.length; i++) {
      if (S.recs[i].id === id) {
        return S.recs[i];
      }
    }
    throw new Error("the stand-in page has no card " + JSON.stringify(id));
  };

  // the item behind a card changes (Google re-uses the element, or the text loads late)
  S.setText = function (id, text) {
    var rec = S.rec(id);
    rec.spec = Object.assign({}, rec.spec, { text: text });
    if (rec.button) {
      rec.button.setAttribute("aria-label", labelFor(rec.spec));
    }
    rec.textEl.textContent = text;
  };

  S.remaining = function () {
    return S.recs.filter(function (rec) {
      return rec.el.isConnected;
    }).map(function (rec) {
      return rec.id;
    });
  };

  S.removedIds = function () {
    return S.removed.map(function (r) {
      return r.id;
    });
  };

  // most deletions that were clicked but not yet carried out, at any moment
  S.maxInFlight = function () {
    var events = [];
    var seen = {};
    S.clicks.forEach(function (c) {
      if (!seen[c.id]) {
        seen[c.id] = true;
        events.push({ seq: c.seq, d: 1 });
      }
    });
    S.removed.forEach(function (r) {
      events.push({ seq: r.seq, d: -1 });
    });
    events.sort(function (a, b) {
      return a.seq - b.seq;
    });
    var cur = 0;
    var max = 0;
    events.forEach(function (e) {
      cur += e.d;
      max = Math.max(max, cur);
    });
    return max;
  };

  // ---- deleting ----

  function onDelete(rec) {
    rec.clicks++;
    S.clicks.push({ seq: ++S.seq, t: now(), id: rec.id, n: rec.clicks });
    fire("click", rec);
    if (rec.spec.behavior === "stuck" || rec.pending) {
      return;
    }
    if (rec.spec.failFirst && rec.clicks <= rec.spec.failFirst) {
      return;
    }
    if (S.gate) {
      if (S.gated.indexOf(rec) === -1) {
        S.gated.push(rec);
      }
      return;
    }
    enqueue(rec);
  }

  function enqueue(rec) {
    rec.pending = true;
    var latency = rec.spec.latency !== undefined ? rec.spec.latency : S.spec.latency;
    if (!S.spec.serialize) {
      setTimeout(function () {
        removeNow(rec);
      }, latency);
      return;
    }
    S.queue.push({ rec: rec, latency: latency });
    pump();
  }

  function pump() {
    if (S.busy || S.queue.length === 0) {
      return;
    }
    S.busy = true;
    var job = S.queue.shift();
    setTimeout(function () {
      removeNow(job.rec);
      S.busy = false;
      pump();
    }, job.latency);
  }

  function removeNow(rec) {
    rec.el.remove();
    S.removed.push({ seq: ++S.seq, t: now(), id: rec.id });
    fire("removed", rec);
  }

  // the tab goes to the background, or comes back to the front
  S.setHidden = function (hidden) {
    Object.defineProperty(document, "hidden", { configurable: true, get: function () { return hidden; } });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: function () { return hidden ? "hidden" : "visible"; },
    });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  /* Google's one-time "delete this?" dialog: a checkbox, Cancel and a
     confirm button. With opts.real the page holds every deletion back until
     the confirm button is clicked; without it the dialog is a bystander
     nobody should touch. With opts.hidden it is in the page from the start
     and only shows once reveal() is called. */
  S.showConsent = function (role, opts) {
    opts = opts || {};
    var dialog = el("div", { role: role, class: "standin-consent" });
    var p = el("p");
    p.textContent = "Delete this activity?";
    var label = el("label");
    var box = el("input", { type: "checkbox" });
    label.appendChild(box);
    label.appendChild(document.createTextNode(" Don't show this again"));
    var cancel = el("button", { type: "button", "data-mdc-dialog-action": "cancel" });
    cancel.textContent = "Cancel";
    var ok = el("button", { type: "button", "data-mdc-dialog-action": "ok" });
    ok.textContent = "Delete";
    function reveal() {
      dialog.style.display = "";
      S.gate = !!opts.real;
    }
    if (opts.hidden) {
      dialog.style.display = "none";
    } else {
      reveal();
    }
    if (opts.real) {
      [label, box, cancel, ok].forEach(function (node) {
        expected.add(node);
      });
      cancel.addEventListener("click", function () {
        S.consent.cancelled++;
        S.gated = [];
        dialog.remove();
      });
      ok.addEventListener("click", function () {
        S.consent.confirmed++;
        S.consent.checked = box.checked;
        S.gate = false;
        dialog.remove();
        var waiting = S.gated;
        S.gated = [];
        waiting.forEach(enqueue);
      });
    }
    dialog.appendChild(p);
    dialog.appendChild(label);
    dialog.appendChild(cancel);
    dialog.appendChild(ok);
    document.body.appendChild(dialog);
    return { dialog: dialog, box: box, reveal: reveal };
  };

  // ---- infinite scroll ----

  function lowest() {
    return Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - window.innerHeight;
  }

  function reachedBottom() {
    if (S.loading || !S.spec || S.nextBatch >= S.spec.batches.length || document.hidden) {
      return; // a hidden tab gets no scroll events, so nothing more loads there
    }
    S.loading = true;
    setTimeout(function () {
      S.loading = false;
      appendBatch(S.spec.batches[S.nextBatch++]);
    }, S.spec.loadDelay);
  }

  window.scrollTo = function (a, b) {
    var top = a && typeof a === "object" ? a.top : b;
    var bottom = typeof top === "number" && top >= lowest() - 2;
    S.scrolls.push({ seq: ++S.seq, t: now(), top: top, bottom: bottom });
    if (bottom && lowest() > 0) {
      reachedBottom();
    }
  };

  // real scrolling: how the page notices the extension, which cannot see the function above
  window.addEventListener("scroll", function () {
    if (window.scrollY >= lowest() - 2) {
      reachedBottom();
    }
  });

  // ---- recording clicks and the download ----

  var OriginalBlob = window.Blob;
  var blobInfo = new WeakMap();
  var blobByUrl = new Map();

  window.Blob = function Blob(parts, options) {
    var blob = new OriginalBlob(parts, options);
    blobInfo.set(blob, { text: (parts || []).map(String).join(""), type: (options && options.type) || "" });
    return blob;
  };
  window.Blob.prototype = OriginalBlob.prototype;

  var originalCreateObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function (blob) {
    if (S.failCreateObjectURL) {
      throw new Error("stand-in: the browser refused to make a download");
    }
    var url = originalCreateObjectURL(blob);
    blobByUrl.set(url, blob);
    return url;
  };

  /* A click on <a download> saves a file. The link need not be in the page, so
     the click is caught right here and not on its way through the document.
     No real file is written. */
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute("download")) {
      recordDownload(this);
    } else {
      HTMLElement.prototype.click.call(this);
    }
  };

  function recordDownload(anchor) {
    var href = anchor.href;
    var info = blobInfo.get(blobByUrl.get(href)) || null;
    var entry = {
      seq: ++S.seq,
      t: now(),
      name: anchor.getAttribute("download"),
      href: href,
      isBlobUrl: /^blob:/.test(href),
      text: info ? info.text : null, // exactly what was put in the file
      type: info ? info.type : null,
      fetched: null, // what the blob: URL really serves (a leading BOM is dropped by the decoder)
    };
    try {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", href, false);
      xhr.send();
      entry.fetched = xhr.responseText;
    } catch (e) {
      entry.fetched = null;
    }
    S.downloads.push(entry);
    fire("download", entry);
  }

  function isChipHost(node) {
    return !!node.shadowRoot && node.parentNode === document.documentElement;
  }

  function describe(node) {
    var text = (node.getAttribute("aria-label") || node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
    return "<" + node.tagName.toLowerCase() + (node.id ? "#" + node.id : "") + "> " + text;
  }

  window.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || target.nodeType !== 1) {
      return;
    }
    if (byButton.has(target) || isChipHost(target)) {
      return; // delete buttons record themselves; the chip belongs to the script
    }
    if (expected.has(target)) {
      S.consentClicks.push({ seq: ++S.seq, t: now(), what: describe(target) });
      return;
    }
    S.foreign.push({ seq: ++S.seq, t: now(), what: describe(target) });
  }, true);

  // ---- chrome.runtime ----

  /* "stub"      an extension's own script: it has an id and can send messages
     "throwing"  the same after the extension was reloaded: sending fails
     "webpage"   pasted into the console of a Google page: chrome.runtime exists
                 there, but it belongs to the page and has no id
     "none"      pasted into the console of any other page */
  function installChrome(mode) {
    S.listeners = [];
    if (mode === "none") {
      window.chrome = undefined;
      return;
    }
    if (mode === "webpage") {
      window.chrome = {
        runtime: {
          sendMessage: function () {
            throw new TypeError("chrome.runtime.sendMessage() called from a webpage must specify an Extension ID");
          },
          connect: function () {},
        },
      };
      return;
    }
    var runtime = {
      id: "the-extension",
      lastError: undefined,
      sendMessage: function (message, callback) {
        var copy = JSON.parse(JSON.stringify(message)); // messages must survive serialization
        S.snapshots.push({ seq: ++S.seq, t: now(), msg: copy });
        fire("snapshot", copy);
        if (S.route) {
          S.route(copy);
        }
        if (mode === "throwing") {
          throw new Error("Extension context invalidated.");
        }
        if (typeof callback === "function") {
          setTimeout(function () {
            runtime.lastError = { message: "Could not establish connection. Receiving end does not exist." };
            try {
              callback(undefined);
            } finally {
              runtime.lastError = undefined;
            }
          }, 0);
        }
      },
      onMessage: {
        addListener: function (fn) {
          S.listeners.push(fn);
        },
        removeListener: function (fn) {
          var i = S.listeners.indexOf(fn);
          if (i !== -1) {
            S.listeners.splice(i, 1);
          }
        },
        hasListener: function (fn) {
          return S.listeners.indexOf(fn) !== -1;
        },
      },
    };
    window.chrome = { runtime: runtime };
  }
  installChrome("stub");

  // deliver a message the way the popup would; returns what the script answered
  S.send = function (message) {
    var answer;
    S.listeners.slice().forEach(function (fn) {
      fn(JSON.parse(JSON.stringify(message)), { id: "the-extension" }, function (response) {
        if (answer === undefined) {
          answer = response === undefined ? undefined : JSON.parse(JSON.stringify(response));
        }
      });
    });
    return answer;
  };

  S.last = function () {
    return S.snapshots.length ? S.snapshots[S.snapshots.length - 1].msg : null;
  };

  // ---- running the script under test ----

  // what chrome.scripting.executeScript({files: ["script.js"]}) does: run the file, unmodified
  S.inject = function (doc) {
    doc = doc || document;
    return new Promise(function (resolve, reject) {
      var script = doc.createElement("script");
      script.src = "/chrome-ext/script.js?injection=" + ++S.injections;
      script.onload = function () {
        script.remove();
        resolve();
      };
      script.onerror = function () {
        reject(new Error("could not load /chrome-ext/script.js"));
      };
      doc.head.appendChild(script); // in <head>: the list's observers never see it
    });
  };

  // set the options (omit the argument for "pasted with no options") and inject
  S.start = async function (options) {
    if (arguments.length > 0) {
      window.__erasureOptions = options;
    }
    await S.inject();
  };

  S.finished = async function () {
    await T.waitFor(function () {
      return window.__erasureRunning === false;
    }, 900000, "the run to end");
    await T.sleep(1);
    return S.last();
  };

  S.run = async function (options) {
    await S.start.apply(null, arguments);
    return S.finished();
  };

  // ---- the status chip, found by where it must be rather than by its id ----

  function chipFrom(host) {
    var root = host.shadowRoot;
    var buttons = Array.prototype.slice.call(root.querySelectorAll("button"));
    function byText(re) {
      return buttons.filter(function (b) {
        return re.test(b.textContent);
      })[0] || null;
    }
    var status = root.querySelector('[role="status"]');
    return {
      host: host,
      text: ((status || root).textContent || "").replace(/\s+/g, " ").trim(),
      stop: byText(/stop/i),
      save: byText(/save/i),
      shown: function (node) {
        return !!node && node.getClientRects().length > 0;
      },
    };
  }

  // every element with a shadow root that holds a button, as { chip, underHtml }
  S.chips = function () {
    var out = [];
    var all = document.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      if (all[i].shadowRoot && all[i].shadowRoot.querySelector("button")) {
        out.push({ chip: chipFrom(all[i]), underHtml: all[i].parentNode === document.documentElement });
      }
    }
    return out;
  };

  S.chip = function () {
    var found = S.chips().filter(function (c) {
      return c.underHtml;
    });
    return found.length ? found[found.length - 1].chip : null;
  };

  // ---- console lines, shown when a test fails ----

  ["log", "debug", "info", "warn", "error"].forEach(function (kind) {
    var original = console[kind];
    console[kind] = function () {
      try {
        var args = Array.prototype.slice.call(arguments);
        var line = String(args.shift()).replace(/%s/g, function () {
          return args.length ? String(args.shift()) : "%s";
        });
        S.logs.push(Math.round(now()) + " ms  " + line + (args.length ? " " + args.join(" ") : ""));
      } catch (e) {
        // never let logging break a test
      }
      return original.apply(console, arguments);
    };
  });

  T.logLines = function () {
    return S.logs.slice(-30);
  };

  // what every test on this page ends with
  T.after = function () {
    if (!S.allowForeign && S.foreign.length) {
      T.fail(
        "the script clicked " + S.foreign.length + " thing(s) that are not a card's delete button, first: " + S.foreign[0].what
      );
    }
  };
})();
