import { normalizeBaseUrl, resolveSettings } from "./config.js";
import { SpecpackError } from "./errors.js";
import type { Answers, Draft, Me, ProjectType, Questionnaire, Spec, SpecSummary } from "./types.js";
import { VERSION } from "./version.js";

export interface SpecpackClientOptions {
  /** `pgw_…` key. Defaults to SPECPACK_API_KEY, then the key saved by `specpack login`. `null` forces anonymous calls. */
  apiKey?: string | null;
  /** Defaults to SPECPACK_API_URL, then https://prompt-generator-website.com. */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** Per-request timeout in ms. Default 30 s; AI drafts use `draftTimeoutMs`. */
  timeoutMs?: number;
  /** Timeout for POST /drafts (the model takes 10–40 s). Default 120 s. */
  draftTimeoutMs?: number;
}

type Method = "GET" | "POST";

/** Client for the prompt-generator-website.com v1 API. */
export class SpecpackClient {
  readonly baseUrl: string;
  readonly apiKey: string | undefined;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly timeoutMs: number;
  private readonly draftTimeoutMs: number;

  constructor(options: SpecpackClientOptions = {}) {
    const settings = resolveSettings({ apiKey: options.apiKey, baseUrl: options.baseUrl });
    this.baseUrl = normalizeBaseUrl(settings.baseUrl);
    this.apiKey = settings.apiKey;
    const f = options.fetch ?? globalThis.fetch;
    if (typeof f !== "function") throw new Error("specpack needs a global fetch (Node 18+).");
    this.fetchImpl = f;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.draftTimeoutMs = options.draftTimeoutMs ?? 120_000;
  }

  /** GET /types — the project types a spec can be generated for. */
  async types(): Promise<ProjectType[]> {
    const res = await this.request<{ types: ProjectType[] }>("GET", "/types");
    return res.types;
  }

  /** GET /questions?type= — the questionnaire for one project type. */
  async questions(type: string): Promise<Questionnaire> {
    return this.request<Questionnaire>("GET", `/questions?type=${encodeURIComponent(type)}`);
  }

  /** POST /specs — deterministic: the same answers always return the same spec. Counts one spec. */
  async createSpec(type: string, answers: Answers): Promise<Spec> {
    return this.request<Spec>("POST", "/specs", { type, answers });
  }

  /** POST /drafts — AI turns a description into an answer set for createSpec. Counts one AI draft. */
  async draft(description: string, type?: string): Promise<Draft> {
    const body: Record<string, string> = { description };
    if (type) body.type = type;
    return this.request<Draft>("POST", "/drafts", body, this.draftTimeoutMs);
  }

  /** GET /me — plan and usage (per IP when anonymous). */
  async me(): Promise<Me> {
    return this.request<Me>("GET", "/me");
  }

  /** GET /specs — your specs, newest first. Key required. */
  async listSpecs(): Promise<SpecSummary[]> {
    const res = await this.request<{ specs: SpecSummary[] }>("GET", "/specs");
    return res.specs;
  }

  /** GET /specs/{id}. Key required. */
  async getSpec(id: number | string): Promise<Spec> {
    return this.request<Spec>("GET", `/specs/${encodeURIComponent(String(id))}`);
  }

  private async request<T>(method: Method, path: string, body?: unknown, timeoutMs = this.timeoutMs): Promise<T> {
    const url = `${this.baseUrl}/api/v1${path}`;
    // X-PGW-Client lets the server attribute the call to the CLI / stdio MCP server.
    const headers: Record<string, string> = { Accept: "application/json", "User-Agent": `specpack/${VERSION}`, "X-PGW-Client": "specpack" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      const init: RequestInit = { method, headers, signal: controller.signal };
      if (body !== undefined) init.body = JSON.stringify(body);
      res = await this.fetchImpl(url, init);
    } catch (err) {
      const aborted = (err as { name?: string })?.name === "AbortError";
      throw new SpecpackError(aborted ? `No answer from ${this.baseUrl} after ${Math.round(timeoutMs / 1000)} s.` : `Cannot reach ${this.baseUrl}: ${(err as Error)?.message ?? String(err)}`, {
        code: "network_error",
        status: 0,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new SpecpackError(`Unexpected answer from ${url} (HTTP ${res.status}, not JSON).`, { code: res.ok ? "invalid_response" : "server_error", status: res.status });
    }
    if (!res.ok) {
      const e = (data as { error?: { code?: string; message?: string; upgrade_url?: string } })?.error ?? {};
      throw new SpecpackError(e.message || `HTTP ${res.status} from ${path}.`, {
        code: e.code || (res.status === 402 ? "quota_exceeded" : res.status === 401 ? "unauthorized" : res.status === 404 ? "not_found" : "server_error"),
        status: res.status,
        upgradeUrl: e.upgrade_url,
      });
    }
    return data as T;
  }
}
