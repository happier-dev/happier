import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import type { SessionCloudTranscriptIssue, SessionTranscriptLoadIssue } from '@/sync/store/domains/transcriptLoading';
import { t } from '@/text';

/** Read failures the session's Machine reports; every other read failure crossed the Home. */
const MACHINE_READ_FAILURE_CODES: ReadonlySet<string> = new Set([
  'machine_offline',
  'agent_unavailable',
  'agent_timeout',
  'agent_error',
  'agent_format_unsupported',
]);

/** Where the failed transcript read went: the Machine that holds an external transcript, or the Home. */
export function resolveTranscriptLoadIssueSource(
  issue: SessionTranscriptLoadIssue,
): 'machine' | 'home' | null {
  if (issue.kind === 'source_discontinuity') return null;
  if (issue.kind === 'authority_unavailable') return 'machine';
  return MACHINE_READ_FAILURE_CODES.has(issue.errorCode) ? 'machine' : 'home';
}

export function isTranscriptLoadIssueRetryable(
  issue: SessionTranscriptLoadIssue,
): boolean {
  if (issue.kind === 'source_discontinuity') return true;
  if (issue.kind === 'read_failed')
    return issue.retryable ?? (issue.errorCode !== 'invalid_request' && issue.errorCode !== 'agent_format_unsupported');
  return issue.reason === 'machine_offline';
}

function resolveTranscriptLoadIssueReason(
  issue: SessionTranscriptLoadIssue,
  agentName: string | null | undefined,
  cloudCopyLeftDate: string | null | undefined,
  machineName: string | null,
): string | null {
  const machineOffline = () => machineName ? t('session.transcriptNavigation.machineOffline', { machine: machineName }) : null;
  if (issue.kind === 'authority_unavailable') {
    if (issue.reason === 'native_source_not_recorded') return t('externalSessions.retainedSessionSourceNotRecorded');
    if (issue.reason === 'native_transcript_missing') {
      return cloudCopyLeftDate
        ? t('externalSessions.retainedSessionNativeTranscriptMissingSince', { date: cloudCopyLeftDate })
        : t('externalSessions.retainedSessionNativeTranscriptMissing');
    }
    if (issue.reason === 'session_asleep') {
      return machineName ? t('externalSessions.sessionAsleep') : t('externalSessions.sessionAsleepNoComputer');
    }
    return issue.reason === 'machine_offline'
      ? machineOffline()
      : t('externalSessions.sharingTranscriptUnavailable');
  }
  if (issue.kind === 'read_failed') {
    if (issue.errorCode === 'machine_offline')
      return machineOffline();
    if (issue.errorCode === 'agent_unavailable')
      return t('externalSessions.browseAgentUnavailable');
    if (issue.errorCode === 'agent_timeout')
      return t('externalSessions.browseAgentTimedOut');
    if (issue.errorCode === 'agent_error')
      return t('externalSessions.browseAgentFailed');
    if (issue.errorCode === 'agent_format_unsupported')
      return t('externalSessions.browseAgentFormatUnsupported', { agent: agentName?.trim() || t('externalSessions.browseThisAgent') });
    if (issue.errorCode === 'network_error')
      return t('externalSessions.transcriptUnreachable');
  }
  return null;
}

/**
 * One transcript-load state, in the Files pane's anatomy: the title says where the read failed (the
 * Machine or the Home, by name), the body why. Over retained rows the title says what is on screen.
 */
export function presentTranscriptLoadIssue(
  issue: SessionTranscriptLoadIssue | SessionCloudTranscriptIssue,
  context: Readonly<{
    retainedTranscriptVisible: boolean;
    machineName: string | null;
    homeName: string | null;
    /** Catalog name of the Session's Agent, for failures that name it. */
    agentName?: string | null;
    cloudCopyLeftDate?: string | null;
  }>,
): Readonly<{ title: string; body: string | undefined; retryable: boolean }> {
  if ('status' in issue) {
    return {
      title: context.retainedTranscriptVisible
        ? t('externalSessions.transcriptRetainedRefreshFailedTitle')
        : t('externalSessions.cloudTranscriptUnavailable'),
      body: issue.status === 'unsupported' ? t('externalSessions.cloudTranscriptUnsupported')
        : issue.code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE ? t('externalSessions.cloudTranscriptDisconnected')
          : issue.code === 'provider_endpoint_auth_required'
            ? t('session.agentAuthRequired.message', { agent: context.agentName?.trim() || t('externalSessions.browseThisAgent') })
            : t('externalSessions.cloudTranscriptRefreshFailed'),
      retryable: true,
    };
  }
  const source = resolveTranscriptLoadIssueSource(issue);
  const place =
    source === 'machine'
      ? context.machineName
      : source === 'home'
        ? context.homeName
        : null;
  const reason = resolveTranscriptLoadIssueReason(issue, context.agentName, context.cloudCopyLeftDate, context.machineName);
  const title = issue.kind === 'authority_unavailable' && issue.reason === 'session_asleep'
    ? context.machineName ? t('externalSessions.conversationOnComputer', { machine: context.machineName }) : t('externalSessions.conversationOnOtherComputer')
    : context.retainedTranscriptVisible
    ? t('externalSessions.transcriptRetainedRefreshFailedTitle')
    : place
      ? t('externalSessions.transcriptLoadFailedFrom', { place })
      : t('externalSessions.sharingTranscriptUnavailableTitle');
  // A titled failure without a specific cause has nothing to add: repeating "could not load" is noise.
  const body =
    reason ??
    (place && !context.retainedTranscriptVisible
      ? undefined
      : t('externalSessions.transcriptLoadFailed'));
  return { title, body, retryable: isTranscriptLoadIssueRetryable(issue) };
}
