/**
 * In-process mock of the prompt-generator-website.com v1 contract (API-V1.md): enough to test the
 * client, the CLI and the MCP server without network.
 */
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Answers, Question, Spec, Usage } from "../../src/types.js";

export interface MockCall {
  method: string;
  path: string;
  authorization: string | undefined;
  /** X-PGW-Client header. */
  client: string | undefined;
  body: unknown;
}

export interface MockServerOptions {
  /** Valid API keys → { email, plan }. */
  keys?: Record<string, { email: string; plan: "free" | "pass" | "pro" }>;
  specsLimit?: number;
  aiLimit?: number;
}

export interface MockServer {
  url: string;
  calls: MockCall[];
  close(): Promise<void>;
}

export const UPGRADE_URL = "https://prompt-generator-website.com/pricing";

export const QUESTIONS: Question[] = [
  { id: "project_name", label: "What is the name of your project?", type: "text", required: true, section: "The Project" },
  { id: "project_description", label: "Describe your project in 1-2 sentences", type: "textarea", required: true, section: "The Project" },
  {
    id: "main_goal",
    label: "What is the main goal of the website?",
    type: "select",
    required: true,
    section: "The Project",
    options: [
      { value: "sell_subscription", label: "Sell a subscription" },
      { value: "collect_leads", label: "Collect leads/emails" },
    ],
  },
  { id: "saas_has_trial", label: "Free trial?", type: "boolean", required: false, section: "Pricing" },
  { id: "saas_trial_days", label: "Trial length (days)", type: "number", required: false, section: "Pricing", condition: { field: "saas_has_trial", values: ["1"] } },
  {
    id: "features",
    label: "Features",
    type: "multiselect",
    required: false,
    section: "Pricing",
    options: [
      { value: "teams", label: "Teams" },
      { value: "api", label: "Public API" },
      { value: "exports", label: "Exports" },
    ],
  },
];

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
  res.end(JSON.stringify(body));
}

function error(res: ServerResponse, status: number, code: string, message: string, upgrade = false): void {
  send(res, status, { error: { code, message, ...(upgrade ? { upgrade_url: UPGRADE_URL } : {}) } });
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return Symbol.for("invalid");
  }
}

/** Deterministic, like the real engine. */
function renderSpec(type: string, answers: Answers): string {
  return `# Complete Specification: ${String(answers.project_name)}\n\n## 1. Project Overview\n\n- **Type**: ${type}\n- **Description**: ${String(answers.project_description)}\n- **Goal**: ${String(answers.main_goal ?? "inform")}\n`;
}

