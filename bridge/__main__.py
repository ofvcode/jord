import argparse
import os
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn

from .state import database, issue, root_dir


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(prog="jord")
    sub = parser.add_subparsers(dest="action", required=True)
    serve = sub.add_parser("serve")
    serve.add_argument("--port", type=int, default=8788)
    serve.add_argument("--origin", help="Exact HTTPS origin of your private proxy")
    serve.add_argument("--workspace", type=Path, default=root_dir() / "workspace")
    sub.add_parser("followups")
    sub.add_parser("pair")
    sub.add_parser("devices")
    sub.add_parser("revoke").add_argument("device")
    args = parser.parse_args()
    db = database(root_dir())
    if args.action == "followups":
        import sys

        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from attention.worker import run

        run()
    elif args.action == "pair":
        code = issue(db)
        print("-".join(code[i : i + 4] for i in range(0, 16, 4)))
    elif args.action == "devices":
        for row in db.execute(
            "SELECT id,name,datetime(expires,'unixepoch') FROM devices"
        ):
            print(*row)
    elif args.action == "revoke":
        if not db.execute("DELETE FROM devices WHERE id=?", (args.device,)).rowcount:
            parser.error("Unknown device ID")
    else:
        origin = args.origin or f"http://127.0.0.1:{args.port}"
        url = urlsplit(origin)
        if args.origin and (
            url.scheme != "https"
            or not url.hostname
            or url.username is not None
            or origin != f"https://{url.netloc}"
        ):
            parser.error("Use the exact HTTPS origin without a path or trailing slash")
        args.workspace.mkdir(parents=True, exist_ok=True)
        os.environ["JORD_WORKSPACE"] = str(args.workspace.resolve())
        os.environ["JORD_ORIGIN"] = origin
        uvicorn.run(
            "bridge.server:app",
            host="127.0.0.1",
            port=args.port,
            proxy_headers=False,
            access_log=False,
        )


if __name__ == "__main__":
    main()
