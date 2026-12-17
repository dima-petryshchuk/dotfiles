// A chat's own web app beside it, and React Grab over it: point at something, say what to change, and it goes to a chat.
// props: { chat } the chat's terminal. The frame ring and page input are adapted from Over9k's Preview (MIT).
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { Buffer } from "buffer";
import { writeFile } from "fs/promises";
import { agents, appHome, checking, exec, hc, nextCommand, panes, props, spaces, terminals, theme, window } from "herdr";
import { WebSession, devServers, keyFields } from "./web.js";

const RING = 10;
const RELOAD_MS = 140; // Herdr shows a changed image about this long after the write
const FRAME_MS = 30;
const MAX_PIXELS = 3.2e6;
const LINE = 40;
const BAR = 30;
const PAD = 8;
const COMPOSER = 92;
// These ports serve a real agency's data on this laptop. Grabbed text goes into a chat, so they never open here.
const REAL_DATA = [3590, 8590, 8766];

const sleep = (cx, ms) => new Promise(done => cx.timer.after(ms, () => done()));
const local = url => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(url);
const port = url => Number(/:(\d+)/.exec(url.replace(/^https?:/, ""))?.[1] ?? 80);
const allowed = url => local(url) && !REAL_DATA.includes(port(url));
const short = url => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

function typed(text) {
  const s = text.trim();
  if (!s) return null;
  if (/^\d{2,5}(\/.*)?$/.test(s)) return `http://localhost:${s}`;
  return /^https?:/.test(s) ? s : `http://${s}`;
}

export default class Preview extends View {
  init(_props, cx) {
    this.chat = props()?.chat ?? null;
    this.frames = Array.from({ length: RING }, (_, i) => `mods/work-preview-screen/${this.chat ?? "check"}-${i}.jpg`);
    this.stack = this.frames.map((_, i) => i);
    this.next = this.due = 0;
    this.size = { width: 560, height: 700 };
    this.note = "Looking for this chat's web app";
    this.url = this.going = this.web = this.viewport = this.pressed = this.grabbed = null;
    this.to = this.chat;
    this.focus = cx.focus_handle();
    this.address = InputState.new({ placeholder: "localhost:3025" });
    this.address.on("submit", (_e, cx) => { this.visit(typed(this.address.value()), cx); this.focus.focus(); });
    this.ask = InputState.new({ placeholder: "What should change?" });
    this.ask.on("submit", (_e, cx) => this.send(cx));
    if (checking()) return;
    cx.spawn(cx => this.run(cx));
    cx.timer.every(400, () => this.fit());
    cx.spawn(async () => { for (;;) if (await nextCommand() === "focus") this.focus.focus(); });
  }

  async close() {
    this.closed = true;
    await this.web?.close();
  }

  // The newest server started inside the chat's own checkout.
  async find() {
    const folder = terminals().find(k => k.address === this.chat)?.cwd;
    if (!folder) return null;
    const top = await exec("git", ["-C", folder, "rev-parse", "--show-toplevel"]);
    const servers = (await devServers(top.code === 0 ? top.stdout.trim() : folder)).filter(s => !REAL_DATA.includes(s.port));
    return servers.length ? `http://localhost:${servers[0].port}` : null;
  }

  visit(url, cx) {
    if (!url) return;
    if (!allowed(url)) {
      this.note = local(url) ? "That address serves a real agency's data, so it never opens here." : "Only apps on this computer open here. Use your browser for the rest.";
      this.url = null;
    } else {
      this.url = url;
      this.note = `Opening ${short(url)}`;
      if (this.web) this.go();
    }
    cx.notify();
  }

  go() {
    this.going = this.url;
    this.navigation = this.web.navigate(this.url);
    if (this.address.value() !== short(this.url)) this.address.set_value(short(this.url));
  }

  async run(cx) {
    while (!this.closed) {
      try {
        if (!this.url) {
          const found = this.note.startsWith("Looking") || this.note.startsWith("No web") ? await this.find() : null;
          if (found) this.visit(found, cx);
          else {
            if (this.note.startsWith("Looking")) { this.note = "No web app is running from this chat's folder. Start one and it shows here, or type an address above."; cx.notify(); }
            await sleep(cx, 2000);
            continue;
          }
        }
        await this.watch(cx);
      } catch (e) {
        if (this.closed) return;
        this.note = String(e?.message ?? e);
        cx.notify();
        await sleep(cx, 4000);
      }
    }
  }

  async watch(cx) {
    const web = await WebSession.open();
    if (this.closed) return web.close();
    this.web = web;
    this.viewport = null;
    try {
      web.send("Page.enable");
      await web.grabber();
      this.fit();
      web.cast(true);
      this.go();
      while (this.web === web && this.url) await this.heard(web, await web.read(), cx);
    } finally {
      this.web = null;
      await web.close();
    }
  }

