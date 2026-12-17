// Over the window: every open piece of work, or every chat at once in the sidebar's groups. Tab switches.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, notify, props, run, setShared, settings, shared, window } from "herdr";
import { Ask } from "./ask.js";
import { Previews } from "./preview.js";
import { Threads } from "./threads.js";
import { age, chats, counts, glyph, groups, mark, waits } from "./work.js";

const EVERY = 1500;
const GAP = 10;
const PAD = 16;
const HEAD = 48;
const TITLE = 34;
const HEADING = 28;
const NARROW = 380;
const SHORT = 260;

export class Wall {
  constructor(cx) {
    this.ask = new Ask();
    this.previews = new Previews();
    this.threads = new Threads(this);
    this.at = null;
    this.size = null;
    this.focus = cx.focus_handle();
    this.focus.focus();
    cx.timer.every(EVERY, cx => { if (window()?.visible) this.look(cx); });
    this.look(cx);
  }

  get view() { return shared("work.view") ?? "work"; }

  look(cx) {
    if (this.looking) return;
    this.looking = true;
    cx.spawn(async cx => {
      try {
        const changed = this.view === "work" ? await this.threads.look() : (await Promise.all([
          this.previews.look(chats()), ...chats().filter(r => r.status !== "working").map(r => this.ask.listen(r))])).some(Boolean);
        this.failed = null;
        if (changed) cx.notify();
      } catch (e) {
        const why = String(e.message ?? e);
        if (why !== this.failed) notify({ title: "The wall could not read everything", body: why, level: "error" });
        this.failed = why;
      } finally {
        this.looking = false;
      }
    });
  }

  show(view, cx) {
    setShared("work.view", view);
    this.look(cx);
    cx.notify();
  }

  leave() {
    setShared("work.wall", null);
    closeOverlay(props().overlay);
  }

  close() { this.previews.release(); }

  go(r) {
    this.leave();
    run("pane.focus", { pane: r.agent.pane });
  }

  key(e, cx, placed) {
    if (e.key === "escape") this.leave();
    else if (e.key === "t") run("work-side.tidy");
    else if (e.key === "tab") this.show(this.view === "work" ? "chats" : "work", cx);
    else if (!(this.view === "work" ? this.threads.key(e, cx) : this.chatKey(e, cx, placed))) return;
    cx.stop_propagation();
    cx.notify();
  }

  chatKey(e, cx, placed) {
    const now = placed.find(p => p.r.id === this.at), r = now?.r;
    if (!r) return false;
    const option = /^\d$/.test(e.key) && r.status === "blocked" && this.ask.heard.get(r.id)?.options.find(o => o.digit === e.key);
    const step = { right: 1, left: -1 }[e.key], rise = { down: 1, up: -1 }[e.key];
    if (step) this.at = placed[Math.min(placed.length - 1, Math.max(0, placed.indexOf(now) + step))].r.id;
    else if (rise) {
      const beyond = placed.filter(p => (p.y - now.y) * rise > 0);
      const far = p => Math.abs(p.y - now.y) * 10000 + Math.abs(p.x - now.x);
      this.at = beyond.sort((a, b) => far(a) - far(b))[0]?.r.id ?? r.id;
    }
    else if (e.key === "enter") this.go(r);
    else if (e.key === "r" && r.status !== "blocked") this.ask.reply(r, cx);
    else if (option) this.ask.answer(r, option, cx);
    else return false;
    return true;
  }

