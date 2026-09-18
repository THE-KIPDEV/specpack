# CLAUDE.md — Ledgerly

Invoicing app for freelancers. A web application.

## Stack
- Next.js (App Router), TypeScript, Prisma + PostgreSQL, Tailwind, Stripe

## Commands
- pnpm dev — dev server on port 3001, not 3000
- pnpm test — needs a seeded DB, run pnpm db:seed first

## Project rules
These are things the agent cannot guess from the code. Follow them exactly.
- Never import from src/legacy/* — it is scheduled for deletion, the linter does not catch it.
- Money is stored in cents as integers, never floats.
- All Stripe amounts go through lib/money.ts — do not call the Stripe API with raw numbers.

<!-- Written with prompt-generator-website.com. Keep it short: this file is loaded
     into context on every session, so every line competes with the two that matter. -->
