import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp/server.js";
import { startMockServer, type MockServer } from "./helpers/mock-server.js";

const FIXTURES = fileURLToPath(new URL("../../test/fixtures/", import.meta.url));
const TOOLS = ["audit_agent_file", "draft_agent_file", "draft_answers", "generate_spec", "get_questionnaire", "get_usage", "list_project_types"];

let mock: MockServer;
let client: Client;
let cwd: string;

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = res.content.map((c) => c.text).join("\n");
  const json = /```json\n([\s\S]*?)\n```/.exec(text)?.[1];
  return { isError: Boolean(res.isError), text, data: json ? (JSON.parse(json) as Record<string, unknown>) : undefined };
}

describe("MCP server", () => {
  before(async () => {
    mock = await startMockServer({ specsLimit: 1 });
    cwd = mkdtempSync(join(tmpdir(), "specpack-mcp-"));
    writeFileSync(join(cwd, "CLAUDE.md"), readFileSync(join(FIXTURES, "bloated-agents.md"), "utf8"));
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "mcp-demo", scripts: { test: "node --test" } }));
    const server = createMcpServer({ baseUrl: mock.url, apiKey: null, cwd });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "test-agent", version: "1.0.0" });
    await client.connect(clientTransport);
  });
  after(async () => {
    await client.close();
    await mock.close();
  });

  test("exposes the 7 tools, with instructions", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), TOOLS);
    for (const t of tools) assert.ok((t.description ?? "").length > 80, `${t.name} has a real description`);
    assert.match(client.getInstructions() ?? "", /fill the answers yourself/);
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort();
    assert.deepEqual(readOnly, ["audit_agent_file", "draft_agent_file", "draft_answers", "get_questionnaire", "get_usage", "list_project_types"]);
  });

  test("audit_agent_file: working directory, content, trimmed copy", async () => {
    const res = await call("audit_agent_file");
    assert.equal(res.isError, false);
    assert.match(res.text, /^## CLAUDE\.md: \d+% bloat/);
    assert.match(res.text, /- L3 cut You're a world-class engineer/);
    assert.match(res.text, /Trimmed file/);
    const inline = await call("audit_agent_file", { content: "- pnpm dev on port 3001\n", include_trimmed: false });
    assert.match(inline.text, /## content: 0% bloat/);
    const missing = await call("audit_agent_file", { path: "NOPE.md" });
    assert.equal(missing.isError, true);
  });

  test("draft_agent_file: returns the file, writes nothing", async () => {
    const res = await call("draft_agent_file", { format: "agents" });
    assert.match(res.text, /Detected from: package\.json/);
    assert.match(res.text, /# AGENTS\.md — mcp-demo/);
    assert.match(res.text, /`npm test` — `node --test`/);
    assert.equal(existsSync(join(cwd, "AGENTS.md")), false);
  });

  test("questionnaire → generate_spec with output_dir, then quota", async () => {
    assert.match((await call("list_project_types")).text, /- saas: SaaS Application/);
    const q = await call("get_questionnaire", { type: "saas" });
    assert.match(q.text, /"id":"main_goal"/);
    const res = await call("generate_spec", { type: "saas", answers: { project_name: "Ledgerly", project_description: "Invoicing", main_goal: "sell_subscription" }, output_dir: "spec" });
    assert.equal(res.isError, false, res.text);
    assert.match(res.text, /- spec\.md/);
    assert.ok(existsSync(join(cwd, "spec", ".cursor", "rules", "project.mdc")));
    assert.match(res.text, /0\/1 free specs left/);

    assert.match((await call("get_usage")).text, /Anonymous \(counted per IP\) — free\n.*0\/1 free specs left/);

    const over = await call("generate_spec", { type: "saas", answers: { project_name: "Two", project_description: "Again" } });
    assert.equal(over.isError, true);
    assert.match(over.text, /Upgrade: https:\/\/prompt-generator-website\.com\/pricing/);
  });

  test("generate_spec `files`: only those are written, or returned inline", async () => {
    const keyed = await startMockServer({ keys: { pgw_testtesttest: { email: "a@b.c", plan: "pro" } } });
    const server = createMcpServer({ baseUrl: keyed.url, apiKey: "pgw_testtesttest", cwd });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const c = new Client({ name: "t", version: "1" });
    await c.connect(ct);
    try {
      const answers = { project_name: "Files", project_description: "Only some files" };
      const w = (await c.callTool({ name: "generate_spec", arguments: { type: "saas", answers, output_dir: "some", files: ["AGENTS.md", "nope.md"] } })) as { content: { text: string }[] };
      assert.ok(existsSync(join(cwd, "some", "spec.md")));
      assert.ok(existsSync(join(cwd, "some", "AGENTS.md")));
      assert.equal(existsSync(join(cwd, "some", "CLAUDE.md")), false);
      assert.match(w.content[0]!.text, /Not in the pack \(ignored\): nope\.md/);
      const inline = (await c.callTool({ name: "generate_spec", arguments: { type: "saas", answers, files: ["CLAUDE.md"] } })) as { content: { text: string }[] };
      assert.match(inline.content[0]!.text, /--- spec\.md ---\n# Complete Specification: Files/);
      assert.match(inline.content[0]!.text, /--- CLAUDE\.md ---\n# CLAUDE\.md\n\n@AGENTS\.md/);
      assert.equal(keyed.calls.at(-1)!.authorization, "Bearer pgw_testtesttest");
    } finally {
      await c.close();
      await keyed.close();
    }
  });

  test("draft_answers returns answers and assumptions", async () => {
    const res = await call("draft_answers", { description: "A booking app for dog groomers" });
    assert.equal(res.data?.type, "saas");
    assert.equal((res.data?.answers as Record<string, unknown>).project_name, "GroomBook");
    assert.match(res.text, /Assumptions to confirm/);
  });

  test("stdio: `specpack mcp` answers initialize and tools/list", async () => {
    const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "SPECPACK_API_KEY") env[k] = v;
    env.SPECPACK_API_URL = mock.url;
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli, "mcp"], env, cwd, stderr: "pipe" });
    const stdio = new Client({ name: "stdio-test", version: "1.0.0" });
    await stdio.connect(transport);
    assert.equal(stdio.getServerVersion()?.name, "specpack");
    assert.equal((await stdio.listTools()).tools.length, TOOLS.length);
    const res = (await stdio.callTool({ name: "list_project_types", arguments: {} })) as { content: { text: string }[] };
    assert.match(res.content[0]?.text ?? "", /landing/);
    await stdio.close();
  });
});
