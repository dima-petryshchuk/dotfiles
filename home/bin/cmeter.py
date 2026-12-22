"""cmeter: 5-hour and weekly usage limits for each Claude Code login, as bars or a status line."""

import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path

HOME = Path.home()
CONFIG_DIRS = [HOME / ".claude", HOME / ".claude-cd", HOME / ".claude-okf", HOME / ".claude-dm"]
# an email not listed shows its local part
SHORT = {"dmytrodim@gmail.com": "dm", "dima@junecare.ai": "jc", "dmytro@cleardesk.com": "cd"}
CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e"
TOKEN_URL = "https://platform.claude.com/v1/oauth/token"
USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
WIDTH = 24
LINE_WIDTH = 6
CACHE = HOME / ".cache" / "cmeter.json"
LOCK = HOME / ".cache" / "cmeter.lock"
CACHE_TTL = 180
UA = {"User-Agent": "cmeter/1.0"}


def keychain_service(config_dir):
    # claude code suffixes the keychain entry with a hash of a non-default config dir
    if config_dir == HOME / ".claude":
        return "Claude Code-credentials"
    return "Claude Code-credentials-" + hashlib.sha256(str(config_dir).encode()).hexdigest()[:8]


def account_email(config_dir):
    # None when the folder has no login
    state = HOME / ".claude.json" if config_dir == HOME / ".claude" else config_dir / ".claude.json"
    if not state.exists():
        return None
    return (json.loads(state.read_text()).get("oauthAccount") or {}).get("emailAddress")


def read_creds(service):
    out = subprocess.run(["security", "find-generic-password", "-s", service, "-w"],
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def write_creds(service, creds):
    account = subprocess.run(["security", "find-generic-password", "-s", service],
                             capture_output=True, text=True, check=True).stdout
    acct = next(l.split("=", 1)[1].strip().strip('"') for l in account.splitlines() if '"acct"' in l)
    subprocess.run(["security", "add-generic-password", "-U", "-s", service, "-a", acct,
                    "-w", json.dumps(creds)], check=True, capture_output=True)


def post_json(url, body):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json", **UA})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)


def access_token(service):
    # refreshed tokens go back to the keychain so claude code keeps working with the rotated pair
    creds = read_creds(service)
    oauth = creds["claudeAiOauth"]
    if oauth["expiresAt"] / 1000 > time.time() + 60:
        return oauth["accessToken"]
    fresh = post_json(TOKEN_URL, {"grant_type": "refresh_token",
                                  "refresh_token": oauth["refreshToken"], "client_id": CLIENT_ID})
    oauth["accessToken"] = fresh["access_token"]
    oauth["refreshToken"] = fresh.get("refresh_token", oauth["refreshToken"])
    oauth["expiresAt"] = int((time.time() + fresh["expires_in"]) * 1000)
    write_creds(service, creds)
    return oauth["accessToken"]


def usage(token):
    req = urllib.request.Request(USAGE_URL, headers={
        "Authorization": f"Bearer {token}", "anthropic-beta": "oauth-2025-04-20", **UA})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)


def color(pct):
    return "\033[31m" if pct >= 90 else "\033[33m" if pct >= 70 else "\033[32m"


def bar(name, window):
    pct = window["utilization"]
    filled = int(WIDTH * min(pct, 100) / 100)
    # an unused window has no reset time until the first request starts it
    resets = ""
    if window["resets_at"]:
        reset = datetime.fromisoformat(window["resets_at"]).astimezone()
        when = reset.strftime("%H:%M") if reset.date() == datetime.now().date() else reset.strftime("%a %b %-d %H:%M")
        resets = f"  resets {when}"
    return (f"  {name:<3} {color(pct)}{'█' * filled}\033[2m{'░' * (WIDTH - filled)}\033[0m"
            f" {pct:>3.0f}%{resets}")


def fetch():
    # one entry per account; folders sharing a login share it, and any of their tokens may serve it
    accounts = {}
    for d in CONFIG_DIRS:
        email = account_email(d)
        if email is None:
            accounts[str(d)] = {"label": str(d), "short": d.name.lstrip("."), "dirs": [str(d)], "logged_out": True}
            continue
        a = accounts.setdefault(email, {"label": email, "short": SHORT.get(email, email.split("@")[0]), "dirs": []})
        a["dirs"].append(str(d))
        if "five_hour" in a:
            continue
        try:
            u = usage(access_token(keychain_service(d)))
            a.pop("error", None)
            a.update(five_hour=u["five_hour"], seven_day=u["seven_day"])
        except Exception as e:
            a["error"] = f"{type(e).__name__}: {e}"
    for email, short_name in SHORT.items():
        accounts.setdefault(email, {"label": email, "short": short_name, "dirs": [], "logged_out": True})
    return list(accounts.values())


