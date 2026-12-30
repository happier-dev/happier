import { isPluginError } from '@happier-dev/plugin-sdk';
import { hasClaudeSystemLocalCommandStdout } from '../../../transcripts/visibility.js';
import { parseSpecialCommand } from '@happier-dev/plugin-sdk/sessions';
import { readClaudeProviderIdentityValue, readClaudeTranscriptProviderSessionId } from '../../../../protocol/providerIdentity.js';
import { sessionStartKeepsConversation } from '../../../hooks/sessionStart.js';
import { isSidechainSessionHook, isClaudeSidechainRuntimeEvidence } from '../../../hooks/sidechain.js';
import type {
  AgentSessionHooksService,
  AgentSessionHostServices,
  AgentTranscriptFileFollowInput,
  AgentTranscriptFileFollowHandle,
  AgentTranscriptFileFollowService,
} from '@happier-dev/plugin-sdk/agents/runtime';

import {
  classifyClaudeNativeTranscriptRow,
  type ClaudeNativeTranscriptRowClassification,
} from '../../../transcripts/nativeSemanticProjection.js';
import { mapClaudeUnifiedTranscriptLifecyclePayload } from './lifecycleEvents.js';
import { createClaudeTaskNotificationToolResultProjector, readClaudeTaskLifecycleEnvelope } from '../../../transcripts/taskNotification.js';
import { parseRawJsonLinesObject, parseRawJsonLinesLine } from '../../../transcripts/parseRawJsonLines.js';
import { createClaudeJsonlResetReplaySuppressor, readClaudeJsonlRowTimestampMs } from '../../../transcripts/jsonlReplaySuppression.js';
import type { RawJSONLines } from '../../../transcripts/rawJsonLines.js';
import { readClaudeTypedPrompt } from '../../remote/sdk/localTerminalTurn.js';
import type { ClaudeRuntimeLogger } from '../../dependencies.js';
import type { ClaudeSourceTranscriptObservation } from '../../providerEvents.js';

export const CLAUDE_UNIFIED_TRANSCRIPT_FINAL_DRAIN_TIMEOUT_MS = 750;

type ProviderTranscriptContext = Readonly<{
  agentRuntime: Readonly<{
    sessionHooks: Pick<AgentSessionHooksService, 'publishProviderTranscript'>;
    transcripts: Readonly<{
      fileFollow: Pick<AgentTranscriptFileFollowService, 'follow'>;
      followSource?: AgentSessionHostServices['transcripts']['followSource'];
    }>;
  }>;
  logger: Pick<ClaudeRuntimeLogger, 'debug' | 'warn'>;
}>;

export type ClaudeUnifiedProviderTranscriptPublisher = Readonly<{
  readSourceFollowReadiness():
    | Readonly<{ status: 'unbound' | 'pending' | 'ready' }>
    | Readonly<{ status: 'failed'; error: Error }>;
  recoverSourceFollow(): Promise<void>;
  bindFromSessionHook(providerSessionId: string, payload: Readonly<Record<string, unknown>>): Promise<ClaudeUnifiedProviderTranscriptBindResult>;
  bindKnownLiveTranscript(input: Readonly<{
    providerSessionId: string;
    transcriptPath: string;
    startAt?: TranscriptFileFollowStartAtV1;
  }>): Promise<ClaudeUnifiedProviderTranscriptBindResult>;
  observeSourceTranscript(input: ClaudeSourceTranscriptObservation): Promise<void>;
  drainNow(): Promise<void>;
  drainEndedTranscript(): Promise<ClaudeEndedTranscript | undefined>;
  dispose(options?: Readonly<{ drainTimeoutMs?: number }>): Promise<void>;
}>;

export type ClaudeEndedTranscript = Readonly<{
  binding: ClaudeUnifiedProviderTranscriptAcceptedBinding;
  complete: boolean;
}>;

export type ClaudeTranscriptPromptEvidence = Readonly<{
  binding: ClaudeUnifiedProviderTranscriptAcceptedBinding;
  type: 'enqueue' | 'accepted';
  text: string;
  observedAtMs: number;
}>;

export type ClaudeUnifiedProviderTranscriptPublisherParams = Readonly<{
  ctx: ProviderTranscriptContext;
  historicalProviderSessionId?: string;
  onSourceFollowFailure?: (error: Error) => void;
  onPromptEvidence?: (evidence: ClaudeTranscriptPromptEvidence) => void;
  onProveTranscriptIdentity?: (binding: ClaudeUnifiedProviderTranscriptAcceptedBinding) => void;
  onPublishPayload?: (payload: ClaudeProviderTranscriptPayload) => void | Promise<void>;
  /**
   * Observes parsed raw transcript rows outside initial resume catch-up, before
   * the visibility filter drops `attachment`/`system` rows from the rendered
   * transcript. This is the single shared raw-row seam where derived work-state
   * sources (e.g. the native `/goal` source, which consumes `goal_status`
   * attachments + the system-init `slash_commands`) observe the stream without
   * disturbing the lifecycle/message-commit channel. File-follow observations
   * stay allocation-light and non-throwing; the ordered source also awaits
   * custody of replay-derived output.
   */
  onObserveRow?: (
    row: RawJSONLines,
    observation: Readonly<{
      providerSessionId: string;
      transcriptPath: string;
      historicalReplay: boolean;
      phase?: 'initial_replay';
      orderedSource?: true;
      projectedTaskResult?: RawJSONLines | null;
      projectedTaskResultHistorical?: boolean;
      publishHistorical?: ClaudeSourceTranscriptObservation['publishHistorical'];
    }>,
  ) => void | Promise<void>;
  /** A live row of the ordered source, after everything it reports about turns was handled. Queued text comes here too. */
  onSourceRowSettled?: (
    row: RawJSONLines,
    publishHistorical: ClaudeSourceTranscriptObservation['publishHistorical'],
  ) => void | Promise<void>;
}>;

