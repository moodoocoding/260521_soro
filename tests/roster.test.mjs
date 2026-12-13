import test from "node:test";
import assert from "node:assert/strict";
import { csvText,reviewRoster,studentCode,template,YearError } from "../server/roster.mjs";
import { POST } from "../api/school-year.mjs";

const classes = {1:2,2:3,3:2,4:2,5:3,6:1};
const list = Array.from({length:6},(_,i)=>({uid:"id"+i,grade:i+1,classNum:1,number:1,name:"동명이인",registered:true}));
const csv = template(list).split("\r\n").map((s,i) => i===0 || i===6 ? s : s.replace(/,"",""$/,',1,31')).join("\r\n");
const review = (text,students=list) => reviewRoster(students,text,classes,2027);

test("grades 1–5 advance, sixth graders leave, new and unregistered students get separate rows",()=>{
  const report=review("\uFEFF"+csv+"\n신입,,동명이인,,,,1,1,1\n미가입,,가상,1,2,1,2,1,2\n전입,,예시,,,,4,1,7");
  assert.deepEqual(report.errors,[]);
  assert.equal(report.total,8);
  assert.equal(report.counts.졸업,1);
  assert.equal(report.counts.진급,5);
  assert.deepEqual(report.rows.slice(0,5).map(p=>p.grade),[2,3,4,5,6]);
  assert.equal(report.rows[5].active,false);
  assert.equal(report.rows[6].code,"");
  assert.equal(report.byClass["2-1"],2);
  assert.equal(report.maxNumber,31);
  assert(!csv.includes('"id0"'));
});

test("no seat is guessed, even when the old class exists, and missing records block activation",()=>{
  assert(review(template(list)).errors.some(e=>e.line===2));
  assert(review(csv.split("\r\n").slice(0,-1).join("\n")).errors.some(e=>e.why.includes("빠졌습니다")));
  assert(review(csv.replace(studentCode("id1"),studentCode("id0"))).errors.some(e=>e.why.includes("중복")));
  assert(review(csv.replace("동명이인","다른이름")).errors.length);
  assert(review(csv.replace('"진급"','"졸업"')).errors.length);
});

test("rejects invalid classes, duplicated seats, incorrect advancement and unsafe spreadsheet values",()=>{
  for (const input of [csv.replace(",1,31",",4,31"),csv.replace(",1,31",",1,0"),
      csv.replace('"2",1,31','"3",1,31'),csv+"\n전입,,다른학생,,,,2,1,31",csv+"\n신입,,=A1,,,,1,1,1",
      csv+"\n미가입,,이름,2,1,1,3,1,6"]) assert(review(input).errors.length);
  assert.throws(()=>reviewRoster(list,csv,{...classes,1:-1},2027),YearError);
  assert.throws(()=>review("틀린,양식"),YearError);
  assert.throws(()=>review(csv+'\n"따옴표'),YearError);
  assert.equal(csvText([['a"b',"+A1"]]),'"a""b","\'+A1"');
});

test("transfers, repeat years, corrected names and duplicates preserve the original student code",()=>{
  const lines = csv.split("\r\n");
  lines[1]=lines[1].replace('"진급"','"유급"').replace('"2",1,31','"1",1,31');
  lines[2]=lines[2].replace('"진급"','"전출"').replace('"3",1,31',',,');
  lines[3]=lines[3].replace('"진급"','"중복"').replace('"4",1,31',',,');
  const report=review(lines.map((s,i)=>s+","+(i===0?"새 이름":i===1?"개명예시":"")).join("\n"));
  assert.deepEqual(report.errors,[]);
  assert.equal(report.rows[0].code,studentCode("id0"));
  assert.equal(report.rows[0].name,"개명예시");
  assert.equal(report.counts.유급,1);
  assert.equal(report.total,3);
});

test("the digest changes when roster status, year, classes or assigned seat change",()=>{
  const digest = review(csv).digest;
  assert.notEqual(digest,review(csv.replace(",1,31",",1,32")).digest);
  assert.notEqual(digest,reviewRoster(list,csv,{...classes,1:3},2027).digest);
  assert.notEqual(digest,reviewRoster(list,csv,classes,2028).digest);
  assert.notEqual(digest,review(csv,list.map(p=>({...p,registered:false}))).digest);
});

test("school-year API rejects unauthorized and foreign requests before reading records",async()=>{
  for(const [origin,type,status] of [["https://other.test","application/json",403],["https://local.test","text/plain",415],["https://local.test","application/json",403]]) {
    const res=await POST(new Request("https://local.test/api/school-year",{method:"POST",headers:{origin,"content-type":type},body:JSON.stringify({action:"roster",year:2026})}));
    assert.equal(res.status,status);
    assert.equal(res.headers.get("cache-control"),"no-store");
  }
});
