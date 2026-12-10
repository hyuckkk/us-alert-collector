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
const PAGE = String.raw`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"><script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script><meta name="robots" content="noindex,nofollow,noarchive"><title>Colorado | 학교·대학·프로 스포츠 경기 달력</title><style>
:root{font-family:system-ui,-apple-system,Segoe UI,Apple SD Gothic Neo,sans-serif;color:#172234;background:#f4f6fa}*{box-sizing:border-box}body{margin:0}.wrap{max-width:1170px;margin:0 auto;padding:26px 18px 50px}
h1{font-size:27px;letter-spacing:-.9px;margin:5px 0}p{margin:5px 0;line-height:1.6}.top{display:flex;justify-content:space-between;align-items:flex-start;gap:15px;margin-bottom:18px}
.eyebrow{font-size:12px;letter-spacing:1.5px;font-weight:800;color:#275899}.subtitle{color:#66738a;font-size:13px}.share{background:#fff;border:1px solid #d9e2ef;padding:10px 15px;border-radius:11px;font-size:13px;cursor:pointer}
.filters{background:white;border:1px solid #dce4ef;border-radius:16px;padding:16px;margin-bottom:15px;display:grid;grid-template-columns:1.6fr 1fr 1fr;gap:15px;box-shadow:0 4px 20px #163b6620}
fieldset{border:0;margin:0;padding:0;min-width:0}legend{font-size:12px;font-weight:750;color:#526078;margin-bottom:9px}.chips{display:flex;gap:6px;flex-wrap:wrap}.chip{border:1px solid #dce4ee;background:#f8fafc;color:#3b4a62;padding:8px 11px;border-radius:9px;cursor:pointer;font-size:13px}.chip.selected{background:#e6f1fc;border-color:#3c82ce;color:#13538d;font-weight:800}select{width:100%;font:inherit;font-size:13px;background:#f8fafc;border:1px solid #dce4ee;padding:9px;border-radius:9px}
.toolbar{display:flex;justify-content:space-between;align-items:center;margin:15px 1px 10px;gap:10px}.toolbar strong{font-size:14px}.toolbar .muted{color:#738198;font-size:12px}.nav{display:flex;align-items:center;gap:7px}.nav button{border:1px solid #d7e0ed;background:#fff;border-radius:9px;padding:8px 10px;cursor:pointer}.nav span{font-weight:750;font-size:13px;white-space:nowrap}
.months{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:15px}.month{background:#fff;border:1px solid #dce4ed;border-radius:16px;padding:18px;min-width:0;box-shadow:0 6px 20px #163b660e}.month h2{font-size:16px;margin:0 0 15px}.days{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}.day-head{color:#7a8799;font-weight:650;text-align:center;font-size:11px;padding:0 0 7px}.day-head:first-child{color:#df6565}.day-head:nth-child(7){color:#466fc3}
.day{border:1px solid transparent;background:#f6f8fb;border-radius:9px;min-height:75px;padding:6px;cursor:pointer;text-align:left;color:#364458;display:flex;flex-direction:column;gap:4px;overflow:hidden}.day:not(:disabled):hover{border-color:#96badb}.day.out{opacity:.3;cursor:default}.day.today{border-color:#a9d0f6}.day.chosen{border-color:#2c80c5;background:#ecf5ff}.day .num{font-size:12px;font-weight:750}.day .events{font-size:10px;color:#23639a;background:#dbeaf9;padding:4px;border-radius:5px;line-height:1.4;overflow:hidden;text-overflow:ellipsis;max-width:100%}.day .more{font-size:10px;color:#6a7180}.day.noevents .num{color:#aab4c2}
.day-panel{background:#fff;border:1px solid #dce4ef;border-radius:16px;margin-top:15px;padding:17px}.day-panel h3{margin:0 0 11px;font-size:16px}.item{border:1px solid #e2e8f0;border-radius:11px;padding:13px;margin:8px 0;cursor:pointer;display:flex;gap:12px;justify-content:space-between}.item:hover{border-color:#94bfe5;background:#fafcff}.item strong{font-size:14px}.item p{font-size:12px;color:#647286;margin-top:5px}.tag{font-size:11px;color:#275b95;background:#e9f2fc;border-radius:6px;padding:3px 7px;display:inline-block;margin-right:5px}.free{color:#20764b;background:#e5f6ed}.paid{color:#aa6320;background:#fcf0e1}.unknown{color:#727a88;background:#eff1f4}
.notice{color:#697991;font-size:12px;line-height:1.65;margin-top:12px}.empty{color:#78879c;background:#f7f9fc;padding:25px;text-align:center;border-radius:10px;font-size:13px}
.map{width:100%;height:240px;border:0;border-radius:12px;margin-top:16px;background:#eef2f7}.pop-act{display:flex;gap:6px;margin:8px 0 6px;flex-wrap:wrap}.pop-act a{padding:7px 10px;border-radius:8px;font-weight:700;font-size:13px;text-decoration:none}.btn1{background:#e8f0fe;color:#1a56b8}.btn2{background:#1a73e8;color:#fff}.pop li a{color:#172234;text-decoration:none}.pop li a:hover{text-decoration:underline}.maplink{display:inline-block;margin-top:8px;font-size:13px;color:#246eac;font-weight:700}.map-panel{background:#fff;border:1px solid #dce4ef;border-radius:16px;margin-top:15px;padding:15px}.map-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px}.map-head button{border:1px solid #d7e0ed;background:#f8fafc;border-radius:9px;padding:7px 10px;cursor:pointer;font-size:13px}#gmap{height:420px;border-radius:12px;z-index:0}.map-note{color:#697991;font-size:12px;margin:8px 0 0}.pin{display:flex;align-items:center;justify-content:center;border-radius:50%;color:#fff;font-weight:800;font-size:12px;border:2px solid #fff;box-shadow:0 1px 4px #0006}.pop b{display:block;margin-bottom:4px}.pop li{margin:2px 0}.pop ul{padding-left:16px;margin:4px 0}@media(max-width:730px){#gmap{height:320px}}dialog{border:0;border-radius:18px;width:min(520px,94vw);padding:24px;box-shadow:0 24px 80px #142a4b55}dialog::backdrop{background:#15284690}dialog h3{margin:8px 0 18px;font-size:21px}dialog dl{display:grid;grid-template-columns:80px 1fr;gap:11px 10px;font-size:14px}dt{color:#718096}dd{margin:0;overflow-wrap:anywhere}.actions{display:flex;justify-content:flex-end;gap:9px;margin-top:22px}.actions button,.actions a{background:#eaf0f7;color:#254666;border:0;text-decoration:none;padding:10px 12px;border-radius:9px;font-weight:700;font-size:13px;cursor:pointer}.actions a{background:#246eac;color:white}
@media(max-width:730px){.top{flex-direction:column}.filters{grid-template-columns:1fr}.months{grid-template-columns:1fr}.month{padding:13px}.day{min-height:64px}.day .events{font-size:9px}.wrap{padding:18px 12px}}
</style></head><body><main class="wrap"><div class="top"><div><div class="eyebrow">COLORADO · COMMUNITY SPORTS</div><h1>학교·대학·프로 스포츠 경기 달력</h1><p class="subtitle">초·중·고·대학·프로 2군·1군 경기·격투기 대회 | 집에서 차로 약 1시간(남쪽은 공군사관학교까지) | 이번 달·다음 달 | 미국 콜로라도 현지시간</p></div><span class="share" id="share" style="cursor:default">🔒 개인 링크 · 다른 사람에게 보내지 마세요</span></div>
<section class="filters" aria-label="경기 필터"><fieldset><legend>구분</legend><div class="chips" id="grades"></div></fieldset><fieldset><legend>종목</legend><div class="chips" id="sports"></div></fieldset><fieldset><legend>입장료</legend><div class="chips" id="prices"></div></fieldset></section>
<div class="toolbar"><div><strong id="status">경기 자료 불러오는 중…</strong><div class="muted" id="source-note"></div></div><div class="nav"><button id="prev" aria-label="이전 달">‹</button><span id="period"></span><button id="next" aria-label="다음 달">›</button><button id="reset">이번 달</button></div></div>
<div id="months" class="months"></div><section class="map-panel"><div class="map-head"><strong id="map-title">경기 장소 지도</strong><button id="locate" type="button">📍 내 위치 표시</button></div><div id="gmap"></div><p class="map-note" id="map-note"></p></section><section class="day-panel" id="details"><h3>날짜를 선택해 주세요</h3><p class="subtitle">달력의 날짜를 누르면 해당 경기의 팀·시각·장소를 볼 수 있습니다.</p></section>
<p class="notice">* 공식 일정에 올라온 경기·대회를 전 종목으로 보여줍니다(농구·배구·야구·소프트볼·축구·하키·레슬링·수영·육상·테니스·골프·스키·체조·라크로스·사격·펜싱·복싱·치어리딩·로데오 등, 격투기: 레슬링·복싱·MMA·주짓수·유도·태권도·가라테·우슈·킥복싱·펜싱). 집에서 차로 약 1시간(북쪽 Fort Collins까지)·남쪽은 공군사관학교(1시간 20분)까지만 넣고, 그보다 먼 경기장은 뺍니다. 고교(대표팀 Varsity)·중학은 ArbiterLive 학교 공식 일정(홈·원정 장소 모두), 초등(3~6학년)·중학 일부는 CSAL 가톨릭 학교 리그와 Adams 12 학교 달력, 대학은 CU·DU·CSU·Mines·공군사관학교·UNC·Regis·CCU 공식 체육 달력, 프로 1군은 ESPN 공식 일정, 프로 2군·로데오 등은 구단·대회 공식 일정, 격투기 대회는 Smoothcomp(주짓수·NAGA·유도)·IBJJF·USA Wrestling·USA Fencing·COSTA(콜로라도 태권도협회)·Tournament in a Box(USA Karate)·KiHapp(무술 오픈)·USA Wushu Kungfu·World Sabaki Challenge 공식 대회 목록과 경기장·Tapology 일정(UFC 등 전국 단체 카드는 1군, 지역 프로모션은 2군 줄)입니다(매일 갱신). 관람 나이 제한은 공식 페이지에 적힌 경우만 상세에 보입니다. 일정이 아직 안 올라온 종목·시즌은 빈 날짜로 보일 수 있습니다. 경기 시간·장소·입장료는 바뀔 수 있으니 방문 전에 공식 링크를 확인해 주세요.</p>
</main><dialog id="modal"><div id="modal-body"></div><div class="actions"><button id="close">닫기</button><a id="official" target="_blank" rel="noopener noreferrer" href="#">공식 일정 확인 ↗</a></div></dialog><script>
(function(){
"use strict";
var state={month:"",data:[],grade:"all",sports:[],price:"all",selected:"",loading:false};
var grades=[["all","전체"],["elementary","초등"],["middle","중등"],["high","고등"],["university","대학"],["minor","프로 2군"],["pro","프로 1군"]];
var COMBAT=["레슬링","복싱","MMA","주짓수","유도","태권도","가라테","우슈","킥복싱","펜싱","삼보","스모"];
var prices=[["all","전체"],["free","무료"],["paid","유료"],["unknown","요금 미확인"]];
var names=["일","월","화","수","목","금","토"];
function el(tag,cls,text){var x=document.createElement(tag);if(cls)x.className=cls;if(text!=null)x.textContent=String(text);return x}
function monthAdd(v,n){var a=v.split("-").map(Number);return new Date(Date.UTC(a[0],a[1]-1+n,1)).toISOString().slice(0,7)}
function currentMonth(){var p=new Intl.DateTimeFormat("en-US",{timeZone:"America/Denver",year:"numeric",month:"2-digit"}).formatToParts(new Date());return p.find(x=>x.type==="year").value+"-"+p.find(x=>x.type==="month").value}
function label(m){return m.replace("-","년 ")+"월"}
function dStr(y,m,d){return y+"-"+String(m).padStart(2,"0")+"-"+String(d).padStart(2,"0")}
function node(id){return document.getElementById(id)}
function paintGrades(){var n={};(state.data||[]).forEach(function(v){n[v.grade]=(n[v.grade]||0)+1});if(state.grade!=="all"&&!n[state.grade])state.grade="all";setChips("grades",grades.filter(function(a){return a[0]==="all"||n[a[0]]}).map(function(a){return a[0]==="all"?a:[a[0],a[1]+" "+n[a[0]]]}),"grade")}
function setChips(id,options,key){var root=node(id);root.replaceChildren();options.forEach(function(a){var b=el("button","chip"+(state[key]===a[0]?" selected":""),a[1]);b.type="button";b.setAttribute("aria-pressed",state[key]===a[0]);b.onclick=function(){state[key]=a[0];setChips(id,options,key);render()};root.appendChild(b)})}
function filtered(){return state.data.filter(function(x){return (state.grade==="all"||x.grade===state.grade)&&(!state.sports.length||state.sports.indexOf(x.sport)>=0)&&(state.price==="all"||x.price===state.price)})}
function readDate(d){return new Date(d+"T12:00:00Z")}
function monthView(month,items){
 var a=month.split("-").map(Number),year=a[0],mon=a[1],first=new Date(Date.UTC(year,mon-1,1)).getUTCDay(),days=new Date(Date.UTC(year,mon,0)).getUTCDate();
 var section=el("section","month"),head=el("h2","",label(month));section.appendChild(head);var grid=el("div","days");names.forEach(function(n){grid.appendChild(el("div","day-head",n))});
 for(var i=0;i<Math.ceil((first+days)/7)*7;i++){
   var day=i-first+1,valid=day>=1&&day<=days,date=valid?dStr(year,mon,day):"";
   var xs=valid?items.filter(function(x){return x.date===date}):[];
   var b=el("button","day"+(valid?"":" out")+(date===state.selected?" chosen":"")+(xs.length?"":" noevents"));b.type="button";b.disabled=!valid;if(valid)b.setAttribute("aria-label",date+" "+xs.length+"경기");
   b.appendChild(el("span","num",valid?day:""));
   if(xs.length){b.appendChild(el("span","events",(xs[0].sport||"경기")+" · "+(xs[0].home||xs[0].title).slice(0,17)));if(xs.length>1)b.appendChild(el("span","more","+"+(xs.length-1)+"건"))}
   if(valid)b.onclick=function(){state.selected=date;render()};
   grid.appendChild(b);
 }
 section.appendChild(grid);return section
}
function paintList(items){var root=node("details");root.replaceChildren();var x=state.selected?items.filter(a=>a.date===state.selected):items.filter(a=>a.date>=state.month+"-01").slice(0,12);
 root.appendChild(el("h3","",state.selected?state.selected+" · "+x.length+"경기":"다가오는 경기 · "+items.length+"건"));
 if(!x.length){root.appendChild(el("div","empty",state.selected?"이 날짜에 등록된 경기 정보가 없습니다.":"현재 필터에 해당하는 경기 자료가 없습니다."));return}
 x.forEach(function(v){var card=el("div","item");card.tabIndex=0;card.setAttribute("role","button");
 var body=el("div");body.appendChild(el("span","tag",({elementary:"초등",middle:"중등",high:"고등",university:"대학",minor:"프로 2군",pro:"프로 1군",event:"축제",combat:"아마추어 대회",unknown:"미분류"})[v.grade]||"학교"));body.appendChild(el("span","tag",v.sport||"경기"));
 body.appendChild(el("strong","",v.title));body.appendChild(el("p","",v.date+" · "+v.time+" · "+v.location));card.appendChild(body);
 card.appendChild(el("span","tag "+v.price,({free:"무료",paid:"유료",unknown:"요금 미확인"})[v.price]));card.onclick=function(){show(v)};card.onkeydown=function(e){if(e.key==="Enter"||e.key===" "){e.preventDefault();show(v)}};root.appendChild(card)})}
function show(v){var body=node("modal-body");body.replaceChildren();body.appendChild(el("div","eyebrow",v.sport));body.appendChild(el("h3","",v.title));
 var dl=el("dl");[v.meet?["대회",v.meet+(v.teams&&v.teams.length?" (참가: "+v.teams.join(", ")+")":"")]:["대진",v.home&&v.away?v.home+" vs "+v.away:"공식 제목에서 상대팀 미확인"],["날짜",v.date],["시간",v.time],["장소",v.location],["구분",({elementary:"초등",middle:"중등",high:"고등",university:"대학",minor:"프로 2군",pro:"프로 1군",event:"축제",combat:"아마추어 대회",unknown:"미분류"})[v.grade]],["입장료",v.cost]].concat(v.entry_age?[["관람 나이",v.entry_age]]:[]).concat(v.ages?[["참가 부문",v.ages]]:[]).concat([["주최",v.org||"미확인"],["검증",v.verification]]).forEach(function(a){dl.appendChild(el("dt","",a[0]));dl.appendChild(el("dd","",a[1]))});body.appendChild(dl);
 if(v.meet&&!/^(레슬링|복싱|MMA|주짓수|유도|태권도|가라테|우슈|킥복싱|펜싱|삼보|스모)$/.test(v.sport)){var tt=el("p","subtitle");if(v.timetable){var ta=el("a","","⏱️ 종목별 시간표 보기");ta.href=v.timetable;ta.target="_blank";ta.rel="noopener noreferrer";tt.appendChild(ta)}else{tt.textContent="⏱️ 종목별 시간표는 보통 대회 며칠 전에 공개됩니다. 대회 1주 전부터 찾아 여기에 링크를 붙입니다."}body.appendChild(tt)}
 var place=(v.location&&!/미확인/.test(v.location))?v.location:(v.home||v.org||"");if(place){var q=place+(/,\s*(CO|Colorado)\b/i.test(place)?"":", Colorado");var f=el("iframe","map");f.src="https://maps.google.com/maps?q="+encodeURIComponent(q)+"&z=14&output=embed";f.loading="lazy";f.title="경기 장소 지도";f.setAttribute("referrerpolicy","no-referrer-when-downgrade");body.appendChild(f);var act=el("div","pop-act");var g1=el("a","to-place btn1","📍 구글지도에서 보기");var g2=el("a","to-dir btn2","🚗 길찾기");[g1,g2].forEach(function(a){a.target="_blank";a.rel="noopener noreferrer";act.appendChild(a)});body.appendChild(act);linkPlace(body,{location:place,lat:v.lat,lng:v.lng})}
 var link=node("official");link.href=v.url||"#";link.hidden=!v.url;node("modal").showModal()}
var gmap=null,glayer=null,COLORS={elementary:"#e8833a",middle:"#8e44ad",high:"#2c6fd1",university:"#2e9e5b",minor:"#d4a017",pro:"#c0392b",event:"#8b5a2b",combat:"#5b2c83",unknown:"#7f8c8d"},GL={elementary:"초등",middle:"중등",high:"고등",university:"대학",minor:"프로 2군",pro:"프로 1군",event:"축제",combat:"아마추어 대회",unknown:"미분류"};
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
 glayer.clearLayers();var list=state.selected?items.filter(function(a){return a.date===state.selected}):items;var groups={},off=0;
 list.forEach(function(v){if(typeof v.lat!=="number"||v.lat<37||v.lat>41.1||v.lng<-109.1||v.lng>-102){off++;return}var k=v.lat+","+v.lng;(groups[k]=groups[k]||[]).push(v)});
 var pts=[];Object.keys(groups).forEach(function(k){var g=groups[k],v=g[0],n=g.length,size=Math.min(22+n*2,44);pts.push([v.lat,v.lng]);
  var html=document.createElement("div");html.innerHTML=popHtml(g);linkPlace(html,v);
  var icon=L.divIcon({className:"",iconSize:[size,size],html:'<div class="pin" style="width:'+size+'px;height:'+size+'px;background:'+COLORS[v.grade]+'">'+n+"</div>"});
  L.marker([v.lat,v.lng],{icon:icon,title:v.location}).bindPopup(html,{maxWidth:320}).addTo(glayer)});
 if(pts.length)gmap.fitBounds(pts,{padding:[30,30],maxZoom:13});
 node("map-title").textContent=(state.selected?state.selected+" ":"")+"경기 장소 "+pts.length+"곳 · "+(list.length-off)+"경기";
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
function mapGroups(items){var list=state.selected?items.filter(function(a){return a.date===state.selected}):items;var groups={},off=0;
 list.forEach(function(v){if(typeof v.lat!=="number"||v.lat<37||v.lat>41.1||v.lng<-109.1||v.lng>-102){off++;return}var k=v.lat+","+v.lng;(groups[k]=groups[k]||[]).push(v)});return {list:list,groups:groups,off:off}}
function popHtml(g){var v=g[0],n=g.length,A='target="_blank" rel="noopener noreferrer"';return '<div class="pop"><b class="place-name">'+esc(v.location)+'</b><div class="pop-act"><a class="to-place btn1" '+A+' href="#">📍 구글지도에서 보기</a><a class="to-dir btn2" '+A+' href="#">🚗 길찾기</a></div><ul>'+g.slice(0,8).map(function(x){return'<li><a class="to-place" '+A+' href="#">'+esc(x.date.slice(5)+" "+x.time+" · "+GL[x.grade]+" · "+x.title)+"</a></li>"}).join("")+"</ul>"+(n>8?"외 "+(n-8)+"경기":"")+"</div>"}
function mapNote(pts,m){node("map-title").textContent=(state.selected?state.selected+" ":"")+"경기 장소 "+pts+"곳 · "+(m.list.length-m.off)+"경기";
 node("map-note").textContent="숫자는 그 장소의 경기 수입니다. 핀을 누르면 경기 목록과 구글지도 링크가 나옵니다."+(m.off?" 지도 밖(콜로라도 밖 원정·장소 미확인) "+m.off+"경기는 빠져 있습니다.":"")+useText()}
function paintGoogle(items){var G=google.maps;if(!gm){var box=node("gmap");box.replaceChildren();gm=new G.Map(box,{center:{lat:39.92,lng:-105.0},zoom:10,mapTypeControl:false,streetViewControl:false,gestureHandling:"cooperative"});gmInfo=new G.InfoWindow()}
 gmMarks.forEach(function(m){m.setMap(null)});gmMarks=[];var m=mapGroups(items),b=new G.LatLngBounds(),n=0;
 Object.keys(m.groups).forEach(function(k){var g=m.groups[k],v=g[0];n++;b.extend({lat:v.lat,lng:v.lng});
  var mk=new G.Marker({map:gm,position:{lat:v.lat,lng:v.lng},title:v.location,label:{text:String(g.length),color:"#fff",fontWeight:"800",fontSize:"12px"},
   icon:{path:G.SymbolPath.CIRCLE,scale:Math.min(11+g.length,22),fillColor:COLORS[v.grade],fillOpacity:1,strokeColor:"#fff",strokeWeight:2}});
  mk.addListener("click",function(){var box=document.createElement("div");box.innerHTML=popHtml(g);linkPlace(box,v);gmInfo.setContent(box);gmInfo.open({map:gm,anchor:mk})});gmMarks.push(mk)});
 if(n===1){gm.setCenter(b.getCenter());gm.setZoom(13)}else if(n)gm.fitBounds(b,40);mapNote(n,m)}
node("locate").onclick=function(){if(!navigator.geolocation)return;navigator.geolocation.getCurrentPosition(function(p){var c=[p.coords.latitude,p.coords.longitude];if(gm){var me=new google.maps.Marker({map:gm,position:{lat:c[0],lng:c[1]},title:"내 위치",icon:{path:google.maps.SymbolPath.CIRCLE,scale:8,fillColor:"#e0245e",fillOpacity:1,strokeColor:"#fff",strokeWeight:3}});gm.setCenter(me.getPosition());gm.setZoom(11);return}if(!gmap)return;L.circleMarker(c,{radius:9,color:"#fff",weight:3,fillColor:"#e0245e",fillOpacity:1}).bindPopup("내 위치").addTo(gmap);gmap.setView(c,11)},function(){node("map-note").textContent="위치 권한이 없어 내 위치를 표시하지 못했습니다."})};
function render(){
 var items=filtered().sort(function(a,b){return a.date.localeCompare(b.date)||a.time.localeCompare(b.time)});
 node("status").textContent=state.loading?"경기 일정 확인 중…":"현재 필터: "+items.length+"경기";
 node("period").textContent=label(state.month)+" — "+label(monthAdd(state.month,1));
 var root=node("months");root.replaceChildren();root.appendChild(monthView(state.month,items));root.appendChild(monthView(monthAdd(state.month,1),items));paintList(items);paintMap(items)}
async function load(){state.loading=true;render();try{
 var res=await fetch("/sports/events?k="+encodeURIComponent(KEYK)+"&month="+encodeURIComponent(state.month),{cache:"no-store"});if(!res.ok)throw Error("HTTP "+res.status);
 var payload=await res.json();if(!payload.ok)throw Error(payload.error||"자료 조회 실패");
 state.data=payload.events||[];paintGrades();state.kinds=Array.from(new Set(state.data.map(a=>a.sport).filter(Boolean))).sort();state.sports=state.sports.filter(function(x){return state.kinds.indexOf(x)>=0});paintSports();
 node("source-note").textContent=payload.limit_reached?"자료가 많아 일부만 표시됨 · 업데이트 "+payload.generated_at.slice(0,10):"수집된 경기 "+state.data.length+"건 · "+payload.generated_at.slice(0,10)+" 조회";
 }catch(e){state.data=[];node("source-note").textContent="자료 불러오기 실패: "+e.message+" · 새로고침 후 다시 시도해 주세요";}finally{state.loading=false;render()}}
function paintSports(){var root=node("sports");root.replaceChildren();var all=el("button","chip"+(state.sports.length?"":" selected"),"전체");all.type="button";all.onclick=function(){state.sports=[];paintSports();render()};root.appendChild(all);var ck=(state.kinds||[]).filter(function(k){return COMBAT.indexOf(k)>=0});if(ck.length){var allOn=ck.every(function(k){return state.sports.indexOf(k)>=0});var cb=el("button","chip"+(allOn?" selected":""),"🥋 격투기 묶음("+ck.length+")");cb.type="button";cb.title=ck.join("·");cb.setAttribute("aria-pressed",allOn);cb.onclick=function(){if(allOn)state.sports=state.sports.filter(function(k){return ck.indexOf(k)<0});else ck.forEach(function(k){if(state.sports.indexOf(k)<0)state.sports.push(k)});paintSports();render()};root.appendChild(cb)}(state.kinds||[]).forEach(function(k){var on=state.sports.indexOf(k)>=0,b=el("button","chip"+(on?" selected":""),k);b.type="button";b.setAttribute("aria-pressed",on);b.onclick=function(){var i=state.sports.indexOf(k);if(i>=0)state.sports.splice(i,1);else state.sports.push(k);paintSports();render()};root.appendChild(b)})}
node("prev").onclick=function(){state.month=monthAdd(state.month,-1);state.selected="";history.replaceState(null,"","?k="+encodeURIComponent(KEYK)+"&month="+state.month);load()};
node("next").onclick=function(){state.month=monthAdd(state.month,1);state.selected="";history.replaceState(null,"","?k="+encodeURIComponent(KEYK)+"&month="+state.month);load()};
node("reset").onclick=function(){state.month=currentMonth();state.selected="";history.replaceState(null,"","?k="+encodeURIComponent(KEYK));load()};
node("close").onclick=function(){node("modal").close()};
paintGrades();setChips("prices",prices,"price");
var urlMonth=new URLSearchParams(location.search).get("month");state.month=/^\d{4}-(0[1-9]|1[0-2])$/.test(urlMonth||"")?urlMonth:currentMonth();load();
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
