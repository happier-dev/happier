# Claude Feature Matrix

This document captures the current low-level Claude implementation across the CLI, daemon, UI, direct-session plumbing, and QA surfaces. It is an internal inventory for architecture work, not end-user docs.

## Status legend

- `supported`: primary current path
- `partial`: shipped, but split across multiple paths or missing parity on one path
- `legacy`: still wired, but no longer the preferred path
- `unsupported`: intentionally absent today

## Local retention (development source)

`claudeSessionRetentionV1` in the account settings is the desired user-level
policy. Missing/null is unmanaged and performs no writes; `providerDefault`
removes only `cleanupPeriodDays`; `days` sets a positive safe integer. The Claude
settings plugin owns the UI, including finite 36,500-day copy, shortening/reset
confirmation and per-machine details. There is no billing gate.

The generic provider-account-settings controller consumes the canonical account
snapshot and calls the optional catalog hook on startup, snapshot changes,
reconnect, completed Connected Services projection and successful materialization.
Claude's hook enumerates
native and existing canonical profile/group homes. The existing profile
materializer reapplies the same editor after configuration copying, linking or
isolation, so new and refreshed homes consume the same policy.

`backends/claude/settings/claudeSessionRetentionSettings.ts` is the persistent
editor. It rejects malformed settings, preserves unrelated keys and permissions,
and resolves symlink targets through the settings guard. Intentional writes and
terminal snapshot/restore share that guard's lock; the writer never restores its
own write. Known profile-local legacy journals are recovered through the same
owner. An already-running older guard or an external Claude/editor process does
not participate in the new shared lock; restarting the older daemon/session is
required to use the corrected ownership.

Reports travel in encrypted/plain machine daemon state through the existing
machine-state transport. `providerSettingsV1` reports configured user-level
values, not effective running-process policy. Its source uses the current PID,
CLI version and existing running-state timestamp, checked against the daemon
and machine metadata, so retained state from an older daemon is not accepted as
current support. Policy
mismatch is pending; offline matching results are last confirmed. Missing or
malformed reports never imply success. Local administrative file declarations
produce a may-override warning; remote/MDM source selection remains vendor-owned.

When separate settings files point to the same physical `projects` store, the
launch `--settings` merger raises shorter launch periods to the longest period
configured in either file. The configuration materializer passes the native
configuration marker in the child environment. Launches using the native
settings file or a separate transcript store retain their explicit launch
settings precedence. Local, unified-terminal, Agent SDK, legacy SDK and catalog
probes use this same merger and their effective child environment.

## Runtime surfaces

