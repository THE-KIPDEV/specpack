/**
 * Offline scan of a repository for `specpack init`.
 *
 * Rule: only what a file in the repo states ends up in the result. Nothing is guessed, no
 * patch version is copied (the lockfile has those and stays current), and a manifest that
 * cannot be parsed is skipped rather than half-read.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export type ProjectKind = "web-app" | "api" | "cli" | "library" | "mobile" | "monorepo";

export interface ProjectScan {
  root: string;
  name: string | undefined;
  description: string | undefined;
  kind: ProjectKind | undefined;
  /** "Next.js (App Router)", "TypeScript (strict)", "Prisma + PostgreSQL (schema: prisma/schema.prisma)"… */
  stack: string[];
  /** Markdown lines: "`pnpm dev` — `next dev -p 3001` (port 3001)". */
  commands: string[];
  /** Constraints stated by a file: package manager, runtime version, env template. */
  rules: string[];
  /** Claude Code specifics found in the repo (custom slash commands, MCP servers). */
  claude: string[];
  /** Files the scan read, relative to root. */
  sources: string[];
}

type Pm = "npm" | "pnpm" | "yarn" | "bun";

// ---------------------------------------------------------------- small readers

function readText(root: string, rel: string, sources: string[]): string | undefined {
  const full = join(root, rel);
  try {
    if (!statSync(full).isFile()) return undefined;
    const text = readFileSync(full, "utf8");
    sources.push(rel);
    return text;
  } catch {
    return undefined;
  }
}

function has(root: string, rel: string): boolean {
  return existsSync(join(root, rel));
}

function isDir(root: string, rel: string): boolean {
  try {
    return statSync(join(root, rel)).isDirectory();
  } catch {
    return false;
  }
}

/** JSON with comments and trailing commas (tsconfig.json). Returns undefined when it still does not parse. */
export function parseJsonc(text: string): unknown {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += ch;
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return undefined;
  }
}

function readJson(root: string, rel: string, sources: string[]): Record<string, unknown> | undefined {
  const text = readText(root, rel, sources);
  if (text === undefined) return undefined;
  const parsed = parseJsonc(text);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  sources.pop();
  return undefined;
}

export interface TomlDoc {
  /** table name ("" = root) → key → raw value (strings unquoted, arrays kept raw). */
  tables: Map<string, Map<string, string>>;
}

/** Just enough TOML for pyproject.toml / Cargo.toml: tables, `key = value`, multi-line arrays. */
export function parseTomlLite(text: string): TomlDoc {
  const tables = new Map<string, Map<string, string>>();
  let current = "";
  tables.set(current, new Map());
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/^\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (header) {
      current = (header[1] as string).replace(/["']/g, "");
      if (!tables.has(current)) tables.set(current, new Map());
      continue;
    }
    const kv = /^("?[\w.\-]+"?)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = (kv[1] as string).replace(/"/g, "");
    let value = (kv[2] as string).trim();
    if (value.startsWith("[") || value.startsWith("{")) {
      const open = value[0] as string;
      const close = open === "[" ? "]" : "}";
      let depth = 0;
      const count = (s: string) => {
        for (const ch of s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "")) {
          if (ch === open) depth++;
          else if (ch === close) depth--;
        }
      };
      count(value);
      while (depth > 0 && i + 1 < lines.length) {
        i++;
        const more = lines[i] as string;
        value += "\n" + more;
        count(more);
      }
    } else {
      const quoted = /^"((?:[^"\\]|\\.)*)"|^'([^']*)'/.exec(value);
      if (quoted) value = quoted[1] ?? quoted[2] ?? "";
      else value = value.replace(/\s+#.*$/, "");
    }
    (tables.get(current) as Map<string, string>).set(key, value);
  }
  return { tables };
}

function tomlStrings(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) out.push(m[1] ?? m[2] ?? "");
  return out;
}

