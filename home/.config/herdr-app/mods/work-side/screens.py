"""chats as the wall draws them, as JSON: screens.py screen|past address=pid ...
screen: the live screen as colored runs, its pictures as files. past: what was said and done, from the transcript."""
import base64, hashlib, json, re, subprocess, sys, threading, time, unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HOME = Path.home()
HC = HOME / ".local/bin/herdr-core"
# the app draws images only from its own folder, named from there
APP = HOME / ".config/herdr-app"
PICTURES = APP / "wall-pictures"
PICTURE_DAYS = 2
PICTURE_CELL = "\U0010eeee"
TAIL = 1_500_000
PICTURE_TAIL = 24_000_000
KEEP = 60
TOKEN = re.compile(r"\x1b\[([?>=!]*)([\d;:]*)[ !$]*([@-~])|\x1b[\]P_^].*?(?:\x1b\\|\x07)|\x1b[()][0-9A-Za-z]|\x1b.|[\x00-\x1f]|[^\x1b\x00-\x1f]+", re.S)


def stream(address):
    """the repaint a watcher is sent first; watching never types into the chat or resizes it"""
    p = subprocess.Popen([str(HC), "attach", address, "--observe"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    got, more = bytearray(), threading.Event()

    def read():
        for chunk in iter(lambda: p.stdout.read1(65536), b""):
            got.extend(chunk)
            more.set()

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    if more.wait(2):
        while len(got) < 400_000:
            more.clear()
            if not more.wait(0.06):
                break
    p.kill()
    p.wait()
    reader.join()
    return got.decode(errors="replace")


def color(codes):
    if codes[:1] == ["5"] and len(codes) > 1:
        return int(codes[1]), 2
    if codes[:1] == ["2"] and len(codes) > 3:
        return "#%02x%02x%02x" % tuple(int(c or 0) for c in codes[1:4]), 4
    return None, len(codes)


def without(style, *keys):
    return {k: v for k, v in style.items() if k not in keys}


def paint(style, codes):
    """f and b are the colors (0-255 or hex), w bold, d dim, r reversed"""
    codes = codes.replace(":", ";").split(";")
    i = 0
    while i < len(codes):
        c = int(codes[i] or 0)
        i += 1
        if c == 0:
            style = {}
        elif c in (38, 48):
            value, used = color(codes[i:])
            style = {**style, "f" if c == 38 else "b": value}
            i += used
        elif 30 <= c <= 37 or 90 <= c <= 97:
            style = {**style, "f": c - 30 if c < 40 else c - 82}
        elif 40 <= c <= 47 or 100 <= c <= 107:
            style = {**style, "b": c - 40 if c < 50 else c - 92}
        elif c in (1, 2, 7):
            style = {**style, {1: "w", 2: "d", 7: "r"}[c]: 1}
        elif c in (22, 27, 39, 49):
            style = without(style, *{22: "wd", 27: "r", 39: "f", 49: "b"}[c])
    return style


def wide(ch):
    return 2 if unicodedata.east_asian_width(ch[0]) in "WF" else 1


def screen(text):
    """rows of {column: (character, style)}"""
    rows, style, x, y = {}, {}, 0, 0
    for m in TOKEN.finditer(text):
        s, mark, codes, kind = m.group(), m.group(1), m.group(2), m.group(3)
        if kind and mark:
            if kind == "h" and codes == "1049":
                rows, x, y = {}, 0, 0
        elif kind == "m":
            style = paint(style, codes)
        elif kind:
            n = [int(c or 0) for c in re.split("[;:]", codes)]
            step = max(1, n[0])
            if kind in "Hf":
                y, x = step - 1, max(1, n[1] if len(n) > 1 else 1) - 1
            elif kind == "A":
                y = max(0, y - step)
            elif kind == "B":
                y += step
            elif kind == "C":
                x += step
            elif kind == "D":
                x = max(0, x - step)
            elif kind == "G":
                x = step - 1
            elif kind == "d":
                y = step - 1
            elif kind == "J":
                rows = {r: {c: v for c, v in row.items() if r < y or c < x} for r, row in rows.items() if r <= y} if n[0] == 0 else {}
            elif kind == "K":
                rows[y] = {c: v for c, v in rows.get(y, {}).items() if n[0] != 2 and (c < x if n[0] == 0 else c > x)}
            elif kind == "X":
                rows[y] = {c: v for c, v in rows.get(y, {}).items() if not x <= c < x + step}
        elif s == "\r":
            x = 0
        elif s == "\n":
            y += 1
        elif s == "\b":
            x = max(0, x - 1)
        elif s[0] >= " ":
            row = rows.setdefault(y, {})
            for ch in s:
                if unicodedata.combining(ch) or ch in "\u200d\ufe0f\ufe0e":
                    before = next((c for c in (x - 1, x - 2) if c in row), None)
                    if before is not None and row[before][0] != PICTURE_CELL:
                        row[before] = (row[before][0] + ch, row[before][1])
                    continue
                row[x] = (ch, style)
                x += wide(ch)
    return [rows.get(i, {}) for i in range(max(rows, default=-1) + 1)]


def runs(row):
    out, at = [], 0
    for c in sorted(row):
        ch, style = row[c]
        if c > at:
            out.append([" " * (c - at), {}])
        if out and out[-1][1] == style:
            out[-1][0] += ch
        else:
            out.append([ch, style])
        at = c + wide(ch)
    while out and not out[-1][0].strip() and not {"b", "r"} & set(out[-1][1]):
        out.pop()
    return out


def lines(rows):
    """runs per row; the rows a picture covers become one entry with its size in cells"""
    out, block = [], None
    for row in rows:
        cells = {c: style.get("f") for c, (ch, style) in row.items() if ch == PICTURE_CELL}
        if not cells:
            block = None
            out.append(runs(row))
            continue
        if block is None:
            block = {"rows": 0, "pictures": []}
            out.append(block)
        block["rows"] += 1
        for key in dict.fromkeys(cells[c] for c in sorted(cells)):
            if not any(p["id"] == key for p in block["pictures"]):
                mine = [c for c in cells if cells[c] == key]
                block["pictures"].append({"id": key, "at": min(mine), "cols": max(mine) - min(mine) + 1})
    return out


def transcript(pid):
    session = HOME / f".claude/sessions/{pid}.json"
    if not session.exists():
        return None
    return next((HOME / ".claude/projects").glob(f"*/{json.loads(session.read_text())['sessionId']}.jsonl"), None)


def entries(file, size):
    with file.open("rb") as f:
        start = max(0, file.stat().st_size - size)
        f.seek(start)
        if start:
            f.readline()
        for line in f:
            if line.endswith(b"\n") and (b'"type":"user"' in line or b'"type":"assistant"' in line):
                e = json.loads(line)
                if e.get("type") in ("user", "assistant") and not e.get("isSidechain"):
                    yield e


def images(content):
    for b in content if isinstance(content, list) else []:
        if b.get("type") == "image" and b["source"].get("type") == "base64":
            yield b["source"]
        elif b.get("type") == "tool_result":
            yield from images(b.get("content"))


def saved(source):
    path = PICTURES / f"{hashlib.sha256(source['data'].encode()).hexdigest()[:24]}.{source['media_type'].split('/')[-1]}"
    if not path.exists():
        PICTURES.mkdir(mode=0o700, exist_ok=True)
        for old in PICTURES.iterdir():
            if time.time() - old.stat().st_mtime > PICTURE_DAYS * 86400:
                old.unlink(missing_ok=True)
        path.write_bytes(base64.b64decode(source["data"]))
    return str(path.relative_to(APP))


def look(chat):
    address, pid = chat
    out = lines(screen(stream(address)))
    shown = [p for l in out if isinstance(l, dict) for p in l["pictures"]]
    file = transcript(pid) if shown else None
    if file:
        found = list(entries(file, PICTURE_TAIL))
        # a cc-hipaa chat may hold care details, so none of its pictures are kept
        if not any(str(e["message"].get("id", "")).startswith("msg_vrtx_") for e in found):
            kept = [i for e in found for i in images(e["message"]["content"])][-len(shown):]
            # the newest picture on screen is the newest in the transcript
            for p, source in zip(reversed(shown), reversed(kept)):
                p["file"] = saved(source)
    return address, out


def said(e):
    """what a person would read in an entry: [who, text], or [tool, name, about]"""
    content = e["message"]["content"]
    for b in [{"type": "text", "text": content}] if isinstance(content, str) else content:
        if b.get("type") == "text" and not e.get("isMeta"):
            text = b["text"].strip()
            if text and not text.startswith(("<", "[Image", "[Request", "Caveat:", "This session is being continued")):
                yield ["you" if e["type"] == "user" else "claude", text[:4000]]
        elif b.get("type") == "tool_use":
            asked = b["input"]
            about = asked.get("description") or asked.get("file_path") or asked.get("query") or asked.get("pattern") or ""
            yield ["tool", b["name"].split("__")[-1], str(about)[:160]]


def past(chat):
    address, pid = chat
    file = transcript(pid)
    return address, [x for e in entries(file, TAIL) for x in said(e)][-KEEP:] if file else []


if __name__ == "__main__":
    with ThreadPoolExecutor(12) as pool:
        print(json.dumps(dict(pool.map({"screen": look, "past": past}[sys.argv[1]], [a.split("=") for a in sys.argv[2:]]))))
