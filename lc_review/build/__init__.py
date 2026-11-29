"""Turning a solved problem into reviewable material.

element_essentials holds the taxonomy (families, slots, the questions each
slot answers); elements_build calls Claude to answer those slots from a
problem's pseudocode; elements_render writes the answers into elements.md;
code_shape summarises a solution's structure. This is the only group that
costs money to run.
"""
