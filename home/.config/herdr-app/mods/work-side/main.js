// The "work" layout's own parts, one per `part` prop: the sidebar list, its top, the usage row,
// the window edge and the wall of work and chats.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, exec, focused, home, nextCommand, notify, panes, openOverlay, props, run, setAgentOrder, setShared, shared, theme, window } from "herdr";
import { Ask } from "./ask.js";
import { choices, seen, snooze, wake, when } from "./snooze.js";
import { checkStopped } from "./stopped.js";
import { Usage } from "./usage.js";
import { Wall } from "./wall.js";
import { MARK, age, away, chats, counts, glyph, groups, heat, mark, shortcut, waiting, waits } from "./work.js";

function jump() {
  const next = waiting()[0];
  if (next) run("pane.focus", { pane: next.agent.pane });
}

// Past this much context a chat is offered a fresh one that starts from its handoff note.
const FULL = 70;

async function handOff(r) {
  const busy = shared("work.handing") ?? [];
  if (busy.includes(r.id)) return;
  setShared("work.handing", [...busy, r.id]);
  try {
    const made = await exec("python3", [`${home()}/.config/herdr-app/mods/work-side/handoff.py`, r.id], { timeout: 600000 });
    if (made.code !== 0) throw new Error(made.stderr.trim().split("\n").at(-1));
    const { folder, start } = JSON.parse(made.stdout);
    const tab = run("tab.new", { name: `${r.name} 2`, space: r.space.id, folder, argv: ["/bin/zsh", "-lic", start], focus: false });
    notify({ title: `${r.name} handed off`, body: `${r.name} 2 is reading its note.`, level: "success", action: { name: "tab.select", args: { id: tab.tab } } });
  } catch (e) {
    notify({ title: `${r.name} was not handed off`, body: String(e.message ?? e), level: "error" });
  } finally {
    setShared("work.handing", (shared("work.handing") ?? []).filter(id => id !== r.id));
  }
}

// The chat's own web app in a pane beside it; again closes it.
function preview(r) {
  const open = panes().find(p => p.tab === r.tab.id && p.mod === "work-preview");
  if (open) run("pane.close", { pane: open.pane });
  else {
    const made = run("pane.split", { pane: r.agent.pane, direction: "right", mod: "work-preview", props: { chat: r.id } });
    if (made?.pane) run("pane.rename", { pane: made.pane, name: "Preview" });
  }
}

// Before the chat on screen is put away: the next one that waits, else its neighbour in the list.
function moveOn(r) {
  if (!r.shown) return;
  const list = chats(), at = list.findIndex(c => c.id === r.id);
  const next = waiting(list)[0] ?? list[at + 1] ?? list[at - 1];
  if (next) run("pane.focus", { pane: next.agent.pane });
}

function toggleWall() {
  const open = shared("work.wall");
  if (open) closeOverlay(open);
  setShared("work.wall", open ? null : openOverlay({ mod: "work-side", kind: "dialog", width: 0.96, height: 0.94, props: { part: "wall" } }));
}

// Sorts the chats into named spaces; the same script the herdr-cleanup skill runs.
async function tidy() {
  if (shared("work.tidying")) return;
  setShared("work.tidying", true);
  try {
    const r = await exec("python3", [`${home()}/.config/herdr-app/mods/work-side/tidy.py`], { timeout: 180000 });
    if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1));
    notify({ title: r.stdout.trim(), level: "success" });
  } catch (e) {
    notify({ title: "Tidy stopped", body: String(e.message ?? e), level: "error" });
  } finally {
    setShared("work.tidying", false);
  }
}

