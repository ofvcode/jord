"""Reject unsafe paths and local configuration before a public build or push."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys


def git(*args):
    return subprocess.check_output(["git", *args])


FORBIDDEN = re.compile(
    rb"(?i)(?:\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+\b"
    rb"|\b[\w-]+\.tail[\da-f]+\.ts\.net\b|/home/[\w.-]+/\.hermes"
    rb"|(?:github_pat_|gh[pousr]_|sk-[a-zA-Z0-9_-]{5})[a-zA-Z0-9_-]{20,}"
    rb"|-----BEGIN [A-Z ]*PRIVATE KEY-----|https?://[^/\s:@]+:[^/\s@]+@)"
)
UNSAFE = re.compile(
    r"(?i)(?:^|/)(?:\.env[^/]*|\.hermes|node_modules|dist(?:-demo)?|build-out|target|"
    r"private|local|secrets?|bridge-origin\.txt|[^/]+\.(?:log|sqlite\d*|db|key|pem|p12|ipa|msi|exe|zip))(?:/|$)"
)


def check(rev):
    errors = []
    for entry in git("ls-tree", "-rz", rev).split(b"\0"):
        if not entry:
            continue
        info, raw = entry.split(b"\t", 1)
        name = raw.decode("utf-8")
        mode, kind, oid = info.split()
        if mode not in (b"100644", b"100755") or kind != b"blob" or UNSAFE.search(name):
            errors.append("forbidden path or file type")
            continue
        data = git("cat-file", "blob", oid.decode())
        if FORBIDDEN.search(data):
            errors.append(f"local configuration or credential in {name}")
        if name == "web/src/profile.ts":
            if data != PUBLIC_PROFILE:
                errors.append("public profile must be empty")
    if not git("ls-tree", rev, "web/src/profile.ts"):
        errors.append("missing public profile")
    conf = json.loads(git("show", rev + ":desktop/src-tauri/tauri.conf.json"))
    if conf["build"]["frontendDist"] != "../setup" or conf["app"]["withGlobalTauri"]:
        errors.append("desktop must package only the setup page")
    if errors:
        sys.exit("\n".join(errors))


PUBLIC_PROFILE = b'''// The public build has no local integrations. Custom builds supply this module outside the checkout.
import type { Extensions } from "./extensions";

export const profile: Extensions = { panels: [] };
'''

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("revision", nargs="?", default="HEAD")
    check(parser.parse_args().revision)
