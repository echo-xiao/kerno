"""One-shot migration of the legacy Problems/ tree into the lc-data layout.

Separate from sources/, collect/, build/ and exports/ on purpose: those four
are stages of a pipeline that runs every night, while this one runs once and
then gets archived. It reads through sources/problem_source like the exporters
do, but nothing in the daily pipeline imports it back.
"""
