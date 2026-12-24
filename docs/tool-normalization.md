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

In 0.3 development, MCP results retain their original `content` (including non-text
blocks and annotations) without manufacturing a `text` copy. Exact text aliases,
JSON-equivalent `structuredContent`, and identical fields in Claude's
`tool_use_result` wrapper are omitted from new transcript results. Distinct fields
remain. The MCP renderer reads previews from the retained content or stdout and
still accepts historical `text` fields; Action readers accept the content JSON.
Full Action schemas remain available in the tool's full result view. This storage
projection does not alter the result delivered to the agent or rewrite history.

SCM execution-run results in 0.3 development retain the complete captured
comparison in the tool-result body. When `meta.happier.payload` exactly repeats
that body, the committed transcript publisher keeps only its structured kind
marker; the transcript reader obtains the payload from the result body. Existing
metadata payloads retain precedence when reading history. Sidechain messages
retain their payload because they do not carry a tool-result body, and execution
run state retains the full output for saved comparisons and later turns.
The matching development CLI and UI readers load together; an older UI needs
the updated reader to render a kind-only SCM marker.

This is the **preferred** normalization path.

### Codex local-control: where tool events come from

Codex local-control is intentionally different from Claude local-control:

- Claude local-control reconstructs tool events **in the app** from transcript text.
- Codex local-control reconstructs tool events **in the CLI** from Codex rollout JSONL and then emits them through the
  normal `sendProviderMessage({ body })` pathway, so **V2 tool normalization + renderers apply**.

Codex rollout source directory:

- Default: `~/.codex/sessions`
- Override (tests / nonstandard installs): `HAPPIER_CODEX_SESSIONS_DIR`

Mapping Codex rollout tool names to canonical tools:

- `packages/plugins/codex/src/agent/rollout/projection/**`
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
  - `apps/cli/src/api/session/sessionOutboundMessageNormalization.ts`
  - `apps/cli/src/api/session/outbound/transcriptDispatch.ts`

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

The on-the-wire field name is `_happier`. Released V2 metadata and its `_happy`
alias remain readable through the same metadata owner.

In **0.3 development source**, new tool inputs/results carry provenance V3
inside the existing V2 tool envelope:

- `v`: `3`
- `protocol`: `native | acp`
- `agent`: the closed qualified contribution identity `{ pluginId, localId }`
- `rawToolName`: provider tool name
- `canonicalToolName`: canonical renderer key

The admitted runtime supplies `ToolNormalizationSourceV3` to the normalizer.
An ACP message envelope can transport a native tool, so its envelope format
does not determine provenance. Raw tool input cannot override that source.
Loose metadata adjuncts such as `sessionMode: 'local_control'` remain intact.
Canonical Diff metadata also retains `provider`, `sessionId` and `turnId` for
change correlation. These adjuncts do not replace V3 `agent` provenance.

`tools/v2/meta.ts#resolveToolEnvelopeMeta` decodes both metadata epochs.
It maps historical native protocol tags to `native`, preserving the historical
provider in an explicit legacy arm without inventing a qualified identity.
`ToolHappierMetaV2Schema` and `resolveToolEnvelopeMetaV2` retain their released
closed vocabulary; V3 does not widen those released contracts.

### Canonical tool names

Canonical tool names are selected so UI renderers can be provider-agnostic. The mapping lives in:

- `canonicalizeToolNameV2(...)` in `apps/cli/src/agent/tools/normalization/index.ts`

Per-tool normalization is implemented in `families/*` (intention-based groupings like search/tools, file edits, etc.).
Agent-owned aliases and native wrappers are decoded by the Agent's plugin before
shared semantic normalization. ACP wrapper decoding uses observed transport
provenance; a user-shaped input alone cannot authorize unwrapping.

In **0.3 development source**, Muse's plugin decodes MSP `toolCall` and
`userShell` items before this boundary. Native `bash` and `userShell` use `Bash`;
`userShell.commandText` supplies its command. Other native tool names, including
MCP names, are preserved with their arguments. Incomplete argument JSON remains
readable text. The native call/item identity stays stable across revisions, and
a newer terminal output updates that same tool result. Muse may add a denial
notice after a tool has already reported a structured approval rejection. When the
status, failure kind and reason are unchanged, the original rejection is the
terminal result. Native failure status is preserved independently of its visible
output. These mappings are characterized against Muse 1.4.14 recordings. File,
patch and search arguments are preserved as supplied. The shared normalizer and
renderers remain the semantic owners.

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
- `apps/cli/src/agent/tools/trace/toolTraceEvent.ts` owns the trace format and reader.

Current development trace writers emit V2 JSONL with the same qualified source
facts. Fixture readers retain released V1 JSONL without manufacturing a plugin
identity for its provider tag.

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
pnpm run tool:trace:fixtures:v1 --stack <stack> --write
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
pnpm --filter @happier-dev/cli run test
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

