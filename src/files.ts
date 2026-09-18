import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export class FileConflictError extends Error {
  override readonly name = "FileConflictError";
  constructor(readonly paths: string[]) {
    super(`Refusing to overwrite ${paths.join(", ")} (use --force).`);
  }
}

/** Resolves `rel` under `dir`, refusing absolute paths and anything that escapes `dir`. */
export function safeJoin(dir: string, rel: string): string {
  if (!rel || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new Error(`Unsafe file path: ${rel}`);
  const root = resolve(dir);
  const abs = resolve(root, rel);
  const back = relative(root, abs);
  if (!back || back === ".." || back.startsWith(`..${sep}`) || isAbsolute(back)) throw new Error(`Unsafe file path: ${rel}`);
  return abs;
}

/** Paths (relative) that already exist under `dir`. */
export function existingFiles(dir: string, files: Record<string, string>): string[] {
  return Object.keys(files).filter((rel) => existsSync(safeJoin(dir, rel)));
}

/**
 * Writes every file under `dir`, creating sub-directories. All-or-nothing on conflicts: when a
 * file exists and `force` is false, nothing is written and FileConflictError lists them.
 */
export function writeFiles(dir: string, files: Record<string, string>, options: { force?: boolean } = {}): string[] {
  const targets = Object.entries(files).map(([rel, content]) => ({ rel, abs: safeJoin(dir, rel), content }));
  if (!options.force) {
    const conflicts = targets.filter((t) => existsSync(t.abs)).map((t) => t.rel);
    if (conflicts.length) throw new FileConflictError(conflicts);
  }
  for (const t of targets) {
    mkdirSync(dirname(t.abs), { recursive: true });
    writeFileSync(t.abs, t.content);
  }
  return targets.map((t) => t.rel);
}

/** The files of a spec response, with spec.md guaranteed. */
export function specFiles(spec: { spec: string; files?: Record<string, string> | undefined }): Record<string, string> {
  const files: Record<string, string> = { ...(spec.files ?? {}) };
  if (!files["spec.md"]) files["spec.md"] = spec.spec;
  return files;
}

/** Agent files present in `dir`, relative paths, in a stable order. */
export function findAgentFiles(dir: string): string[] {
  const found: string[] = [];
  for (const rel of ["CLAUDE.md", "AGENTS.md", ".cursorrules", ".windsurfrules", ".github/copilot-instructions.md", "CLAUDE.local.md"]) {
    if (existsSync(resolve(dir, rel))) found.push(rel);
  }
  try {
    const rulesDir = resolve(dir, ".cursor", "rules");
    for (const f of readdirSync(rulesDir).sort()) if (f.endsWith(".mdc")) found.push(`.cursor/rules/${f}`);
  } catch {
    /* no Cursor rules */
  }
  return found;
}
