import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { audit } from "../src/audit.js";
import { expandFormat, planInit } from "../src/cli/commands/init.js";
import { renderAgentsMd, renderClaudeMd, renderCursorMdc } from "../src/init/render.js";
import { parseJsonc, parseTomlLite, scanProject } from "../src/init/scan.js";

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "specpack-init-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

const NEXT_REPO = {
  "package.json": JSON.stringify({
    name: "ledgerly",
    description: "Invoicing app for freelancers",
    private: true,
    scripts: { dev: "next dev -p 3001", build: "next build", start: "next start", test: "vitest run", lint: "next lint", "db:seed": "tsx prisma/seed.ts", postinstall: "prisma generate", "release:notes": "node scripts/notes.js" },
    dependencies: { next: "15.1.2", react: "19.0.0", "@prisma/client": "6.1.0", stripe: "17.0.0", zod: "4.1.0" },
    devDependencies: { typescript: "5.6.3", prisma: "6.1.0", vitest: "2.1.0", tailwindcss: "4.0.0" },
  }),
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "tsconfig.json": `{\n  // comments are allowed\n  "compilerOptions": { "strict": true, "paths": { "@/*": ["./src/*"] }, },\n}\n`,
  "prisma/schema.prisma": `datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n`,
  "src/app/page.tsx": "export default function Page() { return null }\n",
  ".nvmrc": "v20.11.1\n",
  ".env.example": "DATABASE_URL=\n",
  ".gitignore": "node_modules\n.env\n",
  ".claude/commands/deploy.md": "Deploy.\n",
};

