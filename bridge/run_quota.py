"""Track live provider quota and persist the final delta for a completed turn."""

from __future__ import annotations

import asyncio
import run_host as host
import time

from run_state import SessionRun


def start_quota_tracker(broadcast, session_id: str, run: SessionRun) -> None:
    """Capture baseline provider quota and periodically broadcast live burn during long runs."""
    if run.quota_task and not run.quota_task.done():
        return

    # Grab warm cached baseline synchronously when available so short turns never lose quota_start
    cached_start = host._snapshot_model_quota_cached(run.model)
    if cached_start is not None:
        run.quota_start = cached_start

    async def _track() -> None:
        try:
            if run.quota_start is None:
                run.quota_start = await host._snapshot_model_quota(run.model, force_refresh=False)
            if not run.quota_start:
                return
            while run.status == "running":
                await asyncio.sleep(60.0)
                if run.status != "running":
                    return
                cur_snap = await host._snapshot_model_quota(run.model, force_refresh=True)
                delta = host._compute_quota_delta(run.quota_start, cur_snap)
                if delta and delta != run.quota_delta:
                    run.quota_delta = delta
                    await broadcast(
                        session_id,
                        {
                            "type": "quota_delta",
                            "runId": run.run_id,
                            "quotaDelta": delta,
                        },
                    )
        except asyncio.CancelledError:
            pass
        except Exception:
            host.logger.debug("Live quota tracker error for %s", session_id, exc_info=True)

    run.quota_task = asyncio.create_task(_track())


def finalize_quota_tracker(broadcast, session_id: str, run: SessionRun) -> None:
    """Compute, persist, and broadcast the exact pool burn after a turn finishes."""
    t = run.quota_task
    if t and not t.done():
        t.cancel()
    run.quota_task = None

    async def _finish() -> None:
        try:
            if not run.quota_start:
                return
            await asyncio.sleep(0.6)
            end_snap = await host._snapshot_model_quota(run.model, force_refresh=True)
            delta = host._compute_quota_delta(run.quota_start, end_snap)
            if not delta:
                return
            run.quota_delta = delta
            end_ts = float(run.finished_at or time.time())
            host._record_turn_quota(
                session_id,
                start_ts=float(run.started_at),
                end_ts=end_ts,
                model=run.model,
                quota_delta=delta,
            )
            await broadcast(
                session_id,
                {
                    "type": "quota_delta",
                    "runId": run.run_id,
                    "timestamp": end_ts,
                    "quotaDelta": delta,
                },
            )
        except Exception:
            host.logger.debug("Finalize quota tracker error for %s", session_id, exc_info=True)

    asyncio.create_task(_finish())