def render(accounts):
    lines = []
    for a in accounts:
        lines.append(f"\033[1m{a['label']}\033[0m")
        if a.get("logged_out"):
            lines.append("  \033[2mno login\033[0m")
        elif "error" in a:
            lines.append(f"  \033[31m{a['error']}\033[0m")
        else:
            lines += [bar("5h", a["five_hour"]), bar("7d", a["seven_day"])]
    return "\n".join(lines)


def refresh_cache():
    # a failed read keeps that login's last numbers beside its error
    last = {a["label"]: a for a in json.loads(CACHE.read_text())} if CACHE.exists() else {}
    accounts = [{**{k: v for k, v in last.get(a["label"], {}).items() if k in ("five_hour", "seven_day")}, **a}
                if "error" in a else a for a in fetch()]
    tmp = CACHE.with_suffix(".tmp")
    tmp.write_text(json.dumps(accounts))
    tmp.replace(CACHE)


def until(window, weekly):
    # countdown on the day it resets, weekday and time before that
    reset = datetime.fromisoformat(window["resets_at"]).astimezone()
    if weekly and reset.date() != datetime.now().date():
        return reset.strftime("%a%H:%M")
    mins = max(0, int((reset.timestamp() - time.time()) // 60))
    return f"{mins // 60}h{mins % 60:02d}m" if mins >= 60 else f"{mins}m"


def short(window, weekly):
    pct = window["utilization"]
    tint = color(pct) if pct >= 70 else ""
    # a bar is full only at 100%
    filled = LINE_WIDTH if pct >= 100 else min(round(LINE_WIDTH * pct / 100), LINE_WIDTH - 1)
    meter = f"{tint}{'█' * filled}\033[0m\033[2m{'░' * (LINE_WIDTH - filled)}\033[0m"
    out = f"{meter} {tint}{pct:.0f}%\033[0m"
    if not window["resets_at"]:
        return out
    return f"{out}\033[2m({until(window, weekly)})\033[0m"


def collapsed_window(window, weekly):
    # percent, or full, then when it resets
    pct = window["utilization"]
    if pct >= 100:
        out = "\033[31mfull\033[0m"
    else:
        out = f"{color(pct)}{pct:.0f}%\033[0m" if pct >= 70 else f"{pct:.0f}%"
    if not window["resets_at"]:
        return out
    return f"{out}\033[2m({until(window, weekly)})\033[0m"


def collapsed(h, w):
    return f"{collapsed_window(h, False)} - {collapsed_window(w, True)}"


def status_line():
    # never blocks the status line: prints the cache, refreshes it in the background once stale
    now = time.time()
    stale = not CACHE.exists() or now - CACHE.stat().st_mtime > CACHE_TTL
    if stale and (not LOCK.exists() or now - LOCK.stat().st_mtime > CACHE_TTL):
        LOCK.touch()
        subprocess.Popen([sys.executable, __file__, "--refresh"], start_new_session=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not CACHE.exists():
        return
    current = str(Path(os.environ.get("CLAUDE_CONFIG_DIR", HOME / ".claude")).expanduser())
    parts = []
    for a in json.loads(CACHE.read_text()):
        if a.get("logged_out"):
            parts.append(f"{a['short']}:\033[2mno login\033[0m")
        elif "five_hour" not in a:
            parts.append(f"{a['short']}:\033[31m?\033[0m")
        elif current in a["dirs"]:
            parts.append(f"\033[1m{a['short']}\033[0m:{short(a['five_hour'], False)} - {short(a['seven_day'], True)}")
        else:
            parts.append(f"{a['short']}:{collapsed(a['five_hour'], a['seven_day'])}")
    print(" | ".join(parts), end="")


def main():
    if "--line" in sys.argv:
        status_line()
    elif "--refresh" in sys.argv:
        refresh_cache()
    elif "-w" in sys.argv:
        while True:
            out = render(fetch())
            print("\033[H\033[2J" + out + f"\n\n\033[2mupdated {datetime.now():%H:%M:%S}, every 60s\033[0m", flush=True)
            time.sleep(60)
    else:
        print(render(fetch()))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
