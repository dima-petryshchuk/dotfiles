---
name: herdr-cleanup
description: Tidy the Herdr app. Sorts chats into spaces by topic, names each space and tab, and suggests which chats to close. Ends nothing. Use when the user says /herdr-cleanup, "clean up my spaces", "rename the spaces", or "consolidate herdr".
---

# Herdr cleanup

The broom button in Herdr's sidebar runs `tidy.py` by itself. This skill runs it too, then says which chats look finished.

1. Run `python3 ~/.config/herdr-app/mods/work-side/tidy.py`. It sorts, moves and names in the background. `--dry-run` prints the groups and changes nothing. To change how it sorts, edit `PROMPT` in it.
2. Run `python3 ~/.config/herdr-app/mods/work-side/last.py <t>` for each Claude chat, with terminals from `/Applications/Herdr.app/Contents/MacOS/Herdr ls`.
3. Report the layout, one line per space: `Space: tab (terminal), ...`. Then one line per suggestion, with a code (`C1`, `C2`...) and the terminal:
   - close: finished, and nothing waits on the user.
   - waiting on you: name the question or step it needs.
   - merge: two chats do the same work. Say which to keep.
   - stale: no turn in hours, task still open. Say what it was on.

   Leave out chats that are working. The user decides; act on none of them.

Never close a space, tab or pane, kill a terminal, or type into another chat.
