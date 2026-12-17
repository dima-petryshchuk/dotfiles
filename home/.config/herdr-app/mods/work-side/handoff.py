"""have a chat write its handoff note: handoff.py <terminal>. Prints where the note is and the command a new chat starts with"""
import json, re, shlex, subprocess, sys, time
from pathlib import Path

from last import CORE, info, messages

SKILL = "/compound-engineering:ce-handoff"


def main(terminal):
    chat = info(terminal)
    # its note could carry care details into a chat outside the BAA
    if messages(chat, 1) is None:
        sys.exit("Only a chat on your normal login can be handed off")
    if (chat.get("status") or {}).get("state") in ("working", "needs_you", "blocked"):
        sys.exit("The chat is busy. Try again once it stops")
    subprocess.run([CORE, "send", terminal, f"{SKILL} create"], capture_output=True, check=True)
    for _ in range(270):
        time.sleep(2)
        now = info(terminal)
        if now["turn"] > chat["turn"] and (now.get("status") or {}).get("state") != "working":
            break
    said = "\n".join(text for who, text in messages(info(terminal), 3) if who == "assistant")
    notes = [p for p in re.findall(r"ce-handoff resume\s+[\"']?(/[^\s\"'`]+)", said) if Path(p).is_file()]
    if not notes:
        sys.exit("The chat stopped without writing a note. Open it to see why")
    subprocess.run([CORE, "label", terminal, "tidy.state=done", "tidy.need=", f"tidy.turn={info(terminal)['turn']}"], capture_output=True, check=True)
    print(json.dumps({"note": notes[-1], "folder": chat["cwd"], "start": "cc " + shlex.quote(f"{SKILL} resume {notes[-1]}")}))


if __name__ == "__main__":
    main(sys.argv[1])
