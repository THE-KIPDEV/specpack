import { VERSION } from "../version.js";

export const MAIN_HELP = `specpack ${VERSION} — the files your AI coding agent reads, linted and generated.

Usage: specpack <command> [options]

Offline (nothing leaves your machine):
  audit [files…]      Bloat score for CLAUDE.md / AGENTS.md / .cursorrules: the lines to cut,
                      the lines to move out of context, a trimmed copy. CI-friendly.
  init [dir]          Scan the repo and write a lean AGENTS.md (or CLAUDE.md, Cursor rule).

With prompt-generator-website.com (2 free specs, no account needed):
  spec                Turn a project description into a full build spec + agent files.
  login <key>         Save a pgw_… API key.   logout   Forget it.
  whoami              Plan and usage.

  mcp                 Run the MCP server on stdio (Claude Code, Cursor, Windsurf…).

Options:
  -h, --help          Help for a command: specpack audit --help
  -v, --version       Print the version
      --no-color      Plain output (NO_COLOR is honoured too)

Docs: https://github.com/THE-KIPDEV/specpack · https://prompt-generator-website.com`;

export const COMMAND_HELP: Record<string, string> = {
  audit: `Usage: specpack audit [files…] [options]

Scores each agent memory file: the share of its tokens that change nothing about what the agent
does. Lines are classified keep / cut / offload with the reason. Same rules as the browser tool at
https://prompt-generator-website.com/claude-md-audit. Runs offline.

Without files, audits what exists in the current directory: CLAUDE.md, AGENTS.md, .cursorrules,
.windsurfrules, .github/copilot-instructions.md, CLAUDE.local.md, .cursor/rules/*.mdc.
Use "-" to read stdin.

Options:
      --json            Machine-readable report (every line, stats, trimmed file)
      --trimmed         Print only the trimmed file (one input file)
      --all             Also list the lines kept, with the reason
      --max-bloat <pct> Exit with code 1 when a file's bloat is above <pct> (CI)

Examples:
  specpack audit
  specpack audit CLAUDE.md --trimmed > CLAUDE.trimmed.md
  specpack audit --max-bloat 30          # in CI`,

  init: `Usage: specpack init [dir] [options]

Scans the repository (package.json scripts and lockfile, framework, tsconfig, Prisma, pyproject,
requirements, composer.json, go.mod, Cargo.toml, Gemfile, Makefile, Docker Compose, .nvmrc…) and
writes a lean agent file: stack, commands, rules. Only what a file states is written — nothing is
guessed, no patch versions. Runs offline.

Options:
      --format <f>    agents (default) | claude | cursor | all
                      claude: CLAUDE.md importing AGENTS.md (@AGENTS.md) when it exists
                      cursor: .cursor/rules/project.mdc
      --dry-run       Print the files instead of writing them
      --force         Overwrite existing files

Examples:
  specpack init
  specpack init --format all --dry-run`,

  spec: `Usage: specpack spec [options]

Generates a complete build specification (stack, database schema, auth, pages, security, legal,
deployment…) plus AGENTS.md, CLAUDE.md, .cursor/rules/project.mdc, .cursorrules, .windsurfrules and
.github/copilot-instructions.md, via prompt-generator-website.com. 2 specs free without an account.

Options:
      --describe <text>   Describe the project; AI drafts the answers (uses 1 of 3 free AI drafts)
      --type <type>       saas | ecommerce | business | marketplace | blog | webapp | landing
      --answers <file>    JSON answers ({"type":…, "answers":{…}} or just the answers + --type)
      --out <dir>         Where to write the files (default: current directory)
      --force             Overwrite existing files
      --print             Print spec.md to stdout instead of writing files
      --json              Print the API response as JSON instead of writing files
      --api-key <key>     Overrides SPECPACK_API_KEY and the saved key

Without --describe or --answers, asks the questionnaire in the terminal.

Examples:
  specpack spec --describe "Booking app for dog groomers with deposits and SMS reminders"
  specpack spec --answers answers.json --out ./spec`,

  login: `Usage: specpack login <pgw_key>

Saves the key to ~/.config/specpack/config.json (mode 600). Create one at
https://prompt-generator-website.com/dashboard/account. SPECPACK_API_KEY takes precedence.`,

  logout: `Usage: specpack logout

Deletes the saved key.`,

  whoami: `Usage: specpack whoami [--json]

Plan and usage for the current key (or for your IP when anonymous).`,

  mcp: `Usage: specpack mcp

Runs the MCP server on stdio. Tools:
  audit_agent_file, draft_agent_file              (local, offline)
  list_project_types, get_questionnaire,
  generate_spec, draft_answers                    (prompt-generator-website.com)

Claude Code:  claude mcp add specpack -- npx -y specpack mcp
Cursor:       { "mcpServers": { "specpack": { "command": "npx", "args": ["-y", "specpack", "mcp"] } } }
Remote (no install): https://prompt-generator-website.com/mcp

Environment: SPECPACK_API_KEY (optional), SPECPACK_API_URL (testing).`,
};
