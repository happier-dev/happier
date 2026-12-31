import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveSessionCreationTagV1, SessionCreationCorrespondenceV1Schema, SessionTurnProviderCheckpointV1Schema, type RuntimeDescriptorV1 } from '@happier-dev/protocol';
import { projectCurrentAgentSessionView } from '@happier-dev/agents';
import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { resolveSessionForkBackendTarget } from '@/session/fork/backendTarget';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import { AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { LEVELED_SETTINGS_V1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { sourceAccountCollect, startingAccountCollect, withStartingAccountHome } from './forkCollectHome.testkit';

const mocks = vi.hoisted(() => ({
    fetchSessionTurnsProjection: vi.fn(),
    fetchForkChildSessionOrThrow: vi.fn(),
    updateSessionMetadataWithRetry: vi.fn(),
    cleanupForkChildBestEffort: vi.fn(),
    archiveSessionBestEffort: vi.fn(),
}));

vi.mock('@/session/transport/http/sessionsHttp', () => ({
    fetchSessionTurnsProjection: (...args: unknown[]) => mocks.fetchSessionTurnsProjection(...args),
}));
vi.mock('./forkChildSessionRecovery', () => ({
    fetchForkChildSessionOrThrow: (...args: unknown[]) => mocks.fetchForkChildSessionOrThrow(...args),
    cleanupForkChildBestEffort: (...args: unknown[]) => mocks.cleanupForkChildBestEffort(...args),
    archiveSessionBestEffort: (...args: unknown[]) => mocks.archiveSessionBestEffort(...args),
}));
vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
    updateSessionMetadataWithRetry: (...args: unknown[]) => mocks.updateSessionMetadataWithRetry(...args),
}));

import { attemptNativeForkOpen } from './attemptNativeForkOpen';
import type { ForkSpawnSession } from './forkLifecycleTypes';

const credentials = {
    token: 'token',
    encryption: { type: 'legacy' as const, secret: new Uint8Array([1, 2, 3]) },
};
const parentRuntimeDescriptor = {
    v: 1,
    agentId: 'grok',
    agent: { providerSessionId: 'provider-parent' },
} satisfies RuntimeDescriptorV1;
const parentMetadata = projectCurrentAgentSessionView({ runtimeDescriptorV1: parentRuntimeDescriptor }, {
    agentId: 'grok',
    runtimeDescriptor: parentRuntimeDescriptor,
    nativeResumeIdentity: { v: 1, vendorResumeId: 'provider-parent' },
});
const forkBackendResolution = {
    ok: true as const,
    catalogAgentId: 'grok' as const,
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.grok', localId: 'grok' } } as const,
    agentHintAgentId: 'grok',
    backendTargetV2: {
        kind: 'backend' as const,
        backendId: 'grok',
        sourceKind: 'built_in' as const,
    },
    backendTarget: { kind: 'builtInAgent' as const, agentId: 'grok' as const },
    replayFlavor: 'grok',
    metadataOverlay: {},
};