describe("scanProject", () => {
  test("Next.js + pnpm + Prisma repository", () => {
    const scan = scanProject(repo(NEXT_REPO));
    assert.equal(scan.name, "ledgerly");
    assert.equal(scan.description, "Invoicing app for freelancers");
    assert.equal(scan.kind, "web-app");
    assert.deepEqual(scan.stack, ["Next.js (App Router)", "Tailwind CSS", "Zod", "Stripe", "Vitest", "TypeScript (strict)", "Prisma + PostgreSQL (schema: prisma/schema.prisma)"]);
    assert.ok(!scan.stack.includes("React"), "React is implied by Next.js");
    assert.deepEqual(scan.commands, [
      "`pnpm dev` — `next dev -p 3001` (port 3001)",
      "`pnpm build` — `next build`",
      "`pnpm start` — `next start`",
      "`pnpm test` — `vitest run`",
      "`pnpm lint` — `next lint`",
      "`pnpm db:seed` — `tsx prisma/seed.ts`",
    ]);
    assert.ok(!scan.commands.some((c) => c.includes("postinstall") || c.includes("release:notes")));
    assert.deepEqual(scan.rules, [
      "Use pnpm (pnpm-lock.yaml), not npm or yarn — another package manager ignores the lockfile.",
      "Runtime: Node 20 (.nvmrc).",
      "Environment variables are listed in `.env.example`; the real `.env` is git-ignored — do not commit it.",
    ]);
    assert.deepEqual(scan.claude, ["Custom slash commands (.claude/commands): /deploy"]);
  });

  test("no patch version reaches the output", () => {
    const out = renderAgentsMd(scanProject(repo(NEXT_REPO)));
    assert.doesNotMatch(out, /15\.1|19\.0|6\.1|5\.6|20\.11/);
    assert.doesNotMatch(out, /you are|expert/i);
  });

  test("Python / uv / FastAPI repository", () => {
    const scan = scanProject(
      repo({
        "pyproject.toml": `[project]\nname = "groombook-api"\ndescription = "Booking API for dog groomers"\nrequires-python = ">=3.12"\ndependencies = [\n  "fastapi[standard]>=0.115",\n  "sqlalchemy>=2.0",\n  'alembic',\n]\n\n[dependency-groups]\ndev = ["pytest>=8", "ruff"]\n\n[tool.ruff]\nline-length = 100\n`,
        "uv.lock": "version = 1\n",
        "alembic.ini": "[alembic]\n",
      }),
    );
    assert.equal(scan.name, "groombook-api");
    assert.equal(scan.kind, "api");
    assert.deepEqual(scan.stack, ["Python", "FastAPI", "SQLAlchemy", "Alembic", "pytest", "Ruff"]);
    assert.deepEqual(scan.commands, ["`uv run pytest`", "`uv run ruff check .`", "`uv run alembic upgrade head`"]);
    assert.deepEqual(scan.rules, ["Use uv (uv.lock): `uv sync` to install, `uv run …` to run, never a bare pip install.", "Runtime: Python >=3.12 (pyproject.toml)."]);
  });

  test("Go + Makefile + Docker Compose repository", () => {
    const scan = scanProject(
      repo({
        "go.mod": "module github.com/acme/billing-svc\n\ngo 1.23.4\n\nrequire (\n\tgithub.com/go-chi/chi/v5 v5.1.0\n\tgithub.com/jackc/pgx/v5 v5.7.1\n)\n",
        Makefile: ".PHONY: test\ntest:\n\tgo test -race ./...\n\nrun:\n\t@go run ./cmd/api\n\nhelper:\n\techo nope\n",
        "compose.yaml": "services:\n  db:\n    image: postgres:16\n  cache:\n    image: redis:7\nvolumes:\n  data: {}\n",
      }),
    );
    assert.equal(scan.name, "billing-svc");
    assert.equal(scan.kind, "api");
    assert.deepEqual(scan.stack, ["Go", "chi", "pgx", "Local services via Docker Compose (compose.yaml): db, cache"]);
    assert.deepEqual(scan.rules, ["Runtime: Go 1.23 (go.mod)."]);
    assert.ok(scan.commands.includes("`make test` — `go test -race ./...`"));
    assert.ok(scan.commands.includes("`make run` — `go run ./cmd/api`"));
    assert.ok(!scan.commands.some((c) => c.includes("helper")));
    assert.ok(scan.commands.includes("`docker compose up -d`"));
  });

  test("an empty directory gives only the skeleton, named after the folder", () => {
    const dir = repo({});
    const scan = scanProject(dir);
    assert.deepEqual([scan.stack, scan.commands, scan.rules, scan.sources], [[], [], [], []]);
    const out = renderAgentsMd(scan);
    assert.doesNotMatch(out, /## Stack|## Commands/);
    assert.match(out, /## Project rules/);
  });

  test("pnpm monorepo", () => {
    const scan = scanProject(repo({ "package.json": JSON.stringify({ name: "acme", private: true, scripts: { dev: "turbo dev" } }), "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n  - \"packages/*\"\n", "turbo.json": "{}" }));
    assert.equal(scan.kind, "monorepo");
    assert.equal(scan.stack[0], "Monorepo (Turborepo) — workspaces: `apps/*`, `packages/*`");
  });
});

describe("rendering", () => {
  const scan = scanProject(repo(NEXT_REPO));

  test("AGENTS.md is lean by the audit's own rules", () => {
    const out = renderAgentsMd(scan);
    assert.match(out, /^# AGENTS\.md — ledgerly\n\nInvoicing app for freelancers\. A web application\.\n/);
    const r = audit(out);
    assert.equal(r.stats.cut, 0, JSON.stringify(r.lines.filter((l) => l.verdict === "cut")));
    assert.equal(r.stats.offload, 0);
    assert.equal(renderAgentsMd(scan), out, "deterministic");
  });

  test("CLAUDE.md imports AGENTS.md, or stands alone", () => {
    const imported = renderClaudeMd(scan, { importAgents: true });
    assert.match(imported, /\n@AGENTS\.md\n/);
    assert.match(imported, /Custom slash commands \(\.claude\/commands\): \/deploy/);
    assert.doesNotMatch(imported, /## Stack/);
    const alone = renderClaudeMd(scan, { importAgents: false });
    assert.doesNotMatch(alone, /@AGENTS\.md/);
    assert.match(alone, /## Stack/);
    assert.equal(audit(alone).stats.cut, 0);
  });

  test("Cursor rule has an always-apply frontmatter", () => {
    const mdc = renderCursorMdc(scan);
    assert.match(mdc, /^---\ndescription: Project context for ledgerly: stack, commands and rules\nglobs:\nalwaysApply: true\n---\n/);
    assert.equal(audit(mdc).stats.cut, 0);
  });

  test("planInit: claude alone does not import a missing AGENTS.md", () => {
    const dir = repo(NEXT_REPO);
    assert.doesNotMatch(planInit(dir, ["claude"]).files["CLAUDE.md"]!, /@AGENTS\.md/);
    assert.match(planInit(dir, ["agents", "claude"]).files["CLAUDE.md"]!, /@AGENTS\.md/);
    writeFileSync(join(dir, "AGENTS.md"), "# existing\n");
    assert.match(planInit(dir, ["claude"]).files["CLAUDE.md"]!, /@AGENTS\.md/);
  });

  test("expandFormat", () => {
    assert.deepEqual(expandFormat(undefined), ["agents"]);
    assert.deepEqual(expandFormat("all"), ["agents", "claude", "cursor"]);
    assert.deepEqual(expandFormat("claude,cursor"), ["claude", "cursor"]);
    assert.throws(() => expandFormat("copilot"), /Unknown --format/);
  });
});

describe("small parsers", () => {
  test("parseJsonc keeps // inside strings", () => {
    assert.deepEqual(parseJsonc('{ "url": "https://x.dev/a", /* c */ "a": [1, 2,], }'), { url: "https://x.dev/a", a: [1, 2] });
    assert.equal(parseJsonc("{ nope"), undefined);
  });
  test("parseTomlLite reads tables, strings and multi-line arrays", () => {
    const doc = parseTomlLite(`name = "root" # comment\n[package]\nname = "x"\nkeywords = [\n  "a",\n  "b", # c\n]\n[dependencies]\nserde = { version = "1", features = ["derive"] }\n`);
    assert.equal(doc.tables.get("")?.get("name"), "root");
    assert.equal(doc.tables.get("package")?.get("name"), "x");
    assert.ok(doc.tables.get("dependencies")?.has("serde"));
    assert.match(doc.tables.get("package")?.get("keywords") ?? "", /"b"/);
  });
  test("reads the files it reports", () => {
    const dir = repo(NEXT_REPO);
    const scan = scanProject(dir);
    for (const rel of scan.sources.filter((s) => !s.endsWith("/"))) assert.ok(readFileSync(join(dir, rel)));
  });
});
