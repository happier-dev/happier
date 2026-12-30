import {
  ACTION_ID_FAMILIES_V1,
  ACTION_INVOKE_ACTION_ID_V1,
  ACTION_OPTIONS_RESOLVE_ACTION_ID_V1,
  ACTION_SPEC_GET_ACTION_ID_V1,
  ACTION_SPEC_SEARCH_ACTION_ID_V1,
  AGENT_BACKENDS_LIST_ACTION_ID_V1,
  AGENT_MODELS_LIST_ACTION_ID_V1,
  APPROVAL_REQUEST_GET_ACTION_ID_V1,
  APPROVAL_REQUEST_LIST_ACTION_ID_V1,
  CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID,
  CURRENT_UI_CONTEXT_READ_ACTION_ID,
  SCM_CHANGE_DISCARD_ACTION_ID_V1,
  SESSION_LIST_ACTION_ID_V1,
  SESSION_SPAWN_CONNECTED_SERVICES_LIST_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STATUS_GET_ACTION_ID_V1,
  WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1,
  WORKFLOW_RUN_START_ACTION_ID_V1,
  isComputerVoiceShareActionId,
  isIntentRunStartActionIdV1,
  isWorkflowRunActionIdV1,
  type ActionId,
} from '@happier-dev/protocol/actions/actionIds';
import { projectSpokenSpawnModelChoices } from '@happier-dev/protocol/actions/actionExecutor';
import { BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1, isBrowserVoiceActionIdV1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { projectAgentBrowserSnapshot } from '@happier-dev/protocol/browser/automation/redaction';
import { EXECUTION_RUN_ID_INPUT_OPTIONS_SOURCE_ID } from '@happier-dev/protocol/inputs/inputTypes';
import { ActionInputOptionSchema } from '@happier-dev/protocol/actions/actionInputHints';
import { REDACTED_PATH_TOKEN, redactVoicePathLikeData, redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';
import { findVoiceExecutionActionSpecByName } from '@happier-dev/protocol/actions/actionSpecs';
import { INBOX_GET_ACTION_ID_V1, SESSION_WORK_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import { FILE_VIEW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { splitVoiceApprovalAsk } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { readApprovalAutomaticChecksDecision } from '@/components/approvals/approvalAutomaticChecksDecision';
import { ApprovalRequestPublicReadSchema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { SETTINGS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
import { SESSION_AWARENESS_OPERATIONAL_PRIMARY_PRECEDENCE_V1, SessionAwarenessProjectionV1Schema, type SessionOperationalReasonV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { SESSION_LIST_AWARENESS_VIEW_V1, SessionActivityCompatibilityResultV1Schema } from '@happier-dev/protocol/sessions/awareness/action';
import { PluginUiHostApiErrorCodeV1Schema } from '@happier-dev/protocol/plugins/ui';
import { ActionAutomationNoticeV1Schema, ActionFailureCauseV1Schema, projectActionFailureForAgentV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { VoiceSettings } from '@happier-dev/protocol/voice/settings/voiceSettings';
import { VoiceAttemptFailureKindSchema, VoiceAttemptRecoveryActionSchema } from '@happier-dev/protocol/voice/attemptPresentation';
import { ConnectedServiceCredentialHealthStatusV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import {
  isCurrentUiContextPrivacyAction,
  isInventoryPrivacyVoiceToolName,
  isRecentMessagesPrivacyVoiceToolName,
} from '@/sync/domains/settings/actionSettingsPolicy';
import { t } from '@/text';

/**
 * Privacy preferences that gate what voice tool-result detail is allowed to cross the provider
 * boundary (the `VOICE_TOOL_RESULTS_JSON` follow-up channel). This is the single owner of
 * provider-bound tool-result redaction: every tool result — regardless of which `tools/actionImpl`
 * leaf produced it — is routed through {@link redactVoiceToolResultValue} before it reaches the
 * model, so session summaries, file paths, and pending permission state are gated consistently.
 */
export type VoiceToolResultRedactionPrefs = Readonly<{
  shareFilePaths: boolean;
  shareSessionSummary: boolean;
  sharePermissionRequests: boolean;
  shareDeviceInventory?: boolean;
  shareRecentMessages?: boolean;
  currentUiContextMode?: VoiceSettings['privacy']['currentUiContextMode'];
}>;

/**
 * Session reference objects (`{ id, title, locationLabel, serverId, serverName }`) carry the session
 * `title`, which is the session SUMMARY text. When summary sharing is disabled those titles must not
 * reach the provider. The human-summary resolver treats `title ?? label ?? name` as equivalent
 * session-summary text, so the raw-channel key-set mirrors that title-equivalent set — otherwise a
 * tool result carrying a session under a `label`/`name` key would survive `shareSessionSummary=false`
 * on the raw `VOICE_TOOL_RESULTS_JSON` channel (X-L2). Retained human summaries
 * follow the same rule when sharing is withdrawn before delivery. So do a Session's status note and
 * its now line, which repeats that note, the current task or the goal, and its Recap.
 */
const SESSION_SUMMARY_KEYS: ReadonlySet<string> = new Set(['title', 'label', 'name', 'currentWork', 'summary', 'nowLine', 'statusReason', 'recap']);

/**
 * Current-UI presentation is admitted and privacy-qualified by the current
 * UI composer before it reaches this provider boundary. Its navigation,
 * entity, and command labels are governed by `currentUiContextMode`, not by
 * the unrelated session-summary preference. Keep this classification at the
 * one result-redaction owner. Admitted inventory labels name Agents/models,
 * rather than Sessions, and follow the independent inventory permission.
 * Settings and Action declarations also carry catalog labels, never Session
 * summaries. Projected Account request presentation follows its independent
 * request-sharing permission. Other tools treat these keys as session summaries.
 */
// Options can delegate to an inventory producer even though the lookup Action
// itself also serves static and non-inventory choices.
const MODEL_OPTIONS_SOURCE_IDS: ReadonlySet<string> = new Set([
  'agents.models.available',
  'teams.credential_models.available',
]);
const CONNECTED_SERVICES_OPTIONS_SOURCE_ID = 'sessions.spawn.connected_services.available';
const INVENTORY_OPTIONS_SOURCE_IDS: ReadonlySet<string> = new Set([
  ...MODEL_OPTIONS_SOURCE_IDS,
  'agents.backends.enabled',
  'agents.config_options.available',
  'agents.session_modes.available',
  'execution.backends.enabled',
  'host-input:machine',
  'host-input:machine:machineId',
  'host-input:workspace',
  'machines.volumes.available',
  'review.engines.available',
  CONNECTED_SERVICES_OPTIONS_SOURCE_ID,
  SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID,
  'sessions.spawn.capabilities.preview',
  'sessions.spawn.machines.available',
  'sessions.spawn.mcp_servers.preview',
  'sessions.spawn.paths.recent',
  'sessions.spawn.profiles.available',
  'sessions.spawn.servers.available',
  'usage.filters.machines',
  'usage.filters.projects',
]);

const declarationLabelActions: ReadonlySet<string> = new Set([AGENT_BACKENDS_LIST_ACTION_ID_V1, SETTINGS_LIST_ACTION_ID_V1]);
const MEMORY_SEARCH_ACTION_ID = 'memory.search' satisfies ActionId;
const EXECUTION_RUN_LIST_ACTION_ID = 'execution.run.list' satisfies ActionId;
const actionCatalogActions: ReadonlySet<string> = new Set([ACTION_SPEC_SEARCH_ACTION_ID_V1, ACTION_SPEC_GET_ACTION_ID_V1]);
const accountRequestReadActions: ReadonlySet<string> = new Set([APPROVAL_REQUEST_LIST_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1]);
const actionResultActions: ReadonlySet<string> = new Set([ACTION_INVOKE_ACTION_ID_V1, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID]);

const ACTION_RESULT_HANDLER_ERROR_CODES: ReadonlySet<string> = new Set([
  'action_unavailable',
  'current_ui_command_unavailable',
  'invalid_parameters',
  'tool_cancelled',
  'outcome_unknown',
  'present_user_required',
  'spoken_decision_required',
]);

/**
 * `locationLabel` is a repo/workspace path tail. Path-bearing string values elsewhere are handled by
 * {@link redactVoicePathLikeData}, but the label key itself can hold a non-path workspace alias, so
 * it is dropped wholesale when path sharing is disabled (mirrors the `listSessions` tool gating).
 */
const FILE_PATH_KEYS: ReadonlySet<string> = new Set(['locationLabel']);
const PRIVATE_CONNECTION_KEYS: ReadonlySet<string> = new Set(['uiConnectedService', 'flavorAliases']);

/**
 * Pending permission-request identifiers/state surfaced by the session-activity tool.
 */
const PERMISSION_REQUEST_KEYS: ReadonlySet<string> = new Set([
  'permissionRequestIds',
  'requestId',
  'requestIds',
]);

/**
 * `sharePermissionRequests` gates every pending agent request, not only permission prompts: the
 * push path ({@link file://./voiceHooks.ts} `onAgentRequest`) drops permission AND user-action
 * announcements under the same preference, and the released `ui-web-v0.2.11` activity tool
 * suppressed `permissionRequired`/`actionRequired`/`blocked` together. Both gated reasons are
 * therefore withheld here so the pull path cannot disclose what the push path hides.
 */
const GATED_PENDING_REQUEST_REASONS: ReadonlySet<SessionOperationalReasonV1> = new Set([
  'permission_required',
  'action_required',
]);

/**
 * Pending-request counts are the same disclosure as the booleans beside them, so the released
 * digest's optional/CLI count fields are withheld rather than rewritten to a fabricated zero.
 */
const GATED_PENDING_REQUEST_COUNT_KEYS: ReadonlySet<string> = new Set([
  'pendingPermissionRequestCount',
  'pendingUserActionRequestCount',
]);

/**
 * The canonical awareness object remains unchanged in application state. At the provider privacy
 * boundary, hiding permission requests also has to hide the semantic fact that one exists; merely
 * deleting request IDs would still tell the provider that the user is being asked for permission.
 * Re-selecting from the remaining already-canonical reasons is a redaction projection, not a second
 * awareness decision owner.
 *
 * `session.activity.get` answers with awareness or with its released compatibility digest, and the
 * digest carries the same fact as derived booleans. Two representations of one Action must not
 * disagree about privacy, so the digest is projected the same way.
 */
function redactPendingRequestState(value: unknown): unknown {
  const record = value as Readonly<Record<string, unknown>>;
  // A question's context: its kind and handler stay, what the agent wrote with it does not.
  if ((record.mode === 'wait' || record.mode === 'continue') && typeof record.lasting === 'boolean') {
    const { assumption: _assumption, recommendation: _recommendation, reason: _reason, ...question } = record;
    return question;
  }
  // Necessary-condition prefilters avoid allocating failed ZodError objects on
  // non-awareness / non-activity-digest object nodes while running the exact
  // protocol schemas on every candidate shape.
  if (
    record.v === 1
    && typeof record.sessionId === 'string'
    && record.operational !== null
    && typeof record.operational === 'object'
    && !Array.isArray(record.operational)
  ) {
    const awareness = SessionAwarenessProjectionV1Schema.safeParse(value);
    if (awareness.success) {
      const reasons = awareness.data.operational.reasons.filter(
        (reason) => !GATED_PENDING_REQUEST_REASONS.has(reason),
      );
      const primary = SESSION_AWARENESS_OPERATIONAL_PRIMARY_PRECEDENCE_V1.find(
        (candidate) => reasons.some((reason) => reason === candidate),
      ) ?? 'none';
      return { ...awareness.data, operational: { primary, reasons } };
    }
  }
  if (
    record.ok !== true
    || typeof record.sessionId !== 'string'
    || typeof record.active !== 'boolean'
    || !(
      'permissionRequired' in record
      || 'actionRequired' in record
      || 'blocked' in record
      || 'pendingPermissionRequestCount' in record
      || 'pendingUserActionRequestCount' in record
    )
  ) {
    return value;
  }
  if (!SessionActivityCompatibilityResultV1Schema.safeParse(value).success) return value;
  const output: Record<string, unknown> = {};
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    if (GATED_PENDING_REQUEST_COUNT_KEYS.has(key)) continue;
    output[key] = record[key];
  }
  // `blocked` is exactly `permissionRequired || actionRequired` at the canonical adapter, so
  // withholding both requirements settles it rather than inventing an unrelated fact.
  if (typeof record.permissionRequired === 'boolean') output.permissionRequired = false;
  if (typeof record.actionRequired === 'boolean') output.actionRequired = false;
  if (typeof record.blocked === 'boolean') output.blocked = false;
  return output;
}

function shouldDropKey(
  key: string,
  prefs: VoiceToolResultRedactionPrefs,
  preservePresentationLabels: boolean,
): boolean {
  if (PRIVATE_CONNECTION_KEYS.has(key)) return true;
  if (!preservePresentationLabels && !prefs.shareSessionSummary && SESSION_SUMMARY_KEYS.has(key)) return true;
  if (!prefs.shareFilePaths && FILE_PATH_KEYS.has(key)) return true;
  if (!prefs.sharePermissionRequests && PERMISSION_REQUEST_KEYS.has(key)) return true;
  return false;
}

function stripGatedKeys(
  value: unknown,
  prefs: VoiceToolResultRedactionPrefs,
  depth: number,
  preservePresentationLabels: boolean,
): unknown {
  // Tool output is untrusted provider-bound data. Returning the untouched
  // subtree at the safety limit would turn the recursion guard into a privacy
  // bypass for deeply nested/cyclic payloads, so truncate fail closed.
  if (depth > 20) return null;
  if (Array.isArray(value)) {
    return value.map((entry) => stripGatedKeys(entry, prefs, depth + 1, preservePresentationLabels));
  }
  if (!value || typeof value !== 'object') return value;
  const privacyProjected = (prefs.sharePermissionRequests
    ? value
    : redactPendingRequestState(value)) as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key in privacyProjected) {
    if (!Object.prototype.hasOwnProperty.call(privacyProjected, key)) continue;
    if (shouldDropKey(key, prefs, preservePresentationLabels)) continue;
    // A form on a page the person shared keeps its field names, whichever answer asks about it.
    output[key] = stripGatedKeys(privacyProjected[key], prefs, depth + 1, preservePresentationLabels || key === 'browserForm');
  }
  return output;
}

/**
 * Redact a voice tool-result (or argument) value for the provider boundary. Strips session
 * summaries and pending permission identifiers per the supplied prefs, then delegates path-like
 * string/key redaction to the canonical {@link redactVoicePathLikeData} owner. This is the only
 * redaction applied to provider-bound tool results — no per-tool redaction path should exist.
 */
export function redactVoiceToolResultValue(value: unknown, prefs: VoiceToolResultRedactionPrefs): unknown {
  return redactVoiceToolResultValueWithClassification(value, prefs, false);
}

function redactVoiceToolResultValueWithClassification(
  value: unknown,
  prefs: VoiceToolResultRedactionPrefs,
  preservePresentationLabels: boolean,
  preserveSchemaFieldPaths = false,
  catalogMetadata?: 'settingsDeclarations',
): unknown {
  const resolvedPrefs: VoiceToolResultRedactionPrefs = {
    shareFilePaths: prefs?.shareFilePaths === true,
    shareSessionSummary: prefs?.shareSessionSummary === true,
    sharePermissionRequests: prefs?.sharePermissionRequests === true,
  };
  const stripped = stripGatedKeys(value, resolvedPrefs, 0, preservePresentationLabels);
  return resolvedPrefs.shareFilePaths ? stripped : redactVoicePathLikeData(stripped, {
    preserveSchemaFieldPaths, catalogMetadata,
  });
}

function projectActionResultForProvider(value: unknown): Readonly<{ ok: true }> | Readonly<{
  ok: false; errorCode: string; errorMessage: string;
}> {
  const result = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
  if (result?.ok === true) return { ok: true };
  const rawErrorCode = result?.errorCode;
  const hostErrorCode = PluginUiHostApiErrorCodeV1Schema.safeParse(rawErrorCode);
  const errorCode = typeof rawErrorCode === 'string'
    && ACTION_RESULT_HANDLER_ERROR_CODES.has(rawErrorCode)
    ? rawErrorCode
    : hostErrorCode.success
      ? hostErrorCode.data
      : null;
  if (result?.ok === false && errorCode) {
    return {
      ok: false,
      errorCode,
      errorMessage: errorCode,
    };
  }
  return {
    ok: false,
    errorCode: 'internal_error',
    errorMessage: 'internal_error',
  };
}

function projectAccountRequestForProvider(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Readonly<Record<string, unknown>>;
  const request = record.request;
  if (!request || typeof request !== 'object' || Array.isArray(request)) return value;
  const { status, actionId, qualifiedActionId, summary } = request as Readonly<Record<string, unknown>>;
  // The decision the approval page offers (a failed check makes Approve an override),
  // without the checks' own results, subjects or reasons.
  const read = ApprovalRequestPublicReadSchema.safeParse(request);
  const automaticChecksDecision = read.success && 'automaticChecks' in read.data
    ? readApprovalAutomaticChecksDecision(read.data.automaticChecks)?.kind : undefined;
  // Request sharing admits its presentation and state. Voice still forces
  // raw tool-argument redaction, including previews and stored effect results.
  return { ...record, request: { status, summary,
    ...(actionId === undefined ? {} : { actionId }),
    ...(qualifiedActionId === undefined ? {} : { qualifiedActionId }),
    ...(automaticChecksDecision === undefined ? {} : { automaticChecksDecision }),
  } };
}

/** Words for the person: Voice tends to say a refusal as it stands, so it carries no instruction. */
function formatVoicePrivacyRefusal(): string {
  return `I can't see that, because sharing it with Voice is turned off. You can turn it on in Settings, Voice, ${t('settingsVoice.intents.privacy.title')}.`;
}

/** Told once as a call starts, so content the tools leave out never reads as missing. Empty while all of it is shared. */
export function formatVoiceWithheldContentNotice(prefs: VoiceToolResultRedactionPrefs): string {
  const off = [
    ...(prefs.shareRecentMessages === true ? [] : [t('settingsVoice.privacy.shareRecentMessages')]),
    ...(prefs.shareSessionSummary ? [] : [t('settingsVoice.privacy.shareSessionSummary')]),
    ...(prefs.sharePermissionRequests ? [] : [t('settingsVoice.privacy.sharePermissionRequests')]),
    ...(prefs.shareDeviceInventory === true ? [] : [t('settingsVoice.privacy.shareDeviceInventory')]),
  ];
  return off.length === 0 ? '' : `Turned off for Voice: ${off.map(name => `"${name}"`).join(', ')}. Tools leave that content out. When the person asks about it, say: "${formatVoicePrivacyRefusal()}" Do not retry, and do not ask a Session for it unless they ask you to.\n\n`;
}

const RUN_ACTIONS: ReadonlySet<string> = new Set(ACTION_ID_FAMILIES_V1.execution_run_control);
/** Where an answer about a Run carries what its agent wrote. */
const RUN_WORDS: ReadonlySet<string> = new Set(['latestToolResult', 'structuredMeta', 'reviewFindings', 'questionOffers', 'updatedToolResult']);
/** Where a step of a Workflow Run carries what it was given and what came out of it. */
const WORKFLOW_STEP_WORDS: ReadonlySet<string> = new Set([
  'input', 'output', 'result', 'replyOutcome', 'interaction', 'validationIssues', 'frameInputs', 'displayLabel',
]);

type IsRunWord = (key: string, record: Readonly<Record<string, unknown>>) => boolean;

// A turn's result is its answer. A Run's error keeps its code.
const isRunWord: IsRunWord = (key, record) => RUN_WORDS.has(key) || (key === 'result' && record.turnId !== undefined)
  || (key === 'message' && record.code !== undefined);

// The definition uses the same names for what its author wrote, so only the Run's own result, summary and event values count.
const isWorkflowRunWord: IsRunWord = (key, record) => key === 'skippedSummary' || (key === 'result' && record.run !== undefined)
  || (key === 'value' && record.event !== undefined && record.path !== undefined);

const isWorkflowStepWord: IsRunWord = (key, record) => WORKFLOW_STEP_WORDS.has(key) || (key === 'message' && record.code !== undefined)
  || (record.kind === 'decision' && (key === 'value' || key === 'reason'));

/** Leaves out what an agent wrote, wherever the answer holds its Run, and keeps how far the Run is. */
function dropRunWords(value: unknown, isOuterWord: IsRunWord): unknown {
  if (Array.isArray(value)) {
    const kept = value.map(entry => dropRunWords(entry, isOuterWord));
    return kept.some((entry, index) => entry !== value[index]) ? kept : value;
  }
  const record = readResultRecord(value);
  const isWord = record.kind === 'happier.workflow-progress.v1' ? isWorkflowStepWord : isOuterWord;
  let dropped = false;
  const kept = Object.entries(record).flatMap(([key, entry]) => {
    if (entry != null && isWord(key, record)) {
      dropped = true;
      return [];
    }
    const rest = dropRunWords(entry, isWord);
    dropped ||= rest !== entry;
    return [[key, rest] as const];
  });
  return dropped ? Object.fromEntries(kept) : value;
}

/** Session text in results that also carry something Voice may have: the words go, and the result says so. */
function withholdSessionText(actionId: string, value: unknown): unknown {
  const result = readResultRecord(value);
  if (actionId === MEMORY_SEARCH_ACTION_ID && Array.isArray(result.hits)) {
    // A saved document is not Session text.
    return { ...result, hits: result.hits.map(hit => {
      const { summary: _summary, messages, ...place } = readResultRecord(hit);
      return place.type === 'artifact' ? hit : { ...place,
        ...(Array.isArray(messages) ? { messages: messages.map(message => {
          const { text: _text, ...at } = readResultRecord(message);
          return at;
        }) } : {}), withheld: formatVoicePrivacyRefusal() };
    }) };
  }
  const isWord = RUN_ACTIONS.has(actionId) || isIntentRunStartActionIdV1(actionId) ? isRunWord
    : isWorkflowRunActionIdV1(actionId) || actionId === WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1 ? isWorkflowRunWord : null;
  if (isWord) {
    const kept = dropRunWords(value, isWord);
    return kept === value ? value : { ...readResultRecord(kept), withheld: formatVoicePrivacyRefusal() };
  }
  const { text, partialText, ...outcome } = readResultRecord(result.outcome);
  return text === undefined && partialText === undefined ? value
    : { ...result, outcome: { ...outcome, withheld: formatVoicePrivacyRefusal() } };
}

export function isVoiceToolResultBlockedByPrivacy(
  toolName: string,
  prefs: VoiceToolResultRedactionPrefs,
): boolean {
  const spec = findVoiceExecutionActionSpecByName(toolName);
  const actionId = spec?.id ?? toolName;
  if (prefs?.currentUiContextMode === 'off' && isCurrentUiContextPrivacyAction(actionId, spec)) return true;
  if (prefs?.sharePermissionRequests !== true && accountRequestReadActions.has(actionId)) return true;
  if (prefs?.shareDeviceInventory !== true && isInventoryPrivacyVoiceToolName(actionId)) return true;
  if (prefs?.shareRecentMessages !== true && isRecentMessagesPrivacyVoiceToolName(actionId)) return true;
  return false;
}

/** Session text these reads carry under names that mean something else in other results. Addresses stay. */
function projectMountedReadForProvider(actionId: string, value: unknown, prefs: VoiceToolResultRedactionPrefs): unknown {
  const result = readResultRecord(value);
  if (!Array.isArray(result.items)) return value;
  const shareSummary = prefs?.shareSessionSummary === true;
  return { ...result, items: result.items.map(item => {
    if (actionId === SESSION_WORK_GET_ACTION_ID_V1) {
      // A sub-agent's facts line is its task.
      const { facts: _facts, ...work } = readResultRecord(item);
      return shareSummary ? item : work;
    }
    // An Inbox row names its source with its title, and a Session row's context is its folder.
    const { context, source, ...row } = readResultRecord(item);
    const { displayName: _displayName, ...address } = readResultRecord(source);
    return { ...row, source: shareSummary ? source : address,
      ...(shareSummary && (prefs?.shareFilePaths === true || address.kind !== 'session') ? { context } : {}) };
  }) };
}

function readResultRecord(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

function compactSessionAwarenessRow(value: unknown, projectionVersion: unknown): unknown {
  const session = readResultRecord(value);
  if (typeof session.sessionId !== 'string') return value;
  const row = { ...session };
  if (row.v === projectionVersion) delete row.v;
  if (row.encryption === 'ready') delete row.encryption;
  if (row.availability === 'complete') delete row.availability;
  const origin = readResultRecord(row.origin);
  if (origin.kind === 'none' && Object.keys(origin).length === 1) delete row.origin;
  const address = readResultRecord(row.address);
  if (address.sessionId === row.sessionId && typeof address.serverId === 'string') {
    const { sessionId: _sessionId, ...home } = address;
    row.address = home;
  }
  const workspace = readResultRecord(row.workspace);
  if (workspace.path === REDACTED_PATH_TOKEN) {
    const { path: _path, ...visibleWorkspace } = workspace;
    if (Object.keys(visibleWorkspace).length > 0) row.workspace = visibleWorkspace;
    else delete row.workspace;
  }
  const managed = readResultRecord(row.managedSessions);
  if (typeof managed.total === 'number') {
    const counts = Object.entries(managed)
      .filter(([, count]) => count !== 0 && count !== null);
    if (counts.length > 0) row.managedSessions = Object.fromEntries(counts);
    else delete row.managedSessions;
  }
  return row;
}

/**
 * Compact repeated data on delivery. Kept results can be redacted again and need their full shape.
 */
export function compactVoiceToolResultForProvider(actionId: string, value: unknown, wrapped: boolean): unknown {
  if (actionId === BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1) {
    if (!wrapped) return projectAgentBrowserSnapshot(value);
    const outer = readResultRecord(value);
    const result = projectAgentBrowserSnapshot(outer.result);
    return result === outer.result ? value : { ...outer, result };
  }
  if (actionId !== SESSION_LIST_ACTION_ID_V1) return value;
  const outer = readResultRecord(value);
  const body = wrapped ? readResultRecord(outer.result) : outer;
  if (body.view !== SESSION_LIST_AWARENESS_VIEW_V1 || !Array.isArray(body.sessions)) return value;
  const compact = { ...body, sessions: body.sessions.map(row => compactSessionAwarenessRow(row, body.projectionVersion)) };
  return wrapped ? { ...outer, result: compact } : compact;
}

function isSpeakableLabel(label: unknown, prefs: VoiceToolResultRedactionPrefs): label is string {
  // A scrubbed label is not a usable retry operand. Omit it rather than reading back a path token.
  return typeof label === 'string' && label.trim().length > 0
    && (prefs.shareFilePaths === true || redactVoicePathLikeString(label) === label);
}

function projectModelChoices(value: unknown, prefs: VoiceToolResultRedactionPrefs) {
  if (prefs.shareDeviceInventory !== true || !Array.isArray(value)) return [];
  const options = value.flatMap(option => {
    const parsed = ActionInputOptionSchema.safeParse(option);
    return parsed.success ? [parsed.data] : [];
  });
  // Local effect custody retains the provider projection and projects again
  // at delivery, where the person may have withdrawn file-path sharing.
  const choices = options.length > 0 ? projectSpokenSpawnModelChoices(options) : value.flatMap(option => {
    const { label, needsModelPicker, ...privateFields } = readResultRecord(option);
    if (typeof label !== 'string' || Object.keys(privateFields).length > 0) return [];
    return [needsModelPicker === true ? { label, needsModelPicker: true as const } : { label }];
  });
  return choices.filter(({ label }) => isSpeakableLabel(label, prefs));
}

function projectModelPaging(result: Readonly<Record<string, unknown>>) {
  const hasMore = typeof result.nextCursor === 'string' && result.nextCursor.length > 0
    ? true
    : result.hasMore;
  const totalCount = result.totalCount;
  return {
    ...(typeof hasMore === 'boolean' ? { hasMore } : {}),
    ...(typeof totalCount === 'number' && Number.isSafeInteger(totalCount) && totalCount >= 0 ? { totalCount } : {}),
  };
}

function projectConnectedServiceLabel(label: unknown, id: string, prefs: VoiceToolResultRedactionPrefs) {
  return isSpeakableLabel(label, prefs) && label !== id && !label.includes('@') ? { label } : {};
}

function projectConnectedServicesList(value: unknown, prefs: VoiceToolResultRedactionPrefs): unknown {
  const result = readResultRecord(value);
  if (result.ok === false) {
    const code = result.errorCode;
    if (code === 'unknown_agent' || code === 'action_home_not_found') {
      return projectActionFailureForAgentV1({ ok: false, errorCode: code, error: code }, {
        actionId: SESSION_SPAWN_CONNECTED_SERVICES_LIST_ACTION_ID_V1,
      });
    }
    const hostCode = PluginUiHostApiErrorCodeV1Schema.safeParse(code);
    const errorCode = hostCode.success ? hostCode.data : 'action_failed';
    return { ok: false, errorCode, error: errorCode };
  }
  const supportedServiceIds = Array.isArray(result.supportedServiceIds)
    ? result.supportedServiceIds.filter((id): id is string => typeof id === 'string' && !id.includes('@'))
    : [];
  // The existing launch resolver still requires a qualified profile or group
  // selector. Membership, provider identity, and other presentation fields
  // are irrelevant to that selection.
  const projectOptions = (options: unknown, idKey: 'profileId' | 'groupId') => {
    const byService = readResultRecord(options);
    return Object.fromEntries(supportedServiceIds.flatMap(serviceId => {
      const rows = byService[serviceId];
      if (!Array.isArray(rows)) return [];
      return [[serviceId, rows.flatMap(row => {
        const record = readResultRecord(row);
        const id = record[idKey];
        if (typeof id !== 'string' || !id || id.includes('@')
          || (prefs.shareFilePaths !== true && redactVoicePathLikeString(id) !== id)) return [];
        const status = record.status;
        const knownStatus = idKey === 'profileId'
          ? status === 'unsupported_kind' || ConnectedServiceCredentialHealthStatusV1Schema.safeParse(status).success
          : status === 'ready' || status === 'needs_members' || status === 'exhausted';
        return [{
          [idKey]: id,
          ...projectConnectedServiceLabel(record.label, id, prefs),
          ...(knownStatus ? { status } : {}),
        }];
      })]];
    }));
  };
  return {
    ...(result.ok === true ? { ok: true } : {}),
    supportedServiceIds,
    profileOptionsByServiceId: projectOptions(result.profileOptionsByServiceId, 'profileId'),
    groupOptionsByServiceId: projectOptions(result.groupOptionsByServiceId, 'groupId'),
  };
}

function projectModelList(value: unknown, prefs: VoiceToolResultRedactionPrefs): unknown {
  const result = readResultRecord(value);
  if (result.ok === false) {
    const errorCode = typeof result.errorCode === 'string' ? result.errorCode : 'action_failed';
    return redactVoiceToolResultValue({ ok: false, errorCode, error: errorCode }, prefs);
  }
  const status = result.ok === true ? { ok: true } : {};
  if (result.source === 'auto' || result.source === 'explicit') {
    return { ...status, source: result.source,
      ...(isSpeakableLabel(result.title, prefs) ? { title: result.title } : {}) };
  }
  const labels = (rows: unknown, key: 'label' | 'title') => Array.isArray(rows) ? rows.flatMap(row => {
    const label = readResultRecord(row)[key];
    return isSpeakableLabel(label, prefs) ? [{ [key]: label }] : [];
  }) : [];
  const catalog = readResultRecord(result.scmDiffSummaryCatalog);
  return {
    ...status,
    items: labels(result.items, 'label'),
    ...projectModelPaging(result),
    ...(result.scmDiffSummaryCatalog === undefined ? {} : {
      scmDiffSummaryCatalog: { profiles: labels(catalog.profiles, 'title'), automaticProfiles: labels(catalog.automaticProfiles, 'title'),
        ...(catalog.unavailableReason === 'account_metadata_unavailable' ? { unavailableReason: catalog.unavailableReason } : {}) },
    }),
    ...(result.source === 'preflight' || result.source === 'static' || result.source === 'dynamic' || result.source === 'unavailable'
      ? { source: result.source } : {}),
    ...(typeof result.supportsFreeform === 'boolean' ? { supportsFreeform: result.supportsFreeform } : {}),
    ...(result.unavailable === true ? { unavailable: true } : {}),
    ...(result.refreshError === true ? { refreshError: true } : {}),
  };
}

/** A list of the Runs of all Sessions names the computer of each when there are several. */
function withoutMachineLabels(runs: readonly unknown[]): unknown[] {
  return runs.map(entry => {
    const { machineId: _machineId, machineLabel: _machineLabel, ...run } = readResultRecord(entry);
    return run;
  });
}

/** Voice status carries person-facing failure copy. The provider only needs closed recovery facts. */
function projectVoiceAttemptForProvider(value: unknown): unknown {
  const result = readResultRecord(value);
  const voice = readResultRecord(result.voice);
  if (voice.presentation === undefined) return value;

  const presentation = readResultRecord(voice.presentation);
  const kind = VoiceAttemptFailureKindSchema.safeParse(presentation.failureKind);
  const action = VoiceAttemptRecoveryActionSchema.safeParse(readResultRecord(presentation.recovery).action);
  const controls = [
    'attemptId', 'surfaceState', 'live', 'muted', 'canStart', 'canStop', 'canMute',
    'canCommitInput', 'canDismissFailedAttempt', 'canDismissEnded',
  ] as const;
  return { ...result, voice: { ...voice, presentation: {
    ...Object.fromEntries(controls.filter(key => presentation[key] !== undefined).map(key => [key, presentation[key]])),
    failureKind: kind.success ? kind.data : null,
    recovery: action.success ? { action: action.data } : null,
  } } };
}

function projectVoiceTeamCatalogFailure(value: unknown, prefs: VoiceToolResultRedactionPrefs) {
  if (prefs?.shareDeviceInventory !== true) return {};
  const cause = ActionFailureCauseV1Schema.safeParse(value);
  if (!cause.success) return {};
  const { phase, errorClass, errorCode, httpStatus } = cause.data;
  return { teamCatalogFailureCause: { phase, errorClass, errorCode, httpStatus } };
}

export function redactVoiceToolResultForProvider(
  toolName: string,
  value: unknown,
  prefs: VoiceToolResultRedactionPrefs,
): unknown {
  if (isVoiceToolResultBlockedByPrivacy(toolName, prefs)) {
    return {
      ok: false,
      errorCode: 'privacy_disabled',
      errorMessage: formatVoicePrivacyRefusal(),
    };
  }
  const actionId = findVoiceExecutionActionSpecByName(toolName)?.id ?? toolName;
  if (actionResultActions.has(actionId)) {
    return projectActionResultForProvider(value);
  }
  let resultRecord = readResultRecord(value);
  if (resultRecord.kind === 'fanout' && Array.isArray(resultRecord.results)) {
    return { ...(resultRecord.ok === true ? { ok: true } : {}), kind: 'fanout', results: resultRecord.results.map(entry => {
      const { target, result } = readResultRecord(entry);
      return { target, result: redactVoiceActionExecutionResultForProvider(actionId, result, prefs) };
    }) };
  }
  if (actionId === SCM_CHANGE_DISCARD_ACTION_ID_V1 && resultRecord.ok === false) {
    const { candidates, ...details } = readResultRecord(resultRecord.details);
    if (Array.isArray(candidates) && candidates.length > 1) {
      const paths = candidates.map(candidate => readResultRecord(candidate).path);
      if (prefs?.shareFilePaths === true && paths.every(path => typeof path === 'string')) {
        const choices = new Intl.ListFormat('en', { type: 'disjunction' }).format(paths);
        value = { ...resultRecord, details: { ...details, candidates,
          explanation: `Ask which changed file they mean: ${choices}. Use the full paths exactly as listed.`,
        } };
      } else {
        value = { ...resultRecord, details: { ...details,
          explanation: 'More than one changed file matches. File paths are hidden. Ask the person for the repository-relative path without suggesting any paths.',
        } };
      }
    }
  }
  if (actionId === SESSION_LIST_ACTION_ID_V1 && prefs?.shareDeviceInventory !== true) {
    if (resultRecord.ok === false && Object.hasOwn(readResultRecord(resultRecord.details), 'homes')) {
      const { homes: _homes, ...details } = readResultRecord(resultRecord.details);
      value = resultRecord = { ...resultRecord, details };
    } else if (Object.hasOwn(resultRecord, 'homes')) {
      const { homes: _homes, ...page } = resultRecord;
      value = resultRecord = page;
    }
  }
  const workflowStart = actionId === WORKFLOW_RUN_START_ACTION_ID_V1;
  if (resultRecord.ok === false && (resultRecord.errorCode === 'action_disabled'
    || workflowStart && resultRecord.errorCode === 'invalid_input')) {
    const key = typeof resultRecord.error === 'string' ? 'error' : 'errorMessage';
    const error = resultRecord[key];
    const projected = projectActionFailureForAgentV1({
      ok: false, errorCode: resultRecord.errorCode,
      error: typeof error === 'string' ? error : resultRecord.errorCode, details: resultRecord.details,
    }, { actionId: workflowStart ? WORKFLOW_RUN_START_ACTION_ID_V1 : undefined });
    if (projected.error !== error) {
      resultRecord = { ...resultRecord, [key]: projected.error };
      value = resultRecord;
    }
  }
  if (Object.hasOwn(resultRecord, 'voiceApprovalGuidance')) {
    const { ask, body } = splitVoiceApprovalAsk(resultRecord);
    value = body.ok === true ? { ...body, ...ask } : body;
  }
  if (prefs?.shareRecentMessages !== true) value = withholdSessionText(actionId, value);
  if (actionId === SESSION_STATUS_GET_ACTION_ID_V1 && prefs?.sharePermissionRequests !== true && resultRecord.ok !== false) {
    const { pendingRequests: _pendingRequests, triggeringPendingRequest: _triggeringPendingRequest, ...status } = readResultRecord(value);
    value = status;
    if (status.agentState != null) {
      const { pendingRequestsCount: _pendingRequestsCount, ...agentState } = readResultRecord(status.agentState);
      value = { ...status, agentState };
    }
  }
  const optionsLookup = actionId === ACTION_OPTIONS_RESOLVE_ACTION_ID_V1;
  if (optionsLookup || actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) {
    const result = readResultRecord(value);
    const { errorCode } = result;
    // Direct delivery uses errorMessage and wrapped Actions use error. Both
    // carry the same failure code and details; neither error string is allowed out.
    if (result.ok === false && (errorCode === 'provider_model_ambiguous' || errorCode === 'provider_model_not_found')) {
      const details = readResultRecord(result.details);
      return { ok: false, errorCode, error: errorCode, details: {
        candidates: projectModelChoices(details.candidates, prefs),
        ...(errorCode === 'provider_model_not_found' && prefs?.shareDeviceInventory === true && details.teamCatalogReason === 'unavailable'
          ? { teamCatalogReason: 'unavailable', ...projectVoiceTeamCatalogFailure(details.teamCatalogFailureCause, prefs) } : {}),
      } };
    }
    if (optionsLookup) {
      const { optionsSourceId } = result;
      const source = typeof optionsSourceId === 'string' ? optionsSourceId : '';
      const spawnModelField = result.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && result.fieldPath === 'modelSelection';
      if (prefs?.shareDeviceInventory !== true && (INVENTORY_OPTIONS_SOURCE_IDS.has(source) || spawnModelField)) {
        return { ok: false, errorCode: 'privacy_disabled', errorMessage: formatVoicePrivacyRefusal() };
      }
      if (source === EXECUTION_RUN_ID_INPUT_OPTIONS_SOURCE_ID && prefs?.shareDeviceInventory !== true && Array.isArray(result.executionRunDetails)) {
        value = { ...result, executionRunDetails: withoutMachineLabels(result.executionRunDetails) };
      }
      const modelSource = MODEL_OPTIONS_SOURCE_IDS.has(source);
      if (modelSource || spawnModelField) {
        return {
          ...(result.ok === true ? { ok: true } : {}),
          ...(modelSource ? { optionsSourceId } : { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, fieldPath: 'modelSelection' }),
          options: projectModelChoices(result.options, prefs),
          ...projectModelPaging(result),
          ...projectVoiceTeamCatalogFailure(result.teamCatalogFailureCause, prefs),
        };
      }
      if (source === CONNECTED_SERVICES_OPTIONS_SOURCE_ID) {
        // This producer flattens a profile into a selector and may use the
        // provider email as the option label when no authored label exists.
        return {
          ...(result.ok === true ? { ok: true } : {}),
          optionsSourceId: source,
          options: Array.isArray(result.options) ? result.options.flatMap(option => {
            const { value, label } = readResultRecord(option);
            if (typeof value !== 'string' || value.includes('@')) return [];
            const fallbackLabel = value.replace(':profile:', ':');
            return [{ value, ...projectConnectedServiceLabel(label, fallbackLabel, prefs) }];
          }) : [],
        };
      }
    }
  }
  const { runs } = readResultRecord(value);
  if (actionId === EXECUTION_RUN_LIST_ACTION_ID && prefs?.shareDeviceInventory !== true && Array.isArray(runs)) {
    value = { ...readResultRecord(value), runs: withoutMachineLabels(runs) };
  }
  if (actionId === SESSION_SPAWN_CONNECTED_SERVICES_LIST_ACTION_ID_V1) {
    return projectConnectedServicesList(value, prefs);
  }
  if (actionId === AGENT_MODELS_LIST_ACTION_ID_V1) {
    return projectModelList(value, prefs);
  }
  if (actionId === INBOX_GET_ACTION_ID_V1 || actionId === SESSION_WORK_GET_ACTION_ID_V1) {
    value = projectMountedReadForProvider(actionId, value, prefs);
  }
  if (actionId === FILE_VIEW_GET_ACTION_ID_V1 && resultRecord.ok !== false) {
    const { tabId, changesScope, mode, blame } = resultRecord;
    const { kind } = readResultRecord(changesScope);
    return { mode, blame, ...(kind ? { changesScope: { kind } } : {}),
      ...(prefs?.shareFilePaths === true ? { tabId } : {}) };
  }
  return redactVoiceToolResultValueWithClassification(
    accountRequestReadActions.has(actionId) ? projectAccountRequestForProvider(value) : projectVoiceAttemptForProvider(value),
    prefs,
    actionId === CURRENT_UI_CONTEXT_READ_ACTION_ID || declarationLabelActions.has(actionId)
      || actionCatalogActions.has(actionId) || accountRequestReadActions.has(actionId)
      // What stands on a page or window the person shared is not a Session's summary.
      || isBrowserVoiceActionIdV1(actionId) || isComputerVoiceShareActionId(actionId),
    actionCatalogActions.has(actionId),
    actionId === SETTINGS_LIST_ACTION_ID_V1 ? 'settingsDeclarations' : undefined,
  );
}

/** Preserve the MCP-compatible transport envelope while applying the target's policy. */
export function redactVoiceActionExecutionResultForProvider(
  toolName: string,
  value: unknown,
  prefs: VoiceToolResultRedactionPrefs,
): unknown {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : null;
  if (isVoiceToolResultBlockedByPrivacy(toolName, prefs)) {
    return { ok: false, errorCode: 'privacy_disabled', error: formatVoicePrivacyRefusal() };
  }
  const actionId = findVoiceExecutionActionSpecByName(toolName)?.id ?? toolName;
  if (actionResultActions.has(actionId)) {
    const projected = projectActionResultForProvider(value);
    return projected.ok ? { ok: true, result: projected }
      : { ok: false, errorCode: projected.errorCode, error: projected.errorCode };
  }
  if (record?.ok === true) {
    const result = redactVoiceToolResultForProvider(toolName, record.result, prefs);
    const body = readResultRecord(result);
    if (body.errorCode === 'privacy_disabled') {
      return { ok: false, errorCode: 'privacy_disabled', error: formatVoicePrivacyRefusal() };
    }
    // Local effect custody can project the same result again for the next turn.
    const nestedAsk = splitVoiceApprovalAsk(readResultRecord(record.result)).ask;
    const ask = nestedAsk.voiceApprovalGuidance ? nestedAsk : splitVoiceApprovalAsk(record).ask;
    // A skipped or unchecked Automation is the person's to hear; only the typed notice passes.
    const automationNotices = Array.isArray(record.automationNotices) ? record.automationNotices.flatMap(notice => {
      const parsed = ActionAutomationNoticeV1Schema.safeParse(notice);
      return parsed.success ? [parsed.data] : [];
    }) : [];
    return { ok: true, result: ask.voiceApprovalGuidance ? { ...body, ...ask } : result,
      ...(automationNotices.length ? { automationNotices } : {}) };
  }
  return redactVoiceToolResultForProvider(toolName, value, prefs);
}
