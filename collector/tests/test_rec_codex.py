"""맥북 Codex 추천 판정 경로: 수집 실행은 추천 대기(await_rec)로 넘기고, 판정기가 판정·등록·완료한다. 오래 남으면 Claude 가 대신."""
import json

import pytest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import ai
import run
from conftest import FakeAPI, FakeClient
from test_run import CLAY, reply_for, world  # noqa: F401  (pytest fixture 재사용)


def rec_json(n, level="push"):
    return json.dumps({"items": [{"index": i, "level": level, "bot": "kids", "category": "class", "score": 70, "title_ko": f"행사 {i}",
                                  "summary_ko": "요약", "highlights": [], "reason": "이유", "special_reason": "한정 체험" if level == "push" else "",
                                  "special_basis": "rare_one_off" if level == "push" else "none", "evidence_quote": "Kids Clay Workshop" if level == "push" else "", "usual_alternative": "",
                                  "blockers": []} for i in range(n)]})


def codex_on(monkeypatch, fallback=180):
    real = run.load

    def load(name):
        d = real(name)
        if name == "models.json":
            # 추천 대기 경로만 본다(추출은 수집 실행이). 맥북 추출 시 GitHub 이 오래된 것만 가져가는 것은 test_github_takes_only_old_items_while_mac_extracts
            d["recommend_codex"] = {**d["recommend_codex"], "enabled": True, "mac_extract": False, "fallback_minutes": fallback}
        return d
    monkeypatch.setattr(run, "load", load)


def handed(world, monkeypatch, tmp_path):
    codex_on(monkeypatch)
    called = []
    monkeypatch.setattr(ai, "recommend", lambda *a, **k: called.append(1))
    api = FakeAPI()
    rep = run.main(["--out", str(tmp_path / "r.json")], client=FakeClient([reply_for([CLAY])]), api=api)
    assert not called, "수집 실행에서는 추천 판정을 하지 않음"
    assert not api.enqueued, "판정 전에는 Worker 에 등록하지 않음(발송 안 됨)"
    rows = [r for r in api._mem.values() if r["status"] == "await_rec"]
    assert len(rows) == 1 and rows[0]["result"][0]["url"] == CLAY and rows[0]["result"][0].get("rec_level") is None
    assert rep["metrics"]["await_rec"] == 1
    assert rep["stages"]["rec_fallback"]["ok"] and rep["stages"]["rec_fallback"].get("rows", 0) == 0, "방금 넘긴 것은 대신 판정하지 않음"
    return api


def test_codex_mode_hands_events_to_await_rec_without_claude_recommend(world, monkeypatch, tmp_path):
    handed(world, monkeypatch, tmp_path)


def test_runner_processes_await_rec_enqueues_and_marks_done(world, monkeypatch, tmp_path):
    api = handed(world, monkeypatch, tmp_path)
    rows = api.queue_take_rec(60)
    seen = {}

    def fake_run(cmd, input, **k):
        seen["cmd"], seen["prompt"] = cmd, input
        open(cmd[cmd.index("-o") + 1], "w").write(rec_json(1))
        return SimpleNamespace(returncode=0, stdout="", stderr="")
    cfg = {"recommend_codex": {"model": "gpt-6.2-sol", "effort": "low", "batch": 20, "parallel": 1}}
    out = ai.process_await_rec(api, rows, lambda items: ai.recommend_codex(cfg, items, "2026-11-25", run=fake_run), found_by="mac_codex")
    assert out["events"] == 1 and out["levels"] == {"push": 1}
    assert api.enqueued[-1]["rec_level"] == "push" and api.enqueued[-1]["found_by"] == "mac_codex"
    assert [r["status"] for r in api._mem.values()] == ["done"]
    assert "-m" in seen["cmd"] and "gpt-6.2-sol" in seen["cmd"] and 'model_reasoning_effort="low"' in seen["cmd"]
    assert "=== SYSTEM ===" in seen["prompt"] and "Kids Clay" in seen["prompt"]


def test_codex_failure_keeps_rows_waiting(world, monkeypatch, tmp_path):
    api = handed(world, monkeypatch, tmp_path)
    rows = api.queue_take_rec(60)
    cfg = {"recommend_codex": {"model": "m", "effort": "low", "batch": 20, "parallel": 1}}
    bad = lambda cmd, input, **k: SimpleNamespace(returncode=1, stdout="", stderr="usage limit")  # noqa: E731
    out = ai.process_await_rec(api, rows, lambda items: ai.recommend_codex(cfg, items, "2026-11-25", run=bad))
    assert out["events"] == 0 and out["missing_rows"] == 1
    assert [r["status"] for r in api._mem.values()] == ["await_rec"], "실패하면 대기 상태 그대로(나중에 다시)"
    assert not [e for e in api.enqueued if e.get("url") == CLAY]


