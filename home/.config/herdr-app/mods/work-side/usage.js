// This login's Claude limits, from the file cmeter keeps.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, exec, home, readTextFile, window } from "herdr";

const EVERY = 60000;
const when = (iso, weekly) => {
  if (!iso) return "";
  const at = new Date(iso), left = Math.max(0, Math.round((at - Date.now()) / 60000));
  if (!weekly || left < 720) return left < 60 ? `resets in ${left}m` : `resets in ${Math.floor(left / 60)}h ${left % 60}m`;
  return `resets ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][at.getDay()]} ${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`;
};

export class Usage {
  constructor(cx) {
    this.mine = null;
    if (checking()) return;
    cx.timer.every(EVERY, cx => { if (window()?.visible) this.look(cx); });
    this.look(cx);
  }

  look(cx) {
    cx.spawn(async cx => {
      const show = async () => {
        const text = await readTextFile(`${home()}/.cache/cmeter.json`);
        this.mine = text ? JSON.parse(text).find(a => a.dirs.includes(`${home()}/.claude`)) ?? null : null;
        cx.notify();
      };
      // Prints the kept numbers and refreshes them in the background when they are old.
      await exec("cmeter", ["--line"]);
      await show();
      cx.timer.after(5000, cx => cx.spawn(show));
    });
  }

  meter(t, label, limit, weekly) {
    const pct = Math.min(100, Math.round(limit.utilization));
    const color = pct >= 90 ? t.blocked : pct >= 70 ? t.working : t.muted;
    return h_flex().id(`usage-${label}`).flex_1().min_w(0).h(22).gap(7).items_center().tooltip([`${label}: ${pct}% used`, when(limit.resets_at, weekly)].filter(Boolean).join(", "))
      .child(div().flex_none().child(label))
      .child(div().relative().flex_1().min_w(0).h(3).rounded(2).bg(t.selected).overflow_hidden()
        .child(div().absolute().left(0).top(0).h(3).rounded(2).w(`${pct}%`).bg(color)))
      .child(div().flex_none().text_color(pct >= 70 ? color : t.dim).child(`${pct}%`));
  }

  render(t) {
    if (!this.mine?.five_hour) return div().size_full();
    return h_flex().size_full().px(16).gap(16).items_center().text_size(11.5).text_color(t.dim)
      .child(this.meter(t, "5h", this.mine.five_hour, false))
      .child(this.meter(t, "Week", this.mine.seven_day, true));
  }
}
