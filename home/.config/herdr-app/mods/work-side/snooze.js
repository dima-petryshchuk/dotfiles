// Hiding a chat until a time: the tab is put away and the time is kept on its terminal, so it survives a restart.
import { hc, notify, panes, run, spaces, terminals } from "herdr";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function morning(days) {
  const at = new Date();
  at.setDate(at.getDate() + days);
  at.setHours(9, 0, 0, 0);
  return at.getTime();
}

// Days to the next Monday, a week when today is one.
const toMonday = () => (8 - new Date().getDay()) % 7 || 7;

export const choices = () => {
  const list = [["1 hour", Date.now() + 3600000], ["3 hours", Date.now() + 3 * 3600000], ["Tomorrow", morning(1)]];
  return toMonday() === 1 ? list : [...list, ["Monday", morning(toMonday())]];
};

export function when(ms) {
  const at = new Date(ms), hour = at.getHours(), minute = at.getMinutes();
  const time = `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${hour < 12 ? "AM" : "PM"}`;
  return at.toDateString() === new Date().toDateString() ? time : `${DAYS[at.getDay()]} ${time}`;
}

const label = async (terminal, ...labels) => {
  const r = await hc(["label", terminal, ...labels]);
  if (r.code !== 0) throw new Error(r.stderr.trim());
};

export async function snooze(tab, terminal, until) {
  run("tab.settle", { id: tab });
  await label(terminal, `snooze=${until}`, "woke=");
}

// Brings back what is due, and forgets the time of a chat that came back by itself.
export async function wake() {
  const held = new Map(terminals().filter(k => k.state === "live" && k.labels?.snooze).map(k => [k.address, k]));
  if (!held.size) return;
  const tabs = new Map(spaces().flatMap(s => s.tabs.map(tab => [tab.id, tab])));
  for (const pane of panes().filter(p => held.has(p.terminal))) {
    const term = held.get(pane.terminal), tab = tabs.get(pane.tab);
    if (!tab?.settled) { await label(term.address, "snooze="); continue; }
    if (Number(term.labels.snooze) > Date.now()) continue;
    run("tab.unsettle", { id: tab.id });
    await label(term.address, "snooze=", "woke=1");
    notify({ title: `${tab.name} is back`, body: term.labels["tidy.need"] || "Its snooze is over.", action: { name: "tab.select", args: { id: tab.id } } });
  }
}

// Seen once on screen, a woken chat is an ordinary one again.
export const seen = terminal => label(terminal, "woke=");
