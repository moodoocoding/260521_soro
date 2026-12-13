import { activeRef, findEnrollment, verifyCode } from "./school-year.mjs";
import { FIRST_YEAR, YearError } from "./roster.mjs";
import { createHash, randomBytes } from "node:crypto";

const ACCOUNT_COOLDOWN_MS = 60_000;
const HOURLY_LIMIT = 300;
const TEACHER_USER_KEY = "5_1_27_김태호";

export class ResetError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function parseStudentKey(userKey, year = FIRST_YEAR) {
  const match = typeof userKey === "string" &&
    userKey.match(/^([1-6])_([1-9]\d?)_([1-9]\d{0,2})_([^\r\n\u0000-\u001f]{1,80})$/u);
  if (!match || (year === FIRST_YEAR && +match[1] < 3) || match[4].trim() !== match[4]) {
    throw new ResetError(400, "학년/반/번호/이름을 정확히 입력해 주세요.");
  }
  return { userKey, grade: match[1], classNum: match[2], number: match[3], name: match[4] };
}

// No teacher approval or login is required. Only the server has Auth admin access.
export async function resetStudentPassword(userKey, { auth, db, now = Date.now }, { year = FIRST_YEAR, code } = {}) {
  const identity = parseStudentKey(userKey, year);
  if (year === FIRST_YEAR && userKey === TEACHER_USER_KEY) {
    throw new ResetError(403, "이 계정은 학생용 초기화 기능을 사용할 수 없습니다.");
  }
  const email = "u" + createHash("sha256").update(userKey).digest("hex").slice(0, 24) + "@soro.local";
  let account;
  try {
    // Email lookup also works for students whose uid changed after migration.
    if (year === FIRST_YEAR) {
      account = await auth.getUserByEmail(email);
    } else {
      const enrollment = await findEnrollment(db,year,userKey);
      if (!enrollment?.data().registered) throw new ResetError(403, "학생 정보와 선생님이 발급한 일회용 코드를 확인하세요.");
      account = await auth.getUser(enrollment.id);
    }
  } catch (error) {
    if (error.code === "auth/user-not-found") {
      throw new ResetError(404, "해당 정보로 가입된 계정이 없습니다. 입력한 정보를 다시 확인해 주세요.");
    }
    throw error;
  }
  if (account.disabled || account.customClaims?.admin === true) {
    throw new ResetError(403, "이 계정은 학생용 초기화 기능을 사용할 수 없습니다.");
  }

  const time = now();
  const hour = Math.floor(time / 3_600_000);
  const profileRef = db.collection("users").doc(account.uid);
  const accountLimitRef = db.collection("_passwordResetLimits").doc(account.uid);
  const hourLimitRef = db.collection("_passwordResetLimits").doc(`hour_${hour}`);
  const recordRef = db.collection("passwordResets").doc(account.uid);
  const resetAt = new Date(time).toISOString();

  // Durable counters: cold starts and concurrent server instances share the limit.
  // Do not limit by IP: a classroom can share one public school IP address.
  await db.runTransaction(async transaction => {
    const [profile, accountLimit, hourLimit, current] = await transaction.getAll(
      profileRef, accountLimitRef, hourLimitRef, activeRef(db)
    );
    if ((current.exists ? current.data().year : FIRST_YEAR) !== year) {
      throw new ResetError(409, "새로고침 후 현재 학년도로 다시 요청하세요.");
    }
    if (!profile.exists) {
      throw new ResetError(404, "학생 계정 정보를 찾을 수 없습니다. 입력한 정보를 다시 확인해 주세요.");
    }
    if (profile.data().admin === true) {
      throw new ResetError(403, "이 계정은 학생용 초기화 기능을 사용할 수 없습니다.");
    }
    const lastAttempt = accountLimit.data()?.lastAttempt;
    if (typeof lastAttempt === "number" && time - lastAttempt < ACCOUNT_COOLDOWN_MS) {
      throw new ResetError(429, "방금 초기화를 요청했습니다. 1분 후 다시 시도해 주세요.",
        Math.ceil((ACCOUNT_COOLDOWN_MS - (time - lastAttempt)) / 1000));
    }
    const count = hourLimit.data()?.count || 0;
    if (count >= HOURLY_LIMIT) {
      throw new ResetError(429, "초기화 요청이 많습니다. 잠시 후 다시 시도해 주세요.",
        Math.ceil(((hour + 1) * 3_600_000 - time) / 1000));
    }
    if (year > FIRST_YEAR) {
      const ref = await verifyCode(transaction, db, year, account.uid, code, "reset");
      transaction.delete(ref);
    }
    transaction.set(accountLimitRef, { lastAttempt: time });
    transaction.set(hourLimitRef, { count: count + 1 });
    // Set the flag and audit record BEFORE Auth changes, so a successful reset
    // always has a record and prompts the student to choose a new password.
    transaction.update(profileRef, { mustChangePassword: true });
    transaction.set(recordRef, {
      ...identity, year, uid: account.uid, requestedAt: resetAt, resetAt,
      status: "processing", source: "vercel"
    });
  });

  const tempPassword = `Soro!${randomBytes(9).toString("base64url")}`;
  try {
    await auth.updateUser(account.uid, { password: tempPassword });
  } catch (error) {
    await recordRef.set({ status: "failed" }, { merge: true }).catch(() => {});
    throw error;
  }
  // The earlier record/flag already committed. If this cosmetic status update
  // fails, still deliver the new password rather than leaving the student locked out.
  await recordRef.set({ status: "done" }, { merge: true }).catch(() => {
    console.error("[password-reset] audit-status-update-failed");
  });
  return { status: "success", tempPassword, message: "비밀번호를 초기화했습니다." };
}

function json(body, status, extraHeaders = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extraHeaders }
  });
}

export async function handlePasswordResetRequest(request, getServices) {
  if (request.method !== "POST") {
    return json({ status: "error", message: "지원하지 않는 요청입니다." }, 405, { Allow: "POST" });
  }
  const origin = request.headers.get("origin");
  if (request.headers.get("sec-fetch-site") === "cross-site" ||
      (origin && origin !== new URL(request.url).origin)) {
    return json({ status: "error", message: "사이트에서 다시 요청해 주세요." }, 403);
  }
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return json({ status: "error", message: "잘못된 요청 형식입니다." }, 415);
  }
  try {
    if (Number(request.headers.get("content-length")) > 4096) {
      throw new ResetError(413, "입력한 정보가 너무 깁니다.");
    }
    const text = await request.text();
    if (Buffer.byteLength(text) > 4096) throw new ResetError(413, "입력한 정보가 너무 깁니다.");
    let payload;
    try { payload = JSON.parse(text); }
    catch { throw new ResetError(400, "잘못된 요청 형식입니다."); }
    const year = payload?.year ?? FIRST_YEAR;
    if (!Number.isInteger(year) || year < FIRST_YEAR) throw new ResetError(400, "학년도를 확인하세요.");
    const identity = parseStudentKey(payload?.userKey,year);
    const services = getServices();
    return json(await resetStudentPassword(identity.userKey, services, {year,code:payload.code}), 200);
  } catch (error) {
    if (error instanceof ResetError || error instanceof YearError) {
      const headers = error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {};
      return json({ status: "error", message: error.message }, error.status, headers);
    }
    // Never log the payload, temporary password, or credential error messages.
    console.error("[password-reset] failed", { code: error.code || "unknown" });
    return json({ status: "error", message: "초기화 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요." }, 503);
  }
}
