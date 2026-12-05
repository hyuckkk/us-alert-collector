import json
from datetime import datetime, timedelta, timezone

import fetch
from fetch import aside_key, fetch_aside

SRC = {"id": "zoo-test", "type": "html", "url": "https://denverzoo.org/events/", "via": "aside"}


def _write(tmp, read_at, ok=True, html=None):
    snap = {"id": "zoo-test", "url": SRC["url"], "read_at": read_at.strftime("%Y-%m-%dT%H:%M:%SZ"), "ok": ok, "error": "" if ok else "blocked",
            "html": html or '<a href="https://denverzoo.org/events/zoo-lights">Zoo Lights family night</a>'
                            '<a href="https://denverzoo.org/about">About us page link</a>'}
    (tmp / "zoo-test.json").write_text(json.dumps(snap))
    (tmp / "detail").mkdir(exist_ok=True)


def test_reads_links_and_detail(tmp_path):
    _write(tmp_path, datetime.now(timezone.utc))
    (tmp_path / "detail" / f"{aside_key('https://denverzoo.org/events/zoo-lights')}.txt").write_text(
        "Menu Home Zoo Lights family night Dec 12, 2026 5:00 pm Tickets $25 ages 3+")
    r = fetch_aside(SRC, tmp_path)
    assert r.ok and [e.url for e in r.entries] == ["https://denverzoo.org/events/zoo-lights"]
    e = r.entries[0]
    assert "Dec 12, 2026" in e.text and e.extra["detail_ok"]


def test_stale_or_blocked_snapshot_fails(tmp_path):
    _write(tmp_path, datetime.now(timezone.utc) - timedelta(hours=fetch.ASIDE_MAX_AGE_H + 1))
    assert not fetch_aside(SRC, tmp_path).ok
    _write(tmp_path, datetime.now(timezone.utc), ok=False)
    r = fetch_aside(SRC, tmp_path)
    assert not r.ok and "blocked" in r.error


def test_missing_snapshot(tmp_path):
    assert fetch_aside(SRC, tmp_path).error == "aside snapshot missing"


def test_page_change_mode(tmp_path):
    _write(tmp_path, datetime.now(timezone.utc), html="<div>Candlelight Walk Friday Dec 4, 2026 at 6 pm free</div>")
    r = fetch_aside(dict(SRC, mode="page-change"), tmp_path)
    assert r.ok and len(r.entries) == 1 and "Dec 4, 2026" in r.entries[0].text


def test_links_from_subdomain_and_pages(tmp_path):
    src = {"id": "lib", "type": "html", "url": "https://www.anythinklibraries.org/events", "via": "aside"}
    snap = {"id": "lib", "url": src["url"], "read_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "ok": True,
            "final_url": src["url"], "html": "",
            "links": [["https://events.anythinklibraries.org/event/17667820", "Casa Cultura family night"],
                      ["https://other.org/event/1", "Some other event page"],
                      ["https://www.anythinklibraries.org/about", "About the library system"]]}
    (tmp_path / "lib.json").write_text(json.dumps(snap))
    r = fetch_aside(src, tmp_path)
    assert [e.url for e in r.entries] == ["https://events.anythinklibraries.org/event/17667820"]
