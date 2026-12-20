"""맥북 Codex 판정기: ChatGPT 구독 사용량으로 미국 알림의 AI 단계를 처리한다.

소유자 결정(2026-11-25):
- 추천 판정: 수집 실행(GitHub)이 넘긴 '추천 대기(await_rec)' 행사를 Codex 로 판정해 Worker 에 등록한다.
- 추출·정밀 판정: 아직 추출 안 된 대기 항목(queued)도 맥북이 맡는다(처음엔 크레딧 소진 대비, 2026-12-07부터 평소 운영).
  수집 코드(run.py process_queue)를 그대로 쓰고, AI 호출만 Codex 대역(ai.CodexClient)으로 바꿔 끼운다.
  GitHub(Claude API)은 fallback_minutes 넘게 밀린 항목만 가져간다. 되돌리려면 recommend_codex.mac_extract 를 false.
- 발굴: 하루 한 번(덴버 날짜) Codex 웹 검색으로(discover_mac). 끝나면 Worker 에 표시 → GitHub 정규 실행이 Claude 발굴을 건너뛴다.
  되돌리려면 discover.engine 을 "claude".
- 맥북이 꺼져 오래(fallback_minutes) 남은 추천 대기는 GitHub 실행이 Claude 로 대신 판정한다(run.py rec_fallback).

필요한 환경 변수(맥북 실행 스크립트가 키체인에서 넣는다): US_WORKER_URL, REC_RUNNER_KEY(/rec/ 경로 전용 키). 관리 키는 쓰지 않는다.
공개 저장소라 이 판정기를 GitHub Actions 에서 돌리지 않는다(ChatGPT 로그인 정보를 공개 실행 환경에 두지 않음).

  python collector/rec_runner.py [--max-rounds 5] [--extract-max 60]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ai  # noqa: E402
from worker_api import WorkerAPI  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent


def mac_models(cfg: dict) -> dict:
    """맥북에서 쓸 설정: 추천은 바로(추천 대기로 넘기지 않음), 배치 없음, Codex 호출 수를 줄이려고 묶음을 크게."""
    c = cfg["recommend_codex"]
    out = {**cfg, "recommend_codex": {**c, "enabled": False}}
    out["extract"] = {**cfg["extract"], "batch": c.get("extract_batch", 15), "parallel": c.get("parallel", 2), "reserve_usd": 0}
    for st in ("judge", "recommend"):
        out[st] = {**cfg[st], "batch": c.get("batch", 30), "reserve_usd": 0, "batch_wait_min": None}
    return out


def extract_queued(cfg: dict, api: WorkerAPI, client, limit: int) -> dict:
    """추출 전 대기 항목을 수집 실행과 같은 코드로 처리(상세 조회 → 추출 → 정밀 판정 → 같은 행사 판별 → 추천 → 등록)."""
    import run
    os.environ.setdefault("ANTHROPIC_API_KEY", "codex-subscription")  # run.ai_ready 가 키 유무를 본다(실제 호출은 Codex)
    args = SimpleNamespace(mode="mac", dry_run=False, no_ai=False, only=None, max=limit, out=None, all_sources=False, usd_cap=None, trace=None)
    r = run.Run(args, client=client, api=api)
    r.models = mac_models(r.models)
    r.stage("ai", r.process_queue)
    r.stage("enqueue", r.enqueue_events)
    keep = ("ai_items", "ai_failed", "ai_deferred", "events_out", "outbox", "rec_push", "rec_interest", "rec_none", "detail_missing", "detail_failed")
    return {"stages": {k: {kk: vv for kk, vv in v.items() if kk in ("ok", "taken", "events", "error", "seconds")} for k, v in r.stages.items()},
            "metrics": {k: r.m.get(k, 0) for k in keep}, "alerts": r.alerts[-5:]}


DISCOVER_STATE = ROOT.parent / "log" / "discover_done"   # 맥북: ~/work/설정/미국알림판정/log/discover_done (덴버 날짜 한 줄)


def discover_mac(cfg: dict, api: WorkerAPI, client, today: str, state: Path = DISCOVER_STATE) -> dict | None:
    """하루 한 번(덴버 날짜) 발굴을 Codex 웹 검색으로. 끝나면 Worker 에 완료 표시 → GitHub 정규 실행이 Claude 발굴을 건너뛴다.
    주제 절반 넘게 실패하면 완료 표시를 하지 않아 GitHub 이 Claude 로 대신 돈다(2026-12-07 소유자 결정)."""
    if cfg["discover"].get("engine") != "codex" or not cfg["discover"].get("enabled"):
        return None
    try:
        if state.read_text().strip() == today:
            return None
    except OSError:
        pass
    import run
    os.environ.setdefault("ANTHROPIC_API_KEY", "codex-subscription")
    args = SimpleNamespace(mode="mac", dry_run=False, no_ai=False, only=None, max=None, out=None, all_sources=False, usd_cap=None, trace=None)
    r = run.Run(args, client=client, api=api)
    r.models = mac_models(r.models)
    srcs = [s for s in run.load("sources.json")["sources"] if s.get("enabled", True)]
    try:
        srcs += api.sources_extra()
    except Exception as e:  # noqa: BLE001
        r.alerts.append(f"승격 정보원 조회 실패: {type(e).__name__}")
    r.all_sources = srcs
    r.stage("discover", r.discover)
    d = r.stages.get("discover", {})
    themes = len(run.DAILY_THEMES) + 1 if r.models["discover"].get("daily_per_bot", True) else 1
    errors = d.get("errors", themes) if d.get("ok") and not d.get("skipped") else themes
    if errors * 2 < themes:
        r.stage("queue", r.enqueue_raw)
    ok = errors * 2 < themes and bool(r.stages.get("queue", {}).get("ok"))
    summary = {"sources": d.get("sources", 0), "events": d.get("events", 0), "errors": errors, "queued": r.m.get("queue_added", 0)}
    if ok:
        api.discover_done(today, summary)
        state.parent.mkdir(parents=True, exist_ok=True)
        state.write_text(today + "\n")
    return {**summary, "done": ok, "alerts": r.alerts[-5:]}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-rounds", type=int, default=None, help="명시적 시험에서만 회차를 지정. 평소에는 진전이 있는 동안 계속")
    ap.add_argument("--extract-max", type=int, default=None, help="시험용 추출 건수(0이면 추출 안 함). 평소에는 남은 작업을 이어서 처리")
    ap.add_argument("--no-discover", dest="discover", action="store_false", help="하루 한 번 Codex 발굴을 하지 않음")
    a = ap.parse_args(argv)
    cfg = json.loads((ROOT / "config/models.json").read_text())
    api = WorkerAPI.rec_runner_from_env()
    if api.dry_run:
        print("US_WORKER_URL / REC_RUNNER_KEY 가 없어 멈춤", file=sys.stderr)
        return 2
    today = datetime.now(ZoneInfo("America/Denver")).date().isoformat()
    total = {"rounds": 0, "rows": 0, "events": 0, "missing_rows": 0, "levels": {}}
    seen_batches = set()
    while a.max_rounds is None or total["rounds"] < a.max_rounds:
        rows = api.queue_take_rec(60, lease_minutes=60)
        if not rows:
            break
        batch = frozenset((row["key"], row.get("hash")) for row in rows)
        if batch in seen_batches:
            api.queue_result([{"key":row["key"],"status":"release"} for row in rows])
            break
        seen_batches.add(batch)
        out = ai.process_await_rec(api, rows, lambda items: ai.recommend_codex(cfg, items, today), found_by="mac_codex")
        total["rounds"] += 1
        for k in ("rows", "events", "missing_rows"):
            total[k] += out[k]
        for k, v in out["levels"].items():
            total["levels"][k] = total["levels"].get(k, 0) + v
        if out["missing_rows"] == out["rows"]:
            break  # 이번 묶음이 전부 실패(사용 한도 등): 더 꺼내지 않고 다음 실행에서 다시
    report = {"at": datetime.now().isoformat(timespec="seconds"), "await_rec": total}
    failed = bool(total["rows"]) and total["missing_rows"] == total["rows"]
    if cfg["recommend_codex"].get("mac_extract") and (a.extract_max is None or a.extract_max > 0) and not failed:
        client = ai.CodexClient(cfg["recommend_codex"])
        try:
            while True:
                part = extract_queued(cfg, api, client, a.extract_max or 60)
                stage = part["stages"].get("ai", {})
                metrics = part["metrics"]
                if "queued" not in report:
                    report["queued"] = part
                else:
                    for k,v in metrics.items():
                        report["queued"]["metrics"][k] += v
                    report["queued"]["alerts"].extend(part["alerts"])
                if (a.extract_max is not None or not stage.get("ok") or not part["stages"].get("enqueue",{}).get("ok")
                        or not stage.get("taken") or metrics["ai_items"] <= 0
                        or metrics["ai_failed"] or metrics["ai_deferred"] or metrics["detail_missing"]):
                    break
        finally:
            client.close()
        q = report["queued"]
        # 상세를 못 읽은 항목만 남아 실패한 것은 Codex 실패가 아니다(그 항목은 대기열에서 시도 횟수를 쓰다 보류로 빠짐)
        failed = failed or (q["metrics"]["ai_failed"] - q["metrics"].get("detail_failed", 0) > 0 and q["metrics"]["ai_items"] == 0)
    if a.discover:
        client = ai.CodexClient(cfg["recommend_codex"])
        try:
            report["discover"] = discover_mac(cfg, api, client, today)
        except Exception as e:  # noqa: BLE001  발굴 실패는 GitHub 이 Claude 로 대신하므로 판정기 실패로 세지 않는다
            report["discover"] = {"done": False, "error": f"{type(e).__name__}: {str(e)[:200]}"}
        finally:
            client.close()
    print(json.dumps(report, ensure_ascii=False))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
