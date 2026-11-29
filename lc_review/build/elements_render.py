#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Rewrite elements.md from the per-problem answers in answers.json.
answers.json layout: {"<folder>": ["<answer 1>", "<answer 2>", ...], ...}
The number of answers must match the pattern's slot count, otherwise it
errors out and writes nothing.
"""

import os
import json

from .. import paths
from ..sources import problem_source
from ..sources.technique_tags import load_map

# Paths, like everywhere else in the package. These were derived here with
# os.path, which made PROBLEMS a str while the other seven modules had it as a
# Path -- the same directory with two types. The os.path.join and os.listdir
# calls below take either, so nothing downstream changes.
REPO = paths.REPO
PROBLEMS = paths.PROBLEMS
SCRATCH = paths.DATA_ELEMENTS

# The single definition lives in element_essentials; this view just reshapes it
# into (family, slots, questions) for rendering.
from .element_essentials import ESSENTIALS, FAMILIES, SLOTS

SPEC = {
    name: (FAMILIES[name], list(SLOTS[name]), list(ESSENTIALS[name]))
    for name in ESSENTIALS
}


def title_of(folder):
    """Title from a folder *name*, which is what everything in build/ passes.

    The parsing itself lives in sources/problem_source, which takes a Path.
    This module and elements_build work in names throughout (see
    read_pseudocode), so the join happens here rather than at seven call
    sites. Both spellings produced identical titles for all 414 problems.
    """
    return problem_source.title_of(PROBLEMS / folder)


def render(folder, tag, answers):
    _, slots, _ = SPEC[tag]
    if len(answers) != len(slots):
        raise ValueError("{}: expected {} answers, got {}".format(folder, len(slots), len(answers)))
    title = title_of(folder)
    rows = []
    for i, (slot, a) in enumerate(zip(slots, answers), 1):
        label = slot.split("（")[0].strip()
        rows.append("{}. {}：{}".format(i, label, a.strip()))
    return "# {} · 要素\n\n{}\n".format(title, "\n\n".join(rows))


def main():
    ymap = load_map()
    with open(os.path.join(SCRATCH, "answers.json"), encoding="utf-8") as f:
        answers = json.load(f)
    written = 0
    errs = []
    for folder, ans in sorted(answers.items()):
        tag = ymap.get(folder)
        if not tag:
            errs.append((folder, "no pattern tag"))
            continue
        try:
            content = render(folder, tag, ans)
        except Exception as e:
            errs.append((folder, str(e)))
            continue
        with open(os.path.join(PROBLEMS, folder, "elements.md"), "w", encoding="utf-8") as f:
            f.write(content)
        written += 1
    print("wrote {} elements.md files, {} failed".format(written, len(errs)))
    for e in errs:
        print("  ", e)
    done = set(answers)
    todo = [f for f, t in ymap.items() if f not in done]
    print("problems still without answers:", len(todo))


if __name__ == "__main__":
    main()