  tile(t, { r, width, height }) {
    const on = r.id === this.at, rest = waits(r) ? t[r.status] : t.border;
    return v_flex().id(`wall-${r.id}`).w(width).h(height).flex_none().overflow_hidden().rounded(10).bg(t.background)
      .border_1().border_color(on ? t.accent : rest).cursor_pointer().when(!on && !waits(r), el => el.hover(s => s.border_color(t.input)))
      .on_click(() => this.go(r))
      .child(h_flex().h(TITLE).flex_none().px(12).gap(8).items_center()
        .child(mark(t, r.status, r.program))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(r.name))
        .when(Boolean(r.agent.since), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(age(r.agent.since)))))
      .child(this.previews.body(t, r, r.status === "working" ? null : this.ask.heard.get(r.id)))
      .when(waits(r) || this.ask.open === r.id || this.ask.notes.has(r.id), el => el.child(div().flex_none().px(12).py(10).child(this.ask.controls(t, r, on))))
      .when(r.status === "working" && Boolean(r.doing) && this.ask.open !== r.id, el => el.child(div().flex_none().px(12).py(8).border_t(1).border_color(t.border)
        .truncate().text_size(11.5).text_color(t.dim).child(r.doing)));
  }

  // Groups in the sidebar's order, side by side while they fit; a row's tiles share its whole width.
  bands() {
    const inner = (this.size?.width ?? 0) - PAD * 2;
    const across = Math.max(1, Math.floor((inner + GAP) / (NARROW + GAP)));
    const bands = [];
    for (const g of groups()) {
      const rows = g.rows.filter(r => r.agent);
      if (!rows.length) continue;
      const span = Math.min(rows.length, across), band = bands.at(-1);
      if (band && band.used + span <= across) { band.groups.push({ ...g, rows, span }); band.used += span; }
      else bands.push({ used: span, groups: [{ ...g, rows, span }] });
    }
    for (const b of bands) b.lines = Math.max(...b.groups.map(g => Math.ceil(g.rows.length / g.span)));
    const lines = bands.reduce((n, b) => n + b.lines, 0);
    const room = (this.size?.height ?? 0) - HEAD - PAD - bands.length * HEADING - GAP * (lines - 1);
    const height = Math.max(SHORT, Math.floor(room / Math.max(1, lines)));
    let line = 0;
    for (const b of bands) {
      const width = Math.floor((inner - GAP * (b.used - 1)) / b.used);
      let left = 0;
      for (const g of b.groups) {
        g.width = width * g.span + GAP * (g.span - 1);
        g.tiles = g.rows.map((r, i) => ({ r, width, height, x: left + i % g.span, y: line + Math.floor(i / g.span) }));
        left += g.span;
      }
      line += b.lines;
    }
    return bands;
  }

  chatWall(t, bands) {
    return v_flex().id("wall-tiles").flex_1().min_h(0).px(PAD).pb(PAD).gap(GAP).overflow_y_scrollbar().mode("hover")
      .children(bands.map(b => h_flex().flex_none().items_start().gap(GAP).children(b.groups.map(g => v_flex().w(g.width).flex_none()
        .child(h_flex().h(HEADING).px(4).gap(8).items_center().text_size(12.5).font_medium().text_color(t.muted)
          .child(g.name).child(div().font_normal().text_color(t.dim).child(String(g.rows.length))))
        .child(h_flex().flex_wrap().gap(GAP).children(g.tiles.map(p => this.tile(t, p))))))));
  }

  tab(t, view, name) {
    const on = this.view === view;
    return h_flex().id(`wall-view-${view}`).h(26).px(10).items_center().rounded(7).cursor_pointer()
      .text_color(on ? t.foreground : t.dim).when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.text_color(t.foreground)))
      .on_click((_e, cx) => this.show(view, cx)).child(name);
  }

  tidy(t) {
    const busy = shared("work.tidying");
    return h_flex().id("wall-tidy").h(26).px(8).gap(6).items_center().rounded(7).font_normal().text_color(busy ? t.working : t.dim)
      .when(!busy, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Sort chats into named groups  T").on_click(() => run("work-side.tidy")))
      .child(busy ? glyph("spinner", 13).spin(900) : glyph("broom", 14)).child(busy ? "Tidying" : "Tidy");
  }

  render(t) {
    const work = this.view === "work", bands = work ? [] : this.bands();
    const placed = bands.flatMap(b => b.groups.flatMap(g => g.tiles));
    if (!work && !placed.some(p => p.r.id === this.at)) this.at = (placed.find(p => waits(p.r)) ?? placed[0])?.r.id ?? null;
    // The reply field had the keyboard and is gone: arrows should work again.
    if (this.replying && !this.ask.open) this.focus.focus();
    this.replying = this.ask.open;
    const hint = work ? this.threads.hint() : `Enter opens   ${placed.find(p => p.r.id === this.at)?.r.status === "blocked" ? "Number answers" : "R replies"}`;
    return v_flex().id("wall").size_full().bg(t.chrome).track_focus(this.focus)
      .on_key_down((e, cx) => this.key(e, cx, placed))
      .on_size_change((s, cx) => {
        const zoom = settings().zoom;
        this.size = { width: s.width / zoom, height: s.height / zoom };
        cx.notify();
      })
      .child(h_flex().h(HEAD).flex_none().px(PAD).gap(12).items_center().text_size(12.5).font_medium()
        .child(h_flex().gap(2).child(this.tab(t, "work", "Work")).child(this.tab(t, "chats", "Chats")))
        .children(counts(t, chats())).child(this.tidy(t)).child(div().flex_1())
        .child(div().flex_none().font_normal().text_size(11.5).text_color(t.dim).child(`Tab switches   Arrows move   ${hint}   Esc closes`)))
      .when(Boolean(this.size), el => el.child(work ? this.threads.render(t) : this.chatWall(t, bands)));
  }
}
