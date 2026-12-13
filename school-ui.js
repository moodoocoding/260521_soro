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
  const tab = schoolField("btn-tab-year");
  tab.hidden = BACKEND_MODE !== "firebase";
  tab.onclick = () => setAdminTabMode("year");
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

async function openYearPanel() {
  if (!checkIsAdmin()) return;
  const host = schoolField("admin-year-area");
  document.body.removeAttribute("data-admin-mode");
  document.querySelectorAll(".admin-tab-btn").forEach(el => { el.classList.remove("active"); el.style.color = ""; });
  schoolField("admin-contest-main-area").style.display = "none";
  schoolField("admin-zepquiz-main-area").style.display = "none";
  document.querySelector(".admin-main-title").textContent = "학년도 전환 · 학생 관리";
  document.querySelector(".admin-main-subtitle").textContent = "현재 " + schoolYear + "학년도 · 확정 전까지 학생 계정과 작품은 그대로 유지됩니다.";
  const panel = document.createElement("div");
  host.replaceChildren(panel);
  host.parentElement.scrollTop = 0;
  panel.innerHTML = '<p role="status">현재 학생 명단을 확인하고 있습니다.</p>';
  const request = body => window.soroFirebase.schoolApi(body);
  let roster;
  try { roster = await request({action:"roster"}); }
  catch (error) {
    panel.innerHTML = '<p role="alert">명단을 불러오지 못했습니다. 관리자 로그인과 서버 연결을 확인하세요.</p><button>다시 시도</button>';
    panel.querySelector("button").onclick = openYearPanel;
    return;
  }
  if (!panel.isConnected || !checkIsAdmin()) return;
  const next = schoolYear + 1;
  const field = id => panel.querySelector("#"+id);
  const grades = [1,2,3,4,5,6];
  const students = roster.students;
  const count = g => students.filter(p => p.grade === g).length;
  const upcoming = students.filter(p => p.grade < 6).length;
  panel.innerHTML = `
    <section class="year-overview">
      <div><span>현재 명단</span><strong>${students.length}명</strong></div>
      <div><span>진급 예정</span><strong>${upcoming}명</strong></div>
      <div><span>졸업 예정</span><strong>${count(6)}명</strong></div>
    </section>
    <div class="year-block" id="issue-area" ${schoolYear===2026?"hidden":""}>
      <h2>${schoolYear}학년도 학생 코드 발급</h2>
      <p>미가입 학생의 가입 코드는 7일, 기존 학생의 비밀번호 초기화 코드는 1시간 동안 한 번만 쓸 수 있습니다. 새로 발급하면 이전 코드는 만료됩니다.</p>
      <div class="year-actions"><select id="code-group" aria-label="학급 선택"></select><select id="code-student" aria-label="발급 대상"></select>
      <button id="issue-codes">코드 CSV 받기</button></div>
      <p id="code-feedback" role="status"></p>
    </div>
    <section class="year-block">
      <h2>1. ${next}학년도 반 배정표 준비</h2>
      <p>${schoolYear===2026?"현재 가입 계정 기준입니다. 기존 1·2학년 등 아직 계정이 없는 학생은 학교 명부와 대조해 추가하세요.":"현재 재학생 명단입니다. 미가입 학생도 포함됩니다."}</p>
      <button id="year-template">반 배정표 양식 받기 ↓</button>
      <details><summary>명단 작성 방법과 학년별 인원</summary>
        <p>${grades.map(g=>g+"학년 "+count(g)+"명").join(" · ")}</p>
        <p>진급과 졸업은 미리 채워집니다. 기존 학생의 코드·이름·이전 소속을 유지하고 새 반과 번호를 입력하세요.</p>
        <p>신입과 전입은 코드·이전 소속을 비웁니다. 기존 미가입자는 ‘미가입’으로 두고 이전 소속까지 입력하세요. 졸업·전출·중복은 새 소속을 비우고, 유급은 같은 학년을 입력합니다.</p>
        <p>개명이나 오탈자 정정이 필요하면 마지막에 ‘새 이름’ 열을 추가하세요. 원래 이름은 유지하고 바뀌는 학생만 새 이름을 적으세요.</p>
        <p>파일은 학교 관리 기기에 CSV UTF-8로 저장하세요. 학생 명단이나 발급 코드가 담긴 파일을 공유 폴더에 올리지 마세요.</p>
      </details>
    </section>
    <section class="year-block">
      <h2>2. 새 학급 수와 명단 입력</h2>
      <p>학년별 학급 수를 확인하세요. 기존 값은 올해 학급 수입니다.</p>
      <form id="roster-form">
        <div class="year-classes">${grades.map(g=>`<label>${g}학년<input type="number" min="1" max="99" required id="classes-${g}" value="${GRADE_CLASS_LIMITS[g] || ""}" aria-label="${g}학년 학급 수"></label>`).join("")}</div>
        <div class="year-actions"><label class="year-upload"><input type="file" id="roster-file" accept=".csv,text/csv" aria-label="완성한 반 배정표 CSV" required><span>CSV 선택</span><span id="roster-filename">완성한 반 배정표를 선택하세요</span></label>
          <button class="year-primary" id="review-roster">명단 검토하기</button>
        </div>
      </form>
      <p id="year-message" role="status"></p>
    </section>
    <section id="year-review" class="year-block" hidden></section>`;
  field("year-template").onclick = () => saveSchoolCSV(next+"_소로초_반배정표",roster.csv);
  if (schoolYear > 2026) {
    const group = field("code-group"), student = field("code-student");
    const classes = new Set(students.map(p=>p.grade+"-"+p.classNum));
    for (const key of classes) group.add(new Option(key+"반",key));
    group.onchange = () => {
      const list = students.filter(p=>p.grade+"-"+p.classNum===group.value);
      student.replaceChildren();
      const n = list.filter(p=>!p.registered).length;
      if (n) student.add(new Option("미가입자 전체 ("+n+"명)",""));
      else student.add(new Option("학생 선택","choose"));
      for (const p of list) student.add(new Option(p.number+"번 "+p.name+(p.registered?" · 초기화":" · 가입"),p.code));
      field("code-feedback").textContent = "";
    };
    group.onchange();
    field("issue-codes").onclick = async function() {
      if (student.value==="choose") { field("code-feedback").textContent="대상 학생을 선택하세요."; return; }
      if (!confirm(group.value+"반 "+student.selectedOptions[0].text+" 코드를 새로 발급할까요? 기존 코드는 만료됩니다.")) return;
      this.disabled = true;
      try {
        const key = group.value;
        const result = await request({action:"codes",group:key,code:student.value});
        if (!panel.isConnected) return;
        saveSchoolCSV(schoolYear+"_"+key+"_개별전달용",result.csv);
        field("code-feedback").textContent = result.count+"명에게 발급했습니다. 학생마다 본인 코드만 전달하세요.";
      } catch(e) { field("code-feedback").textContent=e.message; }
      finally { this.disabled=false; }
    };
  }
  const form = field("roster-form"), review = field("year-review"), status = field("year-message");
  let revision = 0;
  field("roster-file").onchange = event => { field("roster-filename").textContent = event.target.files[0]?.name || "완성한 반 배정표를 선택하세요"; };
  form.oninput = () => { revision++; status.textContent=""; review.hidden=true; review.replaceChildren(); };
  form.onsubmit = async event => {
    event.preventDefault();
    form.oninput();
    const ticket = revision;
    field("review-roster").disabled = true;
    status.textContent = "학생 코드와 반 배정을 대조하고 있습니다.";
    try {
      const classes = Object.fromEntries(grades.map(g=>[g,Number(field("classes-"+g).value)]));
      const file = field("roster-file").files[0];
      if (file.size > 1024*1024) throw Error("1MB 이하 CSV를 선택하세요.");
      const csv = await file.text();
      const result = await request({action:"preview",csv,classes});
      if (ticket !== revision || !panel.isConnected) return;
      status.textContent="";
      review.hidden=false;
      const problems = result.errors.length;
      const assigned = grades.flatMap(g => Array.from({length:classes[g]},(_,i)=>g+"-"+(i+1)));
      review.innerHTML = `
        <h2 tabindex="-1">3. ${next}학년도 명단 검토</h2>
        <p class="${problems?"year-error":"year-ok"}" role="status">${problems ? problems+"건을 수정한 뒤 파일을 다시 선택하세요." : "오류 없음 · 재학생 "+result.total+"명"}</p>
        ${problems ? '<ul class="year-errors">'+result.errors.map(e=>'<li>'+(e.line?e.line+'행 · ':'')+escapeHtml(e.why)+'</li>').join("")+'</ul>' : ""}
        <p>${Object.entries(result.counts).map(([k,n])=>escapeHtml(k)+" "+n+"명").join(" · ")}</p>
        <details open><summary>반별 인원</summary><div class="class-totals">${assigned.map(key=>`<span ${result.byClass[key]?"":'class="year-error"'}>${key}반 <b>${result.byClass[key]||0}명</b></span>`).join("")}</div></details>
        <details><summary>학생별 배정 내역 ${result.rows.length}건</summary>
          <div class="year-table"><table><thead><tr><th>행</th><th>구분</th><th>이름</th><th>이전</th><th>새 소속</th></tr></thead>
          <tbody>${result.rows.map(row=>`<tr><td>${row.line}</td><td>${escapeHtml(row.kind)}</td><td>${row.previousName?escapeHtml(row.previousName)+" → ":""}${escapeHtml(row.name)}</td><td>${escapeHtml(row.from||"—")}</td><td>${escapeHtml(row.to||"—")}</td></tr>`).join("")}</tbody></table></div>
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
        for (const el of panel.querySelectorAll("button,input,select")) el.disabled=true;
        try {
          await request({action:"activate",csv,classes,confirm:field("confirm-year").value,digest:result.digest});
          localStorage.removeItem("soro_current_user");
          await window.soroFirebase.signOut();
          location.reload();
        } catch(e) {
          this.querySelector("[role=alert]").textContent=e.message;
          for (const el of panel.querySelectorAll("button,input,select")) el.disabled=false;
        }
      };
    } catch (error) { if (revision === ticket) status.textContent=error.message; }
    finally { field("review-roster").disabled=false; }
  };
}