/** "fastapi[standard]>=0.110" → "fastapi". */
function pyName(spec: string): string {
  return spec.trim().split(/[\s\[<>=!~;@(]/)[0]?.toLowerCase().replace(/_/g, "-") ?? "";
}

// ---------------------------------------------------------------- node

const NODE_STACK: [dep: string, label: string][] = [
  ["next", "Next.js"],
  ["nuxt", "Nuxt"],
  ["@remix-run/react", "Remix"],
  ["@sveltejs/kit", "SvelteKit"],
  ["astro", "Astro"],
  ["@angular/core", "Angular"],
  ["expo", "Expo"],
  ["react-native", "React Native"],
  ["electron", "Electron"],
  ["@nestjs/core", "NestJS"],
  ["express", "Express"],
  ["fastify", "Fastify"],
  ["hono", "Hono"],
  ["koa", "Koa"],
  ["react", "React"],
  ["vue", "Vue"],
  ["svelte", "Svelte"],
  ["solid-js", "Solid"],
  ["vite", "Vite"],
  ["@trpc/server", "tRPC"],
  ["graphql", "GraphQL"],
  ["drizzle-orm", "Drizzle ORM"],
  ["typeorm", "TypeORM"],
  ["mongoose", "Mongoose (MongoDB)"],
  ["@supabase/supabase-js", "Supabase"],
  ["firebase", "Firebase"],
  ["tailwindcss", "Tailwind CSS"],
  ["styled-components", "styled-components"],
  ["zod", "Zod"],
  ["@modelcontextprotocol/sdk", "MCP SDK"],
  ["@anthropic-ai/sdk", "Anthropic SDK"],
  ["openai", "OpenAI SDK"],
  ["stripe", "Stripe"],
  ["next-auth", "NextAuth"],
  ["@clerk/nextjs", "Clerk"],
  ["better-auth", "Better Auth"],
  ["vitest", "Vitest"],
  ["jest", "Jest"],
  ["@playwright/test", "Playwright"],
  ["cypress", "Cypress"],
  ["@biomejs/biome", "Biome"],
  ["eslint", "ESLint"],
  ["prettier", "Prettier"],
];

const WEB_FRAMEWORKS = new Set(["next", "nuxt", "@remix-run/react", "@sveltejs/kit", "astro", "@angular/core", "vite", "react", "vue", "svelte", "solid-js"]);
const API_FRAMEWORKS = new Set(["@nestjs/core", "express", "fastify", "hono", "koa"]);
const MOBILE_FRAMEWORKS = new Set(["expo", "react-native"]);
// A UI library mentioned only as a peer of a meta-framework is noise.
const IMPLIED_BY: Record<string, string[]> = {
  react: ["next", "@remix-run/react", "expo", "react-native"],
  vue: ["nuxt"],
  svelte: ["@sveltejs/kit"],
  vite: ["@sveltejs/kit", "astro", "nuxt", "@remix-run/react"],
};

const SCRIPT_ORDER = [/^dev$/, /^build$/, /^start$/, /^test$/, /^test[:\-]/, /^e2e/, /^lint$/, /^lint[:\-]/, /^(typecheck|type-check|check-types|tsc|check)$/, /^format$/, /^(db|prisma)[:\-]/, /^(migrate|seed)/];
// Lifecycle hooks npm runs by itself: never something to tell the agent.
const SCRIPT_SKIP = /^(pre|post)|^(prepare|prepack|postinstall|install)$/;

function runScript(pm: Pm, name: string): string {
  if (pm === "npm") return name === "test" || name === "start" ? `npm ${name}` : `npm run ${name}`;
  if (pm === "bun") return `bun run ${name}`;
  return `${pm} ${name}`;
}

function portOf(script: string): string | undefined {
  const m = /(?:\s-p\s*|--port[=\s]+|PORT=)(\d{2,5})\b/.exec(script);
  return m?.[1];
}

function detectPm(root: string, pkg: Record<string, unknown>): { pm: Pm; source: string | undefined } {
  const field = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0] : undefined;
  if (field === "pnpm" || field === "yarn" || field === "bun" || field === "npm") return { pm: field, source: "packageManager in package.json" };
  if (has(root, "pnpm-lock.yaml")) return { pm: "pnpm", source: "pnpm-lock.yaml" };
  if (has(root, "yarn.lock")) return { pm: "yarn", source: "yarn.lock" };
  if (has(root, "bun.lockb") || has(root, "bun.lock")) return { pm: "bun", source: has(root, "bun.lock") ? "bun.lock" : "bun.lockb" };
  if (has(root, "package-lock.json")) return { pm: "npm", source: "package-lock.json" };
  return { pm: "npm", source: undefined };
}

function nodeVersionFile(root: string, sources: string[]): { version: string; source: string } | undefined {
  for (const rel of [".nvmrc", ".node-version"]) {
    const text = readText(root, rel, sources)?.trim();
    if (!text) continue;
    const major = /^v?(\d+)/.exec(text)?.[1];
    return { version: major ?? text, source: rel };
  }
  return undefined;
}

function scanNode(root: string, scan: ProjectScan): void {
  const pkg = readJson(root, "package.json", scan.sources);
  if (!pkg) return;
  if (typeof pkg.name === "string" && pkg.name) scan.name ??= pkg.name;
  if (typeof pkg.description === "string" && pkg.description.trim()) scan.description ??= pkg.description.trim();

  const deps: Record<string, unknown> = {
    ...((pkg.dependencies as Record<string, unknown>) ?? {}),
    ...((pkg.devDependencies as Record<string, unknown>) ?? {}),
  };
  const hasDep = (d: string) => Object.prototype.hasOwnProperty.call(deps, d);

  for (const [dep, label] of NODE_STACK) {
    if (!hasDep(dep)) continue;
    if ((IMPLIED_BY[dep] ?? []).some(hasDep)) continue;
    let text = label;
    if (dep === "next") {
      const app = isDir(root, "app") || isDir(root, "src/app");
      const pages = isDir(root, "pages") || isDir(root, "src/pages");
      if (app && !pages) text = "Next.js (App Router)";
      else if (pages && !app) text = "Next.js (Pages Router)";
      else if (app && pages) text = "Next.js (App Router and Pages Router)";
    }
    scan.stack.push(text);
  }

  // TypeScript
  if (hasDep("typescript") || has(root, "tsconfig.json")) {
    const tsconfig = readJson(root, "tsconfig.json", scan.sources);
    const strict = (tsconfig?.compilerOptions as Record<string, unknown> | undefined)?.strict === true;
    scan.stack.push(strict ? "TypeScript (strict)" : "TypeScript");
  }

  // Prisma
  const prismaField = (pkg.prisma as Record<string, unknown> | undefined)?.schema;
  const prismaCandidates = [typeof prismaField === "string" ? prismaField : "", "prisma/schema.prisma", "schema.prisma"].filter(Boolean);
  let prismaDone = false;
  for (const rel of prismaCandidates) {
    const schema = readText(root, rel, scan.sources);
    if (schema === undefined) continue;
    const provider = /datasource\s+\w+\s*\{[^}]*?provider\s*=\s*"(\w+)"/s.exec(schema)?.[1];
    const db: Record<string, string> = { postgresql: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite", sqlserver: "SQL Server", mongodb: "MongoDB", cockroachdb: "CockroachDB" };
    const dbLabel = provider ? (db[provider] ?? provider) : undefined;
    scan.stack.push(`Prisma${dbLabel ? ` + ${dbLabel}` : ""} (schema: ${rel})`);
    prismaDone = true;
    break;
  }
  if (!prismaDone && (hasDep("prisma") || hasDep("@prisma/client"))) scan.stack.push("Prisma");

  // Monorepo
  const workspaces: string[] = [];
  const ws = pkg.workspaces;
  if (Array.isArray(ws)) workspaces.push(...ws.filter((w): w is string => typeof w === "string"));
  else if (ws && typeof ws === "object" && Array.isArray((ws as { packages?: unknown }).packages)) {
    workspaces.push(...((ws as { packages: unknown[] }).packages.filter((w): w is string => typeof w === "string")));
  }
  const pnpmWs = readText(root, "pnpm-workspace.yaml", scan.sources);
  if (pnpmWs) {
    const block = /(^|\n)packages:\s*\n((?:[ \t]+-.*\n?)+)/.exec(pnpmWs)?.[2] ?? "";
    for (const m of block.matchAll(/-\s*['"]?([^'"\n]+?)['"]?\s*$/gm)) if (m[1]) workspaces.push(m[1]);
  }
  const tools: string[] = [];
  if (has(root, "turbo.json")) tools.push("Turborepo");
  if (has(root, "nx.json")) tools.push("Nx");
  if (workspaces.length || tools.length) {
    scan.kind = "monorepo";
    const where = workspaces.length ? `workspaces: ${workspaces.map((w) => `\`${w}\``).join(", ")}` : "";
    scan.stack.unshift(`Monorepo${tools.length ? ` (${tools.join(", ")})` : ""}${where ? ` — ${where}` : ""}`);
  }

  // Kind
  if (!scan.kind) {
    const has1 = (set: Set<string>) => [...set].some(hasDep);
    if (has1(MOBILE_FRAMEWORKS)) scan.kind = "mobile";
    else if (pkg.bin) scan.kind = "cli";
    else if (has1(WEB_FRAMEWORKS)) scan.kind = "web-app";
    else if (has1(API_FRAMEWORKS)) scan.kind = "api";
    else if (pkg.private !== true && (pkg.exports || pkg.main || pkg.module)) scan.kind = "library";
  }

  // Commands
  const { pm, source: pmSource } = detectPm(root, pkg);
  const scripts = (pkg.scripts as Record<string, unknown>) ?? {};
  const names = Object.keys(scripts).filter((n) => typeof scripts[n] === "string" && !SCRIPT_SKIP.test(n));
  const picked: string[] = [];
  for (const re of SCRIPT_ORDER) for (const n of names) if (re.test(n) && !picked.includes(n)) picked.push(n);
  for (const n of picked.slice(0, 12)) {
    const body = String(scripts[n]).trim();
    const port = portOf(body);
    const shown = body.length > 90 ? `${body.slice(0, 87)}…` : body;
    scan.commands.push(`\`${runScript(pm, n)}\` — \`${shown.replace(/`/g, "'")}\`${port ? ` (port ${port})` : ""}`);
  }

  if (pmSource) {
    const others = (["npm", "pnpm", "yarn"] as Pm[]).filter((p) => p !== pm);
    scan.rules.push(`Use ${pm} (${pmSource}), not ${others.join(" or ")} — another package manager ignores the lockfile.`);
  }
  const nvm = nodeVersionFile(root, scan.sources);
  if (nvm) scan.rules.push(`Runtime: Node ${nvm.version} (${nvm.source}).`);
  else {
    const engines = (pkg.engines as Record<string, unknown> | undefined)?.node;
    if (typeof engines === "string" && engines.trim()) scan.rules.push(`Runtime: Node ${engines.trim()} (engines in package.json).`);
  }
}

