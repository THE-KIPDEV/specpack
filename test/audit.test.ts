import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import vm from "node:vm";
import { analyze, audit, buildTrimmed } from "../src/audit.js";

const FIXTURES = new URL("../../test/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");

interface Reference {
  analyze(text: string): { lines: { n: number; text: string; verdict: string; rule: string; why: string }[]; stats: Record<string, number> };
  buildTrimmed(lines: unknown[]): string;
  SAMPLE: string;
}

/** Loads the browser tool (public/js/audit.js on prompt-generator-website.com) as-is, with a stub DOM. */
function loadReference(): Reference {
  const context: Record<string, unknown> = { document: { addEventListener() {} } };
  vm.createContext(context);
  vm.runInContext(fixture("reference-audit.js"), context);
  return context as unknown as Reference;
}

const ref = loadReference();

function assertSameAsReference(text: string, label: string) {
  const expected = ref.analyze(text);
  const actual = analyze(text);
  assert.equal(actual.lines.length, expected.lines.length, `${label}: line count`);
  for (let i = 0; i < expected.lines.length; i++) {
    const e = expected.lines[i]!;
    const a = actual.lines[i]!;
    assert.deepEqual({ n: a.n, text: a.text, verdict: a.verdict, rule: a.rule, why: a.why }, { n: e.n, text: e.text, verdict: e.verdict, rule: e.rule, why: e.why }, `${label}: line ${e.n}`);
  }
  assert.deepEqual({ ...actual.stats }, { ...expected.stats }, `${label}: stats`);
  assert.equal(buildTrimmed(actual.lines), ref.buildTrimmed(expected.lines), `${label}: trimmed`);
}

describe("audit — parity with the browser tool", () => {
  test("the website's own sample", () => assertSameAsReference(ref.SAMPLE, "SAMPLE"));
  test("a bloated AGENTS.md (emphasis inflation, duplicates, prose, endpoints, nested situational sections, long code block)", () =>
    assertSameAsReference(fixture("bloated-agents.md"), "bloated"));
  test("a lean CLAUDE.md", () => assertSameAsReference(fixture("lean-claude.md"), "lean"));
  test("a role-play .cursorrules", () => assertSameAsReference(fixture("roleplay.cursorrules"), "cursorrules"));
  test("CRLF line endings", () => assertSameAsReference(fixture("bloated-agents.md").replace(/\n/g, "\r\n"), "crlf"));
  test("empty and whitespace-only input", () => {
    assertSameAsReference("", "empty");
    assertSameAsReference("   \n\n\t\n", "blank");
  });
  test("running twice gives the same result (global regex state is reset)", () => {
    const text = fixture("bloated-agents.md");
    assert.deepEqual(analyze(text), analyze(text));
  });
});

describe("audit — results", () => {
  test("the sample scores 59% bloat and the trimmed file keeps the commands and rules", () => {
    const r = audit(ref.SAMPLE);
    assert.equal(r.stats.bloat, 59);
    assert.match(r.summary, /^Over half/);
    assert.match(r.trimmed, /pnpm dev — starts the dev server on port 3001/);
    assert.match(r.trimmed, /Never import from src\/legacy/);
    assert.doesNotMatch(r.trimmed, /You are an expert/);
    assert.doesNotMatch(r.trimmed, /## Project structure/, "a heading left empty is dropped");
  });
  test("the lean file stays under 25%", () => {
    const r = audit(fixture("lean-claude.md"));
    assert.ok(r.stats.bloat < 25, `bloat ${r.stats.bloat}`);
    assert.match(r.summary, /^This one is lean/);
  });
  test("verdicts on the bloated file", () => {
    const { lines } = audit(fixture("bloated-agents.md"));
    const at = (needle: string) => lines.find((l) => l.text.includes(needle))!;
    assert.equal(at("world-class").rule, "role-play preamble");
    assert.equal(at("Follow the conventions").verdict, "cut");
    assert.equal(lines.filter((l) => l.rule === "duplicate").length, 1);
    assert.equal(at("started in 2019").rule, "prose");
    assert.equal(at("GET` /api/reports").rule, "endpoint list");
    assert.equal(at("kubectl rollout").rule, "situational section");
    assert.equal(at("owner_id integer").rule, "schema dump");
    assert.equal(at("orderBy").rule, "long code block");
    assert.equal(at("src/legacy").rule, "constraint");
    assert.equal(at("config/flags.json").rule, "project fact");
    assert.equal(at("NEVER push directly").rule, "emphasis inflation");
  });
});
