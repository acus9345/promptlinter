import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

/** Files promptlinter looks at when no paths are given. */
export const DEFAULT_INCLUDE: readonly string[] = [
  "**/*.prompt",
  "**/*.prompty",
  "**/*.prompt.{md,txt,hbs,mustache,j2,jinja,jinja2,tmpl}",
  "**/prompts/**/*.{md,txt,prompt,prompty,hbs,mustache,j2,jinja,jinja2,tmpl}",
];

/** Directories that are never searched. */
export const DEFAULT_IGNORE: readonly string[] = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/coverage/**",
  "**/.next/**",
  "**/.venv/**",
  "**/venv/**",
  "**/__pycache__/**",
];

const PROMPT_EXTENSIONS = /\.(?:prompt|prompty|md|txt|hbs|mustache|j2|jinja|jinja2|tmpl)$/i;

/** Converts a glob (`*`, `**`, `?`, `{a,b}`) to a regular expression over `/`-separated paths. */
export function globToRegExp(glob: string): RegExp {
  const parts: string[] = [];
  const openBraces: Array<{ start: number; commas: number[] }> = [];
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // "**/" matches zero or more directories.
        if (glob[i + 2] === "/") {
          parts.push("(?:.*/)?");
          i += 2;
        } else {
          parts.push(".*");
          i++;
        }
      } else parts.push("[^/]*");
    } else if (c === "?") parts.push("[^/]");
    else if (c === "{") {
      openBraces.push({ start: parts.length, commas: [] });
      parts.push("(?:");
    } else if (c === "}" && openBraces.length > 0) {
      openBraces.pop();
      parts.push(")");
    } else if (c === "," && openBraces.length > 0) {
      openBraces.at(-1)!.commas.push(parts.length);
      parts.push("|");
    } else parts.push(c.replace(/[.+^$()|[\]\\]/g, "\\$&"));
  }
  for (const brace of openBraces) {
    parts[brace.start] = "\\{";
    for (const idx of brace.commas) parts[idx] = ",";
  }
  return new RegExp(`^${parts.join("")}$`);
}

export function toPosix(path: string): string {
  return path.split(sep).join("/");
}

/** True when `path` (relative, `/`-separated) matches any of the globs. */
export function matchesAny(path: string, globs: readonly string[]): boolean {
  const normalized = toPosix(path).replace(/^\.\//, "");
  return globs.some((g) => globToRegExp(toPosix(g).replace(/^\.\//, "")).test(normalized));
}

function walk(dir: string, root: string, ignore: readonly string[], out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const rel = toPosix(relative(root, full));
    if (entry.isDirectory()) {
      if (!matchesAny(rel, ignore) && !matchesAny(`${rel}/`, ignore) && !matchesAny(`${rel}/x`, ignore)) walk(full, root, ignore, out);
    } else if (entry.isFile() && !matchesAny(rel, ignore)) {
      out.push(rel);
    }
  }
}

/**
 * Expands paths, directories and globs to a sorted list of files relative to `cwd`.
 * Directories expand to the prompt-like files inside them.
 */
export function findFiles(patterns: readonly string[], cwd: string, ignore: readonly string[] = DEFAULT_IGNORE): { files: string[]; unmatched: string[] } {
  const files = new Set<string>();
  const unmatched: string[] = [];
  let all: string[] | undefined;
  for (const pattern of patterns) {
    const abs = resolve(cwd, pattern);
    if (existsSync(abs)) {
      if (statSync(abs).isDirectory()) {
        const found: string[] = [];
        walk(abs, cwd, ignore, found);
        const prompts = found.filter((f) => PROMPT_EXTENSIONS.test(f));
        prompts.forEach((f) => files.add(f));
        if (prompts.length === 0) unmatched.push(pattern);
      } else files.add(toPosix(relative(cwd, abs)));
      continue;
    }
    if (!all) {
      all = [];
      walk(cwd, cwd, ignore, all);
    }
    const re = globToRegExp(toPosix(pattern).replace(/^\.\//, ""));
    const hits = all.filter((f) => re.test(f));
    hits.forEach((f) => files.add(f));
    if (hits.length === 0) unmatched.push(pattern);
  }
  return { files: [...files].sort(), unmatched };
}
