"""The folder -> technique tables, merged into one mapping.

Two files, read in this order: ``yaosu_map.tsv`` holds the techniques labelled
by hand in Notion, ``inferred_tags.tsv`` holds the ones a model inferred for
problems that were never labelled. Reading only the second would leave every
hand-labelled problem with no technique at all.

This lived in ``build/elements_render`` until the package was split into
stages, which is what made the problem visible: the table is read by build
(to render elements.md), by sources (``problem_source.technique_map``), and
through that by both exporters. A reader sitting in build/ therefore forced a
``sources -> build`` edge -- the one dependency in the package that pointed
back up the pipeline. It is a reader, so it belongs with the other readers.
"""
from __future__ import annotations

from .. import paths

# Order matters: `setdefault` below keeps the first value seen, so a
# hand-labelled technique is never overwritten by an inferred one for the
# same folder.
TABLES = ("yaosu_map.tsv", "inferred_tags.tsv")


def load_map() -> dict[str, str]:
    """folder name -> technique. Missing tables are skipped, not an error."""
    merged: dict[str, str] = {}
    for name in TABLES:
        path = paths.DATA_ELEMENTS / name
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line:
                continue
            folder, technique = line.split("\t")
            merged.setdefault(folder, technique)
    return merged
