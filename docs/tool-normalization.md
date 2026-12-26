# Tool Normalization & Rendering (End-to-End)

This document describes the **final, current** tool pipeline in Happier:

- how tool calls/results are captured from providers
- how the CLI normalizes tool payloads into canonical shapes (V2)
- how the app renders those tools consistently (including legacy sessions + Claude local-control)
- how to capture traces, curate fixtures, and update the normalization safely when providers drift

It is written for developers working on **tool reliability and UX** (not for historical context).

---

## Goals

- Provide stable, renderer-friendly tool shapes across providers and protocols.
- Preserve unique provider details for debugging without leaking provider-specific shapes into the UI.
- Make provider drift visible and easy to update via trace + fixture-driven regression tests.
- Keep tool rendering configurable (title/summary/full + optional debug/raw view) without branching per provider.

---

## Glossary

- **Tool call**: a request from the model to run a tool (e.g. `Read`, `Bash`, `Patch`).
- **Tool result**: the output from running that tool.
- **Canonical tool name**: the UI renderer key (e.g. `Read`, `Bash`, `Patch`, `TodoWrite`).
- **V2 tool payload**: a normalized tool input/result with stable metadata under `_happier` and optional `_raw` details.
- **Legacy session**: sessions created before V2 tool normalization was emitted by the CLI.
- **Claude local-control**: sessions where the app mirrors a local terminal transcript and reconstructs tool events client-side.
- **Codex local-control**: sessions where the CLI mirrors Codex rollout JSONL (`~/.codex/sessions`) into the session as V2-normalized tool calls/results.
- **Task / progress event**: a high-level “progress report” emitted by an agent (not always a concrete tool invocation).

---

## Architecture: the tool pipeline

### 1) Provider → backend/protocol

Backends run providers via one of the supported protocols:

- **ACP** (agent control protocol): tool calls/results stream through the ACP engine.
- **Codex MCP** (Codex via MCP): tool calls/results stream via Codex-specific integration.
- **Claude**:
  - **remote**: backend emits structured events over the daemon protocol
  - **local-control**: the app reconstructs tool events from the transcript (no canonical V2 tool metadata)
- **Codex**:
  - **remote**: backend runs Codex via MCP (default) or ACP (`codex-acp`) depending on experiments
  - **local-control**: backend runs Codex TUI in the user’s terminal and **mirrors Codex rollouts** into the session

### Messages: user/assistant/system/developer

Happier stores and transports message roles broadly (user/assistant/system/developer), but the UI does **not** generally render
system/developer messages in the main chat timeline (they are treated as internal instructions / provenance).

Tool normalization focuses on **tool-call/tool-result** and “tool-ish” structured events, not message role rendering.

### 2) CLI boundary normalization (V2)

At the **CLI boundary** (before events become “session messages”), tool calls/results are normalized into V2:

- tool name is canonicalized (`canonicalToolName`)
- tool input/result is normalized into a stable shape suitable for rendering
- `_raw` retains only provider details absent from the canonical fields, within its existing bounds

This is the **preferred** normalization path.

### ACP terminal output (development source)

The CLI forwards progress as `stdoutChunk` with `_stream: true`. On completion, explicit output takes priority. If only `meta.terminal_output.data` or `_meta.terminal_output.data` supplies the text, the CLI publishes the full `stdout` so clients close the tool row. `_terminal` identifies the source.

A final value that starts with all previously streamed text replaces it. Otherwise the CLI appends the final value. A provider that repeats the entire prefix as a genuine new chunk can therefore lose that repetition. An explicit `rawOutput.stdout` removes the ambiguity.

The CLI reuses the same transcript row for progress and completion. Each terminal progress result can carry `_streamOffset`, the UTF-16 length of stdout before this chunk. The UI uses the offset to ignore redelivery while keeping identical text at different positions. Progress without an offset shares the first chunk’s identity. The final result has a separate identity and supplies the complete output. Older clients that deduplicate both phases together may need a session reload to show the saved result.

Grok preserves terminal output deltas through throttling and string limits because a later update may omit the text. Its usual limits still apply to other fields.