// ---------------------------------------------------------------- python

const PY_STACK: [dep: string, label: string][] = [
  ["django", "Django"],
  ["flask", "Flask"],
  ["fastapi", "FastAPI"],
  ["starlette", "Starlette"],
  ["litestar", "Litestar"],
  ["sqlalchemy", "SQLAlchemy"],
  ["sqlmodel", "SQLModel"],
  ["alembic", "Alembic"],
  ["pydantic", "Pydantic"],
  ["celery", "Celery"],
  ["typer", "Typer"],
  ["click", "Click"],
  ["pytest", "pytest"],
  ["ruff", "Ruff"],
  ["mypy", "mypy"],
];

function scanPython(root: string, scan: ProjectScan): void {
  const deps = new Set<string>();
  let isPython = false;
  let requiresPython: string | undefined;
  const tools = new Set<string>();

  const pyproject = readText(root, "pyproject.toml", scan.sources);
  if (pyproject !== undefined) {
    isPython = true;
    const doc = parseTomlLite(pyproject);
    const project = doc.tables.get("project");
    const poetry = doc.tables.get("tool.poetry");
    scan.name ??= project?.get("name") || poetry?.get("name") || undefined;
    const desc = project?.get("description") || poetry?.get("description");
    if (desc) scan.description ??= desc;
    requiresPython = project?.get("requires-python") || doc.tables.get("tool.poetry.dependencies")?.get("python");
    for (const d of tomlStrings(project?.get("dependencies"))) deps.add(pyName(d));
    for (const [name, table] of doc.tables) {
      if (name.startsWith("project.optional-dependencies") || name === "dependency-groups") for (const raw of table.values()) for (const d of tomlStrings(raw)) deps.add(pyName(d));
      if (name === "tool.poetry.dependencies" || /^tool\.poetry\.(dev-dependencies|group\.[\w-]+\.dependencies)$/.test(name)) for (const k of table.keys()) if (k !== "python") deps.add(k.toLowerCase());
      if (name === "tool.ruff" || name.startsWith("tool.ruff.")) tools.add("ruff");
      if (name === "tool.mypy") tools.add("mypy");
      if (name === "tool.pytest.ini_options") tools.add("pytest");
    }
    if (project?.has("scripts") || doc.tables.has("project.scripts")) scan.kind ??= "cli";
  }
  for (const rel of ["requirements.txt", "requirements-dev.txt", "requirements/dev.txt", "requirements/base.txt"]) {
    const text = readText(root, rel, scan.sources);
    if (text === undefined) continue;
    isPython = true;
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#") || t.startsWith("-")) continue;
      deps.add(pyName(t));
    }
  }
  if (!isPython) return;

  for (const t of tools) deps.add(t);
  for (const [dep, label] of PY_STACK) if (deps.has(dep)) scan.stack.push(label);
  if (!scan.stack.some((s) => s.startsWith("Python"))) scan.stack.unshift("Python");

  const runner = has(root, "uv.lock") ? "uv run " : has(root, "poetry.lock") ? "poetry run " : "";
  if (has(root, "uv.lock")) scan.rules.push("Use uv (uv.lock): `uv sync` to install, `uv run …` to run, never a bare pip install.");
  else if (has(root, "poetry.lock")) scan.rules.push("Use Poetry (poetry.lock): `poetry install`, `poetry run …`, never a bare pip install.");
  if (requiresPython) scan.rules.push(`Runtime: Python ${requiresPython} (pyproject.toml).`);

  if (has(root, "manage.py")) {
    scan.commands.push(`\`${runner}python manage.py runserver\``);
    scan.commands.push(`\`${runner}python manage.py migrate\``);
    if (!deps.has("pytest")) scan.commands.push(`\`${runner}python manage.py test\``);
  }
  if (deps.has("pytest")) scan.commands.push(`\`${runner}pytest\``);
  if (deps.has("ruff")) scan.commands.push(`\`${runner}ruff check .\``);
  if (deps.has("mypy")) scan.commands.push(`\`${runner}mypy .\``);
  if (has(root, "alembic.ini")) scan.commands.push(`\`${runner}alembic upgrade head\``);

  if (!scan.kind) {
    if (deps.has("django") || deps.has("flask")) scan.kind = "web-app";
    else if (deps.has("fastapi") || deps.has("litestar") || deps.has("starlette")) scan.kind = "api";
    else if (deps.has("typer") || deps.has("click")) scan.kind = "cli";
  }
}