In development source, `@happier-dev/session-core` owns raw normalization,
reduction, ordered transcript updates, pending-request decisions and live segment
assembly. It is headless; app storage, decryption and transport stay in app adapters.
Each transcript consumer owns its normalization/reducer/assembler state.

Transcript and tool presentation require a `SessionTranscriptSourceProvider`.
The app source binds reads, history and actions to its Session and Home; share and
demo sources hold local materialized datasets without borrowing the viewer's
store or authorship. Chain transcripts retain their parent source's authority
while projecting their supplied rows. Navigation and sidechain loading are allowed
only when their source callbacks are non-null. Permission responses still use
the existing `sessionPermissionAnswers` policy beneath the app action source.

When `_happier.canonicalToolName` is missing (or when only legacy `_happy` metadata exists), the app normalizes tool calls for rendering via:

- `packages/session-core/src/tools/normalization/core/normalizeToolCallForRendering.ts`
- helpers in `packages/session-core/src/tools/normalization/normalize/*`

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

- `packages/session-core/src/raw/schemas.ts` (accepts/transforms tool formats)
- `packages/session-core/src/raw/normalize.ts` (canonicalizes tool_use/tool_result blocks)

These reconstructed tools then flow into the same UI pipeline and render via the same registry + views.

The development session-core reducer projects pending AgentState requests immediately. Completed requests without a transcript tool row are projected once their creation time falls within loaded main-transcript history, paging reaches the beginning, or a loaded tool result needs the missing tool placeholder. Completing an already displayed pending request updates that same row. The messages store publishes full-history coverage even when the final page has no renderable rows, preserving questions that exist only in AgentState. This keeps historical questions from bridging the unloaded gap before a recent transcript page while preserving submitted answers when their history is reached. Public-share viewers reduce accepted history through the sharing-owned `publicShareTranscript.ts` helper and forward full-history coverage only for an explicit `hasMore: false` from the existing paged response. Missing coverage remains unknown. Public AgentState supplies approval metadata only; real transcript rows remain the source of private tool input and answers.

Grouped tool rows use the same message identity as ungrouped rows (`msg:<messageId>`). Group headers and controls retain group identities; loading history that splits a group must not change the identities of the individual tools. Saved viewport anchors continue to recover by message identity or sequence when their former item identity is unavailable. In the development web list patch, geometry maintenance reads the physical scroll offset and refreshes its existing visible-row anchor before applying measurement changes, because a browser gesture can advance before its scroll event is delivered. The list remains the sole owner of that geometry compensation.