### Codex local-control: where tool events come from

Codex local-control is intentionally different from Claude local-control:

- Claude local-control reconstructs tool events **in the app** from transcript text.
- Codex local-control reconstructs tool events **in the CLI** from Codex rollout JSONL and then emits them through the
  normal `sendCodexMessage(...)` pathway, so **V2 tool normalization + renderers apply**.

Codex rollout source directory:

- Default: `~/.codex/sessions`
- Override (tests / nonstandard installs): `HAPPIER_CODEX_SESSIONS_DIR`

Mapping Codex rollout tool names to canonical tools:

- `apps/cli/src/backends/codex/localControl/rolloutToolNameMapping.ts`
  - Keeps a conservative allowlist of observed non-MCP tool names (drift detection via unit tests).
  - Canonicalizes known tools (`exec_command` → `Bash`, `apply_patch` → `Patch`).
  - Treats `mcp__*` tools as pass-through (they’re already handled by the V2 normalizers/renderers).

Local-control metadata:

- Codex rollout mirroring injects `_happier.sessionMode='local_control'` into tool inputs so the app can make
  session-mode-specific UI decisions (for example, default detail level).

Diffs and edits:

- Incremental edits are shown as Patch tool cards (`apply_patch` → `Patch`).
- Codex per-turn diffs (`turn_diff.unified_diff`) are emitted as a single `CodexDiff` per turn and normalized to canonical `Diff`.
  Multi-file unified diffs are rendered per-file in the app.

### Claude tool-result images (development source)

All Claude transcript write modes, including exact live writes and historical replay,
pass through `ApiSessionClient.prepareClaudeSessionMessage`. Its Claude-owned media
adapter reuses the existing content-block extractor and `createAgentSessionMediaPersister`
before serialization. Image bytes become workspace media files; the tool result keeps
its identity, text, permissions and sidechain, with the existing `session_media.v1`
metadata. Recognized inline image payloads, including rejected encodings and duplicate
native Read bytes, are redacted from the transcript copy only.
Persistence failures use the shared unavailable-media result. The protocol envelope
owns the per-row entry budget; overflow is reported in the normal file log.

The default destination is `.happier/uploads/artifacts/...` under the session working
directory on the Agent machine. The server retains transcript references, not an
uploaded image blob. Previews read the file through the existing daemon transfer
path, which can traverse the relay; they require the Agent machine to be reachable.

The reducer splits media metadata when one transcript row contains several tool
results, using the actual tool origins (and hashed failure origins) before updating
each tool or buffering an orphan result. Single-result metadata stays on its owning
row, including ACP sidechains with namespaced display ids. The shared tool row
passes the selected metadata into the existing tool disclosure. Image previews and
unavailable items mount only while that tool is expanded, inside the same body as
its other details; collapsed summary text does not activate media loading. User
message attachments retain their inline presentation. This requires both
the corrected CLI writer and UI renderer; it introduces no new server wire format.

### Claude SendUserFile (development source)

The `SendUserFile` card lists Claude's confirmed delivery entries from native tool results,
including the metadata wrapper used by SDK sessions. The existing session file viewer opens
references that resolve within the session workspace when the transcript grants file access.
Other confirmed entries appear as filenames. The card uses the file on the session machine
and requires Claude to supply the delivery metadata in the transcript.

### 3) App rendering normalization (fallback)

The app prefers V2 (`_happier.canonicalToolName`) when present. For sessions without `_happier` metadata (legacy + Claude local-control),
the app applies a **rendering-only normalization** to infer a canonical tool name and coerce a minimal render-friendly input/result.

This is intentionally narrower than CLI normalization: it exists to keep older data renderable.

---

## CLI: tool normalization (V2)

### Shared protocol (single source of truth)

The canonical **V2 tool contract** (tool names + per-tool input/result schemas + `_happier` metadata schema) lives in:

- `packages/protocol/src/tools/v2/*`

Preferred imports:

- `@happier-dev/protocol/tools/v2` (subpath export)
- or `@happier-dev/protocol` (re-exported from root)

This shared package is the place to look if you want to answer: “what is the normalized schema the app expects?”.

