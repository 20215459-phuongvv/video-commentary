# Video Commentary Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Next.js web app (ada's UI pattern) that takes one numbered or raw video, has Gemini describe segments, generates 3 trilingual comment options per segment, and exports a 5-column Excel, with an admin tab for API keys, usage and activity logs.

**Architecture:** One Next.js 14 app (route handlers + a separate Node worker process started from the same repo) over Postgres. Long work (ffmpeg, Gemini) runs as rows in a `jobs` table polled by the worker; the UI polls job progress. Gemini calls go through one `GeminiPool` that rotates keys and records token usage. Segment editing rules (merge, split, move start, renumber) are pure functions so they can be tested without a database.

**Tech Stack:** Next.js 14.2, React 18.3, Tailwind 3.4, shadcn (`base-nova`), lucide-react, Postgres (`pg`), `@google/genai`, `exceljs`, `fluent-ffmpeg` + system ffmpeg, `zod`, `jose` (session JWT), `google-auth-library`, vitest. Package manager pnpm.

**Spec:** `docs/superpowers/specs/2026-11-13-video-commentary-tool-design.md` (prompts in `docs/prompts/`). Reference UI: `/home/phuongvv3/ada/apps/web`.

## Global Constraints

- UI pattern copied from ada: `components/Layout.tsx` sidebar (`w-56` / `w-16` collapsed, key `sidebar_collapsed`), shadcn `base-nova`, Tailwind 3, Geist Variable font, tokens from ada `app/globals.css`, lucide icons. Only menu items, titles and page content differ.
- All user-facing UI text in Vietnamese.
- `.env` `MODE=test|production`. `test`: no login, fixed admin user. `production`: Google login, only emails in `allowed_emails`; seeded admin `deadlinerunnerr@gmail.com`. Roles: `admin`, `user`.
- One video per project, up to about 1 GB; chunked upload.
- Steps: ① Upload & number → ② Describe → ③ Comment → ④ Export. Editor layout A: video fixed left, segment list right, focusing a segment seeks the video to its start.
- Number printed on numbered videos: bottom-right, first few seconds of each segment. Burn-in for raw videos: bottom-right, first 3 s (configurable) of each segment, after the user finishes merging and adjusting.
- Comments: default 3 options per segment (admin setting 3–5); each option has its own anchor phrase per language (vi, es-419, pt-BR); each comment at most 17 words (whitespace split) and contains its language's anchor phrase.
- Excel columns exactly: `Thời gian`, `Mô tả`, `Bình luận (Tiếng Việt)`, `Bình luận (Tiếng Tây Ban Nha)`, `Bình luận (Tiếng Bồ Đào Nha)`. Export allowed only when every segment has a selected option.
- Prompts stored verbatim in `docs/prompts/`; the only edit to prompt 1 is the `{N}` placeholder.
- Gemini API keys encrypted at rest, never sent to the client. Usage in tokens, per key and per user.
- Runs on an internal server with ffmpeg; long-running worker allowed.

## Review Focus

- Gemini returns malformed or truncated JSON, or fewer segments than asked → job fails with a visible error, partial results are not stored as complete (Task 11, 13).
- Every API key is exhausted or disabled → clear error naming the cause, no infinite retry (Task 5).
- User merges the first or last segment, or moves a start before the previous segment's start → rejected or clamped, never negative or overlapping ranges (Task 8).
- Page reload or worker restart mid-job → job resumes or is marked failed, UI never shows a spinner forever (Task 6).
- A non-approved Google email, or a removed approved email with a live session → denied (Task 3).

---

### Task 1: Project scaffold, config and ada UI shell

**Files:**
- Create: `package.json`, `tsconfig.json`, `next.config.mjs`, `tailwind.config.ts`, `postcss.config.mjs`, `components.json` (copy from ada `apps/web`), `.env.example`, `.gitignore`
- Create: `app/globals.css` (copy ada), `app/layout.tsx`, `components/ui/*` (copy only those used: button, card, input, textarea, table, tabs, dialog, alert-dialog, badge, select, separator, skeleton, sonner, spinner, checkbox, radio-group, popover), `lib/utils.ts`
- Create: `components/Layout.tsx` (adapted from ada), `lib/config.ts`
- Test: `lib/config.test.ts`