def test_fallback_uses_claude_for_old_await_rec(world, monkeypatch, tmp_path):
    api = handed(world, monkeypatch, tmp_path)
    for r in api._mem.values():
        r["updated_at"] = datetime.now(timezone.utc) - timedelta(hours=5)
    got = []

    def fake_rec(client, cfg, items, today, usage, batch_wait_min=None):
        got.append(len(items))
        return ai.RecommendOutcome(recs={i: ai.Recommendation(**json.loads(rec_json(1, "interest"))["items"][0]) for i in range(len(items))})
    monkeypatch.setattr(ai, "recommend", fake_rec)
    rep = run.main(["--out", str(tmp_path / "r2.json"), "--mode", "light"], client=FakeClient([]), api=api)
    assert got == [1]
    assert rep["stages"]["rec_fallback"]["events"] == 1
    assert api.enqueued[-1]["rec_level"] == "interest"
    assert [r["status"] for r in api._mem.values()] == ["done"]


@pytest.mark.real_recommend
def test_mac_runner_extracts_queued_with_codex_client(world, monkeypatch, tmp_path):
    """크레딧 소진 기간: 맥북 판정기가 추출 전 항목을 같은 수집 코드 + Codex 대역으로 처리(추출 → 추천 → 등록)."""
    import rec_runner
    from conftest import ev
    api = FakeAPI()
    # 수집 실행이 크레딧 소진으로 추출 못 하고 대기열에 둔 상태를 만든다(--no-ai)
    run.main(["--out", str(tmp_path / "r.json"), "--no-ai"], client=FakeClient([]), api=api)
    assert [r["status"] for r in api._mem.values()] == ["queued"]
    calls = []

    def fake_run(cmd, input, **k):
        out = cmd[cmd.index("-o") + 1]
        if "You turn raw web items" in input:
            calls.append("extract")
            body = {"results": [json.loads(ai.EntryResult(index=0, relevant=True, reason="", events=[ev(title="Kids Clay Workshop", url=CLAY)]).model_dump_json())]}
        else:
            calls.append("recommend")
            body = json.loads(rec_json(1))
        open(out, "w").write(json.dumps(body))
        return SimpleNamespace(returncode=0, stdout="", stderr="")
    cfg = json.loads((rec_runner.ROOT / "config/models.json").read_text())
    client = ai.CodexClient(cfg["recommend_codex"], run=fake_run)
    rep = rec_runner.extract_queued(cfg, api, client, 60)
    client.close()
    assert calls == ["extract", "recommend"]
    assert rep["metrics"]["ai_items"] == 1 and rep["metrics"]["events_out"] == 1
    assert api.enqueued[-1]["url"] == CLAY and api.enqueued[-1]["rec_level"] == "push"
    assert [r["status"] for r in api._mem.values()] == ["done"]


def test_codex_failure_in_extract_retries_item_not_crash(world, monkeypatch, tmp_path):
    import rec_runner
    api = FakeAPI()
    run.main(["--out", str(tmp_path / "r.json"), "--no-ai"], client=FakeClient([]), api=api)
    bad = lambda cmd, input, **k: SimpleNamespace(returncode=1, stdout="", stderr="rate limit")  # noqa: E731
    cfg = json.loads((rec_runner.ROOT / "config/models.json").read_text())
    rep = rec_runner.extract_queued(cfg, api, ai.CodexClient(cfg["recommend_codex"], run=bad), 60)
    assert rep["stages"]["ai"]["ok"] and rep["metrics"]["ai_failed"] == 1
    assert [r["status"] for r in api._mem.values()] == ["queued"]


def test_credit_exhausted_releases_without_using_retry(world, monkeypatch, tmp_path):
    from conftest import credit_error
    api = FakeAPI()
    c = FakeClient([credit_error])
    run.main(["--out", str(tmp_path / "r.json")], client=c, api=api)
    r = list(api._mem.values())[0]
    assert r["status"] == "queued" and r["attempts"] == 0, "크레딧 소진은 시도 횟수를 쓰지 않음"


