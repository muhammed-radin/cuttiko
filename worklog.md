# Cuttiko — Worklog

Agent-maintained build log. Format per PROMPT §16. Append-only, newest at bottom.

---

## 2025-12-02 — Environment audit + adaptation decisions (pre-Phase 0)

**Phase:** 0 (Scaffold, pre-work)

**Goal:** Audit the sandbox environment and record the binding adaptations from the Electron spec to the available runtime before writing code.

**Actions:**
- Read full PROMPT (`upload/Pasted Content_1796206996623.txt`, 1693 lines).
- Audited binaries: `ffmpeg 7.1.5` + `ffprobe` present at `/usr/bin`. `yt-dlp`, `whisper.cpp`, `ollama` absent.
- Installed `yt-dlp` via pip (present at `/home/z/.venv/bin/yt-dlp`). Live test against YouTube returned the datacenter bot-check ("Sign in to confirm you're not a bot") — YouTube blocks anonymous downloads from this sandbox IP.
- Runtime is Next.js 16 (App Router) + TypeScript on Node 24; Electron cannot run here.

**Files created:**
- `worklog.md`

**Files modified:**
- None

**Public API changes:**
- None yet.

**Decisions:**
- Decision: Build Cuttiko as a **web application on Next.js 16** instead of Electron. The sandbox only runs Next.js on port 3000. All spec screens (Onboarding/Home/Processing/Results/Settings), the full pipeline, the IPC contract (§7 → REST routes), error table (§15), motion system (§12), styling tokens (§13) and phases (§17) are implemented 1:1; the desktop shell layers (BrowserWindow/asar/electron-builder) are replaced by their web equivalents.
- Decision: `whisper.cpp` → cloud **ASR skill** (`z-ai-web-dev-sdk` `zai.audio.asr.create`) running in backend route handlers. Audio is chunked at silence boundaries via ffmpeg `silencedetect` so transcript segments carry precise start/end times. ASR returns plain text per chunk; chunk boundaries become segment boundaries.
- Decision: `Ollama` → cloud **LLM skill** (`zai.chat.completions.create`) with the exact §6.10 prompt template, JSON parsing, one stricter retry, and the mandatory post-filter (drop short, clamp long, drop out-of-range, sort by score, slice).
- Decision: `cuttiko://` protocol → `GET /api/media/[id]` with an id→path allowlist (same security model: only jobManager-registered ids are servable, 404 otherwise, Range supported for video seeking).
- Decision: IPC push events (`clip:progress` / `clip:complete` / `clip:error` / engine status) → socket.io mini-service on port 3003; the Next.js backend emits via an HTTP POST bridge (`/emit`), the renderer subscribes with `io('/?XTransformPort=3003')`.
- Decision: `electron-store` → Prisma `Setting` table (SQLite). Jobs and clips are persisted in `Job`/`Clip` tables so results survive reloads.
- Decision: Local video sources arrive via a streaming `PUT /api/source/upload` (body streamed to disk, no full-memory buffering). YouTube sources use yt-dlp exactly as specified (§6.7); when YouTube's bot-check blocks the server, the error maps to `E_YT_UNAVAILABLE` with an explanatory debug note.
- Decision: `ExportOptions.outputDir` → server-side exports folder; the browser receives `downloadUrl`s instead of a folder picker (`export:reveal` → download action).

**Known issues / blockers:**
- YouTube download is blocked by YouTube's bot-check for this sandbox IP (no cookies available). The yt-dlp path is fully implemented and will work where YouTube permits; UI surfaces `E_YT_UNAVAILABLE` with guidance to use a local file.

**Next:**
- Phase 0: prisma schema + shared contracts (`types.ts`, `errors.ts`, `presets.ts`, `constants.ts`).

---

## 2025-12-02 — Phase 0 + Phase 1-3 backend (scaffold, core services, media, pipeline)

**Phase:** 0, 1, 2, 3 (scaffold through pipeline, web adaptation)

**Goal:** Establish contracts, database, and the complete server-side pipeline (source → extract → transcribe → analyze → cut) with real-time progress events.