**Interfaces:**
- Produces: `getConfig(): { mode: 'test' | 'production'; databaseUrl: string; dataDir: string; keyEncryptionSecret: string; googleClientId?: string; googleClientSecret?: string; sessionSecret: string }`; `<Layout>` with menu items Dashboard `/`, Dự án `/projects`, Admin group (`/admin/keys`, `/admin/usage`, `/admin/logs`, `/admin/users`, `/admin/settings`) shown only to admins.

- [ ] **Step 1: Write failing tests in `lib/config.test.ts`:** `rejects unknown MODE` (MODE=foo throws), `unset MODE throws (no silent default)`, `production requires google client id and secret`.
- [ ] **Step 2: Run `pnpm vitest run lib/config.test.ts`; expected FAIL (module missing).**
- [ ] **Step 3: Implement `getConfig` in `lib/config.ts` with zod validation.**
- [ ] **Step 4: Scaffold the app files above; run `pnpm build`; expected success and `/` renders the ada-style sidebar with the Vietnamese menu.**
- [ ] **Step 5: Run tests (PASS), `git init`, commit `feat: scaffold app with ada ui shell`.**

### Task 2: Postgres schema and data access

**Files:**
- Create: `db/migrations/001_init.sql`, `db/client.ts`, `db/migrate.ts`
- Test: `db/migrate.test.ts` (uses `TEST_DATABASE_URL`)

**Interfaces:**
- Produces: `query<T>(sql: string, params?: unknown[]): Promise<T[]>`, `tx<T>(fn: (q: typeof query) => Promise<T>): Promise<T>`, `migrate(): Promise<void>`.
- Tables (columns that later tasks rely on): `users(id, email unique, name, role)`, `allowed_emails(email pk, role, added_by, created_at)`, `api_keys(id, label, key_ciphertext, status 'active'|'disabled'|'exhausted', last_error, cooldown_until)`, `projects(id, owner_id, title, mode 'numbered'|'raw', source_path, proxy_path, numbered_path, duration_sec, status)`, `segments(id, project_id, idx int, start_sec numeric, end_sec numeric, description, description_edited bool, stale bool)`, `comment_options(id, segment_id, option_no, reasoning, selected bool, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt, edited bool, problems text[])`, `usage_logs(id, api_key_id, user_id, project_id, model, input_tokens, output_tokens, created_at)`, `activity_logs(id, user_id, action, target, detail jsonb, created_at)`, `jobs(id, type, project_id, payload jsonb, status 'queued'|'running'|'done'|'failed', progress int, error, heartbeat_at, created_at)`, `settings(key pk, value jsonb)`, `prompt_templates(name, version, body, active)`.

- [ ] **Step 1: Write failing test `migrate creates all tables and is idempotent`** (run twice, assert each table above exists in `information_schema.tables`).
- [ ] **Step 2: Run `pnpm vitest run db/migrate.test.ts`; expected FAIL.**
- [ ] **Step 3: Implement migration SQL, `client.ts` (pg Pool), `migrate.ts` (tracks applied files in `schema_migrations`).**
- [ ] **Step 4: Run test; expected PASS. Commit `feat: postgres schema`.**

### Task 3: Auth (test mode and Google mode)

**Files:**
- Create: `lib/auth/provider.ts`, `lib/auth/test-provider.ts`, `lib/auth/google-provider.ts`, `lib/auth/session.ts`, `middleware.ts`, `app/login/page.tsx`, `app/api/auth/google/route.ts`, `app/api/auth/callback/route.ts`, `app/api/auth/logout/route.ts`, `context/AuthContext.tsx`, `db/seed.ts`
- Test: `lib/auth/auth.test.ts`

**Interfaces:**
- Consumes: `getConfig`, `query` (Tasks 1–2).
- Produces: `type SessionUser = { id: number; email: string; name: string; role: 'admin' | 'user' }`; `getCurrentUser(req: Request): Promise<SessionUser | null>` (test mode returns the fixed admin `test-admin@local`); `requireUser(req)`, `requireAdmin(req)` throw `HttpError(401|403)`; `isEmailAllowed(email: string): Promise<boolean>`.

