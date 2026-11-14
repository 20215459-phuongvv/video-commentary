# Video Commentary Tool — Design

Date: 2026-11-13. Status: draft for approval.
Marked **[Claude's call]** = decided by Claude, not by the user. Everything else was said by the user.

## 1. Intent

Users take a ~10 minute video made of many short TikTok-style clips stitched together (content is highly varied). Today they number the clips by hand, paste the video into Gemini twice with two long prompts (describe each clip; then write commentary), and copy results into a spreadsheet. This tool turns that into one guided web workflow with human review at each step and an Excel file at the end.

Success: a user goes from one video to a finished 5-column Excel with far less copy/paste, and can correct Gemini's output where it is wrong.

## 2. Goals / Non-goals / Anti-goals

Goals
- One web app, Next.js, **UI pattern identical to the `ada` app** (`/home/phuongvv3/ada/apps/web`): same sidebar layout (collapsible, `w-56`/`w-16`), shadcn `base-nova` style, Tailwind, Geist font, lucide icons, same tokens in `globals.css`. Only menu items, titles and page content differ.
- Workflow: numbered video → Gemini describes each segment → user edits descriptions (video jumps to the segment being edited) → Gemini generates 3 comment options per segment → user picks one per segment → Excel export.
- Raw-video path: user uploads an un-numbered video; tool suggests segment cut points and numbers, user corrects them, and tool produces a **new video with the numbers burned onto the frames**.
- `MODE=test|production` in `.env`. `test`: no login. `production`: Google login with an approved-email list.
- Admin tab: manage multiple Gemini API keys (rotation), usage, activity logs.

Non-goals
- No video editing beyond cutting-point suggestions and burning in numbers.
- No multi-video batch projects (one video per project). No real-time collaboration.
- No mobile layout work beyond what ada already gives.

Anti-goals (failure even if it "works")
- Commentary that violates the user's rules (see §5): missing anchor, missing subject, over 17 words, same idea repeated across segments.
- Descriptions that mention things not in the video.
- Losing user edits when a later step is re-run.

## 3. Users and access

- `MODE=test`: no login; the app acts as a fixed user with admin rights **[Claude's call]** so all tabs can be tested.
- `MODE=production`: Google sign-in. Only emails in an approved list (stored in Postgres, managed in the Admin tab) may enter. First admin: `deadlinerunnerr@gmail.com` (seeded). Roles: `admin`, `user` **[Claude's call]**.
- Mode switch must not need code changes: auth is behind one interface with a "test" and a "google" implementation.

## 4. Workflow in detail

Steps shown as a stepper: ① Upload & number → ② Describe → ③ Comment → ④ Export.

① Upload & number
- Single video, typical 10 min, 500 MB–1 GB. Chunked/resumable upload to server storage **[Claude's call]**.
- Two entry modes: (a) "already numbered" — numbers are already printed on the frames; Gemini reads the on-screen numbers and proposes time ranges, user confirms/edits **[Claude's call]**; (b) "raw" — tool proposes cut points and numbers, user edits (add/remove/move a boundary, renumber).
- Numbering format in existing numbered videos (told by user): the number is printed at the **bottom-right** corner and shows only for the **first few seconds** of each segment. So Gemini/ffmpeg must find a segment start by spotting that number appearing, and the number is absent for the rest of the segment.
- Raw cut-point suggestion uses ffmpeg scene-change detection **[Claude's call]** because the video is hard-cut clips. Gemini only describes; it does not decide cuts.
- Raw videos are often over-split: one "real" segment can contain several sub-clips, so the tool will propose more cut points than the user wants. The editor therefore needs, as first-class features (told by user):
  - **Merge**: merge a segment with its neighbour into one segment; all following segments are renumbered automatically.
  - **Adjust start time**: user can move any segment's start time (e.g. tool cut at 0:30, user moves it to 0:28). The previous segment's end follows automatically, and the video seeks to the new start so the user can check it.
  - Also add a boundary (split) and delete a boundary (= merge), renumbering after every change.
- Raw path ends with ffmpeg rendering a new video with each segment's number burned in; user can download it. To match the user's existing format, the burn-in goes at the **bottom-right** and shows for the **first few seconds** of each segment (default 3 s, configurable) **[Claude's call on the 3 s default; position and "first seconds only" are the user's format]**. Style: large, high contrast **[Claude's call]**. The render happens after the user finishes merging/adjusting, not before.
- A compressed proxy copy is generated for in-browser playback and for sending to Gemini **[Claude's call]**.

② Describe
- Gemini is called with the user's Prompt 1 (§5.1), with the segment count taken from the user's numbering (not hard-coded 39).
- Result is parsed into one description per segment (1–2 sentences each), shown in layout **A** (approved by user): video fixed on the left, segment list on the right. Selecting/focusing a segment seeks the video to that segment's start; a timeline strip shows all segments.
- User edits text inline. Edits are saved and never overwritten by re-running other steps. A per-segment "regenerate description" is allowed **[Claude's call]**.

③ Comment
- After user confirms descriptions, tool calls Gemini with Prompt 2 (§5.2) to produce **3 options per segment**, each with a different anchor, plus the reasoning type and anchor phrase.
- Each option has comments in Vietnamese, Latin-American Spanish, Brazilian Portuguese.
- Automatic checks per option and language: ≤17 words; anchor phrase appears in the sentence. Explicit-subject rule is checked only by Gemini self-report **[Claude's call]**. Failing options are flagged in UI; tool may auto-regenerate that segment once **[Claude's call]**.
- User picks one option per segment, may edit the text, or regenerate a segment.
- Anti-repetition across segments (the original prompt relies on session memory, but the API is stateless): process segments in ordered batches and send previously generated comments, anchors and reasoning types as context **[Claude's call]**. Number of options defaults to 3 (as the prompt says), admin-editable in range 3–5 since the user mentioned "3–5" **[Claude's call]**.

④ Export
- Excel (.xlsx), one row per segment, columns: `Thời gian` (segment start–end), `Mô tả`, `Bình luận (Tiếng Việt)`, `Bình luận (Tiếng Tây Ban Nha)`, `Bình luận (Tiếng Bồ Đào Nha)`. Uses the user's chosen (possibly edited) option. Only exportable when every segment has a selection.

## 5. Gemini prompts

Both prompts are supplied by the user verbatim and must be stored as editable templates (admin-editable, versioned) **[Claude's call]**; the full text goes into `docs/prompts/` once implementation starts. Summary of their contract:

5.1 Description prompt: "Summarize each numbered segment in 1–2 sentences, never describe anything not in the video, number each item so it can be copied."

5.2 Commentary prompt: per segment output = reasoning type, anchor phrase (noun phrase that must appear in the sentence), then one comment each in Vietnamese / Latin-American Spanish / Brazilian Portuguese. Hard rules: every comment has a concrete anchor, explicit subject, human tone, ≤17 words per language, swap test (comment must not fit any other video), no repeated technique/anchor type/humor mechanism across nearby segments. Per segment there must be 3 groups based on 3 different anchors.

Output is requested as structured JSON from Gemini rather than parsed from the prose template **[Claude's call]**, mapping 1:1 to the format above.

## 6. Admin tab

- API keys: add/disable/delete multiple Gemini keys, stored encrypted at rest **[Claude's call]**. Calls rotate across active keys; on quota/rate-limit/auth error, switch key and retry; show per-key status.
- Usage: token counts (input/output) per key and per user, filterable by date. Recorded per Gemini call from the API's usage metadata.
- Activity logs: who did what and when (login, upload, step runs, edits, exports, admin changes), plus errors.
- Approved-email list management (production mode).

## 7. Technical decisions

Told by user: Next.js; copy `ada` UI pattern; Postgres; multiple rotating API keys; usage by key and user in tokens; approved-email Google login; `.env` `MODE`.

Claude's calls: new standalone project at `/home/phuongvv3/video-commentary` (sibling of `ada`, not inside it); Next.js 14 + Tailwind 3 + shadcn to match ada's versions; ada's Express+Oracle backend is **not** reused — Next.js route handlers/server code + Postgres instead; ffmpeg required on the server; Gemini via File API for video upload then model calls; long operations (upload processing, describe, comment) run as background jobs with progress shown in UI; model name configurable in `.env`/admin.

## 7b. More calls made after the builder check (all **[Claude's call]**)

- Prompt texts are saved verbatim in `docs/prompts/prompt-1-describe.md` (only change: "39" became the placeholder `{N}`) and `docs/prompts/prompt-2-comment.md`.
- Prompt 2 receives the video **and** the confirmed descriptions, so comments can see the footage; the user's original workflow pasted the video into the session.
- Anchor phrase is produced **per language** (3 anchors per option: vi/es/pt) and each is checked against its own sentence. Word count is by whitespace split per language.
- Stale data: if segment boundaries/numbers change after descriptions or comments exist, affected comments are marked "stale" (not deleted) and need regeneration; re-running "describe" skips segments the user has edited unless the user chooses to overwrite.
- Anti-repetition window: the 5 previous segments' comments, anchors and reasoning types are sent as context; regenerating a middle segment sends both neighbours on each side.
- UI shell is copied from `ada`, not shared as a package. Stack matches ada (Next 14.2, React 18, Tailwind 3, shadcn base-nova).
- Gemini's on-screen-number time ranges are treated as a proposal; ffmpeg scene detection snaps each boundary to the nearest detected cut within about 2 seconds, and the user can adjust boundaries by hand in the editor (see §4①). Because the number only appears for the first seconds of a segment, the segment start is taken as the moment the number appears.
- Changing a start time or merging after descriptions/comments exist marks the affected segments stale (same rule as above), with the merged segment's description needing regeneration.

## 7c. Deployment (told by user)

Runs on an internal server; ffmpeg can be installed there. So a long-running Node process and background worker next to Next.js are allowed (no serverless). Builder chooses the job runner (Postgres-backed queue is the suggested default **[Claude's call]**) and a local-disk video store with a retention/cleanup rule.

## 8. Constraints

Video up to ~1 GB; Gemini calls take long, so jobs must survive page reload; secrets only in `.env`/DB encrypted, never in the client; all user-facing UI text in Vietnamese **[Claude's call]**.

## 9. Left to the builder

- Exact Gemini model and JSON schema details.
- Postgres schema, job runner choice, storage location of videos and retention (suggest auto-delete after N days).