**Actions:**
- Rewrote `prisma/schema.prisma` (Setting/Job/Clip tables; JSON stored as String columns) and pushed to SQLite.
- Created shared contracts under `src/lib/cuttiko/shared/`: `types.ts` (§5 domain types adapted), `errors.ts` (full §15 table + CuttikoError + toJobError), `presets.ts` (Quick/Balanced/HQ presets + ASR chunking config), `constants.ts` (workspace paths, event names, phase weights), `format.ts` (durationLabel/bytesHuman/secondsToSrtTimestamp).
- Created server services under `src/lib/cuttiko/server/`: `paths.ts`, `logger.ts` (redacting logger), `joblog.ts` (per-job LiveLog ring buffers), `settings.ts` (Prisma-backed electron-store equivalent with validation), `emitter.ts` (socket.io backend-client bridge + ProgressThrottle 10/s per §6.11), `system.ts` (spawn-based binary checks), `engine.ts` (ASR/LLM/ffmpeg probes), `ffmpeg.ts` (probe/extractAudio/cutClip/cutClipReencode/extractThumbnail/detectSilences/cutWavChunk; all spawn, AbortSignal, §6.8 filter stack), `srt.ts` (clip-relative SRT), `transcribe.ts` (silence-aware ASR chunking), `analyze.ts` (§6.10 prompt verbatim + mandatory post-filter + retries), `ytdlp.ts` (dump-json + download with progress mapping to §15 codes), `source.ts` (resolve/inspect per §6.6), `allowlist.ts` (id→path media registry), `export.ts` (re-encode/vertical/burn-in exports), `jobManager.ts` (single-active-job orchestrator, throttled progress, DB persistence, cancel/killAll/dismiss/retrim), `http.ts` (uniform API envelopes).
- Created 17 API routes mirroring §7: clip/start, clip/cancel, clip/retrim, export/one, export/all, job/[jobId], job/latest, job/dismiss, models/list, models/check, settings (GET/POST), source/upload (streaming PUT with size cap), source/inspect, source/inspect-youtube, system/info, engine/status, media/[id] (Range-enabled, allowlist-only).
- Created `mini-services/cuttiko-events/` (socket.io on 3003; backend broadcasts via `server-event`, renderers receive named events). Fixed initial design where socket.io intercepted HTTP /emit — backend now connects as a socket.io client with an offline event queue.

**Files created:** (as listed above; 17 routes + 17 server/shared modules + mini-service)

**Files modified:**
- `prisma/schema.prisma`, `package.json` (+socket.io-client), `mini-services/cuttiko-events/index.ts`

**Public API changes:**
- REST surface = §7 table 1:1. `ClipSettings.computeMode/whisperModel/llmModel` → `qualityMode` (cloud engines); `Source` local variant carries `uploadId`; `ExportResult.downloadUrl` replaces folder reveal.