// ---------------------------------------------------------------- php

const PHP_STACK: [dep: string, label: string][] = [
  ["laravel/framework", "Laravel"],
  ["symfony/framework-bundle", "Symfony"],
  ["slim/slim", "Slim"],
  ["livewire/livewire", "Livewire"],
  ["inertiajs/inertia-laravel", "Inertia"],
  ["doctrine/orm", "Doctrine ORM"],
  ["pestphp/pest", "Pest"],
  ["phpunit/phpunit", "PHPUnit"],
  ["phpstan/phpstan", "PHPStan"],
  ["larastan/larastan", "Larastan"],
  ["laravel/pint", "Pint"],
];

function scanPhp(root: string, scan: ProjectScan): void {
  const composer = readJson(root, "composer.json", scan.sources);
  if (!composer) return;
  if (typeof composer.name === "string") scan.name ??= composer.name;
  if (typeof composer.description === "string" && composer.description.trim()) scan.description ??= composer.description.trim();
  const require = (composer.require as Record<string, unknown>) ?? {};
  const deps = { ...require, ...((composer["require-dev"] as Record<string, unknown>) ?? {}) };
  scan.stack.push("PHP");
  for (const [dep, label] of PHP_STACK) {
    if (!(dep in deps)) continue;
    if (dep === "phpunit/phpunit" && "pestphp/pest" in deps) continue;
    scan.stack.push(label);
  }
  if (typeof require.php === "string") scan.rules.push(`Runtime: PHP ${require.php} (composer.json).`);

  if (has(root, "artisan") && (has(root, "phpunit.xml") || has(root, "phpunit.xml.dist") || "pestphp/pest" in deps)) scan.commands.push("`php artisan test`");
  const scripts = (composer.scripts as Record<string, unknown>) ?? {};
  const hooks = /^(pre|post)-|^(auto-scripts)$/;
  for (const name of Object.keys(scripts).filter((n) => !hooks.test(n)).slice(0, 8)) {
    const body = scripts[name];
    const text = Array.isArray(body) ? body.filter((b) => typeof b === "string").join(" && ") : typeof body === "string" ? body : "";
    scan.commands.push(`\`composer ${name}\`${text ? ` — \`${(text.length > 90 ? text.slice(0, 87) + "…" : text).replace(/`/g, "'")}\`` : ""}`);
  }
  if (!scan.kind && ("laravel/framework" in deps || "symfony/framework-bundle" in deps)) scan.kind = "web-app";
  if (!scan.kind && composer.type === "library") scan.kind = "library";
}

// ---------------------------------------------------------------- go / rust / ruby

function scanGo(root: string, scan: ProjectScan): void {
  const mod = readText(root, "go.mod", scan.sources);
  if (mod === undefined) return;
  const modulePath = /^module\s+(\S+)/m.exec(mod)?.[1];
  if (modulePath) scan.name ??= modulePath.split("/").pop();
  scan.stack.push("Go");
  const libs: [string, string][] = [
    ["github.com/gin-gonic/gin", "Gin"],
    ["github.com/labstack/echo", "Echo"],
    ["github.com/go-chi/chi", "chi"],
    ["github.com/gofiber/fiber", "Fiber"],
    ["gorm.io/gorm", "GORM"],
    ["github.com/jackc/pgx", "pgx"],
    ["github.com/spf13/cobra", "Cobra"],
  ];
  for (const [path, label] of libs) if (mod.includes(path)) scan.stack.push(label);
  const goVersion = /^go\s+(\d+\.\d+)/m.exec(mod)?.[1];
  if (goVersion) scan.rules.push(`Runtime: Go ${goVersion} (go.mod).`);
  scan.commands.push("`go build ./...`", "`go test ./...`", "`go vet ./...`");
  if (!scan.kind) {
    if (mod.includes("github.com/spf13/cobra")) scan.kind = "cli";
    else if (libs.slice(0, 4).some(([p]) => mod.includes(p))) scan.kind = "api";
  }
}

function scanRust(root: string, scan: ProjectScan): void {
  const cargo = readText(root, "Cargo.toml", scan.sources);
  if (cargo === undefined) return;
  const doc = parseTomlLite(cargo);
  const pkg = doc.tables.get("package");
  if (pkg?.get("name")) scan.name ??= pkg.get("name");
  if (pkg?.get("description")) scan.description ??= pkg.get("description");
  scan.stack.push("Rust");
  const deps = new Set<string>([...(doc.tables.get("dependencies")?.keys() ?? []), ...(doc.tables.get("dev-dependencies")?.keys() ?? []), ...(doc.tables.get("workspace.dependencies")?.keys() ?? [])]);
  for (const [d, label] of [
    ["tokio", "Tokio"],
    ["axum", "Axum"],
    ["actix-web", "Actix Web"],
    ["rocket", "Rocket"],
    ["serde", "Serde"],
    ["sqlx", "SQLx"],
    ["diesel", "Diesel"],
    ["clap", "clap"],
  ] as const) {
    if (deps.has(d)) scan.stack.push(label);
  }
  if (doc.tables.has("workspace")) {
    scan.kind ??= "monorepo";
    const members = tomlStrings(doc.tables.get("workspace")?.get("members"));
    scan.stack.unshift(`Cargo workspace${members.length ? ` — members: ${members.map((m) => `\`${m}\``).join(", ")}` : ""}`);
  }
  scan.commands.push("`cargo build`", "`cargo test`");
  if (has(root, "clippy.toml") || has(root, ".clippy.toml")) scan.commands.push("`cargo clippy`");
  if (has(root, "rustfmt.toml") || has(root, ".rustfmt.toml")) scan.commands.push("`cargo fmt`");
  if (!scan.kind) {
    if (deps.has("clap")) scan.kind = "cli";
    else if (deps.has("axum") || deps.has("actix-web") || deps.has("rocket")) scan.kind = "api";
    else if (doc.tables.has("lib")) scan.kind = "library";
  }
}