If you’re adding a new agent/provider, see:
- `docs/agents-catalog.md` (how to wire a new backend/provider end-to-end)

Important design choices:

- Schemas are intentionally **forward-compatible**:
  - `_happier.canonicalToolName` is a string (not a closed enum), so new tool names can ship before the protocol package updates.
  - Most input/result schemas are permissive (`optional()` + `passthrough()`), because providers drift.
- We avoid dropping events:
  - Production code should prefer “best-effort normalization + preserve `_raw`” over “throw if schema changes”.
  - Schemas are primarily enforced in tests (fixtures + provider harness) to make drift visible and actionable.

### Code locations

- V2 canonicalization + per-tool families:
  - `apps/cli/src/agent/tools/normalization/index.ts`
  - `apps/cli/src/agent/tools/normalization/families/*`
- Entry points where tool events are normalized before sending/storing:
  - `apps/cli/src/api/apiSession.ts` (ACP + Codex MCP paths)

### Canonical tool metadata (`_happier` + `_raw`)

Normalized tool input/results are wrapped with:

- `_happier`: stable metadata used for routing/rendering and debugging
- `_raw`: optional bounded provider details that are not already represented in the canonical input/result

In current development source, normalization omits redundant `_raw` copies.
Renderers consume canonical fields; the historical `_raw.output` fallback remains
readable for retained Edit results. This changes new writes only and does not
rewrite existing transcripts.

Claude stores an exact repeated command/report body once when plain tool text
matches native `stdout`, `stderr` or `content`: the full native result becomes
the canonical tool content, including task/status/diff facts. Distinct text,
annotations and ambiguous associations remain intact. Historical wrappers remain
readable.

Inline and native image bytes are removed only after the Session media owner
persists that image. Unsupported images and failed members of a partially
successful publication keep their inline bytes.

The on-the-wire field name is `_happier`. Older *development* sessions may contain `_happy`; the app treats `_happy` as a legacy alias
for routing and detail-level decisions.

Example `_happier` fields (non-exhaustive):

- `v`: `2`
- `protocol`: `acp | codex | claude`
- `provider`: provider id string (e.g. `gemini`, `codex`, `opencode`, `claude`, `auggie`)
- `rawToolName`: provider tool name
- `canonicalToolName`: canonical renderer key

### Canonical tool names

Canonical tool names are selected so UI renderers can be provider-agnostic. The mapping lives in:

- `canonicalizeToolNameV2(...)` in `apps/cli/src/agent/tools/normalization/index.ts`

Per-tool normalization is implemented in `families/*` (intention-based groupings like search/tools, file edits, etc.).

---

## CLI: tool tracing + fixtures

Tool tracing captures real provider payloads as JSONL so we can curate fixtures and prevent regressions.

### Enable tracing

Stack-scoped env vars:

- `HAPPIER_STACK_TOOL_TRACE=1`

Optional overrides:

- `HAPPIER_STACK_TOOL_TRACE_DIR=/path/to/dir` (defaults to `$HAPPIER_HOME_DIR/tool-traces`)
- `HAPPIER_STACK_TOOL_TRACE_FILE=/path/to/file.jsonl` (forces a single file)

Implementation:

- `apps/cli/src/agent/tools/trace/toolTrace.ts`

### Curated fixtures (v1)

Committed fixtures:

- `apps/cli/src/agent/tools/normalization/__fixtures__/tool-trace-fixtures.v1.json`

Allowlist (the “what do we keep?” control):

- `apps/cli/scripts/tool-trace-fixtures.v1.allowlist.txt`

Fixture generation script:

- `apps/cli/scripts/tool-trace-fixtures-v1.ts`

Run (from repo root):

```bash
cd apps/cli
yarn tool:trace:fixtures:v1 --stack <stack> --write
```

### Tests

The drift regression suite is fixture-driven:

- `apps/cli/src/agent/tools/normalization/fixtures.v1.test.ts`
- `apps/cli/src/agent/tools/normalization/index.test.ts`
- `apps/cli/src/agent/tools/trace/toolTraceFixturesAllowlist.test.ts`

