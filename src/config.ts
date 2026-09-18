import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_BASE_URL = "https://prompt-generator-website.com";

export interface StoredConfig {
  apiKey?: string;
  baseUrl?: string;
}

/** `$XDG_CONFIG_HOME/specpack/config.json`, falling back to `~/.config/specpack/config.json`. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() ? env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(base, "specpack", "config.json");
}

export function readConfig(path = configPath()): StoredConfig {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as StoredConfig) : {};
  } catch {
    return {};
  }
}

/** Atomic write, file mode 600 (it holds an API key), directory mode 700. */
export function writeConfig(config: StoredConfig, path = configPath()): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* best effort (e.g. Windows) */
  }
}

export function deleteConfig(path = configPath()): void {
  rmSync(path, { force: true });
}

/** Accepts the site root or the API root (`…/api/v1`) and returns the site root, without a trailing slash. */
export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").replace(/\/api\/v1$/, "");
}

export interface Settings {
  apiKey: string | undefined;
  baseUrl: string;
}

/** Explicit values win, then SPECPACK_API_KEY / SPECPACK_API_URL, then the config file. */
export function resolveSettings(
  explicit: { apiKey?: string | null | undefined; baseUrl?: string | undefined } = {},
  env: NodeJS.ProcessEnv = process.env,
  config: StoredConfig = readConfig(configPath(env)),
): Settings {
  const apiKey =
    explicit.apiKey === null ? undefined : explicit.apiKey || env.SPECPACK_API_KEY?.trim() || config.apiKey || undefined;
  const baseUrl = normalizeBaseUrl(explicit.baseUrl || env.SPECPACK_API_URL || config.baseUrl || DEFAULT_BASE_URL);
  return { apiKey, baseUrl };
}