describe('attemptNativeForkOpen', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.cleanupForkChildBestEffort.mockResolvedValue({ status: 'stopped' });
        mocks.fetchForkChildSessionOrThrow.mockResolvedValue({ id: 'host-child', metadata: '{}' });
        mocks.updateSessionMetadataWithRetry.mockResolvedValue(undefined);
    });

    it('retains the source approval profile when opening a native child', async () => {
        const metadata = { ...parentMetadata, approvalProfileId: 'builtin:apply-safe' };
        const spawnSession = vi.fn<ForkSpawnSession>(async () => ({
            type: 'error', errorCode: 'INVALID_REQUEST', errorMessage: 'OS launch boundary rejection',
        }));
        await attemptNativeForkOpen({ credentials, parentSessionId: 'host-parent', parentMetadata: metadata,
            directory: '/source', forkPoint: { type: 'latest' }, effectiveCutoffSeqInclusive: 9,
            spawnNonce: 'native-profile', forkBackendResolution,
            inheritedForkOverrides: resolveForkInheritedOverridesFromMetadata(metadata, forkBackendResolution.backendTargetV2),
            spawnSession, stopSession: vi.fn(),
        });
        expect(spawnSession.mock.calls[0]?.[0]).toMatchObject({ approvalProfileId: 'builtin:apply-safe' });
    });

    it.each([['managed', 'person'], ['path', 'person'], ['managed', 'Crew row'], ['path', 'Crew row']] as const)('retains the native fork launch profile through cold resume from a %s directory, chosen by a %s', async (kind, chosenBy) => {
        const sourceTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'managed-parent' });
        // A Crew row's Preset is named only by the admitted references.
        const profile = chosenBy === 'person' ? { profileId: 'retained-launch-profile' } : {};
        const secretReferenceOverlay = { v: 1 as const, bindings: { OPENROUTER_API_KEY: { ref: 'saved-secret-1' } } };
        const admittedPresetSecretBindingsV1 = { ...(chosenBy === 'Crew row' ? { presetId: 'row-preset' } : {}), requirements: [],
            bindings: { OPENROUTER_API_KEY: { ref: 'saved-secret-1' } } };
        const codingPromptBehaviorOverrides = { responseOptions: 'disabled' as const };
        const directory = kind === 'managed' ? '/source-managed-allocation' : '/source';
        const correspondence = SessionCreationCorrespondenceV1Schema.parse({ v: 1, sessionCreationTag: sourceTag, recipe: {
            execution: { machineId: 'a', directory: kind === 'managed' ? { kind } : { kind, path: directory } },
            organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } },
            modelSelection: null, profileId: null, ...profile, secretReferenceOverlay, admittedPresetSecretBindingsV1, requestedPermissionMode: 'safe-yolo', agentModeId: null,
            codingPromptBehaviorOverrides,
            configuration: null, connectedServices: null, capabilitySelection: null, transcriptStorage: null,
            terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null,
        } });
        const metadata = { ...parentMetadata, permissionMode: 'read-only', permissionModeUpdatedAt: 4, sessionDirectoryV1: { v: 1, kind }, sessionCreationCorrespondenceV1: correspondence };
        const admittedTarget = await resolveSessionForkBackendTarget({ credentials, parentMetadata: metadata });
        if (!admittedTarget.ok) throw new Error(admittedTarget.errorMessage);
        const spawnSession = vi.fn<ForkSpawnSession>(async () => ({ type: 'error', errorCode: 'INVALID_REQUEST', errorMessage: 'Boundary rejection' }));
        await attemptNativeForkOpen({
            credentials, parentSessionId: 'host-parent',
            parentMetadata: metadata,
            directory, forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 9, spawnNonce: 'fork:managed-native',
            forkBackendResolution: admittedTarget,
            inheritedForkOverrides: resolveForkInheritedOverridesFromMetadata(metadata, admittedTarget.backendTargetV2),
            spawnSession, stopSession: vi.fn(),
        });
        const request = spawnSession.mock.calls[0]?.[0];
        expect(request).toMatchObject({
            ...profile, permissionMode: 'read-only',
            ...(chosenBy === 'person' ? { secretReferenceOverlay } : {}),
            spawnActionContext: { admittedPresetSecretBindingsV1 },
            sessionCreationCorrespondence: { recipe: {
                admittedPresetSecretBindingsV1, codingPromptBehaviorOverrides, requestedPermissionMode: 'read-only',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.grok', localId: 'grok' } },
            } },
        });
        if (kind === 'managed') {
            expect(request).toMatchObject({
                directoryKind: 'managed',
                managedDirectorySeed: { sourceSessionId: 'host-parent', sourcePath: directory, sourceSessionCreationTag: sourceTag },
            });
            expect(request?.directory).not.toBe(directory);
        } else {
            expect(request?.directory).toBe(directory);
            expect(request).not.toHaveProperty('managedDirectorySeed');
        }
        const childPath = request?.directory;
        const childRuntimeDescriptor = { ...parentRuntimeDescriptor, agent: { providerSessionId: 'provider-child' } };
        const childMetadata = projectCurrentAgentSessionView({
            machineId: 'a', path: childPath, ...profile, sessionDirectoryV1: { v: 1, kind },
            ...(request?.sessionCreationCorrespondence ? { sessionCreationCorrespondenceV1: request.sessionCreationCorrespondence } : {}),
        }, {
            agentId: 'grok', runtimeDescriptor: childRuntimeDescriptor,
            nativeResumeIdentity: { v: 1, vendorResumeId: 'provider-child' },
        });
        expect(buildInactiveSessionResumeSpawnOptions({
            sessionId: 'host-child', rawSession: { machineId: 'a', path: childPath }, metadata: childMetadata,
        })).toMatchObject({
            existingSessionId: 'host-child', directory: childPath, ...profile,
            ...(chosenBy === 'person' ? { secretReferenceOverlay } : {}),
            sessionCreationCorrespondence: { recipe: {
                admittedPresetSecretBindingsV1, codingPromptBehaviorOverrides, requestedPermissionMode: 'read-only',
            } },
            sessionCreationTag: expect.stringMatching(/^create:v1:/),
        });
        expect(request?.sessionCreationTag).not.toBe(sourceTag);
    });

    it.each([
        { agent: undefined, cwd: '/guest/repo' },
        { agent: 'controller' as const, cwd: '/controller/runner' },
    ])('passes the retained checkout and native parent cwd for Agent placement $agent', async ({ agent, cwd }) => {
        const sourceTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'parent-in-place' });
        const inPlaceWorkspace = { v: 2, kind: 'managed', serverId: 'home', managedId: 'guest', workspaceId: 'workspace',
            controller: { machineId: 'a', installationId: 'install' }, rootPath: '/guest/repo',
            ...(agent ? { agent } : {}) } as const;
        const correspondence = SessionCreationCorrespondenceV1Schema.parse({ v: 1, sessionCreationTag: sourceTag, recipe: {
            execution: { machineId: 'a', directory: { kind: 'managed' } }, organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.grok', localId: 'grok' } },
            modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null, configuration: null,
            connectedServices: null, capabilitySelection: null, transcriptStorage: null, terminal: null,
            agentSessionStartupInstructionsMarkerV1: null, checkout: null, inPlaceWorkspace,
        } });
        const spawnSession = vi.fn<ForkSpawnSession>(async () => ({ type: 'error', errorCode: 'INVALID_REQUEST', errorMessage: 'Boundary rejection' }));
        await attemptNativeForkOpen({
            credentials, parentSessionId: 'host-parent',
            parentMetadata: { ...parentMetadata, nativeResumeIdentityV1: { v: 1, vendorResumeId: 'provider-parent' },
                sessionDirectoryV1: { v: 1, kind: 'managed' }, sessionCreationCorrespondenceV1: correspondence },
            directory: '/controller/runner', forkPoint: { type: 'latest' }, effectiveCutoffSeqInclusive: 9,
            spawnNonce: 'fork:in-place-native', forkBackendResolution, inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession, stopSession: vi.fn(),
        });
        const request = spawnSession.mock.calls[0]?.[0];
        expect(request).toMatchObject({
            managedTargetPlacement: { managedId: 'guest', workspaceRoot: '/guest/repo' },
            nativeForkSource: { cwd },
            sessionCreationCorrespondence: { recipe: { inPlaceWorkspace } },
        });
        expect(request).not.toHaveProperty('managedDirectorySeed');
        expect(request?.sessionCreationTag).not.toBe(sourceTag);
    });

    it.each([
        { selected: 10, effective: 9 },
        { selected: 8, effective: 8 },
        { selected: 12, effective: 11, draftPrompt: { text: 'Selected prompt', sourceMessageId: 'message-12' } },
    ])('forks the completed turn and records its end when selected at seq $selected', async ({ selected, effective, draftPrompt }) => {
        const persistedCheckpoint = SessionTurnProviderCheckpointV1Schema.parse({
            kind: 'grok_prompt_index',
            promptIndex: 42,
        });
        mocks.fetchSessionTurnsProjection.mockResolvedValue({
            v: 1,
            sessionId: 'host-parent',
            updatedAt: 10,
            turns: [{
                turnId: 'host-turn-42',
                status: 'completed',
                startedAt: 1,
                updatedAt: 2,
                transcriptAnchors: {
                    startUserMessageSeq: 7,
                    startSeqInclusive: 7,
                    endSeqInclusive: 9,
                    finalAssistantMessageSeq: 8,
                    providerCheckpoint: persistedCheckpoint,
                },
                rollback: {
                    state: 'eligible',
                    providerCheckpoint: persistedCheckpoint,
                    updatedAt: 3,
                },
            }, ...(draftPrompt ? [{
                turnId: 'host-turn-43',
                status: 'completed',
                startedAt: 4,
                updatedAt: 5,
                transcriptAnchors: {
                    startUserMessageSeq: selected,
                    startSeqInclusive: selected,
                    endSeqInclusive: selected + 2,
                    providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 43 },
                },
                rollback: { state: 'eligible', updatedAt: 6 },
            }] : [])],
        });
        const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'host-child' }));
        const awaitAgentSessionOpen = vi.fn(async () => ({
            status: 'opened' as const,
            request: {
                kind: 'fork' as const,
                sessionId: 'host-child',
                cwd: '/source',
                source: {
                    sessionId: 'host-parent',
                    providerSessionId: 'provider-parent',
                    cwd: '/source',
                    target: {
                        turnId: 'host-turn-42',
                        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 42 },
                    },
                },
            },
        }));

        await expect(attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'seq', upToSeqInclusive: selected },
            effectiveCutoffSeqInclusive: effective,
            ...(draftPrompt ? { draftPrompt } : {}),
            requestId: 'fork-request-1',
            spawnNonce: 'fork:native-open',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession,
            stopSession: vi.fn(),
            awaitAgentSessionOpen,
        })).resolves.toEqual({ ok: true, childSessionId: 'host-child', cutoffSeqInclusive: 9 });

        expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
            runtimeDescriptorV1: parentMetadata.runtimeDescriptorV1,
            nativeForkSource: {
                sessionId: 'host-parent',
                providerSessionId: 'provider-parent',
                cwd: '/source',
                target: {
                    turnId: 'host-turn-42',
                    providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 42 },
                },
            },
        }));
        expect(awaitAgentSessionOpen).toHaveBeenCalledWith({
            sessionId: 'host-child',
            timeoutMs: null,
        });
        expect(mocks.updateSessionMetadataWithRetry).toHaveBeenCalledOnce();
        const updater = mocks.updateSessionMetadataWithRetry.mock.calls[0]?.[0]
            ?.updater as ((metadata: Record<string, unknown>) => Record<string, unknown>);
        expect(updater({})).toMatchObject({
            ...(draftPrompt ? { forkInitialPromptV1: { v: 1, ...draftPrompt } } : {}),
            forkV1: {
                parentSessionId: 'host-parent',
                parentCutoffSeqInclusive: 9,
                strategy: 'provider_native',
                requestId: 'fork-request-1',
            },
        });
        // A retry keeps the caller's durable request identity even when a
        // latest fork resolves a newer parent head. Once the child has an
        // established lineage for that request, finalization must not rewrite
        // its cutoff to this invocation's freshly resolved value.
        expect(updater({
            forkV1: {
                v: 1,
                parentSessionId: 'host-parent',
                parentCutoffSeqInclusive: 4,
                createdAtMs: 1,
                strategy: 'provider_native',
                requestId: 'fork-request-1',
            },
        })).toMatchObject({
            forkV1: {
                parentCutoffSeqInclusive: 4,
                createdAtMs: 1,
                requestId: 'fork-request-1',
            },
        });
    });

    it.each([
        ['Action operation Stop', new DOMException('Action operation cancelled', 'AbortError')],
        ['RPC caller cancellation', new Error('RPC request cancelled by caller')],
    ])('propagates %s from open attestation without rolling back the dispatched child', async (_label, abortError) => {
        const controller = new AbortController();
        const stopSession = vi.fn();
        const awaitAgentSessionOpen = vi.fn((input: Readonly<{ signal?: AbortSignal }>) => (
            new Promise<never>((_resolve, reject) => {
                input.signal?.addEventListener(
                    'abort',
                    () => reject(input.signal?.reason),
                    { once: true },
                );
            })
        ));

        const attempt = attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 12,
            signal: controller.signal,
            spawnNonce: 'fork:native-cancelled-after-dispatch',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession: vi.fn(async () => ({
                type: 'success' as const,
                sessionId: 'host-child',
            })),
            stopSession,
            awaitAgentSessionOpen,
        });
        await vi.waitFor(() => expect(awaitAgentSessionOpen).toHaveBeenCalledWith({
            sessionId: 'host-child',
            timeoutMs: null,
            signal: controller.signal,
        }));
        controller.abort(abortError);

        await expect(attempt).rejects.toBe(abortError);
        expect(mocks.cleanupForkChildBestEffort).not.toHaveBeenCalled();
        expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();
        expect(stopSession).not.toHaveBeenCalled();
    });

    it.each([
        { startingAccount: 'can read Settings', hasAdmittedSettingsCustody: false, expected: startingAccountCollect },
        { startingAccount: 'has no opened Settings', hasAdmittedSettingsCustody: true, expected: LEVELED_SETTINGS_V1.sessionMessageCollect.defaultValue },
    ])('opens a whole-conversation fork when the starting Account $startingAccount', async ({ hasAdmittedSettingsCustody, expected }) => {
        const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'host-child' }));
        const awaitAgentSessionOpen = vi.fn(async () => ({
            status: 'opened' as const,
            request: {
                kind: 'fork' as const,
                sessionId: 'host-child',
                cwd: '/source',
                source: {
                    sessionId: 'host-parent',
                    providerSessionId: 'provider-parent',
                    cwd: '/source',
                },
            },
        }));

        const result = await withStartingAccountHome((credentials) => attemptNativeForkOpen({
            credentials,
            ...(hasAdmittedSettingsCustody ? { birthContext: {
                requesterSettings: createInvocationSavedSecretOperationContextV1({
                    credentials, snapshot: null, serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => true,
                }),
            } } : {}),
            parentSessionId: 'host-parent',
            parentMetadata: { ...parentMetadata, sessionMessageCollect: sourceAccountCollect },
            directory: '/source',
            forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 12,
            spawnNonce: 'fork:native-open',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession,
            stopSession: vi.fn(),
            awaitAgentSessionOpen,
        }));

        expect(result).toEqual({ ok: true, childSessionId: 'host-child' });

        expect(mocks.fetchSessionTurnsProjection).not.toHaveBeenCalled();
        expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
            sessionMessageCollect: expected,
            nativeForkSource: {
                sessionId: 'host-parent',
                providerSessionId: 'provider-parent',
                cwd: '/source',
            },
        }));
    });

    it.each([
        {
            label: 'a fresh create open',
            attestation: {
                status: 'opened' as const,
                request: {
                    kind: 'create' as const,
                    sessionId: 'host-child',
                    cwd: '/source',
                },
            },
        },
        {
            label: 'a resume open',
            attestation: {
                status: 'opened' as const,
                request: {
                    kind: 'resume' as const,
                    sessionId: 'host-child',
                    cwd: '/source',
                    providerSessionId: 'provider-parent',
                },
            },
        },
        {
            label: 'a mismatched fork open',
            attestation: {
                status: 'opened' as const,
                request: {
                    kind: 'fork' as const,
                    sessionId: 'host-child',
                    cwd: '/source',
                    source: {
                        sessionId: 'different-parent',
                        providerSessionId: 'provider-parent',
                        cwd: '/source',
                    },
                },
            },
        },
    ])('does not publish provider-native provenance after $label', async ({ label, attestation }) => {
        const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'host-child' }));
        const stopSession = vi.fn();
        const awaitAgentSessionOpen = vi.fn(async () => attestation);

        const result = await attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 12,
            spawnNonce: 'fork:native-open',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession,
            stopSession,
            awaitAgentSessionOpen,
        });
        expect(result).toMatchObject({
            ok: false,
            errorCode: 'UNEXPECTED',
        });
        if (label === 'a mismatched fork open') {
            expect(result).toMatchObject({
                errorMessage: 'Child runtime opened with a different parent session identity',
            });
        }

        expect(mocks.updateSessionMetadataWithRetry).not.toHaveBeenCalled();
        expect(mocks.fetchForkChildSessionOrThrow).not.toHaveBeenCalled();
        expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith(
            {
                credentials,
                fallbackStopSession: stopSession,
                sessionId: 'host-child',
            },
        );
        expect(mocks.archiveSessionBestEffort).toHaveBeenCalledWith('token', 'host-child');
    });

    it('preserves the child when native fork open attestation times out after dispatch', async () => {
        const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'host-child' }));
        const stopSession = vi.fn();

        await expect(attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 12,
            spawnNonce: 'fork:native-open-timeout',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession,
            stopSession,
            awaitAgentSessionOpen: vi.fn(async () => ({ status: 'timeout' as const })),
        })).resolves.toMatchObject({
            ok: false,
            errorCode: 'UNEXPECTED',
            errorMessage: expect.stringContaining('outcome is unknown'),
        });

        expect(mocks.updateSessionMetadataWithRetry).not.toHaveBeenCalled();
        expect(mocks.fetchForkChildSessionOrThrow).not.toHaveBeenCalled();
        expect(mocks.cleanupForkChildBestEffort).not.toHaveBeenCalled();
        expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();
    });

    it.each(['exact', 'older-runner', 'other-source'] as const)(
        'uses pre-effect evidence only from the refused open of this native fork (%s)', async witness => {
        const tracked: TrackedSession = {
            startedBy: 'daemon', trackingKey: legacyPidSessionTrackingKey(4321), pid: 4321,
            happySessionId: 'host-child',
            agentRuntimeDaemonServiceAuthorityFilePath: '/private/current-authority.json',
            agentRuntimeDaemonServiceSessionOpenAttestation: AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema.parse({
                request: { kind: 'fork', sessionId: 'host-child', cwd: '/source', source: {
                    sessionId: 'host-parent', cwd: '/source',
                    providerSessionId: witness === 'other-source' ? 'different-provider-parent' : 'provider-parent',
                } },
                providerSessionId: null,
                failure: { phase: 'agent_runtime_open', code: 'agent_session_fork_unavailable',
                    ...(witness === 'older-runner' ? {} : { effectAttempted: false }) },
            }),
        };
        const result = await attemptNativeForkOpen({
            credentials, parentSessionId: 'host-parent', parentMetadata, directory: '/source',
            forkPoint: { type: 'latest' }, effectiveCutoffSeqInclusive: 12, spawnNonce: 'fork:attested-refusal',
            forkBackendResolution, inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession: async () => ({ type: 'success', sessionId: 'host-child' }),
            stopSession: vi.fn(),
            awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({
                ...input, getTrackedSessions: () => [tracked], subscribeChanges: () => () => undefined,
            }),
        });

        expect(result).toMatchObject({ ok: false, errorCode: 'agent_session_fork_unavailable' });
        if (witness === 'exact') expect(result).toHaveProperty('effectAttempted', false);
        else expect(result).not.toHaveProperty('effectAttempted');
        expect(mocks.archiveSessionBestEffort).toHaveBeenCalledWith('token', 'host-child');
    });

    it('treats a runner exit before native-fork attestation as a terminal failure', async () => {
        const stopSession = vi.fn();

        await expect(attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 12,
            spawnNonce: 'fork:native-open-runner-exited',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession: vi.fn(async () => ({
                type: 'success' as const,
                sessionId: 'host-child',
            })),
            stopSession,
            awaitAgentSessionOpen: vi.fn(async () => ({ status: 'runner_exited' as const })),
        })).resolves.toMatchObject({
            ok: false,
            errorCode: 'UNEXPECTED',
            errorMessage: 'Child runner exited before native fork open attestation',
        });

        expect(mocks.updateSessionMetadataWithRetry).not.toHaveBeenCalled();
        expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith({
            credentials,
            fallbackStopSession: stopSession,
            sessionId: 'host-child',
        });
        expect(mocks.archiveSessionBestEffort).toHaveBeenCalledWith('token', 'host-child');
    });

    it('runs stop-then-archive recovery when fork metadata finalization fails', async () => {
        const metadataError = new Error('metadata finalization failed');
        mocks.updateSessionMetadataWithRetry.mockRejectedValue(metadataError);
        const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'host-child' }));
        const stopSession = vi.fn();
        const awaitAgentSessionOpen = vi.fn(async () => ({
            status: 'opened' as const,
            request: {
                kind: 'fork' as const,
                sessionId: 'host-child',
                cwd: '/source',
                source: {
                    sessionId: 'host-parent',
                    providerSessionId: 'provider-parent',
                    cwd: '/source',
                },
            },
        }));

        await expect(attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 12,
            spawnNonce: 'fork:native-open',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession,
            stopSession,
            awaitAgentSessionOpen,
        })).resolves.toMatchObject({
            ok: false,
            errorCode: 'UNEXPECTED',
            errorMessage: metadataError.message,
        });

        expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith(
            {
                credentials,
                fallbackStopSession: stopSession,
                sessionId: 'host-child',
            },
        );
        expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
        expect(mocks.archiveSessionBestEffort).toHaveBeenCalledWith('token', 'host-child');
        expect(mocks.archiveSessionBestEffort).toHaveBeenCalledOnce();
        expect(mocks.cleanupForkChildBestEffort.mock.invocationCallOrder[0]).toBeLessThan(
            mocks.archiveSessionBestEffort.mock.invocationCallOrder[0]!,
        );
    });

    it('preserves the initiating finalization failure when child archival also fails', async () => {
        const metadataError = new Error('metadata finalization failed');
        mocks.updateSessionMetadataWithRetry.mockRejectedValue(metadataError);
        mocks.archiveSessionBestEffort.mockRejectedValue(
            Object.assign(new Error('Cannot archive an active session'), {
                code: 'session_active',
            }),
        );
        const stopSession = vi.fn();

        await expect(attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 12,
            spawnNonce: 'fork:native-finalization-cleanup-failure',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession: vi.fn(async () => ({
                type: 'success' as const,
                sessionId: 'host-child',
            })),
            stopSession,
            awaitAgentSessionOpen: vi.fn(async () => ({
                status: 'opened' as const,
                request: {
                    kind: 'fork' as const,
                    sessionId: 'host-child',
                    cwd: '/source',
                    source: {
                        sessionId: 'host-parent',
                        providerSessionId: 'provider-parent',
                        cwd: '/source',
                    },
                },
            })),
        })).resolves.toMatchObject({
            ok: false,
            errorCode: 'UNEXPECTED',
            errorMessage: metadataError.message,
        });

        expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith(
            {
                credentials,
                fallbackStopSession: stopSession,
                sessionId: 'host-child',
            },
        );
        expect(mocks.archiveSessionBestEffort).toHaveBeenCalledWith(
            'token',
            'host-child',
        );
    });

    it('waits for one machine-local stop before propagating a post-spawn authentication error', async () => {
        const authenticationError = Object.assign(new Error('expired credentials'), {
            response: { status: 401 },
        });
        mocks.fetchForkChildSessionOrThrow.mockRejectedValueOnce(authenticationError);
        let releaseCleanup: (() => void) | undefined;
        mocks.cleanupForkChildBestEffort.mockImplementationOnce(
            async (input: Readonly<{
                fallbackStopSession: (sessionId: string) => Promise<unknown>;
                sessionId: string;
            }>) => {
                await input.fallbackStopSession(input.sessionId);
                await new Promise<void>((resolve) => {
                    releaseCleanup = resolve;
                });
            },
        );
        const stopSession = vi.fn();
        const attempt = attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'latest' },
            effectiveCutoffSeqInclusive: 12,
            spawnNonce: 'fork:native-auth-failure',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession: vi.fn(async () => ({
                type: 'success' as const,
                sessionId: 'host-child',
            })),
            stopSession,
            awaitAgentSessionOpen: vi.fn(async () => ({
                status: 'opened' as const,
                request: {
                    kind: 'fork' as const,
                    sessionId: 'host-child',
                    cwd: '/source',
                    source: {
                        sessionId: 'host-parent',
                        providerSessionId: 'provider-parent',
                        cwd: '/source',
                    },
                },
            })),
        });
        let settled = false;
        void attempt.finally(() => {
            settled = true;
        }).catch(() => undefined);

        await vi.waitFor(() => {
            expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
        });
        expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledWith(
            {
                credentials,
                fallbackStopSession: stopSession,
                sessionId: 'host-child',
            },
        );
        expect(stopSession).toHaveBeenCalledOnce();
        expect(stopSession).toHaveBeenCalledWith('host-child');
        expect(settled).toBe(false);
        expect(mocks.archiveSessionBestEffort).not.toHaveBeenCalled();

        releaseCleanup?.();
        await expect(attempt).rejects.toBe(authenticationError);
        expect(mocks.cleanupForkChildBestEffort).toHaveBeenCalledOnce();
        expect(stopSession).toHaveBeenCalledOnce();
    });

    it('fails closed before spawn when a point checkpoint is absent or ambiguous', async () => {
        mocks.fetchSessionTurnsProjection.mockResolvedValue({
            v: 1,
            sessionId: 'host-parent',
            updatedAt: 10,
            turns: [],
        });
        const spawnSession = vi.fn();

        await expect(attemptNativeForkOpen({
            credentials,
            parentSessionId: 'host-parent',
            parentMetadata,
            directory: '/source',
            forkPoint: { type: 'seq', upToSeqInclusive: 8 },
            effectiveCutoffSeqInclusive: 8,
            spawnNonce: 'fork:native-open',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession,
            stopSession: vi.fn(),
            awaitAgentSessionOpen: vi.fn(),
        })).resolves.toMatchObject({
            ok: false,
            errorCode: 'agent_session_fork_unavailable',
            effectAttempted: false,
        });
        expect(spawnSession).not.toHaveBeenCalled();
    });
});
