import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const script = html
  .slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"))
  .replace(/bootAuth\(\);\s*$/, "");

function makeContext() {
  const storage = new Map();
  const context = vm.createContext({
    URLSearchParams,
    console,
    clearTimeout,
    setTimeout,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    window: { addEventListener() {} },
    document: { querySelectorAll: () => [], getElementById: () => null },
  });
  vm.runInContext(script, context);
  return { context, storage };
}

function select(context, plans, ids) {
  context.__plans = plans;
  context.__ids = ids;
  vm.runInContext("state.homePlans = __plans; state.selectedPlanIds = new Set(__ids);", context);
}

const holiday = (id, extra = {}) => ({
  id,
  workDate: "2026-11-21",
  workType: "휴일",
  workTimeStart: "07:00",
  workTimeEnd: "17:30",
  company: "(주)영신디엔씨",
  status: "approved",
  ...extra,
});

test("휴일 버튼은 같은 날짜의 휴일 작업만 활성화된다", () => {
  const { context } = makeContext();

  select(context, [], []);
  let result = context.holidayEligibility();
  assert.equal(result.ok, false);
  assert.match(result.reason, /휴일 작업계획서를 선택/);

  select(context, [holiday("a"), holiday("b", { workType: "점심" })], ["a", "b"]);
  result = context.holidayEligibility();
  assert.equal(result.ok, false);
  assert.match(result.reason, /휴일 작업만/);

  select(context, [holiday("a"), holiday("b", { workDate: "2026-11-22" })], ["a", "b"]);
  result = context.holidayEligibility();
  assert.equal(result.ok, false);
  assert.match(result.reason, /같은 날짜/);

  select(context, [holiday("a"), holiday("b")], ["a", "b"]);
  result = context.holidayEligibility();
  assert.equal(result.ok, true);
  assert.equal(result.plans.length, 2);
});

test("투입인원 및 장비에서 관리자 성명만 빠지고 인원·장비 숫자는 남는다", () => {
  const { context } = makeContext();
  // 성명이 다음 줄에 있는 경우
  assert.equal(
    context.holidayCrewOnly("38명(관리자4, 크레인2, 항타기5)\n나동혁 차장, 이창호 차장, 김형주 대리, 장영운 사원"),
    "38명(관리자4, 크레인2, 항타기5)"
  );
  // 성명이 같은 줄에 이어 적힌 경우에도 숫자가 사라지면 안 된다
  assert.equal(
    context.holidayCrewOnly("38명(관리자4, 크레인2, 항타기5) 나동혁 차장, 이창호 차장"),
    "38명(관리자4, 크레인2, 항타기5)"
  );
  // 입력 안내 문구 줄은 뺀다
  assert.equal(
    context.holidayCrewOnly("8명(관리자 4, 유도원 3, 06W 1대)\nOOO 소장, OOO 과장\n(관리자 성명은 모두 입력 하시기 바랍니다.)"),
    "8명(관리자 4, 유도원 3, 06W 1대)"
  );
  // 직책이 아닌 말(책임자)은 건드리지 않는다
  assert.equal(context.holidayCrewOnly("안전 책임자 1명, 작업자 5명"), "안전 책임자 1명, 작업자 5명");
  assert.equal(context.holidayCrewOnly("11명(관리자1, 작업자3)"), "11명(관리자1, 작업자3)");
  assert.equal(context.holidayCrewOnly(""), "");
  assert.equal(context.holidayCrewOnly(null), "");
});

test("같은 업체는 한 줄로 합치고 주요작업·투입인원은 줄을 바꿔 잇는다", () => {
  const { context } = makeContext();
  const rows = context.holidayRows([
    holiday("a", { workLocation: "포디엄 천공", workforceEquipment: "38명(관리자4)\n홍길동 차장" }),
    holiday("b", { workLocation: "자재 반출", workforceEquipment: "4명(관리자1)\n김철수 과장" }),
    holiday("c", { company: "대산산업(주)", workLocation: "헤스 설치", workforceEquipment: "11명(관리자1)" }),
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].company, "(주)영신디엔씨");
  assert.equal(rows[0].work, "포디엄 천공\n자재 반출");
  assert.equal(rows[0].crew, "38명(관리자4)\n4명(관리자1)");
  assert.equal(rows[1].company, "대산산업(주)");
});

test("1페이지 미리보기는 값을 이스케이프하고 상주관리자·비고를 그대로 보여준다", () => {
  const { context } = makeContext();
  const attack = `<img src=x onerror="globalThis.xss=1">`;
  const markup = context.holidaySheetHtml({
    dateLabel: "2026.11.21(토)",
    timeLabel: "07:00~17:30",
    rows: [{ company: attack, work: `${attack} 작업`, crew: attack }],
    manager: "수행팀\n지원팀",
    note: attack,
  });
  assert.doesNotMatch(markup, /<img/i);
  assert.match(markup, /&lt;img/);
  assert.match(markup, /작업계획서/);
  assert.match(markup, /2026\.11\.21\(토\)[\s\S]*07:00~17:30/);
  assert.match(markup, /수행팀\n지원팀/);
});
