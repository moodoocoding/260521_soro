import { randomBytes, randomUUID } from "node:crypto";
import { FIRST_YEAR, hash, identityKey, locationOf, reviewRoster, studentCode, template, csvText, validStudentName, YearError } from "./roster.mjs";

export const activeRef = db => db.collection("settings").doc("activeSchoolYear");
const base = (db,year) => db.collection("schoolYears").doc(String(year));
const enrollments = (db,year) => base(db,year).collection("enrollments");
const codes = (db,year) => base(db,year).collection("codes");
const activeYear = snap => snap.exists ? snap.data().year : FIRST_YEAR;
const wrongYear = () => new YearError("학년도가 바뀌었습니다. 새로고침한 뒤 다시 로그인하세요.", 409);
const denied = () => new YearError("관리자로 다시 로그인하세요.", 403);
const badLogin = () => new YearError("현재 학년도 학년·반·번호·이름과 비밀번호를 확인하세요.", 401);
const badCode = () => new YearError("학생 정보와 선생님이 발급한 일회용 코드를 확인하세요.", 403);

async function roster(db, year, tx) {
  const source = year === FIRST_YEAR ? db.collection("users") : enrollments(db,year);
  const snapshot = await (tx ? tx.get(source) : source.get());
  return snapshot.docs.flatMap(doc => {
    const p = doc.data();
    if (p.admin || p.inactive || (year !== FIRST_YEAR && !p.active)) return [];
    return [{ uid:doc.id, name:String(p.name || "").trim().normalize("NFC"),
      grade:Number(p.grade), classNum:Number(p.classNum), number:Number(p.number),
      registered:year === FIRST_YEAR || !!p.registered }];
  }).sort((a,b) => a.grade-b.grade || a.classNum-b.classNum || a.number-b.number || a.uid.localeCompare(b.uid));
}

async function activate(db, admin, body) {
  return db.runTransaction(async tx => {
    const year = activeYear(await tx.get(activeRef(db)));
    if (year !== body.year || body.confirm !== String(year + 1)) throw wrongYear();
    if ((await tx.get(db.collection("users").doc(admin))).data()?.admin !== true) throw denied();
    const target = base(db,year+1);
    if ((await tx.get(target)).exists) throw new YearError("이미 확정된 학년도입니다.", 409);
    const students = await roster(db, year, tx);
    const result = reviewRoster(students, body.csv, body.classes, year+1);
    if (result.errors.length || body.digest !== result.digest) {
      throw new YearError("명단이나 학급 수가 바뀌었습니다. 다시 검토하세요.", 409);
    }
    const byCode = new Map(students.map(p => [studentCode(p.uid),p]));
    for (const { line, code, ...row } of result.rows) {
      const prev = byCode.get(code);
      const uid = prev?.uid ?? "soro-" + randomUUID();
      // Reserve the future Auth UID now. No changes to existing logins or files.
      tx.create(target.collection("enrollments").doc(uid), {
        ...row, registered:prev?.registered ?? false,
        ...(row.active ? { userKey:identityKey(row), seatVersion:randomUUID() } : {})
      });
    }
    const state = { year:result.year, classes:result.classes, maxNumber:result.maxNumber };
    tx.create(target, { ...state, counts:result.counts, total:result.total, digest:result.digest,
      previousYear:year, activatedBy:admin, activatedAt:new Date().toISOString() });
    tx.set(activeRef(db), state);
    return state;
  });
}

export async function findEnrollment(db, year, userKey) {
  if (!Number.isInteger(year) || year <= FIRST_YEAR || typeof userKey !== "string") return null;
  const snap = await enrollments(db,year).where("userKey","==",userKey).limit(2).get();
  return snap.size === 1 && snap.docs[0].data().active ? snap.docs[0] : null;
}