- [ ] **Step 1: Write failing tests:** `test mode returns fixed admin without cookie`; `production returns null without cookie`; `production rejects email not in allowed_emails with 403`; `session of an email later removed from allowed_emails is rejected on next request`; `requireAdmin rejects role user`; `seed inserts deadlinerunnerr@gmail.com as admin and is idempotent`.
- [ ] **Step 2: Run `pnpm vitest run lib/auth`; expected FAIL.**
- [ ] **Step 3: Implement providers behind `AuthProvider { getUser(req) }`; session is a signed JWT cookie (`jose`) holding the email only, re-checked against `allowed_emails` each request; middleware redirects unauthenticated production requests to `/login`.**
- [ ] **Step 4: Run tests; expected PASS. Commit `feat: auth with test and google modes`.**

### Task 4: Activity log service and admin logs page

**Files:**
- Create: `lib/activity.ts`, `app/api/admin/logs/route.ts`, `app/(app)/admin/logs/page.tsx`
- Test: `lib/activity.test.ts`

**Interfaces:**
- Produces: `logActivity(user: SessionUser | null, action: string, target?: string, detail?: object): Promise<void>` (never throws; swallows and console.errors on DB failure); `GET /api/admin/logs?from=&to=&userId=&action=&page=` returns `{ rows: ActivityRow[]; total: number }`, admin only.

- [ ] **Step 1: Write failing tests:** `logActivity inserts a row`; `logActivity does not throw when the insert fails`; `logs endpoint rejects non-admin`; `logs endpoint filters by action and date range`.
- [ ] **Step 2: Run tests; expected FAIL.**
- [ ] **Step 3: Implement service, route and a table page using ada's table and pagination styling.**
- [ ] **Step 4: Tests PASS. Commit `feat: activity logs`.**
- [ ] **Step 5: Call `logActivity` for login, logout and admin changes in the Task 3 and Task 5 handlers (this task owns the helper; add the calls there when those handlers exist).**

### Task 5: Gemini key pool, usage recording, admin keys and usage pages

**Files:**
- Create: `lib/gemini/crypto.ts`, `lib/gemini/pool.ts`, `lib/gemini/client.ts`, `app/api/admin/keys/route.ts`, `app/api/admin/keys/[id]/route.ts`, `app/api/admin/usage/route.ts`, `app/(app)/admin/keys/page.tsx`, `app/(app)/admin/usage/page.tsx`
- Test: `lib/gemini/crypto.test.ts`, `lib/gemini/pool.test.ts`

**Interfaces:**
- Produces: `encryptKey(plain: string): string`, `decryptKey(cipher: string): string` (AES-256-GCM with `KEY_ENCRYPTION_SECRET`); `class GeminiPool { generate(req: GenerateRequest, ctx: { userId: number; projectId?: number }): Promise<{ text: string; inputTokens: number; outputTokens: number; apiKeyId: number }> }` where `GenerateRequest = { model: string; parts: Part[]; responseSchema?: object; systemInstruction?: string }`; `uploadVideo(path: string, ctx): Promise<{ fileUri: string; mimeType: string; apiKeyId: number }>` (Gemini File API is key-scoped, so later calls with that file reuse the same key).
- Behavior: choose next `active` key whose `cooldown_until` is null or past, least recently used first; on 429 set `cooldown_until` (60 s default) and retry on another key; on 401/403 set `status='disabled'` with `last_error`; on exhaustion of all keys throw `NoKeyAvailableError` naming how many are disabled vs cooling down. Every successful call inserts a `usage_logs` row from the response's usage metadata. A File-API file is re-uploaded to another key if its owning key fails.

- [ ] **Step 1: Write failing tests with a fake Gemini transport injected into the pool:** `encrypt/decrypt round trips and ciphertext differs per call`; `rotates across keys`; `429 puts key in cooldown and retries on next key`; `401 disables the key`; `all keys disabled throws NoKeyAvailableError with counts`; `records usage_logs with input and output tokens per key and user`; `list endpoint never returns plaintext key (only label, status, last4)`.
- [ ] **Step 2: Run tests; expected FAIL.**
- [ ] **Step 3: Implement pool, client and routes.**
- [ ] **Step 4: Tests PASS.**
- [ ] **Step 5: Admin pages: keys (add, disable, enable, delete, status and last error shown), usage (table and totals by key and by user, date filter). Commit `feat: gemini key pool and usage`.**

### Task 6: Postgres-backed job queue and worker

**Files:**
- Create: `lib/jobs/queue.ts`, `lib/jobs/worker.ts`, `worker.ts` (entry), `app/api/jobs/[id]/route.ts`, `hooks/useJob.ts`
- Test: `lib/jobs/queue.test.ts`

