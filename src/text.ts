/** Maps string offsets to 1-based line and column numbers. */
export class Positions {
  readonly #starts: number[] = [0];

  constructor(text: string) {
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") this.#starts.push(i + 1);
  }

  at(offset: number): { line: number; column: number } {
    let lo = 0;
    let hi = this.#starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.#starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - this.#starts[lo]! + 1 };
  }
}

/** Replaces a range with spaces, keeping newlines so offsets and lines still line up. */
export function blank(text: string, start: number, end: number): string {
  return text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, " ") + text.slice(end);
}

export interface Frontmatter {
  /** Offset where the body starts (0 when there is no frontmatter). */
  end: number;
  /** Variables declared as `variables`, `input_variables` or Prompty `inputs`. */
  variables: string[] | undefined;
  /** Character offset in the source text for each declared variable. */
  positions?: ReadonlyMap<string, number>;
}

/**
 * Reads a leading `---` YAML block. Only the parts promptlinter needs are
 * parsed: `variables: [a, b]` (on one line or several), a `- a` list under `variables:` or
 * `input_variables:`, or the keys of a Prompty `inputs:` mapping.
 */
export function readFrontmatter(text: string): Frontmatter {
  const m = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { end: 0, variables: undefined };
  const body = m[1] ?? "";
  const lines = body.split(/\r?\n/);
  // Find byte/char offset of each line in `text` for accurate diagnostics.
  const bodyStart = text.indexOf("\n") + 1;
  const lineStarts: number[] = [];
  let pos = bodyStart;
  const rawLines = body.split("\n");
  for (const raw of rawLines) {
    lineStarts.push(pos);
    pos += raw.length + 1;
  }

  let variables: string[] | undefined;
  const positions = new Map<string, number>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const head = /^(variables|input_variables|inputs)\s*:\s*(.*)$/.exec(line);
    if (!head) continue;
    variables ??= [];
    const inline = head[2]!.trim();
    // Formatters move a long list to the next line: `variables:\n  [a, b]`.
    const listLine = inline ? i : lines.findIndex((l, j) => j > i && l.trim() !== "");
    if ((inline || (lines[listLine] ?? "").trim()).startsWith("[")) {
      // The list may go on over several lines, up to its "]".
      for (let j = listLine, from = lines[j]!.indexOf("[") + 1; j < lines.length; j++, from = 0) {
        const part = lines[j]!.slice(from).replace(/(?:^|\s)#.*$/, "");
        const close = part.indexOf("]");
        let searchFrom = from;
        for (const v of (close === -1 ? part : part.slice(0, close)).split(",")) {
          const name = v.trim().replace(/^["']|["']$/g, "");
          if (!name) continue;
          variables.push(name);
          const idx = lines[j]!.indexOf(name, searchFrom);
          if (!positions.has(name)) positions.set(name, lineStarts[j]! + idx);
          searchFrom = idx + name.length;
        }
        if (close !== -1) break;
      }
      continue;
    }
    // Indented block: "- name" items or "name:" mapping keys at the first indent level.
    let indent: number | undefined;
    for (let j = i + 1; j < lines.length; j++) {
      const sub = lines[j]!;
      if (!sub.trim() || sub.trimStart().startsWith("#")) continue;
      const lead = /^\s*/.exec(sub)![0].length;
      if (lead === 0 && !sub.startsWith("-")) break;
      if (indent !== undefined && lead < indent) break;
      indent ??= lead;
      if (lead !== indent) continue;
      const item = /^\s*-\s*["']?([\w.-]+)["']?(?:\s+#.*)?\s*$/.exec(sub) ?? /^\s*["']?([\w.-]+)["']?\s*:/.exec(sub);
      if (item) {
        variables.push(item[1]!);
        if (!positions.has(item[1]!)) positions.set(item[1]!, lineStarts[j]! + sub.indexOf(item[1]!, lead));
      }
    }
  }
  return { end: m[0].length, variables, positions };
}

/**
 * Blanks out fenced code blocks and inline code, so prose rules don't fire on
 * code examples. Returns the masked text and the ranges of fenced blocks.
 */
export function maskCode(text: string): { masked: string; fences: Array<[number, number]>; unclosedFence: number | undefined } {
  let masked = text;
  const fences: Array<[number, number]> = [];
  const lineRe = /^.*$/gm;
  let open: { marker: string; start: number } | undefined;
  let m: RegExpExecArray | null;
  while ((m = lineRe.exec(text))) {
    const line = m[0].replace(/\r$/, "");
    if (open) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1]![0] === open.marker[0] && close[1]!.length >= open.marker.length) {
        fences.push([open.start, m.index + m[0].length]);
        open = undefined;
      }
    } else {
      const start = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      // Backtick code fences cannot have backticks in their info string (e.g. ```foo``` is inline code).
      if (start && !(start[1]![0] === "`" && line.slice(start[0].length).includes("`"))) {
        open = { marker: start[1]!, start: m.index };
      }
    }
    if (m[0].length === 0) lineRe.lastIndex++;
  }
  const unclosedFence = open?.start;
  if (open) fences.push([open.start, text.length]);
  for (const [s, e] of fences) masked = blank(masked, s, e);
  masked = masked.replace(/(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g, (s) => " ".repeat(s.length));
  return { masked, fences, unclosedFence };
}
