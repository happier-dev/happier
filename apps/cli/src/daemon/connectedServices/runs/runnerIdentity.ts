import { isDeepStrictEqual } from 'node:util';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { readRestrictedSpawnConnectedServiceSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { TrackedSession } from '@/daemon/types';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { processGenerationMatches, readProcessIdentityByPid } from '@/daemon/processIdentity';
import { findTrackedSessionByRunnerPid, resolveTrackedSessionRunnerIdentity } from '@/daemon/sessions/sessionReportCorrelation';
import { keepsAccountContentClosed, readSessionAccountId } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { normalizeOptionalString } from '../sessionAuthSwitch/targets';
import { createRunLentConnectedAccountsReader, createSessionLentConnectedAccountsReader, readConnectedAccountsInOthersSession, selectLentConnectedAccounts } from '../sessionGrants/lentConnectedAccounts';
import { canPickScopedSessionConnectedAccount } from '@/daemon/spawn/scopedSessionLaunch';
import { createScopedConnectedAccountGrantRefusal, type readScopedSessionGrants } from '@/daemon/spawn/readScopedSessionGrants';
import type { CreateExecutionRunConnectedServicesBridgeDeps } from './executionRunMaterialization';
import { readPendingRunReviewSignIns, takePendingRunTeamAccount } from './pendingRunTeamAccount';
import { trackedSessionOnProcess, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { logger } from '@/ui/logger';
import type { ConnectedServiceRunRestoreWaitHandler } from './materializeContract';
import type { RestoredRunWaitResult } from '../runtimeAuth/temporaryThrottleRetryScheduler';

export function createAttachedRunWaitRestorer(params: Readonly<{
  captureRunnerIdentity: CreateExecutionRunConnectedServicesBridgeDeps['captureRunnerIdentity'];
  wait(runId: string, signal: AbortSignal, mayCheckAccount: boolean, isCurrent: () => boolean): Promise<RestoredRunWaitResult>;
  cancel(runId: string): Promise<void>;
}>): ConnectedServiceRunRestoreWaitHandler {
  return async ({ runId, runnerPid, sessionId, operation }, signal) => {
    const runner = await params.captureRunnerIdentity({ runId, runnerPid, expectedParentSessionId: sessionId });
    if (signal.aborted || !runner || 'failureCause' in runner || !runner.isCurrent()) return { status: 'cancelled' };
    if (operation === 'cancel') {
      await params.cancel(runId);
      return { status: 'cancelled' };
    }
    const result = await params.wait(runId, signal, runner.lentAccountsOwnMachine === true, () => runner.isCurrent());
    return runner.isCurrent() ? result : { status: 'cancelled' };
  };
}

export type RetainedRunStateReadFailure = Readonly<{ failureCause: ActionFailureCauseV1 }>;

export async function readRetainedRunStateForConnectedServices(runId: string): Promise<
  Readonly<{ record: Awaited<ReturnType<typeof readRetainedExecutionRunRecord>> }> | RetainedRunStateReadFailure
> {
  try {
    return { record: await readRetainedExecutionRunRecord(runId) };
  } catch (error) {
    const failureCause = projectActionFailureCauseV1(error, 'connected_service.execution_run.retained_state_read');
    logger.warnLocalFile('[DAEMON RUN] Retained connected-services authority unavailable', failureCause);
    return { failureCause };
  }
}

function readSessionRunOwnAgent(tracked: TrackedSession, accountId: string, definitionId: string) {
  const birth = tracked.scopedSessionRequester;
  if (birth?.attribution.accountId === accountId) {
    const admitted = tracked.admittedRunOwnAgents?.find(({ definition }) => definition.id === definitionId);
    if (admitted) return admitted;
    if (birth.startValues?.agent?.id === definitionId) {
      // The marker keeps the definition. Its secrets can only come from the opened Session grant.
      return birth.startValues.agentSecretEnvironmentNames ? undefined : { definition: birth.startValues.agent };
    }
  }
  return tracked.lentRunOwnAgents?.find(({ definition }) => definition.id === definitionId);
}

export function workflowRunRequiresLentConnectedAccounts(
  requester: Pick<AdmittedRequesterSessionBootstrap, 'allowNativeAccountCredentials'> | undefined,
): boolean {
  return requester?.allowNativeAccountCredentials !== true;
}

/** One identity owner for Session runners and in-daemon detached Runs. */
export function createExecutionRunConnectedServicesRunnerIdentityCapture(params: Readonly<{
  machineId: string;
  serverId?: string;
  externalActionAccountId?: string;
  trackedSessionsByKey: TrackedSessionMap;
  getApiMachineForSessions(): ApiMachineClient | null;
  isCurrent(): boolean;
  readHelperGrants?(
    sessionId: string,
    requester: Parameters<typeof readScopedSessionGrants>[2],
    connectedSelection: NonNullable<ReturnType<typeof readRestrictedSpawnConnectedServiceSelectionV1>>,
  ): ReturnType<typeof readScopedSessionGrants>;
}>): CreateExecutionRunConnectedServicesBridgeDeps['captureRunnerIdentity'] {
  return async ({ runnerPid, expectedParentSessionId, runId, controllerOccurrenceId, requesterHome, selectedDirectTeamAccount, ownAgentDefinitionId }) => {
    const retained = runId === undefined ? { record: null } : await readRetainedRunStateForConnectedServices(runId);
    if ('failureCause' in retained) return retained;
    const record = retained.record;
    const usageLimitRecoveryPreference = record?.state.launch?.usageLimitRecoveryPreference;
    if (runnerPid === process.pid && expectedParentSessionId === undefined && runId !== undefined) {
      const attribution = record?.requesterWorkAttributionV1;
      if (record?.state.runId === runId && record.state.sessionId === null) {
        // A retained conversation can outlive its original daemon. Its exact
        // admitted resume controller owns current custody on the replacement host.
        const resumeCandidate = controllerOccurrenceId
          ? params.getApiMachineForSessions()?.captureExecutionRunResumeMaterialization(runId, controllerOccurrenceId) : null;
        const resume = resumeCandidate?.isCurrent() ? resumeCandidate : null;
        if (!resume) {
          if (record.state.status !== 'running' || record.ownerPid !== process.pid || record.ownerProcessStartTimeMs === undefined) return null;
          const processIdentity = await readProcessIdentityByPid(process.pid);
          if (processIdentity?.processStartTimeMs === undefined
            || !processGenerationMatches(record.ownerProcessStartTimeMs, processIdentity.processStartTimeMs)) return null;
        }
        if (attribution && (attribution.serverId !== params.serverId || attribution.machineId !== params.machineId)) return null;
        // An empty home carries no Account custody. A live scoped Run can lend only what its start brought.
        const foreign = !requesterHome && attribution !== undefined && attribution.accountId !== params.externalActionAccountId;
        const liveRequester = !requesterHome && attribution
          ? await params.getApiMachineForSessions()?.captureExecutionRunRequester?.(runId) : null;
        const scoped = liveRequester?.attribution !== undefined;
        const requester = foreign || scoped ? liveRequester : null;
        if ((foreign || scoped) && (!requester
          || attribution?.installationId !== readInstallationIdentityIfExistsSync()?.installationId
          || record.state.originWorkflowRunId !== requester.workflowRunId
          || !isDeepStrictEqual(attribution, requester.bootstrap?.attribution ?? requester.attribution)
          || !requester.isCurrent() || (requester.bootstrap && !await requester.bootstrap.isCurrent()))) return null;
        const credentials = requester?.bootstrap?.credentials;
        const workflowStart = credentials?.heldWorkflowRun?.birth ?? (foreign ? credentials?.pressedWorkflowRun : undefined);
        return Object.freeze({ identity: params, parentSessionId: null, lentAccountsOwnMachine: !foreign, usageLimitRecoveryPreference,
          requesterAccountId: attribution?.accountId,
          ...(requester?.bootstrap ? { requesterSessionBootstrap: requester.bootstrap } : {}),
          ...(workflowStart && workflowRunRequiresLentConnectedAccounts(requester?.bootstrap) ? { lentConnectedAccounts: createRunLentConnectedAccountsReader(workflowStart.signIns ?? { defaultsByAgentTargetKey: {}, accounts: [] }) }
            : requester && (!requester.bootstrap || (!requester.workflowRunId && (requester.bootstrap.settingsWithheld || requester.runSignIns?.teamConnectedAccount)))
              ? { lentConnectedAccounts: createRunLentConnectedAccountsReader(requester.runSignIns) } : {}),
          isCurrent: () => params.isCurrent() && (!requester || requester.isCurrent()) && (!resume || resume.isCurrent()) });
      }
    }
    // A Run belongs to the Session that started it: its retained record (or the caller) names that
    // Session. One process may host several Sessions, so its pid alone never picks the Session.
    if (runId !== undefined && (!record || record.state.runId !== runId)) return null;
    const runSessionId = record ? normalizeOptionalString(record.state.sessionId) : expectedParentSessionId;
    if (record && (!runSessionId || (expectedParentSessionId !== undefined && runSessionId !== expectedParentSessionId))) return null;
    const resolveTracked = () => trackedSessionOnProcess(params.trackedSessionsByKey, runnerPid, runSessionId)
      ?? (runSessionId === undefined ? findTrackedSessionByRunnerPid(params.trackedSessionsByKey, runnerPid) : undefined);
    const tracked = resolveTracked();
    if (!tracked) return null;
    const parentSessionId = normalizeOptionalString(tracked.happySessionId);
    if (!parentSessionId || (runSessionId !== undefined && parentSessionId !== runSessionId)) return null;
    const runnerIdentity = resolveTrackedSessionRunnerIdentity(tracked);
    const runnerStartTimeMs = runnerIdentity?.processStartTimeMs;
    if (runId !== undefined && (!runnerIdentity || runnerIdentity.pid !== runnerPid)) return null;
    // The Run's own person, when its start named one. The accounts of this Machine's owner stay theirs.
    const runRequester = record?.state.nativeRequester;
    const othersRun = runRequester !== undefined && ![readSessionAccountId(tracked), params.externalActionAccountId]
      .some(accountId => accountId !== undefined && accountId === runRequester?.requester.accountId);
    const sessionAccountId = readSessionAccountId(tracked);
    const requesterAccountId = runRequester?.requester.accountId ?? record?.requesterWorkAttributionV1?.accountId;
    const reviewRun = record?.state.intent === 'review' && runId && requesterAccountId && requesterAccountId === sessionAccountId;
    const intentInput = record?.state.intentInput;
    const reviewRound = ReviewRoundBindingV1Schema.safeParse(intentInput && typeof intentInput === 'object' && 'reviewRound' in intentInput
      ? intentInput.reviewRound : undefined);
    const reviewSignIns = reviewRun && readPendingRunReviewSignIns({
      sessionId: parentSessionId, runId, requesterAccountId, hostPid: runnerPid,
      reviewId: reviewRound.data?.reviewId,
    });
    const restrictedReview = reviewRun && (record.state.attachedReviewUsesRunSignIns
      ?? tracked.scopedSessionRequester?.start?.binding.restrictedTarget === true);
    const runTeamAccount = selectedDirectTeamAccount && record?.state.status === 'running'
      && requesterAccountId && requesterAccountId !== params.externalActionAccountId && runId
      ? takePendingRunTeamAccount({ sessionId: parentSessionId, runId, requesterAccountId })
      : undefined;
    const broughtAgent = ownAgentDefinitionId && sessionAccountId && !othersRun
      && (requesterAccountId === undefined || requesterAccountId === sessionAccountId)
      ? readSessionRunOwnAgent(tracked, sessionAccountId, ownAgentDefinitionId) : undefined;
    const scoped = tracked.scopedSessionRequester;
    const target = readBackendTargetKeyV2(record?.state.launch?.runnerAgentTarget ?? record?.state.backendTarget);
    const defaults = scoped && canPickScopedSessionConnectedAccount(scoped) && scoped.startValues?.sessionHelperAdmissionV1 && target
      && record?.state.admittedAccountId === scoped.attribution.accountId
      ? scoped.startValues.defaultsByAgentTargetKey?.[target] : undefined;
    const named = defaults ? readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: defaults }) : null;
    const readSessionAccounts = createSessionLentConnectedAccountsReader(tracked);
    const readHelperGrants = params.readHelperGrants;
    const isCurrent = () => {
      const currentRunner = resolveTrackedSessionRunnerIdentity(tracked);
      return params.isCurrent() && resolveTracked() === tracked && tracked.happySessionId === parentSessionId
        && (runId === undefined || (currentRunner?.pid === runnerPid && runnerStartTimeMs !== undefined
          && processGenerationMatches(currentRunner.processStartTimeMs, runnerStartTimeMs)));
    };
    return Object.freeze({ identity: tracked, parentSessionId, usageLimitRecoveryPreference,
      requesterAccountId: requesterAccountId ?? sessionAccountId,
      ...(!othersRun ? { teamCredentialBindings: tracked.spawnOptions?.teamCredentialBindings } : {}),
      lentAccountsOwnMachine: reviewSignIns || restrictedReview ? false : params.externalActionAccountId === undefined
        ? undefined
        : (requesterAccountId ?? sessionAccountId) === params.externalActionAccountId,
      ...(broughtAgent && sessionAccountId ? { broughtAgents: { accountId: sessionAccountId, agents: [broughtAgent] } } : {}),
      ...(reviewSignIns || restrictedReview
        ? { lentConnectedAccounts: createRunLentConnectedAccountsReader(reviewSignIns ? reviewSignIns.signIns : undefined) }
        : runTeamAccount ? { lentConnectedAccounts: createRunLentConnectedAccountsReader({
        defaultsByAgentTargetKey: {}, accounts: [], teamConnectedAccount: runTeamAccount,
      }) } : othersRun ? { lentConnectedAccounts: readConnectedAccountsInOthersSession } : keepsAccountContentClosed(tracked, params.externalActionAccountId)
        ? { lentConnectedAccounts: scoped && named?.length && readHelperGrants
          ? async (connectedServices: Parameters<typeof readSessionAccounts>[0]) => {
            const requested = readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices });
            if (!requested?.length || !requested.every(({ credential }) =>
              named.some(entry => sameQualifiedConnectedAccountRef(entry.credential, credential)))) {
              return readSessionAccounts(connectedServices);
            }
            if (!isCurrent()) return readConnectedAccountsInOthersSession(connectedServices);
            const read = await readHelperGrants(parentSessionId, {
              ...scoped, startConnectedAccounts: named.map(({ credential }) => credential),
            }, requested);
            if (!isCurrent()) return readConnectedAccountsInOthersSession(connectedServices);
            const refusal = createScopedConnectedAccountGrantRefusal(read);
            if (refusal) throw refusal;
            return selectLentConnectedAccounts(read && 'grants' in read ? read.grants.connectedServices : new Map(), connectedServices);
          }
          : readSessionAccounts } : {}),
      isCurrent });
  };
}