| Feature | Status | Exact source files | Current behavior / special cases | Unified architecture migration notes |
| --- | --- | --- | --- | --- |
| Remote Agent SDK path (default remote runtime) | `supported` | `apps/cli/src/backends/claude/remote/claudeRemoteDispatch.ts`, `apps/cli/src/backends/claude/remote/claudeRemoteAgentSdk.ts`, `apps/cli/src/backends/claude/claudeRemoteLauncher.ts`, `apps/cli/src/backends/claude/remote/sessionStartPlan.ts`, `packages/agents/src/providerSettings/definitions/claudeRemote.ts` | Preferred remote path when `claudeRemoteAgentSdkEnabled === true`; supports setting-sources v2, partial streaming, slash-command capability publication, optional checkpoint capture, and advanced option allowlisting. | Make this the single remote runtime surface and remove the auth-error-only fallback contract from `claudeRemoteDispatch.ts`. |
| Legacy remote shim | `legacy` | `apps/cli/src/backends/claude/claudeRemote.ts`, `apps/cli/src/backends/claude/sdk/query.ts`, `apps/cli/src/backends/claude/sdk/index.ts`, `apps/cli/src/backends/claude/sdk/stream.ts`, `apps/cli/src/backends/claude/remote/claudeRemoteDispatch.ts` | Older stream-json runner still works and is the remote fallback when Agent SDK startup fails with a Claude auth error before additional prompts are consumed. | Retire after Agent SDK reaches full parity for all remaining startup/session-info edge cases. |
| Local interactive / attach path | `supported` | `apps/cli/src/backends/claude/runClaude.ts`, `apps/cli/src/backends/claude/claudeLocalLauncher.ts`, `apps/cli/src/backends/claude/claudeLocal.ts`, `apps/cli/src/backends/claude/session.ts`, `packages/agents/src/manifest.ts` | Canonical local path is Claude's own TUI; attach is tmux-oriented and exclusive-topology in metadata/UI contracts; `runClaude.ts` also has a fast-start attach path for terminal-local resumes. | Collapse local launch, attach, and fast-start attach behind one provider local-control descriptor instead of branching in `runClaude.ts`. |
| Execution runs | `supported` | `apps/cli/src/backends/claude/executionRuns/executionRunBackendFactory.ts`, `apps/cli/src/backends/claude/sdkAgentBackend/ClaudeSdkAgentBackend.ts`, `apps/cli/src/agent/executionRuns/policy/executionRunPermissionDecision.ts`, `apps/cli/src/agent/executionRuns/registry/executionRunBackendRegistry.ts`, `apps/cli/src/capabilities/registry/toolExecutionRuns.ts` | Claude execution runs use a separate SDK-backed class and a temporary `settings.json`. Development source preserves the user's normal cache/data/state environment instead of allocating per-run XDG roots. In 0.2 development, a policy denial refuses the tool and lets Claude continue the turn. An explicit abort interrupts it. Each prompt carries a uuid and settles only on the `result` whose `user_message_uuids` names it (`num_turns` counts model round trips per prompt and is not an ordinal). A settled answer stays open while background Agent tasks it launched are active or Claude has queued its own report turn; headless shells do not hold it. | Converge user sessions and execution runs on one Claude runtime adapter so steering, capabilities, and checkpoint/sidechain behavior share the same plumbing. |
| Persisted Happier transcript ingestion | `supported` | `apps/cli/src/backends/claude/session.ts`, `apps/cli/src/backends/claude/claudeLocalLauncher.ts`, `apps/cli/src/backends/claude/claudeRemoteLauncher.ts`, `apps/cli/src/backends/claude/utils/sessionScanner.ts`, `apps/cli/src/backends/claude/utils/readClaudeSessionJsonlMessages.ts` | Local mode tails Claude JSONL files through `createSessionScanner`; remote mode forwards streamed SDK messages and still updates `claudeSessionId` / `claudeTranscriptPath` metadata when hooks reveal exact session info. | Normalize transcript provenance so local-scanned, remote-streamed, and imported history use one transcript-source envelope. |
| Linked direct transcript source (`.claude/projects/...jsonl`) | `supported` | `apps/cli/src/backends/claude/session.ts`, `apps/cli/src/backends/claude/directSessions/listClaudeSessionCandidates.ts`, `apps/cli/src/backends/claude/directSessions/pageClaudeTranscript.ts`, `apps/cli/src/backends/claude/directSessions/readAfterClaudeTranscript.ts`, `apps/cli/src/backends/claude/directSessions/resolveClaudeDirectSessionFile.ts` | In 0.2 development, a fresh Direct launch publishes `directTranscriptPendingV1` so the session starts in the Direct tab. After transcript proof, the CLI replaces it with `directSessionV1` and publishes the Claude resume ID. Browse/tail reads provider-owned JSONL and supports backward paging plus forward tail-follow. | Replace `directSessionV1` and Claude-specific file cursors with a shared transcript-source contract used by browse, takeover, and handoff. |
| Sidechains, subagents, and team inbox | `partial` | `apps/cli/src/backends/claude/remote/sidechains/claudeTaskOutputSidechainImporter.ts`, `apps/cli/src/backends/claude/remote/sidechains/claudeRemoteSubagentFileCollector.ts`, `apps/cli/src/backends/claude/remote/teamInbox/claudeRemoteTeamInboxBridge.ts`, `apps/cli/src/backends/claude/utils/teamInbox/claudeTeamInboxCollector.ts`, `apps/ui/sources/sync/domains/session/participants/providers/claude/deriveClaudeTeamParticipants.ts`, `apps/ui/sources/components/tools/renderers/workflow/SubAgentRunView.tsx` | Remote mode has dedicated collectors for `Task` / `Agent` JSONL sidechains and team-inbox messages; UI then reconstructs team state, shutdown pruning, and run previews from normalized tool calls plus imported sidechain messages. | Centralize Claude sidechain/team normalization so CLI collectors and UI participant derivation stop re-encoding the same lifecycle rules. |

In development source, Direct takeover preserves the current native config
environment when the linked transcript store is the configured store, including
an unset `CLAUDE_CONFIG_DIR`. A resolved transcript path alone does not select
native credentials. Explicit native overrides retain their value, and links to a
different store retain their pinned root. Existing-state handoff and bundle import
use the same native environment-overlay owner for their target environment.
These rules do not recover the original authentication environment of older links.

In development source, Claude Direct candidates publish the native JSONL `cwd`
through the same working-directory reader used by takeover, so browse linking can
persist the workspace path without decoding the lossy project-directory name.
For existing links with an empty path, machine targeting and fork use the shared
workspace-root resolver to recover a valid `sessionWorkspaceLocationV1` for the
same machine. Agent and host paths remain distinct; a nonempty conflicting path,
malformed mapping, or foreign-machine mapping is not replaced. Target selection
checks the resolved machine, and fork checks the receiving daemon's identity,
including when a replacement daemon handles the request. This corrects
workspace targeting for file transfers and replay/config forks; Claude Direct
native fork support is unchanged. These corrections have not been released.

In development source, the remote launcher records unexpected launch failures
in the normal session file log, including failures before the SDK subprocess or
its debug log exists. The entry includes redacted error text and the existing
error disposition; user cancellation and owned teardown remain debug-only.
Resume validation and provider identity preservation are unchanged.

Development-source session discovery accepts `SessionStart` hooks and eventless
SDK/offline discoveries. Other hook events, including `SessionEnd`, continue to
reach lifecycle handling but cannot replace the active Claude resume identity,
transcript path, or owned-session lineage during local/remote handoff.

In development source, `Session.getResumableSessionIdentity` supplies the ID and
transcript path together to local, remote, and Unified Terminal startup, replay,
and relaunches; the ID-only accessor delegates to it. A newly observed ID without a
materialized transcript remains provisional, so zero-turn takeover can start a
fresh Claude conversation in the same Happier session. Requested resumes, native
resume/fork/compaction, and identities already proven by a transcript retain their
context requirement if that transcript later becomes unavailable; remote resume
then fails visibly instead of silently starting a replacement conversation.
Clear/restore preserves that requirement. Metadata publication still requires
the stricter complete matching transcript record. Connected-service reachability
continues to prove an actual resume target; the spawn owner already skips that
probe for fresh starts.

