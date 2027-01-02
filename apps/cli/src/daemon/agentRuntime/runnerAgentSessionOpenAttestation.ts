import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { processIdentityMatches } from '@happier-dev/cli-common/processInstance';

import type { ExternalSessionsSource } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/spawnSession';
import { readAgentStartupFailureCode, readSessionPreparationFailureCode, readSessionRuntimeIssueNativeAuthAgentId } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { ProviderBrokerAdmissionFailureCodeV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { ProviderErrorCodeV1Schema } from '@happier-dev/protocol/providers/errors';
import { readTeamCredentialLaunchFailureCode } from '@/session/services/sessionTeamCredentialLaunchError';

import {
  AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema,
  type AgentRuntimeDaemonServiceRequestV1,
  type AgentRuntimeDaemonServiceSessionOpenAttestationV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import {
  projectAgentRuntimeDaemonSessionOpenAttestationRequestV1,
} from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import type {
  AgentSessionRunnerBindingV1,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { TrackedSession } from '@/daemon/types';
import type { ExactTrackedRunnerStopWitness } from '@/daemon/sessions/stopSession';
import { resolveTrackedSessionRunnerIdentity } from '@/daemon/sessions/sessionReportCorrelation';
import {
  updateSessionMarkerAgentRuntimeSessionOpenAttestation,
} from '@/daemon/sessionRegistry';
import type {
  AgentRuntimeDaemonServiceAuthorityRunnerIdentity,
} from './sessionBridgeAuthorization';
import { waitForChangeOrDeadline } from '@/daemon/lifecycle/waitForChangeOrDeadline';

const DEFAULT_OPEN_ATTESTATION_TIMEOUT_MS = 15_000;

function hasObservedRunnerExited(tracked: TrackedSession): boolean {
  const exitCode = tracked.childProcess?.exitCode;
  const signalCode = tracked.childProcess?.signalCode;
  // A hosted Session has no child process of its own. The exit owner marks its end before it settles
  // the exit, and keeps the Session tracked while that settlement can't finish.
  return typeof exitCode === 'number' || typeof signalCode === 'string' || tracked.reportMarkerCustody?.retiring === true;
}

type SessionOpenAttestationPhase = Extract<
  AgentRuntimeDaemonServiceRequestV1['operation'],
  { kind: 'session.open.attest' }
>['phase'];

export function matchesRetainedSessionAgentId(binding: AgentSessionRunnerBindingV1, agentId: string): boolean {
  return agentId === binding.agentId || (
    'kind' in binding && binding.kind === 'host_declarative_acp_v1' && agentId === binding.qualifiedAgentId
  );
}

export async function recordTrackedRunnerAgentSessionOpenAttestation(
  input: Readonly<{
    tracked: TrackedSession;
    retainedAgent: AgentSessionRunnerBindingV1;
    runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity;
    phase?: SessionOpenAttestationPhase;
    failure?: AgentRuntimeDaemonServiceSessionOpenAttestationV1['failure'];
    request: AgentSessionOpenRequest;
    providerSessionId: string | null;
    /** The resumed conversation that went on under `providerSessionId`. */
    replacesProviderSessionId?: string;
    openedRuntimeDescriptor?: RuntimeDescriptorV1;
    nativeExternalTranscriptSource?: ExternalSessionsSource;
    updateMarker?:
      typeof updateSessionMarkerAgentRuntimeSessionOpenAttestation;
    onRecorded?: (
      attestation: AgentRuntimeDaemonServiceSessionOpenAttestationV1,
      openedRuntimeDescriptor?: RuntimeDescriptorV1,
    ) => void;
  }>,
): Promise<AgentRuntimeDaemonServiceSessionOpenAttestationV1 | null> {
  const request =
    projectAgentRuntimeDaemonSessionOpenAttestationRequestV1(
      input.request,
    );
  const sessionId = input.tracked.happySessionId?.trim() ?? '';
  const runnerIdentity = resolveTrackedSessionRunnerIdentity(input.tracked);
  const authorityFilePath =
    input.tracked
      .agentRuntimeDaemonServiceAuthorityFilePath?.trim() ?? '';
  // The request side already carries the Agent's exact bytes
  // (`NonBlankOpaqueIdentifierSchema`). Trimming this side would make a resume
  // attestation fail for an id whose padding is part of its identity.
  const providerSessionId =
    readNonBlankOpaqueIdentifier(input.providerSessionId);
  if (
    !sessionId
    || request.sessionId !== sessionId
    || !input.tracked.runnerAgentSourceCustodyV1
    || !pluginSourceCustodyV1Equal(
      input.tracked.runnerAgentSourceCustodyV1,
      input.retainedAgent.sourceCustody,
    )
    || !runnerIdentity
    || !processIdentityMatches(runnerIdentity, input.runner)
    || !authorityFilePath
    || (input.openedRuntimeDescriptor && (
      (input.phase ?? 'commit') !== 'commit'
      || !matchesRetainedSessionAgentId(input.retainedAgent, input.openedRuntimeDescriptor.agentId)
    ))
    || (
      request.kind === 'resume'
      && (input.replacesProviderSessionId ?? providerSessionId) !== request.providerSessionId
    )
  ) {
    return null;
  }
  const attestation =
    AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema
      .parse({
        request,
        providerSessionId,
        ...(input.phase === 'refused'
          ? input.failure ? { failure: input.failure } : { refusal: { code: 'native_agent_session_mode_unavailable' } }
          : {}),
      });
  if (input.phase === 'prepare') return attestation;
  const markerUpdated = await (
    input.updateMarker
    ?? updateSessionMarkerAgentRuntimeSessionOpenAttestation
  )({
    trackingKey: input.tracked.trackingKey,
    sessionId,
    authorityFilePath,
    attestation,
    ...(input.tracked.scopedSessionRequester && providerSessionId && input.nativeExternalTranscriptSource && input.phase !== 'refused'
      ? { retainedConversationTranscript: { agentId: input.retainedAgent.agentId, source: input.nativeExternalTranscriptSource } } : {}),
  });
  if (!markerUpdated) return null;
  input.tracked
    .agentRuntimeDaemonServiceSessionOpenAttestation =
      attestation;
  delete input.tracked.projectSetupOperation;
  if (input.openedRuntimeDescriptor) input.onRecorded?.(attestation, input.openedRuntimeDescriptor);
  else input.onRecorded?.(attestation);
  return attestation;
}

type RunnerExitedBeforeOpen = Readonly<{
  status: 'runner_exited';
  code?: string;
  failureCause?: SessionRuntimeIssueV1['failureCause'];
  childExit?: SessionSpawnLaunchErrorV1['childExit'];
}>;

export async function awaitTrackedRunnerAgentSessionOpen(
  input: Readonly<{
    getTrackedSessions(): readonly TrackedSession[];
    subscribeChanges(listener: () => void): () => void;
    readStartupFailure?: (tracked: TrackedSession) => Promise<SessionRuntimeIssueV1 | null>;
    sessionId: string;
    /** `null` retains provider-owned completion custody without a generic deadline. */
    timeoutMs?: number | null;
    signal?: AbortSignal;
  }>,
): Promise<
  | Readonly<{
      status: 'opened';
      request: AgentSessionOpenRequest;
    }>
  /** A runner that had registered this child exited before committing its open. */
  | RunnerExitedBeforeOpen
  | Readonly<{
      status: 'refused';
      code: 'native_agent_session_mode_unavailable';
      expectedTrackedRunner: ExactTrackedRunnerStopWitness;
    }>
  | Readonly<{ status: 'construction_failed';
      request: AgentSessionOpenRequest;
      expectedTrackedRunner: ExactTrackedRunnerStopWitness;
      failure: NonNullable<AgentRuntimeDaemonServiceSessionOpenAttestationV1['failure']> }>
  | Readonly<{ status: 'timeout' }>
> {
  const sessionId = input.sessionId.trim();
  const requestedTimeoutMs = input.timeoutMs;
  const timeoutMs =
    requestedTimeoutMs === null
      ? null
      : typeof requestedTimeoutMs === 'number'
    && Number.isFinite(requestedTimeoutMs)
    && requestedTimeoutMs >= 0
      ? Math.trunc(requestedTimeoutMs)
      : DEFAULT_OPEN_ATTESTATION_TIMEOUT_MS;
  const deadlineMs = timeoutMs === null ? null : Date.now() + timeoutMs;
  let observedTrackedSession: TrackedSession | null = null;
  const exited = async (exitObserved: boolean): Promise<RunnerExitedBeforeOpen> => {
    const tracked = observedTrackedSession;
    const detail = tracked?.happySessionId === sessionId ? tracked.spawnStartupReadinessFailure?.errorDetail : undefined;
    const failureCause = detail?.kind === 'launch_error' ? detail.failureCause : undefined;
    const exit = detail?.kind === 'launch_error' ? detail.childExit : undefined;
    const observedExit = exit && (exit.code !== null || exit.signal !== null)
      ? { childExit: { code: exit.code, signal: exit.signal } } : {};
    // Somebody stopped this runner while it was starting: its end is no failure of the Agent.
    if (tracked?.happySessionId === sessionId && tracked.stopRequestedAtMs !== undefined) {
      const code = exitObserved && tracked.stopRequestedReason === 'daemon_shutting_down'
        ? 'daemon_shutting_down' : 'intent_changed';
      return Object.freeze({ status: 'runner_exited' as const, code, ...observedExit });
    }
    // The exit owner already correlated and validated this runner's stderr.
    // Consume its typed result even if the same outage prevents Home reads.
    if (failureCause?.code) {
      return Object.freeze({ status: 'runner_exited' as const, code: failureCause.code, failureCause, ...observedExit });
    }
    try {
      const issue = tracked ? await input.readStartupFailure?.(tracked) : null;
      input.signal?.throwIfAborted();
      const nativeAuthCode = issue && readSessionRuntimeIssueNativeAuthAgentId(issue) !== null ? issue.code : null;
      const runtimeStartupCode = issue?.source === 'agent_session_error' && (issue.failureCause?.phase === 'client_start'
        || issue.failureCause?.phase === 'authentication')
        ? issue.code : null;
      const code = readTeamCredentialLaunchFailureCode(issue?.code) ?? readAgentStartupFailureCode(issue?.code)
        ?? nativeAuthCode ?? runtimeStartupCode;
      const isBrokerFailure = ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(code).success;
      const sourceMatches = nativeAuthCode !== null || (issue?.source === 'agent_session_error'
        ? !isBrokerFailure || ProviderErrorCodeV1Schema.safeParse(code).success
        : issue?.source === 'team_credential' && isBrokerFailure
          || issue?.source === 'dependency_failure' && !isBrokerFailure
            && (readSessionPreparationFailureCode(code) ?? readAgentStartupFailureCode(code)) !== null);
      const runnerStartTimeMs = tracked ? resolveTrackedSessionRunnerIdentity(tracked)?.processStartTimeMs : undefined;
      // A retained failure from an older runner cannot explain this launch.
      if (code && tracked?.happySessionId === sessionId && issue?.scope === 'primary_session'
        && issue.status === 'failed' && sourceMatches
        && typeof runnerStartTimeMs === 'number' && Number.isFinite(runnerStartTimeMs)
        && issue.occurredAt >= runnerStartTimeMs) {
        const cause = issue.failureCause;
        const retainedCause = cause && failureCause?.providerErrorMessage && !cause.providerErrorMessage
          && (cause.failureReason === 'unknown' || cause.failureReason === 'unclassified_provider_error')
          ? { ...cause, phase: failureCause.phase, failureReason: failureCause.failureReason,
            providerErrorMessage: failureCause.providerErrorMessage }
          : cause ?? failureCause;
        return Object.freeze({ status: 'runner_exited' as const, code,
          ...(retainedCause ? { failureCause: retainedCause } : {}), ...observedExit });
      }
    } catch {
      input.signal?.throwIfAborted();
      // A failed diagnostic read cannot turn an observed runner exit into open.
    }
    return Object.freeze({ status: 'runner_exited' as const,
      ...(failureCause ? { failureCause } : {}),
      ...(observedExit.childExit ? { code: 'agent_startup_failed', ...observedExit } : {}) });
  };
  // Subscribe before reading custody: a commit between subscription and the
  // first observation must not leave an unbounded native Fork waiting forever.
  let changed = false;
  let wake: (() => void) | undefined;
  const unsubscribe = input.subscribeChanges(() => { changed = true; wake?.(); });
  try {
    while (sessionId) {
      input.signal?.throwIfAborted();
      changed = false;
      const matches = input.getTrackedSessions().filter(
        (tracked) => tracked.happySessionId === sessionId,
      );
      if (matches.length === 1) {
        const tracked = matches[0]!;
        observedTrackedSession = tracked;
        const attestation =
          tracked.agentRuntimeDaemonServiceSessionOpenAttestation;
        if (
          attestation
          && attestation.request.sessionId === sessionId
          && Boolean(
            tracked.agentRuntimeDaemonServiceAuthorityFilePath,
          )
        ) {
          // Keep the observed generation, including copied birth identity. The
          // tracked object can be replaced or rebound before Stop selects it.
          const expectedTrackedRunner = Object.freeze({
            tracked,
            sessionRunnerPid: tracked.sessionRunnerPid,
            processStartTimeMs: tracked.processStartTimeMs,
            processCommandHash: tracked.processCommandHash,
          });
          if (attestation.failure && tracked.stopRequestedAtMs !== undefined) {
            return await exited(hasObservedRunnerExited(tracked));
          }
          if (attestation.failure) return Object.freeze({
            status: 'construction_failed' as const, request: attestation.request,
            failure: attestation.failure, expectedTrackedRunner,
          });
          if (attestation.refusal) return Object.freeze({
            status: 'refused' as const, code: attestation.refusal.code, expectedTrackedRunner,
          });
          return Object.freeze({
            status: 'opened' as const,
            request: attestation.request,
          });
        }
        if (hasObservedRunnerExited(tracked)) {
          return await exited(true);
        }
      } else if (
        observedTrackedSession
        && matches.length === 0
      ) {
        // The daemon removes a tracked runner only after its child-exit owner has
        // observed a terminal exit. This is terminal evidence, not a clock.
        return await exited(true);
      }
      const remainingMs = deadlineMs === null ? null : deadlineMs - Date.now();
      if (remainingMs !== null && remainingMs <= 0) break;
      if (changed) continue;
      await waitForChangeOrDeadline({
        signal: input.signal,
        ...(remainingMs === null ? {} : { remainingMs }),
        waitForChange: signal => new Promise<void>(resolve => {
          const settle = () => { wake = undefined; signal.removeEventListener('abort', settle); resolve(); };
          wake = settle;
          signal.addEventListener('abort', settle, { once: true });
          if (changed || signal.aborted) settle();
        }),
      });
    }
    return Object.freeze({ status: 'timeout' as const });
  } finally {
    unsubscribe();
  }
}
