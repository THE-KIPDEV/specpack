/**
 * MCP server (stdio) for AI coding agents.
 *
 * ```ts
 * import { createMcpServer } from "specpack/mcp";
 * import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
 * const server = createMcpServer({ apiKey: process.env.SPECPACK_API_KEY });
 * await server.connect(new StdioServerTransport());
 * ```
 */
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { audit, type AuditResult } from "../audit.js";
import { SpecpackClient } from "../client.js";
import { SpecpackError } from "../errors.js";
import { FileConflictError, findAgentFiles, specFiles, writeFiles } from "../files.js";
import { FORMAT_PATHS, renderAgentFile } from "../init/render.js";
import { scanProject } from "../init/scan.js";
import { PROJECT_TYPE_IDS, type Answers, type Usage } from "../types.js";
import { VERSION } from "../version.js";

export interface McpServerOptions {
  /** `pgw_…` key. Defaults to SPECPACK_API_KEY, then the saved key; `null` forces anonymous mode. */
  apiKey?: string | null;
  /** Defaults to SPECPACK_API_URL or https://prompt-generator-website.com. */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** Directory relative paths are resolved against. Default: process.cwd(). */
  cwd?: string;
}

const INSTRUCTIONS = `specpack: the files an AI coding agent reads (AGENTS.md, CLAUDE.md, Cursor rules) and full build specs.
Existing repository: audit_agent_file scores the current CLAUDE.md / AGENTS.md (lines to cut, lines to move out of context); draft_agent_file drafts a lean AGENTS.md from the manifests. Both run locally.
New project: get_questionnaire, fill the answers yourself from the conversation and the repository (ask the user only what you cannot infer), then generate_spec — deterministic, no AI on the server. draft_answers does the filling with AI from a description but spends an AI draft (3 free).
Free without a key: 2 specs. Plans and keys: https://prompt-generator-website.com/pricing`;

const TYPES = PROJECT_TYPE_IDS as unknown as [string, ...string[]];

function text(summary: string, data?: unknown): CallToolResult {
  const body = data === undefined ? summary : `${summary}\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``;
  return { content: [{ type: "text", text: body }] };
}

function failure(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function errorMessage(err: unknown): string {
  if (err instanceof SpecpackError) {
    const lines = [err.message];
    if (err.upgradeUrl) lines.push(`Upgrade: ${err.upgradeUrl}`);
    else if (err.status === 401) lines.push("The API key is unknown or revoked: check SPECPACK_API_KEY in the MCP server config.");
    return lines.join("\n");
  }
  return err instanceof Error ? err.message : String(err);
}

function usageText(u: Usage | undefined): string {
  if (!u) return "";
  const specs = u.specs_limit === null ? "unlimited specs" : `${Math.max(0, u.specs_limit - u.specs_used)}/${u.specs_limit} free specs left`;
  const ai = u.ai_limit === null ? "unlimited AI drafts" : `${Math.max(0, u.ai_limit - u.ai_used)}/${u.ai_limit} AI drafts left`;
  return `Plan ${u.plan}: ${specs}, ${ai}.`;
}

function describeAudit(name: string, r: AuditResult, withTrimmed: boolean): string {
  const s = r.stats;
  const out = [
    `## ${name}: ${s.bloat}% bloat — ${s.lines} lines, ~${s.tokens} tokens loaded every session`,
    `${s.keep} keep · ${s.cut} cut · ${s.offload} offload (of ${s.total} non-empty lines). ${r.summary}`,
  ];
  const flagged = r.lines.filter((l) => l.verdict === "cut" || l.verdict === "offload");
  if (flagged.length) {
    out.push("", "Lines to change (line number, verdict, rule — reason):");
    let lastRule = "";
    for (const l of flagged) {
      const t = l.text.trim();
      out.push(`- L${l.n} ${l.verdict} ${t.length > 120 ? t.slice(0, 119) + "…" : t}`);
      if (l.rule !== lastRule) out.push(`  (${l.rule}: ${l.why})`);
      lastRule = l.rule;
    }
    out.push("", "cut = delete it; offload = true but situational: move it to its own file and reference it (e.g. @docs/deploy.md) so it loads on demand.");
  }
  const unverified = r.lines.filter((l) => l.rule === "unverified");
  if (unverified.length) out.push(`Unverified (kept, apply the removal test): ${unverified.map((l) => `L${l.n}`).join(", ")}.`);
  if (withTrimmed && flagged.length) out.push("", "Trimmed file (keep-only, original order):", "```markdown", r.trimmed.trimEnd(), "```");
  return out.join("\n");
}

