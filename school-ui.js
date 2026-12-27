// Annual administration. Roster contents stay in memory until the administrator closes the panel.
const schoolField = id => document.getElementById(id);

function configureSchool(school) {
  if (school.year === schoolYear) return;
  schoolYear = adminYear = school.year;
  const label = school.year + "학년도";
  schoolField("school-year").textContent = label;
  document.querySelector(".admin-sidebar-subtitle").textContent = label + " · 소로 학생 공모전";
  Object.assign(GRADE_CLASS_LIMITS,school.classes);
  for (const prefix of ["signup","login"]) {
    const grades = schoolField(prefix+"-grade");
    grades.length = 1;
    for (const g of Object.keys(GRADE_CLASS_LIMITS)) grades.add(new Option(g+"학년",g));
  }
  setupAuthFormDropdowns(school.maxNumber);
  const filter = schoolField("admin-grade-selector");
  filter.length = 1;
  for (const g of Object.keys(GRADE_CLASS_LIMITS)) filter.add(new Option(g+"학년",g));
  for (const id of ["lookup-year","admin-year"]) {
    const select = schoolField(id);
    for (let y=schoolYear; y>=2026; y--) select.add(new Option(y+"학년도",y));
    select.hidden = false;
  }
  for (const id of ["admin-year-label","signup-invite","teacher-choice"]) schoolField(id).hidden = false;
  document.querySelector("#login-panel .auth-panel-desc").textContent = label+" 학년, 반, 번호와 기존 비밀번호를 입력하세요.";
  document.querySelector("#signup-panel .auth-panel-desc").textContent = "처음 가입하는 학생만 선생님이 준 코드로 시작해요.";
  document.querySelector("#lookup-drawer .drawer-summary").textContent = "이전 학년도 작품은 열람만 할 수 있어요.";
  document.querySelector("#admin-lock-section .admin-lock-hint").textContent = "마감 상태에서 참가 학년을 고른 뒤 접수를 여세요.";
  for (const entry of CONTESTS_DATA) {
    entry.period = label;
    entry.description = entry.description.replaceAll("2026년",schoolYear+"년");
    entry.rules = entry.rules.map(rule => rule.replaceAll("2026년",schoolYear+"년"));
  }
  document.querySelectorAll("[data-new-grade]").forEach(el => { el.hidden = false; });
}

document.addEventListener("DOMContentLoaded", () => {
  window.addEventListener("storage", e => {
    if (e.key === "soro_current_user" && e.oldValue !== e.newValue) location.reload();
  });
  schoolField("school-tabs").hidden = BACKEND_MODE !== "firebase";
  for (const mode of ["year","students"]) schoolField("btn-tab-"+mode).onclick = () => setAdminTabMode(mode);
  schoolField("lookup-year").onchange = executeLoggedInLookup;
  schoolField("admin-year").onchange = event => {
    adminYear = Number(event.target.value);
    schoolField("admin-filters").reset();
    renderAdminClassSelector();
    fetchAndRenderAdminData();
  };
});

function saveSchoolCSV(filename, csv) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF", csv], {type:"text/csv;charset=utf-8"}));
  link.download = filename+".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}


function clearYearPanel() {
  schoolField("admin-year-area").replaceChildren();
}

