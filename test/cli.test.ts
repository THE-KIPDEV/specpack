import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { VERSION } from "../src/index.js";
import { startMockServer, type MockServer } from "./helpers/mock-server.js";

const CLI = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../../test/fixtures/", import.meta.url));
const KEY = "pgw_" + "c".repeat(40);

let mock: MockServer;

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string } = {}): Promise<Run> {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", XDG_CONFIG_HOME: opts.env?.XDG_CONFIG_HOME ?? mkdtempSync(join(tmpdir(), "specpack-cfg-")), ...opts.env };
  delete env.FORCE_COLOR;
  if (!opts.env?.SPECPACK_API_KEY) delete env.SPECPACK_API_KEY;
  const child = spawn(process.execPath, [CLI, ...args], { cwd: opts.cwd ?? process.cwd(), env });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  child.stdin.end(opts.stdin ?? "");
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
}

function tmp(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "specpack-cli-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

describe("CLI", () => {
  before(async () => {
    mock = await startMockServer({ keys: { [KEY]: { email: "cli@example.com", plan: "pass" } } });
  });
  after(() => mock.close());

  test("--version, --help, unknown command", async () => {
    assert.equal((await run(["--version"])).stdout.trim(), VERSION);
    const help = await run(["--help"]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /audit \[files…\]/);
    const bad = await run(["audti"]);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /Did you mean "audit"\?/);
  });

  describe("audit", () => {
    test("finds the agent files in the working directory and reports cut / offload lines", async () => {
      const dir = tmp({ "CLAUDE.md": readFileSync(join(FIXTURES, "bloated-agents.md"), "utf8"), ".cursor/rules/style.mdc": "---\nalwaysApply: true\n---\n- Never import from src/legacy/*\n" });
      const r = await run(["audit"], { cwd: dir });
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /^CLAUDE\.md {2}\d+% bloat/m);
      assert.match(r.stdout, /^\.cursor\/rules\/style\.mdc {2}0% bloat/m);
      assert.match(r.stdout, /cut {5}You're a world-class engineer/);
      assert.match(r.stdout, /role-play preamble: CLAUDE\.md is project memory/);
      assert.match(r.stdout, /claude-md-audit/);
    });

    test("--max-bloat fails the run (CI), --json and --trimmed", async () => {
      const file = join(FIXTURES, "bloated-agents.md");
      const ci = await run(["audit", file, "--max-bloat", "20"]);
      assert.equal(ci.code, 1);
      assert.match(ci.stderr, /above --max-bloat 20/);
      assert.equal((await run(["audit", join(FIXTURES, "lean-claude.md"), "--max-bloat", "20"])).code, 0);

      const json = JSON.parse((await run(["audit", file, "--json"])).stdout) as { stats: { bloat: number }; lines: unknown[]; trimmed: string };
      assert.ok(json.stats.bloat > 20);
      assert.ok(json.lines.length > 40);

      const trimmed = await run(["audit", file, "--trimmed"]);
      assert.equal(trimmed.stdout, json.trimmed);
      assert.doesNotMatch(trimmed.stdout, /world-class/);
    });

    test("stdin with '-', and a clear message when nothing is found", async () => {
      const r = await run(["audit", "-"], { stdin: "You are an expert.\n- pnpm dev on port 3001\n" });
      assert.match(r.stdout, /^stdin {2}\d+% bloat/m);
      const none = await run(["audit"], { cwd: tmp() });
      assert.equal(none.code, 1);
      assert.match(none.stderr, /No agent file here/);
    });
  });

  describe("init", () => {
    const pkg = JSON.stringify({ name: "demo", scripts: { dev: "vite --port 5174", test: "vitest" }, devDependencies: { vite: "6.0.0", vitest: "2.0.0" } });

    test("--dry-run prints without writing; default writes AGENTS.md; refuses to overwrite", async () => {
      const dir = tmp({ "package.json": pkg, "package-lock.json": "{}" });
      const dry = await run(["init", "--dry-run"], { cwd: dir });
      assert.equal(dry.code, 0);
      assert.match(dry.stdout, /── AGENTS\.md \(not written\)/);
      assert.match(dry.stdout, /`npm run dev` — `vite --port 5174` \(port 5174\)/);
      assert.equal(existsSync(join(dir, "AGENTS.md")), false);

      const w = await run(["init"], { cwd: dir });
      assert.equal(w.code, 0, w.stderr);
      assert.match(w.stdout, /Wrote AGENTS\.md \(\d+ lines, 0% bloat\)/);
      assert.match(readFileSync(join(dir, "AGENTS.md"), "utf8"), /^# AGENTS\.md — demo/);

      const again = await run(["init"], { cwd: dir });
      assert.equal(again.code, 1);
      assert.match(again.stderr, /AGENTS\.md already exists/);
      assert.equal((await run(["init", "--force"], { cwd: dir })).code, 0);
    });

    test("--format all writes the three files, CLAUDE.md imports AGENTS.md", async () => {
      const dir = tmp({ "package.json": pkg });
      const r = await run(["init", "--format", "all"], { cwd: dir });
      assert.equal(r.code, 0, r.stderr);
      assert.match(readFileSync(join(dir, "CLAUDE.md"), "utf8"), /@AGENTS\.md/);
      assert.match(readFileSync(join(dir, ".cursor/rules/project.mdc"), "utf8"), /alwaysApply: true/);
      assert.equal((await run(["init", "--format", "copilot"], { cwd: dir })).code, 2);
    });
  });

  describe("spec", () => {
    test("--answers writes spec.md and the pack; refuses before spending a spec when files exist", async () => {
      const dir = tmp({ "answers.json": JSON.stringify({ type: "saas", answers: { project_name: "Ledgerly", project_description: "Invoicing for freelancers" } }) });
      const env = { SPECPACK_API_URL: mock.url, SPECPACK_API_KEY: KEY };
      const r = await run(["spec", "--answers", "answers.json", "--out", "out"], { cwd: dir, env });
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /Ledgerly — saas spec/);
      for (const f of ["spec.md", "AGENTS.md", "CLAUDE.md", ".cursor/rules/project.mdc", ".github/copilot-instructions.md", "README.md"]) assert.ok(existsSync(join(dir, "out", f)), f);
      assert.match(readFileSync(join(dir, "out", "spec.md"), "utf8"), /^# Complete Specification: Ledgerly/);

      const before = mock.calls.filter((c) => c.path === "/api/v1/specs").length;
      const clash = await run(["spec", "--answers", "answers.json", "--out", "out"], { cwd: dir, env });
      assert.equal(clash.code, 1);
      assert.match(clash.stderr, /already exist/);
      assert.equal(mock.calls.filter((c) => c.path === "/api/v1/specs").length, before, "no spec spent");
    });

    test("--describe drafts with AI then generates; --print writes nothing", async () => {
      const dir = tmp();
      const r = await run(["spec", "--describe", "A booking app for dog groomers with deposits", "--print"], { cwd: dir, env: { SPECPACK_API_URL: mock.url, SPECPACK_API_KEY: KEY } });
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /^# Complete Specification: GroomBook/);
      assert.match(r.stderr, /Assumed Stripe for deposits/);
      assert.equal(existsSync(join(dir, "spec.md")), false);
    });

    test("402 → message, upgrade URL, exit code 2", async () => {
      const quota = await startMockServer({ specsLimit: 0 });
      try {
        const dir = tmp({ "a.json": JSON.stringify({ project_name: "X", project_description: "Y project" }) });
        const r = await run(["spec", "--answers", "a.json", "--type", "saas"], { cwd: dir, env: { SPECPACK_API_URL: quota.url } });
        assert.equal(r.code, 2);
        assert.match(r.stderr, /free specs/);
        assert.match(r.stderr, /Upgrade: https:\/\/prompt-generator-website\.com\/pricing/);
      } finally {
        await quota.close();
      }
    });

    test("no terminal and no --describe/--answers → usage error", async () => {
      const r = await run(["spec"], { cwd: tmp(), env: { SPECPACK_API_URL: mock.url } });
      assert.equal(r.code, 2);
      assert.match(r.stderr, /needs a terminal/);
    });
  });

  describe("account", () => {
    test("login verifies and saves the key (mode 600), whoami, logout", async () => {
      const cfg = mkdtempSync(join(tmpdir(), "specpack-cfg-"));
      const env = { XDG_CONFIG_HOME: cfg, SPECPACK_API_URL: mock.url };
      const bad = await run(["login", "pgw_unknownunknown"], { env });
      assert.equal(bad.code, 1);
      assert.equal(existsSync(join(cfg, "specpack", "config.json")), false);

      const ok = await run(["login", KEY], { env });
      assert.equal(ok.code, 0, ok.stderr);
      assert.match(ok.stdout, /Logged in as cli@example\.com \(pass\)/);
      const file = join(cfg, "specpack", "config.json");
      assert.equal(JSON.parse(readFileSync(file, "utf8")).apiKey, KEY);
      if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

      const who = await run(["whoami"], { env });
      assert.match(who.stdout, /cli@example\.com — pass until 2026-09-25/);
      assert.match(who.stdout, /unlimited specs/);

      assert.equal((await run(["logout"], { env })).code, 0);
      assert.equal(existsSync(file), false);
      const anon = await run(["whoami"], { env });
      assert.match(anon.stdout, /Anonymous \(counted per IP\)/);
      assert.equal((await run(["login", "not-a-key"], { env })).code, 2);
    });
  });
});