function scanRuby(root: string, scan: ProjectScan): void {
  const gemfile = readText(root, "Gemfile", scan.sources);
  if (gemfile === undefined) return;
  const gem = (name: string) => new RegExp(`^\\s*gem\\s+['"]${name}['"]`, "m").test(gemfile);
  scan.stack.push("Ruby");
  if (gem("rails")) {
    scan.stack.push("Rails");
    scan.kind ??= "web-app";
  }
  if (gem("rspec-rails") || gem("rspec")) {
    scan.stack.push("RSpec");
    scan.commands.push("`bundle exec rspec`");
  } else if (gem("rails") && isDir(root, "test")) scan.commands.push("`bin/rails test`");
  if (gem("rubocop")) scan.commands.push("`bundle exec rubocop`");
}

// ---------------------------------------------------------------- generic files

const MAKE_TARGETS = new Set(["dev", "run", "serve", "start", "build", "test", "lint", "fmt", "format", "check", "typecheck", "migrate", "seed", "up", "down", "install", "setup"]);

function scanMakefile(root: string, scan: ProjectScan): void {
  const text = readText(root, "Makefile", scan.sources) ?? readText(root, "makefile", scan.sources);
  if (text === undefined) return;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let added = 0;
  for (let i = 0; i < lines.length && added < 10; i++) {
    const m = /^([A-Za-z0-9][\w.\-]*)\s*:(?!=)/.exec(lines[i] as string);
    if (!m || !MAKE_TARGETS.has(m[1] as string)) continue;
    const recipe = /^\t(.+)$/.exec(lines[i + 1] ?? "")?.[1]?.trim().replace(/^@/, "");
    const shown = recipe && recipe.length <= 80 ? ` — \`${recipe.replace(/`/g, "'")}\`` : "";
    scan.commands.push(`\`make ${m[1]}\`${shown}`);
    added++;
  }
}

