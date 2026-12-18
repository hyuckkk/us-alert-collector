// 2026-12-16 글 안 회색 버튼: 본문 + [좋아요][싫어요], 소유자 좋아요면 일시 줄 끝에 일정 추가, 싫어요 뒤 [이런 종류 그만]. 실패하면 예전 버튼
import assert from "node:assert/strict";
import { richBody, richFull, gcalUrl, renderEvent, keyboard, parseTimeRange } from "../src/render.js";
import { sendHtml } from "../src/common.js";
const ev = { title_ko: "덴버 로데오", start_date: "2027-01-16", end_date: "2027-01-17", location: "National Western Complex", city: "Denver", cost_text: "무료", url: "https://a.b/c" };
const text = renderEvent(ev, { kind: "now" });
const body = richBody(text);
let h = richFull(body, "life:k1", { state: "NONE" }, gcalUrl(ev));
assert.ok(h.includes('data="ack:life:k1"') && h.includes('data="mute:life:k1"') && !h.includes("일정 추가") && !h.includes("⁣"));
h = richFull(body, "life:k1", { state: "ACKNOWLEDGED" }, gcalUrl(ev));
assert.match(h, /일시: [^<]*  <tg-button type="url"[^>]*>일정 추가/);
assert.ok(h.includes('data="unack:life:k1"') && h.includes("의견이 전달됐어요") && !h.includes("싫어요"));
assert.ok(!richFull(body, "life:k1", { state: "ACKNOWLEDGED" }, null).includes("일정 추가"));
h = richFull(body, "life:k1", { state: "MUTED", tagMuted: false }, null);
assert.ok(h.includes('data="unmute:life:k1"') && h.includes('data="tag:life:k1"'));
assert.ok(richFull(body, "life:k1", { state: "MUTED", tagMuted: true }, null).includes('data="untag:life:k1"'));
assert.equal(new URL(gcalUrl(ev)).searchParams.get("dates"), "20270116/20270118");
assert.equal(gcalUrl({ title: "x" }), null);
// 12-19 하루짜리+시각이 확실하면 현지 시각을 UTC 로(서머타임 반영), 아니면 종일
const dt = (e) => new URL(gcalUrl(e)).searchParams.get("dates");
assert.equal(dt({ title: "a", start_date: "2027-07-04", time_text: "7:30 PM" }), "20270705T013000Z/20270705T033000Z");
assert.equal(dt({ title: "b", start_date: "2027-01-16", time_text: "오전 10시–낮 12시" }), "20270116T170000Z/20270116T190000Z");
assert.equal(dt({ title: "c", start_date: "2027-01-16", time_text: "09:15-09:45 또는 10:15-10:45" }), "20270116/20270117");
assert.equal(dt({ title: "d", start_date: "2027-01-16", end_date: "2027-01-17", time_text: "10:00" }), "20270116/20270118");
assert.equal(dt({ title: "e", start_date: "2027-03-14", time_text: "10:00", event_tz: "America/Chicago" }), "20270314T150000Z/20270314T170000Z");
const hm = (t) => { const r = parseTimeRange(t); return r && [r.s, r.e]; };
assert.deepEqual(hm("5-10 p.m."), [1020, 1320]);
assert.deepEqual(hm("8:00 PM (doors 7:00 PM)"), [1200, null]);
assert.deepEqual(hm("오전 10시 15분–10시 45분"), [615, 645]);
assert.deepEqual(hm("11-1 pm"), [660, 780]);
for (const t of ["10", "10시", "시간 미확인", "15:00 이후", "평일 18:00-21:00, 주말 10:00-13:00", "일반 등록 오전 7시"]) assert.equal(parseTimeRange(t), null, t);
// sendHtml: 켜져 있으면 sendRichMessage, 기록 남김 / 실패하면 예전 sendMessage / 꺼져 있으면 예전 그대로
const calls = []; let richOk = true; const kv = {};
globalThis.fetch = async (url, o) => { const m = String(url).split("/").pop(); const b = JSON.parse(o.body); calls.push({ m, b });
  if (m === "sendRichMessage" && !richOk) return new Response(JSON.stringify({ ok: false, description: "bad" }));
  return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } })); };
const DB = { prepare: (sql) => ({ bind: (...a) => ({ run: async () => { if (/INSERT INTO kv/.test(sql)) kv[a[0]] = a[1]; return { meta: { changes: 1 } }; }, first: async () => null }) }) };
const env = { RICH_ON: "1", OWNER_CHAT_ID: "1", BOT_TOKEN_LIFE: "t", DB };
const pl = { chat_id: "1", text, reply_markup: keyboard("life:k1", { state: "NONE" }), _ev: ev };
let r = await sendHtml(env, "life", pl);
assert.ok(r.ok && calls[0].m === "sendRichMessage" && !("_ev" in calls[0].b) && JSON.parse(kv["rich:1:77"]).cal.includes("calendar.google.com"));
await sendHtml(env, "life", { ...pl, chat_id: "2" });
assert.ok(JSON.parse(kv["rich:2:77"]).cal.includes("calendar.google.com"));   // 12-16부터 지인도 일정 추가
calls.length = 0; richOk = false; await sendHtml(env, "life", pl);
assert.deepEqual(calls.map((c) => c.m), ["sendRichMessage", "sendMessage"]); assert.ok(calls[1].b.reply_markup && !("_ev" in calls[1].b));
calls.length = 0; await sendHtml({ ...env, RICH_ON: "0" }, "life", pl);
assert.deepEqual(calls.map((c) => c.m), ["sendMessage"]);
console.log("ok rich unit");
