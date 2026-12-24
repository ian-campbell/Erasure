"use strict";

/* Runs every test and prints one line per test.

     node tests/run.js            everything
     node tests/run.js popup      only tests whose group or name contains "popup"
     TEST_DATE=2027-01-01 node tests/run.js      as if it were that day

   Three groups:
     script     the real script.js on a stand-in history page, in virtual time
     popup      the real popup.html and popup.js with a fake chrome.* API
     extension  the real extension, loaded and clicked like a user would, on
                a stand-in served in place of myactivity.google.com
   See tests/README.md. */

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { launch } = require("./chrome.js");
const extensionTests = require("./extension-tests.js");

const ROOT = path.resolve(__dirname, "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png" };

/* The most page time (virtual) and the most real time one test may take. Page
   time starts at noon and must not reach midnight, see NOON. */
const VIRTUAL_BUDGET_MS = 11 * 60 * 60 * 1000;
const REAL_LIMIT_MS = 60 * 1000;

/* Virtual time starts at noon: otherwise "today" could change in the middle
   of a test that happens to be started shortly before midnight. */
const NOON = process.env.TEST_DATE ? new Date(process.env.TEST_DATE + "T12:00:00") : new Date(new Date().setHours(12, 0, 0, 0));
if (isNaN(NOON)) {
  throw new Error("TEST_DATE must be a date written YYYY-MM-DD");
}

/* Serves the repository, and the stand-in history page at the path of the
   real one (script.js runs nowhere else). The popup is handed out with one
   extra line before its own script: the hook that installs the fake chrome.*
   API. popup.js itself is untouched. */
