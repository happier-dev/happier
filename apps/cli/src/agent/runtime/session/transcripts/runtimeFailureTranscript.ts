import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import type { AgentSessionRuntimeEvent, SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { ACP_MCP_STARTUP_TIMEOUT, AGENT_TURN_OUTPUT_LIMIT, readSessionRuntimeIssueNativeAuthAgentId, runtimeFailureDiagnosticLocalId } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { ExecutionRunRefusedToolSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { projectRuntimeIssueForServer, readNativeFailureReason } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import type { ACPProvider } from '@/api/session/sessionMessageTypes';
import { classifyPrimarySessionRuntimeIssue } from '../errors/classifyPrimarySessionRuntimeIssue';
import { projectNativeTurnFailureReason } from '../errors/nativeStartupFailureDetail';
import { readNativeInputRejectionConfigBlock } from '@happier-dev/agent-session-host/providerInputOutcome';
import { isForegroundTurnRuntimeTranscriptEvent } from '@happier-dev/agent-session-host/runtimeTranscriptScope';
import { commitRequiredRuntimeTranscriptMessage, commitRuntimeTurnFailureMarker,
  type RuntimeTranscriptProjectionSession, type RuntimeTranscriptProjectionResult } from './projectRuntimeTranscriptEvent';

type FailureMarkerReceipt = NonNullable<Extract<RuntimeTranscriptProjectionResult, { projected: true }>['terminalSourceMessage']>;

type RuntimeFailureEvent = Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>
  | Omit<Extract<AgentSessionRuntimeEvent, { kind: 'input-rejected' }>, 'sequence'>;
type RuntimeFailureProjectionSubject = Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' }>
  | RuntimeFailureEvent;
type RuntimeFailureProjectionEvent = RuntimeFailureProjectionSubject | Readonly<{
  sessionId: string;
  kind: Exclude<AgentSessionRuntimeEvent['kind'], RuntimeFailureProjectionSubject['kind']>;
}>;

function runtimeIssueFromFailureEvent(event: RuntimeFailureEvent, provider: ACPProvider): SessionRuntimeIssueV1 {
  return classifyPrimarySessionRuntimeIssue({
    cause: 'session_error', error: event.diagnostic, occurredAt: event.emittedAtMs, provider,
    ...('agentTurnId' in event && event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
  });
}

function formatRuntimeIssueTranscriptMessage(
  issue: SessionRuntimeIssueV1, providerName: string, kind: RuntimeFailureEvent['kind'], nativeReason?: string,
): string {
  // The Agent's display name ("Muse"), never its id ("muse"); the id only stands in when no name exists.
  const providerLabel = providerName.trim() || issue.agentId?.trim() || 'Agent';
  const detail = issue.sanitizedPreview?.trim() || issue.code.trim() || issue.source;
  if (issue.code === AGENT_TURN_OUTPUT_LIMIT || issue.source === 'permission_blocked' || issue.source === 'team_credential'
    || readSessionRuntimeIssueNativeAuthAgentId(issue)) return detail;
  if (issue.failureCause?.phase === 'client_start') return `${providerLabel} couldn't start: ${nativeReason ?? detail}`;
  if (issue.source === 'agent_process_exit') return nativeReason ?? detail;
  return `${providerLabel} ${kind === 'input-rejected' ? 'input rejected' : 'turn failed'}: ${nativeReason ?? detail}`;
}

/** Only the Agent's explicit cancellation diagnostic can explain a refused Stop. */
export function readStopAndSendRefusal(error: unknown) {
  let code: string;
  let message: string;
  try {
    if (!isPluginError(error) || !error.data.message) return undefined;
    code = error.code;
    message = error.data.message;
  } catch {
    // A native cancellation can reject with a value that does not allow inspection.
    return undefined;
  }
  if (message === code) return undefined;
  const cause = { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode: code } as const;
  const reason = projectNativeTurnFailureReason({ ...cause, providerErrorMessage: message });
  if (!reason) return undefined;
  return { code, severity: 'error' as const, details: { failureCause: { ...cause, providerErrorMessage: reason } } };
}

/** The host's single failure-history writer, including rejections that never start a turn. */
export function createRuntimeFailureTranscriptProjector(params: Readonly<{
  session: RuntimeTranscriptProjectionSession;
  provider: ACPProvider;
  providerName: string;
}>): (event: RuntimeFailureProjectionEvent, projection?: Readonly<{
  terminalSourceMessage?: FailureMarkerReceipt;
  issue: SessionRuntimeIssueV1;
  rejectedInputIds?: readonly string[];
  actionRequestAttributionV1?: ActionRequestAttributionV1;
}>) => Promise<FailureMarkerReceipt | null> | null {
  const projectedDiagnostics = new Set<string>();
  const projectedLifecycleMarkers = new Map<string, FailureMarkerReceipt>();
  let lastAssistantMessage: Readonly<{ turnId: string; text: string }> | null = null;

  return (event, projection) => {
    if (event.sessionId !== params.session.sessionId) return null;
    if (event.kind === 'transcript-message-committed' && event.role === 'assistant' && isForegroundTurnRuntimeTranscriptEvent(event)) {
      lastAssistantMessage = { turnId: event.turnId, text: event.text.trim() };
      return null;
    }
    if (event.kind === 'turn-start' || event.kind === 'turn-complete' || event.kind === 'turn-cancelled') {
      lastAssistantMessage = null;
      return null;
    }
    if (event.kind !== 'turn-failed' && event.kind !== 'input-rejected') return null;
    if (event.kind === 'input-rejected' && readNativeInputRejectionConfigBlock(event.diagnostic)) return null;
    const causeAlreadyVisible = !projection?.issue.teamCredential
      && event.kind === 'turn-failed' && lastAssistantMessage?.turnId === event.turnId
      && Boolean(event.diagnostic.message?.trim()) && lastAssistantMessage.text === event.diagnostic.message?.trim();
    if (event.kind === 'turn-failed') lastAssistantMessage = null;
    const failure = projection?.issue ?? runtimeIssueFromFailureEvent(event, params.provider);
    const inputRejected = event.kind === 'input-rejected';
    const details = event.diagnostic.details;
    const requestErrorCode = details && typeof details === 'object' && !Array.isArray(details)
      && 'requestErrorCode' in details && typeof details.requestErrorCode === 'number' && Number.isSafeInteger(details.requestErrorCode)
      ? details.requestErrorCode : null;
    // Happier refused this tool itself, so the row says the host's own sentence, not that the Agent failed.
    const refusedTool = ExecutionRunRefusedToolSchema.safeParse(
      details && typeof details === 'object' && !Array.isArray(details) && 'refusedTool' in details ? details.refusedTool : undefined).data;
    const ids = event.kind === 'turn-failed'
      ? projection?.rejectedInputIds ?? [event.turnId] : event.inputIds;
    return (async () => {
      const issue = projectRuntimeIssueForServer(inputRejected ? { ...failure, inputRejected: true } : failure);
      const native = readNativeFailureReason(failure, issue);
      const cause = issue.failureCause;
      // A private diagnostic can carry its redacted reason in both the body and the typed issue.
      const nativeTurnFailure = !inputRejected && cause?.phase === 'turn' && cause.failureReason === 'unclassified_provider_error';
      const runtimeIssue = native && !refusedTool && cause
        && (nativeTurnFailure || cause.providerErrorCode === ACP_MCP_STARTUP_TIMEOUT)
        ? { ...issue, failureCause: { ...cause, providerErrorMessage: native.reason } } : issue;
      const meta = {
        source: 'runtime', runtimeIssueCode: issue.teamCredential?.reasonCode ?? issue.code, runtimeIssueSource: issue.source,
        runtimeIssueV1: projectSessionRuntimeIssueForRecipientV1(runtimeIssue, false),
        ...(refusedTool ? { runtimeRefusedToolV1: refusedTool } : {}),
        ...(requestErrorCode === null ? {} : { runtimeIssueRequestErrorCode: requestErrorCode }),
        ...(issue.agentId ? { runtimeIssueProvider: issue.agentId } : {}),
        ...(issue.agentTurnId ? { runtimeIssueProviderTurnId: issue.agentTurnId } : {}),
      };
      for (const id of ids) {
        // A failed turn still needs its cause after a partial assistant reply.
        const diagnosticId = runtimeFailureDiagnosticLocalId(id);
        if (!causeAlreadyVisible && !projectedDiagnostics.has(diagnosticId)) {
          await commitRequiredRuntimeTranscriptMessage({
            session: params.session, provider: params.provider,
            body: { type: 'message', message: (refusedTool && event.diagnostic.message)
              || formatRuntimeIssueTranscriptMessage(issue, params.providerName, event.kind, native?.line) },
            localId: diagnosticId,
            meta: native && !refusedTool ? { ...meta, runtimeIssueHasNativeReason: true } : meta,
            provenance: { kind: 'non_dependent', source: 'background' }, eventKind: event.kind,
          });
          projectedDiagnostics.add(diagnosticId);
        }
      }
      // A pre-acceptance rejection has no turn. Never invent a failed-turn marker.
      if (event.kind === 'turn-failed') {
        const previous = projectedLifecycleMarkers.get(event.turnId);
        if (previous) return previous;
        const receipt = projection?.terminalSourceMessage ?? await commitRuntimeTurnFailureMarker({
          session: params.session, provider: params.provider, event, meta,
          ...(projection?.actionRequestAttributionV1 ? { actionRequestAttributionV1: projection.actionRequestAttributionV1 } : {}),
          provenance: { kind: 'non_dependent', source: 'background' },
        });
        projectedLifecycleMarkers.set(event.turnId, receipt);
        return receipt;
      }
      return null;
    })();
  };
}