**Interfaces:**
- Produces: `enqueue(type: JobType, projectId: number, payload: object): Promise<number>`; `registerHandler(type: JobType, fn: (job: Job, setProgress: (pct: number) => Promise<void>) => Promise<void>)`; `JobType = 'proxy' | 'detect_cuts' | 'burn_in' | 'describe' | 'comment'`; `GET /api/jobs/:id` returns `{ status, progress, error }`; `useJob(id): { status, progress, error }` polls every 2 s.
- Behavior: claim with `FOR UPDATE SKIP LOCKED`; worker updates `heartbeat_at` every 10 s; on startup, jobs `running` with heartbeat older than 60 s are set to `failed` with error `worker restarted`.

- [ ] **Step 1: Write failing tests:** `claims each queued job exactly once with two concurrent workers`; `handler throwing marks job failed with the message`; `stale running job is failed on worker startup`; `progress is persisted`.
- [ ] **Step 2: Run FAIL.**
- [ ] **Step 3: Implement queue, worker loop and route.**
- [ ] **Step 4: Run PASS. Step 5: Commit `feat: job queue`.**

### Task 7: Chunked upload, storage and proxy generation

**Files:**
- Create: `lib/storage.ts`, `lib/ffmpeg/proxy.ts`, `app/api/projects/route.ts`, `app/api/projects/[id]/upload/route.ts`, `app/api/projects/[id]/video/route.ts`, `app/(app)/projects/new/page.tsx`
- Test: `lib/storage.test.ts`, `lib/ffmpeg/proxy.test.ts`

**Interfaces:**
- Consumes: `enqueue`, `registerHandler` (Task 6).
- Produces: `POST /api/projects {title, mode}` → `{ id }`; `PUT /api/projects/:id/upload?index=&total=` accepts a binary chunk; when all chunks arrive the file is assembled and a `proxy` job is enqueued; `GET /api/projects/:id/video?kind=proxy|source|numbered` streams with HTTP Range support; `makeProxy(src: string, dest: string): Promise<{ durationSec: number }>` (h264 720p, `+faststart`); `assertOwnerOrAdmin(user, projectId)`.

- [ ] **Step 1: Write failing tests:** `assembles chunks in order and verifies total size`; `rejects an out-of-range chunk index`; `re-sending a chunk is idempotent so a resumed upload works`; `Range request returns 206 with the right bytes`; `other users cannot read a project's video`; `makeProxy returns duration within 0.5 s on a 3 s fixture`.
- [ ] **Step 2: Run FAIL.**
- [ ] **Step 3: Implement storage under `DATA_DIR/<projectId>/`, routes and `makeProxy`.**
- [ ] **Step 4: PASS. Step 5: Upload page with progress bar and resume. Commit `feat: chunked upload and proxy`.**

### Task 8: Segment editing rules (pure functions) and API

**Files:**
- Create: `lib/segments/rules.ts`, `app/api/projects/[id]/segments/route.ts`
- Test: `lib/segments/rules.test.ts`

**Interfaces:**
- Produces, all pure, taking and returning `Seg[]` where `Seg = { idx: number; startSec: number; endSec: number; description: string; descriptionEdited: boolean; stale: boolean }`:
  - `fromBoundaries(starts: number[], durationSec: number): Seg[]`
  - `mergeWithNext(segs: Seg[], idx: number): Seg[]` — merged segment keeps first start, last end, `description` cleared, `stale=true`; later segments renumbered.
  - `split(segs: Seg[], idx: number, atSec: number): Seg[]`
  - `setStart(segs: Seg[], idx: number, newStartSec: number, durationSec: number): Seg[]` — previous segment's end follows; throws `RangeError` if new start is not strictly between previous start and own end.
  - `renumber(segs: Seg[]): Seg[]` — contiguous idx from 1, ranges contiguous.
- API: `PUT /api/projects/:id/segments` takes `{ op: 'merge'|'split'|'setStart'|'replaceAll', ... }`, applies the rule in a transaction, marks comment options of changed segments stale, logs activity.

