import { expect, it, vi } from 'vitest';

import type { HostProviderInputOutcomeEvidence, SessionProviderInputOutcomePort } from '@happier-dev/agent-session-host/providerInputOutcome';

import { ApiClient } from '@/api/api';
import { ApiSessionClient } from '@/api/session/sessionClient';
import type { MaterializeNextPendingResult } from '@/api/session/sessionClientPort';
import { configuration } from '@/configuration';
import * as daemonControl from '@/daemon/controlClient';
import { createDeferred } from '@/testkit/async/deferred';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';

import { createLifecycleParams } from './lifecycle.testkit';
import { runHostSessionRuntime, type HostSessionRuntimeDeps } from './runHostSessionRuntime';

it('keeps later Pending input behind a single-account refusal until quota resets', async () => {
    const { config, runtime, deps } = createLifecycleParams();
    const path = configuration.happyHomeDir;
    const credentials = { token: 'quota-order-token', encryption: null };
    const serviceId = 'happier.agent.codex/openai-codex';
    const profileId = 'work';
    const queued = ['input-2', 'input-3'];
    const claimed: string[] = [];
    let waitSaved = false;
    const saveWait = createDeferred();
    const retirement = vi.spyOn(daemonControl, 'notifyDaemonConnectedServiceTurnLifecycle').mockResolvedValue({
        status: 'continue', turnCustody: { status: 'recorded', activeTurnId: null },
    });
    const report = vi.spyOn(daemonControl, 'notifyDaemonConnectedServiceRuntimeAuthFailure').mockImplementation(async () => {
        await saveWait.promise;
        waitSaved = true;
        return { ok: true };
    });
    const pending = () => ({
        known: true as const, pendingCount: queued.length, pendingBlockedCount: waitSaved ? 1 : 0, pendingVersion: claimed.length,
    });
    const session = createMutableApiSessionClientFixture({
        metadata: createTestMetadata({ path, permissionMode: 'default',
            mcpSelectionV1: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] },
        }),
        overrides: {
            bindSessionAttachmentNativeRuntime: ApiSessionClient.prototype.bindSessionAttachmentNativeRuntime,
            enqueueSessionTurnMutation: async () => undefined,
            activateDurableMutationDelivery: async () => undefined,
            claimCurrentSessionPublisherAuthorityForStartup: async () => ({ status: 'claimed' }),
            deactivateDurableMutationDelivery: () => undefined,
            enqueueRegisteredSessionStateFieldMutation: async () => undefined,
            enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: false }),
            getServerIdentityId: () => 'quota-order-home',
            getPendingQueueState: pending,
            readPendingQueueStateForLiveWork: async () => pending(),
            hasPendingProviderInput: localId => localId === 'input-2' && claimed.includes(localId),
            onUserMessage: () => undefined,
            observeProviderInputSettlement: async () => true,
            async materializeNextPendingMessageSafely(): Promise<MaterializeNextPendingResult> {
                if (waitSaved) return { type: 'deferred', reason: 'waiting_for_quota_reset' };
                const localId = queued.shift();
                if (!localId) return { type: 'no_pending' };
                claimed.push(localId);
                return { type: 'materialized', localId, seq: claimed.length, content: localId };
            },
            readAdmittedUsageLimitRecoveryPreference: () => undefined,
            readRolePromptOrganization: async () => ({}),
            setSessionRuntimeControls: () => undefined,
            subscribeExecutionRunWorkerUpdates: () => () => undefined,
            subscribeExecutionRunActivitySnapshots: () => () => undefined,
        },
    });
    let deliverOutcome: ((outcome: HostProviderInputOutcomeEvidence) => void) | null = null;
    const setOnPromptDeliveryOutcome: SessionProviderInputOutcomePort['setOnPromptDeliveryOutcome'] = callback => {
        deliverOutcome = callback;
    };
    const operations = {
        ...runtime,
        setOnPromptDeliveryOutcome,
    };
    const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
    const prompt = vi.fn<NonNullable<HostSessionRuntimeDeps['runPermissionModePromptLoopFn']>>();
    prompt.mockImplementation(async ({ inputConsumer }) => {
        if (!inputConsumer || !deliverOutcome) throw new Error('Runner did not bind provider input');
        await inputConsumer.drainPending();
        expect(claimed).toEqual(['input-2']);

        deliverOutcome({
            type: 'input-rejected', localInputId: 'input-2', userMessageSeq: 1, rejectedTurnId: 'turn-2', retryable: false,
            diagnostic: {
                code: 'agent_session_error', severity: 'error', message: "You've hit your usage limit.",
                details: { runtimeAuthClassification: {
                    kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account',
                    serviceId, profileId, groupId: null, source: 'structured_provider_error',
                } },
            },
        });
        await vi.waitFor(() => expect(report).toHaveBeenCalledWith(
            expect.objectContaining({ classification: expect.objectContaining({
                profileId, groupId: null, rejectedInput: expect.objectContaining({ localId: 'input-2' }),
            }) }), expect.anything(),
        ));

        await inputConsumer.drainPending();
        expect(claimed).toEqual(['input-2']);

        saveWait.resolve();
        // On quota reset the Home releases the refused original ahead of the queued follow-up.
        await vi.waitFor(() => expect(waitSaved).toBe(true));
        queued.unshift('input-2');
        waitSaved = false;
        await vi.waitFor(async () => expect(await inputConsumer.drainPending()).toMatchObject({ materialized: 1 }));
        await inputConsumer.drainPending();
        expect(claimed).toEqual(['input-2', 'input-2', 'input-3']);
    });
    try {
        const api = await ApiClient.create(credentials);
        await runHostSessionRuntime({ credentials, directory: path, startedBy: 'daemon', accountSettingsContext: null }, {
            ...config,
            machineMetadata: { ...config.machineMetadata, happyHomeDir: path },
            startRuntimeBeforeFirstPrompt: true,
            createSessionRuntime: async () => ({ operations, nativeRuntime: operations }),
        }, {
            initializeBackendApiContextFn: async () => ({ api, machineId: 'quota-order-machine' }),
            initializeBackendRunSessionFn: async () => ({ session, reconnectionHandle: null,
                reportedSessionId: session.sessionId, attachedToExistingSession: false }),
            sessionLoopLifecycleDeps: deps,
            runPermissionModePromptLoopFn: prompt,
        });
        expect(prompt).toHaveBeenCalledOnce();
    } finally {
        saveWait.resolve();
        report.mockRestore();
        retirement.mockRestore();
        restoreHttp();
    }
});
