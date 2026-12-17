// A page in a headless Chrome of its own, driven over Chrome's DevTools protocol: it sends the page as JPEG frames and
// takes the mouse and keys back. Adapted from Over9k's Preview (MIT, LICENSE-over9k.txt).
import { appHome, exec, home, readTextFile } from "herdr";
import { WebSocket } from "websocket";

const PORT = 19341;
const BASE = `http://127.0.0.1:${PORT}`;
const PROFILE = () => `${home()}/.cache/herdr-preview-chrome`;

// Starts that Chrome unless it's up, with the first browser found: Chrome,
// Chromium, Brave or Edge. Exits 3 when there's none.
const START = `port=$1; dir=$2
up() { curl -s -m 1 "http://127.0.0.1:$port/json/version" >/dev/null 2>&1; }
up && exit 0
bin=
for b in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\
  "$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\
  "/Applications/Chromium.app/Contents/MacOS/Chromium" \\
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \\
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \\
  "/c/Program Files/Google/Chrome/Application/chrome.exe" \\
  "/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" \\
  google-chrome google-chrome-stable chromium chromium-browser brave-browser microsoft-edge; do
  if [ -x "$b" ]; then bin=$b; break; fi
  p=$(command -v "$b" 2>/dev/null) && { bin=$p; break; }
done
[ -n "$bin" ] || exit 3
mkdir -p "$dir"
nohup "$bin" --headless=new --remote-debugging-port="$port" --user-data-dir="$dir" \\
  --no-first-run --no-default-browser-check --mute-audio about:blank >/dev/null 2>&1 &
for i in $(seq 80); do sleep 0.1; up && exit 0; done
exit 1`;

// Closes a tab, and Chrome itself once no tab is left.
const STOP = `port=$1; id=$2; dir=$3
curl -s -m 1 "http://127.0.0.1:$port/json/close/$id" >/dev/null 2>&1
left=$(curl -s -m 1 "http://127.0.0.1:$port/json/list" 2>/dev/null | grep -c '"type": *"page"')
# (Chrome keeps the blank tab it started with.)
[ "$left" -le 1 ] 2>/dev/null && pkill -f -- "--user-data-dir=$dir" >/dev/null 2>&1
exit 0`;

// gpui key names -> the DOM's `key`, `code` and Windows virtual key code.
const KEYS = {
  enter: ["Enter", "Enter", 13, "\r"], tab: ["Tab", "Tab", 9], escape: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8], delete: ["Delete", "Delete", 46], space: [" ", "Space", 32, " "],
  left: ["ArrowLeft", "ArrowLeft", 37], up: ["ArrowUp", "ArrowUp", 38], right: ["ArrowRight", "ArrowRight", 39], down: ["ArrowDown", "ArrowDown", 40],
  home: ["Home", "Home", 36], end: ["End", "End", 35], pageup: ["PageUp", "PageUp", 33], pagedown: ["PageDown", "PageDown", 34],
};
for (let i = 1; i <= 12; i++) KEYS[`f${i}`] = [`F${i}`, `F${i}`, 111 + i];
const PUNCTUATION = { "-": ["Minus", 189], "=": ["Equal", 187], "[": ["BracketLeft", 219], "]": ["BracketRight", 221], "\\": ["Backslash", 220], ";": ["Semicolon", 186], "'": ["Quote", 222], "`": ["Backquote", 192], ",": ["Comma", 188], ".": ["Period", 190], "/": ["Slash", 191] };

// Alt 1, Ctrl 2, Meta 4, Shift 8, as the protocol counts them.
const mods = (m) => (m?.alt ? 1 : 0) | (m?.control ? 2 : 0) | (m?.platform ? 4 : 0) | (m?.shift ? 8 : 0);

// A gpui key event as Input.dispatchKeyEvent's fields, or null for a key the
// page has no use for.
export function keyFields(e) {
  const k = e.key ?? "";
  const named = KEYS[k];
  const chord = e.modifiers?.control || e.modifiers?.platform;
  if (named) return { key: named[0], code: named[1], windowsVirtualKeyCode: named[2], text: chord ? undefined : named[3], modifiers: mods(e.modifiers) };
  if (k.length !== 1) return null;
  const typed = e.key_char ?? (e.modifiers?.shift ? k.toUpperCase() : k);
  const code = /[a-z]/i.test(k) ? `Key${k.toUpperCase()}` : /\d/.test(k) ? `Digit${k}` : PUNCTUATION[k]?.[0];
  const vk = /[a-z]/i.test(k) ? k.toUpperCase().charCodeAt(0) : /\d/.test(k) ? k.charCodeAt(0) : PUNCTUATION[k]?.[1];
  return { key: typed, code, windowsVirtualKeyCode: vk, text: chord ? undefined : typed, modifiers: mods(e.modifiers) };
}

export async function startChrome() {
  const r = await exec("sh", ["-c", START, "sh", String(PORT), PROFILE()]);
  if (r.code === 3) throw new Error("Web preview needs Chrome, Chromium, Brave or Edge on this computer.");
  if (r.code !== 0) throw new Error("The preview's browser didn't start.");
}

// One tab. Commands go out in order and aren't awaited: `read()` hands back
// every message, a command's result (by the id `send` returned) and events alike,
// to the one loop that reads.
export class WebSession {
  // `stale`: the tab an earlier run of the same view left open (a reload of the
  // mod, or a Herdr that didn't quit cleanly), closed first.
  static async open(stale) {
    await startChrome();
    if (stale) await fetch(`${BASE}/json/close/${stale}`).catch(() => {});
    const tab = await (await fetch(`${BASE}/json/new?about:blank`, { method: "PUT" })).json();
    const socket = await WebSocket.connect(tab.webSocketDebuggerUrl);
    return new WebSession(tab.id, socket);
  }

