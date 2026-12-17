"""find a past Claude chat by what was said in it: chats.py [words...]. Prints JSON, newest first. Keeps a local index."""
import json, sqlite3, sys
from pathlib import Path

HOME = Path.home()
INDEX = HOME / ".cache/herdr-chats.db"
SAID = (b'"type":"user"', b'"type":"assistant"', b'"type":"ai-title"')
NOISE = ("<", "[Image: ", "[Request interrupted", "This session is being continued", "Caveat:")
TABLES = """
create table if not exists chat(id text primary key, path text, read integer, at real, title text, folder text, hidden integer);
create virtual table if not exists said using fts5(text, id unindexed, who unindexed, tokenize='porter unicode61');
"""


def words(entry):
    c = entry["message"]["content"]
    text = c if isinstance(c, str) else "\n".join(b.get("text", "") for b in c if b.get("type") == "text")
    return "" if text.lstrip().startswith(NOISE) else text.strip()


def refresh(db):
    """reads only what each file has gained. A cc-hipaa chat may hold care details, so none of it is kept"""
    known = {row[0]: row[1:] for row in db.execute("select id, read, hidden from chat")}
    for path in (HOME / ".claude/projects").glob("*/*.jsonl"):
        stat, chat = path.stat(), path.stem
        start, hidden = known.get(chat, (0, 0))
        if hidden or stat.st_size == start:
            continue
        title = folder = None
        rows = []
        with path.open("rb") as f:
            f.seek(start)
            for line in f:
                if not line.endswith(b"\n"):
                    break
                start += len(line)
                if b'"id":"msg_vrtx_' in line or b'"entrypoint":"sdk' in line:
                    hidden = 1
                    break
                if not any(kind in line for kind in SAID):
                    continue
                e = json.loads(line)
                if e.get("type") == "ai-title":
                    title = e["aiTitle"]
                elif e.get("type") in ("user", "assistant") and not e.get("isMeta") and not e.get("isSidechain"):
                    folder = e.get("cwd") or folder
                    if text := words(e):
                        rows.append((text, chat, e["type"]))
        if hidden:
            db.execute("delete from said where id=?", (chat,))
            title = folder = None
        else:
            db.executemany("insert into said values(?,?,?)", rows)
        db.execute("""insert into chat values(?,?,?,?,?,?,?) on conflict(id) do update set read=excluded.read, at=excluded.at,
            title=coalesce(excluded.title, title), folder=coalesce(excluded.folder, folder), hidden=excluded.hidden""",
                   (chat, str(path), start, stat.st_mtime, title, folder, hidden))
        db.commit()


def search(db, query):
    if not query:
        rows = db.execute("""select id, at, title, folder, (select text from said where said.id=chat.id and who='user' limit 1)
            from chat where not hidden and folder is not null order by at desc limit 40""")
    else:
        match = " ".join('"' + w.replace('"', "") + '"*' for w in query.split())
        rows = db.execute("""select c.id, c.at, c.title, c.folder, h.bit from
            (select id, snippet(said, 0, '', '', '...', 18) bit, rank from said where said match ? order by rank limit 400) h
            join chat c on c.id=h.id where not c.hidden group by c.id order by c.at desc limit 40""", (match,))
    return [{"id": i, "at": at * 1000, "title": t or (bit or "Untitled").split("\n")[0][:60], "folder": f, "bit": " ".join((bit or "").split())[:160]}
            for i, at, t, f, bit in rows]


if __name__ == "__main__":
    INDEX.parent.mkdir(exist_ok=True)
    db = sqlite3.connect(INDEX, timeout=300)
    INDEX.chmod(0o600)
    db.executescript(TABLES)
    refresh(db)
    print(json.dumps(search(db, " ".join(sys.argv[1:]))))