Development-source transcript ingestion and UI normalization share
`providers.claude.isClaudeInternalEventType` from `@happier-dev/agents` for
non-conversation records, including Claude SDK `command_lifecycle` status events.
Raw runtime observers receive these records before transcript filtering; filtering
does not establish message acceptance or foreground activity. UI normalization also
filters already-persisted internal records, while genuinely unknown output retains
the unsupported-output diagnostic.

The Claude transcript filter withholds text-only user rows marked as provider
context. Claude marks these rows `isSynthetic` in the SDK stream and `isMeta`
in JSONL. SDK conversion checks the flags before mapping the row, and native
history applies the same rule. Structured tool results and projected task or peer
deliveries retain their existing transcript paths.

In development source, native peer deliveries (cross-session messages, teammate
messages and subagent hand-backs) use the shared
`attachments/claudePeerMessageProjection.ts` conversation projector. Delivered
queued-command attachments and peer user rows become sender-labelled text with native
peer provenance; ordinary queued commands and queue operations remain internal. The
projected body comes from the native `origin.body` (or the `<cross-session-message>` /
`<agent-message>` wrapper when absent), so delivery sentences and harness guidance are
not shown. Hand-backs show `origin.handbackReportText` (Claude 2.1.304), or the
framed body with its provenance frame and two-space report indentation removed
(Claude 2.1.296). Projected rows drop `body` and `handbackReportText` and keep the
`From <sender>:` label that released clients display; current clients read the sender
and body back through `@happier-dev/protocol` `readClaudePeerMessage`. The JSONL parser,
scanner, direct-session reader and SDK converter consume that projection. Session
writes send peer rows as raw agent output with `messageRole: 'agent'`, never as user
text, so the UI renders them as a collapsible "Message from" / "Report from" row and
composer history, rollback and voice replies do not treat them as human input. Peer
input cannot acknowledge a pending human prompt.

Development clients show the native Agent type and initial child model in Running now,
the agent roster and the transcript card. The transcript reducer keeps the model from
Claude's Agent response when a later notification replaces its output. For linked
sidechains with no reported model, the first observed child assistant model supplies
the label. The parent model and launch aliases cannot establish the child model.

A hand-back whose sender matches an async Agent launch already correlated by the task
projector is retained until the native lifecycle supplies a terminal outcome (a task
notification, task-status attachment, or authenticated stopped-agent SendMessage
response). That outcome publishes the report on the Agent card with its actual
success, failure or cancellation; report delivery alone cannot complete the task. Reports
without an active correlated launch (including after settlement, resume or a CLI
restart) stay standalone peer rows.

