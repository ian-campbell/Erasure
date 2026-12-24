"use strict";

/* Starts a throwaway headless Chrome and talks to it over the DevTools
   protocol (through a pipe, so no port is opened).

   Nothing here can reach the internet: every host name except 127.0.0.1 is
   made unresolvable, so even a test that opens a myactivity.google.com
   address only ever sees the local stand-in page. */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function findChrome() {
  if (process.env.CHROME) {
    return process.env.CHROME;
  }
  const candidates = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
      candidates.push(path.join(dir, name));
    }
  }
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) {
    throw new Error("Chrome was not found. Set the CHROME environment variable to its path.");
  }
  return found;
}

async function launch(extraArgs = []) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "erasure-tests-"));
  const child = spawn(
    findChrome(),
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--use-mock-keychain",
      "--password-store=basic",
      "--mute-audio",
      "--lang=en-US",
      "--window-size=1000,800",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
      "--remote-debugging-pipe",
      "--user-data-dir=" + profile,
      ...extraArgs,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
  );
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const waiting = new Map();
  const listeners = new Set();
  let lastId = 0;
  let pending = Buffer.alloc(0);

  child.stdio[4].on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    let end;
    while ((end = pending.indexOf(0)) !== -1) {
      const message = JSON.parse(pending.subarray(0, end).toString("utf8"));
      pending = pending.subarray(end + 1);
      const call = message.id && waiting.get(message.id);
      if (call) {
        waiting.delete(message.id);
        if (message.error) {
          call.reject(new Error(call.method + ": " + message.error.message));
        } else {
          call.resolve(message.result);
        }
      } else {
        listeners.forEach((fn) => fn(message));
      }
    }
  });
  child.stdio[3].on("error", () => {}); // Chrome went away: the exit handler below reports it
  child.once("exit", () => {
    waiting.forEach((call) => call.reject(new Error("Chrome exited during " + call.method)));
    waiting.clear();
  });

  function send(method, params, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, { resolve, reject, method });
      child.stdio[3].write(JSON.stringify({ id, method, params: params || {}, sessionId }) + "\0");
    });
  }

  // attach to a page and return its own send / on / evaluate
  async function attach(targetId) {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const own = new Set();
    const relay = (message) => {
      if (message.sessionId === sessionId) {
        own.forEach((fn) => fn(message.method, message.params));
      }
    };
    listeners.add(relay);
    const page = {
      targetId,
      send: (method, params) => send(method, params, sessionId),
      on: (fn) => own.add(fn),
      async evaluate(expression) {
        const answer = await page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (answer.exceptionDetails) {
          const thrown = answer.exceptionDetails.exception;
          throw new Error((thrown && thrown.description) || answer.exceptionDetails.text);
        }
        return answer.result.value;
      },
    };
    return page;
  }

  return {
    send,
    // events of the browser itself, not of a page
    on: (fn) =>
      listeners.add((message) => {
        if (!message.sessionId) {
          fn(message.method, message.params);
        }
      }),
    attach,
    async close() {
      send("Browser.close").catch(() => {});
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(timer);
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

module.exports = { launch };
