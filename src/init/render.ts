/**
 * Renders the lean agent files `specpack init` writes.
 *
 * Same philosophy as the generator at prompt-generator-website.com/claude-md-generator: the file
 * is loaded into context on every session, so it only carries what the agent cannot infer, a
 * section with nothing detected is left out, and the same scan always gives the same bytes.
 */
import type { ProjectKind, ProjectScan } from "./scan.js";

export type AgentFileFormat = "agents" | "claude" | "cursor";

/** Where each format is written, relative to the project root. */
export const FORMAT_PATHS: Record<AgentFileFormat, string> = {
  agents: "AGENTS.md",
  claude: "CLAUDE.md",
  cursor: ".cursor/rules/project.mdc",
};

const KIND_LABEL: Record<ProjectKind, string> = {
  "web-app": "web application",
  api: "HTTP API",
  cli: "command-line tool",
  library: "library",
  mobile: "mobile app",
  monorepo: "monorepo",
};

const FOOTER = [
  "<!-- Written with specpack (https://prompt-generator-website.com). Keep it short: this file is loaded",
  "     into context on every session, so every line competes with the two that matter. -->",
];

const RULES_TODO = [
  "<!-- Add the rules the code cannot tell the agent, one per line: the directory scheduled for deletion,",
  "     money stored in cents, the command that must never run against staging. -->",
];

function summary(scan: ProjectScan): string {
  const name = scan.name || "this project";
  const t = scan.kind ? KIND_LABEL[scan.kind] : "";
  let s = scan.description ?? "";
  if (!s && t) s = `${name} is a ${t}.`;
  else if (s && t) s = `${s.replace(/\.$/, "")}. A ${t}.`;
  return s;
}

function tidy(lines: string[]): string {
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function body(scan: ProjectScan, opts: { stackIntro?: string; claude?: boolean }): string[] {
  const out: string[] = [];
  const s = summary(scan);
  if (s) out.push(s, "");

  if (scan.stack.length) {
    out.push("## Stack");
    if (opts.stackIntro) out.push(opts.stackIntro);
    for (const item of scan.stack) out.push(`- ${item}`);
    out.push("");
  }
  if (scan.commands.length) {
    out.push("## Commands");
    for (const c of scan.commands) out.push(`- ${c}`);
    out.push("");
  }
  // The heading stays even when nothing was detected: it is where the human adds the rules that matter.
  out.push("## Project rules");
  if (scan.rules.length) out.push("These are things the agent cannot guess from the code. Follow them exactly.");
  for (const r of scan.rules) out.push(`- ${r}`);
  out.push(...RULES_TODO, "");

  if (opts.claude && scan.claude.length) {
    out.push("## Claude Code");
    for (const c of scan.claude) out.push(`- ${c}`);
    out.push("");
  }
  return out;
}

/** AGENTS.md: the shared file every AGENTS.md-aware agent reads (Codex, Jules, Amp, Cursor, Claude Code via @import). */
export function renderAgentsMd(scan: ProjectScan): string {
  return tidy([`# AGENTS.md — ${scan.name || "this project"}`, "", ...body(scan, {}), ...FOOTER]);
}

/**
 * CLAUDE.md. With `importAgents` (the default when AGENTS.md exists or is written alongside), it
 * imports AGENTS.md with `@AGENTS.md` and only adds what is specific to Claude Code, so the two
 * files never drift apart. Without it, the file is self-contained.
 */
export function renderClaudeMd(scan: ProjectScan, options: { importAgents?: boolean } = {}): string {
  const name = scan.name || "this project";
  if (!options.importAgents) return tidy([`# CLAUDE.md — ${name}`, "", ...body(scan, { claude: true }), ...FOOTER]);
  const out = [`# CLAUDE.md — ${name}`, "", "@AGENTS.md", ""];
  if (scan.claude.length) {
    out.push("## Claude Code");
    for (const c of scan.claude) out.push(`- ${c}`);
    out.push("");
  }
  out.push("<!-- Project context lives in AGENTS.md (imported above). Put only Claude Code-specific notes here. -->");
  return tidy(out);
}

/** .cursor/rules/project.mdc: an always-applied Cursor rule. */
export function renderCursorMdc(scan: ProjectScan): string {
  const name = scan.name || "this project";
  const desc = `Project context for ${name}: stack, commands and rules`;
  const out = ["---", `description: ${desc}`, "globs:", "alwaysApply: true", "---", "", `# ${name}`, ""];
  out.push(...body(scan, { stackIntro: "Use this stack. Do not swap a library for one you prefer." }));
  out.push("When something is not covered here, say so and ask — do not invent a table, a route");
  out.push("or a dependency the project does not have.");
  out.push("");
  out.push(...FOOTER);
  return tidy(out);
}

/** Renders one format. `claude` imports AGENTS.md when `agentsAvailable` is true. */
export function renderAgentFile(scan: ProjectScan, format: AgentFileFormat, agentsAvailable = false): string {
  if (format === "agents") return renderAgentsMd(scan);
  if (format === "claude") return renderClaudeMd(scan, { importAgents: agentsAvailable });
  return renderCursorMdc(scan);
}
