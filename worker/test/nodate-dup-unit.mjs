// 2026-12-16 날짜 없는 기사형 알림이 이미 받은 같은 행사와 따로 가던 것(스톡쇼 예매 안내)
import assert from "node:assert";
import { sameAsSent } from "../src/pipeline.js";
const mk = () => ({ series: new Map(), urls: new Map(), dated: new Map(), groups: new Map(), places: new Map(), titled: new Map() });
const stock = { title: "National Western Stock Show 2027", title_ko: "2027 내셔널 웨스턴 스톡쇼", start_date: "2027-01-09", location: "National Western Center", url: "https://nationalwestern.com/" };
let s = mk(); sameAsSent(s, 1, "ai-discover", stock, "A");
assert.equal(sameAsSent(s, 1, "gnews", { title: "National Western Stock Show tickets on sale", title_ko: "내셔널 웨스턴 스톡쇼 예매 안내", url: "https://news.example/x" }, "B"), "same-event-no-date");
s = mk(); sameAsSent(s, 1, "ai-discover", stock, "A");
assert.equal(sameAsSent(s, 1, "gnews", { title: "Colorado State Parks free entry day", title_ko: "콜로라도 주립공원 무료 입장의 날", url: "https://news.example/y" }, "C"), null, "다른 행사는 보냄");
console.log("ok no-date dup");