function scanCompose(root: string, scan: ProjectScan): void {
  for (const rel of ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"]) {
    const text = readText(root, rel, scan.sources);
    if (text === undefined) continue;
    const block = /(^|\n)services:\s*\n([\s\S]*?)(\n\S|$)/.exec(text)?.[2] ?? "";
    const indent = /^([ \t]+)\S/m.exec(block)?.[1] ?? "  ";
    const services = [...block.matchAll(new RegExp(`^${indent}([\\w.\\-]+):`, "gm"))].map((m) => m[1] as string);
    if (services.length) scan.stack.push(`Local services via Docker Compose (${rel}): ${services.join(", ")}`);
    scan.commands.push("`docker compose up -d`");
    return;
  }
}

function scanEnv(root: string, scan: ProjectScan): void {
  for (const rel of [".env.example", ".env.sample", ".env.dist", ".env.template"]) {
    if (!has(root, rel)) continue;
    scan.sources.push(rel);
    const gitignore = readText(root, ".gitignore", scan.sources) ?? "";
    const ignored = /^\/?\.env(\*|\.\*|\.local)?\s*$/m.test(gitignore);
    scan.rules.push(`Environment variables are listed in \`${rel}\`${ignored ? "; the real `.env` is git-ignored — do not commit it" : ""}.`);
    return;
  }
}

