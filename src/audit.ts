/**
 * Audit of an agent memory file (CLAUDE.md, AGENTS.md, .cursorrules…).
 *
 * Port of the browser tool at https://prompt-generator-website.com/claude-md-audit: same rules,
 * same thresholds, same bloat score. Runs offline; nothing is sent anywhere.
 *
 * Verdicts:
 *   keep    - project-specific, removing it can change what the agent does
 *   cut     - describes default behaviour or restates a file the agent can read
 *   offload - real knowledge, but situational: belongs in a file loaded on demand
 *   blank   - empty line (not counted)
 */

/** Hard ceiling for an always-loaded memory file. */
export const LINE_CEILING = 200;
/** What a trimmed memory file looks like in practice. */
export const LINE_TARGET = 60;
/** Rough English estimate, good enough for a budget. */
export const CHARS_PER_TOKEN = 4;

export type Verdict = "keep" | "cut" | "offload" | "blank";

export interface AuditLine {
  /** 1-based line number. */
  n: number;
  text: string;
  verdict: Verdict;
  /** Short rule name, e.g. "role-play preamble", "command", "unverified". Empty for blank lines. */
  rule: string;
  why: string;
}

export interface AuditStats {
  /** Non-empty lines. */
  total: number;
  keep: number;
  cut: number;
  offload: number;
  blank: number;
  /** Estimated tokens of the whole file (≈ 4 characters per token, +1 per line). */
  tokens: number;
  keptTokens: number;
  cutTokens: number;
  offloadTokens: number;
  /** All lines, blank included. */
  lines: number;
  /** Share of tokens classified cut or offload, 0–100. */
  bloat: number;
}

export interface AuditResult {
  lines: AuditLine[];
  stats: AuditStats;
  /** The file with cut and offload lines removed (keep-only, original order). */
  trimmed: string;
  /** One-sentence verdict, the same the website shows. */
  summary: string;
}

