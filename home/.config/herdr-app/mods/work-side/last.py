"""print a chat's last user and assistant messages: last.py <terminal> [n]"""
import json, subprocess, sys
from pathlib import Path

HOME = Path.home()
CORE = str(HOME / ".local/bin/herdr-core")
NOISE = ("<command-", "<local-command", "<system-reminder", "<task-notification", "<artifact-content", "[Image: ", "[Request interrupted",
         "This session is being continued")


def info(terminal):
    return json.loads(subprocess.run([CORE, "get", terminal], capture_output=True, text=True, check=True).stdout)


def messages(chat, n):
    """None when it is not a claude chat of this login. cc-hipaa shares these folders, and what it says may be PHI"""
    fg = chat.get("foreground") or {}
    session = HOME / f".claude/sessions/{fg.get('pid')}.json"
    if fg.get("name") != "claude" or not session.exists():
        return None
    env = subprocess.run(["ps", "eww", "-o", "command=", "-p", str(fg["pid"])], capture_output=True, text=True, check=True).stdout
    sess = json.loads(session.read_text())
    log = HOME / ".claude/projects" / sess["cwd"].replace("/", "-").replace(".", "-") / f"{sess['sessionId']}.jsonl"
    text = log.read_text() if log.exists() else ""
    if "CLAUDE_CODE_USE_VERTEX=1" in env or '"id":"msg_vrtx_' in text:
        return None
    out = []
    for line in text.splitlines():
        e = json.loads(line)
        if e.get("type") not in ("user", "assistant") or e.get("isMeta") or e.get("isSidechain"):
            continue
        c = e["message"]["content"]
        text = c if isinstance(c, str) else "\n".join(b.get("text", "") for b in c if b.get("type") == "text")
        text = text.strip()
        if text and not text.startswith(NOISE):
            out.append((e["type"], text))
    return out[-n:]


if __name__ == "__main__":
    found = messages(info(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 6)
    if found is None:
        sys.exit(f"{sys.argv[1]}: not a claude chat of this login")
    for who, text in found:
        print(f"[{who}] {text[:600]}\n")
