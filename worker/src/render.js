// 알림 본문과 버튼. 텔레그램 HTML 모드(제목 굵게). 원문 주소는 본문에 쓰지 않고 제목 링크로 연결한다.

const U = "미확인";
const SIGNUP = { fcfs: "선착순", lottery: "추첨", open: "상시 접수", none: "신청 불필요", unknown: null };
const REG = { upcoming: "접수 예정", open: "접수 중", closed: "접수 마감", soldout: "매진", waitlist: "대기자 접수", cancelled: "행사 취소", postponed: "연기" };
const WD = ["일", "월", "화", "수", "목", "금", "토"];

// 텔레그램 HTML 모드: 본문의 & < > 는 반드시 바꿔야 한다
export function esc(x) { return String(x ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
// 항목 하나가 아무리 길어도 한 통(4,096자)을 넘지 않게 자른다(HTML 태그 중간이 잘리면 발송 자체가 거부됨)
function cut(x, n) { const t = String(x ?? ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; }

// 2026-10-27 → 10월 27일(화). 올해가 아니면 연도를 붙인다
export function krDate(ymd, thisYear = new Date().getUTCFullYear()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || "");
  if (!m) return null;
  const wd = WD[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()];
  return `${+m[1] !== thisYear ? `${m[1]}년 ` : ""}${+m[2]}월 ${+m[3]}일(${wd})`;
}
function dateRange(d) {
  if (!d.start_date) return d.registration_opens || d.deadline ? "행사일 미정 · 접수 일정 아래 참고" : null;
  const r = d.end_date && d.end_date !== d.start_date ? `${krDate(d.start_date)} ~ ${krDate(d.end_date)}` : krDate(d.start_date);
  return d.date_uncertain ? `${r} (연도 추정 — 원문 확인)` : r;
}
function regLine(d) {
  return [d.registration_opens ? `접수 시작 ${krDate(d.registration_opens)}` : null, d.deadline ? `마감 ${krDate(d.deadline)}` : null,
    REG[d.registration_status] && !(d.registration_opens && d.registration_status === "upcoming") ? REG[d.registration_status] : null,
    d.signup === "fcfs" || d.signup === "lottery" ? null : SIGNUP[d.signup] || null].filter(Boolean).join(" · "); // 선착순·추첨은 특징 표시에 이미 나옴
}

// 비용: 원문에 무료라고 적힌 경우만 '무료'. 비용 정보가 없으면 '입장료 미확인'(신청 불필요와 무료를 구분)
export function isFree(cost) {
  const s = String(cost || "").trim();
  return /^(free|무료)\b|^무료/i.test(s) && !/\$\s*[1-9]|유료/.test(s);
}
export function costLine(d) {
  const s = String(d.cost_text || "").trim();
  if (!s || /^(unknown|미확인|tbd|별도 확인)$/i.test(s)) return "입장료 미확인";
  return s;
}
// 주소를 누르면 구글 지도에서 그 장소가 바로 열린다(장소 이름 + 도시 + 콜로라도로 검색)
export function mapUrl(d) {
  const q = [d.location, d.city && !String(d.location || "").toLowerCase().includes(String(d.city).toLowerCase()) ? d.city : null, "CO"].filter(Boolean).join(", ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

// 특징 표시(제목 아래 한 줄, 글자만 — 2026-12-10 GPT 검토 반영: 이모티콘 없이 차분하게)
export function badges(d, today = new Date().toISOString().slice(0, 10)) {
  const set = new Set(Array.isArray(d.highlights) ? d.highlights : []);
  set.delete("무료"); // '무료'는 원문 비용 정보로만 판단(신청 불필요·비용 미확인을 무료로 보이지 않게)
  if (d.signup === "fcfs") set.add("선착순");
  if (d.signup === "lottery") set.add("추첨");
  if (isFree(d.cost_text)) set.add("무료");
  if (d.registration_opens && d.registration_opens > today) set.add("접수 예정");
  if (d.deadline && d.deadline >= today && Date.parse(d.deadline) - Date.parse(today) <= 3 * 86400000) set.add("마감 임박");
  if (d.annual) set.add("연례 행사");
  const order = ["마감 임박", "선착순", "추첨", "접수 예정", "예약 필요", "허가 필요", "무료", "특별 체험", "연례 행사"];
  return order.filter((x) => set.has(x)).slice(0, 4).join(" · ");
}

// 한 건짜리 알림(2026-12-10 GPT 검토 반영). 첫 줄 = [상태] 제목(굵게, 누르면 공식 안내) →
// 지금 할 일(접수·마감 시점)이나 바뀐 점 → 특징 한 줄 → 왜 갈 만한지·설명 → 빈 줄 → 이름표 줄(일시·장소·비용·대상·신청·조건).
// 이모티콘은 쓰지 않는다. 없는 항목은 줄째로 뺀다. kind: now | season | digest | more. opts: {version, note}
export function renderEvent(d, opts = {}) {
  const note = opts.note || "";
  const timed = note.startsWith("⏰"); // 내부 표시(접수 시작·마감 당일 알림)
  const tag = d.registration_status === "cancelled" ? "[취소]" : timed ? (/마감/.test(note) ? "[마감 임박]" : "[접수 시작]") : opts.version > 1 ? "[변경]" : opts.kind === "season" ? "[예고]" : "[신규]";
  const title = esc(cut(d.title_ko || d.title, 120));
  const link = /^https?:\/\//.test(d.url || "") && d.url.length <= 2000 ? d.url : null;
  const lines = [`<b>${tag} ${link ? `<a href="${esc(link)}">${title}</a>` : title}</b>`];
  if (timed) lines.push(`<b>${esc(cut(note.slice(2).trim(), 200))}</b>`);
  else if (opts.version > 1 && note) lines.push(`바뀐 점: ${esc(cut(note, 300))}`);
  if (opts.kind === "season" && d.year_label) lines.push(esc(d.year_label));
  const b = badges(d);
  if (b) lines.push(b);
  if (d.special_reason) lines.push(esc(cut(d.special_reason, 160))); // 왜 특별한지 한 문장
  if (d.summary_ko) lines.push(esc(cut(d.summary_ko, 240)));
  lines.push("");
  // 같은 장소·같은 행사의 여러 날짜는 한 통에 모아 보여 준다(opts.dates)
  const when = opts.dates || [dateRange(d), d.time_text].filter(Boolean).join(" ");
  if (when) lines.push(`일시: ${esc(cut(when, 300))}`);
  const org = d.org && !String(d.location || "").includes(d.org) ? d.org : null;
  if (d.location) lines.push(`장소: <a href="${esc(mapUrl(d))}">${esc(cut(d.location, 140))}</a>${org ? ` · ${esc(cut(org, 60))}` : ""}`);
  else if (org) lines.push(`주최: ${esc(cut(org, 160))}`);
  lines.push(`비용: ${esc(cut(costLine(d), 120))}`);
  if (d.age_text) lines.push(`대상: ${esc(cut(d.age_text, 80))}`);
  const reg = regLine(d);
  if (reg) lines.push(`신청: ${esc(cut(reg, 200))}`);
  const cond = [d.eligibility, d.status_note].filter(Boolean).join(" · ");
  if (cond) lines.push(`조건: ${esc(cut(cond, 300))}`);
  while (lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}

// 요약은 목록이 아니라 짧은 개수 안내 한 통(버튼·주소 없음). 상세는 각각의 메시지 또는 /more
export function renderCount(botLabel, o) {
  const { total, sent, held } = o;
  const lines = [`<b>오늘 새로 찾은 ${esc(botLabel)} 소식 ${total}건</b>`];
  if (sent) lines.push(`중요한 ${sent}건을 따로 보냈습니다.`);
  if (held) lines.push(`나머지 ${held}건은 /more 를 보내면 중요한 순서로 5건씩 보여 드립니다.`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- 버튼
// [🔗 공식 안내](원문으로 바로 열림) / [✅ 확인] [🚫 관심없음]. '이런 종류 그만'은 관심없음을 누른 뒤에만 나타난다(버튼 배치를 단순하게).
export function actionRow(itemKey, st) {
  const ack = st.state === "ACKNOWLEDGED", mute = st.state === "MUTED";
  const row = [
    { text: ack ? "✅ 확인함" : "✅ 확인", callback_data: `${ack ? "unack" : "ack"}:${itemKey}` },
    { text: mute ? "🚫 관심없음 ✓" : "🚫 관심없음", callback_data: `${mute ? "unmute" : "mute"}:${itemKey}` },
  ];
  if (mute || st.tagMuted) row.push({ text: st.tagMuted ? "🔕 이런 종류 그만 ✓" : "🔕 이런 종류 그만", callback_data: `${st.tagMuted ? "untag" : "tag"}:${itemKey}` });
  return row;
}
// 버튼은 한 줄([✅][🚫])만. 공식 안내는 제목 링크로 연다. url 인자는 예전 호출과의 호환용(쓰지 않음)
export function keyboard(itemKey, st, url) { // eslint-disable-line no-unused-vars
  return { inline_keyboard: [actionRow(itemKey, st)] };
}

// 눌린 행사의 버튼 줄만 새 상태로 바꾸고, 공식 안내(주소) 버튼 줄은 그대로 둔다
export function rebuildKeyboard(markup, itemKey, st) {
  const rows = ((markup || {}).inline_keyboard || []).map((r) => r.slice());
  const idx = rows.findIndex((row) => row.some((b) => (b.callback_data || "").endsWith(`:${itemKey}`)));
  if (idx < 0) return { inline_keyboard: [...rows.filter((r) => r.some((b) => b.url)), actionRow(itemKey, st)] };
  rows[idx] = actionRow(itemKey, st);
  return { inline_keyboard: rows };
}

// ---------------------------------------------------------------- 글 안 회색 버튼(Rich Message, 2026-12-16 사용자 "미국 알람도 이걸로")
// 한국 알림(alert-collector)과 같은 모양: 본문 그대로 + 맨 아래 [좋아요][싫어요]. 누르면 반대 버튼이 사라지고 "의견이 전달됐어요".
// 본인 좋아요면 '일시:' 줄 끝에 [일정 추가](구글 캘린더 새 일정 화면). 싫어요 뒤에는 예전처럼 [이런 종류 그만]을 하나 더 둔다.
// 버튼 데이터는 예전과 같은 ack|mute|unack|unmute|tag|untag:<item_key>.
export const RICH_CAL = "⁣CAL⁣";
export function richBody(text) {
  const lines = String(text || "").split("\n");
  let marked = false;
  for (let i = 1; i < lines.length && !marked; i++) if (/^일시:/.test(lines[i])) { lines[i] += RICH_CAL; marked = true; }
  const paras = lines.join("\n").split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  return paras.map((x) => `<p>${x.replace(/\n/g, "<br>")}</p>`).join("") + (marked ? "" : `<p>${RICH_CAL}</p>`);
}
const q = (x) => String(x ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function richAct(itemKey, st) {
  const S = "　", cb = (t, a) => `<tg-button type="callback_data" data="${q(`${a}:${itemKey}`)}">${q(t)}</tg-button>`;
  const s = (st && st.state) || "NONE";
  if (s === "ACKNOWLEDGED") return cb(" ✓ 좋아요" + S, "unack") + "  의견이 전달됐어요";
  if (s === "MUTED") return cb(" ✓ 싫어요" + S, "unmute") + "  의견이 전달됐어요" + S + cb(st.tagMuted ? " ✓ 이런 종류 그만" + S : S + "이런 종류 그만" + S, st.tagMuted ? "untag" : "tag");
  return cb(S + "좋아요" + S, "ack") + S + cb(S + "싫어요" + S, "mute");
}
export function richFull(body, itemKey, st, calUrl) {
  const cal = calUrl && st && st.state === "ACKNOWLEDGED" ? `  <tg-button type="url" url="${q(calUrl)}">일정 추가</tg-button>` : "";
  return body.split(`<p>${RICH_CAL}</p>`).join(cal ? `<p>${cal.trim()}</p>` : "").split(RICH_CAL).join(cal) + `<p>${richAct(itemKey, st)}</p>`;
}
// 구글 캘린더 새 일정 화면. 날짜가 없으면 null.
// 2026-12-19 사용자 "Q1(시각까지 넣어 줘)": 하루짜리이고 시각 글이 한 구간으로 확실히 읽히면 행사 현지 시각(event_tz, 없으면 덴버)을
// UTC(Z)로 바꿔 넣는다 → 누른 사람 폰 시간대로 맞게 보인다(한국 알림과 같은 방식, ctz 무시하는 안드로이드 앱 대비).
// 여러 날 행사·시각이 여러 개("또는", "평일 …, 주말 …")·"미확인" 등은 예전처럼 종일, 시각 글은 메모에.
const TIME_TZ = "America/Denver";
function tzOk(tz) { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } }
function tzOffsetMs(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - ms;
}
// 현지 y-m-d 0시 + min분 → UTC ms (서머타임 경계도 두 번 맞춤)
export function zonedMs(ymd, min, tz) {
  const [y, mo, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, 0, min);
  let ms = guess - tzOffsetMs(guess, tz);
  ms = guess - tzOffsetMs(ms, tz);
  return ms;
}
// 시각 글 → { s, e }(그날 0시부터 분, e 는 없으면 null). 확실하지 않으면 null.
export function parseTimeRange(t) {
  let x = String(t || "").trim();
  if (!x) return null;
  x = x.replace(/\s*[(（][^()（）]*[)）]\s*$/, "").trim();          // 끝 괄호 하나(도어·세션 설명)는 버림
  x = x.replace(/\b([ap])\.\s?m\.?/gi, "$1m").replace(/\bnoon\b/gi, "12:00 pm").replace(/\bmidnight\b/gi, "12:00 am");
  const KO = "(오전|오후|아침|낮|저녁|밤)?";
  const tok = `${KO}\\s*(\\d{1,2})(?::(\\d{2})|\\s*시\\s*반|\\s*시(?:\\s*(\\d{1,2})\\s*분)?)?\\s*(am|pm)?`;
  const m = new RegExp(`^${tok}(?:\\s*(?:[-–—~～]|to)\\s*${tok})?$`, "i").exec(x);
  if (!m) return null;
  const one = (ko, h, mm, km, ap, raw) => {
    if (h == null) return null;
    let hh = +h, mi = mm != null ? +mm : km != null ? +km : /시\s*반/.test(raw || "") ? 30 : 0;
    if (hh > 24 || mi > 59) return null;
    return { hh, mi, ko: ko || null, ap: ap ? ap.toLowerCase() : null, colon: mm != null, si: /시/.test(raw || "") };
  };
  const raw1 = x.split(/\s*(?:[-–—~～]|to)\s*/i)[0];
  const a = one(m[1], m[2], m[3], m[4], m[5], raw1);
  const b = m[7] != null ? one(m[6], m[7], m[8], m[9], m[10], x.slice(raw1.length)) : null;
  const to24 = (v, ko, ap) => {
    let h = v.hh;
    if (ap) { if (h > 12) return null; h = ap === "pm" ? (h % 12) + 12 : h % 12; }
    else if (ko) { if (ko === "오전" || ko === "아침") h = h === 12 ? 0 : h; else if (ko === "낮") h = h < 6 ? h + 12 : h; else h = h < 12 ? h + 12 : h; }
    else if (!v.colon && !v.si) return null;                          // "10" 처럼 오전·오후 모를 맨숫자
    else if (v.si && h <= 12) return null;                            // "10시" 오전·오후 없음
    return h * 60 + v.mi;
  };
  if (!b) { const s = to24(a, a.ko, a.ap); return s == null ? null : { s, e: null }; }
  // 오전·오후 표시는 앞뒤로 물려받는다: 한국어는 앞 → 뒤, 영어 am/pm 은 뒤 → 앞
  let s = to24(a, a.ko, a.ap || (!a.ko ? b.ap : null));
  let e = to24(b, b.ko || (!b.ap ? a.ko : null), b.ap || (!b.ko && !a.ko ? a.ap : null));
  if (s == null || e == null) return null;
  if (!a.ap && !a.ko && b.ap === "pm" && s > e) s -= 12 * 60;        // "11–1 pm" → 11am
  if (e <= s && !b.ap && !b.ko && s < 12 * 60 && e + 720 > s) e += 720;   // "오전 11시–1시" → 오후 1시
  if (e <= s) e += 24 * 60;                                          // 밤을 넘기는 행사
  if (e - s > 16 * 60 || s < 0) return null;
  return { s, e };
}
export function gcalUrl(d) {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d.start_date || "")) return null;
  const ymd = (s) => s.slice(0, 10).replace(/-/g, "");
  const sd = d.start_date.slice(0, 10);
  const endD = new Date(Date.parse((d.end_date && d.end_date >= d.start_date ? d.end_date : d.start_date).slice(0, 10) + "T00:00:00Z") + 86400000).toISOString();
  const tz = d.event_tz && tzOk(d.event_tz) ? d.event_tz : TIME_TZ;
  const oneDay = !d.end_date || d.end_date.slice(0, 10) === sd;
  const tr = oneDay ? parseTimeRange(d.time_text) : null;
  let dates = `${ymd(sd)}/${ymd(endD)}`;
  if (tr) {
    const z = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const s = zonedMs(sd, tr.s, tz), e = tr.e != null ? zonedMs(sd, tr.e, tz) : s + 2 * 3600000;
    dates = `${z(s)}/${z(e)}`;
  }
  const u = new URL("https://calendar.google.com/calendar/render");
  u.searchParams.set("action", "TEMPLATE");
  u.searchParams.set("text", d.title_ko || d.title || "일정");
  u.searchParams.set("dates", dates);
  if (d.location) u.searchParams.set("location", [d.location, d.city].filter(Boolean).join(", "));
  u.searchParams.set("details", [d.time_text ? `시각(현지): ${d.time_text}${tr && tr.e == null ? " · 끝 시각 미정이라 2시간으로 넣음" : ""}` : "", d.url].filter(Boolean).join("\n"));
  u.searchParams.set("ctz", tz);
  return u.toString();
}

// ---------------------------------------------------------------- 묶음 알림(2026-12-16 샘플, 사용자 "샘플로 만들어서 보여봐")
// 많은 날만 묶기 안: 한 메시지에 날짜순, 행사당 3줄(번호+제목 / 날짜·시간·장소 / 비용·대상·신청). 버튼은 한국과 같은 네모 [행사 고르기] → 펼침.
// Codex 자문(디자인자문/2026-12-16_132521.md) 1안 + 머리줄에 무료 건수.
export function bundleShort(d) { return cut(String(d.title_ko || d.title || "행사").replace(/\s+/g, " ").trim(), 14); }
export function renderBundle(list, label) {
  const free = list.filter((d) => isFree(d.cost_text)).length;
  const lines = [`<b>콜로라도 ${esc(label)} 행사 ${list.length}건</b>${free ? ` · 무료 ${free}건` : ""}`];
  list.forEach((d, i) => {
    const title = esc(cut(d.title_ko || d.title, 80));
    const link = /^https?:\/\//.test(d.url || "") && d.url.length <= 2000 ? d.url : null;
    lines.push("", `<b>${i + 1}. ${link ? `<a href="${esc(link)}">${title}</a>` : title}</b>`);
    const when = [dateRange(d), d.time_text ? cut(d.time_text, 40) : null].filter(Boolean).join(" ");
    const place = d.location ? `<a href="${esc(mapUrl(d))}">${esc(cut(d.location, 40))}</a>` : "";
    const l2 = [when ? esc(when) : "", place].filter(Boolean).join(" · ");
    if (l2) lines.push(l2);
    const reg = regLine(d);
    const opens = d.registration_opens && d.registration_opens > new Date().toISOString().slice(0, 10);
    const l3 = [esc(cut(costLine(d), 40)), d.age_text ? esc(cut(d.age_text, 30)) : "", reg ? (opens ? `<b>${esc(cut(reg, 60))}</b>` : esc(cut(reg, 60))) : ""].filter(Boolean).join(" · ");
    if (l3) lines.push(l3);
  });
  lines.push("", "행사명을 누르면 공식 안내, 장소를 누르면 지도가 열립니다.");
  return lines.join("\n");
}
export function bundleCollapsed() { return { inline_keyboard: [[{ text: "행사 고르기", callback_data: "bopen:0" }]] }; }
// states[i] = "ACKNOWLEDGED" | "MUTED" | null
export function bundleExpanded(info, states) {
  const rows = (info.items || []).map((it, i) => {
    const s = states[i];
    return [{ text: `${s === "ACKNOWLEDGED" ? "✓ " : ""}${i + 1} 좋아요 · ${it.short}`, callback_data: `bk:${i}` },
      { text: s === "MUTED" ? "✓ 싫어요" : "싫어요", callback_data: `bm:${i}` }];
  });
  rows.push([{ text: "접기", callback_data: "bclose:0" }]);
  return { inline_keyboard: rows };
}
