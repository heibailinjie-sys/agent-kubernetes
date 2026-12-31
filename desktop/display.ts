import type { IBufferCell, Terminal } from "@xterm/headless";

// The renderer may attach after the stream lost its prefix. Rebuild from
// the host's parsed cells, never replay a command, OSC or terminal query.
function style(c: IBufferCell) {
  if (c.isAttributeDefault()) return "";
  const flags = [
    c.isBold() && 1,
    c.isDim() && 2,
    c.isItalic() && 3,
    c.isUnderline() && 4,
    c.isBlink() && 5,
    c.isInverse() && 7,
    c.isInvisible() && 8,
    c.isStrikethrough() && 9,
    c.isOverline() && 53,
  ].filter(Boolean);
  function color(code: number, value: number, rgb: boolean, palette: boolean) {
    if (rgb)
      flags.push(code, 2, (value >> 16) & 255, (value >> 8) & 255, value & 255);
    else if (palette) flags.push(code, 5, value & 255);
  }
  color(38, c.getFgColor(), c.isFgRGB(), c.isFgPalette());
  color(48, c.getBgColor(), c.isBgRGB(), c.isBgPalette());
  return flags.join(";");
}
export function displayGrid(term: Terminal) {
  const b = term.buffer.active,
    m = term.modes;
  const mode = (n: number, on: boolean) => "\x1b[?" + n + (on ? "h" : "l");
  const at = (y: number, x: number) => "\x1b[" + (y + 1) + ";" + (x + 1) + "H";
  // Cancel a partial escape in the viewer and clear only its visible area.
  let out =
    "\x18\x1b[?2026l" +
    mode(1049, b.type === "alternate") +
    "\x1b[?6l\x1b[4l\x1b[0m\x1b[2J";
  let last = "";
  const cell = b.getNullCell();
  for (let y = 0; y < term.rows; y++) {
    const line = b.getLine(b.baseY + y);
    if (!line) continue;
    let next = -1;
    for (let x = 0; x < term.cols; x++) {
      const c = line.getCell(x, cell);
      if (!c || !c.getWidth()) continue;
      const chars = c.getChars().replace(/[\x00-\x1f\x7f-\x9f]/g, "");
      const attr = style(c);
      if (!attr && !chars) continue;
      if (next !== x) out += at(y, x);
      if (attr !== last) {
        out += "\x1b[0" + (attr ? ";" + attr : "") + "m";
        last = attr;
      }
      out += chars || " ";
      next = x + c.getWidth();
    }
  }
  return (
    out +
    "\x1b[0m" +
    mode(1, m.applicationCursorKeysMode) +
    mode(7, m.wraparoundMode) +
    mode(2004, m.bracketedPasteMode) +
    (m.insertMode ? "\x1b[4h" : "") +
    mode(6, m.originMode) +
    at(b.cursorY, Math.min(term.cols - 1, b.cursorX))
  );
}
