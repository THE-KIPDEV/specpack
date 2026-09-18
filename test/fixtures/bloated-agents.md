# AGENTS.md

You're a world-class engineer. Act as a senior architect at all times.
IMPORTANT: Write clean code.
IMPORTANT: Follow the conventions.
CRITICAL: Use descriptive names.
MUST keep it simple.
ALWAYS write good tests.
NEVER push directly to main, CI deploys main to production automatically.
Please make sure to double check your work before finishing, thank you.
Please make sure to double check your work before finishing, thank you.

This project started in 2019 as an internal tool for the finance team and has grown over the years into the platform that handles the reporting needs of most departments across the company today.

## Stack
- next: 14.2.3
- postgres 16
- Redis for the job queue (BullMQ), see lib/queue.ts

## Commands
- pnpm dev (port 3001)
- pnpm test:unit — runs vitest, the e2e suite needs DATABASE_URL set to the test DB
- make seed

## Endpoints
- `GET` /api/reports
- `POST` /api/reports
- PATCH /api/reports/:id

## Deployment guide
Build the image, push it, then run the migration job.
### Rollback
```bash
kubectl rollout undo deployment/web
```

## Schema
CREATE TABLE reports (
  id uuid primary key,
  owner_id integer not null
);

## Example handler
```ts
import { db } from "@/lib/db";
export async function GET(req: Request) {
  const url = new URL(req.url);
  const page = Number(url.searchParams.get("page") ?? 1);
  const rows = await db.report.findMany({
    skip: (page - 1) * 20,
    take: 20,
    orderBy: { createdAt: "desc" },
  });
  const total = rows.length;
  return Response.json({ rows, total });
}
// end of example
```

## Rules
- Do not import from src/legacy/* — scheduled for deletion.
- Money is stored in cents as integers.
- Feature flags live in config/flags.json.