export default class WorkSide extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "list";
    this.pressed = this.over = this.hovered = null;
    if (this.part === "wall") { this.wall = new Wall(cx); return; }
    if (this.part === "usage") { this.usage = new Usage(cx); return; }
    if (this.part === "list") { this.scroll = ScrollHandle.new(); this.ask = new Ask(); }
    if (checking() || !["list", "edge"].includes(this.part)) return;
    cx.timer.every(30000, cx => { if (window()?.visible) cx.notify(); });
    // Only the top edge listens: it is on screen even with the sidebar hidden.
    if (props()?.side !== "top") return;
    setShared("work.wall", null);
    setShared("work.tidying", false);
    setShared("work.handing", []);
    cx.timer.every(20000, cx => cx.spawn(wake));
    cx.timer.every(4000, cx => { if (!shared("work.tidying")) cx.spawn(checkStopped); });
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "attention") jump();
        else if (command === "wall") toggleWall();
        else if (command === "tidy") tidy();
        else if (command === "preview") { const r = chats().find(r => r.shown); if (r) preview(r); }
      }
    });
  }

  close() {
    if (this.part === "wall") { setShared("work.wall", null); this.wall.close(); }
  }

  button(t, id, name, label, action) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
      .accessibility_label(label).tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(glyph(name, 15));
  }

  // Warms as chats wait and goes dark when none do.
  edge(t) {
    const list = waiting();
    return div().size_full().bg(list.some(r => r.status === "blocked") ? t.blocked : t.working)
      .opacity(heat(list)).transition("opacity", { duration: 1600, easing: "ease-out" });
  }

  top(t) {
    return h_flex().size_full().pt(8).pr(8).items_center().justify_end()
      .child(this.button(t, "work-hide", "sidebar", "Hide sidebar", () => run("layout.toggle", { id: "sidebar" })));
  }

  search(t) {
    return h_flex().id("work-search").h(28).mx(8).flex_none().items_center().px(8).gap(8).rounded(7)
      .bg(t.hover).text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
      .on_click(() => run("app.palette"))
      .child(h_flex().w(MARK).flex_none().justify_center().child(glyph("search", 13)))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child("Search or run"))
      .child(div().flex_none().text_size(11).child(shortcut("app.palette")));
  }

  // What the whole list adds up to; a press goes to the next chat that waits.
  summary(t) {
    const next = waiting()[0];
    return h_flex().h(34).mx(8).mt(4).flex_none().items_center()
      .child(h_flex().id("work-summary").h(26).px(8).gap(10).min_w(0).items_center().rounded(7).text_size(11.5).font_medium()
        .when(Boolean(next), el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(jump)
          .tooltip(`Go to ${next.name}  ${shortcut("work-side.attention")}`))
        .children(counts(t, chats())))
      .child(div().flex_1())
      .child(shared("work.tidying")
        ? h_flex().id("work-tidying").size(26).flex_none().items_center().justify_center().tooltip("Tidying chats").child(glyph("spinner", 13).text_color(t.working).spin(900))
        : this.button(t, "work-tidy", "broom", "Tidy chats into groups", tidy))
      .child(this.button(t, "work-chats", "archive", `Find a past chat  ${shortcut("mod.open:work-chats")}`, () => run("mod.open", { name: "work-chats" })))
      .child(this.button(t, "work-wall", "layers", `Open work and all chats  ${shortcut("work-side.wall")}`, toggleWall))
      .child(this.button(t, "work-new-space", "plus", "New space", () => run("space.new")));
  }

  // Dropping a heading on another puts its space there.
  drop(space) {
    const from = this.pressed;
    this.pressed = this.over = null;
    if (!from) return;
    if (from === space.id) run("space.select", { id: space.id });
    else run("space.move", { id: from, index: space.index });
  }

  hover(el, id) {
    return el.on_hover((on, cx) => { if (on) this.hovered = id; else if (this.hovered === id) this.hovered = null; cx.notify(); });
  }

  heading(t, group, first) {
    const { space, id, name } = group;
    const over = this.pressed && this.over === id && this.pressed !== id;
    const row = h_flex().id(`work-group-${id}`).h(26).px(8).when(!first, el => el.mt(10)).flex_none().items_center().gap(6).rounded(7)
      .text_size(11.5).font_medium().text_color(space?.active ? t.muted : t.dim);
    if (!space) return row.child(name);
    return this.hover(row, id).cursor_pointer().hover(s => s.text_color(t.foreground)).when(Boolean(over), el => el.bg(t.selected))
      .when(this.pressed === id && Boolean(this.over) && this.over !== id, el => el.opacity(0.5))
      .on_mouse_down("left", () => { this.pressed = this.over = id; })
      .on_mouse_move((_e, cx) => { if (this.pressed && this.over !== id) { this.over = id; cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => { this.drop(space); cx.notify(); })
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 216, props: { tab: "space", target: { id } } }))
      .child(div().flex_1().min_w(0).truncate().child(name))
      .when(Boolean(space.machine), el => el.child(div().flex_none().font_normal().child(space.machine)))
      .when(this.hovered === id && !this.pressed, el => el.child(this.button(t, `work-add-${id}`, "plus", `New tab in ${name}`,
        () => run("tab.new", { space: id })).size(20).mr(-3)));
  }

  row(t, r) {
    // Claude is the default program here, so only another agent shows its icon.
    const other = r.agent && r.program?.icon && r.program.key !== "claude" ? r.program : null;
    const open = () => r.agent ? run("pane.focus", { pane: r.agent.pane }) : run("tab.select", { id: r.tab.id });
    const on = this.hovered === r.id;
    const canReply = on && r.status === "idle" && this.ask.open !== r.id;
    const canSnooze = r.agent && r.alone && r.status !== "blocked" && (on || this.snoozing === r.id);
    const line = this.hover(h_flex().id(`work-row-${r.id}`), r.id).h(30).px(8).gap(8).rounded(7).flex_none().items_center().cursor_pointer()
      .when(r.shown, el => el.bg(t.selected)).when(!r.shown, el => el.hover(s => s.bg(t.hover)))
      .on_click(open)
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: r.tab.id, space: r.space.id } } }))
      .child(mark(t, r.status, r.program))
      .child(div().flex_1().min_w(0).truncate().text_color(r.shown || waits(r) ? t.foreground : t.muted)
        .when(waits(r), el => el.font_medium()).child(r.name))
      .when(Boolean(other), el => el.child(other.tint ? svg(other.icon).size(13).flex_none().text_color(t.dim) : image(other.icon).size(13).flex_none()))
      .when(canReply, el => el.child(this.button(t, `work-reply-${r.id}`, "square-pen", `Reply to ${r.name}`, cx => this.ask.reply(r, cx)).size(20).mr(-3)))
      .when(on && r.shown && Boolean(r.agent), el => el.child(this.button(t, `work-preview-${r.id}`, "monitor", `Its web app beside it  ${shortcut("work-side.preview")}`, () => preview(r)).size(20).mr(-3)))
      .when(canSnooze, el => el.child(this.button(t, `work-snooze-${r.id}`, "clock", "Snooze", cx => {
        this.snoozing = this.snoozing === r.id ? null : r.id; cx.notify(); }).size(20).mr(-3)))
      .when(Boolean(r.agent), el => el.child(this.facts(t, r, canReply || canSnooze)));
    const card = r.agent ? this.ask.card(t, r) : null;
    const line2 = r.woke && !r.shown ? `Back: ${r.need ?? "its snooze is over"}` : r.need;
    return v_flex().flex_none().child(line).when(canSnooze && this.snoozing === r.id, el => el.child(this.times(t, r)))
      .when(Boolean(card), el => el.child(card))
      .when(!card && Boolean(line2), el => el.child(div().id(`work-need-${r.id}`).mt(-4).pl(30).pr(8).pb(6).cursor_pointer().on_click(open)
        .text_size(12).line_height("17px").text_color(t.working).child(line2)));
  }

  // When a snoozed chat should come back.
  times(t, r) {
    return h_flex().flex_wrap().gap(4).pl(30).pr(8).pb(8).children(choices().map(([name, until]) =>
      this.ask.button(t, `work-snooze-${r.id}-${name}`, name, cx => {
        this.snoozing = null;
        moveOn(r);
        cx.spawn(() => snooze(r.tab.id, r.id, until));
        cx.notify();
      }).tooltip(`Back ${when(until)}`)));
  }

  // How full the chat is and how long ago it last moved; a finished one offers to be put away.
  facts(t, r, busy) {
    const full = r.context, handing = (shared("work.handing") ?? []).includes(r.id);
    const offer = full >= FULL && !r.done && (r.status === "idle" || r.status === "done");
    return h_flex().flex_none().gap(8).items_center().text_size(11.5).text_color(t.dim)
      .when(r.done && r.alone, el => el.child(h_flex().id(`work-done-${r.id}`).h(20).px(6).gap(4).items_center().rounded(5)
        .text_color(t.done).cursor_pointer().hover(s => s.bg(t.selected)).tooltip("Put away. It keeps running.")
        .on_click((_e, cx) => { cx.stop_propagation(); moveOn(r); run("tab.settle", { id: r.tab.id }); })
        .child(glyph("check", 11)).child("Done")))
      .when(handing, el => el.child(h_flex().gap(5).items_center().text_color(t.working).child(glyph("spinner", 11).spin(900)).child("Writing note")))
      .when(offer && !handing, el => el.child(h_flex().id(`work-handoff-${r.id}`).h(20).px(6).items_center().rounded(5).text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.selected)).tooltip("It writes a handoff note, and a fresh chat starts from it")
        .on_click((_e, cx) => { cx.stop_propagation(); handOff(r); }).child("Hand off")))
      .when(!busy && full !== null, el => el.child(div().id(`work-context-${r.id}`).tooltip(`${full}% of its context used`)
        .text_color(full >= 80 ? t.blocked : full >= 60 ? t.working : t.dim).child(`${full}%`)))
      .when(!busy && Boolean(r.agent?.since), el => el.child(div().w(28).text_right().whitespace_nowrap()
        .text_color(r.status === "blocked" ? t.blocked : t.dim).child(age(r.agent.since))));
  }

  // Sits under the list and opens upward, so its own row never moves.
  putAway(t, tabs) {
    const open = this.showAway;
    return v_flex().flex_none().px(8).pt(4)
      .when(Boolean(open), el => el.child(v_flex().id("work-away-list").flex_none().h(28 * Math.min(tabs.length, 7)).overflow_y_scrollbar().mode("hover").children(tabs.map(a => h_flex().id(`work-away-${a.id}`).h(28).pl(30).pr(8).items_center().rounded(7)
        .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover)).tooltip("Open it and put it back in the list")
        .on_click(() => run("tab.select", { id: a.id })).child(div().flex_1().min_w(0).truncate().child(a.name))
        .when(a.until !== null, el => el.child(div().flex_none().text_size(11.5).child(when(a.until))))))))
      .child(h_flex().id("work-away").h(26).px(8).gap(6).items_center().rounded(7).text_size(11.5).font_medium().text_color(t.dim)
        .cursor_pointer().hover(s => s.text_color(t.foreground)).on_click((_e, cx) => { this.showAway = !open; cx.notify(); })
        .child(glyph(open ? "chevron-down" : "chevron-right", 11)).child(`Put away ${tabs.length}`));
  }

  helperRow(t, { helper: k, depth, status }) {
    const shown = focused()?.agent === k.address;
    return h_flex().id(`work-helper-${k.address}`).h(26).pl(8 + depth * 22).pr(8).gap(8).rounded(7).flex_none().items_center().cursor_pointer()
      .when(shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .on_click(() => run("terminal.peek", { terminal: k.address }))
      .child(mark(t, status, null))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(k.name || k.template || k.program?.name || k.address));
  }

  list(t, cx) {
    const all = groups(), rows = all.flatMap(g => g.rows);
    const talking = rows.filter(r => r.agent);
    setAgentOrder(talking.map(r => r.agent.address));
    this.ask.follow(talking.filter(r => waits(r) && !r.shown), cx);
    let at = -1;
    const items = all.flatMap((group, i) => [{ el: this.heading(t, group, i === 0) },
      ...group.rows.flatMap(r => [{ shown: r.shown, el: this.row(t, r) }, ...(r.helpers ?? []).map(h => ({ el: this.helperRow(t, h) }))])])
      .map((item, i) => { if (item.shown) at = i; return item.el; });
    for (const r of talking) if (r.woke && r.shown) cx.spawn(() => seen(r.id));
    const gone = away();
    const shown = rows.find(r => r.shown)?.id;
    if (shown !== this.revealed && at >= 0) { this.revealed = shown; this.scroll.scroll_to_item(at); }
    return v_flex().size_full().min_h(0).text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (this.pressed && e.pressed_button !== "left") { this.pressed = this.over = null; cx.notify(); }
      })
      .child(this.search(t))
      .child(this.summary(t))
      .child(v_flex().id("work-list").flex_1().min_h(0).px(8).pb(8).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .children(items))
      .when(gone.length > 0, el => el.child(this.putAway(t, gone)));
  }

  render(cx) {
    const t = theme();
    switch (this.part) {
      case "wall": return this.wall.render(t);
      case "usage": return this.usage.render(t);
      case "edge": return this.edge(t);
      case "top": return this.top(t);
      default: return this.list(t, cx);
    }
  }
}
