import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createExternalSessionFollowLeaseManager } from '@/api/session/external/leases/createExternalSessionFollowLeaseManager';
import type { HostExternalTranscriptFollowEvent } from './privateContract';
import type { ExternalSessionTranscriptReadAfter } from './providerOps';
import { createExternalSessionHostOperationOwner } from './hostOperationOwner';
import { createBoundedAgentExternalSessionsContribution, invokeBoundedExternalSessionsOperation } from './agentExternalSessionsInvocation';
import { createAgentExternalSessionsExecutionSurface } from '@/agent/runtime/registry/agentExternalSessionsExecutionSurface';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';

const mocks = vi.hoisted(() => ({
    loadLinkedExternalSession: vi.fn(),
    readCredentials: vi.fn(),
    readStoredCredentials: vi.fn(),
    resolveExternalSessionObservationLinkInput: vi.fn(),
    resolveOccurrenceBoundExternalSessionFollowSurface: vi.fn(),
}));

vi.mock('@/api/session/external/takeover/loadLinkedExternalSession', () => ({
    loadLinkedExternalSession: mocks.loadLinkedExternalSession,
}));
vi.mock('@/persistence', () => ({
    readCredentials: mocks.readCredentials,
    readStoredCredentials: mocks.readStoredCredentials,
}));
vi.mock('@/api/session/external/leases/resolveExternalSessionObservationLinkInput', () => ({
    resolveExternalSessionObservationLinkInput:
        mocks.resolveExternalSessionObservationLinkInput,
}));
vi.mock('@/session/actions/externalSessions/providerOpsResolution', () => ({
    resolveOccurrenceBoundExternalSessionFollowSurface:
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface,
}));

import { createExternalSessionFollowHostOperation } from './followHostOperation';
import { createExternalSessionTerminalFollowProjector } from './terminalFollowProjection';

function readPublishedFollowStatus(call: readonly unknown[]): Readonly<{
    status: string;
    reason: string;
}> {
    const input = call[0] as Readonly<{
        followStatusV1: Readonly<{ status: string; reason: string }>;
    }>;
    return {
        status: input.followStatusV1.status,
        reason: input.followStatusV1.reason,
    };
}

const source = { kind: 'codexHome', home: 'user' } as const;
const ref = Object.freeze({
    agentId: 'codex',
    remoteSessionId: 'remote-1',
    sourceId: 'source-1',
});
const resource = Object.freeze({
    linkGeneration: 'link-generation-1',
    occurrenceId: 'plugin-generation-1',
});
const linkedSession = Object.freeze({
    agentId: 'codex',
    linkGeneration: resource.linkGeneration,
    metadata: Object.freeze({}),
    remoteSessionId: ref.remoteSessionId,
    source,
    rawSession: Object.freeze({ id: 'linked-session-1' }),
});
const observation = Object.freeze({
    resource: Object.freeze({
        agentId: 'codex',
        resourceKey: 'codex-home:user',
        occurrenceId: resource.occurrenceId,
    }),
    link: Object.freeze({
        sessionId: 'linked-session-1',
        linkKey: 'link-1',
        linkGeneration: resource.linkGeneration,
        remoteSessionId: ref.remoteSessionId,
        changeObservation: 'watch_file_changes' as const,
    }),
    target: Object.freeze({
        remoteSessionId: ref.remoteSessionId,
        source,
    }),
});

