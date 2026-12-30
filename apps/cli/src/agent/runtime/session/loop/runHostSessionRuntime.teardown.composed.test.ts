import { expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { ApiSessionClient } from '@/api/session/sessionClient';
import { ApiClient } from '@/api/api';
import { configuration } from '@/configuration';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { logger } from '@/ui/logger';

import { createLifecycleParams } from './lifecycle.testkit';
import { runHostSessionRuntime } from './runHostSessionRuntime';

it.each(['model observer', 'worker updates'] as const)('clears Session controls and retires Voice when %s cannot unsubscribe', async (boundary) => {
    const promptFailure = new Error('Prompt failed');
    const releaseFailure = Object.assign(new Error('Subscription close failed'), { code: 'EIO' });
    const provider = { pluginId: 'test.agent', localId: 'voice' };
    const closeWorkerUpdates = vi.fn(() => {
        if (boundary === 'worker updates') throw releaseFailure;
    });
    const credentials = { token: 'host-teardown-token', encryption: null };
    const path = configuration.happyHomeDir;
    const setSessionRuntimeControls = vi.fn();
    const pending = { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 0 } as const;
    const session = createMutableApiSessionClientFixture({
        metadata: createTestMetadata({ path, permissionMode: 'default',
            mcpSelectionV1: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] },
        }),
        overrides: {
            bindSessionAttachmentNativeRuntime: ApiSessionClient.prototype.bindSessionAttachmentNativeRuntime,
            hasOwnerMetadataAuthority: () => true,
            canWriteOwnerMetadata: () => true,
            refreshSessionSnapshotFromServerRequired: async () => undefined,
            enqueueSessionTurnMutation: async () => undefined,
            activateDurableMutationDelivery: async () => undefined,
            claimCurrentSessionPublisherAuthorityForStartup: async () => ({ status: 'claimed' }),
            deactivateDurableMutationDelivery: () => undefined,
            enqueueRegisteredSessionStateFieldMutation: async () => undefined,
            enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: false }),
            getPendingQueueState: () => pending,
            getServerIdentityId: () => 'host-teardown-home',
            hasPendingProviderInput: () => false,
            onUserMessage: () => undefined,
            readPendingQueueStateForLiveWork: async () => pending,
            readRolePromptOrganization: async () => ({}),
            setSessionRuntimeControls,
            subscribeExecutionRunWorkerUpdates: () => closeWorkerUpdates,
            subscribeExecutionRunActivitySnapshots: () => () => undefined,
        },
    });
    let observers = 0;
    const model = { currentModelId: 'default', models: [{ id: 'default', name: 'Default' }] };
    const { config, runtime: operations } = createLifecycleParams();
    const nativeRuntime = {
        ...operations,
        models: {
            read: () => model,
            subscribe() {
                const observer = ++observers;
                return { dispose() { if (observer === 1 && boundary === 'model observer') throw releaseFailure; } };
            },
        },
    };
    const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
    const warning = vi.spyOn(logger, 'warn');
    const inspect = () => session.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_INSPECT, { v: 1, provider });
    const prompt = vi.fn(async () => {
        await expect(inspect()).resolves.toMatchObject({ ok: true, status: 'available' });
        throw promptFailure;
    });
    try {
        const api = await ApiClient.create(credentials);
        const outcome = runHostSessionRuntime({
            credentials, directory: path, startedBy: 'daemon', accountSettingsContext: null,
        }, {
            ...config,
            machineMetadata: { ...config.machineMetadata, happyHomeDir: path },
            startRuntimeBeforeFirstPrompt: true,
            agentSessionRealtimeVoiceAuthority: {
                occurrenceId: 'voice-test-occurrence',
                policyAgentRef: { pluginId: provider.pluginId, localId: 'agent' },
                resolveDeclaration: () => null,
                isCurrent: () => true,
                resolveProviderOccurrenceId: () => 'voice-test-occurrence',
                resolveRetirementSignal: () => null,
                resolveConversation: () => ({
                    conversation: {
                        inspect: async () => ({ status: 'available', transport: 'webrtc' }),
                        start: async () => { throw new Error('The test only inspects Voice'); },
                    },
                    retirementSignal: null,
                }),
            },
            createSessionRuntime: async () => ({ operations, nativeRuntime }),
        }, {
            initializeBackendApiContextFn: async () => ({ api, machineId: 'host-teardown-machine' }),
            initializeBackendRunSessionFn: async () => ({ session, reconnectionHandle: null,
                reportedSessionId: session.sessionId, attachedToExistingSession: false }),
            runPermissionModePromptLoopFn: prompt,
        });
        const failure = await outcome.catch(error => error);
        if (prompt.mock.calls.length === 0) throw failure ?? new Error('Host did not start');
        expect(prompt).toHaveBeenCalledOnce();
        expect(failure).toBe(promptFailure);
        expect(setSessionRuntimeControls).toHaveBeenCalledWith(expect.objectContaining({}));
        expect(setSessionRuntimeControls).toHaveBeenLastCalledWith(null);
        expect(closeWorkerUpdates).toHaveBeenCalledOnce();
        await expect(inspect()).resolves.toMatchObject({ ok: false, reason: 'unsupported_runtime' });
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('Session teardown failed'), expect.objectContaining({ errorCode: 'EIO' }));
    } finally {
        warning.mockRestore();
        restoreHttp();
    }
});
