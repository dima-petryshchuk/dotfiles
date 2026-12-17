"""every open piece of June work as JSON: projects from JuneWS/Projects, branches and worktrees of each repo, and which chat works where.
usage: threads.py [address=pid ...]   pids are the claude processes of live chats"""
import json, re, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HOME = Path.home()
ROOT = HOME / "Documents/JuneWS"
PROJECTS = ROOT / "Projects"
DAY = 86400
SECTIONS = {"active": "moving", "waiting": "waiting", "designed": "finish", "stopped": "quiet"}
SKIP = {"node_modules", ".git", ".venv", "__pycache__", ".DS_Store"}
# past this many commits behind, comparing patches one by one takes too long to wait for
FAR = 1500
TAIL = 600_000


def git(folder, *args):
    r = subprocess.run(["git", "--no-optional-locks", "-C", str(folder), *args], capture_output=True, text=True)
    return r.stdout.rstrip("\n") if r.returncode == 0 else None


def plain(cell):
    return re.sub(r"\[([^\]]+)\]\([^)]+\)|[`*]", lambda m: m.group(1) or "", cell).strip()


def newest(folder):
    at = 0
    for p in folder.iterdir():
        if p.name not in SKIP:
            at = max(at, newest(p) if p.is_dir() and not p.is_symlink() else p.lstat().st_mtime)
    return at


def index():
    """folder -> its row in Projects/README.md"""
    out, state, head = {}, None, []
    for line in (PROJECTS / "README.md").read_text().splitlines():
        if line.startswith("## "):
            state = SECTIONS.get(re.match(r"\w+", line[3:]).group().lower())
        elif state and line.startswith("|"):
            cells = [c.strip() for c in line.strip("|").split("|")]
            link = re.match(r"\[[^\]]+\]\(([^/)]+)/([^)]*)\)", cells[0])
            if link:
                row = dict(zip(head, cells))
                after = next((h for h in head[3:] if row.get(h)), None)
                out[link.group(1)] = {"state": state, "what": plain(row.get("What it is", "")), "where": plain(row.get("Where it stands", "")),
                                      "after": [after, plain(row[after])] if after else None, "file": link.group(2), "raw": line}
            elif not cells[0].startswith("-"):
                head = cells
    return out


def about(folder):
    """an unlisted project's note and its first heading"""
    for name in ("README.md", "BRIEF.md", "HANDOFF.md", "PLAN.md", "AUDIT.md"):
        if (folder / name).exists():
            first = next((l for l in (folder / name).read_text().splitlines() if l.startswith("# ")), "# ")
            return name, plain(first[2:])
    return None, ""


def projects():
    rows, out = index(), []
    for folder in sorted(p for p in PROJECTS.iterdir() if p.is_dir()):
        row, at = rows.get(folder.name), newest(folder)
        if not row:
            file, what = about(folder)
            row = {"state": "moving" if time.time() - at < 3 * DAY else "quiet", "what": what, "where": "", "after": None,
                   "file": file, "raw": "", "unlisted": True}
        out.append({**row, "id": "project:" + folder.name, "kind": "project", "name": folder.name, "folder": str(folder), "at": at, "branches": []})
    return out


def worktrees(repo):
    out = []
    for block in (git(repo, "worktree", "list", "--porcelain") or "").split("\n\n"):
        w = dict((l.split(" ", 1) + [""])[:2] for l in block.splitlines())
        if "worktree" in w and Path(w["worktree"]).is_dir():
            out.append({"path": w["worktree"], "branch": w.get("branch", "").replace("refs/heads/", "") or None, "head": w.get("HEAD")})
    return out


def changed(path):
    """uncommitted files; a linked node_modules or .venv is not work"""
    out, at = [], 0
    for line in (git(path, "status", "--porcelain") or "").splitlines():
        file = Path(path, line[3:].split(" -> ")[-1].strip('"'))
        if line.startswith("??") and file.is_symlink():
            continue
        out.append(line[3:])
        if file.exists():
            at = max(at, file.lstat().st_mtime)
    return out, at


def unlanded(repo, ref, base):
    """subjects of commits main has neither as they are nor as the same patch"""
    behind = int(git(repo, "rev-list", "--count", f"{ref}..{base}") or 0)
    same = ["--cherry-pick"] if behind < FAR else []
    out = git(repo, "log", "--format=%s", "--no-merges", "--right-only", *same, f"{base}...{ref}")
    return out.splitlines() if out else []


