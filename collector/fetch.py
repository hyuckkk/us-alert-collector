"""무토큰 수집: 정보원을 프로그램이 조회해 항목(Entry)으로 바꾼다. AI 를 쓰지 않는다.

지원 형식: rss/atom, ical, json(경로 매핑), html(새 링크 또는 페이지 변경), gnews(Google News RSS 검색).
"""
from __future__ import annotations

import datetime as _dt
import email.utils
import hashlib
import html as html_lib
import json
import re
import urllib.parse
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser

import httpx
import os
import subprocess
import threading

USER_AGENT = "Mozilla/5.0 (compatible; us-alert-collector/1.0; +https://github.com/hyuckkk/us-alert-collector)"
TIMEOUT = 25.0
MAX_BYTES = 3_000_000
# html 정보원에 link_pattern 이 없을 때 쓰는 기본 거르기: 행사·강좌·소식으로 보이는 주소만 남겨 메뉴 링크를 뺀다
EVENTISH = re.compile(r"/(events?|calendar|programs?|class(es)?|camps?|activit|exhibit|news|release|register|tickets?|schedule|workshop|festival)", re.I)
# 행사 페이지가 아닌 버튼 주소: 달력 파일 내려받기(ical)·지난 행사 보기(2026-12-29 보류 56건 중 7건)
NOT_PAGE = re.compile(r"(^|&)((outlook-)?ical=1|eventDisplay=past)(&|$)", re.I)
TRACKING = re.compile(r"^(utm_[a-z]+|fbclid|gclid|mc_[a-z]+|_hs[a-z]+|ref)$", re.I)


@dataclass
class Entry:
    source_id: str
    url: str
    title: str
    text: str = ""
    published: str | None = None
    extra: dict = field(default_factory=dict)


@dataclass
class FetchResult:
    ok: bool
    status: int | None = None
    content_type: str = ""
    size: int = 0
    entries: list[Entry] = field(default_factory=list)
    error: str | None = None
    snippet: str = ""
    filtered: int = 0


def normalize_url(url: str, base: str | None = None) -> str:
    """추적용 파라미터와 #조각을 떼어 같은 글이 다른 주소로 두 번 잡히지 않게 한다."""
    url = html_lib.unescape(url.strip())  # 피드에 HTML 이스케이프된 주소(&amp;)가 그대로 오는 경우(13차: 경기 일정 주소 깨짐)
    if re.match(r"www\.[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(/|$)", url, re.I):
        url = "https://" + url  # 사이트가 https:// 를 빠뜨린 링크(www.hylandhillssports.com)가 엉뚱한 하위 주소로 붙던 것
    if base:
        url = urllib.parse.urljoin(base, url)
    p = urllib.parse.urlsplit(url)
    q = [(k, v) for k, v in urllib.parse.parse_qsl(p.query, keep_blank_values=True) if not TRACKING.match(k)]
    return urllib.parse.urlunsplit((p.scheme.lower(), p.netloc.lower(), p.path or "/", urllib.parse.urlencode(q), ""))


