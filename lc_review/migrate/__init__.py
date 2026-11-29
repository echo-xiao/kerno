"""One-shot migration of the legacy Problems/ tree into the lc-data layout.

This package is deliberately separate from the flat modules in lc_review/: it
runs once and then gets archived, so it shouldn't share a namespace with the
daily pipeline.
"""
