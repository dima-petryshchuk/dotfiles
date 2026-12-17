// Says what a chat needs soon after it stops, the way the broom does for all of them.
import { exec, home, terminals } from "herdr";
import { chats } from "./work.js";

const tried = new Map(); // address -> the turn already asked about, so a failed check is not repeated
let asking = false;

// One at a time. A chat on screen is being read, so it waits until the person has moved on.
export async function checkStopped() {
  if (asking) return;
  const turn = new Map(terminals().map(k => [k.address, k]));
  const due = chats().find(r => {
    const k = turn.get(r.id);
    return k?.turn > 0 && !r.shown && (r.status === "idle" || r.status === "done")
      && k.labels?.["tidy.turn"] !== String(k.turn) && tried.get(r.id) !== k.turn;
  });
  if (!due) return;
  asking = true;
  tried.set(due.id, turn.get(due.id).turn);
  try { await exec("python3", [`${home()}/.config/herdr-app/mods/work-side/tidy.py`, "--check", due.id], { timeout: 60000 }); }
  finally { asking = false; }
}
