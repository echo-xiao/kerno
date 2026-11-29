"""Every path this package needs, derived once.

`REPO = Path(__file__).resolve().parent.parent` was being recomputed in ten
modules and `PROBLEMS = REPO / "Problems"` in eight. That was not only
repetition: elements_render.py derived the same two with `os.path`, so
`PROBLEMS` was a `str` there and a `Path` in the other seven, and any helper
taking it had to tolerate both. Everything is a Path here.

Deriving from `__file__` rather than the working directory is deliberate --
launchd runs the daily pipeline with no inherited cwd, so a relative path
would resolve somewhere unpredictable.
"""
from __future__ import annotations

from pathlib import Path

PACKAGE = Path(__file__).resolve().parent
REPO = PACKAGE.parent

# --- Source of truth: the problem library ---
PROBLEMS = REPO / "Problems"
AC_TIMES = PROBLEMS / "_ac_times.json"
FIRST_AC = PROBLEMS / "_first_ac.json"

# --- Inputs that live in the package ---
# Not throwaway output: the element answers and the inferred technique tags
# are read back on the next run, and sync_daily.sh commits them for exactly
# that reason. Hence inside the package rather than a gitignored temp dir.
DATA_ELEMENTS = PACKAGE / "data_elements"
ANSWERS = DATA_ELEMENTS / "answers.json"
FRONTEND_IDS = DATA_ELEMENTS / "frontend_ids.json"

# --- Outputs ---
# content.json is tracked on purpose: the iOS app fetches it straight from
# raw.githubusercontent.com, so git is its CDN. anki/ is not tracked and is
# recreated on demand by anki_export.
APP_CONTENT = REPO / "app" / "content.json"
ANKI = REPO / "anki"

ENV = REPO / ".env"
