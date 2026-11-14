# Video Commentary Tool

Web tool that turns one video of many short stitched clips into a finished 5-column Excel of commentary, with human review at each step.

## The four steps

1. **Upload and segment**: upload the video (chunked, resumable). The server builds a proxy and detects the clip boundaries (raw mode) or numbers them with Gemini (numbered mode). Merge, split or move segment starts by hand.
2. **Describe**: Gemini describes each segment; edit any description.
3. **Comment**: Gemini writes K options (3 to 5) per segment in Vietnamese, Spanish and Portuguese, each with an anchor phrase and a 17-word limit, checked automatically; edit, pick one per segment.
4. **Export**: download the Excel (time, description, three comments). In raw mode, render a copy of the video with segment numbers burned in.

## Tech stack

Next.js 14 (App Router) and React 18, TypeScript, Tailwind and shadcn/ui, Postgres (pglite in tests), a Postgres-backed job queue with a separate worker process, ffmpeg/ffprobe, Google Gemini (`@google/genai`), exceljs, vitest.

## Quick start

See [docs/DEPLOY.md](docs/DEPLOY.md) for prerequisites, environment variables, Google OAuth, pm2 and cleanup.

### Linux / macOS

```bash
npm ci
cp .env.example .env   # edit it
set -a; . ./.env; set +a
npm run db:migrate && npm run db:seed
npm run build
pm2 start ecosystem.config.cjs   # web + worker
```

### Windows (PowerShell or CMD)

```bash
npm ci
copy .env.example .env   # edit it
npm run db:migrate
npm run db:seed
npm run build
pm2 start ecosystem.config.cjs   # web + worker
```

**Note:** On Windows, environment variables from `.env` are automatically loaded by the migration script. For development, ensure your shell has the same `.env` variables set, or modify scripts as needed.

### Development

For development: `npm run dev` and, in another shell, `npm run worker` (needs Postgres and the same environment from `.env`).

## Tests

```bash
npm test                                   # vitest on pglite, includes e2e/flow.test.ts
TEST_DATABASE_URL=postgres://... npm test  # against a real Postgres (not yet run, see DEPLOY.md)
```

## Layout

- `app/`: pages and API route handlers (`app/api/**`).
- `components/`, `hooks/`: UI and client hooks.
- `lib/`: server logic (`auth`, `gemini`, `jobs`, `steps`, `segments`, `export`, `ffmpeg`, `storage`, `config`).
- `db/`: client, migrations, seed, test helpers.
- `scripts/`: `migrate.ts`, `cleanup.ts`.
- `worker.ts`: job worker entry.
- `e2e/`: end-to-end flow test (fake Gemini, real ffmpeg).
- `assets/fonts`: font used for burned-in numbers; `docs/prompts`: default Gemini prompts.
- `docs/DEPLOY.md`: operator guide.

## Design

- Spec: [docs/superpowers/specs/2026-11-13-video-commentary-tool-design.md](docs/superpowers/specs/2026-11-13-video-commentary-tool-design.md)
- Plan: [docs/superpowers/plans/2026-11-13-video-commentary-tool.md](docs/superpowers/plans/2026-11-13-video-commentary-tool.md)
