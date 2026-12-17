// What a chat's tile shows and scrolls through: what was said before, then its live screen in color with its pictures.
import { div, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, TextView } from "gpui-base";
import { exec, home, settings, terminals } from "herdr";
import { above } from "./screen.js";

const LINE = 15;
// A cell is about half as wide as it is tall, and a picture is sized in cells.
const CELL = LINE / 2;
const PAST_EVERY = 6000;
const FRAME = /^[\s╭╮╰╯─│]+$/;
const CUBE = [0, 95, 135, 175, 215, 255];

const hex = (...parts) => `#${parts.map(p => p.toString(16).padStart(2, "0")).join("")}`;
function paint(t, color) {
  if (typeof color !== "number") return color;
  if (color < 16) return t[`ansi${color}`];
  if (color > 231) { const g = 8 + (color - 232) * 10; return hex(g, g, g); }
  const c = color - 16;
  return hex(CUBE[Math.floor(c / 36)], CUBE[Math.floor(c / 6) % 6], CUBE[c % 6]);
}

const textOf = line => Array.isArray(line) ? line.map(([s]) => s).join("") : "picture";
// Markdown signs and line wraps differ between the transcript and the screen; letters do not.
const letters = s => s.replace(/[^\p{L}\p{N}]/gu, "");

// The screen without its prompt box, right-edge notices, the frame around a picture and blank ends.
function trim(screen) {
  const body = screen.slice(0, above(screen.map(textOf)).length)
    .filter((l, i, all) => !/^\s{30,}\S/.test(textOf(l))
      && !(Array.isArray(l) && FRAME.test(textOf(l)) && [all[i - 1], all[i + 1]].some(n => n && !Array.isArray(n))));
  while (body.length && !textOf(body.at(-1)).trim()) body.pop();
  while (body.length && !textOf(body[0]).trim()) body.shift();
  return body;
}

// Everything said before the first thing the screen still shows.
function before(past, screen) {
  const seen = letters(screen.map(textOf).join(""));
  const at = past.findIndex(([who, text]) => {
    const all = letters(text);
    return who !== "tool" && all.length > 8 && (seen.includes(all.slice(0, 40)) || seen.includes(all.slice(-40)));
  });
  return at < 0 ? past : past.slice(0, at);
}

export class Previews {
  constructor() {
    this.screens = new Map();
    this.pasts = new Map();
    this.scrolls = new Map();
    this.readPast = 0;
    this.statuses = "";
  }

  async ask(what, rows) {
    const pids = new Map(terminals().map(k => [k.address, k.foreground?.pid]));
    const chats = rows.filter(r => pids.get(r.id)).map(r => `${r.id}=${pids.get(r.id)}`);
    if (!chats.length) return {};
    const r = await exec("python3", [`${home()}/.config/herdr-app/mods/work-side/screens.py`, what, ...chats]);
    if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1));
    return JSON.parse(r.stdout);
  }

  // True when a tile changed. One the person has scrolled up stays where it is.
  async look(rows) {
    const statuses = rows.map(r => `${r.id}${r.status}`).join();
    const stale = Date.now() - this.readPast > PAST_EVERY || statuses !== this.statuses;
    const [screens, pasts] = await Promise.all([this.ask("screen", rows.filter(r => r.status === "working")), stale ? this.ask("past", rows) : {}]);
    if (stale) { this.readPast = Date.now(); this.statuses = statuses; }
    let changed = false;
    const keep = (map, id, value) => {
      if (JSON.stringify(map.get(id)) === JSON.stringify(value)) return;
      const s = this.scroll(id);
      if (s.offset().y + s.viewport_size().height >= s.content_size().height - 4) this.toEnd(id);
      map.set(id, value);
      changed = true;
    };
    for (const [id, screen] of Object.entries(screens)) if (screen.length) keep(this.screens, id, trim(screen));
    for (const [id, past] of Object.entries(pasts)) keep(this.pasts, id, past);
    return changed;
  }

  scroll(id) {
    if (!this.scrolls.has(id)) this.scrolls.set(id, ScrollHandle.new());
    return this.scrolls.get(id);
  }

  toEnd(id) { (this.ends ??= new Set()).add(id); }

  release() { for (const s of this.scrolls.values()) s.release(); }

  line(t, l) {
    const row = h_flex().flex_none().whitespace_nowrap();
    if (!Array.isArray(l)) return row.gap(8).pl(CELL * 3).py(4).children(l.pictures.map(p => {
      const wide = p.cols * CELL, tall = l.rows * LINE;
      const box = div().w(wide).h(tall).flex_none().rounded(5).overflow_hidden().border_1().border_color(t.border);
      return p.file ? box.child(image(p.file).w(wide).h(tall))
        : box.flex().items_center().justify_center().text_color(t.dim).child("Picture");
    }));
    return row.h(LINE).children(l.length ? l.map(([s, style]) => {
      const ink = style.f === undefined || style.f === null ? t.foreground : paint(t, style.f);
      const back = style.b === undefined || style.b === null ? null : paint(t, style.b);
      return div().flex_none().text_color(style.r ? back ?? t.background : ink)
        .when(Boolean(back) || Boolean(style.r), el => el.bg(style.r ? ink : back))
        .when(Boolean(style.w), el => el.font_bold()).when(Boolean(style.d), el => el.opacity(0.65)).child(s);
    }) : [" "]);
  }

  entry(t, id, i, [who, text, about]) {
    if (who === "you") return div().flex_none().px(8).py(5).rounded(6).bg(t.hover).text_color(t.foreground).child(text);
    if (who === "tool") return h_flex().flex_none().gap(6).text_size(11.5).text_color(t.dim)
      .child(div().flex_none().text_color(t.ansi6).child(text)).child(div().flex_1().min_w(0).truncate().child(about));
    return div().flex_none().text_color(t.foreground).child(TextView.markdown(`past-${id}-${i}`, text));
  }

  // `asks` is what a chat waits on, which its transcript does not hold yet.
  body(t, r, asks) {
    const live = r.status === "working", screen = live ? this.screens.get(r.id) ?? [] : [];
    const past = live ? before(this.pasts.get(r.id) ?? [], screen) : this.pasts.get(r.id) ?? [];
    const spoken = r.status === "blocked" ? [asks?.question] : past.length || live ? [] : asks?.said ?? [];
    const parts = [
      ...past.map((e, i) => this.entry(t, r.id, i, e)),
      ...spoken.filter(Boolean).map(p => div().flex_none().text_color(t.foreground).child(p)),
      ...(screen.length ? [v_flex().flex_none().font_family(settings().font_family).text_size(10.5).line_height(`${LINE}px`).children(screen.map(l => this.line(t, l)))] : []),
      div().h(1).flex_none(),
    ];
    const scroll = this.scroll(r.id);
    if (this.ends?.delete(r.id)) scroll.scroll_to_item(parts.length - 1);
    return v_flex().id(`preview-${r.id}`).flex_1().min_h(0).px(12).pb(6).gap(8).text_size(12.5).line_height("18px")
      .overflow_y_scrollbar().mode("hover").track_scroll(scroll).children(parts);
  }
}