In development source, session-core and CLI history readers share protocol's
`sessions/messages/emptyCanonicalTurnDiffSuppression.ts` for empty canonical Diff
call/result suppression. The existing 256-call window refreshes a repeated id to
the newest position; results consume the id after the containing row is inspected.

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
- Generic subagent launches, including native `subagent` spelling, normalize to `SubAgent`; `Task` and `Agent` are legacy aliases. The public ACP Session composer imports child replay through the existing sidechain transcript owner when a launch result identifies a child session. Replay uses an isolated provider connection and explicit `non_dependent` sidechain provenance, so it cannot complete or refresh the parent turn. The replay identity is the existing parent tool identity, including its turn qualification when a provider reuses a raw tool id. Disposing that read-only attachment releases its transport while preserving the provider child session. The current development UI uses an explicit `input.sidechainId` or `result.sidechainId` as the exact child transcript identity, independently of the per-turn tool call id. Repeated launches sharing a child transcript identity use the newest occurrence for that roster row; per-turn transcript identities retain their separate history. Explicit interrupted, aborted, or cancelled results render as cancelled. An Agent whose subagents stream their tool activity into the parent ACP Session declares `AgentAcpRuntimeDefinition.subagentActivity`: the composer publishes each attributed tool call and result with the launching call's child transcript identity (else the subagent id) as `sidechainId`, so it is Session scoped and never a parent-reply boundary. Antigravity's ACP tool-name resolver (`packages/plugins/antigravity/src/agent/normalize/toolNames.ts`) also names its `update_steps` checklist, a generic `Run update_steps` call with `{ steps: [{ title, status }] }`, `TodoWrite`, which the shared todo family reads. Antigravity (`packages/plugins/antigravity/src/agent/runtime/subagentActivity.ts`) recognizes `<subagent uuid>:call_<n>` ids, names the `invoke_subagent` launch, a `swarm` call with `action: "add"`, `send_message`, and a `post_message` mentioning a worker `SubAgent`, and links a subagent to the launch call id named in the parent's launch message in the subagent's own inbox (`brain/<subagent>/.system_generated/messages/`), else by the role agy records under `brain/<parent>/.system_generated/subagents/`, else the only waiting launch. agy completes a launch call as soon as the subagent exists; `runtime/subagents/subagentWork.ts` is the one owner of a Session's subagent state: through `sanitizeToolUpdateContent` it keeps a live launch `in_progress`, and the background continuation closes it from agy's records (a subagent report or idle/error/cancel notice in the parent's inbox, a killed subagent record, the swarm board and roster) with a terminal `tool_call_update` whose `rawOutput` carries `status` (`completed`, `failed` or `cancelled`), the report as `content`, and `model` when every subagent of the launch ran the same model. The shared sidechain derivation shows `result.model` as the subagent subtitle. A card is one hand-off of work: `invoke_subagent`, `swarm` `action: "add"`, `send_message`, and a `post_message` whose text mentions a worker (`@name`) each open their own `SubAgent` card, so re-messaging a finished subagent opens a new card rather than reopening a completed one. Completion never reads the record's `SUBAGENT_STATE_ALIVE` or the roster's `wake_mode` (an `invoke_subagent` child stays ALIVE after reporting; a worker in `swarm_wait` stays `working`): a child ends on a report or notice in the parent inbox, a killed record, or the all-stopped notice; a swarm worker ends on its next completion post to `brain/<parent>/.system_generated/swarm/board.jsonl` after the hand-off (agy's swarm skill starts a worker's final post with `[done]` after the `@mention`; `[progress]` updates and questions keep the card running), or a stopped/killed roster entry. Swarm worker tool calls do not reach the parent ACP stream. On attach (a restart or `session/load`) the owner's `resumeRecordedWork` (published by the background continuation right after the host registers it, which then finishes so the host retains those calls) reopens, as `in_progress` with the launch's kind, title and `rawInput`, each card whose newest delivering inbox message has no later ending signal; agy kills subagents on restart and writes its stopped notice on the next turn, which then settles those cards cancelled through the same reconcile path. Sidechain attribution follows each child's newest delivering inbox message, so revived work threads under the revival card.
- A Codex child card carries the model its own child reported (`SubAgent` input `threadId` and `model`), whether that report comes before or after the child starts. A card that names its child but has no reported model shows the Agent's name, never the Session's model.

- ACP turn-scoped permission requests belong to the exact provider session and prompt that admitted them. The backend withdraws requests without current ownership with the protocol `cancelled` outcome and a default-on bounded warning before changing tool state or invoking policy. It rechecks the captured prompt after asynchronous decisions, so old refusals, capacity errors or approvals cannot affect a successor or its reused tool id. Grok's ACP runtime definition declares `permissions.scope: 'session'`: native children share the root permission actor, so policy answers settle the requesting native tool and do not seed, cache, count, terminalize or cancel foreground tools. This transport scope grants no permission authority. The public Session permission handler still requires its existing causal input authority and withdraws requests when no public turn is active. Native background requests do not supply child-input provenance; a concurrent public turn's resolver currently exposes that turn's authority, so this callback scope does not establish safe public background approval ownership. That public causal-origin gap remains an upstream blocker. Current behavior is preserved; fixing it requires native request-to-originating-input or child causal provenance. Replay attachments borrow no interactive handler, and disposal skips native session cancel/close while still closing their transport and process.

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
   - `pnpm --filter @happier-dev/cli run test`
   - `pnpm --filter @happier-dev/app run test` (app test suite)

The canonical rule:

- Prefer fixing drift in **CLI V2 normalization**.
- Only extend the app fallback normalization when you must keep older stored shapes renderable.


## Inline tool-result media in 0.3 development

Tool-result previews and unavailable-media items mount inside the existing tool
disclosure only while that call is expanded. Collapsed text summaries do not load
media. Cards and activity-feed rows reuse their existing expansion state; user
message attachments retain their inline presentation. Rendering and transcript
search use the same display decision to retain the disclosure for structured
results that also carry media.

Claude SDK messages and accepted terminal transcript items use the Session media
service to publish inline tool-result images. The Claude transcript owner reads
raw image blocks before its bounded semantic projection removes image bytes and
duplicate native Read metadata. Both readers derive media local ids from the
existing provider-fact identity and tool-call id.

Failed terminal media materialization leaves the native row and image bytes
intact. The existing import reports unavailable and retries that source before
advancing its semantic checkpoint.

The host media adapter reuses the ACP content extractor and the central
`sendAgentSessionMediaCommitted` storage bridge. The existing workspace persister
owns file placement, content validation, budgets and failed-commit cleanup;
transcript messages carry only media references and metadata. Tool-result media
does not grant filesystem access to paths supplied by a plugin. Existing
source-root registration remains the authority for generated local files.

Terminal browsing stays read-only and byte-free. Only the retained runner's
accepted-item projection can request media materialization. It carries the
admitted source and provider-fact reference, and the Claude source owner rereads
that exact native row under the existing source cursor checks. Rejected or
trimmed page items do not publish files or transcript rows. Session access,
plugin occurrence, cancellation and retirement remain host-owned.
