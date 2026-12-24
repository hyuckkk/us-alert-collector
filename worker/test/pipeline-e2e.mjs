// 로컬 종단 테스트(1단계): 판정 결과 → 사람별 대기열 → 발송·요약·변경 재알림·정지 시간·소유자 전용 모드.
import assert from "node:assert/strict";
import { startEnv, stepper, OWNER, ADMIN } from "./harness.mjs";

const FRIEND = "222";
// 고정 날짜는 시간이 지나면 '지난 행사(expired)'가 되어 실패한다 → 오늘 기준 상대 날짜(UTC, YYYY-MM-DD)
const daysFromNow = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const SOON = daysFromNow(10);
// render.js krDate 와 같은 규칙: 올해가 아니면 연도를 붙인다(연말에 SOON 이 다음 해로 넘어가도 맞게)
const koDate = (iso) => { const d = new Date(iso + "T00:00:00Z"); const y = d.getUTCFullYear() !== new Date().getUTCFullYear() ? `${d.getUTCFullYear()}년 ` : ""; return `${y}${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${"일월화수목금토"[d.getUTCDay()]})`; };
// SOON: 소유자 참가 가능일(FAMILY_AVAILABLE_FROM) 전, 지인에게는 즉시 알림 대상
const { step, failed } = stepper();

const ev = (key, over = {}) => ({
  event_key: key, bot: "kids", title: `Event ${key}`, title_ko: `행사 ${key}`, org: "Test Org", start_date: "2027-07-10", end_date: null,
  time_text: "10:00", location: "Westminster Library", city: "Westminster", age_text: "6-10세", english: ["초보 가능"], cost_text: "$20",
  price_level: "보통", signup: "fcfs", deadline: null, status_note: null, url: `https://example.org/${key}`, checked_at: "2026-10-20T00:00:00Z",
  urgency: "weekly", tags: ["art"], annual: false, source_id: "test", rec_level: "push", special_reason: "시험용 특별 근거", ...over,
});