class _PeekAPI:
    def __init__(self, rows):
        self.rows, self.sent = rows, []

    def ai_health(self):
        return {"failing_since": (datetime.now(timezone.utc) - timedelta(hours=40)).isoformat()}

    def queue_peek(self, limit):
        return self.rows

    def unverified(self, items, outage_hours, pending):
        self.sent.append(items)
        return {"sent": 1}


def _fallback(rows, mac=True):
    api = _PeekAPI(rows)
    me = SimpleNamespace(api=api, models={"recommend_codex": {"enabled": mac, "mac_extract": mac, "fallback_minutes": 180}})
    return run.Run.fallback(me), api


def test_no_unverified_notice_while_mac_codex_keeps_up():
    fresh = (datetime.now(timezone.utc) - timedelta(minutes=20)).isoformat()
    rows = [{"source_id": "jeffco", "url": "https://x.org/e/1", "title": "[상세 변경] a", "first_seen": fresh}]
    out, api = _fallback(rows)
    assert out == {"needed": False, "reason": "mac_codex_keeping_up"} and not api.sent
    out, api = _fallback(rows, mac=False)
    assert out["needed"] and api.sent, "맥북 판정기를 안 쓰면 예전처럼 보냄"


def test_unverified_notice_resumes_when_queue_gets_old():
    old = (datetime.now(timezone.utc) - timedelta(hours=5)).isoformat()
    fresh = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    rows = [{"source_id": "s", "url": "https://x.org/1", "title": "old", "first_seen": old},
            {"source_id": "s", "url": "https://x.org/2", "title": "new", "first_seen": fresh}]
    out, api = _fallback(rows)
    assert out["needed"] and [i["title"] for i in api.sent[0]] == ["old"]


def test_requeued_item_with_old_first_seen_is_not_old():
    """상세 변경으로 방금 다시 들어온 항목은 first_seen 이 오래돼도 경보 대상이 아니다(12-02 visitgolden 오경보)."""
    now = datetime.now(timezone.utc)
    rows = [{"source_id": "visitgolden", "url": "https://x.org/e/1", "title": "[상세 변경] a",
             "first_seen": (now - timedelta(days=6)).isoformat(), "updated_at": (now - timedelta(minutes=2)).isoformat()}]
    out, api = _fallback(rows)
    assert out == {"needed": False, "reason": "mac_codex_keeping_up"} and not api.sent
    rows[0]["updated_at"] = (now - timedelta(hours=5)).isoformat()
    out, api = _fallback(rows)
    assert out["needed"] and api.sent, "다시 들어온 뒤로도 오래 남으면 보냄"


def test_github_takes_only_old_items_while_mac_extracts(world, monkeypatch):
    """맥북 Codex 가 추출을 맡는 동안 GitHub(Claude API)은 fallback_minutes 넘게 밀린 항목만 처리한다(2026-12-07, 크레딧 절약)."""
    real = run.load

    def load(name):
        d = real(name)
        if name == "models.json":
            d["recommend_codex"] = {**d["recommend_codex"], "enabled": True, "mac_extract": True, "fallback_minutes": 180}
            d["discover"]["enabled"] = False
        return d
    monkeypatch.setattr(run, "load", load)
    api = FakeAPI()
    c = FakeClient([reply_for])
    run.main([], client=c, api=api)
    assert not c.messages.calls, "맥북이 따라가는 중인 새 항목을 Claude 로 처리함"
    assert any(r["status"] == "queued" and r["attempts"] == 0 for r in api._mem.values())
    old = (datetime.now(timezone.utc) - timedelta(minutes=200)).isoformat()
    for r in api._mem.values():
        r["updated_at"] = old
    run.main(["--mode", "light"], client=c, api=api)
    assert c.messages.calls, "맥북이 밀려 오래된 항목은 Claude 로 대신 처리해야 함"


# ---------------------------------------------------------------- 맥북 Codex 발굴(2026-12-07)
def _codex_discover_run(payload, seen):
    def fake_run(cmd, input=None, **k):
        seen.append(cmd)
        out = cmd[cmd.index("-o") + 1]
        open(out, "w").write(json.dumps(payload))
        return SimpleNamespace(returncode=0, stdout="", stderr="")
    return fake_run


