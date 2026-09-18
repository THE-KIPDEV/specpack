/** Questionnaire logic shared by `specpack spec` (terminal) and anyone filling answers programmatically. */
import type { AnswerValue, Answers, Question } from "./types.js";

function asConditionValue(v: AnswerValue | undefined): string[] {
  if (v === undefined) return [];
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "boolean") return [v ? "1" : "0"];
  return [String(v)];
}

/** Whether a question applies given the answers so far (its `condition`, when any, is met). */
export function isVisible(q: Question, answers: Answers): boolean {
  if (!q.condition) return true;
  const got = asConditionValue(answers[q.condition.field]);
  return q.condition.values.some((expected) => got.includes(String(expected)));
}

export type Parsed = { ok: true; value: AnswerValue | undefined } | { ok: false; error: string };

function pickOption(q: Question, token: string): string | undefined {
  const options = q.options ?? [];
  const t = token.trim();
  if (/^\d+$/.test(t)) {
    const byIndex = options[Number(t) - 1];
    if (byIndex) return byIndex.value;
  }
  const lower = t.toLowerCase();
  return options.find((o) => o.value.toLowerCase() === lower || o.label.toLowerCase() === lower)?.value;
}

/**
 * Parses what a person typed for one question. Empty input skips an optional question.
 * Select/radio/multiselect accept option numbers (1-based) or option values.
 */
export function parseAnswer(q: Question, input: string): Parsed {
  const raw = input.trim();
  if (raw === "") return q.required ? { ok: false, error: "This one is required." } : { ok: true, value: undefined };
  switch (q.type) {
    case "text":
    case "textarea":
      return { ok: true, value: raw };
    case "number": {
      const n = Number(raw.replace(",", "."));
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: "Type a number." };
    }
    case "boolean":
      if (/^(y|yes|1|true|o|oui)$/i.test(raw)) return { ok: true, value: true };
      if (/^(n|no|0|false|non)$/i.test(raw)) return { ok: true, value: false };
      return { ok: false, error: "Answer y or n." };
    case "select":
    case "radio": {
      const v = pickOption(q, raw);
      return v === undefined ? { ok: false, error: `Pick a number between 1 and ${(q.options ?? []).length}.` } : { ok: true, value: v };
    }
    case "multiselect": {
      const values: string[] = [];
      for (const token of raw.split(/[,\s]+/).filter(Boolean)) {
        const v = pickOption(q, token);
        if (v === undefined) return { ok: false, error: `"${token}" is not one of the options.` };
        if (!values.includes(v)) values.push(v);
      }
      return { ok: true, value: values };
    }
    default:
      return { ok: true, value: raw };
  }
}

/** The prompt text shown for one question (label, options, hint). */
export function formatQuestion(q: Question): string {
  const lines = [`${q.label}${q.required ? " *" : ""}`];
  if (q.help) lines.push(`  ${q.help}`);
  if (q.options?.length) q.options.forEach((o, i) => lines.push(`  ${String(i + 1).padStart(2)}. ${o.label}`));
  const hint =
    q.type === "boolean"
      ? "y/n"
      : q.type === "multiselect"
        ? "numbers separated by commas"
        : q.type === "select" || q.type === "radio"
          ? "number"
          : q.placeholder
            ? q.placeholder
            : "";
  const skip = q.required ? "" : ", Enter to skip";
  lines.push(`> ${hint || "answer"}${skip}`);
  return lines.join("\n");
}

/**
 * Walks the questionnaire in order, skipping questions whose condition is not met.
 * `ask` shows a prompt and resolves with the typed line; it is called again on invalid input.
 */
export async function runQuestionnaire(
  questions: readonly Question[],
  ask: (prompt: string, q: Question) => Promise<string>,
  notify: (message: string) => void = () => {},
): Promise<Answers> {
  const answers: Answers = {};
  let section = "";
  for (const q of questions) {
    if (!isVisible(q, answers)) continue;
    if (q.section && q.section !== section) {
      section = q.section;
      notify(`\n— ${section} —`);
    }
    for (;;) {
      const parsed = parseAnswer(q, await ask(formatQuestion(q), q));
      if (parsed.ok) {
        if (parsed.value !== undefined) answers[q.id] = parsed.value;
        break;
      }
      notify(parsed.error);
    }
  }
  return answers;
}
