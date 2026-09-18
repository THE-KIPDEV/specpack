import { SpecpackError } from "../errors.js";
import { FileConflictError } from "../files.js";
import { VERSION } from "../version.js";
import { parseArgs, suggest, UsageError } from "./args.js";
import { createContext, GLOBAL_FLAGS, type CliContext } from "./context.js";
import { COMMAND_HELP, MAIN_HELP } from "./help.js";
import { createUi, type Ui } from "./ui.js";

type Command = (argv: string[], ctx: CliContext) => Promise<number>;

// Lazy imports keep `audit` fast (the MCP SDK is only loaded by `mcp`).
const COMMANDS: Record<string, () => Promise<Command>> = {
  audit: async () => (await import("./commands/audit.js")).auditCommand,
  init: async () => (await import("./commands/init.js")).initCommand,
  spec: async () => (await import("./commands/spec.js")).specCommand,
  login: async () => (await import("./commands/account.js")).loginCommand,
  logout: async () => (await import("./commands/account.js")).logoutCommand,
  whoami: async () => (await import("./commands/account.js")).whoamiCommand,
  mcp: async () => mcpCommand,
};

async function mcpCommand(argv: string[], ctx: CliContext): Promise<number> {
  const { flags } = parseArgs(argv, GLOBAL_FLAGS);
  if (flags.help) {
    ctx.ui.out(COMMAND_HELP.mcp);
    return 0;
  }
  const settings = ctx.settings(flags);
  const { runStdioServer } = await import("../mcp/server.js");
  // stdout carries the protocol: nothing else may be printed there.
  await runStdioServer({ apiKey: settings.apiKey ?? null, baseUrl: settings.baseUrl, cwd: ctx.cwd });
  return 0;
}

/** Exit codes: 0 ok · 1 failure (or --max-bloat exceeded) · 2 usage error or quota exceeded. */
function report(err: unknown, ui: Ui, command: string): number {
  const { ce, sym } = ui;
  if (err instanceof UsageError) {
    ui.err(ce.red(`${sym.fail} ${err.message}`));
    ui.err(ce.dim(`  Run "specpack ${command} --help" for usage.`));
    return 2;
  }
  if (err instanceof SpecpackError) {
    ui.err(ce.red(`${sym.fail} ${err.message}`));
    if (err.upgradeUrl) ui.err(`  Upgrade: ${err.upgradeUrl}`);
    if (err.status === 401) ui.err(ce.dim("  Check your key: specpack whoami / specpack login <key>"));
    return err.code === "quota_exceeded" || err.status === 402 ? 2 : 1;
  }
  if (err instanceof FileConflictError) {
    ui.err(ce.red(`${sym.fail} ${err.message}`));
    return 1;
  }
  const e = err as { message?: string; stack?: string };
  ui.err(ce.red(`${sym.fail} ${e?.message ?? String(err)}`));
  if (process.env.DEBUG) ui.err(e?.stack ?? "");
  return 1;
}

/** Runs the CLI and resolves with the exit code. */
export async function main(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Promise<number> {
  let color: boolean | undefined;
  const rest: string[] = [];
  for (const a of argv) {
    if (a === "--no-color") color = false;
    else if (a === "--color") color = true;
    else rest.push(a);
  }
  const ui = createUi({ env, ...(color === undefined ? {} : { color }) });
  const [command, ...args] = rest;

  if (!command || command === "--help" || command === "-h" || command === "help") {
    const topic = command === "help" ? args[0] : undefined;
    ui.out(topic && COMMAND_HELP[topic] ? COMMAND_HELP[topic] : MAIN_HELP);
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    ui.out(VERSION);
    return 0;
  }
  const load = COMMANDS[command];
  if (!load) {
    const hint = suggest(command, Object.keys(COMMANDS));
    ui.err(ui.ce.red(`${ui.sym.fail} Unknown command "${command}".${hint ? ` Did you mean "${hint}"?` : ""}`));
    ui.err(ui.ce.dim('  Run "specpack --help" for the list.'));
    return 2;
  }
  const ctx = createContext(ui, env, cwd);
  try {
    const run = await load();
    return await run(args, ctx);
  } catch (err) {
    return report(err, ui, command);
  }
}