def test_discover_codex_uses_search_and_drops_dead_known_and_past_urls():
    payload = {"sources": [{"url": "https://www.thorntonco.gov/rec", "name": "Thornton Rec", "reason": "r", "bots": ["kids"]},
                           {"url": "https://known.org/cal", "name": "known", "reason": "r", "bots": ["kids"]},
                           {"url": "https://made-up.example/x", "name": "fake", "reason": "r", "bots": ["kids"]}],
               "events": [{"url": "https://www.scfd.org/free-days", "title": "Free day", "date": "2027-01-10", "why": "w"},
                          {"url": "https://www.scfd.org/old", "title": "Old", "date": "2026-01-10", "why": "w"}]}
    seen = []
    out = ai.discover_codex({"model": "m", "bin": "/x/codex"}, {"codex_effort": "medium"}, "kids", ["https://known.org/cal"], "2026-12-07",
                            run=_codex_discover_run(payload, seen), alive=lambda u: "made-up" not in u)
    cmd = seen[0]
    assert cmd[:3] == ["/x/codex", "--search", "exec"] and "--ignore-user-config" in cmd and 'model_reasoning_effort="medium"' in cmd
    assert [s["url"] for s in out["sources"]] == ["https://www.thorntonco.gov/rec"]
    assert [e["url"] for e in out["events"]] == ["https://www.scfd.org/free-days"]


def test_discover_codex_uses_discover_model_and_falls_back_when_unsupported():
    payload = {"sources": [], "events": [{"url": "https://www.scfd.org/free-days", "title": "Free day", "date": "2027-01-10", "why": "w"}]}
    ok, seen = _codex_discover_run(payload, []), []

    def old_codex(cmd, input=None, **k):   # ChatGPT 앱 속 codex 가 옛 버전일 때(2026-12-12 실제 오류 문구)
        seen.append(cmd)
        if cmd[cmd.index("-m") + 1] == "gpt-6.3-astra":
            return SimpleNamespace(returncode=1, stdout="", stderr="ERROR: The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.")
        return ok(cmd, input)
    out = ai.discover_codex({"model": "gpt-6.2-sol", "bin": "/x/codex"}, {"codex_model": "gpt-6.3-astra"}, "kids", [], "2026-12-12",
                            run=old_codex, alive=lambda u: True)
    assert [c[c.index("-m") + 1] for c in seen] == ["gpt-6.3-astra", "gpt-6.2-sol"]
    assert [e["url"] for e in out["events"]] == ["https://www.scfd.org/free-days"]
    seen.clear()
    ai.discover_codex({"model": "gpt-6.2-sol", "bin": "/x/codex"}, {"codex_model": "gpt-6.3-astra"}, "kids", [], "2026-12-12",
                      run=_codex_discover_run(payload, seen), alive=lambda u: True)
    assert [c[c.index("-m") + 1] for c in seen] == ["gpt-6.3-astra"], "새 codex 면 한 번에 6.3 Astra 로"

    def limit(cmd, input=None, **k):       # 사용 한도 등 다른 오류는 다시 돌지 않고 그대로 실패
        seen.append(cmd)
        return SimpleNamespace(returncode=1, stdout="", stderr="usage limit reached")
    seen.clear()
    with pytest.raises(ai.CodexError):
        ai.discover_codex({"model": "gpt-6.2-sol", "bin": "/x/codex"}, {"codex_model": "gpt-6.3-astra"}, "kids", [], "2026-12-12",
                          run=limit, alive=lambda u: True)
    assert len(seen) == 1


def test_url_alive_keeps_bot_blocked_drops_missing():
    import httpx
    codes = {"https://a.org/403": 403, "https://a.org/404": 404, "https://a.org/410": 410, "https://a.org/ok": 200}
    client = httpx.Client(transport=httpx.MockTransport(lambda req: httpx.Response(codes[str(req.url)])))
    assert [u for u in codes if ai.url_alive(u, client)] == ["https://a.org/403", "https://a.org/ok"]
    assert not ai.url_alive("not a url", client)


def test_github_skips_claude_discover_when_mac_done(world, monkeypatch):
    real = run.load

    def load(name):
        d = real(name)
        if name == "models.json":
            d["discover"] = {**d["discover"], "enabled": True, "engine": "codex"}
        return d
    monkeypatch.setattr(run, "load", load)
    monkeypatch.setattr(ai, "discover", lambda *a, **k: (_ for _ in ()).throw(AssertionError("Claude 발굴이 돌았음")))
    api = FakeAPI()
    monkeypatch.setattr(api, "discover_mac_done", lambda date: True, raising=False)
    rep = run.main([], client=FakeClient([reply_for]), api=api)
    assert rep["stages"]["discover"].get("skipped") == "mac_codex_done"