What fixtures assert (high level):

- The fixtures file contains real “raw” tool-trace events we’ve curated as representative.
- Tests run the CLI normalizers over those raw events and assert:
  - the canonical tool name chosen for each tool-call/tool-result
  - that `_happier` metadata is present and correct
  - that key normalization behaviors exist (e.g. execute→Bash, tool-result error extraction, etc.)

Fixtures are not a brittle “exact output snapshot” of every field; they are a drift detector paired with targeted invariants.

Run:

```bash
yarn workspace @happier-dev/cli test
```

### Provider contract baselines (optional, e2e-style)

In addition to unit/fixture tests inside `apps/cli`, the provider contract runner in `packages/tests` can validate that:

- the **set of observed fixture keys** matches an expected baseline for a scenario
- the **shape** (structure) of representative payloads does not drift unexpectedly
- extracted fixtures include V2 `_happier` metadata and match shared protocol schemas where applicable

Key locations:

- Baselines: `packages/tests/baselines/providers/<provider>/<scenario>.json`
- Baseline diff logic: `packages/tests/src/testkit/providers/baselines.ts`
- Provider runner: `packages/tests/src/testkit/providers/harness.ts`
- Schema validation: `packages/tests/src/testkit/providers/validateToolSchemas.ts`

These tests compare **shapes**, not full values, to avoid brittle failures on dynamic content.

Strictness controls:

- By default, **extra observed fixture keys** do not fail (forward-compatible). Missing baselined keys still fail.
- To fail on extra keys as well, set `HAPPY_E2E_PROVIDER_STRICT_KEYS=1`.

---

## App: rendering + fallback normalization

### Tool renderers

The app uses **one renderer per canonical tool name**, registered in:

- `apps/ui/sources/components/tools/views/_registry.tsx`

The timeline tool card renderer:

- `apps/ui/sources/components/tools/ToolView.tsx`

The full tool view (always uses the same renderer with `detailLevel="full"` when available):

- `apps/ui/sources/components/tools/ToolFullView.tsx`

### Detail levels + user preferences

Tool cards support multiple levels:

- `title`: header only (no tool body)
- `summary`: compact body
- `full`: expanded in-place body (when supported by the tool view)

Additionally, `ToolFullView` supports an optional debug/raw view toggle controlled by:

- `toolViewShowDebugByDefault`

Preferences are synced per-user in:

- `apps/ui/sources/sync/settings.ts`

Relevant keys:

- `toolViewDetailLevelDefault`
- `toolViewDetailLevelDefaultLocalControl`
- `toolViewDetailLevelByToolName`
- `toolViewExpandedDetailLevelDefault`
- `toolViewExpandedDetailLevelByToolName`
- `toolViewTapAction` (`expand | open`)

### Fallback normalization for rendering (legacy + Claude local-control)

When `_happier.canonicalToolName` is missing (or when only legacy `_happy` metadata exists), the app normalizes tool calls for rendering via:

- `apps/ui/sources/components/tools/utils/normalizeToolCallForRendering.ts`
- helpers in `apps/ui/sources/components/tools/utils/normalize/*`

This normalization:

- infers a canonical tool name for renderer routing
- coerces common legacy aliases into a stable renderable shape
- keeps the original raw values in `tool.input`/`tool.result` when possible (no data loss)

This path covers two cases:

1) **Legacy sessions** (pre V2 CLI normalization)
2) **Claude local-control** reconstructed tools (transcript-derived; no canonical V2 tool metadata)

---

## Claude local-control: reconstructing tool events

Claude local-control sessions reconstruct tool events from the transcript and normalize them into the app’s raw message schema.

Key files:

- `apps/ui/sources/sync/typesRaw/schemas.ts` (accepts/transforms tool formats)
- `apps/ui/sources/sync/typesRaw/normalize.ts` (canonicalizes tool_use/tool_result blocks)

These reconstructed tools then flow into the same UI pipeline and render via the same registry + views.

