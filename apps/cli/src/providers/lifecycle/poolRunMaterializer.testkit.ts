import { ApiClient } from '@/api/api';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { admitConnectedServiceAuthForSpawn, serializeAdmittedConnectedServiceSelections } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { isValidConnectedServiceRunMaterializeToken } from '@/daemon/connectedServices/runs/capabilityToken';
import { createExecutionRunConnectedServicesBridge } from '@/daemon/connectedServices/runs/executionRunMaterialization';
import { createExecutionRunConnectedServicesRunnerIdentityCapture } from '@/daemon/connectedServices/runs/runnerIdentity';
import { createSpawnBindingAccountApi, type ConnectedServiceQualifiedAuthGroupApi } from '@/daemon/connectedServices/spawnBindingAccountApi';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { clearExecutionRunConnectedServicesCleanupReceipt } from '@/daemon/executionRunRegistry';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { mintSessionTrackingKey, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { writeDaemonState, type StoredCredentials } from '@/persistence';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { ConnectedServiceBindingsV2Schema, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import type { createManagedRunLaunchFixture } from './managedRunLaunch.testkit';

export async function createPoolRunMaterializer(input: Readonly<{
    fixture: Awaited<ReturnType<typeof createManagedRunLaunchFixture>>;
    credentials: StoredCredentials;
    listAccounts: ConnectedServiceQualifiedAuthGroupApi['listAccounts'];
    nativeUrl: string;
    parentSessionId: string | null;
    readHost(): ExecutionRunHostBridge | null;
    onRegistered(env: Readonly<Record<string, string>>): void;
}>) {
    const { fixture, credentials } = input;
    const api = await ApiClient.create(credentials);
    const trackedSessionsByKey: TrackedSessionMap = new Map();
    if (input.parentSessionId) {
        const identity = await readProcessIdentityByPid(process.pid);
        if (identity?.processStartTimeMs === undefined) throw new Error('Expected the Session runner identity');
        const trackingKey = mintSessionTrackingKey();
        trackedSessionsByKey.set(trackingKey, { ...identity, trackingKey, startedBy: 'daemon', happySessionId: input.parentSessionId,
            requesterWorkAttributionV1: { accountId: 'owner', serverId: 'home', machineId: fixture.machineId, installationId: 'installation' } });
    }
    const captureRunnerIdentity = createExecutionRunConnectedServicesRunnerIdentityCapture({
        machineId: fixture.machineId, serverId: 'home', externalActionAccountId: 'owner', trackedSessionsByKey,
        getApiMachineForSessions: () => ({
            captureExecutionRunResumeMaterialization: (runId: string, occurrenceId: string) =>
                input.readHost()?.captureResumeMaterialization(runId, occurrenceId) ?? null,
            captureExecutionRunRequester: async (runId: string) => await input.readHost()?.captureRequester(runId) ?? null,
        }) as never,
        isCurrent: () => true,
    });
    const accounts = createSpawnBindingAccountApi({ token: credentials.token });
    const bridge = createExecutionRunConnectedServicesBridge({
        captureRunnerIdentity,
        acquireAgentPurposeContributions: async ({ agentId }) => ({
            contributions: fixture.contributes, catalogEntry: fixture.contributes.catalogEntriesById[agentId],
            isCurrent: () => true, release: async () => {},
        }),
        async resolveAuthForSpawn(request) {
            const admitted = await admitConnectedServiceAuthForSpawn({
                ...request, api, credentials, ownMachine: true,
                qualifiedConnectedAccountApi: { readGroup: accounts.readGroup, listAccounts: input.listAccounts },
            });
            if (!admitted) return null;
            const requested = ConnectedServiceBindingsV2Schema.parse(request.connectedServicesBindingsRaw);
            // Substitute the vendor login at the materialization boundary. The real admission
            // determines which credentials the Agent sees.
            const activeProfileId = [...admitted.groupSelections.values()][0]?.activeProfileId;
            if (!activeProfileId) throw new Error('Expected an owned account');
            return {
                env: { RUN_PROVIDER_URL: input.nativeUrl, RUN_PROVIDER_TOKEN: `key-${activeProfileId}`,
                    [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeAdmittedConnectedServiceSelections(admitted)! },
                connectedServicesBindings: ConnectedServiceBindingsV2Schema.parse({
                    v: 2,
                    bindingsByServiceId: Object.fromEntries(admitted.selections.map(selection => [
                        selection.serviceId, requested.bindingsByServiceId[selection.serviceId],
                    ])),
                }),
                qualifiedPurposeBindingSnapshot: null, cleanupOnFailure: null, cleanupOnExit: null,
            };
        },
        registerRunTargets({ connectedServiceSelectionsEnv }) { input.onRegistered(connectedServiceSelectionsEnv); },
        unregisterRunTargets() {},
        resolveRunMaterializedRoot: () => null, createAdoptedRootCleanup: () => null,
        purposeBindingOwner: { activatePurposeBindings: async () => { throw new Error('Unexpected request-auth materialization'); } },
        requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 0,
        createRedactionLease: () => createProviderRedactionLease({ values: [] }),
        clearTerminalCleanupReceipt: clearExecutionRunConnectedServicesCleanupReceipt,
    });
    const controlToken = 'pool-run-fixture';
    const app = createDaemonControlApp({
        getChildren: () => [], machineId: fixture.machineId, controlToken, stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
        requestShutdown() {}, onHappySessionWebhook() {},
        verifyRunMaterializeToken: provided => isValidConnectedServiceRunMaterializeToken(provided, controlToken),
        materializeConnectedServicesForExecutionRun: bridge.materialize,
        releaseConnectedServicesForExecutionRun: bridge.release,
        completeConnectedServiceRuntimeTurnForExecutionRun: bridge.completeRuntimeTurn,
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Expected the daemon port');
    writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'test', controlToken });
    return app;
}