const RE = {
  heading: /^\s{0,3}#{1,6}\s+\S/,
  fence: /^\s*(```|~~~)/,
  bullet: /^\s*([-*+]|\d+[.)])\s+/,
  command: /(^|\s)(npm|pnpm|yarn|bun|npx|make|composer|php|python|pip|pytest|go|cargo|docker|docker-compose|rails|bundle|artisan|prisma|psql|mysql|git|vitest|jest|eslint|ruff|mypy|tsc)\s+[a-z]/i,
  path: /(^|\s|`|\()(\.?\/[\w.\-]+\/[\w.\-\/*]+|[\w.\-]+\/[\w.\-]+\.\w{1,5}|@[\w.\-\/]+\.md)/,
  envvar: /\b[A-Z][A-Z0-9]{2,}_[A-Z0-9_]{2,}\b/,
  constraint: /\b(never|don't|do not|avoid|must not|instead of|breaks|fails|will not work|is broken|gotcha|beware|only ever)\b/i,
  treeGlyph: /[├└│┌─]{1,}/,
  endpoint: /^\s*([-*+]\s*)?(`?)(GET|POST|PUT|PATCH|DELETE)\2\s+`?\//,
  sqlish: /^\s*(model\s+\w+\s*\{|CREATE TABLE|ALTER TABLE|type\s+\w+\s*@|\w+\s+(varchar|integer|bigint|boolean|timestamp|uuid|serial)\b)/i,
  rolePlay: /^\s*(#{1,6}\s*)?(you are|act as|you're|imagine you are|as an? (ai|expert|senior))\b/i,
  politeness: /\b(please|thank you|thanks|kindly|feel free to|don't hesitate)\b/i,
  genericAdvice:
    /\b(clean,? readable code|write clean code|best practices?|follow (the )?conventions?|meaningful (variable|function|names?)|self[- ]documenting|keep it simple|kiss principle|dry principle|don't repeat yourself|solid principles?|readable and maintainable|maintainable code|proper indentation|comment your code|write good tests|handle errors (properly|gracefully|correctly)|use descriptive names|be consistent|production[- ]ready|modern (javascript|typescript|code)|high[- ]quality code)\b/i,
  depVersion:
    /^\s*([-*+]\s*)?[`"']?(react|next(\.js)?|vue|nuxt|svelte|angular|typescript|tailwind(css)?|laravel|django|flask|fastapi|express|rails|prisma|drizzle|postgres(ql)?|mysql|redis|node(\.js)?|php|python)[`"']?\s*:?\s*v?\d+(\.\d+)*/i,
  situational:
    /^\s*#{1,6}\s*(how to |setup|set[- ]up|installation|getting started|onboarding|troubleshooting|migration|deploy(ment|ing)? guide|release process|api reference|database schema|schema reference|glossary|architecture overview|background|history|changelog|roadmap|faq)\b/i,
};

// Global flag on purpose: counted with match(), tested per line (the browser tool does the same).
const EMPHASIS = /\b(IMPORTANT|CRITICAL|ALWAYS|NEVER|MUST|MANDATORY|REQUIRED)\b/g;

const WHY_SITUATIONAL_LINE = "Belongs to a section that is only relevant sometimes — load it on demand instead of every session.";

function normalize(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

export function estimateTokens(str: string): number {
  return Math.ceil(str.length / CHARS_PER_TOKEN);
}

interface WorkLine {
  n: number;
  text: string;
  verdict: Verdict | "code";
  rule: string;
  why: string;
}

/** Classifies every line of a memory file. Pure and deterministic. */
export function analyze(text: string): { lines: AuditLine[]; stats: AuditStats } {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const lines: WorkLine[] = [];
  let inFence = false;
  const seen: Record<string, number> = {};
  const emphasisCount = (text.match(EMPHASIS) || []).length;
  const emphasisInflated = emphasisCount > 5;
  let situationalDepth = 0; // heading level of the situational section we are inside, 0 = none

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i] as string;
    const line: WorkLine = { n: i + 1, text: raw, verdict: "keep", rule: "", why: "" };

    if (RE.fence.test(raw) || inFence) {
      if (RE.fence.test(raw)) inFence = !inFence;
      if (situationalDepth) {
        line.verdict = "offload";
        line.rule = "situational section";
        line.why = WHY_SITUATIONAL_LINE;
      } else {
        line.verdict = "code";
      }
      lines.push(line);
      continue;
    }

    if (raw.trim() === "") {
      line.verdict = "blank";
      lines.push(line);
      continue;
    }

    let headingLevel = 0;
    if (RE.heading.test(raw)) {
      headingLevel = raw.trim().indexOf(" ");
      if (RE.situational.test(raw)) {
        situationalDepth = headingLevel;
        line.verdict = "offload";
        line.rule = "situational section";
        line.why =
          "Only a fraction of your sessions need this. Move the section to its own file and point at it with @docs/… so it loads when the task asks for it.";
        lines.push(line);
        continue;
      }
      if (situationalDepth && headingLevel <= situationalDepth) situationalDepth = 0;
    }

    if (situationalDepth) {
      line.verdict = "offload";
      line.rule = "situational section";
      line.why = WHY_SITUATIONAL_LINE;
      lines.push(line);
      continue;
    }

    const key = normalize(raw);
    const firstSeen = seen[key];
    if (key.length > 8 && firstSeen) {
      line.verdict = "cut";
      line.rule = "duplicate";
      line.why = "Same instruction as line " + firstSeen + ". Repeating it does not make it more likely to be followed.";
      lines.push(line);
      continue;
    }
    if (key.length > 8) seen[key] = i + 1;

    if (RE.rolePlay.test(raw)) {
      line.verdict = "cut";
      line.rule = "role-play preamble";
      line.why = 'CLAUDE.md is project memory, not a system prompt. "You are an expert…" costs tokens and changes nothing about the code produced.';
    } else if (RE.treeGlyph.test(raw)) {
      line.verdict = "offload";
      line.rule = "file tree";
      line.why = "The agent can run ls / glob and get the real tree. A pasted tree goes stale within a week and then actively misleads.";
    } else if (RE.endpoint.test(raw)) {
      line.verdict = "offload";
      line.rule = "endpoint list";
      line.why = "Routes live in your router file. Reference it (@app/routes.php) rather than maintaining a second copy here.";
    } else if (RE.sqlish.test(raw)) {
      line.verdict = "offload";
      line.rule = "schema dump";
      line.why = "Your schema file is the source of truth. Point at it — a copy here drifts after the first migration.";
    } else if (RE.depVersion.test(raw) && !RE.constraint.test(raw)) {
      line.verdict = "cut";
      line.rule = "restates a manifest";
      line.why =
        "package.json / composer.json / requirements.txt already state this, and the agent reads them. Keep it only if the version pin has a non-obvious reason.";
    } else if (RE.genericAdvice.test(raw)) {
      line.verdict = "cut";
      line.rule = "default behaviour";
      line.why = "Removing this line does not make the model write worse code — it already tries to do this. It only dilutes the lines that matter.";
    } else if (RE.politeness.test(raw) && !RE.command.test(raw)) {
      line.verdict = "cut";
      line.rule = "filler";
      line.why = 'Politeness and softeners ("please make sure to…") add tokens and no instruction.';
    } else if (emphasisInflated && EMPHASIS.test(raw)) {
      EMPHASIS.lastIndex = 0;
      line.verdict = "cut";
      line.rule = "emphasis inflation";
      line.why =
        "You shout " + emphasisCount + " times in this file. When everything is IMPORTANT, nothing is — keep the caps for the two rules that actually burned you.";
    } else if (raw.length > 180 && !RE.command.test(raw) && !RE.path.test(raw) && !RE.constraint.test(raw) && !/`/.test(raw)) {
      line.verdict = "cut";
      line.rule = "prose";
      line.why = raw.length + " characters of description with no path, no command and no constraint. Prose explains; it does not instruct.";
    } else if (RE.command.test(raw)) {
      line.rule = "command";
      line.why = "A command the agent would otherwise guess wrong.";
    } else if (RE.constraint.test(raw)) {
      line.rule = "constraint";
      line.why = 'A "do not" the agent has no way to infer from the code.';
    } else if (RE.path.test(raw) || RE.envvar.test(raw)) {
      line.rule = "project fact";
      line.why = "Names a real path or variable in this repo.";
    } else if (headingLevel) {
      line.rule = "structure";
      line.why = "Heading.";
    } else {
      line.rule = "unverified";
      line.why =
        "We cannot tell if this one is load-bearing. Apply the test yourself: would removing it make the agent do the wrong thing? If not, cut it.";
    }

    EMPHASIS.lastIndex = 0;
    lines.push(line);
  }

  // Long fenced blocks: real knowledge, wrong place.
  inFence = false;
  let blockStart = -1;
  let blockLen = 0;
  for (let j = 0; j < lines.length; j++) {
    const L = lines[j] as WorkLine;
    if (L.verdict !== "code") continue;
    if (RE.fence.test(L.text)) {
      if (!inFence) {
        inFence = true;
        blockStart = j;
        blockLen = 0;
      } else {
        inFence = false;
        if (blockLen > 12) {
          for (let k = blockStart; k <= j; k++) {
            const B = lines[k] as WorkLine;
            B.verdict = "offload";
            B.rule = "long code block";
            B.why = blockLen + " lines of code pasted into memory. Put it in a real file the agent can open, and keep one line here saying when to open it.";
          }
        }
      }
      continue;
    }
    if (inFence) blockLen++;
  }

  // A pasted tree usually opens with a bare root line ("src/") that no glyph rule catches.
  for (let t = 1; t < lines.length; t++) {
    const T = lines[t] as WorkLine;
    if (T.rule !== "file tree" || T.verdict !== "offload") continue;
    let prev = t - 1;
    while (prev >= 0 && (lines[prev] as WorkLine).verdict === "blank") prev--;
    if (prev < 0) continue;
    const P = lines[prev] as WorkLine;
    if (P.verdict === "offload" || RE.heading.test(P.text)) continue;
    if (/^\s*[\w.\-]+\/\s*$/.test(P.text)) {
      P.verdict = "offload";
      P.rule = "file tree";
      P.why = "Root of a pasted directory tree. The agent can run ls and get the real one — a copy goes stale after the first refactor.";
    }
  }

  for (const L of lines) {
    if (L.verdict === "code") {
      L.verdict = "keep";
      L.rule = L.rule || "code";
      L.why = L.why || "Short snippet, cheap to keep.";
    }
  }

  const stats: AuditStats = { total: 0, keep: 0, cut: 0, offload: 0, blank: 0, tokens: 0, keptTokens: 0, cutTokens: 0, offloadTokens: 0, lines: 0, bloat: 0 };
  for (const L of lines) {
    const t = estimateTokens(L.text) + 1;
    stats.tokens += t;
    if (L.verdict === "blank") {
      stats.blank++;
      continue;
    }
    stats.total++;
    if (L.verdict === "cut") {
      stats.cut++;
      stats.cutTokens += t;
    } else if (L.verdict === "offload") {
      stats.offload++;
      stats.offloadTokens += t;
    } else {
      stats.keep++;
      stats.keptTokens += t;
    }
  }
  stats.lines = lines.length;
  stats.bloat = stats.tokens ? Math.round(((stats.cutTokens + stats.offloadTokens) / stats.tokens) * 100) : 0;
  return { lines: lines as AuditLine[], stats };
}

/** Keep-only version of the file: cut and offload lines removed, headings left empty dropped. */
export function buildTrimmed(lines: readonly AuditLine[]): string {
  const out: string[] = [];
  let lastBlank = true;
  for (const L of lines) {
    if (L.verdict === "cut" || L.verdict === "offload") continue;
    if (L.verdict === "blank") {
      if (!lastBlank) {
        out.push("");
        lastBlank = true;
      }
      continue;
    }
    out.push(L.text);
    lastBlank = false;
  }
  // drop headings left with nothing under them
  const cleaned: string[] = [];
  for (let j = 0; j < out.length; j++) {
    const current = out[j] as string;
    if (RE.heading.test(current)) {
      let k = j + 1;
      while (k < out.length && (out[k] as string).trim() === "") k++;
      if (k >= out.length || RE.heading.test(out[k] as string)) continue;
    }
    cleaned.push(current);
  }
  return cleaned.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/** The verdict sentence the website shows under the score. */
export function verdictSentence(bloat: number): string {
  if (bloat >= 50) return "Over half of this file is doing nothing. It is not neutral weight — it is what your real rules are competing against.";
  if (bloat >= 25) return "There is a solid file in here, wrapped in padding. Cut the red, move the amber, keep the rest.";
  return "This one is lean. Read the amber lines anyway — situational knowledge is the thing that grows back.";
}

/** Full audit: per-line verdicts, stats, trimmed file and summary sentence. */
export function audit(text: string): AuditResult {
  const { lines, stats } = analyze(text);
  return { lines, stats, trimmed: buildTrimmed(lines), summary: verdictSentence(stats.bloat) };
}

