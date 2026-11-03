import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { getFirebaseServices } from "../server/firebase-admin.mjs";

// Manual deployment smoke test. Never targets an existing student or logs secrets.
// Usage: node scripts/live-reset-smoke.mjs <key-file> <deployment-url> <vercel-cli-js>
const [keyFile, deployment, cliFile] = process.argv.slice(2);
if (!keyFile || !deployment || !cliFile) {
  throw new Error("Usage: live-reset-smoke.mjs <key-file> <deployment-url> <vercel-cli-js>");
}
process.env.FIREBASE_SERVICE_ACCOUNT_JSON = await readFile(keyFile, "utf8");
const { auth, db } = getFirebaseServices();
const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
const userKey = `4_99_99_초기화테스트${suffix}`;
const uid = `soro-reset-smoke-${suffix}`;
const hash = createHash("sha256").update(userKey).digest("hex").slice(0, 24);
const email = `u${hash}@soro.local`;
const origin = new URL(deployment).origin;
const browserSource = await readFile(new URL("../firebase-backend.js", import.meta.url), "utf8");
const apiKey = browserSource.match(/apiKey:\s*"([^"]+)"/)[1];
let created = false;

async function clientAuth(action, body) {
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${apiKey}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const result = await response.json();
  return { success: response.ok, result };
}

async function resetOnDeployment(requestUserKey = userKey) {
  const args = [cliFile, "curl", `${origin}/api/reset-password`,
    "--scope", "panthea0-9353s-projects", "--",
    // Schannel cannot always reach revocation lists on the school network.
    // Keep TLS trust/hostname verification; tolerate only unavailable CRL servers.
    ...(process.platform === "win32" ? ["--ssl-revoke-best-effort"] : []),
    "--silent", "--show-error", "--request", "POST",
    "--header", "Content-Type: application/json", "--header", `Origin: ${origin}`,
    "--data", JSON.stringify({ userKey: requestUserKey })];
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    // Do not print response bodies or CLI diagnostics that could contain a password.
    child.stderr.resume();
    child.once("error", () => reject(new Error("Vercel test request could not start.")));
    child.once("close", code => code === 0 ? resolve(stdout) : reject(new Error("Vercel test request failed.")));
  });
  try { return JSON.parse(output); }
  catch { throw new Error("The deployed reset API did not return JSON."); }
}

if (process.argv.includes("--probe")) {
  const response = await resetOnDeployment("");
  console.log(JSON.stringify({ status: response.status, message: response.message, errorCode: response.error?.code }));
  process.exit(response.status === "error" ? 0 : 1);
}

try {
  await auth.createUser({ uid, email, password: `Before!${randomBytes(12).toString("hex")}` });
  created = true;
  await db.collection("users").doc(uid).set({ userKey, grade: 4, classNum: 99, number: 99, name: `초기화테스트${suffix}` });
  console.log("Temporary test account created (no existing student changed).");

  const reset = await resetOnDeployment();
  assert.equal(reset.status, "success", `Reset failed: ${reset.message || "unknown"}`);
  assert.equal(typeof reset.tempPassword, "string");
  const profile = (await db.collection("users").doc(uid).get()).data();
  assert.equal(profile.mustChangePassword, true);
  assert.equal((await db.collection("passwordResets").doc(uid).get()).data().status, "done");
  console.log("PASS: deployed API reset without teacher approval; profile and audit recorded.");

  const login = await clientAuth("signInWithPassword", { email, password: reset.tempPassword, returnSecureToken: true });
  assert.equal(login.success, true, "Temporary-password login failed.");
  console.log("PASS: Firebase login with the issued temporary password.");

  const newPassword = `After!${randomBytes(12).toString("hex")}`;
  const changed = await clientAuth("update", { idToken: login.result.idToken, password: newPassword, returnSecureToken: true });
  assert.equal(changed.success, true, "Student's own password change failed.");
  const updated = await fetch(`https://firestore.googleapis.com/v1/projects/soro-migration-test/databases/(default)/documents/users/${uid}?updateMask.fieldPaths=mustChangePassword`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${changed.result.idToken}` },
    body: JSON.stringify({ fields: { mustChangePassword: { booleanValue: false } } })
  });
  assert.equal(updated.ok, true, "Student could not clear the password-change flag.");
  const relogin = await clientAuth("signInWithPassword", { email, password: newPassword, returnSecureToken: true });
  assert.equal(relogin.success, true, "Login with the new password failed.");
  const oldLogin = await clientAuth("signInWithPassword", { email, password: reset.tempPassword, returnSecureToken: true });
  assert.equal(oldLogin.success, false, "Old temporary password was still accepted.");
  console.log("PASS: student changed password, cleared the flag, and logged in again; old password rejected.");
} catch (error) {
  // Assertion errors may include compared secrets; print only intentionally safe messages.
  console.error("Smoke test failed:", error.code || "verification-failed");
  process.exitCode = 1;
} finally {
  if (created) {
    const cleanup = db.batch();
    cleanup.delete(db.collection("users").doc(uid));
    cleanup.delete(db.collection("passwordResets").doc(uid));
    cleanup.delete(db.collection("_passwordResetLimits").doc(uid));
    const results = await Promise.allSettled([cleanup.commit(), auth.deleteUser(uid)]);
    if (results.some(result => result.status === "rejected")) {
      console.error("Test account cleanup incomplete:", uid);
      process.exitCode = 1;
    } else console.log("Temporary test account and its test records removed.");
  }
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
}