- [ ] **Step 1: Write failing tests:** `merge of 2 and 3 renumbers 4→3`; `merge of the last segment is rejected`; `merge clears description and marks stale`; `setStart 30→28 extends segment and shortens previous end to 28`; `setStart before previous start throws RangeError`; `setStart equal to end throws`; `split creates two segments covering the original range`; `ranges stay contiguous and non-overlapping after any sequence (property test with fast-check, 200 random ops)`; `first segment start is always 0`.
- [ ] **Step 2: Run FAIL. Step 3: Implement rules and route. Step 4: PASS. Step 5: Commit `feat: segment editing rules`.**

### Task 9: Cut detection and numbered-video range proposal

**Files:**
- Create: `lib/ffmpeg/scenes.ts`, `lib/segments/propose.ts`, `lib/jobs/handlers/detectCuts.ts`
- Test: `lib/ffmpeg/scenes.test.ts`, `lib/segments/propose.test.ts`

**Interfaces:**
- Consumes: `fromBoundaries` (Task 8), `GeminiPool` (Task 5), job queue (Task 6).
- Produces: `detectScenes(path: string, threshold?: number): Promise<number[]>` (cut times in seconds from ffmpeg `select='gt(scene,T)'`, default threshold 0.3, configurable in settings); `snapToCuts(guess: number[], cuts: number[], windowSec = 2): number[]` (each guess moves to the nearest cut within the window, otherwise stays); `proposeNumberedStarts(videoFileUri, ctx): Promise<number[]>` (Gemini is asked, with structured output, for the time each bottom-right number first appears; result validated as strictly increasing numbers `1..n` with times inside the video).
- Handler `detect_cuts`: raw mode → `fromBoundaries(detectScenes(...))`; numbered mode → `snapToCuts(proposeNumberedStarts(...), detectScenes(...))`; stores segments.

- [ ] **Step 1: Write failing tests:** `detectScenes finds the 2 cuts in a generated 3-clip fixture within 0.3 s`; `snapToCuts moves 29.2 to 28.9 when a cut exists at 28.9`; `snapToCuts leaves a guess with no cut within 2 s`; `proposeNumberedStarts rejects non-monotonic numbers from Gemini`; `numbered mode keeps Gemini's numbering when cuts outnumber Gemini's numbers`.
- [ ] **Step 2: Run FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit `feat: cut detection and range proposal`.**

### Task 10: Burn-in render of numbers (raw mode)

**Files:**
- Create: `lib/ffmpeg/burnIn.ts`, `lib/jobs/handlers/burnIn.ts`, `app/api/projects/[id]/render/route.ts`
- Test: `lib/ffmpeg/burnIn.test.ts`

**Interfaces:**
- Produces: `buildBurnInFilter(segs: Pick<Seg,'idx'|'startSec'|'endSec'>[], showSec: number): string` — one `drawtext` per segment, bottom-right, large white text with dark box, `enable='between(t,start,min(start+showSec,end))'`; `renderNumbered(src: string, dest: string, segs, showSec): Promise<void>`. After success, `projects.numbered_path` is set.

- [ ] **Step 1: Write failing tests:** `filter contains one drawtext per segment with correct enable ranges`; `showSec is capped at the segment length`; `in a rendered 3-segment fixture a frame at start+1s has non-background pixels in the bottom-right region and a frame at start+showSec+1s does not`.
- [ ] **Step 2: Run FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit `feat: burn-in numbers`.**

### Task 11: Describe step

**Files:**
- Create: `lib/prompts/templates.ts`, `lib/steps/describe.ts`, `lib/jobs/handlers/describe.ts`, `app/api/projects/[id]/describe/route.ts`
- Test: `lib/steps/describe.test.ts`

**Interfaces:**
- Consumes: `GeminiPool.generate`, `uploadVideo`, segments table.
- Produces: `getPrompt(name: 'describe' | 'comment'): Promise<string>` (active `prompt_templates` row, falling back to the file in `docs/prompts/`); `renderDescribePrompt(n: number): string` replacing `{N}`; `parseDescriptions(text: string, n: number): string[]` — expects exactly `n` numbered items, throws `DescribeParseError` otherwise; `runDescribe(projectId, opts: { onlySegmentIdx?: number; overwriteEdited?: boolean })`. Gemini is asked for JSON `{descriptions: [{idx, text}]}` via `responseSchema`; the user's prompt text is still the instruction.
- Behavior: segments with `description_edited=true` are skipped unless `overwriteEdited`; saved descriptions set `stale=false`; on parse failure nothing is saved and the job fails with the Gemini response excerpt.