def clean_text(s: str | None, limit: int = 2000) -> str:
    s = html_lib.unescape(re.sub(r"<[^>]+>", " ", s or ""))  # 13차: WordPress JSON 제목의 &#038; &#8211; 가 그대로 남았다
    s = s.replace("\xa0", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s[:limit]


def _host(url: str) -> str:
    h = urllib.parse.urlsplit(url).netloc.lower()
    return h[4:] if h.startswith("www.") else h


# ---------------------------------------------------------------- parsers
def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_feed(xml_text: str, source_id: str, base: str) -> list[Entry]:
    root = ET.fromstring(xml_text)
    out = []
    for node in root.iter():
        name = _local(node.tag)
        if name not in ("item", "entry"):
            continue
        get = {}
        link = None
        for c in node:
            cn = _local(c.tag)
            if cn == "link":
                link = c.get("href") or (c.text or "").strip() or link
            elif cn not in get:
                get[cn] = (c.text or "").strip()
        title = clean_text(get.get("title"), 300)
        if not link or not title:
            continue
        out.append(Entry(source_id, normalize_url(link, base), title,
                         clean_text(get.get("description") or get.get("summary") or get.get("content")),
                         get.get("pubDate") or get.get("published") or get.get("updated")))
    return out


def _ics_unescape(v: str) -> str:
    return v.replace("\\n", " ").replace("\\N", " ").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")


def parse_ical(text: str, source_id: str, base: str) -> list[Entry]:
    lines = re.sub(r"\r?\n[ \t]", "", text).splitlines()  # 줄 이어붙이기(RFC 5545 folding)
    out, cur = [], None
    for ln in lines:
        if ln == "BEGIN:VEVENT":
            cur = {}
        elif ln == "END:VEVENT" and cur is not None:
            title = clean_text(cur.get("SUMMARY", ""), 300)
            if title:
                url = cur.get("URL") or f"{base}#{cur.get('UID', title)}"
                text = clean_text(" ".join(filter(None, [cur.get("LOCATION", ""), cur.get("DESCRIPTION", "")])))
                out.append(Entry(source_id, normalize_url(url, base) if cur.get("URL") else url, title, text, cur.get("DTSTART"),
                                 {"location": cur.get("LOCATION", ""), "uid": cur.get("UID")}))
            cur = None
        elif cur is not None and ":" in ln:
            k, v = ln.split(":", 1)
            cur.setdefault(k.split(";", 1)[0].upper(), _ics_unescape(v))
    return out


def _dig(obj, path: str):
    for part in path.split("."):
        if obj is None:
            return None
        obj = obj.get(part) if isinstance(obj, dict) else None
    return obj


def parse_json(data, source_id: str, base: str, mapping: dict | None) -> list[Entry]:
    if not mapping:
        return []
    # items 가 "" 이면 응답 맨 바깥이 목록(Communico eeventcaldata 등)
    items = data if (mapping["items"] == "" and isinstance(data, list)) else (_dig(data, mapping["items"]) if isinstance(data, dict) else None)
    if not isinstance(items, list):
        raise ValueError(f"json mapping: '{mapping['items']}' is not a list")
    out = []
    for it in items:
        if not isinstance(it, dict):
            continue
        title = clean_text(str(_dig(it, mapping["title"]) or ""), 300)
        url = _dig(it, mapping["url"])
        if not title or not url:
            continue
        tk = mapping.get("text")
        # text 가 목록이면 여러 칸(날짜·장소·나이 등)을 이어 붙인다
        text = " | ".join(str(_dig(it, k) or "") for k in tk if _dig(it, k)) if isinstance(tk, list) else (_dig(it, tk) if tk else "")
        if isinstance(text, (dict, list)):
            text = json.dumps(text, ensure_ascii=False)
        out.append(Entry(source_id, normalize_url(str(url), base), title, clean_text(str(text or "")),
                         str(_dig(it, mapping["date"])) if mapping.get("date") else None))
    return out


class _LinkParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links: list[tuple[str, str]] = []
        self.text: list[str] = []
        self._href = None
        self._buf: list[str] = []
        self._skip = 0
        self.base_href: str | None = None

    def handle_starttag(self, tag, attrs):
        if tag == "base" and self.base_href is None and not self._skip:
            self.base_href = dict(attrs).get("href")
        if tag in ("script", "style", "noscript", "svg"):
            self._skip += 1
        if tag == "a":
            self._href = dict(attrs).get("href")
            self._buf = []

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript", "svg") and self._skip:
            self._skip -= 1
        if tag == "a" and self._href:
            self.links.append((self._href, " ".join(self._buf)))
            self._href = None

    def handle_data(self, data):
        if self._skip:
            return
        self.text.append(data)
        if self._href is not None:
            self._buf.append(data)


def parse_html(html: str, source: dict) -> list[Entry]:
    p = _LinkParser()
    p.feed(html)
    base = source["url"]
    link_base = normalize_url(p.base_href, base) if p.base_href is not None else base
    page_text = clean_text(" ".join(p.text), 6000)
    if source.get("mode") == "page-change":
        # 페이지 본문 해시가 바뀌면 한 건으로 넘긴다. 같은 페이지 주소 + 본문 해시가 '이미 본' 판정 단위.
        # AI 에는 페이지 앞부분(메뉴)이 아니라 날짜·접수·비용 문장이 가장 많은 구간을 넘긴다(12차 시험: Thornton 접수 안내 누락).
        full = clean_text(" ".join(p.text), 20000)
        digest = hashlib.sha1(fingerprint(full)[1].encode()).hexdigest()[:12]
        return [Entry(source["id"], normalize_url(base), source.get("name", source["id"]), best_window(full, PAGE_WINDOW), None, {"page_hash": digest})]
    host = _host(base)
    pat = re.compile(source["link_pattern"]) if source.get("link_pattern") else EVENTISH
    seen, out = set(), []
    for href, label in p.links:
        label = clean_text(label, 300)
        if not href or href.startswith(("mailto:", "tel:", "javascript:")) or len(label) < 8:
            continue
        url = normalize_url(href, link_base)
        if _host(url) != host or url in seen or url.rstrip("/") == normalize_url(base).rstrip("/"):
            continue
        if NOT_PAGE.search(urllib.parse.urlsplit(url).query):
            continue
        if not pat.search(urllib.parse.urlsplit(url).path + "?" + urllib.parse.urlsplit(url).query):
            continue
        seen.add(url)
        out.append(Entry(source["id"], url, label))
    return out


# ---------------------------------------------------------------- 상세 페이지
# 행사 정보와 관련된 문장만 골라 지문을 만든다(메뉴·광고·장식 변경으로 AI 를 다시 부르지 않기 위함)
RELEVANT = re.compile(
    r"(\$\s?\d|\bfree\b|\bfee|\bprice|\bcost|regist|sign[- ]?up|deadline|enroll|waitlist|wait list|sold out|spots?\b|capacity|seats?\b|"
    r"cancel|postpone|reschedul|\bages?\b|grades?\b|\byears? old|\blocation|\bvenue|\baddress|"
    r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\b\d{1,2}/\d{1,2}(/\d{2,4})?\b|\b\d{1,2}(:\d{2})?\s?(am|pm)\b|\b20\d\d-\d\d-\d\d)",
    re.I)


