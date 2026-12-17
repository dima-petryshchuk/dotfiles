// Every open piece of work by where it stands: projects, branches and worktrees, and the chats on each.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, home, run, setShared, shared, terminals } from "herdr";
import { age, chats, glyph, mark, waits } from "./work.js";

const EVERY = 15000;
const SHOWN = 12;
const COLUMNS = [["moving", "Moving"], ["waiting", "Waiting on someone"], ["finish", "To finish"], ["quiet", "Quiet"]];
const LANDED = "landed";

const base = path => path.split("/").filter(Boolean).pop() ?? path;
const short = path => path.replace(home(), "~").replace(/^\/private\/tmp\/claude-501\/.*\/scratchpad\//, "scratchpad/");
const parts = t => t.kind === "project" ? t.branches : [t];
const sum = (t, key) => parts(t).reduce((n, b) => n + b[key].length, 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// Commits on main itself are done but not pushed; on a branch they are not on main.
const commitWords = (t, n) => t.main ? `${n} not pushed` : `${n} not on main`;

export class Threads {
  constructor(wall) {
    this.wall = wall;
    this.at = null;
    this.read = 0;
  }

  get found() { return shared("work.threads"); }

  async look() {
    if (Date.now() - this.read < EVERY) return false;
    this.read = Date.now();
    const pids = new Map(terminals().map(k => [k.address, k.foreground?.pid]));
    const live = chats().filter(r => pids.get(r.id)).map(r => `${r.id}=${pids.get(r.id)}`);
    const r = await exec("python3", [`${home()}/.config/herdr-app/mods/work-side/threads.py`, ...live]);
    if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1));
    const found = JSON.parse(r.stdout);
    if (JSON.stringify(found) === JSON.stringify(this.found)) return false;
    setShared("work.threads", found);
    return true;
  }

  columns() {
    const { threads, landed, chats: where } = this.found, all = chats();
    const on = t => all.filter(r => where[r.id] === t.id);
    // A chat at work in a landed worktree makes it live again.
    const open = [...threads, ...landed.filter(t => on(t).some(r => r.status !== "idle"))].map(t => {
      const mine = on(t);
      return { ...t, chats: mine, state: mine.some(r => r.status === "working" || waits(r)) ? "moving" : t.state };
    });
    const loose = all.filter(r => !open.some(t => t.chats.includes(r)));
    open.push(...loose.map(r => ({ id: `chat:${r.id}`, kind: "chat", name: r.name, what: r.doing ?? "", chats: [r], state: "moving", at: (r.agent.since ?? Date.now()) / 1000, branches: [] })));
    const columns = COLUMNS.map(([state, name]) => ({ name, items: open.filter(t => t.state === state)
      .sort((a, b) => b.chats.length - a.chats.length || b.at - a.at) }));
    const left = landed.filter(t => !open.some(o => o.id === t.id));
    if (left.length) columns[3].items.push({ id: LANDED, kind: "landed", name: `${plural(left.length, "branch", "branches")} already on main`, what: `${plural(left.filter(b => b.folder).length, "still has", "still have")} a folder on disk`, chats: [], list: left, at: 0, branches: [] });
    return columns.filter(c => c.items.length);
  }

  current(columns) {
    const all = columns.flatMap(c => c.items);
    return all.find(t => t.id === this.at) ?? all[0];
  }

  hint() {
    if (!this.found) return "";
    const t = this.current(this.columns());
    return t?.chats.length ? "Enter opens its chat" : t?.kind === "landed" ? "" : "Enter starts a chat";
  }

  key(e, _cx) {
    if (!this.found) return false;
    const columns = this.columns(), now = this.current(columns);
    const x = columns.findIndex(c => c.items.includes(now)), y = columns[x]?.items.indexOf(now);
    const side = { right: 1, left: -1 }[e.key], down = { down: 1, up: -1 }[e.key];
    if (side) { const to = columns[Math.min(columns.length - 1, Math.max(0, x + side))]; this.at = to.items[Math.min(y, to.items.length - 1)].id; }
    else if (down) this.at = columns[x].items[Math.min(columns[x].items.length - 1, Math.max(0, y + down))].id;
    else if (e.key === "enter" && now.kind !== "landed") now.chats.length ? this.wall.go(now.chats[0]) : this.start(now);
    else return false;
    return true;
  }

  // A branch with no checkout has no folder to work in, so its chat starts in the repo.
  start(t) {
    const folder = parts(t).find(b => b.folder)?.folder ?? t.folder ?? `${home()}/Documents/JuneWS/Repos/${t.repo}`;
    this.wall.leave();
    run("tab.new", { name: t.name.slice(0, 28), folder, argv: ["/bin/zsh", "-lic", "cc"] });
  }

  facts(t, b) {
    const commits = sum(b, "commits"), files = sum(b, "files");
    return [
      commits && h_flex().flex_none().gap(4).items_center().child(glyph("git-branch", 11)).child(commitWords(b, commits)),
      files && div().flex_none().text_color(t.working).child(`${files} uncommitted`),
    ].filter(Boolean);
  }

  card(t, item, on) {
    const facts = item.kind === "chat" || item.kind === "landed" ? [] : this.facts(t, item);
    const kind = { project: "folder", branch: "git-branch", chat: "terminal", landed: "check" }[item.kind];
    return v_flex().id(`thread-${item.id}`).flex_none().px(12).py(10).gap(5).rounded(9).bg(t.background).cursor_pointer()
      .border_1().border_color(on ? t.accent : t.border).when(!on, el => el.hover(s => s.border_color(t.input)))
      .on_click((_e, cx) => { this.at = item.id; cx.notify(); })
      .child(h_flex().gap(8).items_center()
        .child(h_flex().w(14).flex_none().justify_center().text_color(t.dim).child(glyph(kind, 12)))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(item.name))
        .when(item.at > 0, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(age(item.at * 1000)))))
      .when(Boolean(item.what), el => el.child(div().pl(22).max_h(34).overflow_hidden().text_size(12).line_height("17px").text_color(t.muted).child(item.what)))
      .when(item.state === "waiting" && Boolean(item.after), el => el.child(div().pl(22).max_h(34).overflow_hidden().text_size(12).line_height("17px").text_color(t.working).child(item.after[1])))
      .when(facts.length > 0, el => el.child(h_flex().pl(22).gap(12).text_size(11.5).text_color(t.dim).children(facts)))
      .when(item.kind !== "chat", el => el.children(item.chats.map(r => h_flex().pl(22).gap(6).items_center().text_size(12).text_color(t.foreground)
        .child(mark(t, r.status, r.program)).child(div().flex_1().min_w(0).truncate().child(r.name)))));
  }

  button(t, id, label, action) {
    return h_flex().id(id).h(28).px(10).flex_none().items_center().rounded(7).bg(t.hover).text_size(12.5).text_color(t.foreground).cursor_pointer()
      .hover(s => s.bg(t.selected)).on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(label);
  }

  section(t, name, rows) {
    return v_flex().flex_none().gap(4).child(div().text_size(11.5).font_medium().text_color(t.dim).child(name)).children(rows);
  }

  list(t, name, all) {
    const more = all.length - SHOWN;
    return this.section(t, name, [...all.slice(0, SHOWN), ...(more > 0 ? [`and ${more} more`] : [])]
      .map(s => div().text_size(12).line_height("17px").text_color(t.muted).child(s)));
  }

  detail(t, item) {
    const branches = item.kind === "branch" ? [item] : item.branches;
    const text = s => div().text_size(12.5).line_height("18px").text_color(t.foreground).child(s);
    const about = { project: "Project", branch: item.repo, chat: "Chat with no project or branch", landed: "Nothing on these is missing from main" }[item.kind];
    return v_flex().id("thread-detail").w(360).flex_none().min_h(0).p(16).gap(16).rounded(10).bg(t.background).border_1().border_color(t.border)
      .overflow_y_scrollbar().mode("hover")
      .child(v_flex().flex_none().gap(3)
        .child(div().text_size(15).line_height("20px").font_medium().text_color(t.foreground).child(item.name))
        .child(div().text_size(12).text_color(t.dim).child(item.unlisted ? `${about}, not in the index yet` : about)))
      .when(item.kind !== "landed", el => el.child(h_flex().flex_none().flex_wrap().gap(6)
        .children(item.chats.map(r => this.button(t, `thread-open-${r.id}`, `Open ${r.name}`, () => this.wall.go(r)).max_w_full().overflow_hidden()))
        .when(item.kind !== "chat", el => el.child(this.button(t, "thread-new", "New chat here", () => this.start(item))))
        .when(Boolean(item.file), el => el.child(this.button(t, "thread-notes", "Open notes", () => exec("open", [`${item.folder}/${item.file}`]))))))
      .when(Boolean(item.what) && item.kind !== "branch", el => el.child(text(item.what)))
      .when(Boolean(item.where), el => el.child(this.section(t, "Where it stands", [text(item.where)])))
      .when(Boolean(item.after), el => el.child(this.section(t, item.after[0], [text(item.after[1])])))
      .children(branches.flatMap(b => [
        item.kind === "project" && this.section(t, "Branch", [text(b.branch ?? base(b.folder))]),
        b.commits.length && this.list(t, commitWords(b, plural(b.commits.length, "commit", "commits")), b.commits),
        b.files.length && this.list(t, plural(b.files.length, "file uncommitted", "files uncommitted"), b.files),
        b.folder && this.section(t, "Folder", [div().text_size(12).line_height("17px").text_color(t.muted).child(short(b.folder))]),
      ].filter(Boolean)))
      .when(item.kind === "landed", el => el.children([["With a folder", item.list.filter(b => b.folder)], ["Branch only", item.list.filter(b => !b.folder)]]
        .filter(([, l]) => l.length).map(([name, l]) => this.section(t, name, l.map(b => h_flex().gap(8).text_size(12).line_height("17px").text_color(t.muted)
          .child(div().flex_1().min_w(0).truncate().child(b.branch ?? b.name)).child(div().flex_none().text_color(t.dim).child(age(b.at * 1000))))))));
  }

  render(t) {
    if (!this.found) return h_flex().flex_1().items_center().justify_center().text_size(12.5).text_color(t.dim).child("Reading projects and branches");
    const columns = this.columns(), now = this.current(columns);
    return h_flex().flex_1().min_h(0).items_stretch().px(16).pb(16).gap(12)
      .children(columns.map(c => v_flex().flex_1().min_w(0).min_h(0)
        .child(h_flex().h(28).flex_none().px(4).gap(8).items_center().text_size(12.5).font_medium().text_color(t.muted)
          .child(c.name).child(div().font_normal().text_color(t.dim).child(String(c.items.length))))
        .child(v_flex().id(`threads-${c.name}`).flex_1().min_h(0).gap(8).overflow_y_scrollbar().mode("hover")
          .children(c.items.map(item => this.card(t, item, item.id === now?.id))))))
      .when(Boolean(now), el => el.child(this.detail(t, now)));
  }
}