// Legacy logins are bound to a 2026 seat. Only edit year-specific enrollments.
async function manageStudent(db, admin, body) {
  const {year, operation, code, expected} = body;
  if (year <= FIRST_YEAR || !["add","edit","leave"].includes(operation))
    throw new YearError("학년도 전환 이후의 학생 소속만 변경할 수 있습니다.");
  return db.runTransaction(async tx=>{
    const active = await tx.get(activeRef(db));
    if (activeYear(active)!==year) throw wrongYear();
    if ((await tx.get(db.collection("users").doc(admin))).data()?.admin!==true) throw denied();
    const students=await roster(db,year,tx);
    const prev=students.find(p=>studentCode(p.uid)===code);
    if (operation==="add" ? code || expected : !prev || identityKey(prev)!==expected)
      throw new YearError("학생 정보가 변경되었습니다. 명단을 새로 불러오세요.",409);
    const uid=prev?.uid ?? "soro-"+randomUUID();
    const ref=enrollments(db,year).doc(uid);
    const state=active.data();
    const previousVersion=prev && (await tx.get(ref)).data()?.seatVersion;
    let after=null;
    if (operation==="leave") {
      tx.update(ref,{active:false,kind:"전출",userKey:null,to:""});
    } else {
      const {grade,classNum,number}=body;
      const name=typeof body.name==="string"?body.name.trim().normalize("NFC"):"";
      if (!validStudentName(name) || ![grade,classNum,number].every(Number.isInteger) ||
          grade<1 || grade>6 || classNum<1 || classNum>state.classes[grade] || number<1 || number>999)
        throw new YearError("이름과 소속을 확인하세요. 현재 학년도 학급만 선택할 수 있습니다.");
      after={name,grade,classNum,number};
      const to=locationOf(after);
      if (students.some(p=>p.uid!==uid && locationOf(p)===to)) throw new YearError("이미 사용 중인 학년·반·번호입니다.");
      const fields={...after,to,userKey:identityKey(after),seatVersion:randomUUID()};
      if (prev) tx.update(ref,fields);
      else tx.create(ref,{...fields,kind:"전입",active:true,registered:false,from:""});
      if (number>state.maxNumber) {
        tx.update(activeRef(db),{maxNumber:number});
        tx.update(base(db,year),{maxNumber:number});
      }
    }
    if (prev) {
      tx.delete(codes(db,year).doc(uid));
      // Storage checks the current year and the contest. Retire the old random
      // version in the year document so stale logins cannot overwrite media.
      if (previousVersion) tx.update(activeRef(db),{retiredSeats:[...(state.retiredSeats || []),previousVersion]});
    }
    tx.create(base(db,year).collection("studentChanges").doc(),{
      uid,operation,admin,at:new Date().toISOString(),before:prev?identityKey(prev):null,after:after?identityKey(after):null
    });
    return {code:studentCode(uid)};
  });
}

async function issueCodes(db, body, admin) {
  const { year, group, code } = body;
  if (year <= FIRST_YEAR) throw wrongYear();
  return db.runTransaction(async tx => {
    if (activeYear(await tx.get(activeRef(db))) !== year) throw wrongYear();
    const rows = (await roster(db, year, tx)).filter(p => code
      ? studentCode(p.uid) === code
      : !p.registered && p.grade + "-" + p.classNum === group);
    if (!rows.length) throw new YearError("발급할 대상이 없습니다. 명단을 새로 불러오세요.");
    const output = [["학년도","학년","반","번호","이름","용도","일회용 코드","만료일(한국 시간)"]];
    for (const p of rows) {
      const value = "S" + randomBytes(8).toString("hex").toUpperCase();
      const use = p.registered ? "reset" : "signup";
      const expires = Date.now() + (p.registered ? 3600000 : 7*86400000);
      tx.set(codes(db,year).doc(p.uid), { digest:hash(value), use, expires, issuedBy:admin });
      output.push([year,p.grade,p.classNum,p.number,p.name,p.registered ? "비밀번호 초기화" : "가입",
        value, new Date(expires).toLocaleString("ko-KR",{ timeZone:"Asia/Seoul" })]);
    }
    return { csv:csvText(output), count:rows.length };
  });
}

export async function verifyCode(tx, db, year, uid, input, use) {
  const ref = codes(db,year).doc(uid);
  const code = (await tx.get(ref)).data();
  if (!code || code.use !== use || code.expires <= Date.now() ||
      code.digest !== hash(String(input || "").trim().toUpperCase())) throw badCode();
  return ref;
}

