import { tg, claimNotice, isOwner, kvGet, kvSet } from "./common.js";

// Read-only public school/club sports calendar. Do NOT export people, chat ids, or admin data.
const ZONE = "America/Denver";
const SPORTS = /\b(beach volleyball|field hockey|water polo|cross.country|track\s*(?:&|and)\s*field|indoor track|hockey|soccer|football|baseball|basketball|volleyball|softball|tennis|wrestling|lacrosse|rugby|gymnastics|swimming|diving|futsal|badminton|skiing|ski|golf|rifle|fencing|boxing|rodeo|bull riding|ultimate|cheer\w*|pom pon|spirit|triathlon|rowing|bowling|archery|equestrian|figure skating|speed skating|curling|mma|mixed martial arts|jiu.?jitsu|bjj|grappling|judo|taekwondo|karate|kickboxing|muay thai|sambo|sumo|wushu|kung fu|track)\b|농구|배구|야구|축구|아이스하키|하키|풋볼|미식축구|레슬링|테니스|수영|체조|육상|스키|골프|사격|펜싱|복싱|로데오|라크로스|주짓수|유도|태권도|가라테|킥복싱|우슈/i;
const VS = /\b(?:vs\.?|v\.|versus|against)\b|(?:\s+@\s+)|\s+대\s+|대항전/i;
const ATHLETIC_SOURCE = /athlet|sport.?club|club.?sports|soccer|hockey|high.?school.?sport|school.?athlet|varsity|^cu-.*club/i;
const UNIVERSITY = /cu-|boulder|university.of.denver|du-athlet|csu-|colorado.state|mines-|air.force|afa-|university|college|sport.?club/i;
const GRADE = {
  "elementary": /elementary|초등|grade.?school|little.league|u[6-9]\b/i,
  "middle": /middle.?school|junior.?high|중학/i,
  "high": /high.?school|prep.?school|고등|varsity|jv\b/i
};
const SCHOOL_LABEL = { elementary: "초등", middle: "중등", high: "고등", university: "대학", minor: "프로 2군", pro: "프로 1군", event: "축제·로데오", combat: "아마추어 대회", unknown: "학교급 미확인" };
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const CORS = { "X-Robots-Tag": "noindex, nofollow, noarchive", "Cache-Control": "private, max-age=300", "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" };
function monthShift(m, by) {
  const [y, n] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, n - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}
