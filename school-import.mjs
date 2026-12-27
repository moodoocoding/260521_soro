// Spreadsheet column detection and reconciliation. No network, DOM, or access to raw UIDs.
export const columns = {
  promotion:{ grade:"기존 학년",room:"기존 반",number:"기존 번호",name:"이름",nextRoom:"새 반",nextNumber:"새 번호",nextGrade:"새 학년" },
  freshmen:{ nextRoom:"반",nextNumber:"번호",name:"이름" }
};
const tidy = value => String(value ?? "").trim().normalize("NFC");
const compact = value => tidy(value).replace(/[\s_./·()\-:【】[\]]/gu,"");
const position = p => [p.grade,p.classNum,p.number].join("-");
const nextKey = {grade:"nextGrade",room:"nextRoom",number:"nextNumber"};
function period(text,year) {
  if (new RegExp("^(?:"+year+"(?:학년도|년)?|진급전|기존|이전|현재|종전|작년|전년(?:도)?|원적|구|전)").test(text)) return "old";
  if (new RegExp("^(?:"+(year+1)+"(?:학년도|년)?|진급후|진급|신학년도|다음|내년|신규|새로운|새|배정|편성|신|후)").test(text)) return "next";
  return "";
}
function detect(values,parent,type,year) {
  const candidates = {}, generic = {};
  // A merged title like "2027학년도 반 배정표" applies to the workbook, not a group of columns.
  const grouped=new Set((parent||[]).filter(Boolean).map(compact)).size>1;
  values.forEach((v,i)=>{
    const label = compact(v);
    if (/^(학생|아동)?(성명|이름|명)$/.test(label) && label!=="명") {
      (candidates.name ??= []).push(i);
      return;
    }
    const key = /학년$/.test(label) ? "grade"
      : /(?:학급명?|반명?|반배정|배정반)$/.test(label) ? "room"
      : /(?:출석번호|번호|번)$/.test(label) && !/전화|연락|개인|학생번호|보호자|주민/.test(label) ? "number" : "";
    if (!key) return;
    const which = period(label,year) || (grouped && period(compact(parent?.[i]),year));
    if (which) (candidates[which==="old"?key:nextKey[key]] ??= []).push(i);
    else (generic[key] ??= []).push(i);
  });
  const map={};
  for (const key of Object.keys(columns[type])) if (candidates[key]?.length===1) map[key]=candidates[key][0];
  for (const [key,indices] of Object.entries(generic)) {
    if (indices.length!==1) continue;
    if (type==="freshmen") {
      if (key!=="grade" && !candidates[nextKey[key]]) map[nextKey[key]]=indices[0];
    } else if (!candidates[key]) map[key]=indices[0];
    else if (!candidates[nextKey[key]]) map[nextKey[key]]=indices[0];
  }
  return map;
}

export function suggest(sheet,type,year,forcedHeader) {
  let best;
  const start = forcedHeader ?? 0, end = forcedHeader == null ? Math.min(sheet.rows.length,30) : start+1;
  for(let i=start;i<end;i++) {
    const map=detect(sheet.rows[i] || [], sheet.rows[i-1],type,year);
    const score=Object.keys(map).length;
    if (!best || best.score<score) best={header:i,map,score};
  }
  return best || {header:0,map:{},score:0};
}

function integer(value,unit,max,source,label) {
  const m=compactNumber(value).match(new RegExp("^0*([1-9][0-9]{0,2})(?:"+unit+")?$"));
  if (!m || +m[1]>max) throw Error(source+" · "+label+" 값은 1~"+max+" 사이의 숫자로 입력하세요.");
  return +m[1];
}
const compactNumber = value => tidy(value).normalize("NFKC").replace(/\s+(?=학년|반|번)/g,"");
export function extract(sheet,type,header,map) {
  const keys=Object.keys(columns[type]).filter(k=>k!=="nextGrade" || map[k]!=null);
  if (keys.some(k=>!Number.isInteger(map[k]) || map[k]<0) || new Set(keys.map(k=>map[k])).size!==keys.length)
    throw Error(sheet.name+" · 각 항목에 서로 다른 열을 선택하세요.");
  const records=[],errors=[];
  for (let i=header+1;i<sheet.rows.length;i++) {
    const row=sheet.rows[i];
    const value=k=>tidy(row[map[k]]);
    if (!keys.some(k=>value(k))) continue;
    const source=sheet.name+" "+(i+1)+"행";
    const num=(k,unit,max)=>integer(value(k),unit,max,source,columns[type][k]);
    try {
      const name=value("name");
      if (!/^[\p{L}\p{M}][\p{L}\p{M} .·-]{0,79}$/u.test(name)) throw Error(source+" · 이름을 확인하세요.");
      const nextRoom=num("nextRoom","반",99), nextNumber=num("nextNumber","번",999);
      if (type==="freshmen") {
        records.push({source,name,nextGrade:1,nextRoom,nextNumber,kind:"신입"});
        continue;
      }
      const transfer=["grade","room","number"].every(k=>!value(k));
      if (transfer && !value("nextGrade")) throw Error(source+" · 이전 소속이 없으면 전입생의 새 학년 열을 지정하세요.");
      const grade=transfer ? null : num("grade","학년",6);
      const nextGrade=value("nextGrade")?num("nextGrade","학년",6):grade+1;
      if (nextGrade>6 || (!transfer && nextGrade!==grade && nextGrade!==grade+1))
        throw Error(source+" · 새 학년은 한 학년 위 또는 유급 시 같은 학년이어야 합니다. 졸업생 행은 제외하세요.");
      const old=transfer ? {} : {grade, classNum:num("room","반",99),number:num("number","번",999)};
      records.push({source,name,...old,nextGrade,nextRoom,nextNumber,kind:transfer?"전입":nextGrade===grade?"유급":"진급"});
    } catch(e) { errors.push(e.message); }
  }
  if (!errors.length && !records.length) errors.push(sheet.name+" · 제목 아래에 학생 명단이 없습니다.");
  return {records,errors};
}