def fingerprint(text: str) -> tuple[str, str]:
    """반환: (해시, 관련 문장 묶음). 관련 문장이 하나도 없으면 본문 앞부분으로 대신한다."""
    parts = re.split(r"(?<=[.!?])\s+|\s{2,}|\s[•|·]\s", text or "")
    keep = [re.sub(r"\s+", " ", p).strip().lower() for p in parts if RELEVANT.search(p)]
    basis = " | ".join(dict.fromkeys(k for k in keep if 3 < len(k) < 400)) or (text or "")[:1500].lower()
    return hashlib.sha1(basis.encode()).hexdigest()[:16], basis[:3000]


def page_text(client: httpx.Client, url: str) -> tuple[int | None, str]:
    r = client.get(url)
    if r.status_code >= 400 or not r.content:
        return r.status_code, ""
    p = _LinkParser()
    p.feed(r.content[:MAX_BYTES].decode(r.encoding or "utf-8", errors="replace"))
    return r.status_code, clean_text(" ".join(p.text), 20000)


PAGE_WINDOW = 4000


def best_window(text: str, size: int = PAGE_WINDOW) -> str:
    """긴 페이지에서 날짜·장소·비용·신청 문장이 가장 많이 모인 size 글자 구간(메뉴·바닥글 대신 본문)."""
    if len(text) <= size:
        return text
    starts = sorted({*range(0, len(text) - size + 1, 250), len(text) - size})  # 끝 구간도 후보에 넣는다
    best = max(starts, key=lambda s: (len(RELEVANT.findall(text[s:s + size])), -s))
    return text[best:best + size]


def event_body_start(text: str, title: str) -> int:
    """제목은 사이트 메뉴·이동 경로에도 나오므로 첫 위치가 아니라, 제목이 나오는 곳(최대 12곳) 중
    뒤따르는 1,500자에 날짜·장소·비용·신청 문장이 가장 많은 곳을 본문 시작으로 본다(10차 시험: 메뉴부터 잘라 날짜 누락)."""
    low, key = text.lower(), (title or "").lower()[:40]
    hits, i = [], low.find(key) if key else -1
    while i >= 0 and len(hits) < 12:
        hits.append(i)
        i = low.find(key, i + 1)
    if not hits:
        # 제목이 본문에 없으면(사이트가 다른 이름을 씀) 행사 문장이 가장 많은 구간
        w = best_window(text, 1500)
        return max(text.find(w), 0)
    return max(hits, key=lambda h: (len(RELEVANT.findall(text[h:h + 1500])), -h))


