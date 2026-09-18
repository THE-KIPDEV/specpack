import { configPath, readConfig, resolveSettings, type Settings } from "../config.js";
import type { FlagSpecs } from "./args.js";
import type { Ui } from "./ui.js";

export const GLOBAL_FLAGS = {
  help: { type: "boolean", short: "h" },
  "api-key": { type: "string" },
  "api-url": { type: "string" },
} satisfies FlagSpecs;

export interface CliContext {
  ui: Ui;
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdin: NodeJS.ReadStream;
  /** Key and base URL from --api-key/--api-url, then env, then the config file. */
  settings(flags: { "api-key"?: string; "api-url"?: string }): Settings;
  configFile: string;
}

export function createContext(ui: Ui, env: NodeJS.ProcessEnv, cwd = process.cwd(), stdin: NodeJS.ReadStream = process.stdin): CliContext {
  const file = configPath(env);
  return {
    ui,
    env,
    cwd,
    stdin,
    configFile: file,
    settings: (flags) => resolveSettings({ apiKey: flags["api-key"], baseUrl: flags["api-url"] }, env, readConfig(file)),
  };
}

export async function readStdin(stream: NodeJS.ReadStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}
