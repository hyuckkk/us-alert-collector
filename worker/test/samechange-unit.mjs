// 2026-12-16 같은 변경 문구 재발송 막기(웨스턴 원더랜드 "시작일 12-08 → 12-11" 4번, 롱몬트 "⏰ 내일 신청 마감" 3일 연속)
import assert from "node:assert";
import { resendGate, noteKey } from "../src/pipeline.js";
const L = new Map();
const old = new Date(Date.now() - 5 * 86400000).toISOString();
L.set("1|e1", { v: 10, at: old, notes: [noteKey("시작일 2026-12-08 → 2026-12-11, 장소 Various")] });
assert.equal(resendGate(L, "1", "e1", 11, "시작일 2026-12-08 → 2026-12-11, 장소 Various"), "same-change-sent");
assert.equal(resendGate(L, "1", "e1", 12, "시작일 2026-12-11 → 2026-12-12"), null, "다른 변경은 보냄");
L.set("1|e2", { v: 3, at: old, notes: [noteKey("⏰ 내일 신청 마감")] });
assert.equal(resendGate(L, "1", "e2", 4, "⏰ 내일 신청 마감"), "same-change-sent");
L.set("1|e3", { v: 1, at: old });
assert.equal(resendGate(L, "1", "e3", 2, "비용 $5 → 무료"), null, "기록 없으면 예전대로");
assert.equal(resendGate(new Map(), "1", "e4", 1, ""), null);
console.log("ok same change");