type TranscriptBinding = Readonly<{
  providerSessionId: string;
  transcriptPath: string;
  queuedCommandEvidence: NativeQueuedCommandEvidenceState;
  localCommandCaveatUuids: Set<string>;
  localCommandInputUuids: Map<string, 'compact' | 'immediate'>;
  observedSourceIds: Set<string>;
  taskNotificationProjector: ReturnType<typeof createClaudeTaskNotificationToolResultProjector>;
  sourceReplay: 'historical' | 'fresh';
}> & {
  sourceMaterialized: boolean;
  rawFollowIncomplete?: true;
  sourceFollowFailure: Error | null;
  sourceFollowHandle: Readonly<{ dispose(): Promise<void> }> | null;
  sourceFollowInFlight: Promise<void> | null;
};

type NativeQueuedCommandOperation = Readonly<{
  operation: 'enqueue' | 'remove';
  content: string | null;
  commandUuid: string | null;
  deliveryId: string | null;
  reason: string | null;
  sessionId: string;
}>;

type NativeQueuedCommandConsumption = Readonly<{
  prompt: string;
  sessionId: string;
  transcriptKey: string;
  commandUuid: string | null;
  deliveryId: string | null;
  row: Readonly<Record<string, unknown>>;
}>;

type NativeQueuedCommandCustody = {
  content: string;
  episodeOrder: number;
  removal: Readonly<{ sourceId: string; reason: string | null }> | null;
  commandUuid: string | null;
  deliveryId: string | null;
  consumption: NativeQueuedCommandConsumption | null;
  sessionId: string;
};

type NativeQueuedCommandEvidenceState = {
  custodyEpisodes: NativeQueuedCommandCustody[];
  consumedTranscriptKeys: Set<string>;
  nextEpisodeOrder: number;
};

export type ClaudeUnifiedProviderTranscriptAcceptedBinding = Readonly<{
  providerSessionId: string;
  transcriptPath: string;
}>;

export type ClaudeUnifiedProviderTranscriptBindResult =
  | Readonly<{ status: 'bound'; binding: ClaudeUnifiedProviderTranscriptAcceptedBinding }>
  | Readonly<{ status: 'unchanged'; binding: ClaudeUnifiedProviderTranscriptAcceptedBinding }>
  | Readonly<{ status: 'deferred'; binding: ClaudeUnifiedProviderTranscriptAcceptedBinding }>
  | Readonly<{ status: 'ignored' }>;

export type ClaudeProviderTranscriptPayload = Parameters<
  AgentSessionHooksService['publishProviderTranscript']
