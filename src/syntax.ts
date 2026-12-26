import { blank } from "./text.js";

/** Placeholder syntaxes promptlinter understands. */
export type Syntax = "mustache" | "jinja" | "fstring" | "js";

export type TagKind = "var" | "open" | "close" | "else" | "comment" | "partial" | "statement";

export interface Tag {
  syntax: Syntax;
  kind: TagKind;
  /** For open/close/else: the block keyword (`if`, `for`, `each`, a Mustache section name...). */
  block?: string;
  /** Variables this tag reads. */
  vars: string[];
  /** Names this tag introduces for its block (loop variables, macro arguments). */
  locals: string[];
  /** Names this tag assigns for the rest of the template (`{% set x = ... %}`). */
  defines: string[];
  raw: string;
  start: number;
  end: number;
}

export interface SyntaxProblem {
  kind: "unclosed" | "empty";
  start: number;
  end: number;
  message: string;
  /** Variables the broken tag seems to read, so they don't also show up as unused. */
  vars?: string[];
}

const JINJA_KEYWORDS = new Set([
  "and", "or", "not", "in", "is", "if", "else", "true", "false", "none", "null", "undefined", "True", "False", "None", "loop", "self", "super", "varargs", "kwargs",
]);
/** Functions every Jinja template can call. */
const JINJA_GLOBALS = new Set(["range", "dict", "namespace", "lipsum", "cycler", "joiner"]);
const HANDLEBARS_BLOCKS = new Set(["if", "each", "unless", "with", "let", "each-in"]);
const JINJA_BLOCKS = new Set(["if", "for", "block", "macro", "call", "filter", "with", "raw", "autoescape", "trans", "set"]);

/**
 * Root variable names an expression reads: `user.name | upper` → `user`,
 * `a + b[0]` → `a`, `b`. Skips strings, attributes, filters, keywords and numbers.
 */
