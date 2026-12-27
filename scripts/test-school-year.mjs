// firebase emulators:exec --config migration/firebase.json --project demo-soro --only auth,firestore,storage "node scripts/test-school-year.mjs"
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { schoolAction } from "../server/school-year.mjs";
import { studentCode } from "../server/roster.mjs";
import { reconcile } from "../school-import.mjs";
import { resetStudentPassword } from "../server/reset-password.mjs";

const projectId = "demo-soro";
for (const server of ["FIRESTORE_EMULATOR_HOST","FIREBASE_AUTH_EMULATOR_HOST","FIREBASE_STORAGE_EMULATOR_HOST"]) {
  assert.match(process.env[server] || "", /^(127\.0\.0\.1|localhost):\d+$/, "Local emulators required");
}
const app = initializeApp({projectId});
const db = getFirestore(app);
const auth = getAuth(app);
const accountsUrl = "http://" + process.env.FIREBASE_AUTH_EMULATOR_HOST + "/identitytoolkit.googleapis.com/v1/accounts:";
async function signIn(action, payload) {
  const res = await fetch(accountsUrl + action + "?key=fake", {method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({ ...payload, returnSecureToken:true })});
  return res.json();
}
const services = {db, auth, async checkPassword(p,password) {
  return (await signIn("signInWithPassword",{email:p.email,password})).localId === p.uid;
}};
const rest = "http://" + process.env.FIRESTORE_EMULATOR_HOST + "/v1/projects/demo-soro/databases/(default)/documents/";
const request = async (token,path,method="GET",body) => {
  const res = await fetch(rest + path,{method,headers:{ Authorization:"Bearer " + token, "Content-Type":"application/json" },body:JSON.stringify(body)});
  if (![200,403].includes(res.status)) console.error(await res.text());
  return res.status;
};
const upload = async (token,path) => {
  const url = "http://" + process.env.FIREBASE_STORAGE_EMULATOR_HOST + "/v0/b/demo-soro.appspot.com/o?name=" + encodeURIComponent(path);
  // Send file metadata as the Firebase client does. A raw media POST loses contentType in the emulator.
  const body=["--soro","Content-Type: application/json","","{\"contentType\":\"image/png\"}",
    "--soro","Content-Type: image/png","","test","--soro--",""].join("\r\n");
  return (await fetch(url,{method:"POST",headers:{Authorization:"Bearer " + token,
    "X-Goog-Upload-Protocol":"multipart","Content-Type":"multipart/related; boundary=soro"},body})).status;
};
const password = "testing123";
try {
  for (const [uid,grade,number] of [["staff",5,27],["child",4,2],["graduate",6,1]]) {
    await auth.createUser({uid,email:uid+"@example.test",password});
    await db.doc("users/"+uid).set({name:"예시",grade,classNum:1,number,admin:uid==="staff"});
  }
  const teacher = (await signIn("signInWithPassword",{email:"staff@example.test",password})).idToken;
  const oldToken = (await signIn("signInWithPassword",{email:"child@example.test",password})).idToken;
  const run = (action, opts={}) => schoolAction(services,{year:2026,action,...opts},"Bearer "+teacher);
  await assert.rejects(schoolAction(services,{year:2026,action:"roster"},"Bearer "+oldToken),e=>e.status===403);
  await db.doc("submissions/library__child").set({uid:"child",contestId:"library",data:{text:"2026"}});
  assert.equal(await upload(oldToken,"submissions/library/child/image.png"),200);
  // Exercise a whole-school transaction, including more than 500 enrollments.
  const batch = db.batch();
  for(let i=1;i<=500;i++) batch.set(db.doc("users/legacy"+i), {name:"가상",grade:3,classNum:Math.ceil(i/25),number:(i-1)%25+1});
  await batch.commit();
  const exported = await run("roster");
  await assert.rejects(run("manageStudent",{operation:"add"}), /학년도 전환 이후/);
  assert.equal(exported.students.length,502);
  const promoting=exported.students.filter(p=>p.grade<6).map((p,i)=>({
    source:"반배정표 "+(i+2)+"행",kind:"진급",grade:p.grade,classNum:p.classNum,number:p.number,name:p.name,
    nextGrade:p.grade+1,nextRoom:p.grade===4?2:p.classNum,nextNumber:p.grade===4?7:p.number
  }));
  const converted=reconcile(exported.students,[...promoting,
    {source:"신입생 2행",kind:"신입",name:"가상입학",nextGrade:1,nextRoom:1,nextNumber:1}]);
  assert.equal(converted.pending,0);
  assert.deepEqual(converted.errors,[]);
  const body = {csv:converted.csv,classes:{2:1,3:1,6:1,...converted.classes,5:3}};
  const preview = await run("preview",body);
  assert.deepEqual(preview.errors.slice(0,3),[]);
  assert.equal((await db.doc("settings/activeSchoolYear").get()).exists,false);
  await assert.rejects(run("activate",{...body,confirm:"2027",digest:"bad"}),e=>e.status===409);
  assert.equal((await db.doc("schoolYears/2027").get()).exists,false);
  await run("activate",{...body,confirm:"2027",digest:preview.digest});
  await assert.rejects(run("activate",{...body,confirm:"2027",digest:preview.digest}),e=>e.status===409);
  const year = 2027;
  assert.equal((await db.doc("schoolYears/2027/enrollments/graduate").get()).data().active,false);
  assert.equal((await run("roster",{year})).students.length,502);
  const userKey = "5_2_7_예시";
  await assert.rejects(run("login",{year,userKey:"4_1_2_예시",password}),e=>e.status===401);
  await assert.rejects(run("login",{year,userKey,password:"wrong"}),e=>e.status===401);
  const session = await run("login",{year,userKey,password});
  const signed = await signIn("signInWithCustomToken",{token:session.token});
  const id = signed.idToken;
  assert(id);
  assert.equal((await auth.verifyIdToken(id)).uid,"child");
  const path = "schoolYears/2027/";
  assert.equal(await request(id,path+"enrollments/graduate"),403);
  assert.equal(await request(id,path+"enrollments/child"),200);
  assert.equal(await request(id,"submissions/library__child","DELETE"),403);
  assert.equal(await request(teacher,"settings/activeSchoolYear","DELETE"),403);
  assert.equal(await upload(oldToken,"submissions/library/child/image.png"),403);
  const data = {uid:"child",studentName:"예시",studentGrade:5,studentClass:2,studentNumber:7,userKey,year,contestId:"library"};
  const fields = Object.fromEntries(Object.entries(data).map(([k,v])=>[k,typeof v==="string"?{stringValue:v}:{integerValue:v}]));
  fields.data = {mapValue:{fields:{text:{stringValue:"new"}}}};
  const submit = (token,extra={}) => request(token,path+"submissions/library__child","PATCH",{fields:{...fields,...extra}});
  assert.equal(await submit(id),403);
  await db.doc(path+"settings/contest_lock_library").set({value:false,minGrade:3});
  assert.equal(await submit(oldToken),403);
  assert.equal(await request(oldToken,"users/child","PATCH",{fields:{admin:{booleanValue:true}}}),403);
  assert.equal(await request(oldToken,"settings/activeSchoolYear","DELETE"),403);
  assert.equal(await submit(id,{studentGrade:{integerValue:6}}),403);
  assert.equal(await submit(id),200);
  assert.equal(await upload(id,path+"submissions/library/child/image.png"),200);
  assert.equal((await db.doc("submissions/library__child").get()).data().data.text,"2026");
  assert.equal(await request(id,path+"submissions/library__child"),200);
  const history=await run("studentHistory",{year,code:studentCode("child")});
  assert.deepEqual(history.history.map(p=>[p.year,p.seat,p.contests]),[[2027,"5-2-7",["library"]],[2026,"4-1-2",["library"]]]);
  const newcomer={year,operation:"add",grade:2,classNum:1,number:33,name:"가상전입"};
  await assert.rejects(schoolAction(services,{action:"manageStudent",...newcomer},"Bearer "+id),e=>e.status===403);
  const added=await run("manageStudent",newcomer);
  assert.equal((await db.doc("settings/activeSchoolYear").get()).data().maxNumber,33);
  await assert.rejects(run("manageStudent",newcomer), /사용 중/);
  const edit={...newcomer,...added,operation:"edit",expected:"2_1_33_가상전입",number:24};
  await assert.rejects(run("manageStudent",{...edit,classNum:3}), /소속/);
  await run("codes",{year,...added});
  assert.equal((await run("manageStudent",edit)).code,added.code);
  assert.equal((await db.collection(path+"codes").get()).size,0);
  await assert.rejects(run("manageStudent",edit),e=>e.status===409);
  await run("manageStudent",{year,...added,operation:"leave",expected:"2_1_24_가상전입"});
  assert.equal((await run("roster",{year})).students.some(p=>p.code===added.code),false);
  assert.equal((await db.collection(path+"studentChanges").get()).size,3);
  const enrolled={year,operation:"add",grade:5,classNum:2,number:25,name:"가상검증"};
  const who=await run("manageStudent",enrolled);
  const invite=(await run("codes",{year,...who})).csv.match(/"(S[A-F0-9]{16})"/)[1];
  const person={year,userKey:"5_2_25_가상검증",password};
  const login=await run("signup",{...person,code:invite});
  const original=(await signIn("signInWithCustomToken",login)).idToken;
  const originalId=(await auth.verifyIdToken(original)).uid;
  const mediaPath=path+"submissions/library/"+originalId+"/image.png";
  assert.equal(await upload(original,mediaPath),200);
  await run("manageStudent",{...enrolled,...who,operation:"edit",expected:person.userKey,number:26});
  assert.equal(await upload(original,mediaPath),403);
  await assert.rejects(run("login",person),e=>e.status===401);
  person.userKey="5_2_26_가상검증";
  const updated=(await signIn("signInWithCustomToken",await run("login",person))).idToken;
  assert.equal((await auth.verifyIdToken(updated)).uid,originalId);
  assert.equal(await upload(updated,mediaPath),200);
  await run("manageStudent",{year,...who,operation:"leave",expected:person.userKey});
  assert.equal(await upload(updated,mediaPath),403);
  await assert.rejects(run("login",person),e=>e.status===401);
  const getCode = res => res.csv.match(/"(S[A-F0-9]{16})"/)[1];
  const code = getCode(await run("codes",{year,group:"1-1"}));
  const next = {year,userKey:"1_1_1_가상입학",password,code};
  await assert.rejects(run("signup",{...next,code:"wrong"}),e=>e.status===403);
  assert((await run("signup",next)).token);
  await assert.rejects(run("signup",next),e=>e.status===403);
  const resetCode = getCode(await run("codes",{year,code:studentCode("child")}));
  await assert.rejects(resetStudentPassword(userKey,services,{year}),e=>e.status===403);
  const result = await resetStudentPassword(userKey,services,{year,code:resetCode});
  assert((await run("login",{year,userKey,password:result.tempPassword})).token);
  await assert.rejects(run("login",{year,userKey,password}),e=>e.status===401);
  // The following rollover must use the active roster, not stale user profiles.
  const again = await run("roster",{year});
  assert(!again.csv.includes(studentCode("graduate")));
  assert(again.csv.includes(studentCode("child")));
  const nextCsv = again.csv.split("\r\n").map((line,i) =>
    i ? line.replace(/,"",""$/,',' + Math.ceil(i/25) + ',' + ((i-1)%25+1)) : line).join("\r\n");
  const nextBody = {year, csv:nextCsv, classes:{1:1,2:1,3:1,4:1,5:21,6:21}};
  const plan = await run("preview",nextBody);
  assert.deepEqual(plan.errors.slice(0,2),[]);
  const moved = plan.rows.find(p=>p.code===studentCode("child"));
  await run("activate",{...nextBody,confirm:"2028",digest:plan.digest});
  assert.equal(await submit(id),403);
  assert.equal(await upload(id,path+"submissions/library/child/image.png"),403);
  assert.equal(await request(id,path+"submissions/library__child"),200);
  await assert.rejects(run("login",{year,userKey,password:result.tempPassword}),e=>e.status===409);
  assert((await run("login",{year:2028,userKey:[moved.grade,moved.classNum,moved.number,moved.name].join("_"),password:result.tempPassword})).token);
  console.log("PASS 2026 -> 2027 -> 2028: 502 students, permissions, archive, storage, login, signup and reset");
} finally { await deleteApp(app); }