The development UI reducer projects pending AgentState requests immediately. Completed requests without a transcript tool row are projected once their creation time falls within loaded main-transcript history, paging reaches the beginning, or a loaded tool result needs the missing tool placeholder. Completing an already displayed pending request updates that same row. The messages store publishes full-history coverage even when the final page has no renderable rows, preserving questions that exist only in AgentState. This keeps historical questions from bridging the unloaded gap before a recent transcript page while preserving submitted answers when their history is reached. Public-share responses in the development server report `hasMore` while preserving the existing message-page cap. Both plaintext and encrypted viewers forward full-history coverage only for an explicit `hasMore: false`; older responses without that field keep coverage unknown.

Grouped tool rows use the same message identity as ungrouped rows (`msg:<messageId>`). Group headers and controls retain group identities; loading history that splits a group must not change the identities of the individual tools. Saved viewport anchors continue to recover by message identity or sequence when their former item identity is unavailable. In the development web list patch, geometry maintenance reads the physical scroll offset and refreshes its existing visible-row anchor before applying measurement changes, because a browser gesture can advance before its scroll event is delivered. The list remains the sole owner of that geometry compensation.

---

## Tools vs Tasks (why they differ)

In Happier, **tools** and **tasks** are related but not identical concepts:

- **Tool**: “A concrete action the agent asked the runtime to perform.”
  - Examples: run a shell command, read a file, apply a patch, search the repo.
  - Tools have an input and (usually) a result.
  - Tools are primarily what the tool normalization pipeline targets.

- **Task / progress**: “A higher-level progress report or structured step.”
  - Examples: “enter plan mode”, “exit plan mode”, or an agent emitting progress updates.
  - Tasks may be hierarchical conceptually, but today the system does not enforce a universal, cross-provider Task object.

Current state:

