import { createHash } from "node:crypto";

export const FIRST_YEAR = 2026;
export const hash = value => createHash("sha256").update(value).digest("hex");
export const studentCode = uid => "S-" + hash(uid).slice(0, 16).toUpperCase();
export const identityKey = p => [p.grade, p.classNum, p.number, p.name].join("_");
export const locationOf = p => p && [p.grade, p.classNum, p.number].join("-");
export const grades = [1, 2, 3, 4, 5, 6];
const header = ["구분", "학생 코드", "이름", "이전 학년", "이전 반", "이전 번호", "새 학년", "새 반", "새 번호"];
const kinds = ["진급", "졸업", "신입", "미가입", "전입", "전출", "유급", "중복"];
const leaving = new Set(["졸업", "전출", "중복"]);

export class YearError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function csvText(rows) {
  return rows.map(row => row.map(cell => {
    const text = String(cell ?? "").replace(/[\r\n]+/g, " ").replace(/^\s*[=+\-@]/, m => "'" + m);
    return '"' + text.replaceAll('"', '""') + '"';
  }).join(",")).join("\r\n");
}

export function template(students) {
  return csvText([header, ...students.map(p => [
    p.grade === 6 ? "졸업" : "진급", studentCode(p.uid), p.name, p.grade, p.classNum, p.number,
    p.grade === 6 ? "" : p.grade + 1, "", ""
  ])]);
}

// A roster has one row per line. Embedded line breaks are never valid student data.
function parseLine(line, n) {
  const fields = [];
  for (let i = 0; i <= line.length;) {
    const match = /^(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/.exec(line.slice(i));
    if (!match) throw new YearError(n + "행의 따옴표를 확인하세요.");
    fields.push((match[1]?.replaceAll('""', '"') ?? match[2]).trim().normalize("NFC"));
    if (!match[3]) break;
    i += match[0].length;
    if (fields.length > header.length + 1) break;
  }
  return fields;
}

const positive = s => /^[1-9]\d{0,2}$/.test(s);
export const validStudentName = name => typeof name === "string" && /^[\p{L}\p{M}][\p{L}\p{M} .·-]{0,79}$/u.test(name);
export function reviewRoster(students, csv, classes, year) {
  if (typeof csv !== "string" || !classes || grades.some(g =>
    !Number.isInteger(classes[g]) || classes[g] < 1 || classes[g] > 99)) {
    throw new YearError("1~6학년의 학급 수를 각각 1~99 사이 정수로 입력하세요.");
  }
  const lines = csv.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const cols = parseLine(lines.shift(), 1);
  const rename = cols.length === header.length + 1 && cols.at(-1).replaceAll(" ", "") === "새이름";
  if ((!rename && cols.length !== header.length) || !header.every((c,i) => cols[i].replaceAll(" ", "") === c.replaceAll(" ", ""))) {
    throw new YearError("내려받은 양식의 첫 줄과 열 순서를 유지하고 CSV UTF-8로 저장하세요.");
  }
  const byCode = new Map(students.map(p => [studentCode(p.uid), p]));
  const existing = new Set(students.map(locationOf));
  const used = new Set(), seats = new Map(), unregistered = new Set();
  const counts = Object.fromEntries(kinds.map(k => [k, 0]));
  const byClass = {};
  const errors = [], rows = [];
  let maxNumber = 27, total = 0;
  for (const [i,line] of lines.entries()) {
    if (!line.trim()) continue;
    const n = i + 2;
    const fail = why => errors.push({ line: n, why });
    const cells = parseLine(line, n);
    if (cells.every(s => !s)) continue;
    if (cells.length !== cols.length) { fail("첫 줄과 같은 개수의 열을 유지하세요."); continue; }
    const [kind,code,original,g,c,num,ng,nc,nn,newName] = cells;
    const name = newName || original;
    const prev = byCode.get(code);
    const oldSeat = [g,c,num].join("-");
    const before = errors.length;
    if (!kinds.includes(kind)) { fail("구분을 확인하세요. " + kinds.join(" · ")); continue; }
    if (newName && (leaving.has(kind) || !prev)) fail("새 이름은 기존 재학생의 개명·오탈자 정정에만 씁니다.");
    if (!leaving.has(kind) && !validStudentName(name)) fail("이름과 특수문자를 확인하세요.");
    if (["신입","전입","미가입"].includes(kind) || (kind === "유급" && !code)) {
      if (code) fail("새로 등록할 학생의 코드는 비워 두세요.");
      if (kind === "미가입" || kind === "유급") {
        const step = kind === "미가입" ? 1 : 0;
        if (!/^[1-6]$/.test(g) || !positive(c) || !positive(num) || +ng !== +g + step) fail("미가입 학생의 이전 소속과 새 학년을 확인하세요.");
        if (existing.has(oldSeat) || unregistered.has(oldSeat)) fail("이미 등록된 학생입니다.");
        unregistered.add(oldSeat);
      } else if (g || c || num) fail("신입·전입은 이전 소속을 비워 두세요.");
      if (kind === "신입" && ng !== "1") fail("신입생은 1학년으로 배정하세요.");
    } else if (!prev) {
      fail("현재 명단에 없는 학생 코드입니다. 계정이 없으면 미가입으로 등록하세요.");
    } else {
      if (used.has(code)) fail("학생 코드가 중복되었습니다.");
      used.add(code);
      if (locationOf(prev) !== oldSeat || prev.name !== original) fail("기존 소속이나 이름이 학생 코드와 일치하지 않습니다.");
      if (kind === "졸업" && prev.grade !== 6) fail("6학년만 졸업 처리할 수 있습니다.");
      if (kind === "진급" && +ng !== prev.grade + 1) fail("진급 학년을 확인하세요.");
      if (kind === "유급" && +ng !== prev.grade) fail("유급은 같은 학년으로 배정하세요.");
    }
    const active = !leaving.has(kind);
    const seat = [ng,nc,nn].join("-");
    if (!active) {
      if (ng || nc || nn) fail("졸업·전출·중복은 새 소속을 비워 두세요.");
    } else if (!/^[1-6]$/.test(ng) || !positive(nc) || +nc > classes[ng] || !positive(nn)) {
      fail("새 학년·반·번호가 비었거나 학급 수를 벗어났습니다.");
    } else {
      if (seats.has(seat)) fail(seats.get(seat) + "행과 새 학년·반·번호가 같습니다.");
      seats.set(seat, n);
    }
    if (before !== errors.length) continue;
    counts[kind]++;
    const row = { line:n, kind, name, ...(newName ? {previousName:original} : {}), code, from:g ? oldSeat : "", to:active ? seat : "", active };
    if (active) {
      Object.assign(row, { grade:+ng, classNum:+nc, number:+nn });
      total++;
      maxNumber = Math.max(maxNumber, +nn);
      const cls = ng + "-" + nc;
      byClass[cls] = (byClass[cls] || 0) + 1;
    }
    rows.push(row);
  }
  for (const [code,p] of byCode) {
    if (!used.has(code)) errors.push({ why: locationOf(p) + " " + p.name + " 학생이 빠졌습니다. 구분을 지정하세요." });
  }
  if (!total) errors.push({ why:"새 학년도 재학생이 없습니다." });
  const limits = Object.fromEntries(grades.map(g => [g, classes[g]]));
  const digest = hash(JSON.stringify([year, limits, rows, students.map(p => [p.uid, p.registered])]));
  return { year, classes:limits, maxNumber, total, counts, byClass, rows, errors, digest };
}