function scanClaude(root: string, scan: ProjectScan): void {
  const dir = join(root, ".claude", "commands");
  try {
    const cmds = readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => `/${f.slice(0, -3)}`)
      .sort();
    if (cmds.length) {
      scan.claude.push(`Custom slash commands (.claude/commands): ${cmds.join(", ")}`);
      scan.sources.push(".claude/commands/");
    }
  } catch {
    /* none */
  }
  const mcp = readJson(root, ".mcp.json", scan.sources);
  const servers = mcp?.mcpServers;
  if (servers && typeof servers === "object") {
    const names = Object.keys(servers).sort();
    if (names.length) scan.claude.push(`MCP servers configured in .mcp.json: ${names.join(", ")}`);
  }
}

/** Scans `dir` (default: the current directory). Reads only; never writes. */
export function scanProject(dir: string = process.cwd()): ProjectScan {
  const root = resolve(dir);
  const scan: ProjectScan = { root, name: undefined, description: undefined, kind: undefined, stack: [], commands: [], rules: [], claude: [], sources: [] };
  scanNode(root, scan);
  scanPython(root, scan);
  scanPhp(root, scan);
  scanGo(root, scan);
  scanRust(root, scan);
  scanRuby(root, scan);
  scanMakefile(root, scan);
  scanCompose(root, scan);
  scanEnv(root, scan);
  scanClaude(root, scan);
  scan.name ??= basename(root);
  scan.stack = [...new Set(scan.stack)];
  scan.commands = [...new Set(scan.commands)];
  scan.rules = [...new Set(scan.rules)];
  return scan;
}