  async heard(web, m, cx) {
    if (m.method === "Page.screencastFrame") {
      web.send("Page.screencastFrameAck", { sessionId: m.params.sessionId });
      const now = Date.now();
      if (this.retry || now < this.due) return;
      this.due = Math.max(this.due, now - FRAME_MS) + FRAME_MS;
      await this.show(Buffer.from(m.params.data, "base64"), cx);
      if (this.note) { this.note = null; cx.notify(); }
    } else if (m.id === this.navigation && m.result?.errorText && m.result.errorText !== "net::ERR_ABORTED") {
      this.note = `${short(this.going)} is not answering. It shows here once it does.`;
      this.retry = true;
      cx.notify();
      cx.timer.after(2000, () => { this.retry = false; if (this.web === web && this.url) this.navigation = web.navigate(this.url); });
    } else if (m.method === "Runtime.bindingCalled" && m.params.name === "herdrGrab") {
      this.grabbed = m.params.payload;
      this.grabbing = false;
      web.grab(false);
      this.sent = null;
      this.ask.focus();
      cx.notify();
    } else if (m.method === "Page.frameNavigated" && !m.params.frame.parentId) {
      this.frame = m.params.frame.id;
      this.grabbing = false;
      this.moved(m.params.frame.url, cx);
    } else if (m.method === "Page.navigatedWithinDocument" && m.params.frameId === this.frame) this.moved(m.params.url, cx);
  }

  // A link or redirect took the page somewhere: follow it, unless it leaves this computer.
  moved(url, cx) {
    if (!/^https?:/.test(url) || url === this.going) return;
    if (!allowed(url)) return this.visit(url, cx);
    this.url = this.going = url;
    this.address.set_value(short(url));
    cx.notify();
  }

  async show(bytes, cx) {
    const slot = this.next;
    this.next = (slot + 1) % RING;
    await writeFile(`${appHome()}/${this.frames[slot]}`, bytes);
    cx.timer.after(RELOAD_MS, cx => {
      this.stack = [...this.stack.filter(i => i !== slot), slot];
      cx.notify();
    });
  }

  area() {
    return { width: Math.max(160, Math.floor(this.size.width - 2 * PAD)),
      height: Math.max(160, Math.floor(this.size.height - BAR - 3 * PAD - (this.grabbed ? COMPOSER + PAD : 0))) };
  }

  // Sized on the second look alike, so dragging the divider settles first.
  fit() {
    if (!this.web) return;
    const { width, height } = this.area(), key = `${width}x${height}`;
    if (this.viewport && (this.viewport.key === key || this.fitting !== key)) { this.fitting = key; return; }
    const scale = Math.max(1, Math.min(window()?.scale_factor ?? 2, Math.floor(Math.sqrt(MAX_PIXELS / (width * height)) * 4) / 4));
    this.viewport = { width, height, key };
    this.web.resize(width, height, scale, false);
  }

  grab(cx) {
    this.grabbing = !this.grabbing;
    this.grabbed = null;
    this.web?.grab(this.grabbing);
    this.focus.focus();
    cx.notify();
  }

  drop(cx) {
    this.grabbed = null;
    this.ask.set_value("");
    this.focus.focus();
    cx.notify();
  }

  send(cx) {
    const want = this.ask.value().trim(), to = this.to;
    if (!want || !this.grabbed) return;
    cx.spawn(async cx => {
      const r = await hc(["send", to, `${want}\n\nThis is about this part of ${short(this.url)}:\n${this.grabbed}`]);
      this.sent = r.code === 0 ? `Sent to ${this.name(to)}` : "Not sent. Open the chat and try again.";
      if (r.code === 0) this.drop(cx);
      cx.notify();
      cx.timer.after(4000, cx => { this.sent = null; cx.notify(); });
    });
  }

  name(address) {
    const agent = agents().find(a => a.address === address), tab = spaces().flatMap(s => s.tabs).find(x => x.id === agent?.tab);
    const pane = panes().find(p => p.terminal === address);
    return pane?.name ?? (tab?.named ? tab.name : pane?.title) ?? address;
  }

  at(e) {
    const p = e.local_position, b = e.bounds, v = this.viewport;
    return p && b && v ? { x: Math.round(p.x / b.width * v.width), y: Math.round(p.y / b.height * v.height) } : null;
  }

  keyDown(e, cx) {
    if (!this.web) return;
    if (e.key === "escape" && this.grabbing) { this.grab(cx); cx.stop_propagation(); return; }
    if (e.modifiers.platform) {
      if (e.key === "v") { const text = cx.read_from_clipboard(); if (text) this.web.insert(text); }
      else if (e.key === "a") this.web.key("rawKeyDown", { key: "a", code: "KeyA", windowsVirtualKeyCode: 65 }, ["selectAll"]);
      else if (e.key === "r") this.web.reload();
      else return;
      cx.stop_propagation();
      return;
    }
    const f = keyFields(e);
    if (!f) return;
    cx.stop_propagation();
    this.web.key(f.text ? "keyDown" : "rawKeyDown", f);
  }

  keyUp(e, cx) {
    const f = this.web && !e.modifiers.platform && keyFields(e);
    if (!f) return;
    cx.stop_propagation();
    this.web.key("keyUp", { ...f, text: undefined });
  }

