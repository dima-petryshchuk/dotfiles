// What the sidebar, the wall and the window edge all read: every chat in order, and which ones wait.
import { agents, panes, spaces, terminals, keys } from "herdr";
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";

export const MARK = 14;
export const glyph = (name, size) => svg(`mods/${name === "broom" ? "work-side" : "workspace-chrome"}/${name}.svg`).size(size).flex_none();

// Drops a leading status glyph or spinner from a terminal title.
const clean = s => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();

// The name a person gave the tab, else what its program says it is doing.
function nameOf(tab, pane, many) {
  const program = pane?.program;
  const title = clean(pane?.title);
  const telling = title && title !== pane.terminal && title !== program?.name && !/^[~/]/.test(pane.title)
    && !title.includes("@") && title.toLowerCase() !== program?.key;
  if (pane?.name) return pane.name;
  if (telling && (many || !tab.named || tab.name === program?.name)) return title;
  return tab.named ? tab.name : program?.name ?? "Terminal";
}

const minutes = since => Math.max(0, Math.floor((Date.now() - since) / 60000));
export function age(since) {
  const m = minutes(since);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  return m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

const MODIFIERS = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" };
export function shortcut(action) {
  const parts = (keys().find(k => k.action === action)?.keys ?? "").split("-");
  return Object.entries(MODIFIERS).filter(([m]) => parts.includes(m)).map(([, sign]) => sign).join("") + parts.at(-1).toUpperCase();
}

// What the last tidy said of a chat, while it has not spoken since.
function verdict(term, status) {
  const said = term?.labels ?? {};
  if (status === "working" || status === "blocked" || said["tidy.turn"] !== String(term?.turn)) return {};
  return { done: said["tidy.state"] === "done", need: said["tidy.need"] || null };
}

// Tabs put away: out of the list, still running. Herdr brings one back when it is shown or needs the person.
export const away = () => spaces().flatMap(space => space.tabs.filter(tab => tab.settled).map(tab => {
  const pane = panes().find(p => p.tab === tab.id);
  const until = terminals().find(k => k.address === pane?.terminal)?.labels?.snooze;
  return { id: tab.id, name: nameOf(tab, pane, false), until: until ? Number(until) : null };
}));

// Rows in the order they are drawn; order is the person's, never by status, so a row keeps its place.
export function groups() {
  const all = panes(), live = agents(), terms = terminals();
  const helpers = new Map();
  for (const k of terms) {
    if (!k.parent || k.state !== "live" || all.some(p => p.terminal === k.address)) continue;
    helpers.set(k.parent, [...(helpers.get(k.parent) ?? []), k]);
  }
  const under = (address, depth = 1) => (helpers.get(address) ?? []).flatMap(k =>
    [{ helper: k, depth, status: k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status }, ...under(k.address, depth + 1)]);
  const out = [], loose = { id: "unsorted", name: "Unsorted", space: null, rows: [] };
  for (const space of spaces()) {
    const group = space.named ? { id: space.id, name: space.name, space, rows: [] } : loose;
    for (const tab of space.tabs.filter(tab => !tab.settled)) {
      const mine = live.filter(a => a.tab === tab.id);
      const inTab = all.filter(p => p.tab === tab.id);
      const base = { space, tab, group: group.name, shown: space.active && tab.active };
      if (!mine.length) {
        const lead = inTab.find(p => p.focused) ?? inTab[0];
        group.rows.push({ ...base, id: tab.id, name: nameOf(tab, lead, false), program: lead?.program, status: null });
      }
      for (const a of mine) {
        const pane = inTab.find(p => p.pane === a.pane), term = terms.find(k => k.address === a.address);
        group.rows.push({ ...base, id: a.address, agent: a, name: nameOf(tab, pane, mine.length > 1), program: a.program,
          status: a.status, shown: base.shown && (mine.length === 1 || a.focused), helpers: under(a.address),
          doing: term?.report?.msg ?? null, context: term?.labels?.ctx ? Number(term.labels.ctx) : null, alone: mine.length === 1,
          woke: Boolean(term?.labels?.woke), ...verdict(term, a.status) });
      }
    }
    if (space.named && (group.rows.length || !space.tabs.length)) out.push(group);
  }
  if (loose.rows.length) out.push(loose);
  return out;
}

export const chats = () => groups().flatMap(g => g.rows).filter(r => r.agent);
export const waits = r => r.status === "blocked" || r.status === "done";

// Chats that want the person, blocked before finished, without the one on screen.
export function waiting(list = chats()) {
  const mine = list.filter(r => waits(r) && !r.shown);
  return [...mine.filter(r => r.status === "blocked"), ...mine.filter(r => r.status === "done")];
}

// 0 when nothing waits, toward 1 as more chats wait longer.
export function heat(list) {
  const each = list.map(r => (r.status === "blocked" ? 1 : 0.7) * Math.min(1, 0.3 + minutes(r.agent.since ?? Date.now()) / 20));
  return 1 - each.reduce((cold, h) => cold * (1 - h), 1);
}

export function mark(t, status, program) {
  const slot = h_flex().w(MARK).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(glyph("spinner", 12).text_color(t.working).spin(900));
  if (status === "blocked" || status === "done") return slot.child(div().size(7).rounded_full().bg(t[status]));
  return status === null && program ? slot.child(glyph("terminal", 12).text_color(t.dim)) : slot;
}

// "1 needs you  2 done  3 working", each in its color.
export function counts(t, list) {
  const count = status => list.filter(r => r.status === status).length;
  const blocked = count("blocked"), done = count("done"), working = count("working");
  const parts = [
    blocked && [`${blocked} ${blocked === 1 ? "needs" : "need"} you`, t.blocked],
    done && [`${done} done`, t.done],
    working && [`${working} working`, t.dim],
  ].filter(Boolean);
  if (!parts.length) parts.push(["Nothing running", t.dim]);
  return parts.map(([text, color]) => div().flex_none().text_color(color).child(text));
}
