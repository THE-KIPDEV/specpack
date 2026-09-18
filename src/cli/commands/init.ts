import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { audit } from "../../audit.js";
import { FileConflictError, writeFiles } from "../../files.js";
import { FORMAT_PATHS, renderAgentFile, type AgentFileFormat } from "../../init/render.js";
import { scanProject } from "../../init/scan.js";
import { parseArgs, UsageError } from "../args.js";
import { GLOBAL_FLAGS, type CliContext } from "../context.js";
import { COMMAND_HELP } from "../help.js";

const FLAGS = {
  ...GLOBAL_FLAGS,
  format: { type: "string", short: "f" },
  "dry-run": { type: "boolean" },
  force: { type: "boolean" },
} as const;

/** The formats `--format` expands to, in write order. */
export function expandFormat(value: string | undefined): AgentFileFormat[] {
  const v = (value ?? "agents").toLowerCase();
  if (v === "all") return ["agents", "claude", "cursor"];
  const list = v.split(",").map((s) => s.trim()).filter(Boolean);
  for (const f of list) if (!(f in FORMAT_PATHS)) throw new UsageError(`Unknown --format "${f}". Use agents, claude, cursor or all.`);
  return [...new Set(list)] as AgentFileFormat[];
}

/** Builds the files `init` would write for `dir`. */
export function planInit(dir: string, formats: AgentFileFormat[]): { files: Record<string, string>; sources: string[] } {
  const scan = scanProject(dir);
  const agentsAvailable = formats.includes("agents") || existsSync(join(dir, "AGENTS.md"));
  const files: Record<string, string> = {};
  for (const f of formats) files[FORMAT_PATHS[f]] = renderAgentFile(scan, f, agentsAvailable);
  return { files, sources: scan.sources };
}

export async function initCommand(argv: string[], ctx: CliContext): Promise<number> {
  const { flags, positionals } = parseArgs(argv, FLAGS);
  const { ui } = ctx;
  if (flags.help) {
    ui.out(COMMAND_HELP.init);
    return 0;
  }
  if (positionals.length > 1) throw new UsageError("init takes at most one directory.");
  const dir = resolve(ctx.cwd, positionals[0] ?? ".");
  const formats = expandFormat(flags.format);
  const { files, sources } = planInit(dir, formats);
  const { c, sym } = ui;
  const from = sources.length ? `from ${sources.join(", ")}` : "no manifest found — only the skeleton";

  if (flags["dry-run"]) {
    for (const [rel, content] of Object.entries(files)) {
      ui.out(c.dim(`── ${rel} (not written) ${"─".repeat(Math.max(3, 60 - rel.length))}`));
      ui.raw(content);
      ui.out("");
    }
    ui.out(c.dim(`Scanned ${from}.`));
    return 0;
  }

  try {
    writeFiles(dir, files, { force: Boolean(flags.force) });
  } catch (err) {
    if (err instanceof FileConflictError) {
      ui.err(ui.ce.red(`${sym.fail} ${err.paths.join(", ")} already exist${err.paths.length > 1 ? "" : "s"}.`));
      ui.err(ui.ce.dim("  Audit the existing file instead: specpack audit — or preview: specpack init --dry-run — or overwrite: --force"));
      return 1;
    }
    throw err;
  }
  for (const [rel, content] of Object.entries(files)) {
    const lines = content.trimEnd().split("\n").length;
    ui.out(`${c.green(sym.ok)} Wrote ${c.bold(rel)} ${c.dim(`(${lines} lines, ${audit(content).stats.bloat}% bloat)`)}`);
  }
  ui.out(c.dim(`  Scanned ${from}.`));
  ui.out("");
  ui.out(`Next: add the rules the code cannot tell the agent under ${c.bold("## Project rules")} — that is the part that matters.`);
  ui.out(c.dim("Starting a new project instead? A full build spec (schema, auth, security, pages): specpack spec --describe \"…\""));
  return 0;
}
