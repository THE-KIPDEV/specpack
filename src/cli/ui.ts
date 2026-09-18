/** Terminal output helpers: ANSI colors honouring NO_COLOR / FORCE_COLOR / non-TTY, and formatters. */

export interface Colors {
  enabled: boolean;
  bold(s: string): string;
  dim(s: string): string;
  red(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  blue(s: string): string;
  magenta(s: string): string;
  cyan(s: string): string;
  gray(s: string): string;
}

export function colorEnabled(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv, override?: boolean): boolean {
  if (override !== undefined) return override;
  if ("NO_COLOR" in env && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0" && env.FORCE_COLOR !== "false") return true;
  if (env.TERM === "dumb") return false;
  return Boolean(stream.isTTY);
}

export function createColors(enabled: boolean): Colors {
  const wrap = (open: number, close: number) => (s: string) => (enabled ? `\u001b[${open}m${s}\u001b[${close}m` : s);
  return {
    enabled,
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    blue: wrap(34, 39),
    magenta: wrap(35, 39),
    cyan: wrap(36, 39),
    gray: wrap(90, 39),
  };
}

export interface Ui {
  /** Colors for stdout. */
  c: Colors;
  /** Colors for stderr. */
  ce: Colors;
  out(line?: string): void;
  /** Writes to stdout as-is (no newline added). */
  raw(text: string): void;
  err(line?: string): void;
  /** Unicode symbols unless the terminal is known not to support them. */
  sym: { ok: string; fail: string; arrow: string; warn: string; dot: string; hook: string };
}

export function createUi(
  options: {
    stdout?: NodeJS.WriteStream;
    stderr?: NodeJS.WriteStream;
    env?: NodeJS.ProcessEnv;
    color?: boolean;
  } = {},
): Ui {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const env = options.env ?? process.env;
  const unicode = process.platform !== "win32" || Boolean(env.WT_SESSION) || env.TERM_PROGRAM === "vscode";
  return {
    c: createColors(colorEnabled(stdout, env, options.color)),
    ce: createColors(colorEnabled(stderr, env, options.color)),
    out: (line = "") => void stdout.write(line + "\n"),
    raw: (text: string) => void stdout.write(text),
    err: (line = "") => void stderr.write(line + "\n"),
    sym: unicode
      ? { ok: "✓", fail: "✗", arrow: "→", warn: "!", dot: "·", hook: "↳" }
      : { ok: "OK", fail: "X", arrow: "->", warn: "!", dot: "-", hook: "->" },
  };
}

export function indent(text: string, pad = "  "): string {
  return text
    .split("\n")
    .map((l) => (l ? pad + l : l))
    .join("\n");
}

/** Left-aligned table with a dimmed header row. */
export function table(c: Colors, headers: string[], rows: string[][]): string {
  const strip = (s: string) => s.replace(/\u001b\[\d+m/g, "");
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => strip(r[i] ?? "").length)));
  const line = (cells: string[]) =>
    cells
      .map((cell, i) => (i === cells.length - 1 ? cell : cell + " ".repeat(Math.max(0, (widths[i] ?? 0) - strip(cell).length))))
      .join("  ")
      .trimEnd();
  return [c.dim(line(headers)), ...rows.map(line)].join("\n");
}

/** POSIX shell single-quoting. */
