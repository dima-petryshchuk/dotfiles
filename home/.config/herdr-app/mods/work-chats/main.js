// Finds a past chat by what was said in it and opens it again, in the folder it worked in.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, exec, home, notify, panes, props, readTextFile, run, terminals, theme } from "herdr";

const base = path => path.split("/").filter(Boolean).pop() ?? path;

function ago(ms) {
  const m = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (m < 60) return `${m}m`;
  return m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

// The terminal a chat is already running in: opening it twice would split its history.
async function running(id) {
  for (const k of terminals().filter(k => k.state === "live" && k.foreground?.name === "claude")) {
    const text = await readTextFile(`${home()}/.claude/sessions/${k.foreground.pid}.json`);
    if (text && JSON.parse(text).sessionId === id) return k.address;
  }
  return null;
}

export default class Chats extends View {
  init(_props, cx) {
    this.found = null;
    this.at = 0;
    this.asked = 0;
    this.error = null;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Find a past chat by what was said" });
    this.input.on("change", (_e, cx) => this.look(cx, 180));
    this.input.on("submit", (_e, cx) => this.open(this.found?.[this.at], cx));
    if (checking()) return;
    this.input.focus();
    this.look(cx, 0);
  }

  close() { this.input.release(); }
  leave() { closeOverlay(props().overlay); }

  look(cx, wait) {
    const turn = ++this.asked;
    cx.timer.after(wait, cx => cx.spawn(async cx => {
      if (turn !== this.asked) return;
      const r = await exec("python3", [`${home()}/.config/herdr-app/mods/work-chats/chats.py`, ...this.input.value().trim().split(/\s+/).filter(Boolean)], { timeout: 600000 });
      if (turn !== this.asked) return;
      this.error = r.code === 0 ? null : r.stderr.trim().split("\n").at(-1);
      this.found = r.code === 0 ? JSON.parse(r.stdout) : [];
      this.at = 0;
      cx.notify();
    }));
  }

  open(chat, cx) {
    if (!chat) return;
    cx.spawn(async () => {
      const live = await running(chat.id), pane = live && panes().find(p => p.terminal === live);
      const there = pane || (await exec("test", ["-d", chat.folder])).code === 0;
      this.leave();
      if (pane) run("pane.focus", { pane: pane.pane });
      else if (there) run("tab.new", { name: chat.title.slice(0, 28), folder: chat.folder, argv: ["/bin/zsh", "-lic", `cc --resume ${chat.id}`] });
      else notify({ title: "That chat's folder is gone", body: chat.folder, level: "warning" });
    });
  }

  key(e, cx) {
    const last = (this.found?.length ?? 0) - 1;
    if (e.key === "escape") return this.leave();
    if (e.key === "down") this.at = Math.min(last, this.at + 1);
    else if (e.key === "up") this.at = Math.max(0, this.at - 1);
    else return;
    this.scroll.scroll_to_item(this.at);
    cx.stop_propagation();
    cx.notify();
  }

  row(t, chat, i) {
    return v_flex().id(`chat-${chat.id}`).flex_none().px(10).py(7).gap(2).rounded(7).cursor_pointer()
      .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click((_e, cx) => this.open(chat, cx))
      .child(h_flex().gap(10).items_center()
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(chat.title))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(base(chat.folder)))
        .child(div().w(30).flex_none().text_right().text_size(11.5).text_color(t.dim).child(ago(chat.at))))
      .child(div().truncate().text_size(12).text_color(t.muted).child(chat.bit));
  }

  render() {
    const t = theme();
    const note = this.error ?? (this.found === null ? "Reading your chats. The first time takes a minute or two." : this.found.length ? null : "No chat says that");
    return v_flex().id("chats").track_focus(this.handle).size_full().p(12).gap(8).bg(t.popover).text_size(13).on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .when(Boolean(note), el => el.child(div().px(10).py(8).text_size(12).text_color(this.error ? t.blocked : t.dim).child(note)))
      .child(v_flex().id("chats-list").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .children((this.found ?? []).map((c, i) => this.row(t, c, i))));
  }
}