function serve() {
  const server = http.createServer((request, response) => {
    let { pathname } = new URL(request.url, "http://127.0.0.1");
    if (pathname === "/page") {
      pathname = "/tests/pages/standin.html";
    }
    const file = path.join(ROOT, path.normalize(decodeURIComponent(pathname)));
    let body;
    try {
      if (!file.startsWith(ROOT + path.sep)) {
        throw new Error("outside the repository");
      }
      body = fs.readFileSync(file);
    } catch (e) {
      response.writeHead(404);
      response.end();
      return;
    }
    if (pathname === "/chrome-ext/popup.html") {
      const hook = '<script>parent.installFakeChrome(window);</script>\n    <script src="popup.js">';
      const html = body.toString("utf8");
      body = html.replace('<script src="popup.js">', hook);
      if (body === html) {
        throw new Error("popup.html no longer loads popup.js the way run.js expects");
      }
    }
    response.writeHead(200, {
      "content-type": TYPES[path.extname(file)] || "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function openPage(chrome) {
  const { browserContextId } = await chrome.send("Target.createBrowserContext"); // its own localStorage
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank", browserContextId });
  const page = await chrome.attach(targetId);
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  page.dispose = () => chrome.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
  return page;
}

function loaded(page) {
  return new Promise((resolve) => {
    page.on((method) => {
      if (method === "Page.loadEventFired") {
        resolve();
      }
    });
  });
}

// the names (and options) of the tests a page defines
async function listTests(chrome, url) {
  const page = await openPage(chrome);
  try {
    const ready = loaded(page);
    await page.send("Page.navigate", { url });
    await ready;
    return await page.evaluate("T.tests.map(function (t) { return { name: t.name, realTime: !!t.opts.realTime }; })");
  } finally {
    await page.dispose();
  }
}

async function runPageTest(chrome, url, test) {
  const page = await openPage(chrome);
  let limit;
  try {
    const outcome = new Promise((resolve) => {
      page.on((method, params) => {
        if (method === "Runtime.bindingCalled" && params.name === "__erasureTestDone") {
          resolve(JSON.parse(params.payload));
        } else if (method === "Runtime.bindingCalled" && params.name === "__erasureCdp") {
          // a test asks for a DevTools command, such as a real key press
          const call = JSON.parse(params.payload);
          const reply = (error, result) =>
            page.evaluate("__erasureCdpReply(" + [call.id, error, result].map((v) => JSON.stringify(v ?? null)).join(", ") + ")");
          page.send(call.method, call.params).then((result) => reply(null, result), (e) => reply(e.message));
        } else if (method === "Emulation.virtualTimeBudgetExpired") {
          resolve({ ok: false, hung: "it was still running after " + VIRTUAL_BUDGET_MS / 60000 + " minutes of page time" });
        }
      });
      limit = setTimeout(() => {
        resolve({ ok: false, hung: "it did not finish within " + REAL_LIMIT_MS / 1000 + " seconds", frozen: true });
      }, REAL_LIMIT_MS);
    });
    await page.send("Runtime.addBinding", { name: "__erasureTestDone" });
    await page.send("Runtime.addBinding", { name: "__erasureCdp" });
    if (!test.realTime) {
      await page.send("Emulation.setVirtualTimePolicy", { policy: "pause", initialVirtualTime: NOON / 1000 });
    }
    await page.send("Page.navigate", { url: url + "&test=" + encodeURIComponent(test.name) });
    if (!test.realTime) {
      await page.send("Emulation.setVirtualTimePolicy", {
        policy: "pauseIfNetworkFetchesPending",
        budget: VIRTUAL_BUDGET_MS,
      });
    }
    const result = await outcome;
    if (result.hung) {
      // a page stuck in an endless loop cannot answer either
      const partial = await Promise.race([
        page.evaluate("T.partial()").catch(() => null),
        new Promise((resolve) => setTimeout(resolve, 2000, null)),
      ]);
      result.failures = [result.hung].concat(partial ? partial.failures.concat(partial.pageErrors) : []);
      result.log = partial ? partial.log : [];
    }
    return result;
  } catch (e) {
    return { ok: false, failures: [String((e && e.stack) || e)], log: [] };
  } finally {
    clearTimeout(limit);
    await page.dispose();
  }
}

async function runExtensionTest(test) {
  let limit;
  try {
    await Promise.race([
      test.fn(),
      new Promise((resolve, reject) => {
        limit = setTimeout(() => reject(new Error("it did not finish within " + REAL_LIMIT_MS / 1000 + " seconds")), REAL_LIMIT_MS);
      }),
    ]);
    return { ok: true, failures: [], log: [] };
  } catch (e) {
    return { ok: false, failures: [String((e && e.message) || e)], log: [] };
  } finally {
    clearTimeout(limit);
  }
}

async function inParallel(jobs, width, fn) {
  const queue = jobs.slice();
  async function worker() {
    while (queue.length) {
      await fn(queue.shift());
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
}

async function main() {
  const wanted = process.argv.slice(2).map((word) => word.toLowerCase());
  const chosen = (test) =>
    wanted.length === 0 || wanted.some((word) => (test.group + " " + test.name).toLowerCase().includes(word));

  const startedAt = Date.now();
  const server = await serve();
  const base = "http://127.0.0.1:" + server.address().port;
  const pages = {
    script: base + "/page?hl=en&page=youtube_comments",
    popup: base + "/tests/pages/popup-host.html?host=1",
  };
  const chrome = await launch(["--disable-extensions"]);
  const results = [];

  function report(test, result) {
    results.push(result);
    console.log((result.ok ? "PASS  " : "FAIL  ") + test.group.padEnd(11) + test.name);
    if (!result.ok) {
      result.failures.forEach((line) => console.log("        - " + line));
      result.log.slice(-15).forEach((line) => console.log("          | " + line));
    }
  }

  try {
    const jobs = [];
    for (const group of Object.keys(pages)) {
      for (const test of await listTests(chrome, pages[group])) {
        jobs.push({ group, name: test.name, realTime: test.realTime });
      }
    }
    const width = Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 2)));
    await Promise.all([
      inParallel(jobs.filter(chosen), width, async (test) => {
        report(test, await runPageTest(chrome, pages[test.group], test));
      }),
      // each of these drives a Chrome of its own
      inParallel(
        extensionTests.map((test) => ({ group: "extension", name: test.name, fn: test.fn })).filter(chosen),
        3,
        async (test) => {
          report(test, await runExtensionTest(test));
        }
      ),
    ]);
  } finally {
    await chrome.close();
    server.close();
  }

  const failed = results.filter((result) => !result.ok).length;
  console.log(
    "\n" + (results.length - failed) + " passed, " + failed + " failed (" + Math.round((Date.now() - startedAt) / 1000) + " s)"
  );
  if (failed > 0 || results.length === 0) {
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