export function reconcile(students,records,choices={}) {
  const errors=[],questions=[],rows=[],sources=[],classes={},previous=new Map(),seats=new Map(),used=new Set();
  const header=["구분","학생 코드","이름","이전 학년","이전 반","이전 번호","새 학년","새 반","새 번호","새 이름"];
  const accounts=new Map();
  for (const p of students) {
    if (!accounts.has(position(p))) accounts.set(position(p),[]);
    accounts.get(position(p)).push(p);
  }
  function ask(id,label,options) {
    const selection=options.includes(choices[id])?choices[id]:"";
    questions.push({id,label,options,selection});
    return selection;
  }
  function add(kind,p,record,changed="") {
    if (p?.code) used.add(p.code);
    rows.push([kind,p?.code,p?.name ?? record.name,p?.grade,p?.classNum,p?.number,
      record?.nextGrade,record?.nextRoom,record?.nextNumber,changed]);
    sources.push(record?.source || "기존 명단 "+position(p));
  }
  records.forEach((r,i)=>{
    const {name,source,nextGrade:g,nextRoom:c,nextNumber:num}=r;
    classes[g]=Math.max(classes[g]||0,c);
    const seat=[g,c,num].join("-");
    if (seats.has(seat)) errors.push(source+" · "+seats.get(seat)+"과 새 소속 "+seat+"이 겹칩니다.");
    seats.set(seat,source);
    if (r.kind==="신입") return add("신입",null,r);
    if (r.kind==="전입") {
      if (ask("in"+i,source+" · "+name+" 이전 소속 없음",["전입 확인"])) add("전입",null,r);
      return;
    }
    const old=position(r);
    if (previous.has(old)) errors.push(source+" · "+previous.get(old)+"과 이전 소속 "+old+"이 겹칩니다.");
    previous.set(old,source);
    const pool=accounts.get(old)||[];
    const exact=pool.filter(p=>p.name===name);
    if (exact.length===1) return add(r.kind,exact[0],r);
    if (pool.length>1) {
      errors.push(source+" · "+old+"에 계정이 여러 개입니다. 학생 코드를 확인해 관리자 CSV로 처리하세요.");
      pool.forEach(p=>used.add(p.code));
    } else if (pool.length===1) {
      const p=pool[0];
      used.add(p.code);
      if (ask("rename"+i,source+" · "+old+" "+p.name+" → "+name,["동일인과 이름 변경 확인"]))
        add(r.kind,p,r,name);
    } else {
      if (r.kind==="유급" || students.some(p=>p.grade===r.grade && p.name===name)) {
        if (!ask("new"+i,source+" · "+old+" "+name+" 기존 계정 확인 필요",["미가입 확인"])) return;
      }
      add(r.kind==="유급"?"유급":"미가입",r,r);
    }
  });
  for (const p of students) {
    if (used.has(p.code)) continue;
    if (p.grade===6) add("졸업",p);
    else {
      const kind=ask("missing"+p.code,position(p)+" "+p.name+" · 배정표에 없음",["전출","중복"]);
      if (kind) add(kind,p);
    }
  }
  const pending=questions.filter(q=>!q.selection).length;
  const quote=value=>'"'+String(value??"").replaceAll('"','""')+'"';
  const csv=errors.length || pending ? null : [header,...rows].map(row=>row.map(quote).join(",")).join("\r\n");
  return {csv,classes,questions,errors,pending,sources};
}