function denverToday() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (type) => parts.find((x) => x.type === type).value;
  return get("year") + "-" + get("month") + "-" + get("day");
}
function schoolGrade(event, source) {
  const hint = [event.school_level, event.grade_level, event.school_type, event.org, source, event.title].filter(Boolean).join(" ");
  if (/^(elementary|middle|high|university)$/.test(String(event.school_level || ""))) return event.school_level;
  for (const [level, re] of Object.entries(GRADE)) if (re.test(hint)) return level;
  if (UNIVERSITY.test(hint)) return "university";
  return "unknown";
}
function sportName(e) {
  const tags = Array.isArray(e.tags) ? e.tags.join(" ") : "";
  const hint = [e.title, e.title_ko, tags].filter(Boolean).join(" ");
  const m = hint.match(SPORTS);
  const word = m ? m[0].toLowerCase().replace(/[\s.-]+/g, " ") : "";
  const names = {
    hockey: "아이스하키", soccer: "축구", football: "미식축구", baseball: "야구",
    basketball: "농구", volleyball: "배구", softball: "소프트볼",
    tennis: "테니스", wrestling: "레슬링", lacrosse: "라크로스",
    rugby: "럭비", gymnastics: "체조", swimming: "수영",
    "water polo": "수구", "field hockey": "필드하키",
    "cross country": "크로스컨트리", "track and field": "육상",
    futsal: "풋살", badminton: "배드민턴", "beach volleyball": "비치발리볼", diving: "다이빙",
    skiing: "스키", ski: "스키", golf: "골프", rifle: "사격", fencing: "펜싱", boxing: "복싱", rodeo: "로데오", "bull riding": "로데오",
    ultimate: "얼티밋", "pom pon": "치어리딩", spirit: "치어리딩", triathlon: "철인3종", rowing: "조정", bowling: "볼링",
    archery: "양궁", equestrian: "승마", "figure skating": "피겨스케이팅", "speed skating": "스피드스케이팅", curling: "컬링",
    "track & field": "육상", "track and field": "육상", "indoor track": "육상", track: "육상",
    mma: "MMA", "mixed martial arts": "MMA", "jiu jitsu": "주짓수", jiujitsu: "주짓수", bjj: "주짓수", grappling: "주짓수", judo: "유도",
    taekwondo: "태권도", karate: "가라테", kickboxing: "킥복싱", "muay thai": "킥복싱", sambo: "삼보", sumo: "스모", wushu: "우슈", "kung fu": "우슈"
  };
  if (/^cheer/.test(word)) return "치어리딩";
  if (!m && /^(unlabeled|other|tbd)?$/i.test(String(e.raw_sport || "").trim())) return "종목 미확인";
  return names[word] || names[word.replace(/\s*&\s*/, " & ")] || (m ? m[0] : (e.raw_sport || "종목 미확인"));
}
function costClass(raw) {
  const s = String(raw || "").trim();
  if (!s || /별도 확인|미정|not (?:listed|available)|unknown|tbd/i.test(s)) return "unknown";
  if (/(^|[\s,(])(?:free|complimentary|no (?:admission|charge|fee)|무료)(?=[\s.,)]|$)/i.test(s) || /(^|\s)\$0(?:\.00)?(\s|$)/.test(s)) {
    if (!/(유료|paid|admission\s*\$\d+|\$[1-9]\d*)/i.test(s)) return "free";
  }
  if (/(유료|admission\s*\$[1-9]|\$\s*[1-9]\d*|ticket.{0,15}\$[1-9]|paid admission)/i.test(s)) return "paid";
  return "unknown";
}
function matchup(e) {
  const title = String(e.title || e.title_ko || "");
  const m = title.match(/^(.*?)\s+(?:vs\.?|v\.|versus|against)\s+(.*)$/i);
  if (m) return { home: m[1].trim(), away: m[2].trim() };
  const a = title.match(/^(.*?)\s+@\s+(.*?)$/i);
  if (a) return { home: a[2].trim(), away: a[1].trim() };
  return { home: e.home_team || "", away: e.away_team || "" };
}
export function isCalendarMatch(e, sourceOverride = "") {
  const src = String(sourceOverride || e.source_id || "");
  const title = [e.title, e.title_ko].filter(Boolean).join(" ");
  const tags = Array.isArray(e.tags) ? e.tags.join(" ") : "";
  const school = schoolGrade(e, src);
  return !!(e.start_date && /^\d{4}-\d{2}-\d{2}$/.test(e.start_date)
    && (ATHLETIC_SOURCE.test(src) || e.category === "sports" || e.event_type === "match" || school !== "unknown")
    && (SPORTS.test(title + " " + tags) || ATHLETIC_SOURCE.test(src))
    && (VS.test(title) || e.home_team && e.away_team || /(?:match|game|대항|경기)/i.test(title) && ATHLETIC_SOURCE.test(src)));
}
export function isRoutineSportsMatch(e) {
  if (!isCalendarMatch(e)) return false;
  const title = [e.title, e.title_ko].filter(Boolean).join(" ");
  // Specials still require an independent documented non-routine benefit. Most ordinary fixtures stay in calendar.
  const special = /championship|finals?\b|state.?tournament|district.?tournament|special.?access|open.?house|결승|전국대회|특별개방/i;
  return !special.test(title) && !e.sports_special_verified;
}
function rowAsCalendar(e, r) {
  const match = matchup(e);
  const src = r.source_id || e.source_id || "";
  return {
    id: r.event_key,
    date: e.start_date,
    end_date: e.end_date || e.start_date,
    grade: schoolGrade(e, src),
    sport: sportName(e),
    title: e.title || e.title_ko || "경기",
    home: match.home || "",
    away: match.away || "",
    time: e.time_text || "시간 미확인",
    location: e.location || "장소 미확인",
    city: e.city || "",
    cost: e.cost_text || "입장료 미확인",
    price: costClass(e.cost_text),
    url: /^https:\/\//.test(String(r.url || "")) ? r.url : "",
    org: e.org || "",
    source: src,
    verification: e.verified === false || e.year_basis === "assumed" ? "추가 확인 필요" : "수집된 공식 정보",
    special: !!e.sports_special_verified
  };
}
export const VENUES_URL = "https://raw.githubusercontent.com/hyuckkk/us-alert-collector/main/sports-feed/venues.json";
export const FAR_URL = "https://raw.githubusercontent.com/hyuckkk/us-alert-collector/main/sports-feed/far.json";
// 집에서 직선 105km(북쪽 Fort Collins 약 1시간, 남쪽 공군사관학교 1시간 22분까지) 밖 경기장 목록. 집 위치는 공개 저장소에 두지 않고 맥북이 계산해 장소 이름만 올린다.
async function farVenues(env, fetcher = fetch) {
  try { const r = await fetcher(env.FAR_URL || FAR_URL, { cf: { cacheTtl: 900, cacheEverything: true } }); if (!r.ok) return new Set(); const d = await r.json(); return new Set(Array.isArray(d.far) ? d.far : []); } catch { return new Set(); }
}
export const venueKey = (loc, city) => `${loc || ""}|${city || ""}`.trim().toLowerCase().replace(/\s+/g, " ");
async function venues(env, fetcher = fetch) {
  try { const r = await fetcher(env.VENUES_URL || VENUES_URL, { cf: { cacheTtl: 900, cacheEverything: true } }); return r.ok ? await r.json() : {}; } catch { return {}; }
}
// ---- 개인 링크(사람별 출입 번호). 텔레그램 봇 수신자(활성)와 소유자만 열린다.
const NOINDEX = { "X-Robots-Tag": "noindex, nofollow, noarchive" };
const TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;
function newToken() { const b = new Uint8Array(18); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
export async function sportsToken(env, chatId) {
  const id = String(chatId);
  let t = await kvGet(env, "sports-token-by:" + id);
  if (!t) { t = newToken(); await kvSet(env, "sports-token:" + t, id); await kvSet(env, "sports-token-by:" + id, t); }
  return t;
}
export async function sportsLink(env, origin, chatId) { return `${origin}/sports?k=${await sportsToken(env, chatId)}`; }
export async function sportsRevoke(env, chatId) {
  const id = String(chatId || ""), t = await kvGet(env, "sports-token-by:" + id);
  if (t) await env.DB.prepare("DELETE FROM kv WHERE k = ? OR k = ?").bind("sports-token:" + t, "sports-token-by:" + id).run();
  return { ok: true, revoked: !!t };
}
export async function sportsAccess(env, url) {
  const k = url.searchParams.get("k") || "";
  if (!TOKEN_RE.test(k)) return null;
  const id = await kvGet(env, "sports-token:" + k);
  if (!id) return null;
  if (isOwner(env, id)) return id;
  const r = await env.DB.prepare("SELECT 1 FROM recipients WHERE chat_id = ? AND status = 'active' LIMIT 1").bind(id).first();
  return r ? id : null;
}
async function logVisit(env, id) {
  try { const key = "sports-visits:" + pacificDate(); const v = JSON.parse((await kvGet(env, key)) || "{}"); v[id] = (v[id] | 0) + 1; await kvSet(env, key, v); } catch {}
}
export function sportsDenied() {
  const html = '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>경기 달력</title><style>body{font-family:system-ui,sans-serif;background:#f4f6fa;color:#172234;margin:0;padding:40px 18px}.b{max-width:440px;margin:auto;background:#fff;border-radius:16px;padding:24px;border:1px solid #dce4ef}</style></head><body><div class="b"><h2>개인 링크로 열어 주세요</h2><p>이 경기 달력은 가족 텔레그램 봇 사용자만 볼 수 있습니다. 봇에서 <b>/sports</b> 를 보내면 본인 전용 링크가 옵니다. 그 링크는 즐겨찾기해 두셔도 됩니다.</p></div></body></html>';
  return new Response(html, { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...NOINDEX } });
}
// 맥 좌표 스크립트용: 장소 이름만(날짜·팀 없음)
export async function sportsVenues(env) {
  const now = denverToday().slice(0, 7), seen = {};
  for (const m of [now, monthShift(now, 2)]) {
    const d = await (await sportsEvents(env, new URL("https://x/sports/events?month=" + m))).json();
    for (const e of d.events || []) if (e.location && !/미확인/.test(e.location)) seen[e.location + "|" + (e.city || "")] = { location: e.location, city: e.city || "" };
  }
  return new Response(JSON.stringify({ ok: true, venues: Object.values(seen) }), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...NOINDEX } });
}
export const SCHOOL_FEED_URL = "https://raw.githubusercontent.com/hyuckkk/us-alert-collector/main/sports-feed/games.json";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const s = (v, n = 200) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
export async function schoolFeed(env, fetcher = fetch) {
  try {
    const r = await fetcher(env.SCHOOL_FEED_URL || SCHOOL_FEED_URL, { cf: { cacheTtl: 900, cacheEverything: true } });
    if (!r.ok) return { games: [], error: `HTTP ${r.status}` };
    const d = await r.json();
    const games = (Array.isArray(d.games) ? d.games : []).filter((g) => g && DATE_RE.test(String(g.date)) && g.home && g.away).slice(0, 8000);
    return { games, updated: d.updated || null, replaces: Array.isArray(d.replaces) ? d.replaces.map(String) : [] };
  } catch (e) {
    return { games: [], error: String(e && e.message || e).slice(0, 120) };
  }
}
// 대회형 종목: 여러 학교가 한 대회에 같이 나온다 → 제목은 대회 이름, 같은 날·같은 대회는 한 줄로 합친다.
const MEET = /^(육상|크로스컨트리|스키|골프)/;
function trackKind(raw, level, date) {
  // 실내/실외가 원문에 있으면 그대로. 없으면 대학은 NCAA 실내 시즌(12월~3월 중순), 고교 육상은 봄 실외(CHSAA)로 본다.
  if (/indoor/i.test(raw)) return "육상(실내)";
  if (/outdoor/i.test(raw)) return "육상(실외)";
  const m = Number(date.slice(5, 7)), d = Number(date.slice(8, 10));
  return level === "university" && (m === 12 || m <= 2 || (m === 3 && d < 15)) ? "육상(실내)" : "육상(실외)";
}
export function feedAsCalendar(g) {
  let level = /^(elementary|middle|high|university|minor|pro|event|combat)$/.test(g.level) ? g.level : "high";
  const team = s(g.team_level, 60);
  // 프로 로데오(PRCA·PBR)는 축제가 아니라 프로 1군 경기다.
  if (level === "event" && /프로|PRCA|PBR/i.test(team)) level = "pro";
  const sportRaw = s(g.sport, 60);
  const e = { title: sportRaw, tags: [], raw_sport: sportRaw };
  const home = s(g.home, 80), away = s(g.away, 80);
  const url = /^https:\/\//.test(String(g.url || "")) ? s(g.url, 500) : "";
  return {
    id: (s(g.source, 20) || "gofan") + ":" + [g.date, home, away, sportRaw, team].join("|").toLowerCase().replace(/\s+/g, "-").slice(0, 180),
    date: g.date,
    end_date: DATE_RE.test(String(g.end_date || "")) ? g.end_date : g.date,
    grade: level,
    ...(() => {
      let sport = sportName(e);
      // 격투기 대회·이벤트(맥북 combat 출처): 'vs' 없이 대회 이름 한 줄. 같은 날·같은 대회는 한 줄로 합친다.
      if (g.event_name) { const meet = s(g.event_name, 120); return { sport, title: `🏟️ ${meet} · ${sport}`, meet }; }
      if (sport === "육상") sport = trackKind(sportRaw + " " + team, level, String(g.date));
      if (!MEET.test(sport)) return { sport, title: `${home} vs ${away}${sportRaw ? " · " + sportRaw : ""}${team ? " " + team : ""}`, meet: "" };
      const generic = !away || /^(대회|day \w+|tbd.*)$/i.test(away) || /high school|middle school|^stem/i.test(away) && g.source === "arbiter";
      const place = g.source === "arbiter" ? home : (s(g.location, 120) || home);
      const meet = generic ? `${place} ${sport} 대회${/^day/i.test(away) ? " (" + away.replace(/day one/i, "1일차").replace(/day two/i, "2일차").replace(/day three/i, "3일차") + ")" : ""}` : away;
      return { sport, title: `🏟️ ${meet} · ${sport}`, meet };
    })(),
    home, away,
    ages: s(g.ages, 120),
    entry_age: s(g.entry_age, 120),
    timetable: /^https:\/\//.test(String(g.timetable || "")) ? s(g.timetable, 500) : "",
    time: s(g.time, 40) || "시간 미확인",
    location: s(g.location) || s(g.school) || "장소 미확인",
    city: s(g.city, 60),
    cost: s(g.cost, 80) || "입장료 미확인",
    price: costClass(g.cost),
    url,
    org: s(g.school, 120),
    source: s(g.source, 30) || "gofan",
    verification: ({ gofan: "GoFan 학교 페이지", "school-calendar": "학교 공식 달력", csal: "CSAL 가톨릭 학교 리그 일정", espn: "ESPN 공식 일정(프로 1군)", team: "구단 공식 일정", arbiter: "ArbiterLive 학교 공식 일정", sidearm: "대학 공식 체육 달력", smoothcomp: "Smoothcomp 대회 등록 페이지", ibjjf: "IBJJF 공식 대회 달력", usaw: "USA Wrestling 공식 대회 목록", usafencing: "USA Fencing 공식 대회 목록", combat: "주최·경기장 공식 일정(맥북 확인)" })[g.source] || "학교 공식 일정",
    special: false
  };
}
export async function sportsEvents(env, url) {
  const now = denverToday();
  const start = url.searchParams.get("month") || now.slice(0, 7);
  if (!MONTH_RE.test(start) || Number(start.slice(0, 4)) < 2026 || Number(start.slice(0, 4)) > 2030) {
    return new Response(JSON.stringify({ ok: false, error: "month must be YYYY-MM (2026–2030)" }), { status: 400, headers: CORS });
  }
  const end = monthShift(start, 2) + "-01";
  const rows = (await env.DB.prepare(
    "SELECT event_key, data, source_id, url, start_date, last_changed FROM events WHERE start_date >= ? AND start_date < ? ORDER BY start_date, event_key LIMIT 3500"
  ).bind(start + "-01", end).all()).results || [];
  // 학교·대학 전 종목은 맥북이 공식 달력(ArbiterLive·대학 ICS)에서 직접 받아 feed 에 넣는다 → 같은 출처의 DB 행은 건너뛴다.
  const feed = await schoolFeed(env);
  const replaced = new Set(feed.replaces || []);
  const events = [], seen = new Set();
  for (const r of rows) {
    if (replaced.has(String(r.source_id || ""))) continue;
    let e;
    try { e = JSON.parse(r.data || "{}"); } catch { continue; }
    if (!isCalendarMatch(e, r.source_id)) continue;
    if (e.registration_status === "cancelled" || e.registration_status === "postponed") continue;
    const rec = rowAsCalendar(e, r);
    const key = [rec.date, rec.title.toLowerCase(), rec.location.toLowerCase()].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(rec);
  }
  // 초·중·고 경기: 맥북이 매일 GoFan(고교)·Adams 12 학교 달력(중학)·CSAL 가톨릭 리그(3~8학년)를 읽어 sports-feed/games.json 에 올린다.
  const meets = new Map();
  for (const g of feed.games) {
    if (!g.date || g.date < start + "-01" || g.date >= end) continue;
    const rec = feedAsCalendar(g);
    if (rec.meet) {
      const mk = [rec.date, rec.sport, rec.meet.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^a-z0-9가-힣]+/g, " ").trim()].join("|");
      const team = s(g.school, 60);
      if (meets.has(mk)) { const m = meets.get(mk); if (team && !m.teams.includes(team)) m.teams.push(team); if (!m.timetable && rec.timetable) m.timetable = rec.timetable; continue; }
      rec.teams = team ? [team] : [];
      meets.set(mk, rec); events.push(rec);
      continue;
    }
    const key = [rec.date, rec.title.toLowerCase(), rec.location.toLowerCase()].join("|");
    const pair = [rec.date, ...[rec.home, rec.away].map((x) => x.toLowerCase()).sort(), rec.sport].join("|");
    if (seen.has(key) || seen.has(pair)) continue;
    seen.add(key); seen.add(pair);
    events.push(rec);
  }
  const far = await farVenues(env);
  if (far.size) { const near = events.filter((e) => !far.has(venueKey(e.location, e.city))); events.length = 0; events.push(...near); }
  events.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const geo = await venues(env);
  for (const e of events) { const c = geo[venueKey(e.location, e.city)]; if (Array.isArray(c) && c.length === 2) { e.lat = c[0]; e.lng = c[1]; } }
  return new Response(JSON.stringify({ ok: true, month: start, through: monthShift(start, 1), generated_at: new Date().toISOString(), events, inspected: rows.length, latest_record_changed: rows.map((x) => x.last_changed).filter(Boolean).sort().pop() || null,
    limit_reached: rows.length >= 3500, coverage: "현재 수집된 공식 일정 중 날짜·학교·종목·경기로 식별되는 항목만 표시됩니다. 전체 초·중·고 경기 수집을 보장하지 않습니다." }), { headers: CORS });
}
const PAGE = String.raw`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"><script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script><meta name="robots" content="noindex,nofollow,noarchive"><title>Colorado 스포츠 경기</title><style>
:root{font-family:system-ui,-apple-system,Segoe UI,Apple SD Gothic Neo,sans-serif;color:#172234;background:#f4f6fa}*{box-sizing:border-box}body{margin:0}.wrap{max-width:760px;margin:0 auto;padding:16px 14px 40px}
h1{font-size:22px;letter-spacing:-.6px;margin:0}.head{display:flex;justify-content:space-between;align-items:center;gap:10px}.sub{color:#6b7890;font-size:12px;margin-top:3px}
.fbtn{border:1px solid #cfd9e6;background:#fff;border-radius:10px;padding:8px 12px;font-size:13px;font-weight:700;color:#24456b;cursor:pointer;white-space:nowrap}.fbtn.on{background:#24456b;color:#fff;border-color:#24456b}
.tabs{display:grid;grid-template-columns:repeat(3,1fr);background:#e7ecf3;border-radius:11px;padding:3px;margin:12px 0 10px}.tabs button{border:0;background:transparent;padding:8px 0;border-radius:9px;font-size:14px;font-weight:700;color:#5b6a80;cursor:pointer}.tabs button.on{background:#fff;color:#172234;box-shadow:0 1px 3px #0002}
.active{font-size:12px;color:#6b7890;margin:-2px 2px 8px}
.sec{background:#fff;border:1px solid #dfe6ef;border-radius:14px;padding:4px 12px 6px;margin-bottom:12px}.sec h2{font-size:15px;margin:10px 0 2px;display:flex;justify-content:space-between;align-items:baseline}.sec h2 small{font-weight:500;color:#7a879a;font-size:12px}
.dh{font-size:12px;font-weight:800;color:#3c5a80;margin:10px 0 2px;padding-top:8px;border-top:1px solid #eef2f7}.dh:first-of-type{border-top:0;padding-top:0}
.row{display:grid;grid-template-columns:44px 1fr auto;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid #f0f3f7;cursor:pointer}.row:last-child{border-bottom:0}
.tm{font-size:13px;font-weight:700;color:#24456b;font-variant-numeric:tabular-nums}.tm.q{color:#a3adbb;font-weight:500}
.ttl{font-size:14px;font-weight:650;line-height:1.35;min-width:0;overflow-wrap:anywhere}.meta{font-size:12px;color:#6b7890;margin-top:2px;line-height:1.4}.meta a{color:#1a56b8;text-decoration:none;font-weight:650}
.pr{font-size:11px;border-radius:6px;padding:3px 6px;white-space:nowrap}.free{color:#20764b;background:#e5f6ed}.paid{color:#aa6320;background:#fcf0e1}.unknown{color:#8a92a0;background:#f1f3f6}
.empty{color:#7a879a;font-size:13px;padding:14px 2px}.tail{color:#7a879a;font-size:12px;padding:10px 2px}
.cal{background:#fff;border:1px solid #dfe6ef;border-radius:14px;padding:12px}.calnav{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}.calnav b{font-size:15px}.calnav button{border:1px solid #d7e0ed;background:#fff;border-radius:9px;padding:6px 11px;cursor:pointer;font-size:14px}
.days{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}.dhd{text-align:center;font-size:11px;color:#7a8799;padding-bottom:4px}.dhd:first-child{color:#df6565}.dhd:nth-child(7){color:#466fc3}
.day{border:1px solid transparent;background:#f6f8fb;border-radius:9px;height:52px;padding:5px 0;text-align:center;cursor:pointer;color:#364458;display:flex;flex-direction:column;align-items:center;gap:3px}.day.out{visibility:hidden}.day.past{opacity:.45}.day.today{border-color:#f0a35e}.day.chosen{border-color:#2c80c5;background:#ecf5ff}.day .n{font-size:12px;font-weight:700}.day .c{font-size:11px;font-weight:800;color:#fff;background:#3c82ce;border-radius:10px;padding:1px 7px}.day.none .n{color:#b3bcc8}
#gmap{height:62vh;min-height:360px;border-radius:12px;z-index:0}#map-title{display:block;font-size:13px;margin:0 2px 8px;color:#3c5a80}.map-note{color:#6b7890;font-size:12px;margin:8px 2px}.pin{display:flex;align-items:center;justify-content:center;border-radius:50%;color:#fff;font-weight:800;font-size:12px;border:2px solid #fff;box-shadow:0 1px 4px #0006}.pop b{display:block;margin-bottom:4px}.pop li{margin:2px 0}.pop ul{padding-left:16px;margin:4px 0}.pop li a{color:#172234;text-decoration:none}
.map{width:100%;height:220px;border:0;border-radius:12px;margin-top:14px;background:#eef2f7}.pop-act{display:flex;gap:6px;margin:8px 0 6px;flex-wrap:wrap}.pop-act a{padding:7px 10px;border-radius:8px;font-weight:700;font-size:13px;text-decoration:none}.btn1{background:#e8f0fe;color:#1a56b8}.btn2{background:#1a73e8;color:#fff}
details.more{margin-top:14px;font-size:12px;color:#5d6b82;line-height:1.7}details.more summary{cursor:pointer;font-weight:700;color:#4a5a72;padding:6px 0}.lock{color:#8a95a6;font-size:11px;margin-top:10px}
dialog{border:0;border-radius:18px;width:min(520px,94vw);padding:20px;box-shadow:0 24px 80px #142a4b55}dialog::backdrop{background:#15284690}dialog h3{margin:6px 0 14px;font-size:19px}dialog dl{display:grid;grid-template-columns:70px 1fr;gap:9px 10px;font-size:14px}dt{color:#718096}dd{margin:0;overflow-wrap:anywhere}.actions{display:flex;justify-content:flex-end;gap:9px;margin-top:18px}.actions button,.actions a{background:#eaf0f7;color:#254666;border:0;text-decoration:none;padding:10px 12px;border-radius:9px;font-weight:700;font-size:13px;cursor:pointer}.actions a{background:#246eac;color:#fff}.eyebrow{font-size:12px;color:#4b6a91;font-weight:700}.subtitle{color:#66738a;font-size:13px}
#sheet{position:fixed;inset:auto 0 0 0;margin:0 auto;width:100%;max-width:760px;border-radius:18px 18px 0 0;max-height:82vh;overflow:auto;padding:16px 16px 22px}#sheet h3{margin:0 0 12px;font-size:17px;display:flex;justify-content:space-between}fieldset{border:0;margin:0 0 14px;padding:0}legend{font-size:12px;font-weight:750;color:#526078;margin-bottom:8px}.chips{display:flex;gap:6px;flex-wrap:wrap}.chip{border:1px solid #dce4ee;background:#f8fafc;color:#3b4a62;padding:7px 10px;border-radius:9px;cursor:pointer;font-size:13px}.chip.selected{background:#e6f1fc;border-color:#3c82ce;color:#13538d;font-weight:800}.chip.group{border-style:dashed}
.sheetbtns{display:flex;gap:8px;margin-top:6px}.sheetbtns button{flex:1;border:0;border-radius:10px;padding:11px;font-size:14px;font-weight:700;cursor:pointer}#fclear{background:#eef2f7;color:#3b4a62}#fdone{background:#24456b;color:#fff}.clr{border:1px solid #cfd9e6;background:#fff;border-radius:7px;padding:2px 8px;font-size:12px;font-weight:700;color:#24456b;cursor:pointer;margin-left:6px}

@media(min-width:1000px){.wrap{max-width:1760px;padding:20px 28px 40px}.tabs{display:none}.desk{display:grid;grid-template-columns:minmax(0,3fr) minmax(360px,2fr);gap:20px;align-items:start}
.desk>section[hidden],.side>section[hidden]{display:block!important}.side{position:sticky;top:12px;display:flex;flex-direction:column;gap:12px}.side .map-note,.side .legend{margin:6px 2px 0}
.row{grid-template-columns:52px minmax(0,1fr) auto;padding:7px 0}.mid{display:grid;grid-template-columns:minmax(0,1fr) 130px minmax(0,230px);gap:14px;align-items:center}.mid .ttl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.mid .meta{display:contents}.mid .k,.mid .pl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12.5px}.mid .meta .k::after{content:none}
.day{height:44px}#daylist{display:none}
#sheet{inset:0 0 0 auto;margin:0;height:100vh;max-height:none;width:400px;border-radius:18px 0 0 18px}}
.meta .k::after{content:" · "}.selbar{display:flex;justify-content:space-between;align-items:center}
.sec.hi{border-color:#9fc3e6;background:#f5f9fe}@media(min-width:1000px){#gmap{height:calc(100vh - 430px);min-height:280px}}</style></head><body><main class="wrap">
<div class="head"><div><h1>콜로라도 스포츠 경기</h1><div class="sub" id="sub">불러오는 중…</div></div><button class="fbtn" id="fbtn" type="button">필터</button></div>
<nav class="tabs" role="tablist"><button type="button" data-tab="list" class="on">목록</button><button type="button" data-tab="cal">달력</button><button type="button" data-tab="map">지도</button></nav>
<div class="active" id="active"></div>
<div class="desk"><section id="v-list"></section><div class="side">
<section id="v-cal" hidden><div class="cal"><div class="calnav"><button id="prev" aria-label="이전 달">‹</button><b id="mlabel"></b><button id="next" aria-label="다음 달">›</button></div><div class="days" id="days"></div></div><div id="daylist" style="margin-top:12px"></div></section>
<section id="v-map" hidden><strong id="map-title"></strong><div id="gmap"></div><p class="map-note" id="map-note"></p></section></div></div>
<details class="more"><summary>자료 출처 · 안내</summary><p>집에서 차로 약 1시간(북쪽 Fort Collins, 남쪽 공군사관학교)까지의 경기만 넣습니다. 고교·중학은 ArbiterLive 학교 공식 일정, 초등(3~6학년)·중학 일부는 CSAL 가톨릭 리그와 Adams 12 학교 달력, 대학은 CU·DU·CSU·Mines·공군사관학교·UNC·Regis·CCU 공식 체육 달력, 프로 1군은 ESPN, 프로 2군·로데오는 구단·대회 공식 일정, 격투기 대회는 Smoothcomp·IBJJF·USA Wrestling·USA Fencing·COSTA 등 공식 대회 목록입니다(매일 갱신). 시간·장소·입장료는 바뀔 수 있으니 가기 전에 공식 링크를 확인해 주세요.</p></details>
<p class="lock">개인 링크입니다. 다른 사람에게 보내지 마세요.</p>
</main>
<dialog id="sheet"><h3>필터 <button type="button" class="chip" id="fx">닫기</button></h3>
<fieldset><legend>구분</legend><div class="chips" id="grades"></div></fieldset>
<fieldset><legend>입장료</legend><div class="chips" id="prices"></div></fieldset>
<fieldset><legend>종목</legend><div class="chips" id="sports"></div></fieldset>
<div class="sheetbtns"><button type="button" id="fclear">모두 해제</button><button type="button" id="fdone">적용</button></div></dialog>
<dialog id="modal"><div id="modal-body"></div><div class="actions"><button id="close">닫기</button><a id="official" target="_blank" rel="noopener noreferrer" href="#">공식 일정 ↗</a></div></dialog><script>
(function(){
"use strict";
var state={month:"",data:[],grade:[],sports:[],price:[],selected:"",loading:false,kinds:[],tab:"list",calMonth:""};
var GL={elementary:"초등",middle:"중등",high:"고등",university:"대학",minor:"프로 2군",pro:"프로 1군",event:"축제",combat:"아마추어 대회",unknown:"미분류"};
var GORDER=["elementary","middle","high","university","minor","pro","combat","event","unknown"];
var COMBAT=["레슬링","복싱","MMA","주짓수","유도","태권도","가라테","우슈","킥복싱","펜싱","삼보","스모"];
var prices=[["all","전체"],["free","무료"],["paid","유료"],["unknown","요금 미확인"]];
var WD=["일","월","화","수","목","금","토"];var DESK=window.matchMedia("(min-width:1000px)");try{DESK.addEventListener("change",function(){render()})}catch(e){}
try{var SV=JSON.parse(localStorage.getItem("us-sports-filter")||"null");if(SV){state.grade=SV.grade||[];state.price=SV.price||[];state.sports=SV.sports||[]}}catch(e){}
function el(t,c,x){var n=document.createElement(t);if(c)n.className=c;if(x!=null)n.textContent=String(x);return n}
function node(i){return document.getElementById(i)}
function monthAdd(v,n){var a=v.split("-").map(Number);return new Date(Date.UTC(a[0],a[1]-1+n,1)).toISOString().slice(0,7)}
function today(){var p=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Denver",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());return p}
function addDays(d,n){var x=new Date(d+"T00:00:00Z");x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10)}
function wd(d){return new Date(d+"T00:00:00Z").getUTCDay()}
function md(d){return (+d.slice(5,7))+"/"+(+d.slice(8,10))}
function dStr(y,m,d){return y+"-"+String(m).padStart(2,"0")+"-"+String(d).padStart(2,"0")}
function endOf(x){return (x.home&&x.away&&!x.meet)?x.date:(x.end_date||x.date)}
function onDay(x,d){return x.date<=d&&endOf(x)>=d}
function t24(s){if(/^\s*12:0[01]\s*AM/i.test(s||""))return "";var m=/(\d{1,2}):(\d{2})\s*([AaPp])\.?[Mm]?/.exec(s||"");if(m){var h=+m[1]%12+(/[Pp]/.test(m[3])?12:0);return String(h).padStart(2,"0")+":"+m[2]}m=/^(\d{1,2}):(\d{2})/.exec(s||"");return m?m[1].padStart(2,"0")+":"+m[2]:""}
function weekend(){var t=today(),w=wd(t);if(w===6)return[t,addDays(t,1)];if(w===0)return[t,t];return[addDays(t,6-w),addDays(t,7-w)]}
function filtered(){return state.data.filter(function(x){return(!state.grade.length||state.grade.indexOf(x.grade)>=0)&&(!state.sports.length||state.sports.indexOf(x.sport)>=0)&&(!state.price.length||state.price.indexOf(x.price)>=0)}).sort(function(a,b){return a.date.localeCompare(b.date)||(t24(a.time)||"99").localeCompare(t24(b.time)||"99")})}
function nf(){return state.grade.length+state.price.length+state.sports.length}
function row(v){var r=el("div","row");r.tabIndex=0;var tm=t24(v.time);r.appendChild(el("span","tm"+(tm?"":" q"),tm||"시간?"));
 var tp=String(v.title).split(" · "),mid=el("div","mid");var tt=el("div","ttl",tp[0]);tt.title=v.title;mid.appendChild(tt);var m=el("div","meta");m.appendChild(el("span","k",(GL[v.grade]||"")+" "+(v.sport||"")+(tp.length>1?" "+tp.slice(1).join(" · ").replace(/^(Hockey|Wrestling|Swimming|Basketball|Volleyball|Soccer|Pom Pon|Cheer\w*)\s*/i,""):"")));var pl=el("span","pl");m.appendChild(pl);
 if(v.location&&!/미확인/.test(v.location)){var a=el("a","",String(v.location).replace(/,.*$/,"").replace(/^[A-Z]{2,6}\s+(?=[A-Z])/,"")+(v.city?" ("+v.city+")":""));a.href=searchUrl(placeQ(v.location));a.target="_blank";a.rel="noopener noreferrer";a.onclick=function(e){e.stopPropagation()};pl.appendChild(a)}else pl.appendChild(document.createTextNode("장소?"));
 if(endOf(v)!==v.date)pl.appendChild(document.createTextNode(" · ~"+md(endOf(v))));mid.appendChild(m);r.appendChild(mid);
 r.appendChild(el("span","pr "+v.price,({free:"무료",paid:"유료",unknown:"요금?"})[v.price]));r.onclick=function(){show(v)};r.onkeydown=function(e){if(e.key==="Enter"){show(v)}};return r}
function dayGroups(root,items,days){var seen={};days.forEach(function(d){var xs=items.filter(function(x){return onDay(x,d)&&!seen[x.id||x.title+x.date]});xs.forEach(function(x){seen[x.id||x.title+x.date]=1});if(!xs.length)return;root.appendChild(el("div","dh",md(d)+" ("+WD[wd(d)]+") · "+xs.length+"건"));xs.forEach(function(v){root.appendChild(row(v))})})}
function paintList(items){var root=node("v-list");root.replaceChildren();if(state.selected){var sx=items.filter(function(x){return onDay(x,state.selected)}),ss=el("div","sec hi"),sh=el("h2","selbar");sh.appendChild(document.createTextNode("선택한 날짜 "+md(state.selected)+" ("+WD[wd(state.selected)]+") · "+sx.length+"건"));var cx=el("button","clr","해제");cx.type="button";cx.onclick=function(){state.selected="";render()};sh.appendChild(cx);ss.appendChild(sh);if(sx.length)sx.forEach(function(v){ss.appendChild(row(v))});else ss.appendChild(el("div","empty","이 날짜엔 경기가 없습니다."));root.appendChild(ss)}
var wk=weekend(),t=today();
 var s1=el("div","sec"),h=el("h2");h.appendChild(document.createTextNode(wk[0]===t&&wd(t)===0?"오늘(일)":"이번 주말"));var wkItems=items.filter(function(x){return onDay(x,wk[0])||onDay(x,wk[1])});h.appendChild(el("small","",md(wk[0])+(wk[1]!==wk[0]?"~"+md(wk[1]):"")+" · "+wkItems.length+"건"));s1.appendChild(h);
 if(wkItems.length)dayGroups(s1,items,wk[0]===wk[1]?[wk[0]]:[wk[0],wk[1]]);else s1.appendChild(el("div","empty","이번 주말엔 조건에 맞는 경기가 없습니다. 아래 다가오는 경기를 보세요."));root.appendChild(s1);
 var days=[],d=t,last=addDays(wk[1],7);while(d<=last){if(d<wk[0]||d>wk[1])days.push(d);d=addDays(d,1)}
 var up=items.filter(function(x){return x.date>=t&&x.date<=last&&!(onDay(x,wk[0])||onDay(x,wk[1]))});var s2=el("div","sec"),h2=el("h2");h2.appendChild(document.createTextNode("다가오는 경기"));h2.appendChild(el("small","",md(t)+"~"+md(last)+" · "+up.length+"건"));s2.appendChild(h2);
 if(up.length)days.forEach(function(dd){var xs=up.filter(function(x){return x.date===dd});if(!xs.length)return;s2.appendChild(el("div","dh",md(dd)+" ("+WD[wd(dd)]+") · "+xs.length+"건"));xs.forEach(function(v){s2.appendChild(row(v))})});else s2.appendChild(el("div","empty","이 기간엔 조건에 맞는 경기가 없습니다."));
 var later=items.filter(function(x){return x.date>last}).length;if(later)s2.appendChild(el("div","tail","그 뒤 "+later+"건은 달력 탭에서 날짜를 누르면 나옵니다."));root.appendChild(s2)}
function paintCal(items){var m=state.calMonth,a=m.split("-").map(Number),y=a[0],mo=a[1],first=new Date(Date.UTC(y,mo-1,1)).getUTCDay(),n=new Date(Date.UTC(y,mo,0)).getUTCDate(),t=today();
 node("mlabel").textContent=y+"년 "+mo+"월";var g=node("days");g.replaceChildren();WD.forEach(function(w){g.appendChild(el("div","dhd",w))});
 for(var i=0;i<Math.ceil((first+n)/7)*7;i++){var day=i-first+1,ok=day>=1&&day<=n,date=ok?dStr(y,mo,day):"",xs=ok?items.filter(function(x){return onDay(x,date)}):[];
  var b=el("button","day"+(ok?"":" out")+(date&&date<t?" past":"")+(date===t?" today":"")+(date===state.selected?" chosen":"")+(xs.length?"":" none"));b.type="button";b.disabled=!ok;b.appendChild(el("span","n",ok?day:""));if(xs.length)b.appendChild(el("span","c",xs.length));
  if(ok)(function(d){b.onclick=function(){state.selected=state.selected===d?"":d;render()}})(date);g.appendChild(b)}
 var dl=node("daylist");dl.replaceChildren();if(state.selected){var s=el("div","sec"),xs2=items.filter(function(x){return onDay(x,state.selected)}),h=el("h2");h.appendChild(document.createTextNode(md(state.selected)+" ("+WD[wd(state.selected)]+")"));h.appendChild(el("small","",xs2.length+"건"));s.appendChild(h);if(xs2.length)xs2.forEach(function(v){s.appendChild(row(v))});else s.appendChild(el("div","empty","이 날짜엔 경기가 없습니다."));dl.appendChild(s)}else dl.appendChild(el("p","map-note","날짜를 누르면 그날 경기가 아래에 나옵니다."))}
function show(v){var body=node("modal-body");body.replaceChildren();body.appendChild(el("div","eyebrow",v.sport));body.appendChild(el("h3","",v.title));
 var dl=el("dl");[v.meet?["대회",v.meet+(v.teams&&v.teams.length?" (참가: "+v.teams.join(", ")+")":"")]:["대진",v.home&&v.away?v.home+" vs "+v.away:"공식 제목에서 상대팀 미확인"],["날짜",v.date],["시간",v.time],["장소",v.location],["구분",({elementary:"초등",middle:"중등",high:"고등",university:"대학",minor:"프로 2군",pro:"프로 1군",event:"축제",combat:"아마추어 대회",unknown:"미분류"})[v.grade]],["입장료",v.cost]].concat(v.entry_age?[["관람 나이",v.entry_age]]:[]).concat(v.ages?[["참가 부문",v.ages]]:[]).concat([["주최",v.org||"미확인"],["검증",v.verification]]).forEach(function(a){dl.appendChild(el("dt","",a[0]));dl.appendChild(el("dd","",a[1]))});body.appendChild(dl);
 if(v.meet&&!/^(레슬링|복싱|MMA|주짓수|유도|태권도|가라테|우슈|킥복싱|펜싱|삼보|스모)$/.test(v.sport)){var tt=el("p","subtitle");if(v.timetable){var ta=el("a","","⏱️ 종목별 시간표 보기");ta.href=v.timetable;ta.target="_blank";ta.rel="noopener noreferrer";tt.appendChild(ta)}else{tt.textContent="⏱️ 종목별 시간표는 보통 대회 며칠 전에 공개됩니다. 대회 1주 전부터 찾아 여기에 링크를 붙입니다."}body.appendChild(tt)}
 var place=(v.location&&!/미확인/.test(v.location))?v.location:(v.home||v.org||"");if(place){var q=place+(/,\s*(CO|Colorado)\b/i.test(place)?"":", Colorado");var f=el("iframe","map");f.src="https://maps.google.com/maps?q="+encodeURIComponent(q)+"&z=14&output=embed";f.loading="lazy";f.title="경기 장소 지도";f.setAttribute("referrerpolicy","no-referrer-when-downgrade");body.appendChild(f);var act=el("div","pop-act");var g1=el("a","to-place btn1","📍 구글지도에서 보기");var g2=el("a","to-dir btn2","🚗 길찾기");[g1,g2].forEach(function(a){a.target="_blank";a.rel="noopener noreferrer";act.appendChild(a)});body.appendChild(act);linkPlace(body,{location:place,lat:v.lat,lng:v.lng})}
 var link=node("official");link.href=v.url||"#";link.hidden=!v.url;node("modal").showModal()}
var gmap=null,glayer=null,COLORS={elementary:"#e8833a",middle:"#8e44ad",high:"#2c6fd1",university:"#2e9e5b",minor:"#d4a017",pro:"#c0392b",event:"#8b5a2b",combat:"#5b2c83",unknown:"#7f8c8d"};
function esc(t){return String(t==null?"":t).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
var KEYK=__SPORTS_K__,GKEY=__GMAPS_KEY__,GUSE=__GMAPS_USE__,gm=null,gmMarks=[],gmInfo=null,gmState="none",lastItems=[],gmWhy="";
var GSAFE=GUSE.limit-5;if(GKEY&&GUSE.map>=GSAFE){gmState="failed";gmWhy="오늘 구글지도 사용량("+GUSE.map+"/"+GUSE.limit+")이 한도에 가까워 기본 지도로 표시합니다."}
function useBeacon(kind){GUSE[kind]=(GUSE[kind]||0)+1;try{navigator.sendBeacon("/sports/usage?k="+encodeURIComponent(KEYK),kind)}catch(e){}var n=node("map-note");if(n&&n.textContent)n.textContent=n.textContent.replace(/ 오늘 구글지도 사용:.*$/,"")+useText()}
function useText(){return GKEY?" 오늘 구글지도 사용: 지도 "+GUSE.map+"/"+GUSE.limit+" · 장소 찾기 "+GUSE.place+"/"+GUSE.limit+".":""}
window.gm_authFailure=function(){gmState="failed";gmWhy="구글지도가 오늘 막혀(한도 초과 등) 기본 지도로 바꿨습니다.";gm=null;gmMarks=[];node("gmap").replaceChildren();paintMap(lastItems)};
function loadGoogle(){if(!GKEY||gmState!=="none")return;gmState="loading";window.__gmReady=function(){gmState="ready";useBeacon("map");paintMap(lastItems)};var sc=document.createElement("script");sc.src="https://maps.googleapis.com/maps/api/js?key="+encodeURIComponent(GKEY)+"&v=weekly&loading=async&callback=__gmReady";sc.async=true;sc.onerror=function(){gmState="failed";paintMap(lastItems)};document.head.appendChild(sc)}
function paintMap(items){lastItems=items;if(GKEY&&gmState!=="failed"){loadGoogle();if(gmState==="ready"){paintGoogle(items);return}if(gmState==="loading")return}
 if(!window.L){node("map-note").textContent="지도를 불러오지 못했습니다.";return}
 if(!gmap){gmap=L.map("gmap",{scrollWheelZoom:false}).setView([39.9,-105.0],10);L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:18,referrerPolicy:"strict-origin-when-cross-origin",attribution:"© OpenStreetMap"}).addTo(gmap);glayer=L.layerGroup().addTo(gmap)}
 glayer.clearLayers();var list=items.filter(function(a){return endOf(a)>=today()});var groups={},off=0;
 list.forEach(function(v){if(typeof v.lat!=="number"||v.lat<37||v.lat>41.1||v.lng<-109.1||v.lng>-102){off++;return}var k=v.lat+","+v.lng;(groups[k]=groups[k]||[]).push(v)});
 var pts=[];Object.keys(groups).forEach(function(k){var g=groups[k],v=g[0],n=g.length,size=Math.min(22+n*2,44);pts.push([v.lat,v.lng]);
  var html=document.createElement("div");html.innerHTML=popHtml(g);linkPlace(html,v);
  var icon=L.divIcon({className:"",iconSize:[size,size],html:'<div class="pin" style="width:'+size+'px;height:'+size+'px;background:'+COLORS[v.grade]+'">'+n+"</div>"});
  L.marker([v.lat,v.lng],{icon:icon,title:v.location}).bindPopup(html,{maxWidth:320}).addTo(glayer)});
 if(pts.length)gmap.fitBounds(pts,{padding:[30,30],maxZoom:13});
 node("map-title").textContent="오늘 이후 경기 장소 "+pts.length+"곳 · "+(list.length-off)+"경기";
 node("map-note").textContent=(gmWhy?gmWhy+" ":"")+"숫자는 그 장소의 경기 수입니다. 핀을 누르면 경기 목록과 구글지도 링크가 나옵니다."+(off?" 지도 밖(콜로라도 밖 원정·장소 미확인) "+off+"경기는 빠져 있습니다.":"")+useText()}
var placeCache={};
function placeQ(loc){loc=String(loc||"").replace(/^[A-Z]{2,6}\s+(?=[A-Z])/,"").replace(/\s+Main(?=,)/,"");return loc+(/colorado|,\s*co\b/i.test(loc)?"":", CO")}
function searchUrl(q){return "https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(q)}
function dirUrl(q,p){return "https://www.google.com/maps/dir/?api=1&destination="+encodeURIComponent(p?p.name+", "+p.addr:q)+(p?"&destination_place_id="+encodeURIComponent(p.id):"")}
async function placeFor(v){var q=placeQ(v.location);if(q in placeCache)return placeCache[q];if(gmState!=="ready"||!(window.google&&google.maps&&google.maps.importLibrary)||GUSE.place>=GSAFE)return null;useBeacon("place");
 try{var lib=await google.maps.importLibrary("places");var req={textQuery:q,fields:["id","displayName","formattedAddress","googleMapsURI"],maxResultCount:1};if(typeof v.lat==="number")req.locationBias={lat:v.lat,lng:v.lng};
  var r=await lib.Place.searchByText(req);var x=r&&r.places&&r.places[0];placeCache[q]=x?{id:x.id,name:x.displayName,addr:x.formattedAddress,url:x.googleMapsURI}:null}catch(e){placeCache[q]=null}return placeCache[q]}
function linkPlace(root,v){var q=placeQ(v.location);root.querySelectorAll(".to-place").forEach(function(a){a.href=searchUrl(q)});root.querySelectorAll(".to-dir").forEach(function(a){a.href=dirUrl(q)});
 placeFor(v).then(function(p){if(!p)return;root.querySelectorAll(".to-place").forEach(function(a){a.href=p.url||searchUrl(p.name+", "+p.addr)});root.querySelectorAll(".to-dir").forEach(function(a){a.href=dirUrl(q,p)});var t=root.querySelector(".place-name");if(t)t.textContent=p.name+" · "+p.addr})}
function mapGroups(items){var list=items.filter(function(a){return endOf(a)>=today()});var groups={},off=0;
 list.forEach(function(v){if(typeof v.lat!=="number"||v.lat<37||v.lat>41.1||v.lng<-109.1||v.lng>-102){off++;return}var k=v.lat+","+v.lng;(groups[k]=groups[k]||[]).push(v)});return {list:list,groups:groups,off:off}}
function popHtml(g){var v=g[0],n=g.length,A='target="_blank" rel="noopener noreferrer"';return '<div class="pop"><b class="place-name">'+esc(v.location)+'</b><div class="pop-act"><a class="to-place btn1" '+A+' href="#">📍 구글지도에서 보기</a><a class="to-dir btn2" '+A+' href="#">🚗 길찾기</a></div><ul>'+g.slice(0,8).map(function(x){return'<li><a class="to-place" '+A+' href="#">'+esc(x.date.slice(5)+" "+x.time+" · "+GL[x.grade]+" · "+x.title)+"</a></li>"}).join("")+"</ul>"+(n>8?"외 "+(n-8)+"경기":"")+"</div>"}
function mapNote(pts,m){node("map-title").textContent="오늘 이후 경기 장소 "+pts+"곳 · "+(m.list.length-m.off)+"경기";
 node("map-note").textContent="숫자는 그 장소의 경기 수입니다. 핀을 누르면 경기 목록과 구글지도 링크가 나옵니다."+(m.off?" 지도 밖(콜로라도 밖 원정·장소 미확인) "+m.off+"경기는 빠져 있습니다.":"")+useText()}
function paintGoogle(items){var G=google.maps;if(!gm){var box=node("gmap");box.replaceChildren();gm=new G.Map(box,{center:{lat:39.92,lng:-105.0},zoom:10,mapTypeControl:false,streetViewControl:false,gestureHandling:"cooperative"});gmInfo=new G.InfoWindow()}
 gmMarks.forEach(function(m){m.setMap(null)});gmMarks=[];var m=mapGroups(items),b=new G.LatLngBounds(),n=0;
 Object.keys(m.groups).forEach(function(k){var g=m.groups[k],v=g[0];n++;b.extend({lat:v.lat,lng:v.lng});
  var mk=new G.Marker({map:gm,position:{lat:v.lat,lng:v.lng},title:v.location,label:{text:String(g.length),color:"#fff",fontWeight:"800",fontSize:"12px"},
   icon:{path:G.SymbolPath.CIRCLE,scale:Math.min(11+g.length,22),fillColor:COLORS[v.grade],fillOpacity:1,strokeColor:"#fff",strokeWeight:2}});
  mk.addListener("click",function(){var box=document.createElement("div");box.innerHTML=popHtml(g);linkPlace(box,v);gmInfo.setContent(box);gmInfo.open({map:gm,anchor:mk})});gmMarks.push(mk)});
 if(n===1){gm.setCenter(b.getCenter());gm.setZoom(13)}else if(n)gm.fitBounds(b,40);mapNote(n,m)}
function setChips(id,opts,key){var root=node(id);root.replaceChildren();opts.forEach(function(a){var sel=state[key],on=a[0]==="all"?!sel.length:sel.indexOf(a[0])>=0;var b=el("button","chip"+(on?" selected":""),a[1]);b.type="button";b.onclick=function(){if(a[0]==="all")state[key]=[];else{var i=sel.indexOf(a[0]);if(i>=0)sel.splice(i,1);else sel.push(a[0]);if(sel.length===opts.length-1)state[key]=[]}setChips(id,opts,key);render()};root.appendChild(b)})}
function paintGrades(){var n={};state.data.forEach(function(v){n[v.grade]=(n[v.grade]||0)+1});state.grade=state.grade.filter(function(g){return n[g]});setChips("grades",[["all","전체"]].concat(GORDER.filter(function(g){return n[g]}).map(function(g){return[g,GL[g]+" "+n[g]]})),"grade")}
function paintSports(){var root=node("sports");root.replaceChildren();var all=el("button","chip"+(state.sports.length?"":" selected"),"전체");all.type="button";all.onclick=function(){state.sports=[];paintSports();render()};root.appendChild(all);
 var ck=state.kinds.filter(function(k){return COMBAT.indexOf(k)>=0});if(ck.length){var allOn=ck.every(function(k){return state.sports.indexOf(k)>=0});var cb=el("button","chip group"+(allOn?" selected":""),"격투기 묶음");cb.type="button";cb.onclick=function(){if(allOn)state.sports=state.sports.filter(function(k){return ck.indexOf(k)<0});else ck.forEach(function(k){if(state.sports.indexOf(k)<0)state.sports.push(k)});paintSports();render()};root.appendChild(cb)}
 state.kinds.forEach(function(k){var on=state.sports.indexOf(k)>=0,b=el("button","chip"+(on?" selected":""),k);b.type="button";b.onclick=function(){var i=state.sports.indexOf(k);if(i>=0)state.sports.splice(i,1);else state.sports.push(k);paintSports();render()};root.appendChild(b)})}
function render(){try{localStorage.setItem("us-sports-filter",JSON.stringify({grade:state.grade,price:state.price,sports:state.sports}))}catch(e){}var items=filtered(),k=nf(),fb=node("fbtn");fb.textContent=k?"필터 "+k:"필터";fb.className="fbtn"+(k?" on":"");
 node("active").textContent=k?("필터 적용 중: "+[state.grade.map(function(g){return GL[g]}).join("·"),state.price.map(function(p){return({free:"무료",paid:"유료",unknown:"요금 미확인"})[p]}).join("·"),state.sports.join("·")].filter(Boolean).join(" / ")):"";var ac=node("active");if(k){var cb=el("button","clr","해제");cb.type="button";cb.onclick=function(){node("fclear").onclick()};ac.appendChild(cb)}
 if(state.loading){node("v-list").replaceChildren(el("div","empty","경기 일정 불러오는 중…"));return}
 if(DESK.matches){paintList(items);paintCal(items);paintMap(items);if(window.gmap&&gmap.invalidateSize)setTimeout(function(){gmap.invalidateSize()},60);return}if(state.tab==="list")paintList(items);if(state.tab==="cal")paintCal(items);if(state.tab==="map"){paintMap(items);if(gmap)setTimeout(function(){gmap.invalidateSize()},50)}}
function setTab(t){state.tab=t;document.querySelectorAll(".tabs button").forEach(function(b){b.className=b.dataset.tab===t?"on":""});node("v-list").hidden=t!=="list";node("v-cal").hidden=t!=="cal";node("v-map").hidden=t!=="map";render()}
document.querySelectorAll(".tabs button").forEach(function(b){b.onclick=function(){setTab(b.dataset.tab)}});
async function load(){state.loading=true;render();try{
 var res=await fetch("/sports/events?k="+encodeURIComponent(KEYK)+"&month="+encodeURIComponent(state.month),{cache:"no-store"});if(!res.ok)throw Error("HTTP "+res.status);var p=await res.json();if(!p.ok)throw Error(p.error||"자료 조회 실패");
 state.data=p.events||[];state.kinds=Array.from(new Set(state.data.map(function(a){return a.sport}).filter(Boolean))).sort();state.sports=state.sports.filter(function(x){return state.kinds.indexOf(x)>=0});paintGrades();paintSports();
 var t=today(),left=state.data.filter(function(x){return endOf(x)>=t}).length;
 node("sub").textContent="집에서 차로 1시간 안 · 오늘 이후 "+left+"건 · 덴버 시간"+(p.limit_reached?" · 일부만 표시":"");
 }catch(e){state.data=[];node("sub").textContent="자료 불러오기 실패: "+e.message}finally{state.loading=false;render()}}
node("prev").onclick=function(){var m=monthAdd(state.calMonth,-1);if(m<state.month)return;state.calMonth=m;state.selected="";render()};
node("next").onclick=function(){var m=monthAdd(state.calMonth,1);if(m>monthAdd(state.month,1))return;state.calMonth=m;state.selected="";render()};
node("fbtn").onclick=function(){node("sheet").showModal()};node("fx").onclick=node("fdone").onclick=function(){node("sheet").close()};
node("fclear").onclick=function(){state.grade=[];state.price=[];state.sports=[];paintGrades();setChips("prices",prices,"price");paintSports();render()};
node("close").onclick=function(){node("modal").close()};
setChips("prices",prices,"price");
state.month=today().slice(0,7);state.calMonth=state.month;load();
})();
</script></body></html>`;
// 구글지도 데모 키 사용량(하루 API당 100번, 미국 태평양시 기준으로 셈). 페이지가 실제로 쓴 횟수를 브라우저가 알려 준다.
export const GMAPS_DAILY_LIMIT = 100;
const pacificDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
export async function gmapsUsage(env, date = pacificDate()) {
  try { const v = JSON.parse((await kvGet(env, "gmaps-usage:" + date)) || "{}"); return { date, map: v.map | 0, place: v.place | 0 }; } catch { return { date, map: 0, place: 0 }; }
}
export async function sportsUsage(env, request, url) {
  const H = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (request.method === "POST") {
    const kind = (await request.text()).trim().slice(0, 10);
    if (kind !== "map" && kind !== "place") return new Response(JSON.stringify({ ok: false }), { status: 400, headers: H });
    const u = await gmapsUsage(env);
    u[kind] = Math.min(u[kind] + 1, 100000);
    await kvSet(env, "gmaps-usage:" + u.date, { map: u.map, place: u.place });
    return new Response(JSON.stringify({ ok: true, ...u, limit: GMAPS_DAILY_LIMIT }), { headers: H });
  }
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 1, 1), 31), out = [];
  for (let i = 0; i < days; i++) out.push(await gmapsUsage(env, new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - i * 86400000))));
  return new Response(JSON.stringify({ ok: true, limit: GMAPS_DAILY_LIMIT, days: out }), { headers: H });
}
export async function sportsPage(env = {}, url = null) {
  const who = url ? await sportsAccess(env, url) : null;
  if (!who) return sportsDenied();
  await logVisit(env, who);
  const raw = String(env.GMAPS_BROWSER_KEY || "").trim();
  const m = raw.match(/AIza[0-9A-Za-z_-]{35}/);
  const key = m ? m[0] : "";
  const use = key ? await gmapsUsage(env) : { map: 0, place: 0 };
  return new Response(PAGE.replace("__SPORTS_K__", JSON.stringify(url.searchParams.get("k"))).replace("__GMAPS_KEY__", JSON.stringify(key)).replace("__GMAPS_USE__", JSON.stringify({ map: use.map, place: use.place, limit: GMAPS_DAILY_LIMIT })), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", ...NOINDEX } });
}
export async function sportsWeekly(env, origin, test = false) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "long", hour: "2-digit", hour12: false }).formatToParts(new Date());
  const day = parts.find((x) => x.type === "weekday").value, hour = Number(parts.find((x) => x.type === "hour").value);
  if (!test && (day !== "Saturday" || hour < 9)) return { checked: true, eligible_now: false };
  const month = denverToday().slice(0, 7);
  const page = new URL(origin + "/sports/events?month=" + month);
  const result = await sportsEvents(env, page), { events } = await result.json();
  if (!events || !events.length) return { checked: true, eligible_now: true, sent: 0, reason: "no scheduled verified matches" };
  const all = (await env.DB.prepare("SELECT r.chat_id, p.available_from FROM recipients r LEFT JOIN people p ON p.chat_id = r.chat_id WHERE r.bot = 'family' AND r.status = 'active'").all()).results || [];
  let sent = 0, failed = 0, skipped = 0;
  const stamp = denverToday();
  for (const p of all) {
    if (test && !isOwner(env, p.chat_id)) { skipped++; continue; } // 시험: 소유자에게만, 하루 한 번 제한 없음
    if (env.DELIVERY_MODE === "owner-only" && !isOwner(env, p.chat_id)) { skipped++; continue; }
    if (p.available_from && p.available_from > monthShift(month,2)+"-01") { skipped++; continue; }
    if (!test && !(await claimNotice(env, "sports-calendar-weekly:" + stamp + ":" + p.chat_id))) { skipped++; continue; }
    const text = (test ? "[시험 발송]\n" : "") + "학교·대학·프로 스포츠 경기 달력\n\n이번 달·다음 달 경기 " + events.length + "건이 등록돼 있습니다.\n초·중·고·대학·프로 2군·1군, 종목, 무료·유료를 골라 확인하세요.\n\n경기 달력: " + (await sportsLink(env, origin, p.chat_id)) + "\n\n링크가 필요할 때는 봇에 \"달력\"이라고만 보내 주세요.\n일반 정기경기는 개별 알림으로 보내지 않습니다.";
    const response = await tg(env, "family", "sendMessage", { chat_id: p.chat_id, text, disable_web_page_preview: true });
    if (response.ok) sent++; else failed++;
  }
  return { checked: true, eligible_now: true, sent, failed, skipped, events: events.length };
}

// 봇에 짧은 말로 경기 달력 링크 받기(2026-12-10 사용자 지시): 띄어쓰기 뺀 15자 이하 말에 운동·달력·경기·스포츠·sports·calendar
export function sportsWord(text) {
  const t = String(text || "").replace(/\s+/g, "").replace(/@\w+$/, "");
  return !!t && t.length <= 15 && (/^\/sports$/i.test(t) || /운동|달력|경기|스포츠|sports|calendar/i.test(t));
}
