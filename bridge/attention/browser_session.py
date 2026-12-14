"""Keep a shared Hermes browser alive between checks while a browser source is enabled."""

import logging
import signal
import sys
import time
from pathlib import Path
from threading import Event


def wanted(c, now):
    from attention import sources
    from attention.store import get

    return (
        get(c, "mode") != "paused"
        and get(c, "heartbeat", 0) > now - 180
        and any(
            adapter.shared_browser and sources.settings(c, slug)["enabled"]
            for slug, adapter in sources.configured().items()
        )
    )


def main():
    sys.path[:0] = [
        str(Path.home() / ".hermes" / "hermes-agent"),
        str(Path(__file__).resolve().parents[1]),
    ]
    sys._hermes_pin_default_home = True
    import hermes_bootstrap  # noqa: F401
    from bots.desktop import lease
    from browser.session import get_session_info, shares_bot_desktop_browser
    from browser.session_lifecycle import cleanup_single_session

    from attention.store import database, transaction

    stop = Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    task = "jord-followup-browser::local"
    held = False
    while not stop.is_set():
        try:
            needed = False
            if database().exists():
                with transaction(write=False) as c:
                    needed = wanted(c, time.time())
            # Never drive a page or refresh a login. Only hold the browser lease.
            lease.assert_agent_may_act()
            if needed:
                info = get_session_info(task)
                held = True
                if not info.get("shared_profile") or not shares_bot_desktop_browser(
                    info
                ):
                    cleanup_single_session(task)
                    held = False
                    raise RuntimeError("Shared desktop required")
            elif held:
                cleanup_single_session(task)
                held = False
        except lease.HumanHasControl:
            pass
        except Exception as exc:
            logging.warning("Browser session unavailable (%s)", type(exc).__name__)
        stop.wait(30)


if __name__ == "__main__":
    main()
