import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { SpecpackClient } from "../../client.js";
import { existingFiles, specFiles, writeFiles } from "../../files.js";
import { runQuestionnaire } from "../../questionnaire.js";
import { PROJECT_TYPE_IDS, type Answers, type Spec, type Usage } from "../../types.js";
import { parseArgs, UsageError } from "../args.js";
import { GLOBAL_FLAGS, type CliContext } from "../context.js";
import { COMMAND_HELP } from "../help.js";
import type { Ui } from "../ui.js";

const FLAGS = {
  ...GLOBAL_FLAGS,
  describe: { type: "string", short: "d" },
  type: { type: "string", short: "t" },
  answers: { type: "string" },
  out: { type: "string", short: "o" },
  force: { type: "boolean" },
  print: { type: "boolean" },
  json: { type: "boolean" },
} as const;

/** What POST /specs returns (API-V1.md), used to refuse overwrites before spending a spec. */
export const PACK_FILES = [
  "spec.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".cursor/rules/project.mdc",
  ".cursorrules",
  ".windsurfrules",
  ".github/copilot-instructions.md",
  "README.md",
];

export function usageLine(u: Usage | undefined): string {
  if (!u) return "";
  const specs = u.specs_limit === null ? "unlimited specs" : `${Math.max(0, u.specs_limit - u.specs_used)} of ${u.specs_limit} free specs left`;
  const ai = u.ai_limit === null ? "" : `, ${Math.max(0, u.ai_limit - u.ai_used)} of ${u.ai_limit} AI drafts left`;
  return `Plan: ${u.plan} — ${specs}${ai}.`;
}

function checkType(type: string | undefined): string | undefined {
  if (type === undefined) return undefined;
  if (!(PROJECT_TYPE_IDS as readonly string[]).includes(type)) throw new UsageError(`Unknown --type "${type}". Use ${PROJECT_TYPE_IDS.join(", ")}.`);
  return type;
}

function readAnswersFile(path: string, typeFlag: string | undefined): { type: string; answers: Answers } {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new UsageError(`Cannot read ${path} as JSON: ${(err as Error).message}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new UsageError(`${path} must hold a JSON object.`);
  const obj = data as Record<string, unknown>;
  const wrapped = obj.answers && typeof obj.answers === "object" && !Array.isArray(obj.answers);
  const answers = (wrapped ? obj.answers : obj) as Answers;
  const type = checkType(typeFlag ?? (typeof obj.type === "string" && wrapped ? obj.type : undefined));
  if (!type) throw new UsageError(`No project type: pass --type or put "type" next to "answers" in ${path}.`);
  return { type, answers };
}

async function interactive(ctx: CliContext, client: SpecpackClient, typeFlag: string | undefined): Promise<{ type: string; answers: Answers }> {
  const { ui } = ctx;
  if (!ctx.stdin.isTTY) throw new UsageError('Pass --describe "…" or --answers <file> (the questionnaire needs a terminal).');
  const rl = createInterface({ input: ctx.stdin, output: process.stdout });
  try {
    let type = typeFlag;
    if (!type) {
      const types = await client.types();
      ui.out(ui.c.bold("What are you building?"));
      types.forEach((t, i) => ui.out(`  ${String(i + 1).padStart(2)}. ${t.label} ${ui.c.dim(`— ${t.description}`)}`));
      while (!type) {
        const pick = (await rl.question("> number: ")).trim();
        type = types[Number(pick) - 1]?.id ?? types.find((t) => t.id === pick)?.id;
      }
    }
    const { questions } = await client.questions(type);
    ui.out(ui.c.dim(`${questions.length} questions at most; Enter skips the optional ones. Ctrl+C to quit.`));
    const answers = await runQuestionnaire(
      questions,
      async (prompt) => {
        ui.out("");
        const lines = prompt.split("\n");
        const last = lines.pop() ?? "> ";
        for (const l of lines) ui.out(l);
        return rl.question(ui.c.dim(last) + " ");
      },
      (m) => ui.out(ui.c.yellow(m)),
    );
    return { type, answers };
  } finally {
    rl.close();
  }
}

function report(ui: Ui, spec: Spec, written: string[], outDir: string): void {
  const { c, sym } = ui;
  const kb = (Buffer.byteLength(spec.spec) / 1024).toFixed(1);
  ui.out(`${c.green(sym.ok)} ${c.bold(spec.project_name)} — ${spec.type} spec, ${kb} KB, written to ${outDir}`);
  for (const rel of written) ui.out(`  ${rel}`);
  if (spec.url) ui.out(c.dim(`  Online: ${spec.url}`));
  const u = usageLine(spec.usage);
  if (u) ui.out(c.dim(`  ${u}`));
  ui.out("");
  ui.out(`Next: open your agent in ${outDir} and ask it to build from spec.md, one section at a time.`);
}

export async function specCommand(argv: string[], ctx: CliContext): Promise<number> {
  const { flags, positionals } = parseArgs(argv, FLAGS);
  const { ui } = ctx;
  if (flags.help) {
    ui.out(COMMAND_HELP.spec);
    return 0;
  }
  if (positionals.length) throw new UsageError(`Unexpected argument "${positionals[0]}". Quote the description: --describe "…"`);
  if (flags.describe !== undefined && flags.answers !== undefined) throw new UsageError("Use --describe or --answers, not both.");
  const typeFlag = checkType(flags.type);
  const settings = ctx.settings(flags);
  const client = new SpecpackClient({ apiKey: settings.apiKey ?? null, baseUrl: settings.baseUrl });
  const outDir = resolve(ctx.cwd, flags.out ?? ".");
  const writing = !flags.print && !flags.json;

  // Refuse before spending a spec, not after.
  if (writing && !flags.force) {
    const clash = existingFiles(outDir, Object.fromEntries(PACK_FILES.map((f) => [f, ""])));
    if (clash.length) {
      ui.err(ui.ce.red(`${ui.sym.fail} ${clash.join(", ")} already exist${clash.length > 1 ? "" : "s"} in ${outDir}.`));
      ui.err(ui.ce.dim("  Write elsewhere with --out ./spec, or overwrite with --force."));
      return 1;
    }
  }

  let type: string;
  let answers: Answers;
  if (flags.answers !== undefined) {
    ({ type, answers } = readAnswersFile(resolve(ctx.cwd, flags.answers), typeFlag));
  } else if (flags.describe !== undefined) {
    const description = flags.describe.trim();
    if (description.length < 10) throw new UsageError("Describe the project in at least a sentence (10 characters).");
    ui.err(ui.ce.dim("Drafting the answers with AI (10–40 s)…"));
    const draft = await client.draft(description, typeFlag);
    type = draft.type;
    answers = draft.answers;
    if (draft.assumptions.length) {
      ui.err(ui.ce.bold("Assumptions to check:"));
      for (const a of draft.assumptions) ui.err(`  - ${a}`);
    }
  } else {
    ({ type, answers } = await interactive(ctx, client, typeFlag));
  }

  const spec = await client.createSpec(type, answers);
  if (flags.json) {
    ui.out(JSON.stringify(spec, null, 2));
    return 0;
  }
  if (flags.print) {
    ui.raw(spec.spec.endsWith("\n") ? spec.spec : spec.spec + "\n");
    return 0;
  }
  const written = writeFiles(outDir, specFiles(spec), { force: Boolean(flags.force) });
  report(ui, spec, written, flags.out ?? ".");
  return 0;
}