- Many “task-like” things are represented as **tool-ish structured events** (e.g. `EnterPlanMode`, `AskUserQuestion`).
- Generic subagent launches, including OpenCode V2’s native `subagent` spelling, normalize to `SubAgent`; `Task` and `Agent` are legacy aliases. ACP result-time child replay import uses this same tool family when a launch result identifies a child session, so transport-resolved `SubAgent` calls retain their child transcript. Disposing the read-only replay attachment releases its transport while preserving the provider child session. The current development UI uses an explicit `input.sidechainId` or `result.sidechainId` as the exact child transcript identity, independently of the per-turn tool call id. The roster uses the latest transcript occurrence for a child shared across launches. A Submitted receipt shows an Unknown roster outcome. When an OpenCode event stream reconnects after a gap, the child Session still routes text and pending requests. A previously observed execution shows Unknown if its continuity was lost. OpenCode Session activity and recovered submission receipts identify only the child Session. For V1 children, the runtime keeps the transcript and attention route through provider idle and any pending processor cleanup. Live background activity opens a child run, and the same boundary settles it using the last eligible assistant update. A V1 child can emit a fresh prompt and matching assistant frames while continuing the same run after automatic compaction. After a gap, Happier waits for a live idle boundary before recording another V1 run. Per-turn transcript identities retain their separate history, including any independently observed child outcome. Explicit interrupted, aborted, or cancelled results render as cancelled. A provider whose subagents stream their tool activity into the parent ACP session attributes it through the runtime hook `createToolCallSidechainResolver`: the ACP runtime forwards each attributed call, result, permission request and tool-start status into that sidechain with its provider call id unchanged, and never lets it close the main assistant segment. The main assistant segment still closes when the main agent streams reasoning after visible reply text (`isModelOutputSegmentBoundary` in `apps/cli/src/agent/core/reconcileModelOutput.ts`), so each reply the main agent writes as subagents finish is its own row; an authoritative reasoning snapshot restates the current message and does not split it. Antigravity (`apps/cli/src/backends/agy/acp/agySubagentSidechains.ts`) recognizes `<subagent uuid>:call_<n>` ids and links them to the launch call (`invoke_subagent`, `swarm` with `action: "add"`, `send_message`, or a `post_message` mentioning a worker, all named `SubAgent` by its transport) named in the subagent's own inbox (`brain/<child>/.system_generated/messages/*.json`, `sourceMetadata.tool.toolCall.id`), else by the role agy records under `brain/<parent>/.system_generated/subagents/`, else the only waiting launch, else a sidechain keyed by the subagent id. agy completes a launch call as soon as the child exists; `apps/cli/src/backends/agy/acp/subagents/agySubagentWork.ts` is the one owner of child lifecycle: the agy transport's `sanitizeToolUpdateContent` keeps a live launch call `in_progress`, and the agy turn source closes it from agy's records (a child report or idle/error/cancel notice in the parent inbox, a `SUBAGENT_STATE_KILLED` record, or the swarm board and roster) with the same subagent result vocabulary Codex uses (`{ status: 'completed' | 'cancelled', content, model }`, or a failed call). A card is one hand-off of work: `invoke_subagent`, `swarm` `action: "add"`, `send_message`, and a `post_message` whose text mentions a worker (`@name`) each open their own `SubAgent` card, so re-messaging a finished subagent opens a new card rather than reopening a completed one. Completion never reads the record's `SUBAGENT_STATE_ALIVE` or the roster's `wake_mode` (an `invoke_subagent` child stays ALIVE after reporting; a worker in `swarm_wait` stays `working`): a child ends on a report or notice in the parent inbox, a killed record, or the all-stopped notice; a swarm worker ends on its next completion post to `brain/<parent>/.system_generated/swarm/board.jsonl` after the hand-off (agy's swarm skill starts a worker's final post with `[done]` after the `@mention`; `[progress]` updates and questions keep the card running), or a stopped/killed roster entry. Swarm worker tool calls do not reach the parent ACP stream. On attach (a restart or `session/load`) the owner's `resumeRecordedWork` reopens, as `in_progress` with the launch's kind, title and `rawInput`, each card whose newest delivering inbox message has no later ending signal; agy kills subagents on restart and writes its stopped notice on the next turn, which then settles those cards cancelled through the same reconcile path. Sidechain attribution follows each child's newest delivering inbox message, so revived work threads under the revival card. A live sidechain subagent's roster subtitle reads `result.model`, the model that ran it.
- Codex child cards use the resolved model reported for their own thread by the app-server or rollout. A report that arrives after the card was created updates that same card and preserves its start time and outcome. When a named child has no model report, the card shows the provider and agent type where available.
- ACP turn-scoped permission requests belong to the exact provider session and prompt that admitted them. The backend withdraws requests without current ownership with the protocol `cancelled` outcome and a default-on bounded warning before changing tool state or invoking policy. It rechecks the captured prompt after asynchronous decisions, so old refusals or approvals cannot affect a successor or its reused tool id. Grok declares session-scoped permission requests because its native children share the root permission actor; those requests reach the existing session permission handler between turns and their answers settle the requesting native tool. They never seed, cache, count, terminalize or cancel foreground tools. A missing handler retains the active query's existing default, while an idle attachment cannot authorize a request. Replay attachments borrow no interactive handler, and disposal skips native session cancel/close while still closing their transport and process.

This keeps the pipeline coherent (everything renders through one tool registry) while leaving room to introduce a future, universal Task model if needed.

In development source, ACP approval inputs use the same canonical command and file fields as tool calls. The permission extractor reads the full command and working directory from Kimi's approval display blocks. ACP file locations and diffs supply paths and edit previews when the request lacks those fields. The forwarding bridge preserves the extracted input for the shared approval renderers.

---

## Updating normalization when providers drift

When a provider changes tool shapes, the recommended workflow is:

1) Enable tool tracing and reproduce the tool calls.
2) Curate fixture keys (edit allowlist).
3) Regenerate fixtures.
4) Update CLI normalization (`families/*` + canonical name mapping) and add/adjust tests.
5) Ensure the app still renders legacy + Claude local-control sessions (fallback normalization should remain conservative).
6) Run stack-scoped tests:
   - `yarn workspace @happier-dev/cli test`
   - `yarn workspace @happier-dev/app test` (app test suite)

The canonical rule:

- Prefer fixing drift in **CLI V2 normalization**.
- Only extend the app fallback normalization when you must keep older stored shapes renderable.
