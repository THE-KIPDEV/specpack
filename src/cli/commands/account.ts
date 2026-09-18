import { SpecpackClient } from "../../client.js";
import { deleteConfig, readConfig, writeConfig } from "../../config.js";
import { SpecpackError } from "../../errors.js";
import { parseArgs, UsageError } from "../args.js";
import { GLOBAL_FLAGS, type CliContext } from "../context.js";
import { COMMAND_HELP } from "../help.js";
import { usageLine } from "./spec.js";

const KEY_RE = /^pgw_[A-Za-z0-9_\-]{8,}$/;

export async function loginCommand(argv: string[], ctx: CliContext): Promise<number> {
  const { flags, positionals } = parseArgs(argv, GLOBAL_FLAGS);
  const { ui } = ctx;
  if (flags.help) {
    ui.out(COMMAND_HELP.login);
    return 0;
  }
  const key = (positionals[0] ?? "").trim();
  if (!KEY_RE.test(key)) throw new UsageError("Pass a key that starts with pgw_ (create one at https://prompt-generator-website.com/dashboard/account).");
  const settings = ctx.settings(flags);
  try {
    const me = await new SpecpackClient({ apiKey: key, baseUrl: settings.baseUrl }).me();
    writeConfig({ ...readConfig(ctx.configFile), apiKey: key }, ctx.configFile);
    ui.out(`${ui.c.green(ui.sym.ok)} Logged in${me.email ? ` as ${me.email}` : ""} (${me.plan}). Key saved to ${ctx.configFile}`);
  } catch (err) {
    if (err instanceof SpecpackError && err.status === 401) {
      ui.err(ui.ce.red(`${ui.sym.fail} This key is unknown or revoked. Nothing saved.`));
      return 1;
    }
    if (err instanceof SpecpackError && err.code === "network_error") {
      writeConfig({ ...readConfig(ctx.configFile), apiKey: key }, ctx.configFile);
      ui.err(ui.ce.yellow(`${ui.sym.warn} Could not check the key (${err.message}). Saved anyway to ${ctx.configFile}`));
      return 0;
    }
    throw err;
  }
  if (ctx.env.SPECPACK_API_KEY) ui.out(ui.c.dim("  Note: SPECPACK_API_KEY is set and takes precedence over the saved key."));
  return 0;
}

export async function logoutCommand(argv: string[], ctx: CliContext): Promise<number> {
  const { flags } = parseArgs(argv, GLOBAL_FLAGS);
  if (flags.help) {
    ctx.ui.out(COMMAND_HELP.logout);
    return 0;
  }
  const config = readConfig(ctx.configFile);
  if (!config.apiKey) {
    ctx.ui.out("No saved key.");
    return 0;
  }
  delete config.apiKey;
  if (Object.keys(config).length) writeConfig(config, ctx.configFile);
  else deleteConfig(ctx.configFile);
  ctx.ui.out(`${ctx.ui.c.green(ctx.ui.sym.ok)} Key removed.`);
  return 0;
}

export async function whoamiCommand(argv: string[], ctx: CliContext): Promise<number> {
  const { flags } = parseArgs(argv, { ...GLOBAL_FLAGS, json: { type: "boolean" } } as const);
  const { ui } = ctx;
  if (flags.help) {
    ui.out(COMMAND_HELP.whoami);
    return 0;
  }
  const settings = ctx.settings(flags);
  const me = await new SpecpackClient({ apiKey: settings.apiKey ?? null, baseUrl: settings.baseUrl }).me();
  if (flags.json) {
    ui.out(JSON.stringify(me, null, 2));
    return 0;
  }
  ui.out(me.email ? `${ui.c.bold(me.email)} — ${me.plan}${me.plan_until ? ` until ${me.plan_until}` : ""}` : `Anonymous (counted per IP) — ${me.plan}`);
  ui.out(usageLine(me.usage));
  if (!settings.apiKey) ui.out(ui.c.dim("More specs and AI drafts: https://prompt-generator-website.com/pricing"));
  return 0;
}
