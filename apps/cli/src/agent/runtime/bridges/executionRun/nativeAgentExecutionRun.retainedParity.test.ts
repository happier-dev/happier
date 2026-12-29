import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import type { AgentRuntime, AgentSessionConfigurationSnapshot, AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { readRuntimeTurnFailureAlreadySurfacedEvent } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { PersonalSessionModelRefSchema } from '@happier-dev/protocol/providers/selection/v2';
import {
    createNativeAgentSessionInteractionHostRuntime,
    type NativeAgentSessionContextLeaseFactory,
} from './nativeAgentExecutionRun';
import { createVoiceSessionContextLease } from './testkit/nativeSessionContext';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import { createRetainedExecutionRunInputDelivery } from './pending/retainedExecutionRunInputDelivery';
import { createVoiceSessionRuntimeThroughNativeFactory, createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { createDeferred } from '@/testkit/async/deferred';
import type { ExecutionRunState } from './executionRunTypes';
import { sendBackendLongLivedRun } from './send/backendLongLivedPrompt';
import { buildExecutionRunConfiguration } from './runtime/openInputs';

describe('native Session Run parity', () => {
    it('uses the Session configuration projection for fresh and retained native opens', async () => {
        const rawOverrides = {
            v: 1 as const,
            updatedAt: 23,
            overrides: {
                'model-only': { value: 'high', updatedAt: 17 },
                global: { value: 'off', updatedAt: 23 },
            },
        };
        const sessionMetadata = createTestMetadata({
            flavor: 'claude',
            sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 1, currentModelId: 'native-b', availableModels: [
                { id: 'native-a', name: 'Native A', modelOptions: [{ id: 'model-only', name: 'Model-only', type: 'select', currentValue: 'low' }] },
                { id: 'native-b', name: 'Native B' },
            ] },
            sessionConfigOptionsV1: { v: 1, agentId: 'claude', updatedAt: 1,
                configOptions: [{ id: 'global', name: 'Global', type: 'select', currentValue: 'off' }] },
            sessionConfigOptionOverridesV1: { v: 1, updatedAt: 3, overrides: {
                'parent-only': { value: 'stale', updatedAt: 3 },
            } },
        });
        const models = { models: [
            { id: 'native-a', name: 'Native A', modelOptions: [{ id: 'model-only', name: 'Model-only', type: 'select', currentValue: 'low' }] },
            { id: 'native-b', name: 'Native B' },
        ] } as const;
        const project = (input: Readonly<{
            modelId: string | null;
            selectionSource: 'explicit' | 'inherited';
            providerConnectionId?: ReturnType<typeof ProviderConnectionIdSchema.parse>;
            providerModelOptions?: readonly Readonly<{ id: string }>[],
        }>): AgentSessionConfigurationSnapshot => projectAgentSessionConfigurationFromMetadataSnapshot({
            metadata: sessionMetadata,
            models,
            configurationOptions: rawOverrides,
            ...(input.providerConnectionId !== undefined ? { modelSelection: {
                modelId: input.modelId ?? 'native-b', providerConnectionId: input.providerConnectionId,
            } } : input.modelId === null ? {} : { modelSelection: { modelId: input.modelId, providerConnectionId: null } }),
            ...(input.providerModelOptions !== undefined ? { providerModelOptions: input.providerModelOptions } : {}),
            mode: { value: 'plan', updatedAtMs: 71 },
            model: { value: input.modelId, updatedAtMs: input.modelId === null ? 0 : 73, selectionSource: input.selectionSource },
            permissionIntent: { value: 'read-only', updatedAtMs: 79 },
            workspaceWrites: 'deny',
            allowedTools: ['mcp__project__*'],
            unlistedTools: 'deny',
        });
        const canonical = project({ modelId: 'native-b', selectionSource: 'explicit' });
        expect(canonical).toEqual({
            mode: { value: 'plan', updatedAtMs: 71 },
            model: { value: 'native-b', updatedAtMs: 73, selectionSource: 'explicit' },
            permissionIntent: { value: 'read-only', updatedAtMs: 79 },
            workspaceWrites: 'deny',
            allowedTools: ['mcp__project__*'],
            unlistedTools: 'deny',
            options: { global: { value: 'off', updatedAtMs: 23 }, 'parent-only': { value: 'stale', updatedAtMs: 3 } },
        });
        const unknownModel = project({ modelId: 'unknown-native-model', selectionSource: 'explicit' });
        const providerConnectionId = ProviderConnectionIdSchema.parse('provider-collision');
        const providerQualifiedCollision = project({
            modelId: 'native-b', selectionSource: 'explicit', providerConnectionId,
            providerModelOptions: [{ id: 'model-only' }],
        });
        const providerWithoutDescriptor = project({
            modelId: 'native-b', selectionSource: 'explicit', providerConnectionId,
        });
        const auto = project({ modelId: null, selectionSource: 'explicit' });
        const omitted = project({ modelId: null, selectionSource: 'inherited' });
        expect(unknownModel.options).toEqual({
            'model-only': { value: 'high', updatedAtMs: 17 }, global: { value: 'off', updatedAtMs: 23 },
            'parent-only': { value: 'stale', updatedAtMs: 3 },
        });
        expect(providerQualifiedCollision.options).toEqual({
            'model-only': { value: 'high', updatedAtMs: 17 }, global: { value: 'off', updatedAtMs: 23 },
            'parent-only': { value: 'stale', updatedAtMs: 3 },
        });
        // A same-id native catalog row cannot make an unbound Provider descriptor known.
        expect(providerWithoutDescriptor.options).toEqual(providerQualifiedCollision.options);

        const forwarded = buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            modelId: 'native-b',
            modelSelectionSource: 'explicit',
            configuration: canonical,
            sessionConfigOptionOverrides: rawOverrides,
            permissionMode: 'read_only',
            workspaceWrites: 'deny',
            allowedTools: ['mcp__project__*'],
            unlistedTools: 'deny',
            updatedAtMs: 999,
        });
        expect(forwarded.configuration).toEqual(canonical);
        // Matching Session metadata supplies model applicability only. Its own
        // parent intent cannot leak into an independently admitted Run.
        const selectedNativeOpen = buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            modelId: 'native-a', modelSelectionSource: 'explicit', sessionMetadata,
            sessionConfigOptionOverrides: rawOverrides, permissionMode: 'read_only', updatedAtMs: 999,
        });
        expect(selectedNativeOpen.configuration).toMatchObject({
            model: { value: 'native-a', updatedAtMs: 999, selectionSource: 'explicit' },
            options: {
                'model-only': { value: 'high', updatedAtMs: 17 },
                global: { value: 'off', updatedAtMs: 23 },
            },
        });
        expect(selectedNativeOpen.configuration.options).toEqual({
            'model-only': { value: 'high', updatedAtMs: 17 }, global: { value: 'off', updatedAtMs: 23 },
        });
        const automaticOpen = buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            modelSelectionSource: 'explicit', sessionMetadata, sessionConfigOptionOverrides: rawOverrides,
            permissionMode: 'read_only', updatedAtMs: 999,
        });
        expect(automaticOpen.configuration).toMatchObject({
            model: { value: null, updatedAtMs: 0, selectionSource: 'explicit' },
            options: {
                'model-only': { value: 'high', updatedAtMs: 17 },
                global: { value: 'off', updatedAtMs: 23 },
            },
        });
        expect(automaticOpen.configuration.options).toEqual({
            'model-only': { value: 'high', updatedAtMs: 17 }, global: { value: 'off', updatedAtMs: 23 },
        });
        expect(buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            modelSelection: PersonalSessionModelRefSchema.parse({
                source: 'connected_account',
                purpose: { consumer: { pluginId: 'happier.provider.fixture', localId: 'inference' }, purpose: 'inference' },
                endpointTemplateId: 'openai-responses', agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'native-a',
            }),
            sessionMetadata, sessionConfigOptionOverrides: rawOverrides, permissionMode: 'read_only', updatedAtMs: 999,
        }).configuration.options).toEqual({
            'model-only': { value: 'high', updatedAtMs: 17 }, global: { value: 'off', updatedAtMs: 23 },
        });
        // The selected runner is authoritative for this detached open. A
        // carried parent selection must not change which model is opened.
        expect(buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelId: 'native-b',
            modelSelectionSource: 'explicit', configuration: {
                ...canonical, model: { value: 'stale-parent-model', updatedAtMs: 50, selectionSource: 'inherited' },
            },
            permissionMode: 'read_only', updatedAtMs: 999,
        }).configuration.model).toEqual({ value: 'native-b', updatedAtMs: 999, selectionSource: 'explicit' });
        expect(buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, configuration: unknownModel,
            sessionConfigOptionOverrides: rawOverrides, permissionMode: 'read_only', updatedAtMs: 999,
        }).configuration).toEqual(unknownModel);
        expect(buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, configuration: providerQualifiedCollision,
            sessionConfigOptionOverrides: rawOverrides, permissionMode: 'read_only', updatedAtMs: 999,
        }).configuration).toEqual(providerQualifiedCollision);
        expect(buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, configuration: auto,
            permissionMode: 'read_only', updatedAtMs: 999,
        }).configuration.model).toEqual(auto.model);
        expect(buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, configuration: omitted,
            permissionMode: 'read_only', updatedAtMs: 999,
        }).configuration.model).toEqual(omitted.model);

        const providerSessionResume = {
            kind: 'provider_session.v1', providerSessionId: 'provider-session-with-config', source: 'cloud',
        } as const;
        const admittedConfiguration = {
            ...canonical, permissionIntent: { value: 'yolo', updatedAtMs: 70 } as const, workspaceWrites: 'allow',
            allowedTools: ['mcp__project__*', 'shell'], unlistedTools: 'ask', providerSessionResume,
        } as const;
        const narrowed = buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, configuration: admittedConfiguration,
            permissionMode: 'no_tools', workspaceWrites: 'deny', allowedTools: ['mcp__project__build'],
            unlistedTools: 'ask', updatedAtMs: 999,
        });
        expect(narrowed.configuration).toMatchObject({
            mode: canonical.mode, model: canonical.model, options: canonical.options,
            permissionIntent: { value: 'read-only', updatedAtMs: 999 }, workspaceWrites: 'deny',
            allowedTools: [], unlistedTools: 'deny',
        });

        const boundary = createNativeSessionBoundary();
        const createHost = (runId: string) => createNativeAgentSessionInteractionHostRuntime({
            runtime: { sessions: { open: boundary.open } },
            lease: { pluginId: 'acme.configuration', pluginVersion: '1.0.0', agentId: 'acme.configuration/default',
                localAgentId: 'default', occurrenceId: runId, isCurrent: () => true },
            options: { cwd: '/repo', runId, scope: 'detached', backendId: 'acme.configuration/default',
                runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                modelId: 'native-b', permissionMode: 'read_only', workspaceWrites: 'deny',
                configuration: narrowed.configuration, start: { intent: 'delegate' } },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        const fresh = createHost('native-configuration-fresh');
        try {
            await fresh.provisionRuntime({ initialPrompt: 'Open with the admitted configuration' });
            expect(boundary.opens[0]).toMatchObject({
                kind: 'create', configuration: { ...narrowed.configuration, providerSessionResume },
            });
            boundary.complete();
            await fresh.waitForTurnCompletion?.();
        } finally {
            await fresh.dispose();
        }

        const retained = createHost('native-configuration-retained');
        try {
            await retained.provisionRuntime({ resumeRuntimeId: 'provider-session-with-config' });
            expect(boundary.opens[1]).toMatchObject({
                kind: 'resume', providerSessionId: 'provider-session-with-config',
                configuration: { ...narrowed.configuration, providerSessionResume },
            });
        } finally {
            await retained.dispose();
        }

        // With no Session carrier yet, the retained native owner still uses the
        // same fallback projector and cannot widen an admitted no-tools scope.
        const fallback = createNativeAgentSessionInteractionHostRuntime({
            runtime: { sessions: { open: boundary.open } },
            lease: { pluginId: 'acme.configuration', pluginVersion: '1.0.0', agentId: 'acme.configuration/default',
                localAgentId: 'default', occurrenceId: 'native-configuration-fallback', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'native-configuration-fallback', scope: 'detached',
                backendId: 'acme.configuration/default', modelId: 'native-b', permissionMode: 'no_tools',
                workspaceWrites: 'deny', sessionConfigOptionOverrides: rawOverrides,
                start: { intent: 'delegate', allowedTools: ['mcp__project__build'], unlistedTools: 'ask' } },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        try {
            await fallback.provisionRuntime({ initialPrompt: 'Open fallback with no tools' });
            expect(boundary.opens[2]).toMatchObject({
                kind: 'create', configuration: {
                    model: { value: 'native-b', updatedAtMs: 0, selectionSource: 'inherited' },
                    permissionIntent: { value: 'read-only', updatedAtMs: 0 }, workspaceWrites: 'deny',
                    allowedTools: [], unlistedTools: 'deny',
                    options: {
                        'model-only': { value: 'high', updatedAtMs: 17 },
                        global: { value: 'off', updatedAtMs: 23 },
                    },
                },
            });
            boundary.complete();
            await fallback.waitForTurnCompletion?.();
        } finally {
            await fallback.dispose();
        }
    });

    it('awaits the Run’s Session context cleanup before retirement', async () => {
        const boundary = createNativeSessionBoundary();
        const cleanupEntered = createDeferred<void>();
        const releaseCleanup = createDeferred<void>();
        let cleanupFinished = false;
        const host = createNativeAgentSessionInteractionHostRuntime({
            runtime: { sessions: { open: boundary.open } },
            lease: { pluginId: 'acme.cleanup', pluginVersion: '1.0.0', agentId: 'acme.cleanup/default',
                localAgentId: 'default', occurrenceId: 'cleanup-fixture', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-cleanup', scope: 'session_owned', backendId: 'acme.cleanup/default',
                permissionMode: 'read_only', start: { intent: 'review' } },
            sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal,
                async dispose() { cleanupEntered.resolve(); await releaseCleanup.promise; cleanupFinished = true; } }),
        });
        await host.provisionRuntime({ initialPrompt: 'Prepare the Session-owned Run' });
        boundary.complete();
        await host.waitForTurnCompletion?.();
        let retired = false;
        const retirement = host.dispose().then(() => { retired = true; });
        try {
            await cleanupEntered.promise;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(retired).toBe(false);
        } finally { releaseCleanup.resolve(); await retirement; }
        expect(cleanupFinished).toBe(true);
    });

    it.each(['bob', 'carol', null])('carries requester %s privately on the first bounded Run input', async accountId => {
        const attribution = materializeActionRequestAttributionV1({ requestRef: 'finite-request',
            requester: accountId ? { serverId: 'home', accountId } : null,
            persona: { serverId: 'home', sessionId: 'session-parent' }, origin: null });
        const boundary = createNativeSessionBoundary();
        let readWitness: (() => AgentInvocationTurnAdmissionWitness | null) | undefined;
        const host = createNativeAgentSessionInteractionHostRuntime({ runtime: { sessions: { open: boundary.open } },
            lease: { pluginId: 'acme.cause', pluginVersion: '1.0.0', agentId: 'acme.cause/default',
                localAgentId: 'default', occurrenceId: 'finite-cause-fixture', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'finite-cause', scope: 'session_owned', backendId: 'acme.cause/default',
                permissionMode: 'read_only', actionRequestAttributionV1: attribution, start: { intent: 'delegate' } },
            sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal, readActiveTurnAdmissionWitness }) => {
                readWitness = readActiveTurnAdmissionWitness;
                return createVoiceSessionContextLease({ services, signal, async dispose() {} });
            },
        });
        try {
            await host.provisionRuntime({ initialPrompt: 'Execute admitted work' });
            expect(readWitness?.()?.actionRequestAttributionV1).toEqual(attribution);
            expect(boundary.opens[0]).not.toHaveProperty('actionRequestAttributionV1');
            expect(boundary.inputs[0]).not.toHaveProperty('actionRequestAttributionV1');
            boundary.complete();
            await host.waitForTurnCompletion?.();
        } finally { await host.dispose(); }
    });
    it('retains each admitted input requester and uses the Run starter when the Agent wakes itself', async () => {
        const boundary = createNativeSessionBoundary();
        const starter = materializeActionRequestAttributionV1({ requestRef: 'starter-request',
            requester: { serverId: 'home', accountId: 'guest-starter' }, persona: { serverId: 'home', sessionId: 'session-parent' }, origin: null });
        const ceiling = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } as const;
        type WakeEvent = Extract<AgentSessionRuntimeEvent, { kind: 'turn-start' | 'turn-complete' }>;
        let publishWake: ((event: Omit<Extract<WakeEvent, { kind: 'turn-start' }>, 'sessionId' | 'sequence' | 'emittedAtMs'>
            | Pick<Extract<WakeEvent, { kind: 'turn-complete' }>, 'kind' | 'turnId'>) => void) | undefined;
        let readWitness: (() => AgentInvocationTurnAdmissionWitness | null) | undefined;
        const runtime: AgentRuntime = { sessions: { async open(request) {
            const agent = await boundary.open(request);
            return { ...agent, watch(listener) {
                let sequence = 0;
                publishWake = event => listener({ ...event, sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: Date.now() });
                return agent.watch(event => {
                    sequence = event.sequence;
                    listener(event);
                });
            } };
        } } };
        const host = createNativeAgentSessionInteractionHostRuntime({ runtime,
            lease: { pluginId: 'acme.cause', pluginVersion: '1.0.0', agentId: 'acme.cause/default',
                localAgentId: 'default', occurrenceId: 'cause-fixture', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-cause', scope: 'session_owned', backendId: 'acme.cause/default',
                permissionMode: 'yolo', actionRequestAttributionV1: starter, causalPermissionAuthority: ceiling,
                start: { intent: 'delegate', runClass: 'bounded', retentionPolicy: 'resumable' } },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal, readActiveTurnAdmissionWitness }) => {
                readWitness = readActiveTurnAdmissionWitness;
                return createVoiceSessionContextLease({ services, signal, async dispose() {} });
            },
        });
        const controller: ExecutionRunBackendController = {
            kind: 'backend', controllerOccurrenceId: 'cause-controller', backend: host, backendSupportsResume: true,
            runtimeId: 'run-cause', buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
            cancelled: false, turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
            admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
            terminalPromise: Promise.resolve(), resolveTerminal() {},
        };
        const delivery = createRetainedExecutionRunInputDelivery({ runId: 'run-cause', runs: new Map(), controller,
            authorizeProviderEffect: async () => ({ ok: true }) });
        try {
            await host.provisionRuntime({ resumeRuntimeId: 'registry-native-session' });
            const attribution = materializeActionRequestAttributionV1({ requestRef: 'bob-input',
                requester: { serverId: 'home', accountId: 'bob' }, persona: { serverId: 'home', sessionId: 'session-parent' }, origin: null });
            await expect(delivery.delivery.deliver({ role: 'user', content: { type: 'text', text: 'Bob request' },
                localId: 'bob-input', authorAccountId: 'bob', inputAdmissionReceipt: null, pendingProviderAction: null,
                actionRequestAttributionV1: attribution }, new AbortController().signal)).resolves.toEqual({ status: 'admitted' });
            expect(readWitness?.()?.actionRequestAttributionV1).toEqual(attribution);
            expect(host.readActiveTurnAdmissionWitness?.()?.actionRequestAttributionV1).toEqual(attribution);
            expect(boundary.inputs[0]).not.toHaveProperty('actionRequestAttributionV1');
            boundary.complete();
            await host.waitForTurnCompletion?.();
            expect(readWitness?.()).toBeNull();
            const autonomous = materializeActionRequestAttributionV1({ ...attribution, requestRef: 'autonomous-input', requester: null });
            await host.deliverInput('run-cause', { text: 'Autonomous continuation' }, {
                localId: 'autonomous-input', actionRequestAttributionV1: autonomous });
            expect(readWitness?.()?.actionRequestAttributionV1).toEqual(autonomous);
            boundary.complete();
            await host.waitForTurnCompletion?.();

            if (!publishWake) throw new Error('Agent event stream did not open');
            publishWake({ kind: 'turn-start', startedBy: 'provider', turnId: 'background-task' });
            expect(readWitness?.()).toMatchObject({
                turnId: 'background-task', sourceInputId: null,
                actionRequestAttributionV1: starter, causalPermissionAuthority: ceiling, callerPermissionMode: 'read-only',
            });
            publishWake({ kind: 'turn-complete', turnId: 'background-task' });
            publishWake({ kind: 'turn-start', startedBy: 'provider', turnId: 'unverified-continuation',
                causedByTurnId: 'background-task', continuationId: 'unknown-continuation' });
            expect(readWitness?.()).toBeNull();
        } finally { delivery.dispose(); await host.dispose(); }
    });
    it.each([
        { start: 'unnamed', input: 'owner', allowed: true },
        { start: 'owner', input: 'unnamed', allowed: true },
        { start: 'unnamed', input: 'unknown', allowed: false },
        { start: 'owner', input: 'visitor', allowed: false },
    ] as const)('limits a continuation from $input on a Run started by $start', async ({ start, input, allowed }) => {
        const boundary = createNativeSessionBoundary();
        const owner = materializeActionRequestAttributionV1({ requestRef: 'owner-request',
            requester: { serverId: 'home', accountId: 'owner' }, persona: { serverId: 'home', sessionId: 'session-parent' }, origin: null });
        let publish: ((event: Pick<Extract<AgentSessionRuntimeEvent, { kind: 'turn-start' }>,
            'kind' | 'startedBy' | 'turnId' | 'causedByTurnId' | 'continuationId'>
            | Pick<Extract<AgentSessionRuntimeEvent, { kind: 'provider-continuation-registered' }>,
                'kind' | 'continuationId' | 'parentTurnId' | 'parentToolCallId'>) => void) | undefined;
        const runtime: AgentRuntime = { sessions: { async open(request) {
            const agent = await boundary.open(request);
            return { ...agent, runtimeCapabilities: { providerContinuations: { supported: true } }, watch(listener) {
                let sequence = 0;
                publish = event => listener({ ...event, sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: Date.now() });
                return agent.watch(event => listener({ ...event, sequence: ++sequence }));
            } };
        } } };
        const source = input === 'owner' ? owner : input === 'unnamed' ? undefined
            : materializeActionRequestAttributionV1({ ...owner, requester: null,
                ...(input === 'visitor' ? { fromAnotherPerson: true } : {}) });
        const options = { cwd: '/repo', runId: 'run-owner', scope: 'session_owned' as const, backendId: 'acme.cause/default',
            permissionMode: 'read_only', runtimeAccountId: 'owner',
            ...(start === 'owner' ? { actionRequestAttributionV1: owner } : {}),
            start: { intent: 'delegate' as const, runClass: 'bounded' as const, retentionPolicy: 'resumable' as const } };
        const host = createNativeAgentSessionInteractionHostRuntime({ runtime, options,
            lease: { pluginId: 'acme.cause', pluginVersion: '1.0.0', agentId: 'acme.cause/default',
                localAgentId: 'default', occurrenceId: 'owner-fixture', isCurrent: () => true },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        try {
            await host.provisionRuntime({ resumeRuntimeId: 'registry-native-session' });
            await host.deliverInput('run-owner', { text: 'Start a background task' },
                { localId: 'owner-input', ...(source ? { actionRequestAttributionV1: source } : {}) });
            const parentTurnId = boundary.inputs[0].delivery.turnId;
            boundary.emit({ kind: 'tool-call', path: '/repo/file', toolCallId: 'task' });
            if (!publish) throw new Error('Agent event stream did not open');
            publish({ kind: 'provider-continuation-registered', continuationId: 'task', parentTurnId, parentToolCallId: 'task' });
            boundary.complete();
            await host.waitForTurnCompletion?.();
            publish({ kind: 'turn-start', turnId: 'continuation', startedBy: 'provider', continuationId: 'task', causedByTurnId: parentTurnId });
            const witness = host.readActiveTurnAdmissionWitness?.();
            if (allowed) {
                expect(witness).toMatchObject({ turnId: 'continuation', sourceInputId: null });
                expect(witness?.actionRequestAttributionV1).toEqual(source);
            } else {
                expect(witness).toBeNull();
            }
        } finally { await host.dispose(); }
    });

    it.each(['send', 'steer'] as const)('projects an attributed retained input only once through native %s', async action => {
        const boundary = createNativeSessionBoundary();
        const host = createVoiceSessionRuntimeThroughNativeFactory({ runtime: { sessions: { open: boundary.open } },
            modelId: 'fixture', capabilities: { open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: false },
            start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } });
        const runId = 'host-voice-run';
        const controller: ExecutionRunBackendController = {
            kind: 'backend', controllerOccurrenceId: 'framing-controller', backend: host, backendSupportsResume: true,
            runtimeId: runId, buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
            cancelled: false, turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
            admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
            terminalPromise: Promise.resolve(), resolveTerminal() {},
        };
        const delivery = createRetainedExecutionRunInputDelivery({ runId, runs: new Map(), controller,
            authorizeProviderEffect: async () => ({ ok: true }) });
        try {
            await host.provisionRuntime({ resumeRuntimeId: 'registry-native-session' });
            if (action === 'steer') await host.deliverInput(runId, { text: 'Initial input' }, { localId: 'initial' });
            const text = String.raw`[\[Inner\](happier-ref:session:inner)](happier-ref:session:outer)`;
            expect(await delivery.delivery.deliver({ role: 'user', content: { type: 'text', text },
                localId: 'framed', authorAccountId: 'owner', inputAdmissionReceipt: null, pendingProviderAction: action,
                meta: { happierProvenanceV1: { v: 1, kind: 'happierSession', sourceSessionId: 'sender', via: 'action' } },
            }, new AbortController().signal)).toEqual({ status: 'admitted' });
            const rendered = boundary.inputs.at(-1)!.input.text;
            const frame = rendered.match(/<happier_session_message v="1">\n([\s\S]*?)\n<\/happier_session_message>/)?.[1];
            expect(frame).toBeDefined();
            expect(JSON.parse(frame!.match(/^message=(.*)$/m)![1]!)).toBe('[Inner](happier-ref:session:inner)');
            expect(rendered.match(/<happier_session_message v="1">/g)).toHaveLength(1);
            boundary.complete();
            await host.waitForTurnCompletion?.();
        } finally { delivery.dispose(); await host.dispose(); }
    });

    it.each([
        { custody: 'rejected', code: 'claude_send_rejected', actionCode: 'claude_send_rejected' },
        { custody: 'unknown', code: 'claude_send_outcome_unknown', actionCode: 'execution_run_send_outcome_unknown' },
    ] as const)('reports native steer as $custody without replacing the active input', async scenario => {
        const runId = 'retained-steer-custody';
        const actionRequestId = 'retained-steer-action';
        const runtimeSend = vi.fn<AgentSessionRuntime['send']>();
        const runtime: AgentRuntime = { sessions: { async open({ sessionId }) {
            let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
            let sequence = 0;
            const base = () => ({ sessionId, sequence: ++sequence, emittedAtMs: sequence });
            runtimeSend.mockImplementation(async request => {
                if (request.delivery.kind === 'newTurn') {
                    emit?.({ ...base(), kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
                    emit?.({ ...base(), kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' });
                    return { status: 'admitted' };
                }
                const diagnostic = { code: scenario.code, severity: 'error' as const, details: { failureCause: {
                    phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorMessage: 'PRIVATE_STEER_DETAIL',
                } } };
                emit?.(scenario.custody === 'rejected'
                    ? { ...base(), kind: 'input-rejected', inputIds: request.inputIds, diagnostic, retryable: false }
                    : { ...base(), kind: 'input-custody-unknown', inputIds: request.inputIds, issue: diagnostic });
                return { status: scenario.custody === 'rejected' ? 'rejected' : 'unavailable', diagnostic, retryable: false };
            });
            return { send: runtimeSend, watch(listener) { emit = listener; return { dispose() {} }; }, async dispose() {} };
        } } };
        const host = createNativeAgentSessionInteractionHostRuntime({ runtime,
            lease: { pluginId: 'acme.retained', pluginVersion: '1.0.0', agentId: 'acme.retained/default',
                localAgentId: 'default', occurrenceId: 'retained-steer-fixture', isCurrent: () => true },
            options: { cwd: '/repo', runId, scope: 'session_owned', backendId: 'acme.retained/default', permissionMode: 'read_only' },
            sessionCapabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        const run: ExecutionRunState = { runId, callId: 'steer', sidechainId: 'sidechain', sessionId: 'session-parent',
            depth: 0, intent: 'agent', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            instructions: '', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1 };
        const controller: ExecutionRunBackendController = {
            kind: 'backend', controllerOccurrenceId: 'retained-steer-controller', backend: host, backendSupportsResume: false,
            runtimeId: runId, buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
            cancelled: false, turnCount: 1, turnEpoch: 1, turnInFlight: true, turnCancelReason: null, turnCancelEpoch: null,
            admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
            terminalPromise: Promise.resolve(), resolveTerminal() {},
        };
        try {
            await host.provisionRuntime();
            await host.deliverInput(runId, { text: 'Start the incumbent input' }, { localId: 'incumbent-input' });
            const send = { runId, params: { message: 'Please steer this input once', delivery: 'steer_if_supported', actionRequestId },
                runs: new Map([[runId, run]]), controllers: new Map([[runId, controller]]),
                maxTurns: null, getNowMs: () => 1, finishRun: async () => {},
                sendAcp: async () => {}, parentProvider: 'claude' as const, writeActivityMarker: async () => {} };
            const result = await sendBackendLongLivedRun(send);
            expect(result).toMatchObject({ ok: false, errorCode: scenario.actionCode,
                failureCause: { phase: 'agent.turn', errorCode: scenario.code, requestId: actionRequestId } });
            // The sender reads why the Agent refused; an unknown outcome names no refusal.
            if (scenario.custody === 'rejected') {
                expect(result).toMatchObject({ error: 'This message was not accepted: PRIVATE_STEER_DETAIL. Change it, then send again.' });
            } else expect(JSON.stringify(result)).not.toContain('PRIVATE_STEER_DETAIL');
            expect(controller.turnInFlight).toBe(true);
            expect(controller.turnCancelReason).toBe(scenario.custody === 'unknown' ? 'outcome_unknown' : null);
            if (scenario.custody === 'unknown') {
                await expect(sendBackendLongLivedRun(send)).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_busy' });
            }
            expect(runtimeSend.mock.calls.map(([request]) => request.delivery.kind)).toEqual(['newTurn', 'steer']);
        } finally { await host.dispose(); }
    });

    it('preserves a correlated asynchronous native refusal after dispatch admission', async () => {
        let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        let sessionId = '';
        const sends: Parameters<AgentSessionRuntime['send']>[0][] = [];
        const runtime: AgentRuntime = { sessions: { async open(openRequest) {
            sessionId = openRequest.sessionId;
            return {
                async send(input) { sends.push(input); return { status: 'admitted' as const }; },
                watch(listener) { emit = listener; return { dispose() {} }; }, async dispose() {},
            };
        } } };
        const host = createNativeAgentSessionInteractionHostRuntime({ runtime,
            lease: { pluginId: 'acme.retained', pluginVersion: '1.0.0', agentId: 'acme.retained/default',
                localAgentId: 'default', occurrenceId: 'fixture-async-refusal', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-async-refusal', scope: 'session_owned', backendId: 'acme.retained/default',
                permissionMode: 'read_only' },
            sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        try {
            await host.provisionRuntime();
            await expect(host.deliverInput('run-async-refusal', { text: 'generate' }, { localId: 'initial', turnId: 'turn-initial' }))
                .resolves.toEqual({ status: 'admitted' });
            const completion = expect(host.waitForTurnCompletion!()).rejects.toMatchObject({ code: 'native_async_refused' });
            emit!({ kind: 'input-rejected', sessionId, sequence: 1, emittedAtMs: 1,
                inputIds: sends[0]!.inputIds, diagnostic: { code: 'native_async_refused', severity: 'error' }, retryable: true });
            await completion;
            await expect(host.waitForTurnCompletion!()).rejects.toMatchObject({ code: 'native_async_refused' });
        } finally { await host.dispose(); }
    });

    it.each([false, true])('preserves a definite unavailable send as a typed retained-turn failure (retryable=%s)', async retryable => {
        const runtime: AgentRuntime = { sessions: { async open() { return {
            async send() { return { status: 'unavailable' as const, retryable,
                diagnostic: { code: 'native_terminal_host_unavailable', severity: 'error' as const } }; },
            watch() { return { dispose() {} }; }, async dispose() {},
        }; } } };
        const host = createNativeAgentSessionInteractionHostRuntime({ runtime,
            lease: { pluginId: 'acme.retained', pluginVersion: '1.0.0', agentId: 'acme.retained/default',
                localAgentId: 'default', occurrenceId: 'fixture-unavailable', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-unavailable', scope: 'session_owned', backendId: 'acme.retained/default',
                permissionMode: 'read_only' },
            sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        try {
            await host.provisionRuntime();
            await expect(host.deliverInput('run-unavailable', { text: 'generate' }, { localId: 'initial', turnId: 'turn-initial' }))
                .resolves.toEqual({
                    status: 'rejected',
                    diagnostic: { code: 'native_terminal_host_unavailable', severity: 'error' },
                    retryable,
                });
            await expect(host.waitForTurnCompletion!()).rejects.toMatchObject({ code: 'native_terminal_host_unavailable' });
            await expect(host.waitForTurnCompletion!()).rejects.toMatchObject({ code: 'native_terminal_host_unavailable' });
        } finally { await host.dispose(); }
    });
    it('projects foreground text, and each tool fact in its own scope, into the Run', async () => {
        let publishRuntimeEvent: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        const turnId = 'run-scope-turn-1';
        // An arbitrary installed Agent is the external boundary; host admission and projection stay real.
        const runtime: AgentRuntime = { sessions: { async open() { return {
            async send(request) {
                publishRuntimeEvent!({ sequence: 1, sessionId: 'session-parent', emittedAtMs: 1,
                    kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
                publishRuntimeEvent!({ sequence: 2, sessionId: 'session-parent', emittedAtMs: 2,
                    kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' });
                return { status: 'admitted' as const };
            },
            watch(listener) { publishRuntimeEvent = listener; return { dispose() {} }; },
            async dispose() {},
        }; } } };
        const host = createNativeAgentSessionInteractionHostRuntime({
            runtime,
            lease: { pluginId: 'acme.scope', pluginVersion: '1.0.0', agentId: 'acme.scope/default',
                localAgentId: 'default', occurrenceId: 'scope-fixture', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-scope', scope: 'session_owned', backendId: 'acme.scope/default',
                permissionMode: 'read_only', start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral' } },
            sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        const messages: AgentMessage[] = [];
        const unsubscribe = host.subscribeMessages(message => messages.push(message));
        try {
            await host.provisionRuntime();
            await host.deliverInput('run-scope', { text: 'perform foreground work' }, { turnId });
            let sequence = 2;
            publishRuntimeEvent!({ sequence: ++sequence, sessionId: 'unrelated-session', emittedAtMs: sequence,
                kind: 'turn-complete', turnId });
            publishRuntimeEvent!({ sequence: ++sequence, sessionId: 'session-parent', emittedAtMs: sequence,
                kind: 'turn-complete', turnId: 'older-turn' });
            expect(messages.filter(message => message.type === 'status')).toEqual([{ type: 'status', status: 'running' }]);
            for (const { label, scope } of [
                { label: 'session', scope: {} },
                { label: 'sidechain', scope: { turnId, sidechainId: 'child' } },
                { label: 'session-sidechain', scope: { sidechainId: 'child' } },
                { label: 'older', scope: { turnId: 'older-turn' } },
                { label: 'foreground', scope: { turnId } },
            ]) {
                for (const channel of ['assistant', 'reasoning'] as const) {
                    publishRuntimeEvent!({ sequence: ++sequence, sessionId: 'session-parent', emittedAtMs: sequence,
                        kind: 'message-delta', channel, text: `${label} ${channel} draft`, messageId: `${label}-${channel}`,
                        ...(channel === 'assistant' ? { phase: 'final_answer' as const } : {}), ...scope });
                }
                publishRuntimeEvent!({ sequence: ++sequence, sessionId: 'session-parent', emittedAtMs: sequence,
                    kind: 'transcript-message-committed', role: 'assistant', text: `${label} final answer`, messageId: `${label}-assistant`, ...scope });
                publishRuntimeEvent!({ sequence: ++sequence, sessionId: 'session-parent', emittedAtMs: sequence,
                    kind: 'tool-call', toolCallId: `${label}-tool`, toolName: 'read_file', input: ['README.md'], ...scope });
                publishRuntimeEvent!({ sequence: ++sequence, sessionId: 'session-parent', emittedAtMs: sequence,
                    kind: 'tool-result', toolCallId: `${label}-tool`, output: null, ...scope });
            }
            expect(messages.filter(message => message.type === 'model-output' || (message.type === 'event' && message.name === 'thinking'))).toEqual([
                { type: 'model-output', textDelta: 'foreground assistant draft', messageId: 'foreground-assistant', phase: 'final_answer' },
                { type: 'event', name: 'thinking', payload: { textDelta: 'foreground reasoning draft' } },
                { type: 'model-output', fullText: 'foreground final answer', messageId: 'foreground-assistant' },
            ]);
            expect(messages.filter(message => message.type === 'tool-call' || message.type === 'tool-result')).toEqual([
                { type: 'tool-call', localId: expect.any(String), callId: 'session-tool', toolName: 'read_file', args: ['README.md'], sessionScoped: true },
                { type: 'tool-result', localId: expect.any(String), callId: 'session-tool', result: null, sessionScoped: true },
                { type: 'tool-call', localId: expect.any(String), callId: 'sidechain-tool', toolName: 'read_file', args: ['README.md'], sidechainId: 'child' },
                { type: 'tool-result', localId: expect.any(String), callId: 'sidechain-tool', result: null, sidechainId: 'child' },
                { type: 'tool-call', localId: expect.any(String), callId: 'session-sidechain-tool', toolName: 'read_file', args: ['README.md'], sidechainId: 'child', sessionScoped: true },
                { type: 'tool-result', localId: expect.any(String), callId: 'session-sidechain-tool', result: null, sidechainId: 'child', sessionScoped: true },
                { type: 'tool-call', localId: expect.any(String), callId: 'foreground-tool', toolName: 'read_file', args: ['README.md'] },
                { type: 'tool-result', localId: expect.any(String), callId: 'foreground-tool', result: null },
            ]);
            publishRuntimeEvent!({ sequence: ++sequence, sessionId: 'session-parent', emittedAtMs: sequence,
                kind: 'turn-complete', turnId });
            await host.waitForTurnCompletion?.();
            expect(messages.filter(message => message.type === 'status')).toEqual([
                { type: 'status', status: 'running' },
                { type: 'status', status: 'stopped' },
            ]);
        } finally {
            unsubscribe();
            await host.dispose();
        }
    });

    it('publishes Run usage to the Session and exact Workflow owners', async () => {
        let publishRuntimeEvent: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        const publishUsage = vi.fn(async (_input: unknown) => undefined);
        const observeWorkflowUsage = vi.fn();
        const directory = await mkdtemp(join(tmpdir(), 'happier-session-run-usage-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const agent = { pluginId: 'acme.finite', localId: 'default' };
        // The native Agent is the external boundary. Its accepted lifecycle reaches the real host owner.
        const runtime: AgentRuntime = { sessions: { async open() { return {
            async send(request) {
                publishRuntimeEvent!({ sequence: 1, sessionId: 'session-parent', emittedAtMs: 10,
                    kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
                publishRuntimeEvent!({ sequence: 2, sessionId: 'session-parent', emittedAtMs: 10,
                    kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' });
                return { status: 'admitted' as const };
            },
            watch(listener) { publishRuntimeEvent = listener; return { dispose() {} }; },
            async dispose() {},
        }; } } };
        const host = createNativeAgentSessionInteractionHostRuntime({
            runtime,
            lease: { pluginId: 'acme.finite', pluginVersion: '1.0.0', agentId: 'acme.finite/default',
                localAgentId: 'default', occurrenceId: 'fixture-occurrence', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-usage', scope: 'session_owned', backendId: 'acme.finite/default',
                permissionMode: 'read_only', start: {
                    intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral', observeWorkflowUsage,
                } },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => ({
                ...createVoiceSessionContextLease({ services, signal, async dispose() {} }),
                usagePublisher: { provider: 'acme.finite/default', publish: publishUsage,
                    async resolveAccountingWitness(nativeSessionId: string) {
                        return { authority, storage, agent, nativeSessionId };
                    } },
            }),
        });
        try {
            await host.provisionRuntime();
            await host.deliverInput('run-usage', { text: 'measure this run' }, { turnId: 'run-usage-turn-1' });
            publishRuntimeEvent!({ sequence: 3, sessionId: 'session-parent', emittedAtMs: 20,
                turnId: 'run-usage-turn-1', kind: 'usage-observed', observationId: 'usage-attached-1',
                source: 'provider', scope: 'turn_delta', modelId: 'model-a',
                promptCache: { lastUseAtMs: 10 },
                tokens: { input: 8, output: 4, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 } });
            await vi.waitFor(() => expect(publishUsage).toHaveBeenCalledOnce());
            expect(publishUsage).toHaveBeenCalledWith(expect.objectContaining({
                externalKey: 'usage-attached-1', turnId: 'run-usage-turn-1',
                observation: expect.objectContaining({ provider: 'acme.finite/default',
                    tokens: expect.objectContaining({ total: 12 }) }),
            }));
            expect(publishUsage).toHaveBeenCalledWith(expect.objectContaining({
                observation: expect.objectContaining({ promptCache: { lastUseAtMs: 10 } }),
            }));
            expect(observeWorkflowUsage).toHaveBeenCalledWith({
                turnId: 'run-usage-turn-1', observationId: 'usage-attached-1', observation: expect.objectContaining({
                    provider: 'acme.finite/default', scope: 'turn_delta',
                    tokens: expect.objectContaining({ input: 8, output: 4 }),
                    availability: { inputTokens: true, outputTokens: true, reportedCostUsd: false },
                }),
            });
            for (const [index, total] of [10, 25].entries()) {
                publishRuntimeEvent!({ sequence: 4 + index, sessionId: 'session-parent', emittedAtMs: 21 + index,
                    turnId: 'run-usage-turn-1', kind: 'usage-observed', observationId: `child-native:raw-inference:${index}`,
                    source: 'native-statistics', scope: 'session_cumulative',
                    accounting: { nativeSessionId: 'child-native', inferenceId: 'raw-inference', historyComplete: false },
                    tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total } });
            }
            await vi.waitFor(() => expect(publishUsage).toHaveBeenCalledTimes(3));
            const calls: unknown[] = publishUsage.mock.calls.slice(1).flat();
            expect(JSON.stringify(calls).includes('child-native')).toBe(false);
            expect(JSON.stringify(calls).includes('raw-inference')).toBe(false);
            const nativeSubjects = calls.map(call => (call as { metadata: { usageAccounting: {
                nativeSessionId?: string; inferenceId?: string;
            } } }).metadata.usageAccounting);
            expect(nativeSubjects[0]).toMatchObject({ nativeSessionId: expect.any(String), inferenceId: expect.any(String) });
            expect(nativeSubjects[1]?.nativeSessionId).toBe(nativeSubjects[0]?.nativeSessionId);
            expect(nativeSubjects[1]?.inferenceId).toBe(nativeSubjects[0]?.inferenceId);
        } finally { await host.dispose(); await rm(directory, { recursive: true, force: true }); }
    });

    it.each([false, true])('preserves sanitized native recovery evidence when terminal cleanup fails (%s)', async (cleanupFails) => {
        let publishRuntimeEvent: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        const runtime: AgentRuntime = { sessions: { async open() { return {
            async send(request) {
                publishRuntimeEvent!({ sessionId: 'session-parent', sequence: 1, emittedAtMs: 10,
                    kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
                publishRuntimeEvent!({ sessionId: 'session-parent', sequence: 2, emittedAtMs: 10,
                    kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' });
                return { status: 'admitted' as const };
            },
            watch(listener) { publishRuntimeEvent = listener; return { dispose() {} }; },
            async dispose() {},
        }; } } };
        const host = createNativeAgentSessionInteractionHostRuntime({
            runtime,
            lease: { pluginId: 'acme.retained', pluginVersion: '1.0.0', agentId: 'acme.retained/default',
                localAgentId: 'default', occurrenceId: 'fixture-occurrence', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-failure', scope: 'session_owned', backendId: 'acme.retained/default',
                permissionMode: 'read_only', sanitizeProviderDiagnosticText: text => text.replaceAll('provider-secret', '[REDACTED]') },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
            createSessionContext: Object.assign(
                ({ services, signal }: Parameters<NativeAgentSessionContextLeaseFactory>[0]) =>
                    createVoiceSessionContextLease({ services, signal, async dispose() {} }),
                { async onTurnTerminal() { if (cleanupFails) throw new Error('terminal cleanup failed'); } },
            ),
        });
        try {
            await host.provisionRuntime();
            await host.deliverInput('run-failure', { text: 'perform work' }, { turnId: 'run-failure-turn-1' });
            publishRuntimeEvent!({ sessionId: 'session-parent', sequence: 3, emittedAtMs: 20,
                kind: 'turn-failed', turnId: 'run-failure-turn-1',
                diagnostic: { code: 'provider_capacity', severity: 'error', message: 'busy provider-secret',
                    details: { retryAfterMs: 2000 } } });
            const completionError = await host.waitForTurnCompletion!().catch((error: unknown) => error);
            expect(completionError).toMatchObject({ message: expect.stringContaining('busy [REDACTED]') });
            expect(readRuntimeTurnFailureAlreadySurfacedEvent(completionError)).toMatchObject({
                kind: 'turn-failed', turnId: 'run-failure-turn-1',
                diagnostic: { code: 'provider_capacity', severity: 'error', message: 'busy [REDACTED]',
                    details: { retryAfterMs: 2000 } },
            });
        } finally { await host.dispose(); }
    });
});
