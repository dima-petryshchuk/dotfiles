// Reads a chat's screen text: its last message, the question it ends on, and a dialog's numbered answers.

const RULE = /^\s*[─━╌]{20,}/;
const FINISHED = /^\S \p{L}+ for (?:\d+[hms] ?)+/u;
const SPEAKS = /^[⏺●] /;
const OPTION = /^\s*(?:❯\s*)?(\d)\.\s+(.+)$/;
const FREE_TEXT = /^(type something|chat about this|no, and tell claude)/i;

// Joins wrapped lines; list items keep their own line.
function paragraphs(lines) {
  const out = [];
  let open = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { open = false; continue; }
    if (open && !/^(?:[-•*]|\d+\.) /.test(line)) out[out.length - 1] += ` ${line}`;
    else out.push(line);
    open = true;
  }
  return out;
}

// Everything above the prompt box.
export function above(lines) {
  const rules = lines.flatMap((l, i) => RULE.test(l) ? [i] : []);
  return rules.length >= 2 ? lines.slice(0, rules.at(-2)) : lines;
}

export function readMessage(text) {
  const lines = above(text.split("\n"));
  const end = lines.findLastIndex(l => FINISHED.test(l));
  const body = lines.slice(0, end < 0 ? lines.length : end);
  const start = body.findLastIndex(l => SPEAKS.test(l));
  const said = paragraphs(body.slice(Math.max(start, 0)).map((l, i) => i === 0 ? l.replace(SPEAKS, "") : l));
  // Only near the end, and not inside a quote: that is where a chat asks the person.
  const question = said.slice(-3).findLast(p => /\?(?:\s|$)/.test(p)) ?? null;
  return { said, question, line: question ?? said[0] ?? "", options: [] };
}

export function readDialog(text) {
  const lines = text.split("\n");
  const body = lines.slice(lines.findLastIndex(l => RULE.test(l)) + 1);
  const found = body.flatMap((l, i) => { const m = OPTION.exec(l); return m ? [{ at: i, digit: m[1], label: m[2].trim() }] : []; });
  const inOrder = found.every((o, i) => Number(o.digit) === i + 1);
  // Checkboxes need more than one key, so those are answered in the chat.
  const single = found.length > 1 && inOrder && !found.some(o => /^\[.?\]/.test(o.label));
  const line = paragraphs(body.slice(0, found[0]?.at ?? body.length)).at(-1) ?? "";
  return { said: [line], question: line, line, options: single ? found.filter(o => !FREE_TEXT.test(o.label)) : [] };
}
