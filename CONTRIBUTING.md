# Contributing

Bug reports, new detections for `init` and fixes are welcome.

## Setup

```sh
git clone https://github.com/THE-KIPDEV/specpack.git
cd specpack
npm install
npm run build   # tsc → dist/
npm test        # compiles the tests, then runs them with node:test
```

Node 18.17+ is supported; CI runs Node 18, 20 and 22. The tests never touch the network: they
run against an in-process mock of the API (`test/helpers/mock-server.ts`).

## Guidelines

- `audit` must stay identical to the browser tool: `test/audit.test.ts` runs the original
  (`test/fixtures/reference-audit.js`) side by side with the port. Change both, or neither.
- `init` only writes what a file in the repository states. A new detection comes with a test
  repository in `test/init.test.ts`, and the generated file must keep 0 lines to cut by the audit.
- Runtime dependencies stay at two (`@modelcontextprotocol/sdk`, `zod`). Argument parsing and
  colors are hand-rolled on purpose.
- `strict` TypeScript, ESM, no `any` in public types. CLI output must read well without colors.

## Pull requests

Open an issue first for anything large. Describe what changed and how you tested it;
`npm run build && npm test` must pass.
