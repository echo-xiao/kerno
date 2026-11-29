"""The four things this repo produces for something else to consume.

app_export writes app/content.json for the iOS app, anki_export writes the
flashcard TSVs, and sync_review_md / sync_fupan push retrospectives back out
-- into Problems/*/review.md and into the Notion column respectively.

notion_pages and fupan sit here rather than in sources/ because they exist
only to serve the two retrospective exporters: notion_pages fetches the pages
and fupan parses them. They are grouped by the feature they belong to, not by
the direction they move data.
"""
