// Answering a chat without going to it: what it said, buttons for a dialog's answers, a reply field.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { hc } from "herdr";
import { readDialog, readMessage } from "./screen.js";
import { glyph, waits } from "./work.js";

const read = async address => {
  const r = await hc(["read", address, "--lines", "120", "--json"]);
  return r.code === 0 ? JSON.parse(r.stdout).text : null;
};

export class Ask {
  constructor() {
    this.heard = new Map(); // address -> what it said, for the turn in `turns`
    this.turns = new Map();
    this.notes = new Map(); // address -> "Sending" or why it failed
    this.open = null;
  }

  // Call from render: reads each listed chat once per turn it finishes or question it asks.
  follow(rows, cx) {
    for (const r of rows) {
      const turn = `${r.status === "blocked"}|${r.agent.since}|${r.doing}`;
      if (this.turns.get(r.id) === turn) continue;
      this.turns.set(r.id, turn);
      this.heard.delete(r.id);
      // A status can arrive before the program has drawn the screen it is about.
      for (const ms of [200, 1500]) cx.timer.after(ms, cx => this.hear(r, turn, cx));
    }
  }

  hear(r, turn, cx) {
    cx.spawn(async cx => {
      if (await this.listen(r, () => this.turns.get(r.id) === turn)) cx.notify();
    });
  }

  // Reads what a stopped chat says now; true when that is new.
  async listen(r, current = () => true) {
    const text = await read(r.id);
    if (text === null || !current()) return false;
    const heard = r.status === "blocked" ? readDialog(text) : readMessage(text);
    if (JSON.stringify(heard) === JSON.stringify(this.heard.get(r.id))) return false;
    this.heard.set(r.id, heard);
    return true;
  }

  reply(r, cx) {
    this.close();
    this.open = r.id;
    this.text = "";
    const input = this.input = InputState.new({ placeholder: `Reply to ${r.name}` });
    // Clicking elsewhere drops an empty reply; a started one stays until Esc or its X.
    input.on("blur", (_e, cx) => { if (this.input === input && !this.text.trim()) { this.close(); cx.notify(); } });
    this.input.on("change", () => { this.text = this.input.value(); });
    this.input.on("submit", (_e, cx) => this.send(r, cx));
    this.input.focus();
    this.notes.delete(r.id);
    cx.notify();
  }

  close() {
    const input = this.input;
    this.input = this.open = null;
    input?.blur();
    input?.release();
  }

  attempt(r, cx, work) {
    this.notes.set(r.id, "Sending");
    cx.notify();
    cx.spawn(async cx => {
      try { await work(); this.notes.delete(r.id); }
      catch (e) { this.notes.set(r.id, String(e.message ?? e)); }
      cx.notify();
    });
  }

  send(r, cx) {
    const text = this.text.trim();
    if (!text) return;
    this.close();
    this.attempt(r, cx, async () => {
      const sent = await hc(["send", r.id, text]);
      if (sent.code !== 0) throw new Error("Not sent. Open the chat.");
    });
  }

  // Reads the screen again first: a key meant for one question must not answer the next.
  answer(r, option, cx) {
    const asked = this.heard.get(r.id);
    this.attempt(r, cx, async () => {
      const now = readDialog(await read(r.id) ?? "");
      if (now.line !== asked.line || !now.options.some(o => o.digit === option.digit && o.label === option.label))
        throw new Error("The question changed. Open the chat.");
      const sent = await hc(["keys", r.id, option.digit]);
      if (sent.code !== 0) throw new Error("Not sent. Open the chat.");
    });
  }

  button(t, id, label, action) {
    return h_flex().id(id).min_h(24).max_w_full().px(8).py(3).items_center().rounded(6).bg(t.hover).text_size(12).text_color(t.foreground)
      .cursor_pointer().hover(s => s.bg(t.selected))
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(div().min_w(0).truncate().child(label));
  }

  // The answer row: options, a field, or a button that opens the field.
  controls(t, r, numbered) {
    const note = this.notes.get(r.id);
    if (note) return div().text_size(12).text_color(note === "Sending" ? t.dim : t.blocked).child(note);
    if (this.open === r.id) return h_flex().id(`ask-field-${r.id}`).gap(4).items_center()
      .on_click((_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => {
        if (e.key === "escape") { this.close(); cx.notify(); }
        cx.stop_propagation();
      })
      .child(div().flex_1().min_w(0).child(Input.new(this.input).h(30).w_full().px(8).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(h_flex().id(`ask-close-${r.id}`).size(24).flex_none().items_center().justify_center().rounded(6).text_color(t.dim).cursor_pointer()
        .hover(s => s.bg(t.hover).text_color(t.foreground)).accessibility_label("Close reply").tooltip("Close  Esc")
        .on_click((_e, cx) => { cx.stop_propagation(); this.close(); cx.notify(); }).child(glyph("x", 13)));
    const options = this.heard.get(r.id)?.options ?? [];
    if (r.status === "blocked") return h_flex().flex_wrap().gap(6).children(options.map(o =>
      this.button(t, `ask-${r.id}-${o.digit}`, numbered ? `${o.digit}  ${o.label}` : o.label, cx => this.answer(r, o, cx))));
    return h_flex().child(this.button(t, `ask-reply-${r.id}`, numbered ? "R  Reply" : "Reply", cx => this.reply(r, cx)));
  }

  // Under a sidebar row: the question, or the first line of what it finished.
  card(t, r) {
    const heard = this.heard.get(r.id), busy = this.open === r.id || this.notes.has(r.id);
    if (!busy && (r.shown || !waits(r) || !heard)) return null;
    const lines = heard?.question ? 4 : 2;
    // A closing question rarely says what it is about; the first line of the message does.
    const about = heard?.question && heard.said[0] !== heard.question ? heard.said[0] : null;
    return v_flex().pl(30).pr(8).pb(8).gap(7)
      .when(Boolean(about), el => el.child(div().mb(-4).truncate().text_size(12).line_height("17px").text_color(t.dim).child(about)))
      .when(Boolean(heard?.line), el => el.child(div().max_h(lines * 17).overflow_hidden().text_size(12).line_height("17px").text_color(t.muted).child(heard.line)))
      .child(this.controls(t, r, false));
  }
}