// Firebase verifies the original password. Do not expose the UID lookup or the
// account's permanent login address to an unauthenticated browser.
async function verifyPassword(account, password) {
  const key = "AIzaSyDe9QrX3PWh67cl9_B8LoM8Q6BOsJNLVf8";
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + key, {
    method:"POST", headers:{ "Content-Type":"application/json" },
    body:JSON.stringify({ email:account.email, password, returnSecureToken:true }),
    signal:AbortSignal.timeout(10000)
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result.localId === account.uid && !!result.idToken;
}

async function studentSession({ db,auth,checkPassword = verifyPassword }, body) {
  const { year, userKey, password, action } = body;
  if (typeof password !== "string" || !password || password.length > 4096) throw badLogin();
  const enrollment = await findEnrollment(db,year,userKey);
  if (!enrollment) throw action === "signup" ? badCode() : badLogin();
  const uid = enrollment.id;
  async function verifyEnrollment(tx) {
    const current = (await tx.get(enrollment.ref)).data();
    if (!current?.active || current.userKey!==userKey || current.registered!==enrollment.data().registered ||
        current.seatVersion!==enrollment.data().seatVersion) throw badLogin();
  }
  const profile = db.collection("users").doc(uid);
  if (action === "signup") {
    if (password.length < 6 || enrollment.data().registered) throw badCode();
    await db.runTransaction(async tx => {
      if (activeYear(await tx.get(activeRef(db))) !== year) throw wrongYear();
      if ((await tx.get(profile)).exists) throw badCode();
      await verifyEnrollment(tx);
      const ref = await verifyCode(tx, db, year, uid, body.code, "signup");
      tx.delete(ref);
    });
    await auth.createUser({ uid, email:uid + "@soro.local", password });
  } else {
    let account;
    try { account = await auth.getUser(uid); }
    catch (error) { if (error.code === "auth/user-not-found") throw badLogin(); throw error; }
    if (account.disabled || account.customClaims?.admin || !await checkPassword(account,password)) throw badLogin();
  }
  // A retry of login also completes a signup interrupted after Auth creation.
  await db.runTransaction(async tx => {
    if (activeYear(await tx.get(activeRef(db))) !== year) throw wrongYear();
    const id = await tx.get(profile);
    await verifyEnrollment(tx);
    if (id.data()?.admin || id.data()?.inactive) throw badLogin();
    if (!enrollment.data().registered) {
      if (!id.exists) tx.create(profile, { studentCode:studentCode(uid), firstYear:year });
      tx.update(enrollment.ref, { registered:true });
    } else if (!id.exists) throw badLogin();
  });
  return { token:await auth.createCustomToken(uid, {
    schoolYear:year, grade:enrollment.data().grade, seatVersion:enrollment.data().seatVersion
  }) };
}

export async function schoolAction(services, body, bearer) {
  const { db, auth } = services;
  if (!Number.isInteger(body?.year)) throw wrongYear();
  const student = ["login","signup"].includes(body.action);
  let admin;
  if (!student) {
    if (!bearer?.startsWith("Bearer ")) throw denied();
    try { admin = (await auth.verifyIdToken(bearer.slice(7), true)).uid; }
    catch { throw denied(); }
    if ((await db.collection("users").doc(admin).get()).data()?.admin !== true) throw denied();
  }
  const year = activeYear(await activeRef(db).get());
  if (body.year !== year) throw wrongYear();
  if (student) return studentSession(services, body);
  if (body.action === "activate") return activate(db, admin, body);
  if (body.action === "manageStudent") return manageStudent(db,admin,body);
  if (body.action === "codes") return issueCodes(db, body, admin);
  const students = await roster(db,year);
  if (body.action === "studentHistory") {
    const student=students.find(p=>studentCode(p.uid)===body.code);
    if (!student) throw new YearError("현재 명단에 없는 학생입니다.");
    const history=[];
    for (let y=year;y>=FIRST_YEAR;y--) {
      const source=y===FIRST_YEAR ? db : base(db,y);
      const record=await source.collection(y===FIRST_YEAR?"users":"enrollments").doc(student.uid).get();
      const p=record.data();
      if (!p?.grade || p.admin || p.inactive || p.active===false) continue;
      const works=await source.collection("submissions").where("uid","==",student.uid).select("contestId").get();
      history.push({year:y,seat:locationOf(p),contests:works.docs.map(d=>d.data().contestId).filter(id=>id && id!=="pixelart_draft")});
    }
    return {history};
  }
  if (body.action === "roster") return {
    csv:template(students), students:students.map(({uid, ...p}) => ({...p,code:studentCode(uid)}))
  };
  if (body.action === "preview") return reviewRoster(students,body.csv,body.classes,year+1);
  throw new YearError("지원하지 않는 요청입니다.");
}
