import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { SpecpackClient, SpecpackError } from "../src/index.js";
import { isVisible, parseAnswer, runQuestionnaire } from "../src/questionnaire.js";
import { QUESTIONS, startMockServer, UPGRADE_URL, type MockServer } from "./helpers/mock-server.js";

const KEY = "pgw_" + "a".repeat(40);
let mock: MockServer;

describe("SpecpackClient", () => {
  before(async () => {
    mock = await startMockServer({ keys: { [KEY]: { email: "dev@example.com", plan: "pro" } } });
  });
  after(() => mock.close());

  test("types, questions, spec, me — anonymous", async () => {
    const client = new SpecpackClient({ baseUrl: mock.url, apiKey: null });
    assert.deepEqual((await client.types()).map((t) => t.id), ["saas", "landing"]);
    const q = await client.questions("saas");
    assert.equal(q.questions.length, QUESTIONS.length);
    const spec = await client.createSpec("saas", { project_name: "Ledgerly", project_description: "Invoicing for freelancers" });
    assert.equal(spec.project_name, "Ledgerly");
    assert.match(spec.spec, /^# Complete Specification: Ledgerly/);
    assert.ok(spec.files["AGENTS.md"]);
    assert.deepEqual(spec.usage, { plan: "free", specs_used: 1, specs_limit: 2, ai_used: 0, ai_limit: 3 });
    const me = await client.me();
    assert.equal(me.email, null);
    const last = mock.calls.at(-1)!;
    assert.equal(last.authorization, undefined);
    assert.equal(last.client, "specpack");
    assert.equal(last.path, "/api/v1/me");
  });

  test("402 quota_exceeded carries the upgrade URL", async () => {
    const client = new SpecpackClient({ baseUrl: mock.url, apiKey: null });
    // The anonymous IP already used one spec in the previous test.
    await client.createSpec("saas", { project_name: "Two", project_description: "Second spec" });
    await assert.rejects(
      client.createSpec("saas", { project_name: "Three", project_description: "Third spec" }),
      (err: unknown) => err instanceof SpecpackError && err.status === 402 && err.code === "quota_exceeded" && err.upgradeUrl === UPGRADE_URL,
    );
  });

  test("key: Bearer header, unlimited plan, listSpecs/getSpec", async () => {
    const client = new SpecpackClient({ baseUrl: `${mock.url}/api/v1/`, apiKey: KEY });
    assert.equal(client.baseUrl, mock.url, "…/api/v1 is accepted and normalized");
    const spec = await client.createSpec("landing", { project_name: "Launch", project_description: "Waitlist page" });
    assert.equal(mock.calls.at(-1)!.authorization, `Bearer ${KEY}`);
    assert.equal(spec.usage?.specs_limit, null);
    assert.deepEqual((await client.listSpecs()).map((s) => s.project_name), ["Launch"]);
    assert.equal((await client.getSpec(spec.id)).spec, spec.spec);
    const draft = await client.draft("A booking app for dog groomers", "saas");
    assert.equal(draft.answers.project_name, "GroomBook");
    assert.deepEqual(mock.calls.at(-1)!.body, { description: "A booking app for dog groomers", type: "saas" });
  });

  test("401 unknown key, 400 invalid request, 404", async () => {
    const bad = new SpecpackClient({ baseUrl: mock.url, apiKey: "pgw_wrongwrongwrong" });
    await assert.rejects(bad.me(), (e: unknown) => e instanceof SpecpackError && e.status === 401 && e.code === "unauthorized");
    const anon = new SpecpackClient({ baseUrl: mock.url, apiKey: null });
    await assert.rejects(anon.draft("short"), (e: unknown) => e instanceof SpecpackError && e.code === "invalid_request" && /10 to 4000/.test(e.message));
    await assert.rejects(anon.listSpecs(), (e: unknown) => e instanceof SpecpackError && e.status === 401);
  });

  test("network error and non-JSON answers", async () => {
    const dead = new SpecpackClient({ baseUrl: "http://127.0.0.1:9", apiKey: null, timeoutMs: 2000 });
    await assert.rejects(dead.types(), (e: unknown) => e instanceof SpecpackError && e.code === "network_error" && e.status === 0);

    const html = http.createServer((_req, res) => {
      res.writeHead(502, { "content-type": "text/html" });
      res.end("<html>Bad gateway</html>");
    });
    await new Promise<void>((r) => html.listen(0, "127.0.0.1", r));
    const port = (html.address() as AddressInfo).port;
    const client = new SpecpackClient({ baseUrl: `http://127.0.0.1:${port}`, apiKey: null });
    await assert.rejects(client.types(), (e: unknown) => e instanceof SpecpackError && e.status === 502 && e.code === "server_error");
    await new Promise<void>((r) => html.close(() => r()));
  });

  test("SPECPACK_API_KEY / SPECPACK_API_URL are read when no option is given", () => {
    const saved = { key: process.env.SPECPACK_API_KEY, url: process.env.SPECPACK_API_URL, xdg: process.env.XDG_CONFIG_HOME };
    process.env.SPECPACK_API_KEY = KEY;
    process.env.SPECPACK_API_URL = "https://example.test/api/v1";
    process.env.XDG_CONFIG_HOME = "/nonexistent-specpack";
    try {
      const c = new SpecpackClient();
      assert.equal(c.apiKey, KEY);
      assert.equal(c.baseUrl, "https://example.test");
      assert.equal(new SpecpackClient({ apiKey: null }).apiKey, undefined);
    } finally {
      for (const [k, v] of [["SPECPACK_API_KEY", saved.key], ["SPECPACK_API_URL", saved.url], ["XDG_CONFIG_HOME", saved.xdg]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("questionnaire", () => {
  const byId = (id: string) => QUESTIONS.find((q) => q.id === id)!;

  test("conditions: '1' / '0' stand for true / false", () => {
    const q = byId("saas_trial_days");
    assert.equal(isVisible(q, {}), false);
    assert.equal(isVisible(q, { saas_has_trial: false }), false);
    assert.equal(isVisible(q, { saas_has_trial: true }), true);
  });

  test("parseAnswer by type", () => {
    assert.deepEqual(parseAnswer(byId("main_goal"), "2"), { ok: true, value: "collect_leads" });
    assert.deepEqual(parseAnswer(byId("main_goal"), "sell_subscription"), { ok: true, value: "sell_subscription" });
    assert.equal(parseAnswer(byId("main_goal"), "9").ok, false);
    assert.equal(parseAnswer(byId("main_goal"), "").ok, false, "required");
    assert.deepEqual(parseAnswer(byId("features"), "1, 3,3"), { ok: true, value: ["teams", "exports"] });
    assert.deepEqual(parseAnswer(byId("features"), ""), { ok: true, value: undefined });
    assert.deepEqual(parseAnswer(byId("saas_has_trial"), "y"), { ok: true, value: true });
    assert.deepEqual(parseAnswer(byId("saas_trial_days"), "14"), { ok: true, value: 14 });
    assert.equal(parseAnswer(byId("saas_trial_days"), "two weeks").ok, false);
  });

  test("runQuestionnaire skips hidden questions and re-asks on invalid input", async () => {
    const script = ["Ledgerly", "Invoicing", "7", "1", "n", "2,1"];
    const asked: string[] = [];
    const answers = await runQuestionnaire(QUESTIONS, async (_p, q) => {
      asked.push(q.id);
      return script.shift() ?? "";
    });
    assert.deepEqual(asked, ["project_name", "project_description", "main_goal", "main_goal", "saas_has_trial", "features"]);
    assert.deepEqual(answers, { project_name: "Ledgerly", project_description: "Invoicing", main_goal: "sell_subscription", saas_has_trial: false, features: ["api", "teams"] });
  });
});
