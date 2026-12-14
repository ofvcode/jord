"""Isolate Hermes integrations in short-lived subprocesses."""

import json
import sys
from pathlib import Path


def main():
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from bridge import runtime
    runtime.load()

    if sys.argv[1] == "source":
        from attention.sources import read

        result = read(json.load(sys.stdin))
    elif sys.argv[1] == "model":
        from providers import get_provider_profile

        from attention.review import PROVIDER, review

        result = review(json.load(sys.stdin), get_provider_profile(PROVIDER))
    else:
        raise ValueError("unknown job")
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        code = (
            str(error)
            if str(error) in ("signin", "incomplete", "unavailable")
            else type(error).__name__
        )
        print(json.dumps({"failure": code}))
        sys.exit(1)
