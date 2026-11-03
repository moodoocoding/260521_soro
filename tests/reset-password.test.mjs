import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { handlePasswordResetRequest } from "../server/reset-password.mjs";
import { POST } from "../api/reset-password.mjs";

const studentKey = "4_2_7_테스트";
const endpoint = "https://26soro.vercel.app/api/reset-password";

// A serializable in-memory Firestore double: changes commit together, and a
// rejected transaction makes no writes. No test contacts an actual student account.
function fixture({ admin = false, claims = {}, disabled = false } = {}) {
  const documents = new Map([["users/random-new-uid", { admin, name: "테스트" }],
    ["submissions/old-artwork", { image: "keep-this", prizeStatus: "delivered" }]]);
  let time = Date.parse("2026-11-03T03:10:00Z");
  let queue = Promise.resolve();
  const updates = [], lookups = [];
  const snapshot = ref => ({ exists: documents.has(ref.path), data: () => structuredClone(documents.get(ref.path)) });
  const db = {
    failFinalAudit: false,
    collection(collection) {
      return { doc(id) {
        const ref = { path: `${collection}/${id}`, async set(data, options) {
          if (db.failFinalAudit && collection === "passwordResets" && options?.merge) throw new Error("offline");
          documents.set(ref.path, options?.merge ? { ...documents.get(ref.path), ...data } : structuredClone(data));
        } };
        return ref;
      } };
    },
    runTransaction(work) {
      const run = queue.then(async () => {
        const writes = [];
        await work({
          async getAll(...refs) { return refs.map(snapshot); },
          set(ref, data) { writes.push(() => documents.set(ref.path, structuredClone(data))); },
          update(ref, data) { writes.push(() => documents.set(ref.path, { ...documents.get(ref.path), ...data })); }
        });
        writes.forEach(write => write());
      });
      queue = run.catch(() => {});
      return run;
    }
  };
  const auth = {
    async getUserByEmail(email) {
      lookups.push(email);
      return { uid: "random-new-uid", disabled, customClaims: claims };
    },
    async updateUser(uid, data) {
      // Password must not change unless the new-password flag and record exist.
      assert.equal(documents.get(`users/${uid}`).mustChangePassword, true);
      assert.equal(documents.get(`passwordResets/${uid}`).status, "processing");
      updates.push({ uid, ...data });
    }
  };
  const getServices = () => ({ auth, db, now: () => time });
  return { auth, db, getServices, documents, lookups, updates, advance: ms => { time += ms; },
    hourKey: () => `_passwordResetLimits/hour_${Math.floor(time / 3_600_000)}` };
}

function request(payload = { userKey: studentKey }, options = {}) {
  const { headers, ...rest } = options;
  return new Request(endpoint, {
    method: "POST", body: JSON.stringify(payload),
    ...rest,
    headers: { "content-type": "application/json", origin: "https://26soro.vercel.app", ...headers }
  });
}

test("unsigned student request resets the real Firebase uid, preserves artwork, and returns a unique temporary password", async () => {
  const f = fixture();
  const response = await handlePasswordResetRequest(request({ userKey: studentKey, targetUid: "someone-else" }), f.getServices);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(result.status, "success");
  assert.match(result.tempPassword, /^Soro![A-Za-z0-9_-]{12}$/);
  assert.equal(f.updates[0].uid, "random-new-uid");
  assert.equal(f.updates[0].password, result.tempPassword);
  const expectedEmail = `u${createHash("sha256").update(studentKey).digest("hex").slice(0, 24)}@soro.local`;
  assert.equal(f.lookups[0], expectedEmail);
  const record = f.documents.get("passwordResets/random-new-uid");
  assert.equal(record.status, "done");
  assert.equal(record.name, "테스트");
  assert.equal(record.source, "vercel");
  assert.ok(!JSON.stringify([...f.documents]).includes(result.tempPassword));
  assert.deepEqual(f.documents.get("submissions/old-artwork"), { image: "keep-this", prizeStatus: "delivered" });
});

test("missing or malformed identity never reaches Firebase", async () => {
  let calls = 0;
  for (const payload of [null, {}, { userKey: 123 }, { userKey: "wrong" }, { userKey: "1_1_1_테스트" }]) {
    const response = await handlePasswordResetRequest(request(payload), () => { calls++; });
    assert.equal(response.status, 400);
  }
  const badJson = await handlePasswordResetRequest(request({}, { body: "{" }), () => { calls++; });
  assert.equal(badJson.status, 400);
  assert.equal(calls, 0);
});

test("unknown and missing-profile accounts are not recreated or modified", async () => {
  const missingAuth = fixture();
  missingAuth.auth.getUserByEmail = async () => { throw Object.assign(new Error(), { code: "auth/user-not-found" }); };
  assert.equal((await handlePasswordResetRequest(request(), missingAuth.getServices)).status, 404);
  assert.equal(missingAuth.updates.length, 0);
  const missingProfile = fixture();
  missingProfile.documents.delete("users/random-new-uid");
  assert.equal((await handlePasswordResetRequest(request(), missingProfile.getServices)).status, 404);
  assert.equal(missingProfile.updates.length, 0);
});