async function openYearPanel(mode) {
  if (!checkIsAdmin() || BACKEND_MODE !== "firebase") return;
  const host = schoolField("admin-year-area");
  document.body.removeAttribute("data-admin-mode");
  document.querySelectorAll(".admin-tab-btn").forEach(el => { el.classList.remove("active"); el.style.color = ""; });
  schoolField("admin-contest-main-area").style.display = "none";
  schoolField("admin-zepquiz-main-area").style.display = "none";
  const individual = mode==="students";
  document.querySelector(".admin-main-title").textContent = individual ? "학생 관리" : "학년도 전환";
  document.querySelector(".admin-main-subtitle").textContent = individual
    ? schoolYear+"학년도 · 학생을 검색해 가입 상태와 소속을 확인하세요."
    : schoolYear+" → "+(schoolYear+1)+"학년도 · 마지막 확정 전까지 학생 정보는 변경되지 않습니다.";
  const panel = document.createElement("div");
  host.replaceChildren(panel);
  host.parentElement.scrollTop = 0;
  panel.innerHTML = '<p role="status">현재 학생 명단을 확인하고 있습니다.</p>';
  const request = body => window.soroFirebase.schoolApi(body);
  try {
    const roster = await request({action:"roster"});
    if (!panel.isConnected || !checkIsAdmin()) return;
    if (individual) return studentPanel(panel,roster,request);
    const importer=await import("./school-import.mjs");
    if (panel.isConnected) rolloverPanel(panel,roster,request,importer);
  } catch (error) {
    panel.innerHTML = '<p role="alert">학생 관리 화면을 불러오지 못했습니다. 관리자 로그인과 서버 연결을 확인하세요.</p><button>다시 시도</button>';
    panel.querySelector("button").onclick = () => openYearPanel(mode);
  }
}

function readSchoolFile(file) {
  return new Promise((resolve,reject)=>{
    if (!/\.(xlsx?|csv)$/i.test(file.name) || file.size > 10*1024*1024)
      throw Error("10MB 이하의 XLSX, XLS 또는 CSV 파일을 선택하세요.");
    const worker=new Worker("./school-reader.js");
    const timer=setTimeout(()=>end({error:"시간이 초과됐습니다. 명단 시트의 불필요한 행과 열을 정리해 주세요."}),20000);
    function end({error,sheets}) {
      clearTimeout(timer);
      worker.terminate();
      if (error) reject(Error(error)); else resolve(sheets);
    }
    worker.onerror=()=>end({error:"엑셀 읽기 기능을 불러오지 못했습니다. 새로고침 후 다시 시도하세요."});
    worker.onmessage=e=>end(e.data);
    worker.postMessage(file);
  });
}