# ---------------------------------------------------------------- 맥북 Aside 로 다시 읽기
# Cloudflare 봇 확인(403)이 걸린 사이트(jeffco.us·visitgolden·cpw 등)는 프로그램 조회는 막히지만 실제 브라우저(Aside)로는 열린다(2026-12-07 확인).
# 맥북 판정기만 US_ASIDE_DETAIL 에 aside CLI 경로를 넣어 켠다. GitHub 실행에는 Aside 가 없으므로 꺼져 있다.
# artscomplex.com 은 프로그램 조회에 406 을 준다(실제 브라우저로는 열림, 2026-12-29 확인).
BROWSER_ONLY = (403, 406)
ASIDE_BIN = os.environ.get("US_ASIDE_DETAIL", "")
# Explicit operator test cap only. Regular collection yields to the next scheduled job.
ASIDE_MAX = int(os.environ.get("US_ASIDE_DETAIL_MAX") or 0) or float("inf")
ASIDE_UNTIL = float(os.environ.get("US_ASIDE_UNTIL") or "inf")
_ASIDE_LOCK = threading.Lock()                                  # Aside repl 은 동시에 여러 개 돌리면 연결이 끊긴다 → 한 장씩
_ASIDE_USED = [0]
_ASIDE_MARK = "@@ASIDE_TEXT@@"
_ASIDE_JS = """const p=await openTab(%s); let t=""; for (let i=0;i<12;i++) { await new Promise(r=>setTimeout(r,2500));
try { const ti=await p.title(); t=await p.evaluate(()=>document.body?document.body.innerText:"");
if (!/just a moment|잠시만|attention required|verify you are human|checking your browser/i.test(ti) && t.length>300) break; } catch(e) {} }
try { await closeTab(p); } catch(e) {} console.log(%s+JSON.stringify(t.slice(0,20000)));"""


def aside_enabled() -> bool:
    return bool(ASIDE_BIN)


def aside_exhausted() -> bool:
    """이번 실행의 Aside 한도를 다 썼는지. 한도 때문에 못 읽은 페이지는 항목 탓이 아니므로 시도 횟수를 쓰지 않는다."""
    return bool(ASIDE_BIN) and (_ASIDE_USED[0] >= ASIDE_MAX or datetime.now().timestamp() >= ASIDE_UNTIL)


def aside_page_text(url: str) -> str:
    """Aside 브라우저로 페이지를 열어 본문 글자를 가져온다. 꺼져 있거나 한도를 넘었거나 실패하면 빈 문자열."""
    if not ASIDE_BIN:
        return ""
    with _ASIDE_LOCK:
        if aside_exhausted():
            return ""
        _ASIDE_USED[0] += 1
        try:
            out = subprocess.run([ASIDE_BIN, "repl", _ASIDE_JS % (json.dumps(url), json.dumps(_ASIDE_MARK))],
                                 capture_output=True, text=True, timeout=110).stdout
        except (OSError, subprocess.SubprocessError):
            return ""
    for line in out.splitlines():
        if line.startswith(_ASIDE_MARK):
            try:
                text = json.loads(line[len(_ASIDE_MARK):])
            except ValueError:
                return ""
            if re.search(r"just a moment|verify you are human|attention required", text[:500], re.I):
                return ""
            return clean_text(text, 20000) if len(text) > 300 else ""
    return ""


def fetch_detail(entry: Entry, client: httpx.Client, chars: int = 4500) -> bool:
    """html 정보원의 새 링크는 링크 글자만 있으므로, 상세 페이지 본문을 가져와 AI 가 날짜·가격·연령을 볼 수 있게 한다(토큰 0)."""
    try:
        status, text = page_text(client, entry.url)
        if not text and status in BROWSER_ONLY and ASIDE_BIN:
            if aside_exhausted():
                entry.extra["detail_error"] = f"HTTP {status} (aside-cap)"
                return False
            text = aside_page_text(entry.url)
            if text:
                entry.extra["detail_via"] = "aside"
        if not text:
            entry.extra["detail_error"] = f"HTTP {status}"
            return False
        entry.extra["fingerprint"] = fingerprint(text)[0]
        start = event_body_start(text, entry.title)
        entry.text = text[start:start + chars]
        return True
    except httpx.HTTPError as e:
        entry.extra["detail_error"] = type(e).__name__
        return False


def new_client() -> httpx.Client:
    return httpx.Client(timeout=TIMEOUT, follow_redirects=True, headers={"user-agent": USER_AGENT, "accept-language": "en-US,en;q=0.8"})


