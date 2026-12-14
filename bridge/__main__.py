import argparse
import os
from pathlib import Path
from urllib.parse import urlsplit

from aiohttp import web

from .server import build
from .state import database, issue, root_dir


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(prog="jord")
    sub = parser.add_subparsers(dest="action", required=True)
    serve = sub.add_parser("serve")
    serve.add_argument("--port", type=int, default=8788)
    serve.add_argument("--origin", help="Exact HTTPS origin of your private proxy")
    serve.add_argument("--workspace", type=Path, default=root_dir() / "workspace")
    sub.add_parser("pair")
    sub.add_parser("devices")
    sub.add_parser("revoke").add_argument("device")
    args = parser.parse_args()
    db = database(root_dir())
    if args.action == "pair":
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
        app = build(
            db, origin, os.getenv("JORD_HERMES", "hermes"), args.workspace.resolve()
        )
        web.run_app(app, host="127.0.0.1", port=args.port, access_log=None)


if __name__ == "__main__":
    main()
