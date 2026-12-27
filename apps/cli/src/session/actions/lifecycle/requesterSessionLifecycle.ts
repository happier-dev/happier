import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isAdmittedRequesterSessionBootstrapCurrent, prepareRequesterSessionBootstrap, type AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { startsOnInstalledSignIn } from '@/daemon/sessionEncryption/ownMachineAccountKeys';
import { readStoredCredentialsForServerId } from '@/persistence';
import { readRequesterHomeWithinActionLifetime } from '@/daemon/sessionEncryption/requesterCurrentness';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import type { SessionLifecycleActionHandler, SessionLifecycleMachineDeps, SessionLifecycleMachineHandlers } from './sessionLifecycleTypes';
import type { buildReplaySeededSpawnRecipe } from '@/session/replay/buildReplaySeededSpawnRecipe';
import { createSessionStartupProjectSpawn } from './sessionStartupProjectOperation';

export async function isRequesterSessionLifecycleCurrent(sessionId: string,
    context: Parameters<SessionLifecycleActionHandler>[1]): Promise<boolean> {
    if (context?.signal?.aborted) return false;
    if (context?.requesterSessionBootstrap) return context.requesterSessionBootstrap.getBoundSessionId() === sessionId
        && await isAdmittedRequesterSessionBootstrapCurrent(context);
    if (context?.admittedStopSessionId) return context.admittedStopSessionId === sessionId;
    return !context?.machineAdmission || context.machineAdmission.actorAccountId === context.machineAdmission.custodianAccountId;
}

/** A started Session outlives the Session or Run that asked for it, so it gets requester custody of its own. */
export async function startSessionWithOwnRequester<T>(params: Readonly<{
    parent: AdmittedRequesterSessionBootstrap;
    context: Parameters<SessionLifecycleActionHandler>[1];
    isCurrent(): Promise<boolean>;
    unavailable(): T;
    start(requesterSessionBootstrap: AdmittedRequesterSessionBootstrap): Promise<T>;
}>): Promise<T> {
    const { parent, context, isCurrent } = params;
    if (!await isCurrent()) return params.unavailable();
    const prepared = await readRequesterHomeWithinActionLifetime(() => prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials: parent.credentials,
        machineAdmission: context?.machineAdmission ?? parent.savedSecretOperationContext.machineAdmission,
        homeServerIdentityId: parent.homeServerIdentityId,
        attribution: parent.attribution, boundary: { serverId: parent.attribution.serverId,
            serverHttpBaseUrl: parent.serverHttpBaseUrl, happyHomeDir: configuration.happyHomeDir },
        verifyMachineAdmissionCurrent: isCurrent, ...(context?.signal ? { signal: context.signal } : {}) }), context?.signal);
    if (!prepared) return params.unavailable();
    try {
        const result = await params.start(prepared.admitted);
        if (!result || typeof result !== 'object' || Reflect.get(result, 'type') !== 'success') await prepared.cleanupOnFailure();
        return result;
    } catch (error) { await prepared.cleanupOnFailure(); throw error; }
}

export function createRequesterReplaySummaryExecution(
    sessionId: string,
    requester: AdmittedRequesterSessionBootstrap | undefined,
    startsOnInstalledSignIn: boolean,
    signal?: AbortSignal,
): NonNullable<Parameters<typeof buildReplaySeededSpawnRecipe>[0]['summaryExecution']> {
    return {
        ...(signal ? { signal } : {}),
        ...(requester && !startsOnInstalledSignIn ? {
            sessionId,
            credentials: requester.credentials,
            requester: {
                machineId: requester.attribution.machineId,
                home: { serverId: requester.attribution.serverId, serverApiUrl: requester.serverHttpBaseUrl },
                savedSecretOperationContext: requester.savedSecretOperationContext,
            },
        } : {}),
    };
}

/** The existing custody owner admits a fresh child; parent custody is never rebound. */
export async function runRequesterSessionLifecycle<T>(params: Readonly<{
    sessionId: string;
    context: Parameters<SessionLifecycleActionHandler>[1];
    spawnSession: SessionLifecycleMachineHandlers['spawnSession'];
    stopSession?: SessionLifecycleMachineHandlers['stopSession'];
    awaitAgentSessionOpen?: SessionLifecycleMachineDeps['awaitAgentSessionOpen'];
    refused(): T;
    run(input: Readonly<{
        requester: NonNullable<Parameters<SessionLifecycleActionHandler>[1]>['requesterSessionBootstrap'];
        startsOnInstalledSignIn: boolean;
        spawnSession: SessionLifecycleMachineHandlers['spawnSession'];
        isCurrent(): Promise<boolean>;
    }>): Promise<T>;
}>): Promise<T> {
    const requester = params.context?.requesterSessionBootstrap;
    const startupSpawnSession = createSessionStartupProjectSpawn({ context: params.context, spawnSession: params.spawnSession,
        ...(params.stopSession ? { stopSession: params.stopSession } : {}),
        ...(params.awaitAgentSessionOpen ? { awaitAgentSessionOpen: params.awaitAgentSessionOpen } : {}) });
    const foreign = params.context?.machineAdmission
        && params.context.machineAdmission.actorAccountId !== params.context.machineAdmission.custodianAccountId;
    if (!requester) return foreign ? params.refused() : await params.run({ requester: undefined,
        startsOnInstalledSignIn: true,
        spawnSession: startupSpawnSession, isCurrent: async () => !params.context?.signal?.aborted });
    const isCurrent = () => isRequesterSessionLifecycleCurrent(params.sessionId, params.context);
    if (!await isCurrent()) return params.refused();
    const ordinary = !foreign && requester.allowNativeAccountCredentials
        && await startsOnInstalledSignIn(await readStoredCredentialsForServerId(requester.attribution.serverId), requester);
    const spawnSession: SessionLifecycleMachineHandlers['spawnSession'] = options => ordinary
        ? startupSpawnSession({ ...options, requesterWorkAttributionV1: requester.attribution })
        : startSessionWithOwnRequester<SpawnSessionResult>({ parent: requester, context: params.context, isCurrent,
            unavailable: () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
                errorMessage: 'Requester Session authority is unavailable' }),
            start: own => startupSpawnSession({ ...options, requesterSessionBootstrap: own, requesterWorkAttributionV1: own.attribution }) });
    return await runWithServerHttpBaseUrl(requester.serverHttpBaseUrl,
        () => params.run({ requester, startsOnInstalledSignIn: ordinary, spawnSession, isCurrent }));
}