# ---------------------------------------------------------------- fetch
def gnews_url(query: str) -> str:
    return "https://news.google.com/rss/search?" + urllib.parse.urlencode({"q": query, "hl": "en-US", "gl": "US", "ceid": "US:en"})


def _pub(s: str | None):
    if not s:
        return None
    try:
        return email.utils.parsedate_to_datetime(s).date()
    except (TypeError, ValueError, IndexError):
        m = re.match(r"(\d{4})-(\d{2})-(\d{2})", s)
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date() if m else None
        except ValueError:
            return None


def set_param(url: str, key: str, value) -> str:
    u = urllib.parse.urlsplit(url)
    q = [(k, v) for k, v in urllib.parse.parse_qsl(u.query, keep_blank_values=True) if k != key] + [(key, str(value))]
    return urllib.parse.urlunsplit(u._replace(query=urllib.parse.urlencode(q)))


def _post_filter(res: FetchResult, source: dict) -> FetchResult:
    # 제목으로 미리 거르기(토큰 0): 예) 대학 경기 일정에서 원정 경기·관심 밖 종목 제외
    inc = re.compile(source["include"], re.I) if source.get("include") else None
    exc = re.compile(source["exclude"], re.I) if source.get("exclude") else None
    if inc or exc:
        before = len(res.entries)
        res.entries = [e for e in res.entries if (not inc or inc.search(e.title)) and not (exc and exc.search(e.title))]
        res.filtered = before - len(res.entries)
    if source.get("max_age_days"):  # 오래된 글이 쌓인 뉴스 피드(예: RMNP 1,000건): 최근 게시글만. 게시일을 모르면 남긴다
        cut = datetime.now(timezone.utc).date() - timedelta(days=int(source["max_age_days"]))
        before = len(res.entries)
        res.entries = [e for e in res.entries if not (_pub(e.published) and _pub(e.published) < cut)]
        res.filtered = (res.filtered or 0) + before - len(res.entries)
    return res


# ---------------------------------------------------------------- 맥북 Aside 사본(2026-12-05)
# 서버에서 403 등으로 막히는 공식 페이지는 맥북 프로그램(aside_us_pages.py, AI 없음)이 Aside 브라우저로 열어
# aside/pages/<id>.json(목록의 링크·본문)과 aside/pages/detail/<해시>.txt(행사 상세 본문)로 올린다.
# "via": "aside" 정보원은 인터넷 대신 이 사본을 읽고, 나머지(추출·판정)는 다른 정보원과 똑같이 처리한다.
ASIDE_DIR = Path(__file__).resolve().parent.parent / "aside" / "pages"
ASIDE_MAX_AGE_H = 72


def _dom(url: str) -> str:
    return ".".join(_host(url).split(".")[-2:])


def aside_key(url: str) -> str:
    return hashlib.sha1(url.encode()).hexdigest()[:16]


def fetch_aside(source: dict, root: Path | None = None) -> FetchResult:
    d = root or ASIDE_DIR
    f = d / f"{source['id']}.json"
    if not f.exists():
        return FetchResult(False, error="aside snapshot missing")
    snap = json.loads(f.read_text(encoding="utf-8"))
    try:
        age_h = (datetime.now(timezone.utc) - datetime.fromisoformat(snap["read_at"].replace("Z", "+00:00"))).total_seconds() / 3600
    except (KeyError, ValueError):
        return FetchResult(False, error="aside snapshot without read_at")
    if age_h > ASIDE_MAX_AGE_H:
        return FetchResult(False, error=f"aside snapshot stale {int(age_h)}h")
    if not snap.get("ok"):
        return FetchResult(False, error="aside: " + str(snap.get("error") or "not opened")[:150])
    html = snap.get("html") or ""
    res = FetchResult(True, 200, "aside/snapshot", len(html))
    if source.get("mode") == "page-change" or "links" not in snap:
        res.entries = parse_html(html, source)
    else:
        # 맥북이 다음 페이지·더 보기까지 넘기며 모은 링크. 같은 기관 도메인(하위 주소 포함)만, 행사처럼 보이는 주소만.
        pat = re.compile(source["link_pattern"], re.I) if source.get("link_pattern") else EVENTISH
        doms = {_dom(source["url"]), _dom(snap.get("final_url") or source["url"])} | set(source.get("aside_domains", []))
        base = normalize_url(source["url"]).rstrip("/")
        seen = set()
        for href, label in snap["links"]:
            label = clean_text(label, 300)
            if len(label) < 8 or not href.startswith("http"):
                continue
            url = normalize_url(href)
            if _dom(url) not in doms or url in seen or url.rstrip("/") == base:
                continue
            sp = urllib.parse.urlsplit(url)
            if not pat.search(sp.path + "?" + sp.query):
                continue
            seen.add(url)
            res.entries.append(Entry(source["id"], url, label))
    for e in res.entries:
        if source.get("mode") == "page-change":
            continue
        df = d / "detail" / f"{aside_key(e.url)}.txt"
        if df.exists():
            text = clean_text(df.read_text(encoding="utf-8"), 20000)
            e.extra["fingerprint"] = fingerprint(text)[0]
            start = event_body_start(text, e.title)
            e.text = text[start:start + 4500]
            e.extra["detail_ok"] = True
    return res