  page(w, h) {
    const press = e => {
      this.focus.focus();
      const p = this.at(e);
      if (!p || !this.web) return;
      this.pressed = true;
      this.web.mouse("mousePressed", p, { button: "left", clicks: e.click_count ?? 1, modifiers: e.modifiers });
    };
    const release = p => {
      if (!p || !this.web || !this.pressed) return;
      this.pressed = false;
      this.web.mouse("mouseReleased", p, { button: "left", clicks: 1 });
    };
    return div().id("page").relative().w(w).h(h).rounded(8).overflow_hidden()
      .children(this.stack.map(i => image(this.frames[i]).absolute().top(0).left(0).w(w).h(h)))
      .on_mouse_down("left", press).on_mouse_up("left", e => release(this.at(e)))
      .on_mouse_move(e => {
        const p = this.at(e);
        if (!p || !this.web) return;
        this.last = p;
        this.web.mouse("mouseMoved", p, { button: this.pressed ? "left" : "none", modifiers: e.modifiers });
      })
      .on_hover(on => { if (!on) release(this.last); })
      .on_scroll_wheel(e => {
        const p = this.at(e), d = e.delta_lines ? { x: e.delta_lines.x * LINE, y: e.delta_lines.y * LINE } : e.delta;
        if (p && this.web) this.web.wheel(p, -d.x, -d.y, e.modifiers);
      });
  }

  tool(t, icon, tip, action) {
    return h_flex().id(`preview-${icon}`).size(26).flex_none().items_center().justify_center().rounded(6).text_color(t.muted).tooltip(tip).accessibility_label(tip)
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => action(cx)).child(svg(`mods/work-preview/icons/${icon}.svg`).size(14));
  }

  bar(t) {
    const on = this.grabbing;
    return h_flex().h(BAR).flex_none().gap(4).items_center()
      .child(this.tool(t, "arrow-left", "Back", () => this.web?.history(-1)))
      .child(this.tool(t, "rotate-cw", "Reload", () => this.web?.reload()))
      .child(h_flex().flex_1().min_w(0).h(BAR).items_center().rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(Input.new(this.address).flex_1().min_w(0).h(BAR - 2).px(9).text_size(12.5).text_color(t.foreground)))
      .child(this.tool(t, "external-link", "Open in your browser", cx => { if (this.url) cx.open_url(this.url); }))
      .child(h_flex().id("preview-grab").h(26).px(9).gap(6).flex_none().items_center().rounded(6).cursor_pointer().text_size(12).font_medium()
        .bg(on ? t.accent : t.selected).text_color(on ? t.background : t.foreground).tooltip(on ? "Click something in the page. Esc stops." : "Point at something in the page and tell a chat about it")
        .on_click((_e, cx) => this.grab(cx)).child(svg("mods/work-preview/icons/pointer.svg").size(13)).child(on ? "Click something" : "Grab"));
  }

  // What was grabbed, what to change, and which chat hears it.
  composer(t) {
    const what = this.grabbed.split("\n").find(l => l.trim()) ?? "";
    const list = agents().filter(a => terminals().some(k => k.address === a.address && k.state === "live"));
    const at = list.findIndex(a => a.address === this.to);
    return v_flex().h(COMPOSER).flex_none().p(8).gap(6).rounded(8).border_1().border_color(t.border).bg(t.background)
      .child(div().truncate().text_size(11.5).text_color(t.dim).child(what))
      .child(Input.new(this.ask).h(28).w_full().px(8).rounded(6).border_1().border_color(t.accent).text_size(12.5).text_color(t.foreground))
      .child(h_flex().items_center().gap(6).text_size(11.5).text_color(t.dim)
        .child(h_flex().id("preview-to").min_w(0).px(6).py(1).rounded(5).cursor_pointer().hover(s => s.bg(t.hover)).tooltip("Click for the next chat")
          .on_click((_e, cx) => { this.to = list[(at + 1) % list.length]?.address ?? this.to; cx.notify(); })
          .child(div().min_w(0).truncate().child(`To ${this.name(this.to)}`)))
        .child(div().flex_1()).child("Enter sends   Esc drops it"));
  }

  render() {
    const t = theme(), { width, height } = this.area();
    const body = this.note
      ? v_flex().size_full().items_center().justify_center().p(24).child(div().max_w(320).text_center().text_size(12.5).text_color(t.dim).child(this.note))
      : this.page(width, height);
    return v_flex().id("work-preview").relative().size_full().p(PAD).gap(PAD).bg(t.chrome)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .child(this.bar(t))
      .child(v_flex().id("preview-keys").flex_1().min_h(0).track_focus(this.focus).on_key_down((e, cx) => this.keyDown(e, cx)).on_key_up((e, cx) => this.keyUp(e, cx)).child(body))
      .when(Boolean(this.grabbed), el => el.child(div().id("preview-ask").on_key_down((e, cx) => { if (e.key === "escape") { this.drop(cx); cx.stop_propagation(); } }).child(this.composer(t))))
      .when(Boolean(this.sent), el => el.child(div().absolute().bottom(16).left(16).px(10).py(5).rounded(6).bg(t.selected).text_size(12).text_color(t.foreground).child(this.sent)));
  }
}
