import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>")).replace(/bootAuth\(\);\s*$/, "");
function browser() {
  let now = Date.parse("2026-10-21T14:00:00Z");
  const storage = new Map();
  const timers = new Map();
  const listeners = {};
  const app = { innerHTML: "", querySelector: () => ({ addEventListener() {} }) };
  let timerId = 0;
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } }, console,
    setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout: (id) => timers.delete(id),
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
    window: { addEventListener: (name, fn) => { listeners[name] = fn; } },
    document: { getElementById: () => app, addEventListener: (name, fn) => { listeners[name] = fn; }, visibilityState: "visible" },
  });
  vm.runInContext(script, context);
  vm.runInContext('go = () => {}; render = () => {}; refreshSignupCount = () => {};', context);
  return { context, storage, timers, listeners, app, jump: (time) => { now = time; } };
}
const expires = Date.parse("2026-10-25T03:00:00Z");
const data = { sessionToken: "ot1.payload.signature", sessionExpiresAt: expires };

test("reload restores app session without requesting a renewed session", async () => {
  const b = browser();
  b.context.saveSession(data);
  const saved = b.storage.get("overtimeSession");
  const reopened = browser();
  reopened.storage.set("overtimeSession", saved);
  let body;
  reopened.context.api = async (path, options) => { body = options.body; return { status: "approved", user: { email: "user@example.com" } }; };
  await reopened.context.bootAuth();
  assert.equal(body.idToken, data.sessionToken);
  assert.equal(body.issueSession, undefined);
  assert.equal(reopened.storage.get("overtimeSession"), saved);
  assert.equal(vm.runInContext("state.sessionExpiresAt", reopened.context), expires);
});

test("network and server failures retain saved session; 401 clears it", async () => {
  for (const status of [undefined, 500, 503, 401]) {
    const b = browser(); b.context.saveSession(data);
    b.context.api = async () => { throw Object.assign(new Error("failed"), { status }); };
    await b.context.bootAuth();
    assert.equal(b.storage.has("overtimeSession"), status !== 401);
    if (status !== 401) assert.match(b.app.innerHTML, /다시 시도/);
  }
});

test("Sunday noon timer, Safari wake and API calls clear expired sessions", async () => {
  for (const trigger of ["timer", "pageshow", "visibilitychange", "focus", "api", "boot"]) {
    const b = browser(); b.context.saveSession(data);
    const timer = [...b.timers.values()].at(-1);
    assert.equal(timer.delay, expires - Date.parse("2026-10-21T14:00:00Z"));
    b.jump(expires);
    if (trigger === "timer") timer.callback();
    else if (trigger === "api") await assert.rejects(b.context.api("/api/plans"), /일요일 낮 12시/);
    else if (trigger === "boot") await b.context.bootAuth();
    else b.listeners[trigger]();
    assert.equal(b.storage.has("overtimeSession"), false, trigger);
    assert.equal(vm.runInContext("state.idToken", b.context), null, trigger);
  }
});

test("logout propagates to another tab and never silently signs back in", () => {
  const b = browser(); b.context.saveSession(data);
  b.listeners.storage({ key: "overtimeSession", newValue: null });
  assert.equal(b.storage.has("overtimeSession"), false);
  assert.equal(b.timers.size, 0);
});

test("a vendor login starts at its own company even after another scope was selected", async () => {
  const b = browser();
  const user = { org: "vendor", company: "한빛건설", email: "vendor@example.com", isAdmin: false };
  b.context.api = async () => ({ ...data, status: "approved", user });
  vm.runInContext('state.planViewFilter = "__all__"; state.planVisibleDays = 10;', b.context);
  b.context.logout();
  assert.equal(b.context.planListQueryString(), "");
  vm.runInContext('state.planViewFilter = "다른 업체"; state.planVisibleDays = 15;', b.context);
  await b.context.onGoogleCredential({ credential: "google-token" });
  assert.equal(b.context.planListQueryString(), "");
  assert.equal(vm.runInContext("state.planVisibleDays", b.context), 5);
  assert.match(b.context.planViewFilterOptionsHtml([user.company]), /<option value="" selected>당사<\/option>/);
});

test("restoring another account resets the list scope while restoring the same account keeps it", async () => {
  const b = browser();
  b.context.saveSession(data);
  let user = { org: "hyundai", company: "현대건설(주)", email: "hyundai@example.com", isAdmin: false };
  b.context.api = async () => ({ status: "approved", user });
  await b.context.bootAuth();
  vm.runInContext('state.planViewFilter = "한빛건설"; state.planVisibleDays = 10;', b.context);
  await b.context.bootAuth();
  assert.equal(b.context.planListQueryString(), "?company=" + encodeURIComponent("한빛건설"));
  assert.equal(vm.runInContext("state.planVisibleDays", b.context), 10);
  user = { org: "vendor", company: "대성산업", email: "vendor@example.com", isAdmin: false };
  await b.context.bootAuth();
  assert.equal(b.context.planListQueryString(), "");
  assert.equal(vm.runInContext("state.planVisibleDays", b.context), 5);
  assert.match(b.context.planViewFilterOptionsHtml([user.company]), /<option value="" selected>당사<\/option>/);
});

test("a request completing after Sunday noon cannot return protected data after timer logout", async () => {
  const b = browser(); b.context.saveSession(data);
  let finish;
  b.context.fetch = () => new Promise((resolve) => { finish = resolve; });
  const pending = b.context.api("/api/plans");
  b.jump(expires);
  [...b.timers.values()].at(-1).callback();
  finish({ ok: true, json: async () => ({ plans: ["private"] }) });
  await assert.rejects(pending, /일요일 낮 12시/);
  assert.equal(b.storage.has("overtimeSession"), false);
});

test("reopening days later keeps the saved session until Sunday noon without renewal", async () => {
  const first = browser(); first.context.saveSession(data);
  const reopened = browser();
  const saved = first.storage.get("overtimeSession");
  reopened.storage.set("overtimeSession", saved);
  reopened.jump(Date.parse("2026-10-25T02:59:59Z"));
  let body;
  reopened.context.api = async (path, options) => {
    body = options.body;
    return { status: "approved", user: { email: "user@example.com" } };
  };
  await reopened.context.bootAuth();
  assert.equal(body.issueSession, undefined);
  assert.equal(reopened.storage.get("overtimeSession"), saved);
  assert.equal([...reopened.timers.values()].at(-1).delay, 1000);
  reopened.jump(expires);
  reopened.listeners.pageshow();
  assert.equal(reopened.storage.has("overtimeSession"), false);
});

test("a full week fits the browser timer and wake before expiry keeps the login", () => {
  const b = browser();
  const week = 7 * 24 * 3600000;
  b.context.saveSession({ ...data, sessionExpiresAt: Date.parse("2026-10-21T14:00:00Z") + week });
  assert.equal([...b.timers.values()].at(-1).delay, week);
  b.jump(Date.parse("2026-10-24T14:00:00Z"));
  for (const name of ["pageshow", "visibilitychange", "focus"]) b.listeners[name]();
  assert.equal(b.storage.has("overtimeSession"), true);
});