The remote Agent SDK registers its live permission-mode control with the launcher's
existing metadata consumer. Registration re-reads current permission intent, and
metadata updates reach the streaming query while idle. Prompt-driven updates and
ExitPlanMode use the same runtime-settings owner. Metadata callbacks apply only permission
controls; model and thinking controls are applied once per explicit queued prompt.
If a prompt's settings are refused, the runner reports the redacted provider error
and current model, rejects delivery before effect through the existing pending-queue
owner, and leaves the prompt available for an explicit retry. It does not send the
prompt on the previous model or retry model controls on metadata wakes. The shared
Claude effective-model observer owns both current-model and Running metadata;
remote and unified-terminal prompt acknowledgments establish input acceptance only.
In development source, remote model confirmation reads genuine main-session assistant
messages before presentation normalization. Startup announcements, historical replay,
sidechains, provider errors and synthesized presentation messages cannot confirm a
requested model. Launch effort is paired with the first genuine assistant observation
only; later model observations do not reapply the old launch effort. Native control
verification also clears effort observed for a different model, so an effort request
for the new model must be verified again. A submitted but unverified native command
also invalidates its command verification, so restoring the previous selection is
not skipped. Verified Ultracode and ordinary effort controls update the same native
effort witness.
Claude still owns inbound delivery
policy: its [non-interactive messaging contract](https://code.claude.com/docs/en/cross-session-messaging#non-interactive-sessions)
does not expose the terminal approval dialog in `-p` sessions. Happier does not
override that policy or automatically accept held messages.

## Session lifecycle surfaces

In development source, Claude background activity and workflow history share
`taskNotifications/claudeTaskLifecycleEnvelope.ts` for native transcript task
notifications, task-status attachments, peer handbacks, and successful resumed
invocations. Handbacks report delivery; they do not prove execution completed.
Actual terminal task notifications or status snapshots close the exact native
task. Async Agent acknowledgements correlate that native task ID with its
tool-use ID, including notifications that omit the tool-use ID. Lifecycle
notifications require native USER `origin.kind: task-notification`, or a
queued-command attachment with that origin or `commandMode: task-notification`.
Copied user XML and bare queue-operation text cannot settle tasks: Claude logs
ordinary queued prompts with the same queue shape. Trusted native outcomes can
arrive before the async acknowledgement while parent hooks await; the existing
native correlation record retains that outcome until the actual launch binds
its alias, and the runtime ledger keeps terminal-before-launch ordering. Transcript
normalization preserves native provenance instead of inventing it from copied
XML. Provider acceptance also excludes native notification rows, including those
without `isMeta`, so notification text cannot consume a matching queued user input.
Conversation projection uses that same native envelope reader for queued-command
attachments and Agent SDK `system/task_notification` events. Settled notifications
replace the original Agent launch acknowledgement through the existing tool-result
reducer. The presentation alias record retains task-ID-only notifications received
before their acknowledgement, and a successful native `SendMessage` resume clears
the old presentation alias before a subsequent invocation binds. This record maps
conversation identities; it does not decide runtime activity. New projected results
omit `isMeta` so existing readers can display them. Current readers also recover
already-persisted native notification tool results marked `isMeta`; ordinary meta
messages and copied user XML remain filtered or ordinary user content.
Imported child transcripts use the same projector with their explicit child scope.
Main-delivered results can target an unambiguous imported child; scoped results stay
within that child. The existing reducer updates the parent card and reuses its
orphan-result buffer when the child transcript arrives later. Permission-only
mirrors retain their synthetic provenance and cannot redirect a child result onto
an unrelated foreground call.
UserPromptSubmit text alone remains a provisional hint: Claude supplies the same
hook shape for notifications and ordinary prompts; actual transcript provenance
and outgoing prompt acceptance decide foreground work.

Authenticated `SubagentStart` reopens an exactly correlated background invocation
in both runtime activity and workflow history. Background classification comes
from the native async Agent/Workflow acknowledgement, including its authenticated
PostToolUse hook and exact tool-use ID; a generic local-agent task type alone
does not admit foreground children. A task ID remembered only from a terminal
outcome also does not prove prior background membership; a real async launch
acknowledgement establishes that membership while retaining its earlier outcome.
SDK native `task_started` for `local_agent` can also establish background membership
when its explicit `is_backgrounded` field is exactly `true`. Claude 2.1.291 emits
this field and SDK 0.2.123 preserves it in JSON despite omitting it from its type
declaration. Missing or false fields retain the existing known-only admission rule.
The shared native classification handles this fact for both workflow and runtime
activity, including nested SDK agents that outlive their launching agent.
`SubagentStop` is progress evidence
because Claude can veto that stop and continue working. Synchronous children
finish on their tool results; asynchronous children finish on the provider's
settled task evidence. Claude 2.1.302 reports an Agent `completed` each time it
stops, including when it stops to wait on backgrounded work it still owns (SDK
`task_started` rows carrying `parent_task_id`). That terminal leaves the Agent
awaiting its children (a child Agent that is itself awaiting its own children still
counts): the children keep their own activity, and only the Agent's
own typed SDK `task_progress` after it wakes reactivates it until its next
terminal. Hook `SubagentStop` progress cannot reactivate an awaiting Agent, so an
Agent that never wakes cannot hold runtime activity open. A later stop or failure
settles an awaiting Agent and prevents typed progress from reactivating it.
Confirmed TaskOutput hooks retain the task's terminal status, while confirmed
TaskStop hooks settle it as stopped. Neither remembers unknown task identities;
a completed TaskOutput preserves the pending wake.
Workflow correlation folds every tool block in a message,
keeps each child's native task alias, and closes an implicit Agent activity group
when all children settle. A successful native resume can reopen that group.
A successful SendMessage `resumedAgentId` proves an asynchronous invocation,
including when the original child ran in the foreground; it updates the same
native background classification used by authenticated start hooks.

In development source, a native failed SendMessage response that explicitly
reports a user-stopped child which cannot resume supplies cancelled task evidence.
The shared task-envelope reader handles this response for transcript and authenticated
hook delivery, and the existing activity ledger retires only that child. Ordinary
delivery failures and copied response text do not establish cancellation; the failed
SendMessage tool result remains part of the conversation.

Development-source workflow activity publication retries failed records with the
existing session-mutation backoff. Fresh progress, terminal observations and flushes
preserve each failed record's retry delay; healthy records can still publish, and
the delayed retry reads the latest snapshot. Permanent request refusals remain
observable failures rather than automatic retry loops.

Historical replay reconstructs workflow history without asserting current
activity. When a provider observer is lost, unresolved task identities remain
available for exact task operations, but their previous membership no longer
proves current activity. Fresh execution evidence reconfirms only the exact observed task;
report delivery alone cannot reconfirm a lost observer's activity.
Agent SDK known resumes reconstruct native correlation before the query starts
through the existing awaited transcript-history seed. Its raw observation reads
the full history in pages, while team and display results retain their bounded
tail. SDK resume streams do not replay old launch acknowledgements. The current
Session identity takes precedence over cached metadata for an explicitly adopted
resume target. Missing or incomplete required history reports the existing
runtime-loss/process-error outcome instead of inventing current activity.
Unified startup buffers retain the hook's original receipt time and deliver
subagent facts after reconstructing the transcript baseline. Under the existing
wall-clock convention, an older start cannot reopen a newer saved terminal;
equal or unavailable timestamps leave the exact invocation unobserved/unknown.
A fresh sibling remains observed. Millisecond ties, clock changes, and delayed
hook delivery do not establish an unconditional provider invocation order.
Startup reconciliation also resolves active orphan roster entries when their
parent run is already terminal or absent from the retained workflow headline.

Development-source Unified Terminal delivery keeps observing canonical Pending
eligibility while its submitted prompt awaits provider acceptance. External manual
handling can retire that exact row without another Claude hook or terminal output;
the existing arbiter then releases the submitted head and admits the next prompt
without resending the retired input or manufacturing provider acceptance. The API
session client owns exact custody reconciliation and publishes the same Pending
wake when local custody changes.

The development-source Agent SDK and legacy remote runners also require exact
native input acknowledgment before reporting acceptance. Their shared settlement
owner and failed-startup replay retention are described in
[Pending delivery](pending-delivery.md#ui-settlement-convergence-development).
Before either remote runner sends an app prompt, the launcher records the
submitted Claude UUID through the existing transcript consumption marker. A
switch to local mode uses that identity to skip the prompt's native JSONL echo,
including while the marker write is pending. A terminal prompt with the same
text has its own UUID and remains eligible for import.

In development source, Unified Terminal publishes its exact-host stop capability
as soon as the attachment is persisted, before metadata publication or provider
initialization can block. Explicit stop still destroys only that owned attachment;
stale attachment identities cannot destroy a replacement host.

In development source, the remote Agent SDK runner treats a live root
`message_start` from its owned session after a result as renewed foreground work.
This covers resume streams that emit a prior result before processing the supplied
prompt. The launcher starts the canonical turn and resets ready-notification
tracking, and the runner restores thinking and steering state until the next
result. Late deltas, replay, foreign-session messages, and child output alone do
not reopen the foreground turn.

Both remote runners use `remote/resultTurnBoundary.ts` to recognize a result with
a positive integer `queued_turn_count`. That result ends one provider turn while
another user turn remains queued, including after a nonfatal failed turn. The
runners retain foreground ownership and continue consuming provider output until
the terminal result; they preserve intermediate output and error diagnostics.
Results from older providers without this field retain their existing behavior.

In development source, the remote SDK and legacy stream-json runners use Claude's
native permission callback for app approvals. Lifecycle hooks continue observing
the session. Claude evaluates native modes, rules, and the Auto classifier before
requesting host input. The remote permission handler can reuse an existing session
grant only when Claude offers a matching reusable rule for the call. A request
without that offer waits for its own answer. In YOLO (`bypassPermissions`), the
same handler can apply the Account's [file removal safety check preference](../apps/docs/content/docs/agents/claude.mdx#file-removal-safety-checks-in-yolo) to an individual Bash request. Both runners read Claude's `safetyCheck` origin and the removal-specific reason. The pinned Agent SDK omits the origin from its callback, so its process observer correlates the original control frame with that callback. Requests with unknown provenance or an explicit human-interaction requirement cannot use the automatic choices. A compound command (`subcommandResults`) qualifies when `classifier_approvable` is false. Automatic approval is withheld for those, and when `matched_ask_rule` or `hook_asked` shows that an ask rule or hook also applies; automatic denial still answers. Claude Code 2.1.123 and 2.1.332 omit `hook_asked` when a hook asks about a removal that the safety check also catches, so automatic approval can answer that request; 2.1.337 and later report it.

The local permission bridge uses `utils/buildClaudePermissionHookResponse.ts`.
Its `PermissionRequest` approvals include `updatedInput` only for changed
arguments, because Claude rechecks replacements before applying
`updatedPermissions`. Its `PreToolUse` response can carry structured
`AskUserQuestion` answers.

In development source, `normalizeClaudeAskUserQuestionInputForPublication` owns
Claude's implicit freeform answer across the SDK, hook bridge and native broker.
Native single-select questions with nonempty option previews publish only their
choices (`freeform: false`); checkbox questions retain the ordinary freeform row.
The native screen parser separates the preview column from option labels and
records the actual freeform row. The existing answer driver refuses terminal
notes or an active notes editor before navigation or submission; notes are
annotations on a choice and are never converted into freeform answers.
Failed native answers record their specific conflict or verification reason and
the existing capture's structural state in the CLI file log: page, focus, answered
tabs, notes state, text lengths and line counts, and last input action. Question,
choice, answer and terminal text are excluded; no additional capture is taken.
When the viewport clips a question's tabs and beginning, one shared resolver
identifies its page from the complete visible question suffix and choice labels
against the pending hook input. Publication and answer navigation use that same
identity; missing choices or an ambiguous match remain unrecognized.
If typing Happier's freeform answer scrolls the entire heading above the viewport,
the same resolver retains the already identified page only while its complete
choices and Happier-owned draft still match. A headingless preexisting draft
does not establish a new question identity.
The pending hook-correlated question retains Happier's own draft and identified
page across an interrupted answer attempt. Publication and answer navigation
consume that same context; a changed terminal draft still belongs to the terminal
user. The driver waits within the existing terminal verification window for each
rendered transition instead of treating the first stale capture as a failed write.
After final Submit, it retains the submitted answers and waits for the exact
provider result. A retry checks confirmation without typing or submitting again;
delayed confirmation remains pending and the app offers terminal recovery.
The session permission router also reports a live receiver's answer-delivery
failure as unconfirmed, preserving retry. Reconnect guidance is reserved for a
missing or expired receiver; unconfirmed guidance does not claim final Submit
was sent.
Long reviews may clip earlier questions above the viewport. The same parser
recognizes complete visible entries as a suffix of the hook-owned questions;
the answer driver submits only after visiting every question page and matching
the visible answers. Complete reviews still require every answer. A confirmation
with no complete question visible remains unrecognized.
The native answer projection preserves Claude's checkbox option order and JSON
quoting of values containing `, ` or `"`, for both review matching and submitted
result acknowledgement. Single-select values remain literal. Hook-injected
answers retain their separate scalar wire projection.

| Feature | Status | Exact source files | Current behavior / special cases | Unified architecture migration notes |
| --- | --- | --- | --- | --- |
| Direct session browse/list | `supported` | `apps/cli/src/backends/claude/directSessions/listClaudeSessionCandidates.ts`, `apps/ui/sources/agents/providers/claude/directSessions/resolveClaudeBrowseSourceOptions.ts`, `apps/ui/sources/agents/providers/claude/uiBehavior.tsx` | UI exposes only one Claude direct source today: `{ kind: 'claudeConfig' }`; discovery walks `~/.claude/projects/**.jsonl` and lazily reads session titles. | Promote direct-source selection into the same provider runtime record used by resume/takeover instead of a Claude-only browse option. |
| Direct transcript import / takeover -> persisted Happier session | `supported` | `apps/cli/src/api/directSessions/import/importDirectSessionTranscript.ts`, `apps/cli/src/api/directSessions/takeover/resolveDirectTakeoverSpawnOptions.ts`, `apps/cli/src/api/machine/rpcHandlers.directSessions.ts`, `apps/cli/src/backends/claude/directSessions/getClaudeDirectSessionWorkingDirectory.ts`, `apps/cli/src/backends/claude/directSessions/resolveClaudeConfigDir.ts` | Claude takeovers import the direct transcript into Happier storage, delete `directSessionV1`, write `externalHistoryImportV1`, and respawn the same Happier session in `persisted` mode with `resume=<claudeSessionId>` plus `CLAUDE_CONFIG_DIR`. Browse links record no project, and a session's first `cwd` need not match its project folder. For a projectless link, resume and handoff export verify the recorded `claudeTranscriptPath`, then search the linked config directory by session ID if needed (`resolveProjectlessLinkedClaudeTranscript`). If neither lookup proves the conversation, the operation reports that the linked transcript is unavailable. Links that name a project keep their own lookup rules. | Treat takeover as a first-class source transition on one session record, not as import + metadata surgery + respawn. |
| Manual cross-machine handoff | `supported` | `apps/cli/src/backends/claude/handoff/exportClaudeSessionBundle.ts`, `apps/cli/src/backends/claude/handoff/importClaudeSessionBundle.ts`, `apps/cli/src/session/handoff/exportSessionHandoffProviderBundle.ts`, `apps/cli/src/session/handoff/importSessionHandoffProviderBundle.ts` | Claude handoff exports raw transcript JSONL as base64, rehydrates it under the target machine's Claude config dir, and returns both a direct source and a vendor-resume plan. | Fold transcript copy, direct-source metadata, and resume plan into one canonical provider handoff payload. |
| Local <-> remote switching and attach | `supported` | `apps/cli/src/backends/claude/claudeLocalLauncher.ts`, `apps/cli/src/backends/claude/claudeRemoteLauncher.ts`, `apps/cli/src/backends/claude/session.ts`, `apps/cli/src/backends/claude/utils/ensureSessionInfoBeforeSwitch.ts`, `apps/cli/src/agent/localControl/createLocalRemoteModeController.ts` | Both launchers register `switch`/`abort` RPC handlers; switching waits for hook-derived session info before aborting so remote resumes the correct Claude session/transcript after local forks or compaction. | Keep one transport-neutral attach/switch controller and move Claude-specific session-id stabilization behind provider hooks only. |
| Permissions and approval routing | `supported` | `apps/cli/src/backends/claude/utils/permissionHandler.ts`, `apps/cli/src/backends/claude/localPermissions/localPermissionBridge.ts`, `apps/cli/src/backends/claude/utils/startHookServer.ts`, `apps/cli/src/backends/claude/utils/generateHookSettingsFileWithEnsuredRuntime.ts`, `apps/ui/sources/agents/providers/claude/core.ts` | Remote mode uses Happier-managed tool approval routing; local mode can surface the same permission prompts via the experimental local permission bridge, but the local subprocess still needs a restart for some spawn-time flag changes. | Converge local bridge and remote approval handling on one provider permission contract with explicit live-vs-next-spawn semantics. |
| Session controls: modes, settings sources, checkpoints, remote extras | `partial` | `packages/agents/src/providerSettings/definitions/claudeRemote.ts`, `apps/ui/sources/agents/providers/claude/settings/plugin.ts`, `apps/ui/sources/agents/providers/claude/core.ts`, `apps/cli/src/backends/claude/remote/claudeRemoteMetaState.ts`, `apps/cli/src/backends/claude/remote/resolveInitialClaudeRemoteMetaState.ts`, `apps/cli/src/backends/claude/remote/agentSdk/claudeAgentSdkSlashCommands.ts` | Claude exposes build/plan mode, remote setting sources (`claudeRemoteSettingSources` + `claudeRemoteSettingSourcesV2`), partial streaming, local permission bridge toggles, checkpoint capture, max-thinking override, TODO suppression, strict MCP, and advanced JSON allowlist; some controls are Agent-SDK-only. | Rename transport-branded / legacy settings into one controls schema and stop carrying both v1 and v2 setting-source formats. |
| Manual resume (`happier resume`, explicit `resume`, vendor `--resume`) | `supported` | `apps/cli/src/rpc/handlers/registerSessionHandlers.ts`, `apps/cli/src/backends/claude/runClaude.ts`, `apps/cli/src/backends/claude/session.ts`, `apps/cli/src/backends/claude/claudeLocal.ts`, `packages/agents/src/manifest.ts`, `packages/agents/src/sessionControls/vendorResumePolicy.ts` | Claude is a first-class vendor-resume provider keyed by `claudeSessionId`; local runs consume one-time `--resume` / `--continue` flags after spawn, and `session.ts` rewrites metadata when Claude forks to a new vendor session id. | Keep a single provider resume record carrying vendor id, transcript path, and source affinity instead of scattering them across session metadata fields. |
| Wake resume / background wake | `supported` | `apps/ui/sources/agents/runtime/resumeCapabilities.ts`, `apps/ui/sources/agents/providers/claude/core.ts`, `apps/ui/sources/agents/registry/registryUiBehavior.ts`, `packages/agents/src/sessionControls/vendorResumePolicy.ts` | Claude uses the generic vendor-resume wake path; unlike Codex/OpenCode there is no Claude-specific `buildWakeResumeExtras` override, so wake relies on persisted metadata plus the generic resume capability contract. | Replace generic wake heuristics plus provider-specific metadata fields with a serialized provider runtime descriptor that wake can replay directly. |

Development source caches Claude provider-title state in the direct-session title
reader and scans appended records after validating the cached prefix. Manual
titles retain precedence over AI titles. Identical concurrent Claude candidate
listings share their filesystem scan; other agent listings retain their existing
request lifecycle. Handoff imports publish complete transcripts through
`atomicFileWrite`, replacing file identity so incremental readers invalidate
their previous state. A failed import leaves the previous transcript intact.

The title reader persists that state to `claude-direct-session-titles.json` beside
the daemon's `daemon.state.json`, using its canonical lifecycle directory
(`servers/<HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID or active server id>/`). Each relay
daemon keeps its own entries when several daemons share one Happier home.
Writes use a short debounce through `atomicFileWrite`, so a restarted
daemon validates the cached prefix instead of rescanning whole transcripts. Tail
scans parse only lines that can hold a title record; other lines are consumed
without JSON parsing. Unexpected persistence failures are file-logged without cached
title content; failed writes remain pending for a later flush.

## Installables, auth, and coverage

| Feature | Status | Exact source files | Current behavior / special cases | Unified architecture migration notes |
| --- | --- | --- | --- | --- |
| Provider installables / runtime acquisition | `partial` | `packages/agents/src/providers/providerCliRuntime.ts`, `apps/cli/src/backends/claude/daemon/spawnHooks.ts`, `apps/ui/sources/capabilities/installablesRegistry.ts`, `apps/docs/content/docs/providers/claude.mdx` | Claude is `system-first`, accepts JS-file overrides, and uses Anthropic's vendor install recipe; there is no Happier-managed binary package comparable to Codex. | Make install policy explicit in one provider runtime catalog: system-first vendor-recipe, not an implicit absence of `managedInstall`. |
| CLI auth detection and local login launch | `supported` | `apps/cli/src/backends/claude/cli/auth/claudeCliAuthSpec.ts`, `apps/cli/src/backends/claude/index.ts`, `apps/cli/src/backends/claude/cli/command.ts`, `apps/ui/sources/agents/providers/claude/settings/plugin.ts` | Auth detection prefers `ANTHROPIC_API_KEY`, then `ANTHROPIC_AUTH_TOKEN`, then `~/.claude/.credentials.json`; provider settings can launch Claude's login flow through Happier. | Move all provider auth probing and launch behavior behind one transport-neutral auth-status/launch contract. |
| Cloud connect and connected-services materialization | `supported` | `apps/cli/src/backends/claude/cloud/connect.ts`, `apps/cli/src/backends/claude/cloud/authenticateClaudeSubscriptionOauth.ts`, `apps/cli/src/backends/claude/connectedServices/materializeClaudeSubscriptionConnectedServiceAuth.ts`, `apps/cli/src/backends/claude/connectedServices/materializeClaudeConnectedServiceAuth.ts`, `apps/cli/src/daemon/connectedServices/materialize/materializeConnectedServicesForSpawn.ts` | Claude supports `claude-subscription` setup-token or OAuth materialization plus plain Anthropic API keys; Anthropic OAuth is intentionally rejected for the raw `anthropic` service. Development source updates credentials in the existing account/pool home without replacing that home; private history and configuration survive refresh and missing or malformed old credential markers. | Keep account selection, switching and refresh with their existing owners; credential provenance must not decide whether durable private state is disposable. |
| Automated provider tests / probes | `supported` | `apps/cli/src/backends/claude/e2e/providerSpec.json`, `apps/cli/src/backends/claude/e2e/providerScenarios.json`, `apps/cli/src/backends/claude/claudeRemoteLauncher.integration.test.ts`, `apps/cli/src/backends/claude/claudeLocalLauncher.integration.test.ts`, `apps/cli/src/backends/claude/executionRuns/claudeSdkExecutionRunSidechain.integration.test.ts`, `packages/tests/suites/providers/claude.agentTeams.subagents.jsonl.realProbe.test.ts` | Coverage spans launcher/runtime tests, direct-session tests, execution-run sidechains, provider scenario catalog, and real Claude provider probes for agent teams/subagent JSONL behavior. | Reorganize around shared provider-capability fixtures so local, remote, execution-run, and team-sidechain coverage reuse the same contracts. |
| Manual QA trackers and UI validation surfaces | `supported` | `docs/testing/CLAUDE_TEAMS_EXECUTION_RUNS_MANUAL_QA_TRACKER_2026-03-01.md`, `docs/testing/CLAUDE_TEAMS_EXECUTION_RUNS_MANUAL_QA_TRACKER_DETAILED_2026-03-01.md`, `docs/testing/CLAUDE_TEAMS_EXECUTION_RUNS_MANUAL_QA_TRACKER_E2E_2026-03-01.md`, `docs/testing/CLAUDE_TEAMS_EXECUTION_RUNS_MANUAL_QA_LIVE_TRACKER_2026-03-01.md`, `apps/ui/sources/components/sessions/runs/launcher/SessionExecutionRunLauncherView.tsx`, `apps/ui/sources/agents/providers/claude/sessionSubagents/ClaudeAgentLaunchActionsCard.tsx` | The March 2026 tracker set already audited Claude teams/swarms, participant routing, structured `participant_message.v1` rendering, and execution-run recipient behavior; those docs are the authoritative manual-QA evidence surface today. | Convert the tracker scenarios into a provider-agnostic QA checklist so Claude-specific manual evidence can map directly onto the future unified capability matrix. |

## Cross-cutting migration themes

1. Claude still has three materially different runtime shapes: local TUI, Agent SDK remote, and legacy remote shim. The unified architecture should make transport and control-plane differences internal, not user-visible.
2. Session identity is fragmented across `claudeSessionId`, `claudeTranscriptPath`, `directSessionV1`, and `externalHistoryImportV1`. Browse, wake, takeover, and handoff all reconstruct the same source tuple differently.
3. Claude subagent/team behavior is split between CLI-side collectors (`TaskOutput`, JSONL followers, team inbox) and UI-side participant derivation. Those lifecycle rules should live in one normalized sidechain model.
4. Execution runs already use Claude SDK semantics, but through a separate backend (`ClaudeSdkAgentBackend`) instead of the normal remote-session runtime. That is the clearest remaining duplication inside the Claude stack.
5. Claude provider settings still carry a migration seam of their own (`claudeRemoteSettingSources` legacy v1 plus `claudeRemoteSettingSourcesV2`). The future control plane should publish one settings schema and one live capability surface.

## Claude Code history attribution (development source)

`claudeCodeIncludeInNativeHistory` is an account-scoped boolean owned by `packages/agents/src/providerSettings/definitions/claudeRemote.ts`. The outgoing-message metadata writer and the CLI launch path use the same resolver. Missing or malformed account settings use the default of true. A saved false overrides that default. Incoming messages with an omitted or malformed field preserve the session’s effective setting.

`resolveClaudeSessionEnvOverlay` extends the existing Claude launch overlay with explicit `CLAUDE_CODE_ENTRYPOINT=happier` when enabled. Local, legacy remote, Agent SDK, unified terminal, execution runs, cached startup metadata probes, and non-persisted preflight probes consume that owner. Metadata probe cache fingerprints include explicit attribution; off preserves existing cache keys. `prepareClaudeSubprocessEnv` in `spawn/buildClaudeSubprocessEnv.ts` removes inherited nested-session markers and restores only an explicit child entrypoint overlay. Generic daemon-runner sanitation remains unchanged. Queue mode hashes include this launch-time choice; already-running Claude processes and existing JSONL are not rewritten.

Evidence basis: official Agent SDK 0.2.123 defaults a missing entrypoint to `sdk-ts` and honors `options.env`; official VS Code extension 2.1.296 excludes `sdk-cli`, `sdk-ts`, and `sdk-py` by default and independently excludes daemon session kinds. Official native binaries 2.1.283 and 2.1.296 were executed against a local API fixture with isolated homes: `cli` became `sdk-cli` in JSONL, while `happier` was preserved. The custom value avoids the SDK history exclusion but also changes client-platform attribution, question-preview defaults and built-in agent availability; it is not a documented billing or quota control. Same configuration directory/project and other native history filters still apply. Full validation requires a newly launched authenticated daemon session followed by listing from the matching VS Code workspace; launch-boundary tests do not prove that live composed flow.

In development source, Agent SDK and Unified Terminal pre-enable live bypass
switching only where Claude Code permits it. On POSIX uid 0 without an existing
`IS_SANDBOX=1` or `CLAUDE_CODE_BUBBLEWRAP=1` in the effective child environment,
they omit the capability flag while preserving the requested permission mode.
This allows ordinary root launches; explicitly requested bypass still receives
Claude's native refusal. Happier does not assert sandbox isolation on the user's
behalf. Non-root and explicitly declared sandbox launches retain live switching.