describe('createExternalSessionFollowHostOperation', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.readCredentials.mockResolvedValue(null);
        mocks.readStoredCredentials.mockResolvedValue({ token: 'token', encryption: null });
        mocks.loadLinkedExternalSession.mockResolvedValue({
            ok: true,
            session: linkedSession,
        });
        mocks.resolveExternalSessionObservationLinkInput.mockResolvedValue(
            observation,
        );
    });

    it('closes explicit follow demand and its held native read without a synthetic disposed event', async () => {
        const pageTranscript = vi.fn(async () => ({
            items: [],
            nextCursor: null,
            tailCursor: 'cursor-1',
            hasMore: false,
            truncated: false,
        }));
        let nativeReadSignal: AbortSignal | undefined;
        let releaseNativeRead!: () => void;
        const readAfterTranscript = vi.fn(async ({ signal }: Readonly<{ signal?: AbortSignal }>) => await new Promise<ExternalSessionTranscriptReadAfter>((resolve) => {
            nativeReadSignal = signal;
            const complete = () => {
                signal?.removeEventListener('abort', complete);
                resolve({ outcome: 'already_current' });
            };
            releaseNativeRead = complete;
            signal?.addEventListener('abort', complete, { once: true });
            if (signal?.aborted) complete();
        }));
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript,
            },
            resource,
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async (
                    { demanded }: Readonly<{ demanded: boolean }>,
                ) => ({ state: demanded ? 'observing' : 'idle' }),
            } as never,
        });
        const owner = createExternalSessionHostOperationOwner();
        await owner.install({
            followOperation: operation,
        });
        const binding = owner.bind({
            pluginId: 'synthetic.non-bundled',
            agentId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            readAccountRevision: () => 'account-1',
            isOccurrenceCurrent: () => true,
        });
        const listener = vi.fn(async (_event: HostExternalTranscriptFollowEvent) => undefined);
        const result = await binding.executeFollow({
            ref,
            source,
            options: {},
            listener,
        });
        expect(result.status).toBe('following');
        if (result.status !== 'following') throw new Error('expected follow');

        const refresh = followLeaseManager.requestTranscriptRefresh({ sessionId: 'linked-session-1', resource });
        await vi.waitFor(() => expect(readAfterTranscript).toHaveBeenCalledOnce());
        const stop = result.subscription.dispose();
        try {
            await vi.waitFor(() => expect(nativeReadSignal?.aborted).toBe(true));
            await stop;
            await refresh;
            expect(listener).not.toHaveBeenCalled();
        } finally {
            releaseNativeRead();
            await stop;
            await refresh;
            await binding.retire();
            await owner.retire();
        }
    });

    it('retains the exact scoped lease when disposal cleanup fails so the caller can retry it', async () => {
        const cleanupFailure = new Error('scoped lease cleanup failed');
        const release = vi.fn()
            .mockRejectedValueOnce(cleanupFailure)
            .mockResolvedValueOnce(undefined);
        const pageTranscript = vi.fn(async () => ({
            items: [],
            nextCursor: null,
            tailCursor: 'cursor-1',
            hasMore: false,
            truncated: false,
        }));
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: {
                attachScoped: vi.fn(async () => ({
                    acceptedTailCursor: 'cursor-1',
                    release,
                })),
            } as never,
            observationProjection: {
                reconcileTranscriptDemand: async () => ({ state: 'observing' }),
            } as never,
        });
        const listener = vi.fn(async (_event: HostExternalTranscriptFollowEvent) => undefined);

        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: {},
            listener,
            isCurrent: () => true,
        });
        expect(result.status).toBe('following');
        if (result.status !== 'following') throw new Error('expected follow');

        await expect(result.subscription.dispose()).rejects.toBe(cleanupFailure);
        await expect(result.subscription.dispose()).resolves.toBeUndefined();

        expect(release).toHaveBeenCalledTimes(2);
        expect(listener.mock.calls.filter(([event]) => event.kind === 'terminated')).toHaveLength(1);
    });

    it('follows the exact hosted transcript owner without creating or loading a sibling link', async () => {
        const pageTranscript = vi.fn(async () => ({
            items: [],
            nextCursor: null,
            tailCursor: 'cursor-hosted',
            hasMore: false,
            truncated: false,
        }));
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript: vi.fn(async () => ({
                    outcome: 'already_current' as const,
                })),
            },
            resource: {
                ...resource,
                linkGeneration: 'hosted-session-1',
            },
        });
        mocks.loadLinkedExternalSession.mockImplementation(
            async ({ sessionId }: Readonly<{ sessionId: string }>) => {
                if (sessionId !== 'hosted-session-1') {
                    throw new Error(`unexpected sibling transcript owner: ${sessionId}`);
                }
                return {
                    ok: true,
                    session: {
                        ...linkedSession,
                        linkGeneration: 'hosted-session-1',
                    },
                };
            },
        );
        mocks.resolveExternalSessionObservationLinkInput.mockResolvedValue({
            ...observation,
            resource: {
                ...observation.resource,
                occurrenceId: resource.occurrenceId,
            },
            link: {
                ...observation.link,
                sessionId: 'hosted-session-1',
                linkGeneration: 'hosted-session-1',
                changeObservation: undefined,
            },
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async (
                    { demanded }: Readonly<{ demanded: boolean }>,
                ) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });

        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'hosted-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: {},
            listener: async () => undefined,
            isCurrent: () => true,
        } as Parameters<typeof operation.execute>[0] & { sessionId: string });

        expect(result).toMatchObject({
            status: 'following',
            startingCursor: 'cursor-hosted',
        });
        expect(mocks.loadLinkedExternalSession).toHaveBeenCalledWith({
            credentials: { token: 'token', encryption: null },
            sessionId: 'hosted-session-1',
            machineId: 'machine-1',
            expectedIdentity: {
                agentId: 'codex',
                machineId: 'machine-1',
                remoteSessionId: 'remote-1',
                source,
            },
        });
        if (result.status === 'following') {
            await result.subscription.dispose();
        }
    });

    it.each(['benign', 'required'] as const)('handles a %s transcript diagnostic on an older replay page', async severity => {
        const order: string[] = [];
        const release = vi.fn(async () => undefined);
        const pageTranscript = vi.fn(async (request: Readonly<{ cursor?: string }>) => {
            order.push('replay');
            return {
                items: [{
                    id: request.cursor ? 'older-item' : 'newer-item',
                    raw: { role: 'user', content: { type: 'text', text: 'Readable transcript' } },
                }],
                nextCursor: request.cursor ? null : 'older-page',
                tailCursor: request.cursor ? 'appended-tail' : 'captured-tail',
                hasMore: !request.cursor,
                truncated: false,
                ...(request.cursor ? { diagnostics: [{
                    code: severity === 'required' ? 'malformed_record_skipped' : 'unsupported_record_skipped',
                    severity,
                    count: 1,
                }] } : {}),
            };
        });
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: {
                attachScoped: vi.fn(async () => {
                    order.push('attach');
                    return {
                        leaseId: 'lease-1',
                        acceptedTailCursor: 'captured-tail',
                        release,
                    };
                }),
            } as never,
            observationProjection: {
                reconcileTranscriptDemand: async () => ({ state: 'observing' }),
            } as never,
        });

        const listener = vi.fn(async (_event: HostExternalTranscriptFollowEvent) => {});
        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { initialReplay: true, admissionDeadlineAtMs: Date.now() + 30_000 },
            listener,
            isCurrent: () => true,
        });

        try {
            expect(order).toEqual(['attach', 'replay', 'replay']);
            if (severity === 'required') {
                expect(listener).not.toHaveBeenCalled();
                expect(result).toMatchObject({ status: 'unavailable', code: 'plugin_external_follow_resync_required', retryable: false });
            } else {
                expect(result).toMatchObject({ status: 'following', startingCursor: 'captured-tail' });
                expect(listener.mock.calls.map(([event]) => event)).toMatchObject([
                    { kind: 'data', items: [{ id: 'older-item' }], nextCursor: 'older-page' },
                    { kind: 'data', items: [{ id: 'newer-item' }], nextCursor: 'captured-tail' },
                ]);
            }
        } finally {
            if (result.status === 'following') await result.subscription.dispose();
        }
        expect(release).toHaveBeenCalledOnce();
    });

    it('drains an invalidation raised during replay from the replay tail without a cursor gap', async () => {
        type ScopedAttachInput = Parameters<
            ReturnType<typeof createExternalSessionFollowLeaseManager>['attachScoped']
        >[0];
        let refreshScoped!: ScopedAttachInput['requestTranscriptRefresh'];
        const release = vi.fn(async () => undefined);
        const readAfterTranscript = vi.fn(async () => ({
            outcome: 'advanced' as const,
            items: [{
                id: 'live-1',
                localId: 'fact-live-1',
                createdAtMs: 2,
                raw: {
                    role: 'agent' as const,
                    content: {
                        type: 'output',
                        data: { type: 'message', message: 'live' },
                    },
                },
            }],
            nextCursor: 'live-tail',
            hasMore: false,
        }));
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: vi.fn(async () => ({
                    items: [],
                    nextCursor: null,
                    tailCursor: 'replay-tail',
                    hasMore: false,
                    truncated: false,
                })),
                readAfterTranscript,
            },
            resource,
        });
        const followLeaseManager = {
            attachScoped: vi.fn(async (input: ScopedAttachInput) => {
                refreshScoped = input.requestTranscriptRefresh;
                await refreshScoped('admitted-tail', () => true);
                return {
                    leaseId: 'lease-1',
                    acceptedTailCursor: 'admitted-tail',
                    release,
                };
            }),
            requestTranscriptRefresh: vi.fn(async () => {
                await refreshScoped('admitted-tail', () => true);
                return { requested: true, coalesced: false } as const;
            }),
        };
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async () => ({ state: 'observing' }),
            } as never,
        });
        const listener = vi.fn(async (_event: HostExternalTranscriptFollowEvent) => undefined);

        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { initialReplay: true, admissionDeadlineAtMs: Date.now() + 30_000 },
            listener,
            isCurrent: () => true,
        });

        expect(result).toMatchObject({ status: 'following', startingCursor: 'replay-tail' });
        expect(followLeaseManager.requestTranscriptRefresh).toHaveBeenCalledOnce();
        expect(readAfterTranscript).toHaveBeenCalledWith(expect.objectContaining({
            cursor: 'replay-tail',
        }));
        expect(listener.mock.calls.map(([event]) => event)).toEqual([
            expect.objectContaining({
                kind: 'data',
                phase: 'initial_replay',
                nextCursor: 'replay-tail',
            }),
            expect.objectContaining({
                kind: 'data',
                fromCursor: 'replay-tail',
                nextCursor: 'live-tail',
            }),
        ]);
        if (result.status === 'following') await result.subscription.dispose();
        expect(release).toHaveBeenCalledOnce();
    });

    it('releases the admitted live lease exactly once when initial replay fails', async () => {
        const replayFailure = new Error('replay failed');
        const release = vi.fn(async () => undefined);
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: vi.fn(async () => { throw replayFailure; }),
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: {
                attachScoped: vi.fn(async () => ({
                    leaseId: 'lease-1',
                    acceptedTailCursor: 'captured-tail',
                    release,
                })),
            } as never,
            observationProjection: {
                reconcileTranscriptDemand: async () => ({ state: 'observing' }),
            } as never,
        });

        await expect(operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { initialReplay: true, admissionDeadlineAtMs: Date.now() + 30_000 },
            listener: async () => undefined,
            isCurrent: () => true,
        })).resolves.toEqual({
            status: 'unavailable',
            code: 'plugin_external_follow_acquisition_failed',
            retryable: true,
            data: expect.objectContaining({ code: 'plugin_external_follow_acquisition_failed',
                details: expect.objectContaining({ cause: expect.objectContaining({ phase: 'replay' }) }) }),
        });
        expect(release).toHaveBeenCalledOnce();
    });

    it('releases the admitted live lease exactly once when replay delivery rejects', async () => {
        const listenerFailure = new Error('listener rejected replay');
        const release = vi.fn(async () => undefined);
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: vi.fn(async () => ({
                    items: [{
                        id: 'row-1',
                        localId: 'fact-1',
                        createdAtMs: 1,
                        raw: {
                            role: 'agent',
                            content: {
                                type: 'output',
                                data: { type: 'message', message: 'hello' },
                            },
                        },
                    }],
                    nextCursor: null,
                    tailCursor: 'captured-tail',
                    hasMore: false,
                    truncated: false,
                })),
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: {
                attachScoped: vi.fn(async () => ({
                    leaseId: 'lease-1',
                    acceptedTailCursor: 'captured-tail',
                    release,
                })),
            } as never,
            observationProjection: {
                reconcileTranscriptDemand: async () => ({ state: 'observing' }),
            } as never,
        });

        await expect(operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { initialReplay: true, admissionDeadlineAtMs: Date.now() + 30_000 },
            listener: async () => { throw listenerFailure; },
            isCurrent: () => true,
        })).resolves.toEqual({
            status: 'unavailable',
            code: 'plugin_external_follow_acquisition_failed',
            retryable: true,
            data: expect.objectContaining({ code: 'plugin_external_follow_acquisition_failed',
                details: expect.objectContaining({ cause: expect.objectContaining({ phase: 'replay' }) }) }),
        });
        expect(release).toHaveBeenCalledOnce();
    });

    it('releases the admitted live lease exactly once when replay exhausts its admission deadline', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const admissionDeadlineAtMs = 2_000;
        const release = vi.fn(async () => undefined);
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: vi.fn(async () => {
                    vi.setSystemTime(admissionDeadlineAtMs);
                    return {
                        items: [],
                        nextCursor: null,
                        tailCursor: 'captured-tail',
                        hasMore: false,
                        truncated: false,
                    };
                }),
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: {
                attachScoped: vi.fn(async () => ({
                    leaseId: 'lease-1',
                    acceptedTailCursor: 'captured-tail',
                    release,
                })),
            } as never,
            observationProjection: {
                reconcileTranscriptDemand: async () => ({ state: 'observing' }),
            } as never,
        });

        await expect(operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { initialReplay: true, admissionDeadlineAtMs },
            listener: async () => undefined,
            isCurrent: () => true,
        })).resolves.toEqual({
            status: 'unavailable',
            code: 'plugin_external_follow_resync_required',
            retryable: false,
            data: expect.objectContaining({ code: 'plugin_external_follow_resync_required',
                details: expect.objectContaining({ cause: expect.objectContaining({ phase: 'replay' }) }) }),
        });
        expect(release).toHaveBeenCalledOnce();
    });

    it('replays historical display and correlation source rows in order before following their captured tail', async () => {
        const pageTranscript = vi.fn(async (request: Readonly<{
            direction: 'older' | 'newer';
            cursor?: string;
            deadlineAtMs?: number;
            projection?: 'terminal';
        }>) => {
            if (request.direction === 'older' && request.cursor === undefined) {
                return {
                    items: [...(request.projection === 'terminal' ? [{ id: 'newer-source', createdAtMs: 2, raw: { role: 'source_observation', content: { type: 'queue-operation', operation: 'remove' } } }] : []), { id: 'newer', localId: 'fact-newer', createdAtMs: 2, raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'newer' } } } }],
                    nextCursor: 'backward-1',
                    tailCursor: 'captured-tail',
                    hasMore: true,
                    truncated: false,
                };
            }
            if (request.direction === 'older' && request.cursor === 'backward-1') {
                return {
                    items: [{ id: 'older', localId: 'fact-older', createdAtMs: 1, raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'older' } } } }, ...(request.projection === 'terminal' ? [{ id: 'older-source', createdAtMs: 1, raw: { role: 'source_observation', content: { type: 'queue-operation', operation: 'enqueue' } } }] : [])],
                    nextCursor: null,
                    tailCursor: 'captured-tail',
                    hasMore: false,
                    truncated: false,
                };
            }
            throw new Error('unexpected page request');
        });
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: createExternalSessionFollowLeaseManager(),
            observationProjection: {
                reconcileTranscriptDemand: async ({ demanded }: Readonly<{ demanded: boolean }>) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });
        const listener = vi.fn(async (_event: HostExternalTranscriptFollowEvent) => undefined);
        const admissionDeadlineAtMs = Date.now() + 30_000;

        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { initialReplay: true, projection: 'terminal', admissionDeadlineAtMs },
            listener,
            isCurrent: () => true,
        } as Parameters<typeof operation.execute>[0]);

        expect(result).toMatchObject({
            status: 'following',
            startingCursor: 'captured-tail',
        });
        expect(listener.mock.calls.map((call) => call[0])).toEqual([
            expect.objectContaining({
                kind: 'data',
                phase: 'initial_replay',
                providerSessionId: ref.remoteSessionId,
                fromCursor: null,
                nextCursor: 'backward-1',
                items: [expect.objectContaining({ id: 'older', localId: 'fact-older' }), expect.objectContaining({ id: 'older-source', kind: 'source_observation', data: { type: 'queue-operation', operation: 'enqueue' } })],
            }),
            expect.objectContaining({
                kind: 'data',
                phase: 'initial_replay',
                providerSessionId: ref.remoteSessionId,
                fromCursor: 'backward-1',
                nextCursor: 'captured-tail',
                items: [expect.objectContaining({ id: 'newer-source', kind: 'source_observation', data: { type: 'queue-operation', operation: 'remove' } }), expect.objectContaining({ id: 'newer', localId: 'fact-newer' })],
            }),
        ]);
        expect(pageTranscript.mock.calls.every(([request]) =>
            request.deadlineAtMs === admissionDeadlineAtMs)).toBe(true);
        if (result.status === 'following') await result.subscription.dispose();
    });

    it.each(['beyond_display_tail', 'oversized_native_row'] as const)(
        'delivers complete native correlation or explicitly refuses oversized history (%s)', async (kind) => {
            const root = await mkdtemp(join(tmpdir(), 'happier-cold-native-baseline-'));
            try {
                const configDir = join(root, '.claude');
                const projectId = 'cold-history';
                const remoteSessionId = 'cold-native';
                const nativeSource = { kind: 'claudeConfig' as const, configDir, projectId };
                const transcriptDir = join(configDir, 'projects', projectId);
                await mkdir(transcriptDir, { recursive: true });
                const launch = {
                    type: 'assistant', uuid: 'old-launch', parentUuid: null, session_id: remoteSessionId,
                    message: { content: [{ type: 'tool_use', id: 'old-agent-tool', name: 'Agent', input: { description: 'existing worker' } }] },
                    ...(kind === 'oversized_native_row' ? { pad: '🙂'.repeat(2_100_000) } : {}),
                };
                const alias = {
                    type: 'user', uuid: 'old-alias', parentUuid: launch.uuid, session_id: remoteSessionId,
                    message: { content: [{ type: 'tool_result', tool_use_id: 'old-agent-tool', content: 'launched' }] },
                    toolUseResult: { status: 'async_launched', agentId: 'existing-native-child' },
                };
                const displayRows = kind === 'beyond_display_tail'
                    ? Array.from({ length: 1_100 }, (_, index) => ({
                        type: 'assistant', uuid: `display-${index}`, parentUuid: index === 0 ? alias.uuid : `display-${index - 1}`,
                        message: { content: [{ type: 'text', text: 'x'.repeat(4_096) }] },
                    })) : [];
                const current = { type: 'assistant', uuid: 'current-answer',
                    parentUuid: displayRows.at(-1)?.uuid ?? alias.uuid,
                    message: { content: [{ type: 'text', text: 'current answer' }] } };
                await writeFile(join(transcriptDir, `${remoteSessionId}.jsonl`),
                    [launch, alias, ...displayRows, current].map(row => JSON.stringify(row)).join('\n') + '\n');
                const modulePath = '../../../../../packages/plugins/claude/src/agent/surfaces/sessions/external/contribution.js';
                const contributionModule = await import(modulePath);
                const factory = Reflect.get(contributionModule, 'createClaudeExternalSessionsContribution');
                if (typeof factory !== 'function') throw new Error('expected Claude contribution factory');
                const contribution = factory({ env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir } }) as AgentExternalSessionsContribution;
                const providerOps = createAgentExternalSessionsExecutionSurface(createBoundedAgentExternalSessionsContribution({
                    contribution,
                    identity: { pluginId: 'claude', agentId: 'claude', occurrenceId: resource.occurrenceId,
                        contributionQualifiedId: 'claude/agents/claude', sourceCustody: { kind: 'development', registeredRootId: 'cold-history-fixture' } },
                    isCurrent: () => true,
                    retirementSignal: new AbortController().signal,
                    createInvocationExec: async () => createUnavailablePluginServices().exec,
                }));
                const { pageTranscript, readAfterTranscript } = providerOps;
                if (!pageTranscript || !readAfterTranscript) throw new Error('Expected native transcript callbacks');
                mocks.loadLinkedExternalSession.mockResolvedValue({ ok: true, session: {
                    ...linkedSession, agentId: 'claude', source: nativeSource, remoteSessionId,
                } });
                mocks.resolveExternalSessionObservationLinkInput.mockResolvedValue({
                    ...observation,
                    resource: { ...observation.resource, agentId: 'claude' },
                    link: { ...observation.link, remoteSessionId },
                    target: { remoteSessionId, source: nativeSource },
                });
                const operation = createExternalSessionFollowHostOperation({
                    machineId: 'machine-1', followLeaseManager: createExternalSessionFollowLeaseManager(),
                    observationProjection: { reconcileTranscriptDemand: async ({ demanded }: Readonly<{ demanded: boolean }>) => ({ state: demanded ? 'observing' : 'idle' }) } as never,
                });
                const observed: Array<{ uuid?: unknown; toolUseResult?: unknown }> = [];
                let displayBytes = 0;
                let currentAnswer = false;
                const result = await operation.execute({
                    pluginId: 'claude', contributionId: 'claude', occurrenceId: resource.occurrenceId,
                    sessionId: 'linked-session-1', machineId: 'machine-1',
                    ref: { ...ref, agentId: 'claude', remoteSessionId }, source: nativeSource,
                    providerOps: { pageTranscript, readAfterTranscript },
                    options: { initialReplay: true, projection: 'terminal' }, isCurrent: () => true,
                    listener: async event => {
                        if (event.kind !== 'data') return;
                        expect(event.phase).toBe('initial_replay');
                        for (const item of event.items) {
                            if (item.kind === 'source_observation' && item.data && typeof item.data === 'object' && !Array.isArray(item.data)) {
                                observed.push({ uuid: 'uuid' in item.data ? item.data.uuid : undefined,
                                    toolUseResult: 'toolUseResult' in item.data ? item.data.toolUseResult : undefined });
                            } else {
                                const encoded = JSON.stringify(item);
                                displayBytes += Buffer.byteLength(encoded);
                                if (encoded.includes('current answer')) currentAnswer = true;
                            }
                        }
                    },
                });
                try {
                    if (kind === 'oversized_native_row') {
                        // A record beyond the read allowance fails explicitly (JSONL_RECORD_TOO_LARGE) instead of looping a no-progress resync.
                        expect(result).toMatchObject({
                            status: 'unavailable', code: 'JSONL_RECORD_TOO_LARGE', retryable: false,
                        });
                        expect(observed).toEqual([]);
                        return;
                    }
                    expect(result, JSON.stringify(result)).toMatchObject({ status: 'following' });
                    expect(observed.filter(row => row.uuid === launch.uuid || row.uuid === alias.uuid)).toEqual([
                        { uuid: launch.uuid, toolUseResult: undefined },
                        { uuid: alias.uuid, toolUseResult: alias.toolUseResult },
                    ]);
                    expect(currentAnswer).toBe(true);
                    expect(displayBytes).toBeGreaterThan(4 * 1024 * 1024);
                } finally {
                    if (result.status === 'following') await result.subscription.dispose();
                }
            } finally {
                await rm(root, { recursive: true, force: true });
            }
        },
    );

    it('replays a deeply nested canonical item instead of overflowing the replay byte accounting', async () => {
        // The canonical transcript schema deliberately carries no generic depth
        // quota, so the replay byte budget must be measured iteratively.
        let output: unknown = 'leaf';
        for (let depth = 0; depth < 7_000; depth += 1) output = { nested: output };
        const pageTranscript = vi.fn(async (request: Readonly<{
            direction: 'older' | 'newer';
            cursor?: string;
        }>) => {
            if (request.direction === 'older' && request.cursor === undefined) {
                return {
                    items: [{
                        id: 'deep',
                        localId: 'fact-deep',
                        createdAtMs: 1,
                        raw: {
                            role: 'agent',
                            content: {
                                type: 'codex',
                                data: { type: 'tool-call-result', callId: 'call-1', output },
                            },
                        },
                    }],
                    nextCursor: null,
                    tailCursor: 'captured-tail',
                    hasMore: false,
                    truncated: false,
                };
            }
            throw new Error('unexpected page request');
        });
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: createExternalSessionFollowLeaseManager(),
            observationProjection: {
                reconcileTranscriptDemand: async ({ demanded }: Readonly<{ demanded: boolean }>) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });
        const listener = vi.fn(async (_event: HostExternalTranscriptFollowEvent) => undefined);

        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { initialReplay: true, admissionDeadlineAtMs: Date.now() + 30_000 },
            listener,
            isCurrent: () => true,
        } as Parameters<typeof operation.execute>[0]);

        expect(result).toMatchObject({ status: 'following', startingCursor: 'captured-tail' });
        expect(listener.mock.calls.map((call) => call[0])).toEqual([
            expect.objectContaining({
                kind: 'data',
                phase: 'initial_replay',
                items: [expect.objectContaining({ id: 'deep', localId: 'fact-deep' })],
            }),
        ]);
        if (result.status === 'following') await result.subscription.dispose();
    });

    it.each([undefined, 'terminal', 'fresh'] as const)('admits small-row replay beyond 100 pages and 10,000 items through the SDK follow host (%s)', async mode => {
        let page = 0;
        const pageTranscript = vi.fn(async () => {
            page += 1;
            const acquisition = page === 1;
            const replayPage = page - 1;
            return {
                items: acquisition ? [] : Array.from({ length: 101 }, (_, index) => ({
                    id: `item-${replayPage}-${index}`, createdAtMs: replayPage,
                    raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'x' } } },
                })),
                nextCursor: replayPage < 102 ? `cursor-${page}` : null,
                tailCursor: 'complete-tail',
                hasMore: replayPage < 102,
                truncated: false,
            };
        });
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async (
                    { demanded }: Readonly<{ demanded: boolean }>,
                ) => ({ state: demanded ? 'observing' : 'idle' }),
            } as never,
        });

        const owner = createExternalSessionHostOperationOwner();
        await owner.install({ followOperation: operation });
        const binding = owner.bind({
            pluginId: 'synthetic.non-bundled', agentId: 'codex', occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1', machineId: 'machine-1', readAccountRevision: () => 'account-1',
            isOccurrenceCurrent: () => true,
        });
        const ids = new Set<string>();
        const result = await binding.executeFollow({
            ref,
            source,
            options: {
                initialReplay: true,
                admissionDeadlineAtMs: Date.now() + 30_000,
                ...(mode === 'terminal' ? { projection: 'terminal' } : {}),
                ...(mode === 'fresh' ? { replay: 'fresh' } : {}),
            },
            listener: async event => { if (event.kind === 'data') for (const item of event.items) ids.add(item.id); },
        });
        try {
            expect(result).toMatchObject({ status: 'following', startingCursor: 'complete-tail' });
            expect(ids.size).toBe(10_302);
            expect(ids.has('item-102-100')).toBe(true);
        } finally {
            if (result.status === 'following') await result.subscription.dispose();
            await binding.retire();
            await owner.retire();
        }
    });

    it('materializes every admitted terminal replay image without dropping older references at a local byte ceiling', async () => {
        let page = 0;
        const pageTranscript = vi.fn(async () => {
            page += 1;
            const acquisition = page === 1;
            const replayPage = page - 1;
            return {
                items: acquisition ? [] : Array.from({ length: 100 }, (_, index) => ({
                    id: `item-${replayPage}-${index}`, createdAtMs: replayPage,
                    toolResultMedia: { sourceMessageId: `fact-${replayPage}-${index}`, toolCallId: `read-${replayPage}-${index}` },
                    raw: { role: 'agent', content: { type: 'output', data: { type: 'tool-result', callId: `read-${replayPage}-${index}`, output: 'x'.repeat(4_000) } } },
                })),
                nextCursor: replayPage < 12 ? `cursor-${page}` : null,
                tailCursor: 'complete-tail',
                hasMore: replayPage < 12,
                truncated: false,
            };
        });
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async (
                    { demanded }: Readonly<{ demanded: boolean }>,
                ) => ({ state: demanded ? 'observing' : 'idle' }),
            } as never,
        });

        const owner = createExternalSessionHostOperationOwner();
        await owner.install({ followOperation: operation });
        const binding = owner.bind({
            pluginId: 'synthetic.non-bundled', agentId: 'codex', occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1', machineId: 'machine-1', readAccountRevision: () => 'account-1',
            isOccurrenceCurrent: () => true,
        });
        const ids = new Set<string>();
        const publish = createExternalSessionTerminalFollowProjector({
            sessionId: 'linked-session-1', agentId: 'codex',
            projectRuntimeEvent: async () => ({ projected: true as const }),
            materializeTranscriptMedia: async request => { ids.add(request.sourceMessageId); },
        });
        const result = await binding.executeFollow({
            ref,
            source,
            options: {
                initialReplay: true,
                admissionDeadlineAtMs: Date.now() + 30_000,
                projection: 'terminal',
            },
            listener: publish,
        });
        try {
            expect(result).toMatchObject({ status: 'following', startingCursor: 'complete-tail' });
            expect(ids.size).toBe(1_200);
            expect(ids.has('fact-1-0')).toBe(true);
            expect(ids.has('fact-12-99')).toBe(true);
        } finally {
            if (result.status === 'following') await result.subscription.dispose();
            await binding.retire();
            await owner.retire();
        }
    });

    it('fails an expired whole-admission deadline before the first provider page', async () => {
        const pageTranscript = vi.fn();
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
            },
            resource,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: createExternalSessionFollowLeaseManager(),
            observationProjection: {
                reconcileTranscriptDemand: async () => ({ state: 'idle' }),
            } as never,
        });

        await expect(operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { initialReplay: true, admissionDeadlineAtMs: 0 },
            listener: async () => undefined,
            isCurrent: () => true,
        })).resolves.toEqual({
            status: 'unavailable',
            code: 'plugin_external_follow_resync_required',
            retryable: false,
        });
        expect(pageTranscript).not.toHaveBeenCalled();
    });

    it('replays complete nonterminal, required-source and fresh history beyond the former aggregate byte ceiling', async () => {
        const cases = [
            {
                makeItems: (page: number) => Array.from({ length: 200 }, (_, index) => ({
                    id: `item-${page}-${index}`,
                    createdAtMs: index,
                    raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'x'.repeat(2_500) } } },
                })),
            },
            {
                makeItems: (page: number) => Array.from({ length: 200 }, (_, index) => ({
                    id: `source-${page}-${index}`,
                    createdAtMs: index,
                    raw: { role: 'source_observation', content: { type: 'queue-operation', operation: 'remove', padding: 'x'.repeat(2_500) } },
                })),
                projection: 'terminal',
            },
            {
                makeItems: (page: number) => Array.from({ length: 200 }, (_, index) => ({
                    id: `fresh-${page}-${index}`,
                    createdAtMs: index,
                    raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'x'.repeat(2_500) } } },
                })),
                replay: 'fresh',
            },
        ] as const;

        for (const replayCase of cases) {
            let page = 0;
            const pageTranscript = vi.fn(async () => {
                page += 1;
                const replayPage = page - 1;
                return {
                    items: replayPage === 0 ? [] : replayCase.makeItems(replayPage),
                    nextCursor: replayPage < 10 ? `cursor-${page}` : null,
                    tailCursor: 'complete-tail',
                    hasMore: replayPage > 0 && replayPage < 10,
                    truncated: false,
                };
            });
            mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
                occurrenceId: resource.occurrenceId,
                providerOps: {
                    pageTranscript,
                    readAfterTranscript: vi.fn(async () => ({ outcome: 'already_current' as const })),
                },
                resource,
            });
            const operation = createExternalSessionFollowHostOperation({
                machineId: 'machine-1',
                followLeaseManager: createExternalSessionFollowLeaseManager(),
                observationProjection: {
                    reconcileTranscriptDemand: async (
                        { demanded }: Readonly<{ demanded: boolean }>,
                    ) => ({ state: demanded ? 'observing' : 'idle' }),
                } as never,
            });

            const deliveredIds = new Set<string>();
            const followed = await operation.execute({
                pluginId: 'synthetic.non-bundled',
                contributionId: 'codex',
                occurrenceId: resource.occurrenceId,
                sessionId: 'linked-session-1',
                machineId: 'machine-1',
                ref,
                source,
                options: {
                    initialReplay: true,
                    admissionDeadlineAtMs: Date.now() + 30_000,
                    ...('projection' in replayCase ? { projection: replayCase.projection } : {}),
                    ...('replay' in replayCase ? { replay: replayCase.replay } : {}),
                },
                listener: async event => {
                    if (event.kind === 'data') {
                        for (const item of event.items) deliveredIds.add(item.id);
                    }
                },
                isCurrent: () => true,
            });
            expect(followed).toMatchObject({ status: 'following', startingCursor: 'complete-tail' });
            expect(deliveredIds.size).toBe(2_000);
            if (followed.status === 'following') await followed.subscription.dispose();
        }
    });

    it('turns one scoped D5 demand into content-free refresh and authoritative exact-six read-after data', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        const admissionDeadlineAtMs = Date.now() + 30_000;
        const providerAcquireFollowLease = vi.fn();
        const pageTranscript = vi.fn(async () => ({
            items: [],
            nextCursor: null,
            tailCursor: 'cursor-1',
            hasMore: false,
            truncated: false,
        }));
        const leafReadAfterTranscript = vi.fn(async (_request: Readonly<{
            deadlineAtMs?: number;
            signal: AbortSignal;
        }>) => ({
            outcome: 'advanced' as const,
            items: [{
                id: 'item-1',
                createdAtMs: 10,
                raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'authoritative' } } },
            }],
            nextCursor: 'cursor-2',
            boundary: 'boundary-2',
            hasMore: false,
        }));
        const retirement = new AbortController();
        const readAfterTranscript = vi.fn(async (request) => {
            const bounded = await invokeBoundedExternalSessionsOperation({
                signal: request.signal,
                retirementSignal: retirement.signal,
                isCurrent: () => true,
                deadlineAtMs: request.deadlineAtMs,
                operation: async (signal, deadlineAtMs) =>
                    await leafReadAfterTranscript({ signal, deadlineAtMs }),
            });
            return bounded.status === 'fulfilled'
                ? bounded.value
                : { outcome: 'read_failed' as const };
        });
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript,
                acquireFollowLease: providerAcquireFollowLease,
            },
            resource,
        });
        const transcriptDemand = vi.fn(async (
            { demanded }: Readonly<{ demanded: boolean }>,
        ) => ({
            state: demanded ? 'observing' : 'idle',
        }));
        const writeFollowStatus = vi.fn(async () => undefined);
        const followLeaseManager = createExternalSessionFollowLeaseManager({ writeFollowStatus });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: transcriptDemand,
            } as never,
        });
        const listener = vi.fn(async () => undefined);

        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { admissionDeadlineAtMs },
            listener,
            isCurrent: () => true,
        });

        expect(result).toMatchObject({
            status: 'following',
            startingCursor: 'cursor-1',
        });
        // One read admits the link; the lease and its first status write use what it returned.
        expect(mocks.loadLinkedExternalSession).toHaveBeenCalledTimes(1);
        expect(writeFollowStatus).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            admittedSession: { credentials: { token: 'token', encryption: null }, rawSession: linkedSession.rawSession },
        }));
        expect(transcriptDemand).toHaveBeenCalledTimes(1);
        expect(transcriptDemand).toHaveBeenLastCalledWith({
            resolved: observation,
            demanded: true,
        });
        vi.setSystemTime(admissionDeadlineAtMs + 1);
        await expect(followLeaseManager.requestTranscriptRefresh({
            sessionId: 'linked-session-1',
            resource,
        })).resolves.toEqual({ requested: true, coalesced: false });
        expect(readAfterTranscript).toHaveBeenCalledWith({
            source,
            remoteSessionId: ref.remoteSessionId,
            cursor: 'cursor-1',
            maxBytes: expect.any(Number),
            maxItems: expect.any(Number),
            signal: expect.any(AbortSignal),
        });
        expect(leafReadAfterTranscript).toHaveBeenCalledWith({
            deadlineAtMs: undefined,
            signal: expect.any(AbortSignal),
        });
        expect(listener).toHaveBeenCalledWith({
            kind: 'data',
            items: [{
                id: 'item-1',
                timestampMs: 10,
                kind: 'agent',
                data: {
                    role: 'agent',
                    content: { type: 'output', data: { type: 'message', message: 'authoritative' } },
                },
            }],
            fromCursor: 'cursor-1',
            nextCursor: 'cursor-2',
        });
        expect(providerAcquireFollowLease).not.toHaveBeenCalled();
        if (result.status === 'following') {
            await result.subscription.dispose();
        }
        expect(transcriptDemand).toHaveBeenLastCalledWith({
            resolved: observation,
            demanded: false,
        });
    });

    it('drains complete continuation pages only after each listener acknowledgement', async () => {
        const readAfterTranscript = vi.fn(async ({ cursor }: Readonly<{ cursor: string }>) => cursor === 'cursor-3'
            ? { outcome: 'already_current' as const }
            : {
                outcome: 'advanced' as const,
                items: [{ id: `item-${cursor}`, raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: cursor } } } }],
                nextCursor: cursor === 'cursor-1' ? 'cursor-2' : 'cursor-3',
                boundary: 'boundary',
                hasMore: cursor === 'cursor-1',
            });
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: 'cursor-1', hasMore: false, truncated: false }),
                readAfterTranscript,
            },
            resource,
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1', followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async ({ demanded }: Readonly<{ demanded: boolean }>) => ({ state: demanded ? 'observing' : 'idle' }),
            } as never,
        });
        let acknowledge!: () => void;
        const firstAcknowledgement = new Promise<void>((resolve) => { acknowledge = resolve; });
        const listener = vi.fn(async (event: HostExternalTranscriptFollowEvent) => {
            if (event.kind === 'data' && event.fromCursor === 'cursor-1') await firstAcknowledgement;
        });
        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled', contributionId: 'codex', occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1', machineId: 'machine-1', ref, source,
            options: { cursor: 'cursor-1' }, listener, isCurrent: () => true,
        });
        const refresh = followLeaseManager.requestTranscriptRefresh({ sessionId: 'linked-session-1', resource });
        await vi.waitFor(() => expect(listener).toHaveBeenCalledOnce());
        expect(listener).toHaveBeenCalledWith(expect.objectContaining({ kind: 'data', fromCursor: 'cursor-1', nextCursor: 'cursor-2' }));
        expect(readAfterTranscript).toHaveBeenCalledOnce();
        acknowledge();
        await refresh;
        expect(readAfterTranscript.mock.calls.map(([input]) => input.cursor)).toEqual(['cursor-1', 'cursor-2']);
        expect(listener).toHaveBeenNthCalledWith(2, expect.objectContaining({ kind: 'data', fromCursor: 'cursor-2', nextCursor: 'cursor-3' }));
        await followLeaseManager.requestTranscriptRefresh({ sessionId: 'linked-session-1', resource });
        expect(readAfterTranscript.mock.calls.at(-1)?.[0].cursor).toBe('cursor-3');
        if (result.status === 'following') await result.subscription.dispose();
    });

    it.each([
        ['required diagnostic with items', {
            items: [{
                id: 'item-before-required-gap',
                toolResultMedia: { sourceMessageId: 'fact-gap', toolCallId: 'read-gap' },
                raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'unsafe' } } },
            }],
            hasMore: false,
            diagnostics: [{ code: 'unsupported_record_skipped', severity: 'required', count: 1, positions: [17] }],
        }],
        ['required diagnostic only', {
            items: [],
            hasMore: false,
            diagnostics: [{ code: 'malformed_record_skipped', severity: 'required', count: 1, positions: [17] }],
        }],
    ] as const)('zero-applies %s and requests resync without advancing the accepted cursor', async (_label, advanced) => {
        const readAfterTranscript = vi.fn(async () => ({
            outcome: 'advanced' as const,
            items: advanced.items,
            nextCursor: 'cursor-partial',
            boundary: 'boundary-partial',
            hasMore: advanced.hasMore,
            ...(advanced.diagnostics ? { diagnostics: advanced.diagnostics } : {}),
        }));
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: async () => ({
                    items: [], nextCursor: null, tailCursor: 'cursor-1', hasMore: false, truncated: false,
                }),
                readAfterTranscript,
            },
            resource,
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async ({ demanded }: Readonly<{ demanded: boolean }>) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });
        const listener = vi.fn(async () => undefined);
        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { cursor: 'cursor-1' },
            listener,
            isCurrent: () => true,
        });

        await followLeaseManager.requestTranscriptRefresh({ sessionId: 'linked-session-1', resource });

        expect(listener).toHaveBeenCalledOnce();
        expect(listener).toHaveBeenCalledWith({
            kind: 'resyncRequired',
            reason: 'cursorDiscontinuity',
            cursor: 'cursor-1',
        });
        if (result.status === 'following') await result.subscription.dispose();
    });

    it('advances across an explicitly benign non-transcript diagnostic', async () => {
        const readAfterTranscript = vi.fn(async () => ({
            outcome: 'advanced' as const,
            items: [],
            nextCursor: 'cursor-2',
            boundary: 'boundary-2',
            hasMore: false,
            diagnostics: [{
                code: 'non_transcript_record_skipped',
                severity: 'benign' as const,
                count: 1,
                positions: [17],
            }],
        }));
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: async () => ({
                    items: [], nextCursor: null, tailCursor: 'cursor-1', hasMore: false, truncated: false,
                }),
                readAfterTranscript,
            },
            resource,
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async ({ demanded }: Readonly<{ demanded: boolean }>) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });
        const listener = vi.fn(async () => undefined);
        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled', contributionId: 'codex',
            occurrenceId: resource.occurrenceId, sessionId: 'linked-session-1', machineId: 'machine-1',
            ref, source, options: { cursor: 'cursor-1' }, listener, isCurrent: () => true,
        });

        await followLeaseManager.requestTranscriptRefresh({ sessionId: 'linked-session-1', resource });
        expect(listener).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'data', fromCursor: 'cursor-1', nextCursor: 'cursor-2', items: [],
        }));
        if (result.status === 'following') await result.subscription.dispose();
    });

    it('does not advance the cursor until the listener acknowledges authoritative data', async () => {
        const readAfterTranscript = vi.fn(async (
            { cursor }: Readonly<{ cursor: string }>,
        ) => ({
            outcome: 'advanced' as const,
            items: [{
                id: `item-${cursor}`,
                raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: cursor } } },
            }],
            nextCursor: 'cursor-2',
            boundary: 'boundary-2',
        }));
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: async () => ({
                    items: [],
                    nextCursor: null,
                    tailCursor: 'cursor-1',
                    hasMore: false,
                    truncated: false,
                }),
                readAfterTranscript,
            },
            resource,
        });
        const writeFollowStatus = vi.fn(async () => {});
        const followLeaseManagerWithStatus = createExternalSessionFollowLeaseManager({
            now: () => 25_000,
            writeFollowStatus,
        });
        const operationWithStatus = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: followLeaseManagerWithStatus,
            observationProjection: {
                reconcileTranscriptDemand: async (
                    { demanded }: Readonly<{ demanded: boolean }>,
                ) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });
        const listener = vi.fn()
            .mockRejectedValueOnce(new Error('listener did not acknowledge'))
            .mockResolvedValue(undefined);
        const result = await operationWithStatus.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { cursor: 'cursor-1' },
            listener,
            isCurrent: () => true,
        });
        expect(result.status).toBe('following');
        writeFollowStatus.mockClear();

        await followLeaseManagerWithStatus.requestTranscriptRefresh({
            sessionId: 'linked-session-1',
            resource,
        });
        // The second request lands while the first refresh is still in flight,
        // so the manager coalesces it into a follow-up pass. Wait for that pass
        // rather than asserting on the in-flight snapshot.
        await followLeaseManagerWithStatus.requestTranscriptRefresh({
            sessionId: 'linked-session-1',
            resource,
        });
        await vi.waitFor(() => {
            expect(readAfterTranscript).toHaveBeenCalledTimes(2);
        });

        expect(readAfterTranscript).toHaveBeenCalledTimes(2);
        expect(readAfterTranscript.mock.calls.map(([input]) => input.cursor)).toEqual([
            'cursor-1',
            'cursor-1',
        ]);
        expect(writeFollowStatus.mock.calls.map(readPublishedFollowStatus)).toEqual([
            {
                status: 'error',
                reason: 'follow_refresh_failed',
            },
            {
                status: 'active',
                reason: 'follow_refresh_recovered',
            },
        ]);
        if (result.status === 'following') {
            await result.subscription.dispose();
        }
    });

    it.each([
        'source_replaced',
        'source_unavailable',
        'read_failed',
    ] as const)(
        'applies zero scoped items and publishes the typed %s follow outcome',
        async (outcome) => {
            const readAfterTranscript = vi.fn(async () => ({ outcome }));
            mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
                occurrenceId: resource.occurrenceId,
                providerOps: {
                    pageTranscript: async () => ({
                        items: [],
                        nextCursor: null,
                        tailCursor: 'cursor-1',
                        hasMore: false,
                        truncated: false,
                    }),
                    readAfterTranscript,
                },
                resource,
            });
            const writeFollowStatus = vi.fn(async () => {});
            const followLeaseManager = createExternalSessionFollowLeaseManager({
                now: () => 30_000,
                writeFollowStatus,
            });
            const operation = createExternalSessionFollowHostOperation({
                machineId: 'machine-1',
                followLeaseManager,
                observationProjection: {
                    reconcileTranscriptDemand: async (
                        { demanded }: Readonly<{ demanded: boolean }>,
                    ) => ({
                        state: demanded ? 'observing' : 'idle',
                    }),
                } as never,
            });
            const listener = vi.fn(async () => undefined);
            const result = await operation.execute({
                pluginId: 'synthetic.non-bundled',
                contributionId: 'codex',
                occurrenceId: resource.occurrenceId,
                sessionId: 'linked-session-1',
                machineId: 'machine-1',
                ref,
                source,
                options: { cursor: 'cursor-1' },
                listener,
                isCurrent: () => true,
            });
            writeFollowStatus.mockClear();

            await followLeaseManager.requestTranscriptRefresh({
                sessionId: 'linked-session-1',
                resource,
            });

            expect(listener).not.toHaveBeenCalledWith(
                expect.objectContaining({ kind: 'data' }),
            );
            expect(writeFollowStatus).toHaveBeenLastCalledWith({
                sessionId: 'linked-session-1',
                expectedLinkGeneration: 'link-generation-1',
                followStatusV1: {
                    v: 1,
                    status: 'error',
                    reason: `follow_refresh_${outcome}`,
                    updatedAtMs: 30_000,
                },
                lastFollowIssueV1: {
                    v: 1,
                    code: `follow_refresh_${outcome}`,
                    retryable: true,
                    observedAtMs: 30_000,
                },
            });
            if (result.status === 'following') {
                await result.subscription.dispose();
            }
        },
    );

    it('terminates the terminal binding when its current source is replaced', async () => {
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async (
                    { demanded }: Readonly<{ demanded: boolean }>,
                ) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });
        const listener = vi.fn(async (_event: HostExternalTranscriptFollowEvent) => undefined);
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: async () => ({
                    items: [],
                    nextCursor: null,
                    tailCursor: 'cursor-1',
                    hasMore: false,
                    truncated: false,
                }),
                readAfterTranscript: async () => ({ outcome: 'source_replaced' as const }),
            },
            resource,
        });

        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { cursor: 'cursor-1' },
            listener,
            isCurrent: () => true,
        } as Parameters<typeof operation.execute>[0]);

        await followLeaseManager.requestTranscriptRefresh({
            sessionId: 'linked-session-1',
            resource,
        });

        expect(listener).toHaveBeenCalledWith({
            kind: 'terminated',
            reason: 'providerFailure',
            cursor: 'cursor-1',
            code: 'follow_refresh_source_replaced',
        });
        if (result.status === 'following') {
            await result.subscription.dispose();
            await result.subscription.dispose();
        }
        expect(listener.mock.calls.filter(([event]) => event.kind === 'terminated')).toHaveLength(1);
    });

    it('terminates a cursor gap without reusing an unaccounted provider tail', async () => {
        const readAfterTranscript = vi.fn()
            .mockResolvedValueOnce({ outcome: 'gap_or_cursor_expired' });
        const pageTranscript = vi.fn();
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript,
                readAfterTranscript,
            },
            resource,
        });
        const writeFollowStatus = vi.fn(async () => {});
        const followLeaseManager = createExternalSessionFollowLeaseManager({
            now: () => 35_000,
            writeFollowStatus,
        });
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async (
                    { demanded }: Readonly<{ demanded: boolean }>,
                ) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });
        const listener = vi.fn(async () => undefined);
        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { cursor: 'cursor-1' },
            listener,
            isCurrent: () => true,
        });
        writeFollowStatus.mockClear();

        await expect(followLeaseManager.requestTranscriptRefresh({
            sessionId: 'linked-session-1',
            resource,
        })).resolves.toEqual({ requested: true, coalesced: false });
        await expect(followLeaseManager.requestTranscriptRefresh({
            sessionId: 'linked-session-1',
            resource,
        })).resolves.toEqual({ requested: false, reason: 'not-demanded' });

        expect(pageTranscript).not.toHaveBeenCalled();
        expect(readAfterTranscript.mock.calls.map(([input]) => input.cursor)).toEqual([
            'cursor-1',
        ]);
        expect(listener.mock.calls).toEqual([[
            {
                kind: 'resyncRequired',
                reason: 'cursorDiscontinuity',
                cursor: 'cursor-1',
            },
        ]]);
        expect(writeFollowStatus.mock.calls.map(readPublishedFollowStatus)).toEqual([
            {
                status: 'paused',
                reason: 'follow_refresh_resync_required',
            },
            {
                status: 'error',
                reason: 'follow_refresh_resync_required',
            },
        ]);
        if (result.status === 'following') {
            await result.subscription.dispose();
        }
    });

    it('fences an in-flight viewer refresh across suspension and resumes from the last accepted cursor', async () => {
        let resolveFirstRead: ((value: Extract<ExternalSessionTranscriptReadAfter, { outcome: 'advanced' }>) => void) | undefined;
        const firstRead = new Promise<Extract<ExternalSessionTranscriptReadAfter, { outcome: 'advanced' }>>((resolve) => {
            resolveFirstRead = resolve;
        });
        const readAfterTranscript = vi.fn()
            .mockImplementationOnce(async () => await firstRead)
            .mockResolvedValueOnce({
                outcome: 'advanced' as const,
                items: [{
                    id: 'item-current',
                    createdAtMs: 30,
                    raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'current' } } },
                }],
                nextCursor: 'cursor-current',
                boundary: 'boundary-current',
            });
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: async () => ({
                    items: [],
                    nextCursor: null,
                    tailCursor: 'cursor-accepted',
                    hasMore: false,
                    truncated: false,
                }),
                readAfterTranscript,
            },
            resource,
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: async (
                    { demanded }: Readonly<{ demanded: boolean }>,
                ) => ({
                    state: demanded ? 'observing' : 'idle',
                }),
            } as never,
        });
        const listener = vi.fn(async () => undefined);
        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { cursor: 'cursor-accepted' },
            listener,
            isCurrent: () => true,
        });

        const refresh = followLeaseManager.requestTranscriptRefresh({
            sessionId: 'linked-session-1',
            resource,
        });
        await vi.waitFor(() => expect(readAfterTranscript).toHaveBeenCalledOnce());
        await followLeaseManager.suspendSession({
            sessionId: 'linked-session-1',
            reason: 'takeover',
        });
        resolveFirstRead?.({
            outcome: 'advanced',
            items: [{
                id: 'item-stale',
                createdAtMs: 20,
                raw: { role: 'agent', content: { type: 'output', data: { type: 'message', message: 'stale' } } },
            }],
            nextCursor: 'cursor-stale',
            boundary: 'boundary-stale',
            hasMore: false,
        });
        await refresh;

        expect(listener).not.toHaveBeenCalled();

        await followLeaseManager.resumeSession({
            sessionId: 'linked-session-1',
            reason: 'takeover',
        });

        // A later acquisition reads the current link again.
        expect(mocks.loadLinkedExternalSession).toHaveBeenCalledTimes(2);
        expect(readAfterTranscript.mock.calls.map(([input]) => input.cursor)).toEqual([
            'cursor-accepted',
            'cursor-accepted',
        ]);
        expect(listener).toHaveBeenCalledOnce();
        expect(listener).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'data',
            nextCursor: 'cursor-current',
        }));
        if (result.status === 'following') {
            await result.subscription.dispose();
        }
    });

    it('fails closed for stale identity and current-generation retirement before acquisition', async () => {
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: vi.fn(),
            } as never,
        });

        await expect(operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'other-machine',
            ref,
            source,
            options: {},
            listener: vi.fn(),
            isCurrent: () => true,
        })).resolves.toEqual({
            status: 'unavailable',
            code: 'plugin_external_follow_identity_mismatch',
            retryable: false,
        });
        await expect(operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: {},
            listener: vi.fn(),
            isCurrent: () => false,
        })).resolves.toEqual({
            status: 'unavailable',
            code: 'plugin_generation_retired',
            retryable: false,
        });
    });

    it('rejects callbacks resolved from a retired plugin occurrence', async () => {
        const hPageTranscript = vi.fn(async () => ({
            items: [],
            nextCursor: null,
            tailCursor: 'cursor-h',
            hasMore: false,
            truncated: false,
        }));
        const hReadAfterTranscript = vi.fn(async () => ({
            outcome: 'already_current' as const,
        }));
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: 'retired-occurrence-h',
            providerOps: {
                pageTranscript: hPageTranscript,
                readAfterTranscript: hReadAfterTranscript,
            },
            resource,
        });
        const attachScoped = vi.fn();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: { attachScoped } as never,
            observationProjection: {
                reconcileTranscriptDemand: vi.fn(),
            } as never,
        });

        await expect(operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: {},
            listener: vi.fn(),
            isCurrent: () => true,
        })).resolves.toEqual({
            status: 'unavailable',
            code: 'plugin_generation_retired',
            retryable: false,
        });

        expect(hPageTranscript).not.toHaveBeenCalled();
        expect(hReadAfterTranscript).not.toHaveBeenCalled();
        expect(mocks.resolveExternalSessionObservationLinkInput)
            .not.toHaveBeenCalled();
        expect(attachScoped).not.toHaveBeenCalled();
    });

    it('rejects a relinked current identity before resolving or attaching follow work', async () => {
        mocks.loadLinkedExternalSession.mockResolvedValueOnce({
            ok: false,
            errorCode: 'invalid_request',
            error: 'linked_session_identity_mismatch',
        });
        const attachScoped = vi.fn();
        const reconcileTranscriptDemand = vi.fn();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager: { attachScoped } as never,
            observationProjection: { reconcileTranscriptDemand } as never,
        });

        await expect(operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: {},
            listener: vi.fn(),
            isCurrent: () => true,
        })).resolves.toEqual({
            status: 'unavailable',
            code: 'plugin_external_follow_identity_mismatch',
            retryable: false,
        });

        expect(mocks.loadLinkedExternalSession).toHaveBeenCalledWith({
            credentials: { token: 'token', encryption: null },
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            expectedIdentity: {
                agentId: 'codex',
                machineId: 'machine-1',
                remoteSessionId: 'remote-1',
                source,
            },
        });
        expect(mocks.resolveOccurrenceBoundExternalSessionFollowSurface)
            .not.toHaveBeenCalled();
        expect(mocks.resolveExternalSessionObservationLinkInput)
            .not.toHaveBeenCalled();
        expect(attachScoped).not.toHaveBeenCalled();
        expect(reconcileTranscriptDemand).not.toHaveBeenCalled();
    });

    it('releases D5 demand and emits one terminal event on caller abort or generation retirement', async () => {
        mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
            occurrenceId: resource.occurrenceId,
            providerOps: {
                pageTranscript: async () => ({
                    items: [],
                    nextCursor: null,
                    tailCursor: 'cursor-1',
                    hasMore: false,
                    truncated: false,
                }),
                readAfterTranscript: async () => ({
                    outcome: 'already_current',
                }),
            },
            resource,
        });
        const transcriptDemand = vi.fn(async (
            { demanded }: Readonly<{ demanded: boolean }>,
        ) => ({
            state: demanded ? 'observing' : 'idle',
        }));
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        const operation = createExternalSessionFollowHostOperation({
            machineId: 'machine-1',
            followLeaseManager,
            observationProjection: {
                reconcileTranscriptDemand: transcriptDemand,
            } as never,
        });
        const caller = new AbortController();
        const retirement = new AbortController();
        const listener = vi.fn(async () => undefined);
        const result = await operation.execute({
            pluginId: 'synthetic.non-bundled',
            contributionId: 'codex',
            occurrenceId: resource.occurrenceId,
            sessionId: 'linked-session-1',
            machineId: 'machine-1',
            ref,
            source,
            options: { signal: caller.signal },
            listener,
            retirementSignal: retirement.signal,
            isCurrent: () => !retirement.signal.aborted,
        });
        expect(result.status).toBe('following');

        caller.abort();
        retirement.abort();
        await vi.waitFor(() => expect(transcriptDemand).toHaveBeenLastCalledWith({
            resolved: observation,
            demanded: false,
        }));
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith({
            kind: 'terminated',
            reason: 'aborted',
            cursor: 'cursor-1',
            code: 'plugin_operation_aborted',
        });
    });

    it.each([
        {
            name: 'caller abort',
            expectedCode: 'plugin_operation_aborted',
            expectedReason: 'aborted',
            abort: (caller: AbortController, _retirement: AbortController) => {
                caller.abort();
            },
        },
        {
            name: 'generation retirement',
            expectedCode: 'plugin_generation_retired',
            expectedReason: 'retired',
            abort: (_caller: AbortController, retirement: AbortController) => {
                retirement.abort();
            },
        },
    ] as const)(
        'releases the late-scoped lease exactly once when %s arrives during follow acquisition',
        async ({ expectedCode, expectedReason, abort }) => {
            mocks.resolveOccurrenceBoundExternalSessionFollowSurface.mockResolvedValue({
                occurrenceId: resource.occurrenceId,
                providerOps: {
                    pageTranscript: async () => ({
                        items: [],
                        nextCursor: null,
                        tailCursor: 'cursor-1',
                        hasMore: false,
                        truncated: false,
                    }),
                    readAfterTranscript: async () => ({
                        outcome: 'already_current' as const,
                    }),
                },
                resource,
            });
            let beginAdmission!: () => void;
            const admissionBegan = new Promise<void>((resolve) => {
                beginAdmission = resolve;
            });
            let finishAdmission!: () => void;
            const admission = new Promise<void>((resolve) => {
                finishAdmission = resolve;
            });
            const transcriptDemand = vi.fn(async (
                { demanded }: Readonly<{ demanded: boolean }>,
            ) => {
                if (demanded) {
                    beginAdmission();
                    await admission;
                }
                return { state: demanded ? 'observing' : 'idle' };
            });
            const operation = createExternalSessionFollowHostOperation({
                machineId: 'machine-1',
                followLeaseManager: createExternalSessionFollowLeaseManager(),
                observationProjection: {
                    reconcileTranscriptDemand: transcriptDemand,
                } as never,
            });
            const caller = new AbortController();
            const retirement = new AbortController();
            const listener = vi.fn(async () => undefined);
            const pending = operation.execute({
                pluginId: 'synthetic.non-bundled',
                contributionId: 'codex',
                occurrenceId: resource.occurrenceId,
                sessionId: 'linked-session-1',
                machineId: 'machine-1',
                ref,
                source,
                options: { signal: caller.signal },
                listener,
                retirementSignal: retirement.signal,
                isCurrent: () => !retirement.signal.aborted,
            });

            await admissionBegan;
            abort(caller, retirement);
            await vi.waitFor(() => expect(listener).toHaveBeenCalledWith({
                kind: 'terminated',
                reason: expectedReason,
                cursor: null,
                code: expectedCode,
            }));
            finishAdmission();

            await expect(pending).resolves.toEqual({
                status: 'unavailable',
                code: expectedCode,
                retryable: false,
                data: expect.objectContaining({ code: expectedCode,
                    details: expect.objectContaining({ cause: expect.objectContaining({ phase: 'admission' }) }) }),
            });
            await vi.waitFor(() => expect(transcriptDemand).toHaveBeenCalledWith({
                resolved: observation,
                demanded: false,
            }));
            expect(transcriptDemand).toHaveBeenCalledTimes(2);
            expect(listener).toHaveBeenCalledTimes(1);
        },
    );
});
