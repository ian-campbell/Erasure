/* Shared by both test pages (standin.html and popup-host.html):
   a tiny test registry, checks that collect failures instead of throwing,
   timers, calendar helpers, a strict CSV parser and the bridge to run.js.

   A page runs exactly one test, named in its URL (?test=<name>), and hands
   the outcome to run.js through the __erasureTestDone binding. Opened by
   hand in a browser the outcome is shown in the page title instead. */
(function (global) {
  "use strict";

  var T = (global.T = {
    tests: [],
    failures: [],
    pageErrors: [],
    after: null, // optional checks every test of a page ends with
    logLines: null, // optional: lines to show when a test fails
  });

  T.test = function (name, opts, fn) {
    if (typeof opts === "function") {
      fn = opts;
      opts = {};
    }
    T.tests.push({ name: name, opts: opts || {}, fn: fn });
  };

  // ---- checks ----

  T.fail = function (message) {
    T.failures.push(String(message));
    return false;
  };

  T.ok = function (condition, message) {
    return condition ? true : T.fail(message);
  };

  T.eq = function (actual, expected, what) {
    var a = JSON.stringify(actual === undefined ? null : actual);
    var e = JSON.stringify(expected === undefined ? null : expected);
    return a === e ? true : T.fail(what + ": expected " + e + ", got " + a);
  };

  T.sameSet = function (actual, expected, what) {
    function sorted(list) {
      return Array.prototype.slice.call(list).map(String).sort();
    }
    return T.eq(sorted(actual), sorted(expected), what);
  };

  // ---- time ----

  T.sleep = function (ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  };

  T.waitFor = async function (condition, timeoutMs, what) {
    var started = performance.now();
    for (;;) {
      var value = condition();
      if (value) {
        return value;
      }
      if (performance.now() - started > timeoutMs) {
        throw new Error("gave up after " + Math.round(timeoutMs / 1000) + " s waiting for " + what);
      }
      await T.sleep(50);
    }
  };

  // ---- calendar days ----

  var SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
    "October", "November", "December"];

  function describeDay(date, offset) {
    var y = date.getFullYear();
    var m = date.getMonth() + 1;
    var d = date.getDate();
    function two(n) {
      return (n < 10 ? "0" : "") + n;
    }
    return {
      offset: offset,
      stamp: "" + y + two(m) + two(d), // the page's data-date form
      iso: y + "-" + two(m) + "-" + two(d), // the options' form
      short: SHORT[m - 1] + " " + d, // "Dec 20"
      long: LONG[m - 1] + " " + d, // "December 20"
      full: SHORT[m - 1] + " " + d + ", " + y, // "Dec 20, 2024"
    };
  }

  // today plus `offset` days (local time, like the page)
  T.day = function (offset) {
    var now = new Date();
    return describeDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset), offset);
  };

  // a fixed calendar day
  T.date = function (y, m, d) {
    return describeDay(new Date(y, m - 1, d), null);
  };

  // ---- CSV (RFC 4180, strict: a malformed file is an error, not a guess) ----

  T.parseCsv = function (text) {
    var rows = [];
    var row = [];
    var i = 0;
    var n = text.length;
    while (i < n) {
      var cell = "";
      if (text[i] === '"') {
        i++;
        for (;;) {
          if (i >= n) {
            return { rows: rows, error: "a quoted cell is never closed" };
          }
          if (text[i] === '"') {
            if (text[i + 1] === '"') {
              cell += '"';
              i += 2;
            } else {
              i++;
              break;
            }
          } else {
            cell += text[i++];
          }
        }
        if (i < n && text[i] !== "," && text[i] !== "\r" && text[i] !== "\n") {
          return { rows: rows, error: "text after a closing quote at offset " + i };
        }
      } else {
        while (i < n && text[i] !== "," && text[i] !== "\r" && text[i] !== "\n") {
          if (text[i] === '"') {
            return { rows: rows, error: "a bare quote inside an unquoted cell at offset " + i };
          }
          cell += text[i++];
        }
      }
      row.push(cell);
      if (i >= n) {
        break;
      }
      if (text[i] === ",") {
        i++;
        if (i >= n) {
          row.push("");
        }
        continue;
      }
      i += text[i] === "\r" && text[i + 1] === "\n" ? 2 : 1;
      rows.push(row);
      row = [];
    }
    if (row.length) {
      rows.push(row);
    }
    return { rows: rows, error: null };
  };

  // ---- talking to run.js ----

  var cdpWaiting = {};
  var cdpCount = 0;

  /* Ask run.js to send a DevTools command for this page (real key presses
     and the like). Only for tests registered with { realTime: true }. */
  T.cdp = function (method, params) {
    return new Promise(function (resolve, reject) {
      if (typeof global.__erasureCdp !== "function") {
        reject(new Error("no DevTools bridge (not started by tests/run.js)"));
        return;
      }
      var id = ++cdpCount;
      cdpWaiting[id] = { resolve: resolve, reject: reject };
      global.__erasureCdp(JSON.stringify({ id: id, method: method, params: params || {} }));
    });
  };

  global.__erasureCdpReply = function (id, error, result) {
    var waiting = cdpWaiting[id];
    delete cdpWaiting[id];
    if (!waiting) {
      return;
    }
    if (error) {
      waiting.reject(new Error(error));
    } else {
      waiting.resolve(result);
    }
  };

  global.addEventListener("error", function (event) {
    T.pageErrors.push(String(event.message || event.error || "error"));
  });
  global.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    T.pageErrors.push("unhandled rejection: " + String((reason && reason.message) || reason));
  });

  // what run.js reads when a test never reports (it hung, or time ran out)
  T.partial = function () {
    return {
      failures: T.failures.slice(),
      pageErrors: T.pageErrors.slice(),
      log: T.logLines ? T.logLines() : [],
    };
  };

  T.run = async function () {
    var name = new URLSearchParams(location.search).get("test");
    if (!name) {
      return; // loaded as a plain page: embedded by another test page, or opened by hand
    }
    var found = null;
    for (var i = 0; i < T.tests.length; i++) {
      if (T.tests[i].name === name) {
        found = T.tests[i];
      }
    }
    try {
      if (!found) {
        throw new Error('no test is called "' + name + '"');
      }
      await found.fn();
      if (T.after) {
        await T.after();
      }
    } catch (e) {
      var where = String((e && e.stack) || "").split("\n")[1] || "";
      T.fail("the test threw: " + ((e && e.message) || e) + " " + where.trim());
    }
    T.pageErrors.forEach(function (message) {
      T.fail("uncaught error in the page: " + message);
    });
    var result = {
      name: name,
      ok: T.failures.length === 0,
      failures: T.failures,
      log: T.logLines ? T.logLines() : [],
    };
    document.title = (result.ok ? "PASS " : "FAIL ") + name;
    if (typeof global.__erasureTestDone === "function") {
      global.__erasureTestDone(JSON.stringify(result));
    } else {
      console.log(document.title, result.failures);
    }
  };
})(this);
