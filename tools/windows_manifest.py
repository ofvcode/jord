"""Build a Tauri update feed for one signed, immutable Windows release."""
import hashlib
import json
from pathlib import Path
import re
import sys
import tomllib


def manifest(directory):
    config = json.loads(Path("desktop/src-tauri/tauri.conf.json").read_text())
    version = config["version"]
    cargo = tomllib.loads(Path("desktop/src-tauri/Cargo.toml").read_text())
    if not re.fullmatch(r"\d+\.\d+\.\d+", version) or cargo["package"]["version"] != version:
        raise ValueError("Invalid or mismatched release version")
    files = list(directory.glob("*-setup.exe"))
    if len(files) != 1:
        raise ValueError("Expected exactly one installer")
    installer = files[0]
    if installer.name != f"Jord_{version}_x64-setup.exe":
        raise ValueError("Unexpected installer name")
    signature = installer.with_suffix(".exe.sig").read_text().strip()
    if not signature:
        raise ValueError("Missing signature")
    data = {
        "version": version,
        "platforms": {"windows-x86_64": {
            "signature": signature,
            "url": f"https://github.com/ofvcode/jord/releases/download/v{version}/{installer.name}",
        }},
    }
    (directory / "latest.json").write_text(json.dumps(data, indent=2) + "\n")
    digest = hashlib.sha256(installer.read_bytes()).hexdigest()
    (directory / "SHA256SUMS").write_text(f"{digest}  {installer.name}\n")
    return version


if __name__ == "__main__":
    print(manifest(Path(sys.argv[1])))