export async function startMockServer(options: MockServerOptions = {}): Promise<MockServer> {
  const keys = options.keys ?? {};
  const specsLimit = options.specsLimit ?? 2;
  const aiLimit = options.aiLimit ?? 3;
  const calls: MockCall[] = [];
  const counters = new Map<string, { specs: number; ai: number }>();
  const specs: (Spec & { owner: string })[] = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const body = await readBody(req);
    const authorization = req.headers.authorization;
    calls.push({ method: req.method ?? "GET", path: url.pathname + url.search, authorization, client: req.headers["x-pgw-client"] as string | undefined, body });

    if (!url.pathname.startsWith("/api/v1/")) return error(res, 404, "not_found", "Not found.");
    if (body === Symbol.for("invalid")) return error(res, 400, "invalid_request", "Body is not JSON.");

    let subject = `ip:${req.socket.remoteAddress}`;
    let account: { email: string; plan: "free" | "pass" | "pro" } | undefined;
    if (authorization) {
      const key = authorization.replace(/^Bearer\s+/i, "");
      account = keys[key];
      if (!account) return error(res, 401, "unauthorized", "Unknown or revoked API key.");
      subject = `key:${key}`;
    }
    const counter = counters.get(subject) ?? { specs: 0, ai: 0 };
    counters.set(subject, counter);
    const plan = account?.plan ?? "free";
    const paid = plan !== "free";
    const usage = (): Usage => ({ plan, specs_used: counter.specs, specs_limit: paid ? null : specsLimit, ai_used: counter.ai, ai_limit: paid ? 30 : aiLimit });

    const route = `${req.method} ${url.pathname.slice("/api/v1".length)}`;
    const b = (body ?? {}) as Record<string, unknown>;

    if (route === "GET /types") {
      return send(res, 200, {
        types: [
          { id: "saas", label: "SaaS Application", description: "Web application with subscription, dashboard, auth" },
          { id: "landing", label: "Landing Page", description: "Single conversion page, email collection, launch" },
        ],
      });
    }
    if (route === "GET /questions") {
      const type = url.searchParams.get("type");
      if (type !== "saas" && type !== "landing") return error(res, 400, "invalid_request", "Unknown type.");
      return send(res, 200, { type, questions: QUESTIONS });
    }
    if (route === "POST /specs") {
      const answers = b.answers as Answers | undefined;
      if (typeof b.type !== "string" || !answers || typeof answers !== "object") return error(res, 400, "invalid_request", "type and answers are required.");
      if (!answers.project_name || !answers.project_description) return error(res, 400, "invalid_request", "project_name and project_description are required.");
      if (!paid && counter.specs >= specsLimit) return error(res, 402, "quota_exceeded", `You have used your ${specsLimit} free specs.`, true);
      counter.specs++;
      const spec = renderSpec(b.type, answers);
      const id = specs.length + 1;
      const record: Spec & { owner: string } = {
        id,
        type: b.type,
        project_name: String(answers.project_name),
        created_at: "2026-09-18T15:00:00Z",
        url: `https://prompt-generator-website.com/prompt/${id}`,
        spec,
        files: {
          "spec.md": spec,
          "AGENTS.md": `# AGENTS.md\n\nRead spec.md.\n`,
          "CLAUDE.md": `# CLAUDE.md\n\n@AGENTS.md\n`,
          ".cursor/rules/project.mdc": `---\nalwaysApply: true\n---\nRead spec.md.\n`,
          ".cursorrules": "Read spec.md.\n",
          ".windsurfrules": "Read spec.md.\n",
          ".github/copilot-instructions.md": "Read spec.md.\n",
          "README.md": "# Spec pack\n",
        },
        usage: usage(),
        owner: subject,
      };
      specs.push(record);
      const { owner: _owner, ...out } = record;
      return send(res, 201, out);
    }
    if (route === "POST /drafts") {
      const description = typeof b.description === "string" ? b.description : "";
      if (description.length < 10) return error(res, 400, "invalid_request", "description must be 10 to 4000 characters.");
      if (counter.ai >= (paid ? 30 : aiLimit)) return error(res, 402, "quota_exceeded", "No AI drafts left.", true);
      counter.ai++;
      return send(res, 200, {
        type: typeof b.type === "string" ? b.type : "saas",
        answers: { project_name: "GroomBook", project_description: description, main_goal: "sell_subscription" },
        assumptions: ["Assumed Stripe for deposits because none was named."],
        usage: usage(),
      });
    }
    if (route === "GET /me") {
      return send(res, 200, { plan, plan_until: plan === "pass" ? "2026-09-25T15:00:00Z" : null, email: account?.email ?? null, usage: usage() });
    }
    if (route === "GET /specs") {
      if (!account) return error(res, 401, "unauthorized", "An API key is required.");
      return send(res, 200, { specs: specs.filter((s) => s.owner === subject).map(({ id, type, project_name, created_at }) => ({ id, type, project_name, created_at })) });
    }
    const one = /^GET \/specs\/(\d+)$/.exec(route);
    if (one) {
      if (!account) return error(res, 401, "unauthorized", "An API key is required.");
      const found = specs.find((s) => s.id === Number(one[1]) && s.owner === subject);
      if (!found) return error(res, 404, "not_found", "No such spec.");
      const { owner: _owner, ...out } = found;
      return send(res, 200, out);
    }
    return error(res, 404, "not_found", `No route ${route}.`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