function studentPanel(panel,{students},request,message="") {
  const field=id=>panel.querySelector("#"+id);
  const canEdit=schoolYear>2026;
  const grades=Object.keys(GRADE_CLASS_LIMITS);
  const registered=students.filter(p=>p.registered).length;
  panel.innerHTML=`
    <div class="year-overview">
      <div><span>${canEdit?"재학생":"등록 계정"}</span><strong>${students.length}명</strong></div>
      <div><span>${canEdit?"가입 완료":"3~5학년"}</span><strong>${canEdit?registered:students.filter(p=>p.grade<6).length}명</strong></div>
      <div><span>${canEdit?"미가입":"6학년"}</span><strong>${canEdit?students.length-registered:students.filter(p=>p.grade===6).length}명</strong></div>
    </div>
    <section class="year-block">
      <div class="school-heading"><h2>학생 명단</h2>
        ${canEdit?'<button id="add-student" class="year-primary">전입생 등록</button>':""}</div>
      ${canEdit?"":"<p>2026학년도는 가입한 학생만 표시됩니다. 소속 변경과 가입 코드 발급은 새 학년도부터 사용할 수 있습니다.</p>"}
      <div class="student-filters">
        <input type="search" id="student-search" placeholder="학생 이름 검색" aria-label="학생 이름 검색" autocomplete="off">
        <select id="student-grade" aria-label="학년 선택"><option value="">전체 학년</option>${grades.map(g=>`<option value="${g}">${g}학년</option>`).join("")}</select>
        <select id="student-class" aria-label="반 선택"></select>
        <select id="student-status" aria-label="가입 상태" ${canEdit?"":"hidden"}><option value="">전체 상태</option><option value="yes">가입 완료</option><option value="no">미가입</option></select>
      </div>
      <div class="school-heading"><p id="student-count" role="status"></p><button id="class-codes" hidden>이 반 미가입자 코드 받기</button></div>
      <p id="student-message" role="status" class="year-ok"></p>
      <div id="student-detail" hidden></div>
      <div class="year-table student-table"><table><thead><tr><th>소속</th><th>이름</th><th>가입 상태</th><th>관리</th></tr></thead><tbody></tbody></table></div>
    </section>`;
  const grade=field("student-grade"),room=field("student-class"),search=field("student-search"),status=field("student-status");
  const notice=field("student-message"), group=field("class-codes"),detail=field("student-detail");
  const seat=p=>p.grade+"-"+p.classNum+" "+p.number+"번";
  function setRooms(select,g) {
    select.replaceChildren();
    const limit=g?GRADE_CLASS_LIMITS[g]:Math.max(...Object.values(GRADE_CLASS_LIMITS));
    for(let i=1;i<=limit;i++) select.add(new Option(i+"반",i));
  }
  function hideDetail() { detail.hidden=true; detail.replaceChildren(); }
  function render() {
    hideDetail();
    notice.textContent="";
    const cls=students.filter(p=>(!grade.value||p.grade===+grade.value)&&(!room.value||p.classNum===+room.value));
    const selected=cls.filter(p=>p.name.includes(search.value.trim().normalize("NFC")) &&
      (!status.value||p.registered===(status.value==="yes")));
    const n=cls.filter(p=>!p.registered).length;
    group.hidden=!(canEdit && grade.value && room.value && n && !search.value && status.value!=="yes");
    group.textContent="이 반 미가입자 "+n+"명 코드 받기";
    field("student-count").textContent=selected.length ? "검색 결과 "+selected.length+"명" : "조건에 맞는 학생이 없습니다.";
    const body=panel.querySelector("tbody");
    body.innerHTML=selected.map((p,i)=>`<tr>
      <td>${seat(p)}</td><td>${escapeHtml(p.name)}</td>
      <td class="${p.registered?"year-ok":"year-error"}">${p.registered?"가입 완료":"미가입"}</td>
      <td><button type="button" data-index="${i}" aria-label="${seat(p)} ${escapeHtml(p.name)} 관리">${canEdit?"관리":"이력"}</button></td></tr>`).join("");
    body.onclick=e=>{
      const btn=e.target.closest("button");
      if (btn) edit(selected[+btn.dataset.index]);
    };
  }
  grade.onchange=()=>{
    setRooms(room,grade.value);
    room.add(new Option("전체 반",""),0);
    room.value="";
    render();
  };
  room.onchange=status.onchange=search.oninput=render;
  grade.onchange();
  notice.textContent=message;
  group.onclick=()=>issue(group);
  if (canEdit) field("add-student").onclick=()=>edit(null);
  async function issue(button,p) {
    const key=p?p.grade+"-"+p.classNum:grade.value+"-"+room.value;
    const who=p?seat(p)+" "+p.name+(p.registered?" 비밀번호 초기화":" 가입"):key+"반 미가입자 전체 가입";
    if (!confirm(who+" 코드를 발급할까요? 이전 코드는 만료됩니다.")) return;
    button.disabled=true;
    try {
      const result=await request({action:"codes",group:key,code:p?.code});
      if (!panel.isConnected) return;
      saveSchoolCSV(schoolYear+"_"+key+"_개별전달용",result.csv);
      notice.textContent=result.count+"명 발급 완료 · 본인 코드만 개별 전달하세요. 가입은 7일, 초기화는 1시간 동안 유효합니다.";
    } catch(e) { notice.textContent=e.message; }
    finally { button.disabled=false; }
  }
  function edit(p) {
    notice.textContent="";
    detail.hidden=false;
    detail.innerHTML=`<div class="school-heading">
        <h3 tabindex="-1">${p?seat(p)+" "+escapeHtml(p.name):"전입생 등록"}</h3>
        <button id="close-student" type="button">닫기</button></div>
      ${p?'<p id="student-history" role="status">소속과 접수 이력을 확인하고 있습니다.</p>':""}
      ${canEdit?`<form id="student-editor">
        <div class="student-filters">
          <label>이름<input name="name" required maxlength="80" autocomplete="off"></label>
          <label>학년<select name="grade">${grades.map(g=>`<option value="${g}">${g}학년</option>`).join("")}</select></label>
          <label>반<select name="room"></select></label>
          <label>번호<input name="number" required type="number" min="1" max="999"></label>
        </div>
        <div class="year-actions"><button class="year-primary">${p?"변경 저장":"전입생 등록"}</button>
          ${p?`<button type="button" id="one-code">${p.registered?"비밀번호 초기화":"가입"} 코드 받기</button>
          <button type="button" id="leave-student" class="year-error">전출 처리</button>`:""}</div>
        <p role="alert" class="year-error"></p>
      </form>`:""}`;
    field("close-student").onclick=hideDetail;
    detail.querySelector("h3").focus({preventScroll:true});
    detail.scrollIntoView({block:"nearest"});
    if (p) {
      const history=field("student-history");
      request({action:"studentHistory",code:p.code}).then(res=>{
        history.textContent=res.history.map(h=>{
          const names=h.contests.map(id=>CONTESTS_DATA.find(c=>c.id===id)?.title || id);
          return h.year+"학년도 "+h.seat+"　"+(names.join(", ")||"접수 없음");
        }).join("\n");
      }).catch(e=>history.textContent=e.message);
    }
    if (!canEdit) return;
    const editor=field("student-editor"), f=editor.elements;
    f.namedItem("name").value=p?.name||"";
    f.number.value=p?.number||"";
    f.grade.value=String(p?.grade||grade.value||1);
    f.grade.onchange=()=>setRooms(f.room,f.grade.value);
    f.grade.onchange();
    f.room.value=String(p?.classNum||room.value||1);
    if (p) {
      field("one-code").onclick=e=>issue(e.currentTarget,p);
      field("leave-student").onclick=()=>save("leave");
    }
    editor.onsubmit=e=>{ e.preventDefault(); save(p?"edit":"add"); };
    async function save(operation) {
      const data={name:f.namedItem("name").value.trim(),grade:+f.grade.value,classNum:+f.room.value,number:+f.number.value};
      const label=seat(data)+" "+data.name;
      const question=operation==="leave" ? seat(p)+" "+p.name+" 학생을 전출 처리할까요? 로그인은 중단되고 기존 작품은 보존됩니다."
        : p ? seat(p)+" "+p.name+" → "+label+" 변경을 저장할까요? 발급한 코드는 만료됩니다." : label+" 학생을 등록할까요?";
      if (!confirm(question)) return;
      const controls=panel.querySelectorAll("input,button,select");
      controls.forEach(el=>el.disabled=true);
      try {
        await request({action:"manageStudent",operation,code:p?.code,
          expected:p?[p.grade,p.classNum,p.number,p.name].join("_"):undefined,...data});
        if (!panel.isConnected) return;
        await openYearPanel("students");
        const msg=schoolField("student-message");
        if (msg) msg.textContent=operation==="leave"?"전출 처리했습니다.":label+" 저장 완료 · 학생에게 새 정보로 다시 로그인하도록 안내하세요.";
      } catch(e) {
        editor.querySelector("[role=alert]").textContent=e.message;
        controls.forEach(el=>el.disabled=false);
      }
    }
  }
}