def test_github_runs_claude_discover_when_mac_not_done(world, monkeypatch):
    real = run.load

    def load(name):
        d = real(name)
        if name == "models.json":
            d["discover"] = {**d["discover"], "enabled": True, "engine": "codex"}
        return d
    monkeypatch.setattr(run, "load", load)
    called = []
    monkeypatch.setattr(ai, "discover", lambda *a, **k: called.append(1) or {"sources": [], "events": [], "queries": [], "result_urls": 0})
    api = FakeAPI()
    monkeypatch.setattr(api, "discover_mac_done", lambda date: False, raising=False)
    run.main([], client=FakeClient([reply_for]), api=api)
    assert called, "맥북 발굴이 없는 날 Claude 가 대신 돌아야 함"


def test_mac_discover_once_per_day_and_marks_done(tmp_path, monkeypatch):
    import rec_runner
    cfg = json.loads((rec_runner.ROOT / "config/models.json").read_text())
    calls, done = [], []
    monkeypatch.setattr(ai, "discover_codex", lambda c, dcfg, theme, known, today, run=None, alive=None: calls.append(theme) or
                        {"sources": [{"url": "https://new.org/cal", "name": "n", "reason": "r", "bots": ["kids"]}],
                         "events": [{"url": "https://new.org/e1", "title": "E1", "date": None, "why": "w"}], "queries": [], "result_urls": 2})
    import run as runmod
    monkeypatch.setattr(runmod, "fetch_detail", lambda e, c, chars=3000: (setattr(e, "text", "Event Jan 5, 2027") or True))
    api = FakeAPI()
    monkeypatch.setattr(api, "discover_done", lambda date, summary: done.append((date, summary)), raising=False)
    state = tmp_path / "discover_done"
    client = ai.CodexClient(cfg["recommend_codex"])
    out = rec_runner.discover_mac(cfg, api, client, "2026-12-07", state)
    assert out["done"] and done and done[0][0] == "2026-12-07" and state.read_text().strip() == "2026-12-07"
    assert len(calls) == 4 and any(r["url"] == "https://new.org/e1" for r in api._mem.values())
    assert rec_runner.discover_mac(cfg, api, client, "2026-12-07", state) is None and len(calls) == 4   # 같은 날 두 번 안 함


def test_mac_discover_mostly_failed_does_not_mark_done(tmp_path, monkeypatch):
    import rec_runner
    cfg = json.loads((rec_runner.ROOT / "config/models.json").read_text())
    monkeypatch.setattr(ai, "discover_codex", lambda *a, **k: (_ for _ in ()).throw(ai.CodexError("usage limit")))
    api = FakeAPI()
    done = []
    monkeypatch.setattr(api, "discover_done", lambda date, summary: done.append(date), raising=False)
    out = rec_runner.discover_mac(cfg, api, ai.CodexClient(cfg["recommend_codex"]), "2026-12-07", tmp_path / "s")
    assert not out["done"] and not done, "실패한 날은 GitHub 이 Claude 로 대신 돌게 표시하지 않아야 함"


@pytest.mark.parametrize("ai_failed,detail_failed,rc", [(2, 2, 0), (3, 2, 1), (2, 0, 1)])
def test_runner_does_not_fail_when_only_unreadable_details_remain(monkeypatch, ai_failed, detail_failed, rc):
    """상세 페이지를 못 읽은 항목만 남은 회차는 Codex 실패가 아니다(2026-12-21 맥북 점검: 같은 2건으로 종료코드 1 반복)."""
    import rec_runner
    api = SimpleNamespace(dry_run=False, queue_take_rec=lambda *a, **k: [])
    monkeypatch.setattr(rec_runner.WorkerAPI, "rec_runner_from_env", staticmethod(lambda: api))
    monkeypatch.setattr(ai, "CodexClient", lambda *a, **k: SimpleNamespace(close=lambda: None))
    metrics = {"ai_items": 0, "ai_failed": ai_failed, "ai_deferred": 0, "events_out": 0, "outbox": 0, "rec_push": 0,
               "rec_interest": 0, "rec_none": 0, "detail_missing": detail_failed, "detail_failed": detail_failed}
    monkeypatch.setattr(rec_runner, "extract_queued", lambda *a, **k: {"stages": {"ai": {"ok": True, "taken": 2}, "enqueue": {"ok": True}},
                                                                       "metrics": dict(metrics), "alerts": []})
    assert rec_runner.main(["--no-discover"]) == rc
