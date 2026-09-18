import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { audit, LINE_CEILING, LINE_TARGET, type AuditLine, type AuditResult } from "../../audit.js";
import { findAgentFiles } from "../../files.js";
import { parseArgs, UsageError } from "../args.js";
import { GLOBAL_FLAGS, readStdin, type CliContext } from "../context.js";
import { COMMAND_HELP } from "../help.js";
import type { Colors } from "../ui.js";

const FLAGS = {
  ...GLOBAL_FLAGS,
  json: { type: "boolean" },
  trimmed: { type: "boolean" },
  all: { type: "boolean" },
  "max-bloat": { type: "number" },
} as const;

const AUDIT_URL = "https://prompt-generator-website.com/claude-md-audit";

function clip(s: string, max = 110): string {
  const t = s.trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function scoreColor(c: Colors, bloat: number): (s: string) => string {
  return bloat >= 50 ? c.red : bloat >= 25 ? c.yellow : c.green;
}

function lineColor(c: Colors, line: AuditLine): (s: string) => string {
  return line.verdict === "cut" ? c.red : line.verdict === "offload" ? c.yellow : c.green;
}

export async function auditCommand(argv: string[], ctx: CliContext): Promise<number> {
  const { flags, positionals } = parseArgs(argv, FLAGS);
  const { ui } = ctx;
  if (flags.help) {
    ui.out(COMMAND_HELP.audit);
    return 0;
  }
  const max = flags["max-bloat"];
  if (max !== undefined && (max < 0 || max > 100)) throw new UsageError("--max-bloat expects a percentage between 0 and 100.");

  let inputs = positionals;
  if (!inputs.length) {
    inputs = findAgentFiles(ctx.cwd);
    if (!inputs.length) {
      ui.err(ui.ce.red(`${ui.sym.fail} No agent file here (CLAUDE.md, AGENTS.md, .cursorrules, .windsurfrules, .github/copilot-instructions.md, .cursor/rules/*.mdc).`));
      ui.err(ui.ce.dim("  Pass a path, or write a lean one with: specpack init"));
      return 1;
    }
  }
  if (flags.trimmed && inputs.length !== 1) throw new UsageError("--trimmed prints one file: pass exactly one path.");

  const reports: { file: string; result: AuditResult }[] = [];
  for (const file of inputs) {
    const text = file === "-" ? await readStdin(ctx.stdin) : readFileSync(resolve(ctx.cwd, file), "utf8");
    reports.push({ file: file === "-" ? "stdin" : file, result: audit(text) });
  }

  const over = max === undefined ? [] : reports.filter((r) => r.result.stats.bloat > max);

  if (flags.trimmed) {
    ui.raw((reports[0] as { result: AuditResult }).result.trimmed);
  } else if (flags.json) {
    const payload = reports.map((r) => ({ file: r.file, summary: r.result.summary, stats: r.result.stats, lines: r.result.lines, trimmed: r.result.trimmed }));
    ui.out(JSON.stringify(payload.length === 1 && positionals.length === 1 ? payload[0] : payload, null, 2));
  } else {
    const { c, sym } = ui;
    for (const { file, result } of reports) {
      const s = result.stats;
      const size = s.lines > LINE_CEILING ? c.red : s.lines > LINE_TARGET ? c.yellow : (x: string) => x;
      ui.out(`${c.bold(file)}  ${scoreColor(c, s.bloat)(c.bold(`${s.bloat}% bloat`))}  ${c.dim(sym.dot)} ${size(`${s.lines} lines`)} ${c.dim(sym.dot)} ~${s.tokens.toLocaleString("en-US")} tokens every session`);
      ui.out(`  ${c.green(`${s.keep} keep`)} ${c.dim(sym.dot)} ${c.red(`${s.cut} cut`)} ${c.dim(sym.dot)} ${c.yellow(`${s.offload} offload`)} ${c.dim(`of ${s.total} non-empty lines · ceiling ${LINE_CEILING}, trimmed files land near ${LINE_TARGET}`)}`);
      ui.out(`  ${result.summary}`);
      const shown = result.lines.filter((l) => l.verdict !== "blank" && (flags.all || l.verdict !== "keep"));
      if (shown.length) ui.out("");
      let lastRule = "";
      for (const line of shown) {
        const color = lineColor(c, line);
        ui.out(`  ${c.dim(String(line.n).padStart(4))}  ${color(line.verdict.padEnd(7))} ${clip(line.text)}`);
        // The reason once per run of the same rule, so a 30-line schema dump prints one explanation.
        if (line.rule !== lastRule) ui.out(`        ${c.dim(`${sym.hook} ${line.rule}: ${line.why}`)}`);
        lastRule = line.rule;
      }
      const unverified = result.lines.filter((l) => l.rule === "unverified").length;
      if (unverified && !flags.all) ui.out(c.dim(`\n  ${unverified} line${unverified > 1 ? "s" : ""} kept but unverified: would removing it make the agent do the wrong thing? (--all lists them)`));
      if (s.cut + s.offload > 0) ui.out(c.dim(`  Trimmed copy (${result.trimmed.trimEnd().split("\n").length} lines): specpack audit ${file === "stdin" ? "-" : file} --trimmed`));
      ui.out("");
    }
    ui.out(c.dim(`Line-by-line view in the browser: ${AUDIT_URL}`));
  }

  if (over.length) {
    for (const r of over) ui.err(ui.ce.red(`${ui.sym.fail} ${r.file}: ${r.result.stats.bloat}% bloat, above --max-bloat ${max}.`));
    return 1;
  }
  return 0;
}
