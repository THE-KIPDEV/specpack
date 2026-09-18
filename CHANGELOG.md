# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-09-18

First public release.

### Added
- `specpack audit`: bloat score for CLAUDE.md, AGENTS.md, .cursorrules, .windsurfrules,
  copilot-instructions and Cursor rules — lines to cut or offload with the reason, trimmed copy,
  `--json`, `--max-bloat` for CI. Same rules as prompt-generator-website.com/claude-md-audit.
- `specpack init`: lean AGENTS.md / CLAUDE.md / Cursor rule from the repository's manifests
  (Node, Python, PHP, Go, Rust, Ruby, Makefile, Docker Compose).
- `specpack spec`: full build spec and agent files from prompt-generator-website.com
  (`--describe`, `--answers`, or the questionnaire in the terminal).
- `specpack login` / `logout` / `whoami`.
- `specpack mcp`: stdio MCP server with 7 tools (2 local, 5 backed by the API).
- Library: `audit`, `scanProject`, `renderAgentsMd`, `SpecpackClient`, `createMcpServer` (`specpack/mcp`).