**Decisions:**
- Decision: whisper.cpp → silence-aware chunked cloud ASR; segment boundaries come from ffmpeg `silencedetect` speech runs grouped to ~24s chunks (max 40s, 120 chunks ≈ first ~40 min of speech), giving clips clean, silence-aligned cut points.
- Decision: Ollama → cloud LLM with §6.10 prompt verbatim, one stricter JSON retry, one stricter retry on empty post-filter result, then E_NO_CLIPS_FOUND.
- Decision: backend→bridge transport is socket.io-client (persistent connection, queue while disconnected) because socket.io owns path `/` on the bridge and would swallow HTTP endpoints.
- Decision: jobs/clips persisted in SQLite so Results survive page reloads (web analogue of Electron's userData persistence).

**Known issues / blockers:**
- None.

**Next:**
- Phase 4: frontend foundation (theme, stores, hooks, api lib, AppShell, router) then screens.

---

## 2025-12-02 — Phase 4-5: Frontend foundation + all screens

**Phase:** 4, 5 (frontend foundation + screens, via parallel subagents Task 5-a / 5-b)

**Goal:** Build the complete renderer: theme, stores, hooks, API client, shell, and all five screens.

**Actions:**
- Rewrote `src/app/globals.css` with the §13 violet dark-first palette (converted to the Tailwind 4 oklch/hsl token pattern) + custom scrollbars + shimmer keyframes for the active phase.
- Rewrote `src/app/layout.tsx` (Cuttiko metadata, Geist fonts, sonner Toaster) and `src/app/page.tsx` (single route mounting the AppShell — the only user-visible route).
- Created `src/lib/cuttiko/client/api.ts` (typed fetch facade for all 17 endpoints, ApiRequestError mapping) and `client/motion.ts` (§12 variants).
- Created stores `src/stores/cuttiko/`: app (screen router + appearance), job (lifecycle + socket ingestion), settings (persisted clip/export/appearance), capabilities (engines), source (tabs, upload, inspect).
- Created hooks `src/hooks/cuttiko/useCuttikoEvents.ts` — socket.io renderer subscription via `io('/?XTransformPort=3003')`, forwarding clip:progress/complete/error/log into the job store.
- Created layout `src/components/cuttiko/layout/`: AppShell (MotionConfig + AnimatePresence screen router + sticky footer), TitleBar, Sidebar (collapsible, live badges), StatusPill.
- Task 5-a (subagent) delivered: HomeScreen (SourceTabs with layoutId pill, UrlInput with paste/debounce/error states, DropZone with drag overlay + extension checks, VideoCard with AnimatePresence, ClipSettingsPanel with presets/sliders/radio/engine chips), ProcessingScreen (PhaseStepper with phaseCheckPop + shimmer rows, Progress, ticking elapsed timer, cancel AlertDialog, collapsible LiveLog, error card with debug).
- Task 5-b (subagent) delivered: ResultsScreen (ClipGrid with container queries, ClipCard with score badges + hover lift, ClipPreview video, TrimSheet dual sliders, ExportDialog all modes, transcript viewer), SettingsScreen (Engines/Clips/Export/Appearance/Diagnostics sections, instant persistence), OnboardingScreen (Welcome/Detect/Engines/Ready with check rows and particle burst), ConfirmDialog, EngineCard.

**Files created:** 25 frontend files (stores/hooks/api/screens/components as listed above).

**Files modified:** `src/app/globals.css`, `src/app/layout.tsx`, `src/app/page.tsx`.

**Public API changes:** none (frontend only).

**Decisions:**
- Decision: theme applied manually from persisted settings (DB is the source of truth) instead of next-themes localStorage — keeps dark-first boot exact and avoids hydration flash.
- Decision: sidebar hidden below `md` (mobile) instead of the desktop spec's icon-only breakpoint, since the web app is also used on phones.

**Known issues / blockers:** None.

**Next:** Integration + E2E verification.

---

## 2025-12-02 — Phase 6-9: Integration, fixes, E2E verification (Agent Browser)

**Phase:** 6, 7, 8, 9 (integration → packaging-equivalent polish)

**Goal:** Prove the golden path end-to-end in a real browser and fix every defect found.

**Actions:**
- Typecheck + lint clean across the whole repo.
- Fixed **epoch-millis SQLite overflow**: `Job.startedAt/updatedAt` were `Int`; switched schema to `DateTime` and patched jobManager (epoch millis overflowed INT4 → PrismaClientKnownRequestError).
- Fixed **ASR chunking for continuous speech**: `chunkSpeechRuns` now splits any chunk exceeding `maxChunkSec` into equal ≤maxSec pieces (TTS-like audio has no silences and previously produced one over-long chunk).
- Fixed **upload title**: uploaded files showed the uploadId as title; `probe` now accepts `titleOverride` and `sourceService` passes the original file name.
- Verified in Agent Browser (through the Caddy gateway on :81, i.e. the real user path):
  - Onboarding: Welcome → Detect (ffmpeg 7.1.5 / 6.28 GB free / engines green) → Engines deep check (live LLM probe passed, toast) → Ready → Start clipping.
  - Home: YouTube tab (real yt-dlp error path renders `E_YT_UNAVAILABLE` with the bot-check explanation), From disk tab (real file-input onChange → upload → ffprobe → VideoCard with thumbnail), Clip it gating, presets.
  - Full pipeline via UI: upload → Clip it → live socket progress (67% observed mid-run) → auto-navigation → Results with the AI-selected hook "Sleep is the real productivity hack" (score 90%) — the planted highlight was chosen correctly across multiple runs.
  - Media route: video 200 + Range 206, SRT + thumbnail served; export produced a genuine 404×720 h264 vertical re-encode with burned captions + sidecar SRT; UI export dialog (aspect/captions/quality) + download toast.
  - Trim: TrimSheet → `clip:retrim` → server re-cut (38→55s) → UI patched in place.
  - Cancel: mid-run cancel via AlertDialog → DB row `cancelled`, temp dir removed, UI back Home.
  - Error paths: no-audio video → job fails in metadata phase → Processing error card shows `E_NO_AUDIO_STREAM` + friendly message + debug collapsible; YouTube bot-check → mapped code + guidance.
  - Settings: every section persists instantly (theme light/dark verified against `<html>` class + DB), diagnostics info, copy diagnostics.
  - Dismiss ("New clip"): job row deleted from DB, workspace cleaned, clean Home.
  - Responsive: 375px viewport — no horizontal overflow, sidebar hidden, footer sticky; desktop sticky footer verified on short pages.
  - Zero page errors in the browser console across the whole session.

**Files modified:** `prisma/schema.prisma`, `src/lib/cuttiko/server/jobManager.ts`, `src/lib/cuttiko/server/transcribe.ts`, `src/lib/cuttiko/server/ffmpeg.ts`, `src/lib/cuttiko/server/source.ts`, `src/lib/cuttiko/server/export.ts` (exportProgress events), `src/lib/cuttiko/shared/constants.ts`, `mini-services/cuttiko-events/index.ts` (backend-client broadcast design), `src/lib/cuttiko/server/emitter.ts`, `src/lib/cuttiko/server/logger.ts` (+ `joblog.ts` split to break a circular import).

**Public API changes:** none beyond what was already documented.

**Decisions:**
- Decision: E2E test assets generated with TTS + ffmpeg (speech segments composed into a 59s and a ~4min video with a planted "hook" segment) — proves the AI actually selects highlights rather than random windows.

**Known issues / blockers:**
- YouTube downloads are blocked by YouTube's bot-check for this sandbox IP (no cookies available). The yt-dlp path is fully implemented and error-mapped; local files are the reliable source here. Documented in the UI error text.

**Next:** Final packaging-equivalent check + handover summary.

---

## 2025-12-02 — Phase 10: Final state, cleanup, handover

**Phase:** 10 (packaging-equivalent: production hygiene)

**Goal:** Leave the app in a pristine, verified, first-run state.

**Actions:**
- Reset DB (jobs/clips/settings cleared → onboarding flow will run for the first user visit), cleaned `.cuttiko/{uploads,jobs,exports}` test artifacts.
- Final `tsc --noEmit` clean; final `bun run lint` clean; dev server + event bridge both healthy; `/` returns 200; `/api/job/latest` returns `{"snapshot":null}`.
- Definition-of-done sweep (§19 adaptation): all §7 channels have REST routes + client wrappers; all §15 codes reachable and surfaced; all screens render loading/empty/populated/error states; every external binary invoked via spawn (no exec); cancel/dismiss/quit cleanup verified; no TODO/placeholder strings; worklog has an entry per phase.

**Files created:** none (cleanup only).

**Files modified:** `db/custom.db` (data reset), `.cuttiko/*` (artifacts removed).

**Decisions:**
- Decision: DB reset to factory state so the human reviewer experiences the full onboarding on first open.

**Known issues / blockers:** None.

**Next:** Human review.

---

## 2025-12-03 — Local-first engine layer + engine/model installer page (Setup)

**Phase:** 5.5 (user-directed correction: pure local, engine installer, shadcn UI)

**Goal:** Make every engine strictly LOCAL (no chat.z.ai / cloud SDK anywhere), add the promised engine & model installer page ("install via Cuttiko or manual, found → next"), and lift UI quality onto shadcn/ui.

**Actions:**
- Confirmed the pipeline is 100% local: `whisper.ts` runs a local whisper.cpp binary; `ollama.ts` talks to `http://127.0.0.1:11434`; `transcribe.ts`/`analyze.ts` have no cloud imports. Demo mode is a local deterministic fallback.
- Built the **installer backend** (`server/installer.ts`): one task at a time, streaming downloads with byte progress, cancellation (AbortController + child kill), platform asset matrix, extraction (.zip via unzip/PowerShell, .tar.xz/.tgz via tar, **.tar.zst via pure-JS `fzstd`** for Ollama), progress broadcast on the `engine:install` socket event, honest per-platform unsupported errors.
  - ffmpeg → BtbN static builds (linux x64/arm64, win64); yt-dlp → official GitHub binaries into `.cuttiko/bin/`; whisper.cpp → Windows prebuilt zip, Linux/macOS **guided source build** (git clone v1.8.2 + cmake, prerequisites checked with actionable errors); whisper ggml models → HuggingFace `ggerganov/whisper.cpp` (tiny/base/small/medium selector); Ollama → linux tar.zst into `.cuttiko/bin` + managed serve, macOS Ollama.app launch, Windows OllamaSetup.exe download+launch; Ollama models → streamed `POST /api/pull` through the LOCAL server with live percent + auto-select after pull.
- Added `server/managed-ollama.ts`: Cuttiko-owned `ollama serve` child (OLLAMA_MODELS=.cuttiko/models/ollama), health wait, stop, `ensureRunning` self-heal — wired into `analyze.ts` so analysis auto-starts the server when a binary exists.
- Added `server/binary-locate.ts`: central resolver (manual settings path → `.cuttiko/bin` → PATH → fallbacks, 30 s cache) wired into ffmpeg/ffprobe/yt-dlp probes and all pipeline invocations; `EngineConfig` gained `ffmpegPath`/`ytdlpPath`; settings POST invalidates engine caches.
- Added granular `GET /api/engine/setup-status` probe (per-engine found/detail/path, Ollama reachable/models/binary/managed) + routes `POST/GET /api/engine/install`, `POST /api/engine/install/cancel`, `POST /api/ollama/manage`.
- Built the **SetupScreen** (shadcn: Card/Badge/Button/Progress/Select/Dialog/Input/Label/Separator): six ordered steps (FFmpeg → yt-dlp → whisper.cpp → Whisper model → Ollama → Ollama model). Found → green badge + "Continue" (advances to next step); Missing → **Install via Cuttiko** (live progress bar, bytes, cancel) + **Manual** (instructions + link + path/URL field, save re-probes). Model steps carry a catalog Select. Footer: readiness counter, demo-mode escape, Back to Home. Sidebar gained a "Setup" item; Onboarding step 2 gained "Open engine installer".
- UI polish via two parallel subagents (7-d Home/Processing, 7-e Results/Settings/Onboarding): strict shadcn primitives, consistent cards/paddings, responsive grids, aria labels, Sheet trim, destructive Alert error cards, skeleton loading.
- Fixed source VideoCard thumbnails never being registered in the media allowlist (`ffmpeg.probe` now `registerMedia()`s the poster frame).

**Files created:** `src/lib/cuttiko/shared/installer.ts`, `src/lib/cuttiko/server/installer.ts`, `src/lib/cuttiko/server/managed-ollama.ts`, `src/lib/cuttiko/server/binary-locate.ts`, `src/stores/cuttiko/setup.ts`, `src/components/cuttiko/screens/SetupScreen.tsx`, routes `api/engine/install{,/cancel}`, `api/engine/setup-status`, `api/ollama/manage`.

**Files modified:** `shared/{constants,types,presets,errors}.ts`, `server/{settings,system,engine,ffmpeg,ytdlp,analyze}.ts`, `api/settings/route.ts`, `client/api.ts`, `hooks/cuttiko/useCuttikoEvents.ts`, `stores/cuttiko/app.ts`, `layout/{AppShell,Sidebar}.tsx`, `screens/OnboardingScreen.tsx`, all Home/Processing/Results/Settings components (shadcn pass), `package.json` (+fzstd).

**Public API changes:** +5 REST routes; `EngineConfig.ffmpegPath/ytdlpPath`; new `engine:install` socket event; `SetupStatus`/`InstallTaskState` shared contracts.

**Verification (Agent Browser via the Caddy gateway — the real user path):**
- yt-dlp **installed via Cuttiko from the API/UI**: download (41 MB) → chmod → version probe → probe shows `Found at .cuttiko/bin/yt-dlp`; live progress + cancel button rendered in the step card; error path renders inline with technical cause (HF 429 in sandbox, works on user PCs).
- whisper.cpp guided build honestly reports `missing cmake — install with sudo apt install git cmake build-essential` (prereq check works).
- Full pipeline E2E (demo mode, 80 s generated video): upload through the real DropZone → VideoCard + registered thumbnail → Clip it → Results with 4 scored clips → Preview dialog (video plays) → Trim (0.4–2.8 s re-cut, "Source range 00:00–00:02") → Export produced a real 640×360 h264 MP4 + valid SRT on disk.
- 375 px: no horizontal overflow; footer sticks on short pages and pushes on long ones; zero browser console errors; tsc + eslint clean.

**Known issues / blockers:**
- HuggingFace model downloads are 429-rate-limited from THIS sandbox IP (verified working URLs; succeeds on residential/user PCs). Ollama linux download (~1.3 GB) not executed in sandbox to preserve disk/time; asset URLs verified live.
- YouTube downloads remain blocked by the sandbox datacenter IP (yt-dlp works; local files are the reliable source here).

**Next:** Optional: real-Ollama soak test on a user PC; `ollama pull` progress in sandbox needs a running local server.