- [ ] **Step 1: Write failing tests:** `renders {N} with the segment count and keeps the rest of the prompt text byte-identical`; `parse accepts exactly n items`; `parse throws on missing item 3`; `edited descriptions are not overwritten on re-run`; `overwriteEdited replaces them`; `failed parse stores nothing`; `description over 2 sentences is flagged (warning only)`.
- [ ] **Step 2: Run FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit `feat: describe step`.**

### Task 12: Editor UI for steps ① and ② (layout A)

**Files:**
- Create: `app/(app)/projects/[id]/page.tsx`, `components/editor/Stepper.tsx`, `components/editor/VideoPane.tsx`, `components/editor/Timeline.tsx`, `components/editor/SegmentList.tsx`, `components/editor/SegmentRow.tsx`, `hooks/useSegments.ts`
- Test: `components/editor/SegmentList.test.tsx`

**Interfaces:**
- Consumes: segment API (Task 8), job hook (Task 6), video route (Task 7).
- Behavior: left column sticky `VideoPane` (proxy video; ref exposes `seek(sec)`); right column `SegmentList`; focusing a row's textarea or clicking a timeline block calls `seek(startSec)`; row actions: merge with next, split at current playhead, set start to current playhead, nudge ±0.1 s, regenerate description; changes that mark stale show a badge; raw mode shows a "Xuất video có số" button that enqueues the burn-in job and then offers a download. Stepper blocks step ③ until every segment has a non-empty description.

- [ ] **Step 1: Write failing component tests (jsdom, mocked video element):** `focusing segment 4 calls seek with its start`; `merge button calls the merge op and list renumbers from the response`; `set-start uses the current playhead time`; `stepper keeps step 3 disabled while a description is empty`; `stale badge shows after a merge`.
- [ ] **Step 2: Run FAIL. Step 3: Implement. Step 4: PASS.**
- [ ] **Step 5: Run the app and check the flow in a browser with a short sample video; commit `feat: editor ui steps 1-2`.**

### Task 13: Comment generation and validation

**Files:**
- Create: `lib/steps/commentSchema.ts`, `lib/steps/validateComment.ts`, `lib/steps/comment.ts`, `lib/jobs/handlers/comment.ts`, `app/api/projects/[id]/comment/route.ts`
- Test: `lib/steps/validateComment.test.ts`, `lib/steps/comment.test.ts`

**Interfaces:**
- Produces: `commentResponseSchema` (per segment: `idx`, `options[]` each with `reasoning`, `anchors: {vi, es, pt}`, `text: {vi, es, pt}`); `countWords(s: string): number` (whitespace split, trims); `validateOption(opt): { ok: boolean; problems: ('too_long_vi'|'too_long_es'|'too_long_pt'|'anchor_missing_vi'|'anchor_missing_es'|'anchor_missing_pt'|'duplicate_anchor')[] }` (anchor match is case-insensitive and accent-insensitive; the options of one segment must have different vi anchors); `runComment(projectId, opts: { onlySegmentIdx?: number }): Promise<void>`.
- Behavior: segments processed in batches of 5 in index order; each call includes the video file URI, confirmed descriptions of the batch, and a context block with the previous 5 segments' selected-or-first options (anchors, reasoning, texts); regenerating a middle segment includes 2 neighbours each side. Options count from `settings.optionCount` (default 3, allowed 3–5). Options failing validation trigger one regeneration of that segment; if still failing they are stored with `problems` flagged. Stale segments are regenerated only when asked. Existing `edited=true` options are never overwritten.

- [ ] **Step 1: Write failing tests:** `countWords counts 17 as ok and 18 as too long`; `Vietnamese anchor "anh áo vàng" found in sentence regardless of case`; `anchor missing flagged per language`; `three options with the same vi anchor flagged duplicate_anchor`; `batch 2 prompt contains anchors and reasoning from the last 5 segments of batch 1`; `option count 5 produces 5 options per segment`; `option count 2 or 6 in settings is rejected`; `a validation failure triggers exactly one retry`; `malformed JSON fails the job and stores nothing for that batch`; `fewer segments than requested fails the job`.
- [ ] **Step 2: Run FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit `feat: comment generation`.**

### Task 14: Comment review UI (step ③)

**Files:**
- Create: `components/comments/CommentPanel.tsx`, `components/comments/OptionCard.tsx`, `app/api/projects/[id]/options/[optionId]/route.ts`
- Test: `components/comments/OptionCard.test.tsx`