// ---------------------------------------------------------------- A. 모든 사람에게 보내는 모드(DELIVERY_MODE=all)
let E = await startEnv({ tgPort: 9991, wPort: 8801, vars: { DELIVERY_MODE: "all", FAMILY_AVAILABLE_FROM: "2027-07-01" } });
try {
  const { admin, hook, msg, since } = E;
  const sends = (n, to) => since(n).filter((c) => c.method === "sendMessage" && (!to || String(c.payload.chat_id) === to));

  await step("보류 사유 통계: 미실행·상세 실패 분류, 원문 오류 비공개", async () => {
    const empty = await admin("/admin/queue", { op: "stats" });
    assert.deepEqual(empty.stuck_reasons, []);
    const errors = ["not-attempted: run-cost-cap", "detail-unavailable: private-error", "missing-in-output", "judge-or-recommend-failed", "private-error"];
    const items = errors.map((error, i) => ({ key: `reason-test-${i}`, hash: `h${i}`, source_id: "test", url: `https://example.org/test-${i}`, title: "test", body: { text: "original" }, priority: 0 }));
    await admin("/admin/queue", { op: "add", items });
    for (let i = 0; i < errors.length; i++) E.sql(`UPDATE pending SET status='stuck', attempts=6, last_error='${errors[i]}' WHERE key='reason-test-${i}'`);
    const stats = await admin("/admin/queue", { op: "stats" });
    assert.equal(stats.stuck, 5);
    assert.deepEqual(Object.fromEntries(stats.stuck_reasons.map(r => [r.reason, r.n])), { "not-attempted": 1, "detail-unavailable": 1, "missing-in-output": 1, "judge-or-recommend-failed": 1, other: 1 });
    assert.ok(!JSON.stringify(stats).includes("private-error"));
    E.sql("DELETE FROM pending WHERE key LIKE 'reason-test-%'");
  });

  await step("준비: 소유자 life·kids 시작, 지인 kids 시작·승인, 정지 시간 끄기", async () => {
    await hook("life", msg(OWNER, "/start"));
    await hook("kids", msg(OWNER, "/start"));
    await hook("kids", msg(FRIEND, "/start"));
    await hook("kids", msg(OWNER, `/approve ${FRIEND}`));
    await hook("kids", msg(OWNER, "/quiet 0 0"));
    await hook("kids", msg(FRIEND, "/quiet 0 0"));
    const n = E.calls.length;
    await hook("kids", msg(FRIEND, "/settings"));
    assert.match(sends(n, FRIEND)[0].payload.text, /America\/Denver · 알림 정지 0시~0시/);
  });

  await step("개인 설정 검증: 주소처럼 숫자가 들어간 도시는 거부, 잘못된 시간대 거부", async () => {
    const n = E.calls.length;
    await hook("kids", msg(FRIEND, "/city 123 Main St"));
    await hook("kids", msg(FRIEND, "/tz Mars/Base"));
    const t = sends(n, FRIEND).map((s) => s.payload.text);
    assert.match(t[0], /도시 이름만/);
    assert.match(t[1], /형식/);
  });

  await step("enqueue: 참가 가능 시작일·연례·구독 봇에 따라 사람별 대기열", async () => {
    const r = await admin("/admin/enqueue", {
      events: [
        ev("e1", { urgency: "now", start_date: SOON }),            // 소유자: 입국 전 → 제외, 지인: 즉시
        ev("e2", { start_date: daysFromNow(14), annual: true }),              // 소유자: 예고(season), 지인: 요약
        ev("e3"),                                                          // 둘 다 요약
        ev("e4", { bot: "life", urgency: "now", start_date: "2027-08-01" }), // 소유자만(life 구독)
        { event_key: "bad", bot: "kids", title: "no url" },
      ],
    });
    assert.equal(r.accepted, 4);
    assert.equal(r.new, 4);
    assert.equal(r.outbox, 6, JSON.stringify(r));
    assert.equal(r.skipped["before-available"], 1);
  });

  await step("dispatch: 즉시·예고 3건 발송, 제목 링크 + 버튼 한 줄", async () => {
    const n = E.calls.length;
    const r = await admin("/admin/dispatch", {});
    assert.equal(r.sent, 3, JSON.stringify(r));
    const s = sends(n);
    const friendE1 = s.find((x) => String(x.payload.chat_id) === FRIEND);
    // 행사 1건 = 1통: 제목(누르면 공식 안내) 굵게, 특징(선착순), 한국식 날짜, 확인된 항목만, 버튼은 [✅][🚫] 한 줄
    assert.equal(friendE1.payload.text, `<b>[신규] <a href="https://example.org/e1">행사 e1</a></b>\n선착순\n시험용 특별 근거\n\n일시: ${koDate(SOON)} 10:00\n장소: <a href="https://www.google.com/maps/search/?api=1&amp;query=Westminster%20Library%2C%20CO">Westminster Library</a> · Test Org\n비용: $20\n대상: 6-10세`);
    assert.equal(friendE1.payload.reply_markup.inline_keyboard.length, 1, "공식 안내 버튼 줄 없음");
    assert.equal(friendE1.payload.parse_mode, "HTML");
    assert.deepEqual(friendE1.payload.reply_markup.inline_keyboard[0].map((b) => b.text), ["✅ 확인", "🚫 관심없음"]);
    assert.ok(s.some((x) => String(x.payload.chat_id) === OWNER && /^<b>\[예고\] (?:<a href="[^"]*">)?행사 e2(?:<\/a>)?<\/b>/.test(x.payload.text)));
    assert.ok(s.some((x) => x.token === "tLIFE" && /행사 e4/.test(x.payload.text)));
  });

  await step("같은 내용 재전송 → 변화 없음, 대기열 추가 없음", async () => {
    const r = await admin("/admin/enqueue", { events: [ev("e1", { urgency: "now", start_date: SOON }), ev("e3")] });
    assert.equal(r.same, 2);
    assert.equal(r.outbox, 0);
  });

  await step("중요 필드 변경 → 새 판으로 재알림(확인한 사람에게도), 관심없음은 제외", async () => {
    await hook("kids", E.cb(FRIEND, "ack:e1", 1));
    await hook("life", E.cb(OWNER, "mute:e4", 1));
    const r = await admin("/admin/enqueue", {
      events: [ev("e1", { urgency: "now", start_date: SOON, cost_text: "$25" }), ev("e4", { bot: "life", urgency: "now", start_date: "2027-08-01", location: "Denver", cost_text: "$40" })],
    });
    assert.equal(r.changed, 2);
    assert.equal(r.skipped.muted, 1);
    const n = E.calls.length;
    await admin("/admin/dispatch", {});
    const s = sends(n);
    assert.equal(s.length, 1);
    assert.match(s[0].payload.text, /^<b>\[변경\] (?:<a href="[^"]*">)?행사 e1(?:<\/a>)?<\/b>/);
    assert.match(s[0].payload.text, /바뀐 점: 비용 \$20 → \$25/);
  });

  await step("요약(force): 행사마다 한 통, 본문에 주소 없음, 제목 링크 + [✅ 확인][🚫 관심없음] 한 줄", async () => {
    const n = E.calls.length;
    const r = await admin("/admin/digest", { force: true });
    const f = sends(n, FRIEND);
    assert.equal(f.length, 2, JSON.stringify(r));
    for (const m of f) {
      assert.match(m.payload.text, /^<b>\[신규\] <a href="https:\/\/example\.org\/e[23]">행사 e[23]<\/a><\/b>/);
      assert.ok(!/https?:\/\//.test(m.payload.text.replace(/<a href="[^"]*">/g, "")), "본문에 원문 주소가 보임(지도 링크만 허용)");
      const kb = m.payload.reply_markup.inline_keyboard;
      assert.equal(kb.length, 1);
      const key = kb[0][0].callback_data.split(":")[1];
      assert.ok(m.payload.text.includes(`<a href="https://example.org/${key}">행사 ${key}</a>`), "제목 링크가 다른 행사로 연결됨"); // 시험 행사는 주소 끝이 행사 키
      assert.deepEqual(kb[0].map((b) => b.callback_data), [`ack:${key}`, `mute:${key}`], "확인 버튼이 다른 행사로 연결됨");
      assert.deepEqual(kb[0].map((b) => b.text), ["✅ 확인", "🚫 관심없음"]);
    }
    E.digestMarkup = f[1].payload.reply_markup;
  });

  await step("요약 행사의 ✅ → 그 메시지의 버튼만 바뀜", async () => {
    const key = E.digestMarkup.inline_keyboard[0][0].callback_data.split(":")[1];
    const n = E.calls.length;
    await hook("kids", E.cb(FRIEND, `ack:${key}`, 777, E.digestMarkup));
    const edit = since(n).find((c) => c.method === "editMessageReplyMarkup");
    const kb = edit.payload.reply_markup.inline_keyboard;
    assert.deepEqual(kb[0].map((b) => b.text), ["✅ 확인함", "🚫 관심없음"]);
  });

  await step("정지 시간대: 지금 시각이 정지 구간이면 미뤘다가, 풀리면 발송", async () => {
    const h = parseInt(new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", hour: "2-digit", hour12: false }).format(new Date()), 10) % 24;
    await hook("kids", msg(FRIEND, `/quiet ${h} ${(h + 1) % 24}`));
    await admin("/admin/enqueue", { events: [ev("e5", { urgency: "now", start_date: daysFromNow(29) })] });
    let r = await admin("/admin/dispatch", {});
    assert.equal(r.deferred, 1);
    assert.equal(r.sent, 0);
    await hook("kids", msg(FRIEND, "/quiet 0 0"));
    r = await admin("/admin/dispatch", {});
    assert.equal(r.sent, 1);
  });

  await step("이 태그 그만 → 같은 태그 새 행사는 대기열에 안 들어감", async () => {
    await hook("kids", E.cb(FRIEND, "tag:e5", 1));
    const r = await admin("/admin/enqueue", { events: [ev("e6", { urgency: "now", start_date: daysFromNow(30) })] });
    assert.equal(r.skipped["muted-tag"], 1);
  });

  await step("seen: 처음 본 것만 new, 내용 해시가 바뀌면 changed", async () => {
    let r = await admin("/admin/seen", { op: "check", items: [{ key: "a", hash: "1" }, { key: "b", hash: "1" }] });
    assert.deepEqual(r.new, ["a", "b"]);
    await admin("/admin/seen", { op: "mark", items: [{ key: "a", hash: "1", source_id: "s" }, { key: "b", hash: "1", source_id: "s" }] });
    r = await admin("/admin/seen", { op: "check", items: [{ key: "a", hash: "1" }, { key: "b", hash: "2" }, { key: "c", hash: "1" }] });
    assert.deepEqual(r.new, ["c"]);
    assert.deepEqual(r.changed, ["b"]);
  });

  await step("usage 누적 + run-log 경고는 소유자에게 1회", async () => {
    await admin("/admin/usage", { month: "2026-10", model: "claude-haiku-5-5", input_tokens: 1000, output_tokens: 200, usd: 0.0002 });
    const u = await admin("/admin/usage", { month: "2026-10", model: "claude-haiku-5-5", input_tokens: 1000, output_tokens: 200, usd: 0.0002 });
    assert.equal(u.rows[0].input_tokens, 2000);
    const n = E.calls.length;
    await admin("/admin/run-log", { run_id: "r1", started_at: new Date().toISOString(), metrics: { entries_new: 3 }, alerts: ["월 예산 80% 도달"] });
    await admin("/admin/run-log", { run_id: "r1", started_at: new Date().toISOString(), metrics: { entries_new: 3 }, alerts: ["월 예산 80% 도달"] });
    assert.equal(sends(n, OWNER).filter((s) => /예산/.test(s.payload.text)).length, 1);
    // 같은 경고가 다른 실행에서 반복돼도 하루 한 번만(접속 안 되는 핵심 정보원이 매 실행 알림을 보내던 문제)
    const m = E.calls.length;
    for (const id of ["r2", "r3", "r4"]) await admin("/admin/run-log", { run_id: id, metrics: {}, alerts: ["핵심 정보원 실패: hyland-hills-events-api"] });
    assert.equal(sends(m, OWNER).filter((s) => /hyland/.test(s.payload.text)).length, 1);
    await admin("/admin/run-log", { run_id: "r5", metrics: {}, alerts: ["핵심 정보원 실패: hyland-hills-events-api", "새 문제"] });
    const last = sends(m, OWNER).filter((s) => /r5/.test(s.payload.text));
    assert.equal(last.length, 1); assert.ok(!/hyland/.test(last[0].payload.text) && /새 문제/.test(last[0].payload.text));
  });

  await step("정보원 후보: 2회 발견 → 검증 결과는 저장만(질문 없음) → 검토 결과를 /rec/candidates 로 반영 → 요약 한 통", async () => {
    const c = { url: "https://newsite.org/events", name: "New Site", reason: "kids classes", bots: ["kids"] };
    const d = { url: "https://dup.example.com/x", name: "Dup Site", reason: "same", bots: ["life"] };
    await admin("/admin/candidates", { candidates: [c, d] });
    let r = await admin("/admin/candidates", { candidates: [c, d] });
    assert.equal(r.awaiting_verification, 2);
    const todo = await admin("/admin/candidates", { op: "unverified" });
    const id = (u) => todo.items.find((x) => x.url === u).id;
    let n = E.calls.length;
    r = await admin("/admin/candidates", { op: "verify", results: [
      { id: id(c.url), verified: { fetchable: true, eventish: 12, future_dates: 5, official: true, type: "html" } },
      { id: id(d.url), verified: { fetchable: true, eventish: 22, future_dates: 0, official: true, duplicate_of: "gap-1", type: "html" } }] });
    assert.equal(sends(n, OWNER).length, 0);
    const list = await (await fetch(`${E.W}/rec/candidates`, { headers: { authorization: `Bearer ${ADMIN}` } })).json();
    assert.equal(list.items.length, 2);
    n = E.calls.length;
    const res = await (await fetch(`${E.W}/rec/candidates`, { method: "POST", headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
      body: JSON.stringify({ decisions: [{ id: id(c.url), add: true, reason: "어린이 수업 일정이 날짜별로 올라옴" }, { id: id(d.url), add: false, reason: "이미 보는 사이트" }] }) })).json();
    assert.equal(res.added, 1); assert.equal(res.skipped, 1);
    const q = sends(n, OWNER);
    assert.equal(q.length, 1);
    assert.match(q[0].payload.text, /감시 목록에 추가 1곳/);
    assert.match(q[0].payload.text, /이미 보는 사이트/);
    const s = await admin("/admin/sources-extra");
    assert.ok(s.sources.find((x) => x.url === c.url));
    assert.ok(!s.sources.find((x) => x.url === d.url));
  });

  await step("주간 보고 → 소유자 DM", async () => {
    const n = E.calls.length;
    const r = await admin("/admin/report", {});
    assert.equal(r.ok, true);
    assert.match(sends(n, OWNER)[0].payload.text, /주간 보고/);
  });
} finally {
  E.stop();
}

// ---------------------------------------------------------------- B. 기본값(소유자 전용) 모드
E = await startEnv({ tgPort: 9992, wPort: 8802 });
try {
  const { admin, hook, msg, since } = E;
  await step("소유자 전용 모드: 승인된 지인이 있어도 대기열·발송은 소유자만", async () => {
    await hook("kids", msg(OWNER, "/start"));
    await hook("kids", msg(FRIEND, "/start"));
    await hook("kids", msg(OWNER, `/approve ${FRIEND}`));
    await hook("kids", msg(OWNER, "/quiet 0 0"));
    const r = await admin("/admin/enqueue", { events: [ev("o1", { urgency: "now", start_date: "2027-07-01" })] });
    assert.equal(r.skipped["owner-only"], 1);
    assert.equal(r.outbox, 1);
    const n = E.calls.length;
    await admin("/admin/dispatch", {});
    await admin("/admin/digest", { force: true });
    const to = since(n).filter((c) => c.method === "sendMessage").map((c) => String(c.payload.chat_id));
    assert.deepEqual([...new Set(to)], [OWNER]);
    const st = await admin("/admin/status");
    assert.equal(st.delivery_mode, "owner-only");
  });
} finally {
  E.stop();
}

if (failed()) { console.log("\n--- wrangler log (tail) ---\n" + E.log().slice(-3000)); process.exit(1); }
console.log("\n모든 파이프라인 검사 통과");