def fetch_source(source: dict, secrets=None, probe: bool = False, client: httpx.Client | None = None) -> FetchResult:
    secrets = secrets or {}
    if source.get("via") == "aside":
        try:
            res = fetch_aside(source)
        except Exception as e:  # noqa: BLE001
            return FetchResult(False, error=f"aside {type(e).__name__}: {str(e)[:150]}")
        return _post_filter(res, source)
    url = gnews_url(source["query"]) if source["type"] == "gnews" else source["url"]
    if "{today}" in url:  # 날짜가 들어가는 달력 주소(Communico 등)는 실행일 기준으로
        url = url.replace("{today}", _dt.date.today().isoformat())
    need = source.get("requires_secret")
    if need:
        if not secrets.get(need):
            return FetchResult(False, error=f"skipped: {need} not set")
        url += ("&" if "?" in url else "?") + "api_key=" + urllib.parse.quote(secrets[need])
    own = client is None
    client = client or new_client()
    try:
        try:
            r = client.get(url)
        except httpx.TimeoutException:
            r = client.get(url)  # 시간 초과는 한 번만 다시 시도(같은 공식 정보원이 가끔 느림)
        body = r.content[:MAX_BYTES]
        ctype = r.headers.get("content-type", "").split(";")[0]
        res = FetchResult(r.status_code < 400, r.status_code, ctype, len(r.content))
        text = body.decode(r.encoding or "utf-8", errors="replace")
        if probe:
            res.snippet = clean_text(text, 600)
        if not res.ok:
            res.error = f"HTTP {r.status_code}"
            return res
        if not body.strip():
            res.ok, res.error = False, "empty body"
            return res
        sid, base = source["id"], str(r.url)
        t = source["type"]
        if t in ("rss", "gnews"):
            res.entries = parse_feed(text, sid, base)
        elif t == "ical":
            res.entries = parse_ical(text, sid, base)
        elif t == "json":
            data = json.loads(text)
            res.entries = parse_json(data, sid, base, source.get("json"))
            pg = (source.get("json") or {}).get("pages")
            if pg and res.entries:  # 13차: 첫 페이지만 읽어 CU 행사 API(60일 300건+)의 뒷부분이 빠졌다
                for n in range(int(pg.get("start", 1)) + 1, int(pg.get("start", 1)) + int(pg.get("max", 5))):
                    nxt = client.get(set_param(url, pg["param"], n))
                    more = parse_json(json.loads(nxt.content[:MAX_BYTES].decode(nxt.encoding or "utf-8", errors="replace")), sid, base,
                                      source["json"]) if nxt.status_code < 400 else []
                    seen = {e.url for e in res.entries}
                    more = [e for e in more if e.url not in seen]
                    if not more:
                        break
                    res.entries += more
            if source.get("json") and not res.entries and isinstance(data, dict) and _dig(data, source["json"]["items"]):
                res.ok, res.error = False, "json mapping matched 0 items"
        elif t == "html":
            res.entries = parse_html(text, source)
        else:
            res.ok, res.error = False, f"unknown type {t}"
        return _post_filter(res, source)
    except Exception as e:  # noqa: BLE001  정보원 하나의 이상한 응답이 실행 전체를 멈추지 않게
        return FetchResult(False, error=f"{type(e).__name__}: {str(e)[:200]}")
    finally:
        if own:
            client.close()