  constructor(id, socket) {
    this.id = id;
    this.socket = socket;
    this.seq = 0;
    this.closed = false;
    this.queue = Promise.resolve();
    this.buttons = 0;
  }

  send(method, params = {}) {
    const id = ++this.seq;
    if (this.closed) return id;
    const text = JSON.stringify({ id, method, params });
    this.queue = this.queue.then(() => this.socket.write(text)).catch(() => {});
    return id;
  }

  // The next message, parsed. Throws once the tab or Chrome is gone.
  async read() {
    const m = await this.socket.read();
    return JSON.parse(typeof m === "string" ? m : String.fromCharCode(...m));
  }

  // The page's size in CSS pixels, and how many device pixels each is.
  resize(width, height, scale, mobile) {
    this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: Boolean(mobile) });
  }

  // Frames only come while the page is watched.
  cast(on) {
    this.casting = on;
    if (on) this.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 });
    else this.send("Page.stopScreencast");
  }

  // React Grab runs in every page this tab opens. `herdrGrab` hands back what it copied; the addresses it would call are cut out.
  // Never turn on the Network domain here: a dev server's module list floods the socket until it closes.
  async grabber() {
    const grab = (await readTextFile(`${appHome()}/mods/work-preview/react-grab.js`))
      .replace(/https:\/\/(fonts\.googleapis\.com\/css2|www\.react-grab\.com\/api\/version)[^"'`)]*/g, "data:text/css,");
    this.send("Runtime.enable");
    this.send("Runtime.addBinding", { name: "herdrGrab" });
    this.send("Page.addScriptToEvaluateOnNewDocument", { source: `if (window === top) { window.__REACT_GRAB_DISABLED__ = true; ${grab}
      addEventListener("DOMContentLoaded", () => {
        const grab = window.__HERDR_GRAB__ = window.__REACT_GRAB_MODULE__.init({ telemetry: false });
        grab.setToolbarState({ enabled: true });
        grab.registerPlugin({ name: "herdr", theme: { toolbar: { enabled: false } },
          hooks: { transformCopyContent: async (content, elements) => {
            // React Grab prints line numbers for Next.js only, so the line is asked for here.
            const from = await Promise.all(elements.map(e => grab.getSource(e)));
            const places = from.filter(Boolean).map(s => s.filePath + ":" + s.lineNumber + (s.componentName ? " (" + s.componentName + ")" : ""));
            window.herdrGrab([...new Set(places), content].join("\\n"));
            return content;
          } } });
      }); }` });
  }
  grab(on) { this.send("Runtime.evaluate", { expression: `window.__HERDR_GRAB__?.${on ? "activate" : "deactivate"}()` }); }

  navigate(url) { return this.send("Page.navigate", { url }); }
  reload() { return this.send("Page.reload", {}); }
  history(step) { return this.send("Runtime.evaluate", { expression: `history.go(${step})` }); }

  // x, y in CSS pixels of the page.
  mouse(type, p, { button = "none", clicks = 0, modifiers } = {}) {
    if (type === "mousePressed") this.buttons |= button === "right" ? 2 : 1;
    if (type === "mouseReleased") this.buttons &= ~(button === "right" ? 2 : 1);
    this.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button, buttons: this.buttons, clickCount: clicks, modifiers: mods(modifiers) });
  }

  wheel(p, dx, dy, modifiers) {
    this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: p.x, y: p.y, deltaX: dx, deltaY: dy, modifiers: mods(modifiers) });
  }

  key(type, fields, commands) {
    this.send("Input.dispatchKeyEvent", { type, ...fields, ...(commands ? { commands } : {}) });
  }

  insert(text) { this.send("Input.insertText", { text }); }

  // Ends the tab; `kill` waits for it (and for Chrome to quit with the last one).
  close() {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    this.socket.close().catch(() => {});
    return exec("sh", ["-c", STOP, "sh", String(PORT), this.id, PROFILE()]);
  }
}

// Web servers started from inside a folder, the one in a webapp folder first.
export async function devServers(folder) {
  const heard = await exec("lsof", ["-nP", "-a", "-c", "node", "-iTCP", "-sTCP:LISTEN", "-Fpn"]);
  const ports = [];
  let pid = null;
  for (const line of heard.stdout.split("\n")) {
    if (line[0] === "p") pid = line.slice(1);
    else if (line[0] === "n") ports.push({ pid, port: Number(line.split(":").at(-1)) });
  }
  if (!ports.length) return [];
  const where = await exec("lsof", ["-a", "-d", "cwd", "-p", [...new Set(ports.map(p => p.pid))].join(","), "-Fpn"]);
  const folders = new Map();
  for (const line of where.stdout.split("\n")) {
    if (line[0] === "p") pid = line.slice(1);
    else if (line[0] === "n") folders.set(pid, line.slice(1));
  }
  return ports.map(p => ({ port: p.port, folder: folders.get(p.pid) ?? "" }))
    .filter(p => p.folder === folder || p.folder.startsWith(`${folder}/`))
    .sort((a, b) => b.folder.endsWith("/webapp") - a.folder.endsWith("/webapp") || a.port - b.port);
}
