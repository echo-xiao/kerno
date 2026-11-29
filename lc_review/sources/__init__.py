"""Where the data comes from: LeetCode, Notion, and the Problems/ tree itself.

Nothing here decides what to do with what it reads. The three modules differ
only in which boundary they cross -- two network APIs and the on-disk library
-- so a caller that needs a different source swaps a module, not a pipeline.
"""
