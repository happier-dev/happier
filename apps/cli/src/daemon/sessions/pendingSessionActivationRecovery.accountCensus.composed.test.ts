import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { enqueuePendingQueueV2MessageViaHttp } from '@/api/session/pendingQueueV2Transport';
import { reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createDaemonPluginRuntimeOwner } from '@/plugins/daemon/runtimeOwner';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionMachineAccessKeyInTx } from '../../../../server/sources/app/accessKeys/sessionMachineAccessKeyMutations';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { startWorkflowApprovedOperationServer } from '../../../../server/sources/testkit/workflowApprovedOperationServer.testkit';
import { activatePendingInactiveSession, type PendingSessionResumePort } from './activatePendingInactiveSession';
import { createPendingSessionActivationRecovery } from './pendingSessionActivationRecovery';

it('replays the same queued legacy Session input after a cold Account plugin census failure', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-pending-account-census-'));
    const machineId = randomUUID();
    let homeAvailable = false;
    let home: Awaited<ReturnType<typeof startWorkflowApprovedOperationServer>> | undefined;
    let owner: ReturnType<typeof createDaemonPluginRuntimeOwner> | undefined;
    const post = axios.post;
    try {
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        reloadConfiguration();
        const installation = await readOrCreateInstallationIdentity();
        const boundHome = await startWorkflowApprovedOperationServer({ installedMachine: { machineId, installation, happyHomeDir: directory } });
        home = boundHome;
        const ownerCredentials = { token: boundHome.installedToken!, encryption: null };
        await db.machine.update({ where: { id: machineId }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
            if (!String(url).endsWith('/intents/list')) return post(url, body, options);
            if (!homeAvailable) throw new axios.AxiosError('Home is starting', 'ECONNREFUSED');
            return post(url, body, options);
        });
        const unused = async (): Promise<never> => { throw new Error('Unexpected Connected Account operation'); };
        const runtime = createDaemonPluginRuntimeOwner({
            happyHomeDir: directory, staleCandidateCleanup: 'disabled', reloadController: pluginReloadController,
            connectedAccounts: { getBinding: unused, requestSelection: unused, materialize: unused,
                listAccounts: unused, materializeListedAccount: unused,
                watch: () => { throw new Error('Unexpected Connected Account watch'); } },
            accountStorageDependencies: {
                readCredentials: async () => ownerCredentials,
                isCurrentAccount: () => true,
                resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(ownerCredentials),
                resolveBaseUrl: () => boundHome.baseUrl,
            },
        });
        owner = runtime;
        await runWithServerHttpBaseUrl(boundHome.baseUrl, () => runtime.initialize());
        expect(pluginReloadController.getState().activeRegistry?.contributes.pluginEnablementById?.['happier.agent.claude'])
            .toMatchObject({ enabled: false, unavailableCode: 'plugin_account_census_failed' });

        const createQueuedLegacySession = async (flavor: string) => {
          const sessionId = randomUUID();
          const requestId = randomUUID();
          const runtimeMachineTarget = { homeId: boundHome.homeId, accountId: boundHome.accountId, sessionId, machineId,
            installationId: installation.installationId };
          await db.session.create({ data: { id: sessionId, accountId: boundHome.accountId, tag: randomUUID(), active: false,
            encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata({ machineId, path: directory, flavor,
              ...(flavor === 'claude' ? { claudeSessionId: randomUUID() } : {}) })), runtimeMachineTarget } });
          expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
            accountId: boundHome.accountId, sessionId, machineId, data: MACHINE_PLAIN_DATA_KEY_MARKER,
          }))).toMatchObject({ ok: true });
          expect(await enqueuePendingQueueV2MessageViaHttp({ token: boundHome.token, sessionId, executionAuthority: 'present_user',
            body: { localId: requestId, messageRole: 'user', targetMachineId: machineId, requestedAction: { v: 1, kind: 'enqueue' },
              resumeWhenAvailable: true, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue.' } } } },
          }).catch((error: unknown) => {
              if (axios.isAxiosError(error)) throw new Error(`Pending enqueue failed: ${error.response?.status} ${JSON.stringify(error.response?.data)}`);
              throw error;
          })).toMatchObject({ didWrite: true });
          return { sessionId, requestId };
        };

        await runWithServerHttpBaseUrl(boundHome.baseUrl, async () => {
          const queued = await createQueuedLegacySession('claude');
          const unknown = await createQueuedLegacySession('missing-agent');
          const startAgent = vi.fn<PendingSessionResumePort>(async () => ({ type: 'success', sessionId: queued.sessionId }));
          const outcomes = new Map<string, Awaited<ReturnType<typeof activatePendingInactiveSession>>>();
          const recovery = createPendingSessionActivationRecovery({ token: ownerCredentials.token, activate: async input => {
            outcomes.set(input.sessionId, await activatePendingInactiveSession({ ...input, credentials: ownerCredentials,
              machineId, spawnSessionForInternalResume: startAgent }));
          }, warn: (_message, _input, error) => { throw error; } });

          await recovery.recoverAfterConnect();
          expect(outcomes.get(queued.sessionId)).toEqual({ status: 'not-needed', reason: 'spawn-retryable' });
          expect(outcomes.get(unknown.sessionId)).toMatchObject({ status: 'rejected', reason: 'identity-unavailable' });
          expect(await db.session.findUniqueOrThrow({ where: { id: queued.sessionId } })).toMatchObject({
            pendingActivationStatus: 'waiting', pendingActivationRequestId: queued.requestId,
          });
          expect(await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: unknown.sessionId, localId: unknown.requestId } },
          })).toMatchObject({ status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' });
          expect(startAgent).not.toHaveBeenCalled();

          homeAvailable = true;
          await recovery.recoverAfterConnect();
          expect(outcomes.get(queued.sessionId)).toEqual({ status: 'activated' });
          expect(startAgent).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ existingSessionId: queued.sessionId, directory,
              backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: 'claude' } }),
            expect.objectContaining({ requestId: queued.requestId }),
          );
        });
    } finally {
        try {
            await owner?.changeService.shutdown();
            await pluginReloadController.shutdown();
        } finally {
            vi.restoreAllMocks();
            vi.unstubAllEnvs();
            reloadConfiguration();
            await home?.close();
            await rm(directory, { recursive: true, force: true });
        }
    }
}, 120_000);
