// 2026-12-16 글 안 회색 버튼: 본문 + [좋아요][싫어요], 소유자 좋아요면 일시 줄 끝에 일정 추가, 싫어요 뒤 [이런 종류 그만]. 실패하면 예전 버튼
import assert from "node:assert/strict";
import { richBody, richFull, gcalUrl, renderEvent, keyboard } from "../src/render.js";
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