**Interfaces:**
- Behavior: for the focused segment (video seeks to start), show the 3–5 option cards: reasoning, per-language anchor chips, vi/es/pt texts with word counters (red above 17), validation problems, radio to select, inline edit (sets `edited=true`, re-runs `validateOption` locally), "Sinh lại đoạn này". `PUT` selects exactly one option per segment in a transaction. Progress label `đã chọn x/n`.

- [ ] **Step 1: Write failing tests:** `word counter turns red at 18 words`; `selecting an option deselects the previous one`; `editing a text re-validates and shows anchor_missing when the anchor is removed`; `regenerate button is disabled while the comment job runs`.
- [ ] **Step 2: Run FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit `feat: comment review ui`.**

### Task 15: Excel export (step ④)

**Files:**
- Create: `lib/export/excel.ts`, `app/api/projects/[id]/export/route.ts`, `components/export/ExportPanel.tsx`
- Test: `lib/export/excel.test.ts`

**Interfaces:**
- Produces: `buildWorkbook(rows: ExportRow[]): Promise<Buffer>` with `ExportRow = { startSec: number; endSec: number; description: string; vi: string; es: string; pt: string }`; time formatted `mm:ss–mm:ss`; `GET /api/projects/:id/export` returns 409 with the list of segment numbers lacking a selected option, otherwise the `.xlsx`.

- [ ] **Step 1: Write failing tests:** `header row equals the five exact column names`; `time cell for 28.0–61.5 is "00:28–01:01"`; `one row per segment in idx order`; `export returns 409 naming segments 3 and 7 when they have no selection`; `text starting with "=" is written as a string, not a formula`.
- [ ] **Step 2: Run FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit `feat: excel export`.**

### Task 16: Admin users, settings and prompt templates

**Files:**
- Create: `app/(app)/admin/users/page.tsx`, `app/(app)/admin/settings/page.tsx`, `app/api/admin/users/route.ts`, `app/api/admin/settings/route.ts`, `app/api/admin/prompts/route.ts`
- Test: `app/api/admin/admin.test.ts`

**Interfaces:**
- Behavior: manage `allowed_emails` (add, remove, role; cannot remove the last admin), settings (`optionCount` 3–5, `burnInSeconds` default 3, `sceneThreshold` default 0.3, model name), prompt templates (new version on save, activate, restore the file default). Every change calls `logActivity`.

- [ ] **Step 1: Write failing tests:** `non-admin gets 403 on every admin route`; `cannot remove the last admin`; `optionCount 6 rejected`; `saving a prompt creates version n+1 and activates it`; `each change writes an activity log row`.
- [ ] **Step 2: Run FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit `feat: admin users settings prompts`.**

### Task 17: End-to-end check and deployment notes

**Files:**
- Create: `e2e/flow.test.ts`, `docs/DEPLOY.md`, `Dockerfile` (or `ecosystem.config.cjs` for pm2), `scripts/cleanup.ts`, `README.md`

- [ ] **Step 1: Write the end-to-end test with Gemini faked at the transport:** create project (raw) → upload a 3-clip fixture → proxy and detect jobs finish → merge two segments → set start → describe → comment → select → export; assert the workbook rows and that the burned video exists.
- [ ] **Step 2: Run `pnpm vitest run e2e`; fix integration gaps until PASS.**
- [ ] **Step 3: Write `docs/DEPLOY.md`: required packages (ffmpeg, Postgres), env vars from `.env.example`, running web and worker (`pnpm start`, `pnpm worker`), disk layout under `DATA_DIR`, and `scripts/cleanup.ts` deleting project videos older than N days (to be scheduled by the server owner).**
- [ ] **Step 4: Commit `chore: e2e and deploy notes`.**

---

## Self-review notes

- Spec coverage: workflow ①–④ (Tasks 7–15), raw-mode merge/adjust/renumber/burn-in (8, 9, 10, 12), modes and auth (3), admin keys/usage/logs/users (4, 5, 16), prompts verbatim and editable (11, 13, 16), stale rules (8, 11, 13), deployment (17).
- Types used across tasks (`Seg`, `SessionUser`, `GeminiPool.generate`, `JobType`, `validateOption`) match their defining tasks.
- Video cleanup is only a script in Task 17; someone must schedule it on the server.