>[0];
type TranscriptFileFollowStartAtV1 = AgentTranscriptFileFollowInput['startAt'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isClaudeUnifiedPrimaryTranscriptRow(row: Readonly<Record<string, unknown>>, providerSessionId: string): boolean {
  return readClaudeTranscriptProviderSessionId(row) === providerSessionId
    && !isClaudeSidechainRuntimeEvidence(row) && !isSidechainSessionHook(row);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readHookEventName(payload: Readonly<Record<string, unknown>>): string | null {
  return readString(payload.hook_event_name)
    ?? readString(payload.hookEventName)
    ?? readString(payload.eventName);
}

function readTranscriptPath(payload: Readonly<Record<string, unknown>>): string | null {
  return readString(payload.transcript_path) ?? readString(payload.transcriptPath);
}

function toAcceptedBinding(binding: TranscriptBinding): ClaudeUnifiedProviderTranscriptAcceptedBinding {
  return {
    providerSessionId: binding.providerSessionId,
    transcriptPath: binding.transcriptPath,
  };
}

function normalizeFinalDrainTimeoutMs(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return CLAUDE_UNIFIED_TRANSCRIPT_FINAL_DRAIN_TIMEOUT_MS;
  }
  return Math.floor(value);
}

function readTurnId(row: Readonly<Record<string, unknown>>): string | undefined {
  return readString(row.uuid) ?? undefined;
}

function withOptionalTurnId<T extends Record<string, unknown>>(row: Readonly<Record<string, unknown>>, payload: T): T & { turnId?: string } {
  const turnId = readTurnId(row);
  return turnId ? { ...payload, turnId } : payload;
}

function withNativeBoundaryTurnId<T extends Record<string, unknown>>(
  classification: ClaudeNativeTranscriptRowClassification,
  payload: T,
): T & { turnId?: string } {
  const turnId = classification.nativeBoundary?.id ?? undefined;
  return turnId ? { ...payload, turnId } : payload;
}

function createBasePayload(params: Readonly<{
  providerSessionId: string;
  row: Readonly<Record<string, unknown>>;
}>): Pick<ClaudeProviderTranscriptPayload, 'providerSessionId' | 'providerPayload'> {
  return {
    providerSessionId: params.providerSessionId,
    providerPayload: params.row,
  };
}

function parseJsonRecord(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function createNativeQueuedCommandEvidenceState(): NativeQueuedCommandEvidenceState {
  return {
    custodyEpisodes: [],
    consumedTranscriptKeys: new Set(),
    nextEpisodeOrder: 0,
  };
}

function clearNativeQueuedCommandEvidence(state: NativeQueuedCommandEvidenceState): void {
  state.custodyEpisodes.length = 0;
  state.consumedTranscriptKeys.clear();
  state.nextEpisodeOrder = 0;
}

function readNativeQueuedCommandOperation(
  row: Readonly<Record<string, unknown>>,
): NativeQueuedCommandOperation | null {
  if (row.type !== 'queue-operation') return null;
  const operation = row.operation;
  if (operation !== 'enqueue' && operation !== 'remove') return null;
  const content = readClaudeProviderIdentityValue(row.content);
  const sessionId = readClaudeProviderIdentityValue(row.sessionId);
  const timestamp = readClaudeProviderIdentityValue(row.timestamp);
  const commandUuid = readClaudeProviderIdentityValue(row.commandUuid);
  const deliveryId = readClaudeProviderIdentityValue(row.deliveryId);
  const reason = readClaudeProviderIdentityValue(row.reason);
  if (!sessionId || !timestamp || (!content && (operation === 'enqueue' || (!commandUuid && !deliveryId)))) return null;
  if (!Number.isFinite(Date.parse(timestamp))) return null;
  return { operation, content, commandUuid, deliveryId, reason, sessionId };
}

function readNativeQueuedCommandConsumption(
  row: Readonly<Record<string, unknown>>,
): NativeQueuedCommandConsumption | null {
  if (row.type !== 'attachment' || row.isSidechain !== false) return null;
  const attachment = isRecord(row.attachment) ? row.attachment : null;
  const origin = isRecord(attachment?.origin) ? attachment.origin : null;
  const prompt = readClaudeProviderIdentityValue(attachment?.prompt);
  const sessionId = readClaudeProviderIdentityValue(row.sessionId);
  const transcriptUuid = readClaudeProviderIdentityValue(row.uuid);
  const parentUuid = readClaudeProviderIdentityValue(row.parentUuid);
  const timestamp = readClaudeProviderIdentityValue(row.timestamp);
  if (
    attachment?.type !== 'queued_command'
    || attachment.commandMode !== 'prompt'
    || origin?.kind !== 'human'
    || !prompt
    || !sessionId
    || !transcriptUuid
    || !parentUuid
    || !timestamp
    || !Number.isFinite(Date.parse(timestamp))
  ) return null;
  return {
    prompt,
    sessionId,
    transcriptKey: `uuid:${transcriptUuid}`,
    commandUuid: readClaudeProviderIdentityValue(attachment.source_uuid),
    deliveryId: readClaudeProviderIdentityValue(attachment.delivery_id),
    row,
  };
}

type NativeQueueIdentity = Readonly<{ commandUuid: string | null; deliveryId: string | null }>;

function nativeQueueIdentityCompatible(left: NativeQueueIdentity, right: NativeQueueIdentity): boolean {
  return !(left.commandUuid && right.commandUuid && left.commandUuid !== right.commandUuid)
    && !(left.deliveryId && right.deliveryId && left.deliveryId !== right.deliveryId);
}

function nativeQueueIdentityRank(left: NativeQueueIdentity, right: NativeQueueIdentity): number {
  return Number(Boolean(left.commandUuid && left.commandUuid === right.commandUuid))
    + Number(Boolean(left.deliveryId && left.deliveryId === right.deliveryId));
}

function observeNativeQueuedCommandOperation(params: Readonly<{
  binding: TranscriptBinding;
  operation: NativeQueuedCommandOperation;
  sourceId: string;
}>): NativeQueuedCommandCustody | null {
  const { binding, operation, sourceId } = params;
  if (operation.sessionId !== binding.providerSessionId) return null;
  const evidence = binding.queuedCommandEvidence;
  if (operation.operation === 'enqueue') {
    if (!operation.content) return null;
    evidence.custodyEpisodes.push({
      content: operation.content,
      episodeOrder: evidence.nextEpisodeOrder++,
      removal: null,
      commandUuid: operation.commandUuid,
      deliveryId: operation.deliveryId,
      consumption: null,
      sessionId: operation.sessionId,
    });
    return null;
  }

  // The host can replay this source row if acceptance publication failed. Retry the original
  // episode; different native queue rows can have byte-identical content and timestamps.
  const assigned = evidence.custodyEpisodes.find((custody) => custody.removal?.sourceId === sourceId);
  if (assigned) return assigned;
  const candidate = evidence.custodyEpisodes
    .filter((custody) => (
      (custody.removal === null || nativeQueueIdentityRank(custody, operation) > 0)
      && custody.sessionId === operation.sessionId
      && (operation.content === null || custody.content === operation.content)
      && nativeQueueIdentityCompatible(custody, operation)
    ))
    .sort((left, right) => nativeQueueIdentityRank(right, operation) - nativeQueueIdentityRank(left, operation)
      || left.episodeOrder - right.episodeOrder)[0];
  if (!candidate || candidate.removal !== null) return null;
  candidate.removal = { sourceId, reason: operation.reason };
  candidate.commandUuid ??= operation.commandUuid;
  candidate.deliveryId ??= operation.deliveryId;
  return candidate;
}

function prepareNativeQueuedCommandAcceptance(params: Readonly<{
  binding: TranscriptBinding;
  row: Readonly<Record<string, unknown>>;
  operationCustody: NativeQueuedCommandCustody | null;
}>): Readonly<{
  payload: ClaudeProviderTranscriptPayload;
  markPublished(): void;
}> | null {
  const evidence = params.binding.queuedCommandEvidence;
  const incomingConsumption = readNativeQueuedCommandConsumption(params.row);
  if (incomingConsumption && (incomingConsumption.sessionId !== params.binding.providerSessionId
    || evidence.consumedTranscriptKeys.has(incomingConsumption.transcriptKey))) return null;
  const custody = incomingConsumption
    ? evidence.custodyEpisodes
      .filter((candidate) => (
        candidate.content === incomingConsumption.prompt
        && candidate.sessionId === incomingConsumption.sessionId
        && nativeQueueIdentityCompatible(candidate, incomingConsumption)
      ))
      .sort((left, right) => nativeQueueIdentityRank(right, incomingConsumption) - nativeQueueIdentityRank(left, incomingConsumption)
        || left.episodeOrder - right.episodeOrder)[0]
    : params.operationCustody;
  if (!custody) return null;
  if (incomingConsumption) {
    custody.consumption = incomingConsumption;
    custody.commandUuid ??= incomingConsumption.commandUuid;
    custody.deliveryId ??= incomingConsumption.deliveryId;
  }
  const consumption = custody.consumption;
  const removal = custody.removal;
  if (!consumption || !removal) return null;
  // Claude can yield the attachment before deciding whether to consume the queue
  // entry. Cancellation and hook discard never establish accepted input custody.
  if (removal.reason === 'cleared_on_cancel' || removal.reason === 'dropped_by_hook') {
    evidence.consumedTranscriptKeys.add(consumption.transcriptKey);
    return null;
  }
  return {
    payload: withOptionalTurnId(consumption.row, {
      ...createBasePayload({
        providerSessionId: params.binding.providerSessionId,
        row: consumption.row,
      }),
      kind: 'queued_command',
      text: consumption.prompt,
    }),
    markPublished() {
      evidence.consumedTranscriptKeys.add(consumption.transcriptKey);
      const custodyIndex = evidence.custodyEpisodes.indexOf(custody);
      if (custodyIndex >= 0) evidence.custodyEpisodes.splice(custodyIndex, 1);
    },
  };
}

export function projectClaudeTranscriptRowToProviderPayload(params: Readonly<{
  providerSessionId: string;
  row: RawJSONLines;
  suppressPriorEraTurnClosure: boolean;
}>): ClaudeProviderTranscriptPayload | null {
  const classification = classifyClaudeNativeTranscriptRow(params.row);
  const normalizedRow = classification.row ?? params.row;
  const base = createBasePayload({
    providerSessionId: params.providerSessionId,
    row: normalizedRow,
  });
  const visibleBase = {
    ...(base.providerSessionId ? { providerSessionId: base.providerSessionId } : {}),
  };
  // Sidechain (subagent) rows are never parent provider-transcript evidence,
  // including sanitized compact/command rows. External Sessions may still render
  // those rows through its distinct direct-message contract.
  if (classification.sidechain) return null;
  if (readClaudeTaskLifecycleEnvelope(params.row)?.subtype === 'task_notification') return null;

  if (classification.content.kind === 'slash_command') {
    return withOptionalTurnId(normalizedRow, {
      ...visibleBase,
      kind: 'slash_command',
      text: classification.content.text,
    });
  }
  if (classification.content.kind === 'local_command_output') {
    return withOptionalTurnId(normalizedRow, {
      ...visibleBase,
      kind: 'local_command_output',
      text: classification.content.text,
    });
  }
  if (classification.visibility !== 'visible') return null;

  if (classification.lifecycle.kind === 'compact_boundary') {
    if (params.suppressPriorEraTurnClosure) return null;
    return withNativeBoundaryTurnId(classification, {
      ...base,
      kind: 'compact_boundary',
    });
  }

  if (classification.lifecycle.kind === 'assistant_api_error') {
    if (params.suppressPriorEraTurnClosure) return null;
    return withNativeBoundaryTurnId(classification, {
      ...base,
      kind: 'assistant_api_error',
    });
  }

  if (classification.lifecycle.kind === 'assistant_stop') {
    if (params.suppressPriorEraTurnClosure) return null;
    return withNativeBoundaryTurnId(classification, {
      ...base,
      kind: 'assistant_stop',
      stopReason: classification.lifecycle.stopReason,
    });
  }

  if (classification.lifecycle.kind === 'stop_hook_feedback') {
    return withOptionalTurnId(normalizedRow, {
      ...base,
      kind: 'stop_hook_feedback',
    });
  }

  if (classification.lifecycle.kind === 'text' || classification.lifecycle.kind === 'shell_input') {
    return withOptionalTurnId(normalizedRow, {
      ...base,
      kind: 'text',
      text: classification.lifecycle.text,
    });
  }

  return null;
}

export function createClaudeUnifiedProviderTranscriptPublisher(
  params: ClaudeUnifiedProviderTranscriptPublisherParams,
): ClaudeUnifiedProviderTranscriptPublisher {
  let binding: TranscriptBinding | null = null;
  let disposed = false;
  let followHandle: AgentTranscriptFileFollowHandle | null = null;
  let drainInFlight: Promise<void> | null = null;
  const resetReplaySuppressor = createClaudeJsonlResetReplaySuppressor();
  const initialResumeCatchUpBindings = new WeakSet<object>();
  const initialFileReplayBindings = new WeakSet<object>();

  function logDrainDeferred(error: unknown, activeBinding: TranscriptBinding | null = binding): void {
    params.ctx.logger.debug('[ClaudeUnifiedTerminal] transcript drain deferred', {
      error,
      ...(activeBinding ? {
        providerSessionId: activeBinding.providerSessionId,
        transcriptPath: activeBinding.transcriptPath,
      } : {}),
    });
  }

  async function emitPayload(payload: ClaudeProviderTranscriptPayload): Promise<void> {
    if (disposed) return;
    await params.onPublishPayload?.(payload);
    // Compaction boundaries and failures already have their own visible event producers.
    if (payload.kind !== 'compact_boundary' && payload.kind !== 'local_compaction_failed') {
      await params.ctx.agentRuntime.sessionHooks.publishProviderTranscript(payload);
    }
  }

  function proveTranscriptIdentity(activeBinding: TranscriptBinding, row: RawJSONLines): boolean {
    const primary = isClaudeUnifiedPrimaryTranscriptRow(row, activeBinding.providerSessionId);
    if (primary && !activeBinding.sourceMaterialized) {
      // The host can only admit the ordered source after Home commits the proven identity.
      activeBinding.sourceMaterialized = true;
      params.onProveTranscriptIdentity?.(toAcceptedBinding(activeBinding));
    }
    return primary;
  }

  async function observeRawRow(activeBinding: TranscriptBinding, row: RawJSONLines): Promise<void> {
    const catchingUpResume = initialResumeCatchUpBindings.has(activeBinding);
    // Explicit reopens still admit the saved identity before publishing replay proof.
    if (catchingUpResume && params.historicalProviderSessionId !== undefined) return;
    const primary = proveTranscriptIdentity(activeBinding, row);
    if (catchingUpResume) return;
    try {
      await params.onObserveRow?.(row, {
        providerSessionId: activeBinding.providerSessionId,
        transcriptPath: activeBinding.transcriptPath,
        historicalReplay: initialFileReplayBindings.has(activeBinding),
      });
    } catch (error) {
      params.ctx.logger.debug('[ClaudeUnifiedTerminal] transcript row observer failed (non-fatal)', { error });
    }
    if (primary) await ensureSourceFollow(activeBinding);
  }

  async function processLine(activeBinding: TranscriptBinding, rawLine: string): Promise<void> {
    // A closing file-follow may still deliver an already-buffered callback after a
    // trusted primary SessionStart rotates Claude's native session identity.
    if (disposed || binding !== activeBinding) return;
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) return;
    const rawRow = parseJsonRecord(line);
    if (rawRow && resetReplaySuppressor.shouldSuppress(rawRow)) {
      return;
    }
    if (!rawRow) activeBinding.rawFollowIncomplete = true;
    if (rawRow) {
      const nativeQueuedCommandOperation = readNativeQueuedCommandOperation(rawRow);
      const isQueuedCommandAttachment = rawRow.type === 'attachment'
        && isRecord(rawRow.attachment)
        && rawRow.attachment.type === 'queued_command';
      if (params.onPromptEvidence && !initialFileReplayBindings.has(activeBinding)
        && !initialResumeCatchUpBindings.has(activeBinding) && isClaudeUnifiedPrimaryTranscriptRow(rawRow, activeBinding.providerSessionId)) {
        const observedAtMs = readClaudeJsonlRowTimestampMs(rawRow);
        if (observedAtMs !== null) {
          const queued = nativeQueuedCommandOperation?.operation === 'enqueue' ? nativeQueuedCommandOperation.content : null;
          const classification = rawRow.type === 'user' ? classifyClaudeNativeTranscriptRow(rawRow) : null;
          const accepted = classification?.visibility === 'visible' && classification.lifecycle.kind === 'text'
            ? classification.lifecycle.text
            : isQueuedCommandAttachment
              ? readClaudeTypedPrompt(rawRow, activeBinding.providerSessionId)?.text
              : null;
          const text = accepted ?? queued;
          if (text) params.onPromptEvidence({
            binding: activeBinding, type: accepted ? 'accepted' : 'enqueue', text, observedAtMs,
          });
        }
      }
      if (activeBinding.sourceFollowFailure) return;
      if (nativeQueuedCommandOperation || isQueuedCommandAttachment) {
        await observeRawRow(activeBinding, rawRow as RawJSONLines);
        // Independent file-follow drives derived work state only. Acceptance is ordered by
        // the host after prior transcript rows have reached durable import custody.
        return;
      }
    }
    const row = parseRawJsonLinesLine(line);
    if (!row) {
      params.ctx.logger.debug('[ClaudeUnifiedTerminal] ignored invalid transcript row', {
        providerSessionId: activeBinding.providerSessionId,
        transcriptPath: activeBinding.transcriptPath,
      });
      return;
    }
    // Single shared raw-row seam: derived work-state sources observe every parsed
    // row (incl. `attachment`/`system`) before the visibility filter drops them.
    await observeRawRow(activeBinding, row);
    const payload = projectClaudeTranscriptRowToProviderPayload({
      providerSessionId: activeBinding.providerSessionId,
      row,
      suppressPriorEraTurnClosure: initialResumeCatchUpBindings.has(activeBinding),
    });
    if (payload && !isOrderedLifecyclePayload(payload)) await emitPayload(payload);
  }

  function isOrderedLifecyclePayload(payload: ClaudeProviderTranscriptPayload): boolean {
    return payload.kind === 'slash_command'
      || (typeof payload.providerSessionId === 'string'
        && mapClaudeUnifiedTranscriptLifecyclePayload(payload, payload.providerSessionId) !== null);
  }

  async function observeSourceTranscript(input: ClaudeSourceTranscriptObservation): Promise<void> {
    const activeBinding = binding;
    if (
      disposed || !activeBinding || activeBinding.sourceFollowFailure
      || (!activeBinding.sourceFollowHandle && !activeBinding.sourceFollowInFlight)
      || input.providerSessionId !== activeBinding.providerSessionId
      || !input.sourceId || activeBinding.observedSourceIds.has(input.sourceId)
      || !isRecord(input.row)
    ) return;
    const rowSessionId = readClaudeProviderIdentityValue(input.row.sessionId);
    if (rowSessionId && rowSessionId !== activeBinding.providerSessionId) return;
    if (input.phase === 'initial_replay') {
      const row = parseRawJsonLinesObject(input.row);
      if (row) {
        if (!activeBinding.sourceMaterialized) proveTranscriptIdentity(activeBinding, row);
        // Replay settles task results through the same ordered projector as live rows.
        const projectedTaskResult = activeBinding.taskNotificationProjector.project(row, undefined, activeBinding.providerSessionId);
        await params.onObserveRow?.(row, {
          providerSessionId: activeBinding.providerSessionId, transcriptPath: activeBinding.transcriptPath,
          historicalReplay: true, phase: 'initial_replay', publishHistorical: input.publishHistorical,
          ...(projectedTaskResult ? { projectedTaskResult: projectedTaskResult.message,
            projectedTaskResultHistorical: projectedTaskResult.historicalProviderSessionId !== undefined } : {}),
        });
      }
      activeBinding.observedSourceIds.add(input.sourceId);
      return;
    }
    await observeLiveSourceRow(activeBinding, input);
    const row = parseRawJsonLinesObject(input.row);
    if (row) await params.onSourceRowSettled?.(row, input.publishHistorical);
    activeBinding.observedSourceIds.add(input.sourceId);
  }

  async function observeLiveSourceRow(activeBinding: TranscriptBinding, input: ClaudeSourceTranscriptObservation): Promise<void> {
    if (!isRecord(input.row)) return;
    const operation = readNativeQueuedCommandOperation(input.row);
    const operationCustody = operation
      ? observeNativeQueuedCommandOperation({ binding: activeBinding, operation, sourceId: input.sourceId })
      : null;
    const acceptance = prepareNativeQueuedCommandAcceptance({ binding: activeBinding, row: input.row, operationCustody });
    if (acceptance) {
      await emitPayload(acceptance.payload);
      acceptance.markPublished();
      return;
    }
    if (operation) return;
    const row = parseRawJsonLinesObject(input.row);
    if (!row) return;
    if (!activeBinding.sourceMaterialized) proveTranscriptIdentity(activeBinding, row);
    const fact = readClaudeTaskLifecycleEnvelope(row);
    const projectedTaskResult = fact ? activeBinding.taskNotificationProjector.project(row) : null;
    await params.onObserveRow?.(row, {
      providerSessionId: activeBinding.providerSessionId, transcriptPath: activeBinding.transcriptPath,
      historicalReplay: false,
      orderedSource: true,
      publishHistorical: input.publishHistorical,
      ...(projectedTaskResult ? { projectedTaskResult: projectedTaskResult.message,
        projectedTaskResultHistorical: projectedTaskResult.historicalProviderSessionId !== undefined } : {}),
    });
    if (fact) {
      // The row observer publishes an unlinked hand-back as peer text; it is never a prompt or lifecycle row.
      if (fact.subtype === 'task_notification' || fact.subtype === 'handback' || projectedTaskResult) return;
    }
    const classification = classifyClaudeNativeTranscriptRow(row);
    if (!classification.sidechain && classification.lifecycle.kind === 'local_command_caveat') {
      const uuid = readString(row.uuid);
      if (uuid) activeBinding.localCommandCaveatUuids.add(uuid);
    }
    const command = classification.content.kind === 'slash_command' ? classification.content.text : null;
    const compact = command !== null && parseSpecialCommand(command).type === 'compact';
    const systemCommand = command !== null && row.type === 'system' && row.subtype === 'local_command';
    const immediate = classification.lifecycle.kind === 'shell_input' || command === '/clear';
    if (!classification.sidechain && (systemCommand || compact || immediate)) {
      const uuid = readString(row.uuid);
      const parentUuid = readString(row.parentUuid);
      // Older local invocations have a caveat parent. A system local-command row is itself native evidence.
      const linkedCaveat = parentUuid && activeBinding.localCommandCaveatUuids.delete(parentUuid);
      if (uuid && (systemCommand || linkedCaveat)) {
        activeBinding.localCommandInputUuids.set(uuid, compact ? 'compact' : 'immediate');
        if (systemCommand && !compact) {
          const observedAtMs = readClaudeJsonlRowTimestampMs(row);
          await emitPayload(withOptionalTurnId(row, {
            ...createBasePayload({ providerSessionId: activeBinding.providerSessionId, row }),
            kind: 'user_prompt',
            text: command,
            ...(observedAtMs === null ? {} : { observedAtMs }),
          }));
        }
      }
    }
    const isLocalOutput = classification.lifecycle.kind === 'shell_output'
      || classification.lifecycle.kind === 'local_command_stderr'
      || hasClaudeSystemLocalCommandStdout(row);
    if (!classification.sidechain && isLocalOutput) {
      const parentUuid = readString(row.parentUuid);
      const inputKind = parentUuid ? activeBinding.localCommandInputUuids.get(parentUuid) : undefined;
      const base = { providerSessionId: activeBinding.providerSessionId, row };
      if (inputKind === 'immediate') {
        await emitPayload(withOptionalTurnId(row, {
          ...createBasePayload(base),
          kind: 'local_command_completed',
        }));
      } else if (inputKind === 'compact' && classification.lifecycle.kind === 'local_command_stderr') {
        // The summary's child hooks can fail during retries. The linked stderr is the command's final result.
        await emitPayload({
          ...createBasePayload(base), kind: 'local_compaction_failed', text: classification.lifecycle.text,
        });
      }
      if (parentUuid && inputKind) activeBinding.localCommandInputUuids.delete(parentUuid);
    }
    const payload = projectClaudeTranscriptRowToProviderPayload({
      providerSessionId: activeBinding.providerSessionId,
      row,
      suppressPriorEraTurnClosure: false,
    });
    if (payload && isOrderedLifecyclePayload(payload)) await emitPayload(payload);
  }

  async function closeFollowHandle(
    handle: AgentTranscriptFileFollowHandle,
    options?: Parameters<AgentTranscriptFileFollowHandle['close']>[0],
    activeBinding: TranscriptBinding | null = binding,
  ): Promise<void> {
    try {
      await handle.close(options);
    } catch (error) {
      logDrainDeferred(error, activeBinding);
    }
  }

  async function drainEndedTranscript(): Promise<ClaudeEndedTranscript | undefined> {
    const activeBinding = binding;
    if (disposed || !activeBinding) return;
    let complete = false;
    try {
      await followHandle?.close({
        finalDrain: true,
        drainTimeoutMs: normalizeFinalDrainTimeoutMs(undefined),
        onEndedDrain: ended => { complete = ended; },
      });
    } catch (error) {
      logDrainDeferred(error, activeBinding);
    }
    if (!disposed && binding === activeBinding) {
      return { binding: activeBinding, complete: complete && !activeBinding.rawFollowIncomplete };
    }
  }

  async function drainNow(): Promise<void> {
    if (disposed || !followHandle) return;
    if (drainInFlight) return await drainInFlight;
    const activeBinding = binding;
    const handle = followHandle;
    drainInFlight = handle.drainNow().catch((error: unknown) => {
      logDrainDeferred(error, activeBinding);
    }).finally(() => {
      drainInFlight = null;
    });
    return await drainInFlight;
  }

  function noteSourceFollowFailure(activeBinding: TranscriptBinding, error: unknown): void {
    if (disposed || binding !== activeBinding) return;
    activeBinding.sourceFollowFailure = error instanceof Error ? error : new Error('Claude source transcript follow failed');
    params.onSourceFollowFailure?.(activeBinding.sourceFollowFailure);
  }

  async function attachFileFollow(
    activeBinding: TranscriptBinding,
    startAt: TranscriptFileFollowStartAtV1,
  ): Promise<boolean> {
    let handle: AgentTranscriptFileFollowHandle;
    try {
      handle = await params.ctx.agentRuntime.transcripts.fileFollow.follow({
        path: activeBinding.transcriptPath,
        startAt,
        strategy: 'poll',
        onLine: async ({ line }) => {
          await processLine(activeBinding, line);
        },
        onError: (error) => {
          activeBinding.rawFollowIncomplete = true;
          logDrainDeferred(error, activeBinding);
        },
        onReset: () => {
          activeBinding.rawFollowIncomplete = true;
          resetReplaySuppressor.markReset();
        },
      });
    } catch (error) {
      if (isPluginError(error)) {
        noteSourceFollowFailure(activeBinding, error);
        throw error;
      }
      logDrainDeferred(error, activeBinding);
      return false;
    }
    if (disposed || binding !== activeBinding) {
      await closeFollowHandle(handle, undefined, activeBinding);
      return false;
    }
    followHandle = handle;
    return true;
  }

  async function ensureSourceFollow(activeBinding: TranscriptBinding, recover = false): Promise<void> {
    if (activeBinding.sourceFollowInFlight) return await activeBinding.sourceFollowInFlight;
    const sourceFailure = activeBinding.sourceFollowFailure;
    if (sourceFailure && !recover) throw sourceFailure;
    // Fresh SessionStart precedes Claude's first JSONL row. Its first prompt must
    // be writable before source admission can consume a proven native identity.
    if (activeBinding.sourceReplay === 'fresh' && !activeBinding.sourceMaterialized) return;
    const previousHandle = activeBinding.sourceFollowHandle;
    if (previousHandle && !sourceFailure) return;
    const followSource = params.ctx.agentRuntime.transcripts.followSource;
    if (!followSource) throw new Error('Claude terminal requires ordered source transcript following');
    const acquisition = Promise.resolve().then(async () => {
      if (sourceFailure) {
        await previousHandle?.dispose();
        if (disposed || binding !== activeBinding || !followHandle) return;
        // Keep the earlier admission through replay so a failed replacement can be reopened.
        activeBinding.sourceFollowFailure = null;
      }
      const handle = await followSource({
        providerSessionId: activeBinding.providerSessionId,
        replay: sourceFailure ? 'historical' : activeBinding.sourceReplay,
      });
      if (disposed || binding !== activeBinding) {
        await handle.dispose();
        return;
      }
      activeBinding.sourceFollowHandle = handle;
      const noteSourceLost = (error: unknown): void => {
        if (disposed || binding !== activeBinding || activeBinding.sourceFollowHandle !== handle) return;
        noteSourceFollowFailure(activeBinding, error);
      };
      void handle.failure?.then(noteSourceLost, noteSourceLost);
    });
    activeBinding.sourceFollowInFlight = acquisition;
    try {
      await acquisition;
    } catch (error) {
      noteSourceFollowFailure(activeBinding, error);
      throw error;
    } finally {
      activeBinding.sourceFollowInFlight = null;
    }
  }

  async function releaseSourceFollow(activeBinding: TranscriptBinding): Promise<void> {
    // Acquisition failures are reported to the binding caller. Cleanup must still release
    // the independent raw follower after a failed admission.
    const handle = activeBinding.sourceFollowHandle;
    activeBinding.sourceFollowHandle = null;
    await activeBinding.sourceFollowInFlight?.catch((error: unknown) => {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] source transcript follow failed during cleanup', { error });
    });
    const acquiredHandle = activeBinding.sourceFollowHandle ?? handle;
    activeBinding.sourceFollowHandle = null;
    await acquiredHandle?.dispose();
  }

  async function bindTranscript(
    input: Readonly<{
      providerSessionId: string;
      transcriptPath: string;
      startAt: TranscriptFileFollowStartAtV1;
      initialResumeCatchUp: boolean;
      replaceExistingBinding: boolean;
    }>,
  ): Promise<ClaudeUnifiedProviderTranscriptBindResult> {
    const trustedProviderSessionId = readClaudeProviderIdentityValue(input.providerSessionId);
    const transcriptPath = readString(input.transcriptPath);
    if (disposed || !trustedProviderSessionId || !transcriptPath) return { status: 'ignored' };

    if (binding) {
      if (
        binding.providerSessionId === trustedProviderSessionId &&
        binding.transcriptPath === transcriptPath
      ) {
        await ensureSourceFollow(binding);
        return { status: 'unchanged', binding: toAcceptedBinding(binding) };
      }
      if (!input.replaceExistingBinding) {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] ignored conflicting transcript binding', {
          existingProviderSessionId: binding.providerSessionId,
          providerSessionId: trustedProviderSessionId,
        });
        return { status: 'ignored' };
      }

      const previousBinding = binding;
      const previousHandle = followHandle;
      followHandle = null;
      if (previousHandle) {
        await closeFollowHandle(previousHandle, {
          finalDrain: true,
          drainTimeoutMs: CLAUDE_UNIFIED_TRANSCRIPT_FINAL_DRAIN_TIMEOUT_MS,
        }, previousBinding);
      }
      // Stop raw delivery before releasing its ordered source: a buffered row
      // otherwise reacquires the retired source while SessionStart is rekeying.
      await releaseSourceFollow(previousBinding);
      if (disposed || binding !== previousBinding) return { status: 'ignored' };
      clearNativeQueuedCommandEvidence(previousBinding.queuedCommandEvidence);
      previousBinding.observedSourceIds.clear();
      binding = null;
      resetReplaySuppressor.clear();
    }

    const activeBinding: TranscriptBinding = {
      providerSessionId: trustedProviderSessionId,
      transcriptPath,
      queuedCommandEvidence: createNativeQueuedCommandEvidenceState(),
      localCommandCaveatUuids: new Set(),
      localCommandInputUuids: new Map(),
      observedSourceIds: new Set<string>(),
      taskNotificationProjector: createClaudeTaskNotificationToolResultProjector(),
      sourceReplay: input.initialResumeCatchUp || trustedProviderSessionId === params.historicalProviderSessionId
        ? 'historical' : 'fresh',
      sourceMaterialized: false,
      sourceFollowFailure: null,
      sourceFollowHandle: null,
      sourceFollowInFlight: null,
    };
    binding = activeBinding;
    if (input.initialResumeCatchUp) {
      initialResumeCatchUpBindings.add(activeBinding);
    }
    if (input.startAt === 'beginning') {
      initialFileReplayBindings.add(activeBinding);
    }
    const attached = await attachFileFollow(activeBinding, input.startAt);
    initialFileReplayBindings.delete(activeBinding);
    initialResumeCatchUpBindings.delete(activeBinding);
    if (!attached && binding === activeBinding) {
      binding = null;
      return { status: 'deferred', binding: toAcceptedBinding(activeBinding) };
    }
    if (!attached) return { status: 'deferred', binding: toAcceptedBinding(activeBinding) };
    await ensureSourceFollow(activeBinding);
    if (disposed || binding !== activeBinding) return { status: 'ignored' };
    return { status: 'bound', binding: toAcceptedBinding(activeBinding) };
  }

  async function bindFromSessionHook(
    providerSessionId: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<ClaudeUnifiedProviderTranscriptBindResult> {
    if (disposed) return { status: 'ignored' };
    const hookEventName = readHookEventName(payload);
    if (!hookEventName) return { status: 'ignored' };
    // A sidechain (subagent) hook must never re-key the parent transcript binding
    // (ported HF-7): its transcript belongs to the subagent's own provider session.
    if (isSidechainSessionHook(payload)) return { status: 'ignored' };
    const transcriptPath = readTranscriptPath(payload);
    const trustedProviderSessionId = readClaudeProviderIdentityValue(providerSessionId)
      ?? readClaudeProviderIdentityValue(payload.session_id)
      ?? readClaudeProviderIdentityValue(payload.sessionId);
    if (!transcriptPath || !trustedProviderSessionId) return { status: 'ignored' };
    const isSessionStart = hookEventName === 'SessionStart';
    if (!isSessionStart) {
      if (
        !binding
        || binding.providerSessionId !== trustedProviderSessionId
        || binding.transcriptPath === transcriptPath
      ) return { status: 'ignored' };
    }

    return await bindTranscript({
      providerSessionId: trustedProviderSessionId,
      transcriptPath,
      initialResumeCatchUp: isSessionStart && sessionStartKeepsConversation(payload),
      replaceExistingBinding: true,
      startAt: 'beginning',
    });
  }

  async function bindKnownLiveTranscript(input: Readonly<{
    providerSessionId: string;
    transcriptPath: string;
    startAt?: TranscriptFileFollowStartAtV1;
  }>): Promise<ClaudeUnifiedProviderTranscriptBindResult> {
    return await bindTranscript({
      providerSessionId: input.providerSessionId,
      transcriptPath: input.transcriptPath,
      initialResumeCatchUp: false,
      replaceExistingBinding: false,
      startAt: input.startAt ?? 'end',
    });
  }

  async function dispose(options?: Readonly<{ drainTimeoutMs?: number }>): Promise<void> {
    if (disposed) return;
    const handle = followHandle;
    followHandle = null;
    if (handle) {
      await closeFollowHandle(handle, {
        finalDrain: true,
        drainTimeoutMs: normalizeFinalDrainTimeoutMs(options?.drainTimeoutMs),
      });
    }
    if (binding) await releaseSourceFollow(binding);
    disposed = true;
    if (binding) {
      clearNativeQueuedCommandEvidence(binding.queuedCommandEvidence);
      binding.observedSourceIds.clear();
    }
    binding = null;
    drainInFlight = null;
  }

  return {
    readSourceFollowReadiness() {
      if (binding?.sourceFollowFailure) return { status: 'failed', error: binding.sourceFollowFailure };
      if (!binding || (binding.sourceReplay === 'fresh' && !binding.sourceMaterialized)) return { status: 'unbound' };
      return { status: binding.sourceFollowHandle && !binding.sourceFollowInFlight ? 'ready' : 'pending' };
    },
    async recoverSourceFollow() {
      if (binding?.sourceFollowFailure && binding.sourceFollowHandle && followHandle) {
        await ensureSourceFollow(binding, true);
      }
    },
    bindFromSessionHook,
    bindKnownLiveTranscript,
    observeSourceTranscript,
    drainNow,
    drainEndedTranscript,
    dispose,
  };
}
