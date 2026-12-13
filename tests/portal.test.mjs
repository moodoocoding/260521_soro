import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../app.js", import.meta.url), "utf8");

// Exercise the page script without loading Firebase or a real student session.
function portal() {
  const fields = {};
  const document = {
    addEventListener() {},
    getElementById(id) { return fields[id] ??= { value: "all", style: {} }; },
    createElement() { return { dataset: {}, addEventListener() {} }; }
  };
  const grid = document.getElementById("contests-grid");
  grid.querySelector = () => ({});
  grid.replaceChildren = () => { grid.cards = []; grid.childElementCount = 0; };
  grid.appendChild = card => { grid.cards.push(card); grid.childElementCount++; };
  document.getElementById("admin-search-input").value = "";
  const app = vm.createContext({ atob, document, URLSearchParams, window: {}, console });
  vm.runInContext(source, app);
  return { app, grid, fields };
}

test("only confirmed rounds are listed, open contests come first and filters preserve locks", async () => {
  const { app, grid, fields } = portal();
  app.renderContestGrid();
  assert(grid.cards.every(card => card.disabled));
  const ids = () => grid.cards.map(card => card.dataset.id);
  app.callBackend = async () => ({ status: "success", data: { sound_album: false }, activeRound: "3" });
  await app.fetchContestLocks();
  assert.deepEqual(ids().slice(0, 2), ["zepquiz_3", "sound_album"]);
  fields["contest-filter"].value = "active";
  app.renderContestGrid();
  assert.deepEqual(ids(), ["zepquiz_3", "sound_album"]);
  app.callBackend = async () => ({ status: "success", data: {}, activeRound: 0 });
  await app.fetchContestLocks();
  assert.deepEqual(ids(), []);
  fields["contest-filter"].value = "closed";
  app.renderContestGrid();
  assert.equal(ids().length, 6);
  assert(!ids().some(id => id.startsWith("zepquiz")));
});

test("a delayed response from a previous login cannot replace the new student's results", async () => {
  const { app } = portal();
  vm.runInContext('currentUser = { userKey: "first" }', app);
  let finish;
  app.callBackend = () => new Promise(resolve => { finish = resolve; });
  const old = app.getMySubmissions();
  vm.runInContext('currentUser = { userKey: "next" }', app);
  app.callBackend = async () => ({ status: "error" });
  assert.equal(await app.getMySubmissions(), null);
  app.callBackend = async () => ({ status: "success", data: [{ id: "next-entry" }] });
  assert.equal((await app.getMySubmissions())[0].id, "next-entry");
  finish({ status: "success", data: [{ id: "old-entry" }] });
  assert.equal(await old, null);
  assert.equal((await app.getMySubmissions())[0].id, "next-entry");
});

test("two entries by one student count once, and search combines with class, prize and star filters", () => {
  const { app, fields } = portal();
  const student = { studentUsername: "3_2_7_가상", studentGrade: 3, studentClass: 2 };
  app.works = [
    { ...student, id: "a", contestId: "library", data: { "book-text": "노란 꽃", isStarred: true } },
    { ...student, id: "b", contestId: "cuttoon", data: { prizeStatus: "delivered" } }
  ];
  vm.runInContext("adminAllSubmissions = works", app);
  app.renderAdminKPIs();
  assert.equal(fields["admin-stat-total"].textContent, 2);
  assert.equal(fields["admin-stat-students"].textContent, 1);
  assert.equal(app.filteredAdminSubmissions().length, 2);
  fields["admin-grade-selector"].value = "3";
  fields["admin-class-selector"].value = "2";
  fields["admin-search-input"].value = "꽃";
  fields["admin-star-filters"].value = "starred";
  fields["admin-prize-filters"].value = "waiting";
  assert.equal(app.filteredAdminSubmissions()[0].id, "a");
  fields["admin-prize-filters"].value = "delivered";
  assert.equal(app.filteredAdminSubmissions().length, 0);
});
