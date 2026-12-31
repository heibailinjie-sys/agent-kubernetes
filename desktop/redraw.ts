// Compact only the displayed copy of a bounded archive page. The TXT and
// its byte offsets remain unchanged. A page may start or end mid-frame.
const heading = /^\s*(?:▸\s*)?[▸▾]\s*(?:Thought|思考)[:：]\s*/i;
const top = /^\s*┌[─┬]+┐\s*$/;
const frame = /^\s*(?:┌[─┬]+┐|├[─┼]+┤|└[─┴]+┘|│.*│)\s*$/;
const bottom = /^\s*└[─┴]+┘\s*$/;
const cells = (s: string) =>
  s
    .trim()
    .slice(1, -1)
    .split("│")
    .map((c) => c.trim());
const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((c, i) => c === b[i]);

// The recorder sees whole tables when widths change, but sometimes only
// the changed rows after the bottom border. Retain the last complete grid
// only when all earlier rows can be accounted for in order.
function tableBlock(rows: string[], from: number, end: number) {
  const block = rows.slice(from, end);
  const last = block.findLastIndex((l) => top.test(l));
  if (last < 0 || !bottom.test(block.at(-1)!)) return block;
  const final = block.slice(last);
  const data = final.filter((l) => l.trimStart().startsWith("│")).map(cells);
  const header = data[0];
  if (
    !header ||
    header.length < 2 ||
    data.length < 2 ||
    data.some((r) => r.length !== header.length)
  )
    return block;
  let cursor = 0,
    changed = false;
  for (let i = 0; i < last; i++) {
    const line = block[i];
    if (top.test(line)) {
      if (
        !block[i + 1]?.trimStart().startsWith("│") ||
        !same(cells(block[i + 1]), header)
      )
        return block;
      if (line !== final[0] || (cursor > 0 && cursor < data.length))
        changed = true;
      cursor = 1;
      i++;
      continue;
    }
    if (!line.trimStart().startsWith("│")) continue;
    const old = cells(line);
    if (old.length !== header.length) return block;
    if (old.every((c) => !c)) {
      changed = true;
      continue;
    }
    // Match a completed key exactly. Allow a partial key only while the
    // remaining cells are still empty (a timestamp being typed, for example).
    while (cursor < data.length) {
      const r = data[cursor];
      if (
        old.every(
          (c, k) =>
            !c ||
            r[k] === c ||
            (r[k].startsWith(c) &&
              !/^[-+]?\d+(?:\.\d+)?$/.test(c) &&
              (k !== 0 || old.slice(1).every((x) => !x))),
        )
      )
        break;
      cursor++;
    }
    if (cursor >= data.length) return block;
    if (!same(old, data[cursor])) changed = true;
    else cursor++;
  }
  if (last && !changed && cursor === data.length) return block;
  return final;
}

function proseExtension(prev: string, next: string) {
  // CLI replies have one leading space. Tool stdout, file diffs, JSON,
  // timestamps and numeric counters must never be globally deduplicated.
  if (!/^ [^\s│┌├└▸▾✦✧┃❖\[{]/.test(prev) || !/^ \S/.test(next)) return false;
  if (
    !/[\p{Script=Han}]/u.test(prev) &&
    !/^ (?:[-*] |\| )/.test(prev) &&
    !/^ [A-Za-z].{7}/.test(prev)
  )
    return false;
  const a = prev.replace(/\x60/g, "").trimEnd(),
    b = next.replace(/\x60/g, "").trimEnd();
  if (!b.startsWith(a) || b.length <= a.length) return false;
  if (
    /[.!?。！？]$/.test(a) ||
    (/\d$/.test(a) &&
      /\d/.test(b[a.length]) &&
      /^ (?:[-*] )?[^\s]+\s*\d+$/.test(a))
  )
    return false;
  return true;
}
function thoughtText(line: string) {
  return line.replace(heading, "").trim().replace(/…$/, "");
}
export function compactRedraws(text: string) {
  const rows = text.split("\n"),
    out: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    let line = rows[i];
    if (top.test(line)) {
      let end = i + 1;
      while (end < rows.length && frame.test(rows[end])) end++;
      const table = tableBlock(rows, i, end);
      // A Markdown header can precede the box-drawing rendering.
      const previous = out.at(-2)?.trim();
      if (
        bottom.test(table.at(-1)!) &&
        table[1]?.trimStart().startsWith("│") &&
        previous?.startsWith("|") &&
        previous.endsWith("|") &&
        /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(out.at(-1)!) &&
        same(
          previous
            .slice(1, -1)
            .split("|")
            .map((x) => x.trim()),
          cells(table[1]),
        )
      )
        out.splice(-2);
      for (const row of table) out.push(row);
      i = end - 1;
      continue;
    }
    if (heading.test(line)) {
      let head = thoughtText(line);
      // Expanded blocks echo the title prefix on their first body line.
      while (head) {
        let j = i + 1;
        while (j < rows.length && !rows[j].trim()) j++;
        if (j >= rows.length) break;
        const next = rows[j];
        if (heading.test(next)) {
          const update = thoughtText(next);
          if (!update || !(update.startsWith(head) || head.startsWith(update)))
            break;
          if (update.length > head.length) head = update;
        } else if (/^ {3,}\S/.test(next) && next.trim().startsWith(head)) {
          head = next.trim();
        } else break;
        line = line.match(heading)![0] + head;
        i = j;
      }
    }
    if (out.length && proseExtension(out[out.length - 1], line))
      out[out.length - 1] = line;
    else out.push(line);
  }
  // A Markdown heading marker may be emitted before the title itself.
  // Join only after the title's streaming prefixes have been compacted.
  return out.join("\n").replace(/^( #{2,4})\n(?= \p{Script=Han})/gmu, "$1");
}