test("administrator and disabled accounts cannot use student reset", async () => {
  for (const options of [{ admin: true }, { claims: { admin: true } }, { disabled: true }]) {
    const f = fixture(options);
    assert.equal((await handlePasswordResetRequest(request(), f.getServices)).status, 403);
    assert.equal(f.updates.length, 0);
    assert.ok(!f.documents.has("passwordResets/random-new-uid"));
  }
  const teacher = fixture();
  assert.equal((await handlePasswordResetRequest(request({ userKey: "5_1_27_김태호" }), teacher.getServices)).status, 403);
  assert.equal(teacher.lookups.length, 0);
});

test("simultaneous resets change a student's password only once", async () => {
  const f = fixture();
  const responses = await Promise.all([
    handlePasswordResetRequest(request(), f.getServices),
    handlePasswordResetRequest(request(), f.getServices)
  ]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 429]);
  assert.equal(responses.find(r => r.status === 429).headers.get("retry-after"), "60");
  assert.equal(f.updates.length, 1);
  f.advance(61_000);
  const next = await handlePasswordResetRequest(request(), f.getServices);
  assert.equal(next.status, 200);
  assert.notEqual(f.updates[0].password, f.updates[1].password);
});

test("classroom resets are not blocked by the old 30-per-hour cap or shared IP", async () => {
  const f = fixture();
  let id = 0;
  f.auth.getUserByEmail = async () => {
    const uid = `student-${++id}`;
    f.documents.set(`users/${uid}`, { name: "테스트" });
    return { uid };
  };
  const responses = await Promise.all(Array.from({ length: 35 }, (_, i) =>
    handlePasswordResetRequest(request({ userKey: `4_2_${i + 1}_테스트` }, {
      headers: { "x-forwarded-for": "192.0.2.1" }
    }), f.getServices)));
  assert.ok(responses.every(response => response.status === 200));
  assert.equal(f.updates.length, 35);
  assert.equal(new Set(f.updates.map(update => update.password)).size, 35);
});

test("durable hourly limit refuses requests before changing passwords", async () => {
  const f = fixture();
  f.documents.set(f.hourKey(), { count: 300 });
  const response = await handlePasswordResetRequest(request(), f.getServices);
  assert.equal(response.status, 429);
  assert.equal(f.updates.length, 0);
  assert.ok(!f.documents.has("_passwordResetLimits/random-new-uid"));
});

test("GET, cross-origin, form and oversized requests cannot change a password", async () => {
  const cases = [
    [new Request(endpoint), 405],
    [request({}, { headers: { origin: "https://other.example" } }), 403],
    [request({}, { headers: { "sec-fetch-site": "cross-site" } }), 403],
    [request({}, { headers: { "content-type": "application/x-www-form-urlencoded" } }), 415],
    [request({ userKey: "x".repeat(5000) }), 413]
  ];
  for (const [req, expected] of cases) {
    const response = await handlePasswordResetRequest(req, () => { assert.fail("Firebase should not be initialized"); });
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("Firebase failure does not return a temporary password or lose its audit record", async () => {
  const f = fixture();
  f.auth.updateUser = async () => { throw Object.assign(new Error("do not expose"), { code: "auth/insufficient-permission" }); };
  const response = await handlePasswordResetRequest(request(), f.getServices);
  const result = await response.json();
  assert.equal(response.status, 503);
  assert.equal(result.status, "error");
  assert.equal(result.tempPassword, undefined);
  assert.ok(!JSON.stringify(result).includes("do not expose"));
  assert.equal(f.documents.get("passwordResets/random-new-uid").status, "failed");
});

test("after Auth success a final status-write failure still delivers the password", async () => {
  const f = fixture();
  f.db.failFinalAudit = true;
  const response = await handlePasswordResetRequest(request(), f.getServices);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).tempPassword, f.updates[0].password);
  assert.equal(f.documents.get("passwordResets/random-new-uid").status, "processing");
});

test("the actual API fails clearly without server credentials", async () => {
  const previous = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  try {
    const response = await POST(request());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).status, "error");
  } finally {
    if (previous !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = previous;
  }
});

test("browser reset works while the Firebase CDN module is absent, without sending passwords to Apps Script", async () => {
  const source = await readFile(new URL("../app.js", import.meta.url), "utf8");
  const bootstrap = source.slice(0, source.indexOf("// contestLocks global object"));
  const calls = [];
  const context = vm.createContext({
    atob, URLSearchParams, console,
    localStorage: { removeItem() {} },
    sessionStorage: { getItem() { return null; } },
    window: { location: { search: "" }, soroFirebaseReady: new Promise(() => {}) },
    async fetch(url, init) {
      calls.push({ url, ...init });
      return Response.json({ status: "success", tempPassword: "Soro!example" });
    }
  });
  vm.runInContext(bootstrap, context);
  const result = await vm.runInContext(`callBackend({action:"resetPassword", userKey:"${studentKey}", _rawPassword:"never-send"})`, context);
  assert.equal(result.status, "success");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/reset-password");
  assert.deepEqual(JSON.parse(calls[0].body), { userKey: studentKey });
  context.fetch = async () => new Response("not deployed", { status: 404 });
  assert.equal((await vm.runInContext(`resetFirebasePassword("${studentKey}")`, context)).status, "error");
});
