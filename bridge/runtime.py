"""Find the Python environment selected by this installation of Hermes."""

import os
import sys
from pathlib import Path

ROOT = (
    Path(os.getenv("JORD_HERMES_ROOT", Path.home() / ".hermes/hermes-agent"))
    .expanduser()
    .resolve()
)


def environment():
    if os.getenv("JORD_HERMES_PYTHON"):
        return Path(os.environ["JORD_HERMES_PYTHON"]).expanduser().parent.parent
    if (ROOT / "pm/environments.py").is_file():
        sys.path.insert(0, str(ROOT))
        from pm.environments import selected_venv

        return selected_venv(ROOT)
    return next(
        (
            ROOT / name
            for name in ("venv", ".venv")
            if (ROOT / name / "bin/python").is_file()
        ),
        None,
    )


def load():
    if not ROOT.is_dir():
        return
    target = environment()
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    if target:
        version = f"python{sys.version_info.major}.{sys.version_info.minor}"
        deps = target / "lib" / version / "site-packages"
        if not deps.is_dir():
            raise RuntimeError(
                "The Hermes Python version changed. Run ./jord install to rebuild Jord’s environment."
            )
        sys.path.append(str(deps))
    if (ROOT / "hermes_agent/compat.py").is_file():
        from hermes_agent.compat import install

        install()


if __name__ == "__main__":
    target = environment()
    exe = os.getenv("JORD_HERMES_PYTHON") or (
        str(target / "bin/python") if target else sys.executable
    )
    print(exe)