def branches(repo):
    known = (git(repo, "for-each-ref", "refs/remotes/origin/main", "--format=%(refname)") or "").split()
    base = known[0] if known else "main"
    trees = worktrees(repo)
    at_branch = {w["branch"]: w for w in trees if w["branch"]}
    found = []
    for line in (git(repo, "for-each-ref", "refs/heads", "--format=%(refname:short)%09%(committerdate:unix)%09%(subject)") or "").splitlines():
        name, at, subject = line.split("\t", 2)
        found.append((name, name, int(at), subject, at_branch.get(name)))
    for w in trees:
        if not w["branch"]:
            at, subject = git(w["path"], "log", "-1", "--format=%ct%x09%s").split("\t", 1)
            found.append((None, w["head"], int(at), subject, w))

    def one(item):
        name, ref, at, subject, tree = item
        commits = unlanded(repo, ref, base)
        files, touched = changed(tree["path"]) if tree else ([], 0)
        # a branch a tool named says nothing; its last commit does
        unnamed = name is None or name.startswith("worktree-agent-")
        return {"id": f"branch:{repo.name}:{tree['path'] if tree else name}", "kind": "branch", "repo": repo.name, "branch": name,
                "name": (commits or [subject])[0] if unnamed else name, "what": "" if unnamed else commits[0] if commits else ", ".join(Path(f).name for f in files[:4]) or subject,
                "folder": tree["path"] if tree else None, "main": tree is not None and tree["path"] == str(repo),
                "commits": commits, "files": files, "at": max(at, touched)}

    with ThreadPoolExecutor(8) as pool:
        return list(pool.map(one, found))


def belongs(project, branch):
    name = branch["branch"]
    return bool(name) and name != "main" and (project["name"] == name or project["name"].startswith(name + "-") or f"`{name}`" in project["raw"])


def working_in(pid, folders):
    """the folder a chat's recent tool calls name most: most chats start in the main checkout, so where one started says little"""
    session = HOME / f".claude/sessions/{pid}.json"
    if not session.exists():
        return None
    s = json.loads(session.read_text())
    if s["cwd"] in folders:
        return s["cwd"]
    file = next((HOME / ".claude/projects").glob(f"*/{s['sessionId']}.jsonl"), None)
    if not file:
        return None
    with file.open("rb") as f:
        f.seek(max(0, file.stat().st_size - TAIL))
        lines = f.read().decode(errors="replace").splitlines()
    counts = {}
    for line in lines:
        if not line.startswith("{") or '"tool_use"' not in line:
            continue
        content = json.loads(line)["message"]["content"]
        asked = json.dumps([b["input"] for b in content if b.get("type") == "tool_use"]).replace("~/", f"{HOME}/")
        named = [f for f in folders if re.search(re.escape(f) + r"(?![\w-])", asked)]
        # a call that names many folders is a survey, not work in one
        if len(named) == 1:
            counts[named[0]] = counts.get(named[0], 0) + 1
    best = max(counts, key=counts.get, default=None)
    return best if best and counts[best] >= 3 else None


def main(chats):
    # a linked worktree under Repos/ is already listed by its own repo
    repos = [p for p in sorted((ROOT / "Repos").iterdir()) if p.is_dir() and (git(p, "worktree", "list", "--porcelain") or "").startswith(f"worktree {p}\n")]
    with ThreadPoolExecutor(8) as pool:
        mine = pool.submit(projects)
        every = [b for found in pool.map(branches, repos) for b in found]
        mine = mine.result()
    out, landed = list(mine), []
    for b in every:
        owners = [p for p in mine if belongs(p, b)]
        for p in owners:
            p["branches"].append(b)
            p["at"] = max(p["at"], b["at"])
        if owners:
            continue
        loose = b["commits"] or b["files"]
        if b["main"]:
            if not loose:
                continue
            b["name"] = f"{b['repo']} on {b['branch']}"
        age = time.time() - b["at"]
        b["state"] = "moving" if age < 2 * DAY else "finish" if age < 14 * DAY else "quiet"
        (out if loose else landed).append(b)
    folders = {}
    for t in out + landed:
        for f in [t["folder"], *(b["folder"] for b in t.get("branches", []))]:
            if f and not t.get("main"):
                folders.setdefault(f, t["id"])
    with ThreadPoolExecutor(8) as pool:
        where = list(pool.map(lambda c: working_in(c[1], folders), chats))
    for t in mine:
        del t["raw"]
    return {"threads": out, "landed": landed, "chats": {c[0]: folders[w] for c, w in zip(chats, where) if w}}


if __name__ == "__main__":
    print(json.dumps(main([a.split("=") for a in sys.argv[1:]])))