type Guarded<A> = (args: A) => Promise<CallToolResult>;
const guard =
  <A>(fn: Guarded<A>) =>
  async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (err) {
      return failure(errorMessage(err));
    }
  };

/** Builds the MCP server (not connected). */
export function createMcpServer(options: McpServerOptions = {}): McpServer {
  const clientOptions: ConstructorParameters<typeof SpecpackClient>[0] = {};
  if (options.apiKey !== undefined) clientOptions.apiKey = options.apiKey;
  if (options.baseUrl !== undefined) clientOptions.baseUrl = options.baseUrl;
  if (options.fetch !== undefined) clientOptions.fetch = options.fetch;
  let client: SpecpackClient | undefined;
  const api = () => (client ??= new SpecpackClient(clientOptions));
  const cwd = options.cwd ?? process.cwd();

  const server = new McpServer(
    { name: "specpack", title: "specpack — agent files & build specs", version: VERSION, websiteUrl: "https://prompt-generator-website.com" },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    "audit_agent_file",
    {
      title: "Audit an agent memory file",
      description:
        "Score CLAUDE.md, AGENTS.md, .cursorrules, .windsurfrules, copilot-instructions.md or a Cursor .mdc rule for bloat: the share of its tokens that change nothing about what the agent does. Returns each line to cut (role-play preamble, generic advice, restated manifests, duplicates, emphasis inflation) or to offload (file trees, schema dumps, endpoint lists, long code blocks, situational sections) with the reason, plus a trimmed copy. Runs locally, nothing is sent. Pass `path` or `content`; with neither, audits every agent file found in the working directory. Use it before editing an agent file, or when the user asks why the agent ignores its rules.",
      inputSchema: {
        path: z.string().optional().describe("File to audit, relative to the working directory (e.g. CLAUDE.md)."),
        content: z.string().optional().describe("File content to audit, when it is not on disk."),
        include_trimmed: z.boolean().optional().describe("Append the trimmed file. Default true."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guard(async ({ path, content, include_trimmed }: { path?: string | undefined; content?: string | undefined; include_trimmed?: boolean | undefined }) => {
      const withTrimmed = include_trimmed ?? true;
      if (content !== undefined) return text(describeAudit(path ?? "content", audit(content), withTrimmed));
      const files = path ? [path] : findAgentFiles(cwd);
      if (!files.length) return failure(`No agent file in ${cwd} (CLAUDE.md, AGENTS.md, .cursorrules, .windsurfrules, .github/copilot-instructions.md, .cursor/rules/*.mdc). Use draft_agent_file to write one.`);
      const parts = files.map((f) => describeAudit(f, audit(readFileSync(resolve(cwd, f), "utf8")), withTrimmed && files.length === 1));
      return text(parts.join("\n\n"));
    }),
  );

  server.registerTool(
    "draft_agent_file",
    {
      title: "Draft a lean AGENTS.md / CLAUDE.md from the repository",
      description:
        "Scan the project's manifests (package.json scripts and lockfile, framework, tsconfig, Prisma schema, pyproject/requirements, composer.json, go.mod, Cargo.toml, Gemfile, Makefile, Docker Compose, .nvmrc, .env.example) and return a lean agent file: stack, commands with their real scripts, and the constraints those files state. Nothing is guessed and nothing is written to disk: review it, add the project rules only the user knows (the ones the code cannot tell), then write it. Runs locally.",
      inputSchema: {
        path: z.string().optional().describe("Project directory, relative to the working directory. Default: the working directory."),
        format: z.enum(["agents", "claude", "cursor"]).optional().describe("agents → AGENTS.md (default); claude → CLAUDE.md (imports @AGENTS.md when it exists); cursor → .cursor/rules/project.mdc."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guard(async ({ path, format }: { path?: string | undefined; format?: "agents" | "claude" | "cursor" | undefined }) => {
      const dir = resolve(cwd, path ?? ".");
      const f = format ?? "agents";
      const scan = scanProject(dir);
      const agentsExists = findAgentFiles(dir).includes("AGENTS.md");
      const content = renderAgentFile(scan, f, agentsExists);
      const target = FORMAT_PATHS[f];
      return text(
        `Draft for ${target} in ${basename(dir)} (not written). Detected from: ${scan.sources.join(", ") || "no manifest"}.\nAdd the rules only the user knows under "## Project rules" before writing it.\n\n\`\`\`markdown\n${content.trimEnd()}\n\`\`\``,
      );
    }),
  );

  server.registerTool(
    "list_project_types",
    {
      title: "List project types",
      description: "The project types a build spec can be generated for (saas, ecommerce, business, marketplace, blog, webapp, landing). Next: get_questionnaire.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard(async () => {
      const types = await api().types();
      return text(types.map((t) => `- ${t.id}: ${t.label} — ${t.description}`).join("\n"));
    }),
  );

  server.registerTool(
    "get_questionnaire",
    {
      title: "Get the questionnaire for a project type",
      description:
        "Returns every question behind a build spec for one project type: id, label, type (text, textarea, select, radio, multiselect, boolean, number), options, and conditions (ask only when another answer matches). Fill the answers yourself from the conversation and the repository, ask the user only what you cannot infer, then call generate_spec with {type, answers}. Answer values: option `value` for select/radio, array of values for multiselect, true/false for boolean. Only project_name and project_description are required.",
      inputSchema: { type: z.enum(TYPES).describe("Project type id.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard(async ({ type }: { type: string }) => {
      const q = await api().questions(type);
      const lines = q.questions.map((x) => JSON.stringify(x));
      return text(`${q.questions.length} questions for "${q.type}" (one JSON object per line):\n${lines.join("\n")}\n\nNext: generate_spec with type "${q.type}" and an answers object keyed by question id.`);
    }),
  );

  server.registerTool(
    "generate_spec",
    {
      title: "Generate a build spec and agent files",
      description:
        "Generates the complete specification for a new project (stack, database schema, authentication, type-specific features, pages, design, SEO, security, legal, deployment, file structure, rules) and the agent files that go with it: AGENTS.md, CLAUDE.md (imports @AGENTS.md), .cursor/rules/project.mdc, .cursorrules, .windsurfrules, .github/copilot-instructions.md, README.md. Deterministic (same answers → same spec), no AI involved. Counts one spec (2 free without a key). With `output_dir`, writes spec.md and the pack there (or only `files`) and returns the paths; without it, returns spec.md plus the `files` you ask for.",
      inputSchema: {
        type: z.enum(TYPES).describe("Project type id."),
        answers: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).describe("Answers keyed by question id (see get_questionnaire). project_name and project_description are required."),
        output_dir: z.string().optional().describe("Directory to write the files into, relative to the working directory."),
        files: z.array(z.string()).optional().describe('Pack files to write (with output_dir; default: all) or to return inline (default: none), e.g. ["AGENTS.md","CLAUDE.md"]. spec.md is always included.'),
        overwrite: z.boolean().optional().describe("Overwrite existing files in output_dir. Default false: nothing is written if one exists."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    guard(async ({ type, answers, output_dir, files, overwrite }: { type: string; answers: Answers; output_dir?: string | undefined; files?: string[] | undefined; overwrite?: boolean | undefined }) => {
      const spec = await api().createSpec(type, answers);
      const usage = usageText(spec.usage);
      const pack = specFiles(spec);
      const unknown = (files ?? []).filter((f) => !(f in pack));
      const note = unknown.length ? `\nNot in the pack (ignored): ${unknown.join(", ")}. Available: ${Object.keys(pack).join(", ")}.` : "";
      const pick = (names: string[]) => Object.fromEntries(Object.entries(pack).filter(([k]) => k === "spec.md" || names.includes(k)));
      if (output_dir !== undefined) {
        const dir = resolve(cwd, output_dir);
        let written: string[];
        try {
          written = writeFiles(dir, files ? pick(files) : pack, { force: Boolean(overwrite) });
        } catch (err) {
          if (err instanceof FileConflictError) {
            return failure(`${err.paths.join(", ")} already exist in ${dir}; nothing written. Retry with overwrite: true or another output_dir. The spec was generated: ${spec.url}`);
          }
          throw err;
        }
        return text(`Spec for ${spec.project_name} (${spec.type}) written to ${dir}:\n${written.map((w) => `- ${w}`).join("\n")}\nOnline: ${spec.url}\n${usage}${note}\nNext: build from spec.md section by section; AGENTS.md / CLAUDE.md keep the agent on-spec.`);
      }
      const inline = Object.entries(pick(files ?? [])).filter(([k]) => k !== "spec.md");
      const extra = inline.map(([k, v]) => `\n\n--- ${k} ---\n${v}`).join("");
      return text(`Spec for ${spec.project_name} (${spec.type}). Pack files: ${Object.keys(pack).join(", ")} (pass output_dir to write them, or files to get them here). Online: ${spec.url}\n${usage}${note}\n\n--- spec.md ---\n${spec.spec}${extra}`);
    }),
  );

  server.registerTool(
    "get_usage",
    {
      title: "Plan and usage",
      description: "The current plan (free, pass, pro), its end date, and how many specs and AI drafts are left — for the API key in SPECPACK_API_KEY, or for this IP when anonymous. Call it before generate_spec or draft_answers when unsure a call will fit the quota.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard(async () => {
      const me = await api().me();
      const who = me.email ? `${me.email} — ${me.plan}${me.plan_until ? ` until ${me.plan_until}` : ""}` : `Anonymous (counted per IP) — ${me.plan}`;
      return text(`${who}\n${usageText(me.usage)}${me.email ? "" : "\nMore: https://prompt-generator-website.com/pricing"}`);
    }),
  );

  server.registerTool(
    "draft_answers",
    {
      title: "Draft questionnaire answers with AI",
      description:
        "Turns a plain-language project description into a complete answer set for generate_spec, using AI on prompt-generator-website.com (10–40 s). Spends one AI draft (3 free without a key) — prefer filling get_questionnaire yourself when you have the context. Returns the answers and the assumptions the description did not settle: show those to the user before calling generate_spec.",
      inputSchema: {
        description: z.string().min(10).max(4000).describe("What the project is, who it is for, what it must do."),
        type: z.enum(TYPES).optional().describe("Project type id, when known."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard(async ({ description, type }: { description: string; type?: string | undefined }) => {
      const draft = await api().draft(description, type);
      const assumptions = draft.assumptions.length ? `Assumptions to confirm with the user:\n${draft.assumptions.map((a) => `- ${a}`).join("\n")}\n` : "";
      return text(`Draft for a "${draft.type}" project. ${usageText(draft.usage)}\n${assumptions}Next: generate_spec with type "${draft.type}" and these answers (edit them first if the user corrects an assumption).`, { type: draft.type, answers: draft.answers });
    }),
  );

  return server;
}

/** Runs the MCP server on stdio until stdin closes. */
export async function runStdioServer(options: McpServerOptions = {}): Promise<void> {
  const server = createMcpServer(options);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolveClosed) => {
    server.server.onclose = () => resolveClosed();
    process.stdin.once("end", () => resolveClosed());
    process.stdin.once("close", () => resolveClosed());
  });
  await server.connect(transport);
  await closed;
  await server.close().catch(() => {});
}
