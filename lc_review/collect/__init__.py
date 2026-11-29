"""Pulling new work in and keeping the existing record straight.

Everything here writes into Problems/: sync_new adds folders for problems
newly accepted on LeetCode, the refresh_* modules re-download code that
changed, and ac_times/backfill_ac_times maintain the accepted-at timestamps
the heatmap and the first-AC badge are computed from.
"""