function rolloverPanel(panel,roster,request,{columns,suggest,extract,reconcile}) {
  const next = schoolYear+1, grades=[1,2,3,4,5,6];
  const field=id=>panel.querySelector("#"+id);
  const students=roster.students;
  const types=["promotion","freshmen"];
  const labels={promotion:"반 배정표",freshmen:"신입생 명단"};
  panel.innerHTML=`
    <section class="year-block intake">
      <div class="school-heading"><h2>1. 학교 명단 불러오기</h2>
        <a href="asset/roster-template.xlsx" download="소로_학년도전환_간편양식.xlsx">간편 엑셀 양식 받기 ↓</a></div>
      <div class="school-heading">
        <p>학교에서 쓰는 파일을 그대로 선택하세요. 제목이 다르면 열을 직접 고를 수 있습니다.</p>
        <select id="file-mode" aria-label="명단 형식"><option value="school">학교 엑셀 / CSV</option><option value="legacy">관리자 코드 CSV</option></select>
      </div>
      <div id="upload-sheets">
        <div class="school-files">${types.map(type=>`<div class="school-source">
          <h3>${labels[type]}</h3>
          <p>${type==="promotion"?"기존 학년·반·번호, 이름, 새 반·번호":"새 1학년의 반, 번호, 이름"}</p>
          <label class="year-upload"><input id="${type}-file" type="file" aria-label="${labels[type]} 선택" accept=".xlsx,.xls,.csv">
            <span>파일 선택</span><span id="${type}-name">XLSX · XLS · CSV</span></label>
          <div id="${type}-mapping"></div></div>`).join("")}</div>
        <p class="school-hint">간편 양식은 반 배정표에서 한 번만 선택하세요. 원본은 이 기기에서 읽고 연결된 항목만 검토에 사용합니다.</p>
        <div id="import-feedback" aria-live="polite"></div>
      </div>
      <div id="upload-legacy" hidden>
        <p>기존 양식은 학생 코드와 열 순서를 유지하세요. 이름 변경은 마지막에 ‘새 이름’ 열을 추가하세요.</p>
        <button id="year-template">학생 코드 포함 CSV 받기 ↓</button>
        <label class="year-upload"><input type="file" id="roster-file" accept=".csv,text/csv" aria-label="완성한 반 배정표 CSV"><span>CSV 선택</span><span id="roster-filename">파일을 선택하세요</span></label>
      </div>
    </section>
    <section class="year-block" id="class-step" hidden>
      <h2>2. 새 학급 수 확인</h2><p id="class-info"></p>
      <form id="roster-form">
        <div class="year-classes">${grades.map(g=>`<label>${g}학년<input type="number" min="1" max="99" required id="classes-${g}" aria-label="${g}학년 학급 수"></label>`).join("")}</div>
        <div class="year-actions"><button class="year-primary" id="review-roster">명단 검토하기</button></div>
      </form>
      <p id="year-message" role="status"></p>
    </section>
    <section id="year-review" class="year-block" hidden></section>`;
  const form=field("roster-form"), review=field("year-review"), status=field("year-message");
  const legacy=()=>field("file-mode").value==="legacy";
  const state={}, feedback=field("import-feedback");
  let revision=0, choices={}, prepared=null, linked=false;
  function invalidate() {
    revision++;
    review.hidden=true;
    review.replaceChildren();
    status.textContent="";
  }
  function errors(list) {
    feedback.innerHTML=`<p class="year-error">${list.length}건을 확인하세요. 열 선택 또는 파일을 수정하면 다시 검사합니다.</p>
      <ul class="year-errors">${list.slice(0,100).map(msg=>`<li>${escapeHtml(msg)}</li>`).join("")}</ul>`;
  }
  function analyze(reset=true) {
    invalidate();
    if(reset) choices={};
    prepared=null;
    feedback.replaceChildren();
    field("class-step").hidden=true;
    if (legacy()) {
      field("class-step").hidden=false;
      field("class-info").textContent="올해 학급 수가 표시됩니다. 새 학년도 학급 수를 입력하세요.";
      grades.forEach(g=>field("classes-"+g).value=GRADE_CLASS_LIMITS[g]||"");
      return;
    }
    const groups=[],problems=[];
    for(const type of types) {
      const s=state[type];
      if(!s?.sheets) continue;
      const sheet=s.sheets[s.index];
      const selected=[sheet,...s.include.map(i=>s.sheets[i])];
      for (const part of selected) {
        try {
          const result=extract(part,type,s.header,s.map);
          problems.push(...result.errors);
          groups.push(...result.records);
        } catch(e) { problems.push(e.message); }
      }
    }
    if (problems.length) return errors(problems);
    if (!state.promotion?.sheets || !state.freshmen?.sheets) return;
    if (state.promotion.sheets===state.freshmen.sheets &&
        [state.promotion.index,...state.promotion.include].some(i=>[state.freshmen.index,...state.freshmen.include].includes(i)))
      return errors(["반 배정표와 신입생 명단에 다른 시트를 선택하세요."]);
    const r=reconcile(students,groups,choices);
    if (r.errors.length) return errors(r.errors);
    const first=groups.filter(p=>p.kind==="신입").length;
    feedback.innerHTML=`<p class="year-ok">반 배정표 ${groups.length-first}명 · 신입생 ${first}명 · 기존 6학년 중 배정이 없는 학생은 졸업 예정입니다.</p>`;
    if (r.questions.length) {
      feedback.insertAdjacentHTML("beforeend",`<div class="resolve-list"><h3>확인할 학생 ${r.pending}명</h3>
        <p>학교 명부와 대조한 뒤 선택하세요. 누락된 학생은 배정표를 수정해 다시 올리세요.</p>
        ${r.questions.map((q,index)=>`<label><span>${escapeHtml(q.label)}</span><select data-choice="${index}">
          <option value="">확인 필요</option>${q.options.map(o=>`<option ${o===q.selection?"selected":""}>${o}</option>`).join("")}
          </select></label>`).join("")}</div>`);
      feedback.querySelectorAll("select").forEach(select=>select.onchange=()=>{
        const idx=select.dataset.choice;
        choices[r.questions[idx].id]=select.value;
        analyze(false);
        feedback.querySelector('[data-choice="'+idx+'"]')?.focus({preventScroll:true});
      });
    }
    if (!r.csv) return;
    prepared=r;
    field("class-step").hidden=false;
    field("class-info").textContent="가장 큰 반 번호를 학급 수로 채웠습니다. 빠진 반이나 빈 반이 있는지 학교 집계표와 대조하세요.";
    grades.forEach(g=>field("classes-"+g).value=r.classes[g]||"");
  }
  function sample(type) {
    const s=state[type], sheet=s.sheets[s.index];
    const box=field(type+"-sample");
    const sample=sheet.rows.slice(s.header+1).find(row=>Object.values(s.map).some(i=>row[i]!=null));
    if (!sample) { box.textContent="학생 행이 없습니다."; return; }
    const value=key=>String(sample[s.map[key]]??"").trim().replace(/(학년|반|번)$/,"")||"—";
    const current=Number(value("grade"));
    const g=type==="freshmen" ? "1" : value("nextGrade")!=="—" ? value("nextGrade")
      : current>=1 && current<=5 ? current+1 : "—";
    const before=type==="promotion" ? [value("grade"),value("room"),value("number")].join("-")+" → " : "";
    box.textContent="첫 행　"+(sample[s.map.name] || "—")+"　"+before+g+"학년 "+value("nextRoom")+"반 "+value("nextNumber")+"번";
  }
  function mapping(type,forced,expanded=false) {
    const s=state[type], sheet=s.sheets[s.index];
    const {header,map,score}=suggest(sheet,type,schoolYear,forced);
    Object.assign(s,{header,map,include:[]});
    const area=field(type+"-mapping");
    const width=Math.max(...sheet.rows.map(row=>row.length));
    const options=Array.from({length:width},(_,i)=>{
      const text=String(sheet.rows[header][i]??"").slice(0,60);
      return (i+1)+"열 "+text;
    });
    const matches=s.sheets.map((other,i)=>({other,i})).filter(({other,i})=>
      i!==s.index && other.rows[header] && sheet.rows[header].length===other.rows[header].length &&
      options.every((_,c)=>other.rows[header][c]===sheet.rows[header][c]));
    area.innerHTML=`<div class="sheet-picker">
      <label>시트<select aria-label="${labels[type]} 시트">${s.sheets.map((part,i)=>`<option value="${i}" ${s.index===i?"selected":""}>${escapeHtml(part.name)}</option>`).join("")}</select></label>
      <label>제목 행<input type="number" min="1" max="${sheet.rows.length}" value="${header+1}" aria-label="${labels[type]} 제목 행"></label>
      </div>
      ${matches.length?`<details><summary>같은 형식의 시트 추가</summary>${matches.map(({i,other})=>`<label><input type="checkbox" value="${i}"> ${escapeHtml(other.name)}</label>`).join("")}</details>`:""}
      <details ${expanded||score<(type==="promotion"?6:3)?"open":""}><summary>열 연결 확인</summary><div class="school-mapping">
      ${Object.entries(columns[type]).map(([key,title])=>`<label>${title}<select data-col="${key}"><option value="">${key==="nextGrade"?"자동 진급":"열 선택"}</option>
        ${options.map((name,i)=>`<option value="${i}" ${map[key]===i?"selected":""}>${escapeHtml(name)}</option>`).join("")}</select></label>`).join("")}
      </div></details><p class="school-hint" id="${type}-sample"></p>`;
    area.querySelector("select").onchange=e=>{ s.index=+e.target.value; mapping(type); };
    area.querySelector("input").onchange=e=>{
      const input=e.target;
      if(!input.checkValidity()||!input.value) input.value=header+1;
      mapping(type,+input.value-1,true);
    };
    area.querySelectorAll("input[type=checkbox]").forEach(el=>el.onchange=()=>{
      s.include=Array.from(area.querySelectorAll("input:checked"),x=>+x.value);
      analyze();
    });
    area.querySelectorAll("[data-col]").forEach(select=>select.onchange=()=>{
      const key=select.dataset.col;
      if (select.value==="") delete map[key]; else map[key]=Number(select.value);
      sample(type);
      analyze();
    });
    sample(type);
    analyze();
  }
  function attach(type,sheets,index,filename) {
    state[type]={sheets,index};
    field(type+"-name").textContent=filename;
    mapping(type);
  }
  for(const type of types) field(type+"-file").onchange=async event=>{
    const input=event.target,file=input.files[0];
    if (!file) return;
    input.value="";
    const token=state[type]={};
    if (type==="promotion" && linked) {
      delete state.freshmen;
      field("freshmen-mapping").replaceChildren();
      field("freshmen-name").textContent="XLSX · XLS · CSV";
    }
    linked=false;
    field(type+"-mapping").replaceChildren();
    field(type+"-name").textContent="읽는 중…";
    analyze();
    try {
      const sheets=await readSchoolFile(file);
      if (!panel.isConnected || state[type]!==token) return;
      const ranked=sheets.map((s,i)=>({i,score:suggest(s,type,schoolYear).score})).sort((a,b)=>b.score-a.score);
      const named=sheets.findIndex(s=>type==="promotion"?/반.?배정|진급|재학생|분반/.test(s.name):/신입|입학/.test(s.name));
      const index=named>=0 ? named : ranked[0].i;
      attach(type,sheets,index,file.name);
      if (type==="promotion" && !state.freshmen) {
        const first=sheets.findIndex((s,i)=>i!==index && (/신입|입학/.test(s.name) ||
          (sheets.length===2 && suggest(s,"freshmen",schoolYear).score===3 && suggest(s,"promotion",schoolYear).score===3)));
        if (first!==-1) {
          linked=true;
          attach("freshmen",sheets,first,file.name);
        }
      }
    } catch(e) {
      if(state[type]===token) {
        delete state[type];
        field(type+"-name").textContent="다시 선택";
        field(type+"-mapping").textContent=e.message;
      }
    }
  };
  field("file-mode").onchange=()=>{
    field("upload-sheets").hidden=legacy();
    field("upload-legacy").hidden=!legacy();
    analyze();
  };
  field("year-template").onclick=()=>saveSchoolCSV(next+"_소로초_반배정표",roster.csv);
  field("roster-file").onchange=event=>{
    invalidate();
    field("roster-filename").textContent=event.target.files[0]?.name || "파일을 선택하세요";
  };
  form.oninput=invalidate;
  form.onsubmit = async event => {
    event.preventDefault();
    form.oninput();
    const ticket = revision;
    field("review-roster").disabled = true;
    status.textContent = "학생 코드와 반 배정을 대조하고 있습니다.";
    try {
      const classes = Object.fromEntries(grades.map(g=>[g,Number(field("classes-"+g).value)]));
      const sources=legacy()?null:prepared?.sources;
      let csv=prepared?.csv;
      if (legacy()) {
        const file=field("roster-file").files[0];
        if (!file || file.size>1024*1024) throw Error("1MB 이하의 관리자 CSV를 선택하세요.");
        csv=await file.text();
      }
      if (!csv || ticket!==revision || !panel.isConnected) throw Error("명단을 다시 확인하세요.");
      const source=line=>escapeHtml(sources?.[line-2] || line+"행");
      const result = await request({action:"preview",csv,classes});
      if (ticket !== revision || !panel.isConnected) return;
      status.textContent="";
      review.hidden=false;
      const problems = result.errors.length;
      const assigned = grades.flatMap(g => Array.from({length:classes[g]},(_,i)=>g+"-"+(i+1)));
      review.innerHTML = `
        <h2 tabindex="-1">3. ${next}학년도 명단 검토</h2>
        <p class="${problems?"year-error":"year-ok"}" role="status">${problems ? problems+"건을 수정한 뒤 파일을 다시 선택하세요." : "오류 없음 · 재학생 "+result.total+"명"}</p>
        ${problems ? '<ul class="year-errors">'+result.errors.map(e=>'<li>'+(e.line?source(e.line)+' · ':'')+escapeHtml(e.why)+'</li>').join("")+'</ul>' : ""}
        <p>${Object.entries(result.counts).map(([k,n])=>escapeHtml(k)+" "+n+"명").join(" · ")}</p>
        <details open><summary>반별 인원</summary><div class="class-totals">${assigned.map(key=>`<span ${result.byClass[key]?"":'class="year-error"'}>${key}반 <b>${result.byClass[key]||0}명</b></span>`).join("")}</div></details>
        <details><summary>학생별 배정 내역 ${result.rows.length}건</summary>
          <div class="year-table"><table><thead><tr><th>행</th><th>구분</th><th>이름</th><th>이전</th><th>새 소속</th></tr></thead>
          <tbody>${result.rows.map(row=>`<tr><td>${source(row.line)}</td><td>${escapeHtml(row.kind)}</td><td>${row.previousName?escapeHtml(row.previousName)+" → ":""}${escapeHtml(row.name)}</td><td>${escapeHtml(row.from||"—")}</td><td>${escapeHtml(row.to||"—")}</td></tr>`).join("")}</tbody></table></div>
        </details>`;
      review.querySelector("h2").focus({preventScroll:true});
      review.scrollIntoView({block:"start"});
      if (problems) return;
      review.insertAdjacentHTML("beforeend",`
        <form id="activate-year">
          <h2>4. 학년도 확정</h2>
          <p>기존 작품은 조회용으로 보존됩니다. 모든 사용자가 다시 로그인하며 새 공모전은 마감 상태로 시작합니다. 실제 전환일에만 진행하세요.</p>
          <label><input type="checkbox" required> 신입생과 미가입자를 포함해 전교 명단과 반별 인원을 대조했습니다.</label>
          <div class="year-actions"><label>확정할 연도 <input id="confirm-year" inputmode="numeric" pattern="${next}" required placeholder="${next}" maxlength="4"></label>
            <button class="year-primary">${next}학년도 확정</button></div>
          <p role="alert"></p>
        </form>`);
      field("activate-year").onsubmit = async function(event) {
        event.preventDefault();
        if (revision !== ticket || !confirm(next+"학년도 "+result.total+"명으로 전환할까요? 지금부터 이전 학년도 접수는 종료됩니다.")) return;
        const controls=panel.querySelectorAll("button:enabled,input:enabled,select:enabled");
        for (const el of controls) el.disabled=true;
        try {
          await request({action:"activate",csv,classes,confirm:field("confirm-year").value,digest:result.digest});
          localStorage.removeItem("soro_current_user");
          await window.soroFirebase.signOut();
          location.reload();
        } catch(e) {
          this.querySelector("[role=alert]").textContent=e.message;
          for (const el of controls) el.disabled=false;
        }
      };
    } catch (error) { if (revision === ticket) status.textContent=error.message; }
    finally { field("review-roster").disabled=false; }
  };
}