export function expressionVars(expr: string): string[] {
  const vars: string[] = [];
  const re = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?|[A-Za-z_$@][\w$]*|\S/g;
  let prev = "";
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr))) {
    const tok = m[0];
    const isIdent = /^[A-Za-z_$][\w$]*$/.test(tok);
    const afterDot = prev === ".";
    const afterPipe = prev === "|";
    // A keyword argument name: `fn(width=80)`.
    const isKwarg = /^\s*=(?!=)/.test(expr.slice(re.lastIndex)) && /[(,]\s*$/.test(expr.slice(0, m.index));
    if (isIdent && !afterDot && !afterPipe && !isKwarg && !JINJA_KEYWORDS.has(tok) && tok !== "this" && !(JINJA_GLOBALS.has(tok) && /^\s*\(/.test(expr.slice(re.lastIndex)))) vars.push(tok);
    // `is defined` / `is not defined` tests and filter names are not variables either.
    prev = tok === "is" || (afterPipe && tok === "not") ? "|" : tok;
  }
  return [...new Set(vars)];
}

/** Variables in a Handlebars argument list: `helper a "lit" b=c (eq d ../e)` → `a`, `c`, `d`, `e`. */
function handlebarsArgs(args: string): string[] {
  const vars: string[] = [];
  for (const tok of args.match(/(?:[A-Za-z_$][\w$-]*=)?(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\S+/g) ?? []) {
    if (/^["']/.test(tok) || /^[\d.-]+$/.test(tok) || tok === "this" || tok === "as") continue;
    if (/^\|.*\|$/.test(tok)) continue;
    const value = tok.includes("=") ? tok.slice(tok.indexOf("=") + 1) : tok;
    // `(eq a b)`: the first word of a subexpression is a helper. `../name` and `@root.name` are variables from outside the block.
    if (value.startsWith("(")) continue;
    const root = /^(?:this\.|(?:\.\.\/)+|@root\.)?([A-Za-z_$][\w$-]*)/.exec(value);
    if (root && !/^["']/.test(value) && !["true", "false", "null", "undefined", "this"].includes(root[1]!)) vars.push(root[1]!);
  }
  return [...new Set(vars)];
}

function mustacheTag(inner: string, start: number, end: number, raw: string): Tag {
  const base = { syntax: "mustache" as const, vars: [] as string[], locals: [] as string[], defines: [] as string[], raw, start, end };
  const body = inner.replace(/^~|~$/g, "").trim();
  if (body.startsWith("!")) return { ...base, kind: "comment" };
  // `{{> footer user=name}}`: the arguments are variables, the partial's name is not.
  if (body.startsWith(">")) return { ...base, kind: "partial", vars: handlebarsArgs(body.slice(1).trim().replace(/^\S+/, "")) };
  if (body.startsWith("#") || body.startsWith("^")) {
    const [word = "", ...rest] = body.slice(1).trim().split(/\s+/);
    const args = rest.join(" ");
    if (HANDLEBARS_BLOCKS.has(word)) {
      if (!args) return { ...base, kind: "open", block: word };
      const locals = /\bas\s+\|([^|]+)\|/.exec(args)?.[1]?.trim().split(/\s+/) ?? [];
      return { ...base, kind: "open", block: word, vars: handlebarsArgs(args.replace(/\bas\s+\|[^|]+\|/, "")), locals };
    }
    if (word.startsWith("*")) return { ...base, kind: "open", block: word };
    if (rest.length > 0) return { ...base, kind: "open", block: word, vars: handlebarsArgs(args) };
    // A Mustache section: {{#items}}...{{/items}}
    return { ...base, kind: "open", block: word, vars: handlebarsArgs(word) };
  }
  if (body.startsWith("/")) return { ...base, kind: "close", block: body.slice(1).trim() };
  if (body === "else" || body.startsWith("else ") || body === "^") return { ...base, kind: "else", vars: handlebarsArgs(body.replace(/^else\s*(?:(?:if|unless)\s+)?/, "")) };
  const expr = body.replace(/^&/, "").trim();
  const tokens = expr.match(/(?:[A-Za-z_$][\w$-]*=)?(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\S+/g) ?? [];
  // `helper arg1 arg2`: the first word is a helper, not a variable.
  const vars = tokens.length > 1 && /^[A-Za-z_$][\w$-]*$/.test(tokens[0]!) ? handlebarsArgs(tokens.slice(1).join(" ")) : handlebarsArgs(expr);
  return { ...base, kind: "var", vars };
}

function jinjaStatement(inner: string, start: number, end: number, raw: string): Tag {
  const base = { syntax: "jinja" as const, vars: [] as string[], locals: [] as string[], defines: [] as string[], raw, start, end };
  const body = inner.replace(/^[-+]|[-+]$/g, "").trim();
  // The keyword can touch what follows, as in `{% if(x) %}` or `{% call(user) list(users) %}`.
  const word = /^\w*/.exec(body)![0];
  const rest = body.slice(word.length).trim().replace(/\s+/g, " ");
  if (word.startsWith("end")) return { ...base, kind: "close", block: word.slice(3) };
  if (word === "else") return { ...base, kind: "else" };
  if (word === "elif") return { ...base, kind: "else", vars: expressionVars(rest) };
  if (word === "for") {
    const m = /^(.+?)\s+in\s+(.+?)(?:\s+if\s+(.+?))?(?:\s+recursive)?$/.exec(rest);
    const locals = m ? m[1]!.split(",").map((s) => s.trim().replace(/[()]/g, "")) : [];
    const vars = m ? [...expressionVars(m[2]!), ...expressionVars(m[3] ?? "").filter((v) => !locals.includes(v))] : [];
    return { ...base, kind: "open", block: "for", vars, locals: [...locals, "loop"] };
  }
  if (word === "set") {
    const eq = rest.indexOf("=");
    const names = (eq === -1 ? rest : rest.slice(0, eq)).split(",").map((s) => s.trim().replace(/\|.*$/, "").trim());
    if (eq === -1) return { ...base, kind: "open", block: "set", defines: names };
    return { ...base, kind: "statement", vars: expressionVars(rest.slice(eq + 1)), defines: names };
  }
  if (word === "macro") {
    const m = /^(\w+)\s*\(([^)]*)\)/.exec(rest);
    const params = m?.[2] ? m[2].replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "") : "";
    const locals = params.split(",").map((s) => s.trim().replace(/=.*$/, "").trim()).filter((s) => /^\w+$/.test(s));
    return { ...base, kind: "open", block: "macro", locals: [...locals, "caller", "varargs", "kwargs"], defines: m ? [m[1]!] : [] };
  }
  if (word === "with") {
    const locals = [...rest.matchAll(/(?<![=!<>])(\w+)\s*=(?!=)/g)].map((m) => m[1]!);
    return { ...base, kind: "open", block: "with", vars: expressionVars(rest.replace(/(?<![=!<>])(\w+)\s*=(?!=)/g, " ")), locals };
  }
  if (word === "import" || word === "from") {
    const clean = rest.replace(/\s+(?:with|without)\s+context\s*$/, "");
    const alias = word === "import" ? /\bas\s+(\w+)/.exec(clean)?.[1] : undefined;
    const names = word === "from" ? (/\bimport\s+(.+)$/.exec(clean)?.[1] ?? "").split(",").map((s) => s.trim().split(/\s+as\s+/).at(-1)!.trim()) : [];
    return { ...base, kind: "statement", defines: [...names, ...(alias ? [alias] : [])].filter(Boolean) };
  }
  if (word === "include" || word === "extends") return { ...base, kind: "statement" };
  if (word === "call") {
    const m = /^\(([^)]*)\)/.exec(rest);
    const locals = m ? m[1]!.split(",").map((s) => s.trim().replace(/=.*$/, "").trim()).filter(Boolean) : [];
    return { ...base, kind: "open", block: word, vars: expressionVars(m ? rest.slice(m[0].length) : rest), locals };
  }
  if (JINJA_BLOCKS.has(word)) {
    const vars = word === "if" ? expressionVars(rest) : [];
    return { ...base, kind: "open", block: word, vars };
  }
  return { ...base, kind: "statement", vars: expressionVars(rest) };
}

function findTagClose(text: string, innerStart: number, close: string, jinja: boolean, skipQuotes: boolean): number {
  let j = innerStart;
  while (j < text.length) {
    if (text.startsWith(close, j)) return j;
    const ch = text[j]!;
    if (skipQuotes && (ch === '"' || ch === "'")) {
      let k = j + 1;
      while (k < text.length && text[k] !== ch && text[k] !== "\n") {
        if (text[k] === "\\" && k + 1 < text.length && text[k + 1] !== "\n") k += 2;
        else k++;
      }
      if (k < text.length && text[k] === ch) {
        j = k + 1;
        continue;
      }
    }
    if (text.startsWith("{{", j) || (jinja && text.startsWith("{%", j))) return -1;
    j++;
  }
  return -1;
}

/** Finds `{{ }}`, `{{{ }}}`, `{% %}` and `{# #}` tags, and unclosed ones. */
export function scanDoubleBrace(text: string, jinja: boolean): { tags: Tag[]; problems: SyntaxProblem[] } {
  const tags: Tag[] = [];
  const problems: SyntaxProblem[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.slice(i).search(jinja ? /\{[{%#]/ : /\{\{/);
    if (open === -1) break;
    const start = i + open;
    const kind = text[start + 1]!;
    const triple = kind === "{" && text[start + 2] === "{";
    if (kind === "{" && !triple && text.startsWith("!--", start + 2)) {
      const end = text.indexOf("--}}", start + 5);
      if (end === -1) {
        const lineEnd = text.indexOf("\n", start);
        problems.push({ kind: "unclosed", start, end: lineEnd === -1 ? text.length : lineEnd, message: `"{{!--" is never closed with "--}}".`, vars: [] });
        i = start + 5;
        continue;
      }
      const tagEnd = end + 4;
      tags.push({ syntax: "mustache", kind: "comment", vars: [], locals: [], defines: [], raw: text.slice(start, tagEnd), start, end: tagEnd });
      i = tagEnd;
      continue;
    }
    const close = kind === "{" ? (triple ? "}}}" : "}}") : kind === "%" ? "%}" : "#}";
    const innerStart = start + (triple ? 3 : 2);
    const isComment = kind === "#" || (kind === "{" && text[innerStart] === "!");
    const end = kind === "#" ? text.indexOf(close, innerStart) : findTagClose(text, innerStart, close, jinja, !isComment);
    if (end === -1) {
      const lineEnd = text.indexOf("\n", start);
      const sliceEnd = lineEnd === -1 ? text.length : lineEnd;
      const nextTag = text.slice(innerStart, sliceEnd).search(/\{[{%]/);
      const slice = text.slice(innerStart, nextTag === -1 ? sliceEnd : innerStart + nextTag);
      const vars = isComment
        ? []
        : kind === "{"
          ? expressionVars(slice)
          : jinjaStatement(slice, start, sliceEnd, text.slice(start, sliceEnd)).vars;
      problems.push({
        kind: "unclosed",
        start,
        end: sliceEnd,
        message: `"${text.slice(start, innerStart)}" is never closed with "${close}".`,
        vars,
      });
      i = innerStart;
      continue;
    }
    const inner = text.slice(innerStart, end);
    const raw = text.slice(start, end + close.length);
    const tagEnd = end + close.length;
    i = tagEnd;
    if (kind === "#") {
      tags.push({ syntax: "jinja", kind: "comment", vars: [], locals: [], defines: [], raw, start, end: tagEnd });
      continue;
    }
    if (!inner.replace(/^[-~+]|[-~+]$/g, "").trim()) {
      problems.push({ kind: "empty", start, end: tagEnd, message: `Empty tag "${raw}".` });
      continue;
    }
    if (kind === "%") {
      const tag = jinjaStatement(inner, start, tagEnd, raw);
      tags.push(tag);
      // Skip everything inside {% raw %}...{% endraw %}.
      if (tag.kind === "open" && tag.block === "raw") {
        const endRaw = /\{%[-+]?\s*endraw\s*[-+]?%\}/.exec(text.slice(i));
        if (endRaw) {
          const closeStart = i + endRaw.index;
          i = closeStart + endRaw[0].length;
          tags.push({ ...tag, kind: "close", block: "raw", raw: endRaw[0], start: closeStart, end: i });
        }
      }
      continue;
    }
    if (jinja) {
      const body = inner.replace(/^-|-$/g, "");
      tags.push({ syntax: "jinja", kind: "var", vars: expressionVars(body), locals: [], defines: [], raw, start, end: tagEnd });
    } else {
      tags.push(mustacheTag(inner, start, tagEnd, raw));
    }
  }
  return { tags, problems };
}

/** Python `str.format` / LangChain style `{name}` placeholders. `{{` and `}}` are escaped braces. */
export function scanFString(text: string): Tag[] {
  const tags: Tag[] = [];
  const re = /\{\{|\}\}|\{([A-Za-z_]\w*)((?:\.\w+|\[[^\]{}]*\])*)(![rsa])?(:[^{}\n]*)?\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (!m[1]) continue;
    if (text[m.index - 1] === "$") continue;
    tags.push({ syntax: "fstring", kind: "var", vars: [m[1]], locals: [], defines: [], raw: m[0], start: m.index, end: m.index + m[0].length });
  }
  return tags;
}

/** JavaScript template-literal style `${name}` placeholders. */
export function scanJs(text: string): { tags: Tag[]; problems: SyntaxProblem[] } {
  const tags: Tag[] = [];
  const problems: SyntaxProblem[] = [];
  const re = /\$\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const innerStart = m.index + 2;
    const close = closingBrace(text, innerStart);
    if (close === -1) {
      const end = innerStart + /^[^{}\n]*/.exec(text.slice(innerStart))![0].length;
      problems.push({ kind: "unclosed", start: m.index, end, message: `"\${" is never closed with "}".` });
      re.lastIndex = end;
      continue;
    }
    const end = close + 1;
    re.lastIndex = end;
    const raw = text.slice(m.index, end);
    const inner = text.slice(innerStart, close);
    if (!inner.trim()) {
      problems.push({ kind: "empty", start: m.index, end, message: `Empty placeholder "${raw}".` });
      continue;
    }
    // An object key (`{ a: 1 }`) is not a variable.
    const vars = expressionVars(inner.replace(/([{,]\s*)[A-Za-z_$][\w$]*(?=\s*:)/g, "$1"));
    tags.push({ syntax: "js", kind: "var", vars, locals: [], defines: [], raw, start: m.index, end });
  }
  return { tags, problems };
}

/** Offset of the `}` that closes a `${` whose content starts at `from`, on the same line. Skips nested braces and strings. */
function closingBrace(text: string, from: number): number {
  let depth = 0;
  const limit = Math.min(text.length, from + 2000);
  for (let i = from; i < limit && text[i] !== "\n"; i++) {
    const ch = text[i]!;
    if (ch === "{") depth++;
    else if (ch === "}" && depth-- === 0) return i;
    else if (ch === '"' || ch === "'") {
      const string = /^(["'])(?:\\.|(?!\1)[^\\\n])*\1/.exec(text.slice(i, i + 1000));
      if (string) i += string[0].length - 1;
    }
  }
  return -1;
}

/** Blanks `${...}` placeholders, so braces inside them don't look like `{single}` ones. */
export function stripJsTags(text: string): string {
  for (const t of scanJs(text).tags) text = blank(text, t.start, t.end);
  return text;
}

/** Blanks `{{...}}`, `{{{...}}}`, `{%...%}`, `{#...#}` and `{% raw %}...{% endraw %}` blocks while keeping newlines. */
export function stripDoubleBraceTags(text: string): string {
  return text.replace(
    /\{\{!--[\s\S]*?--\}\}|\{#[\s\S]*?#\}|\{%[-+]?\s*raw\s*[-+]?%\}[\s\S]*?\{%[-+]?\s*endraw\s*[-+]?%\}|\{\{\{[\s\S]*?\}\}\}|\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g,
    (s) => s.replace(/[^\n]/g, " "),
  );
}

/** Which syntaxes appear in a template. `prose` has code blocks masked out. */
export function detectSyntaxes(text: string, prose: string): Set<Syntax> {
  const found = new Set<Syntax>();
  const noHbsComments = text.replace(/\{\{!--[\s\S]*?--\}\}/g, (s) => s.replace(/[^\n]/g, " "));
  const doubles = [...noHbsComments.matchAll(/\{\{(?!\{)([\s\S]*?)\}\}/g)].map((m) => m[1]!);
  // A filter (`{{ name | upper }}`) is Jinja; Handlebars only uses pipes in `as |item|` block params or quoted args.
  const filter = doubles.some((inner) => {
    if (/^\s*[#^/!>]/.test(inner)) return false;
    const unquoted = inner.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
    if (/(?:^|[^|])\|(?:[^|]|$)/.test(unquoted)) return true;
    // Handlebars has no operators either: `{{ a if b else c }}` and `{{ a ~ b }}` are Jinja, `{{else if b}}` is not.
    return !/^\s*else\b/.test(unquoted) && /[\w\])"]\s+(?:if|and|or|[-+*~]|==|!=|[<>]=?)\s+[\w(["]/.test(unquoted);
  });
  if (/\{%/.test(noHbsComments) || /\{#[\s\S]*?#\}/.test(noHbsComments) || filter) found.add("jinja");
  else if (doubles.length > 0 || noHbsComments.includes("{{")) found.add("mustache");
  const withoutDouble = stripDoubleBraceTags(prose);
  if (withoutDouble.includes("${")) found.add("js");
  const jsonDoubles = found.has("mustache") && !found.has("jinja") && doubles.length > 0 && doubles.every((inner) => /^\s*["'{[]/.test(inner));
  if (scanFString(stripJsTags(jsonDoubles ? prose : withoutDouble)).length > 0) {
    found.add("fstring");
    // In f-string templates `{{"key": "..."}}` is an escaped brace, not a tag: drop the
    // double-brace syntax when none of its tags start like an expression.
    if (jsonDoubles) found.delete("mustache");
  }
  return found;
}
