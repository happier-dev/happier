import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook, standardCleanup } from '@/dev/testkit';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { ChatListProps } from '@/components/sessions/transcript/chatListTypes';
import type { Message } from '@happier-dev/session-core/messages';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

const spyState = vi.hoisted(() => ({
    metadataSignatureCalls: 0,
    buildV2ProjectionCalls: 0,
    registrationListeners: new Set<() => void>(),
    registrationRevision: 0,
    rawRecordSafeParseCalls: 0,
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        getSyncTuning: () => ({
            transcriptDerivedItemsCacheMaxSessions: 4,
            transcriptMaxTurnEntriesPerListItem: 24,
        }),
    },
}));

vi.mock('@/sync/domains/session/metadata/sessionMetadataStability', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/session/metadata/sessionMetadataStability')>();
    return {
        ...actual,
        buildSessionMetadataStabilitySignatureValue: (...args: Parameters<typeof actual.buildSessionMetadataStabilitySignatureValue>) => {
            spyState.metadataSignatureCalls += 1;
            return actual.buildSessionMetadataStabilitySignatureValue(...args);
        },
    };
});

vi.mock('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters')>();
    return {
        ...actual,
        buildV2PluginProjectionById: (...args: Parameters<typeof actual.buildV2PluginProjectionById>) => {
            spyState.buildV2ProjectionCalls += 1;
            return actual.buildV2PluginProjectionById(...args);
        },
    };
});

vi.mock('@/components/plugins/reactNative/clientExecutableContributions', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/plugins/reactNative/clientExecutableContributions')>();
    return {
        ...actual,
        usePluginUiClientExecutableRegistrationRevision: (_composition?: unknown, enabled = true) => {
            return React.useSyncExternalStore(
                enabled
                    ? (listener) => {
                        spyState.registrationListeners.add(listener);
                        return () => { spyState.registrationListeners.delete(listener); };
                    }
                    : () => () => {},
                () => (enabled ? spyState.registrationRevision : -1),
                () => (enabled ? spyState.registrationRevision : -1),
            );
        },
    };
});

vi.mock('@happier-dev/session-core/raw', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/session-core/raw')>();
    const wrappedSchema = {
        ...actual.RawRecordSchema,
        safeParse: (...args: Parameters<typeof actual.RawRecordSchema.safeParse>) => {
            spyState.rawRecordSafeParseCalls += 1;
            return actual.RawRecordSchema.safeParse(...args);
        },
    };
    return {
        ...actual,
        RawRecordSchema: wrappedSchema,
    };
});

vi.mock('@/components/sessions/transcript/source/useTranscriptWorkflowRuns', () => ({
    useTranscriptWorkflowRunCardsAvailable: () => false,
    useTranscriptWorkflowRunStarts: () => undefined,
}));

vi.mock('@/components/workflows/run/useContextManagedWorkflowRuns', () => ({
    useSessionManagedWorkflowRuns: () => ({ runs: [] }),
}));

vi.mock('@/components/sessions/transcript/items/useTranscriptRootMessages', () => {
    const emptyIds: readonly string[] = Object.freeze([]);
    const emptyById: Record<string, Message> = Object.freeze({});
    return {
        useTranscriptRootMessages: () => ({
            fork: null,
            forkAwareMessageDescriptors: null,
            forkedTranscriptEnabled: false,
            isLoaded: true,
            messageIdsOldestFirst: emptyIds,
            messagesById: emptyById,
        }),
    };
});

vi.mock('@/components/sessions/transcript/items/usePluginTranscriptActivities', () => {
    const emptyActivities: readonly never[] = Object.freeze([]);
    const emptyDismissed = new Set<string>();
    const noopDismiss = () => {};
    return {
        usePluginTranscriptActivities: () => ({
            activities: emptyActivities,
            dismissedActivityIds: emptyDismissed,
            onDismissActivity: noopDismiss,
        }),
    };
});

vi.mock('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness', () => ({
    usePluginUiProjectionCurrentness: () => ({
        accountLifetime: null,
        interactionEnabled: false,
        machineId: 'machine-1',
        platform: 'web',
        pluginUiProjection: null,
        serverId: 'server-1',
    }),
}));

vi.mock('@/components/plugins/projection/useScopedPluginUiProjection', () => {
    const projection = Object.freeze({
        generation: 1,
        installedPackagesById: Object.freeze({}),
        actionsById: Object.freeze({}),
        resourcesById: Object.freeze({}),
        translationsByPluginId: Object.freeze({}),
    });
    return {
        useScopedPluginUiProjection: () => ({
            accountLifetime: null,
            interactionEnabled: true,
            machineId: 'machine-1',
            platform: 'web',
            pluginUiProjection: projection,
            serverId: 'server-1',
        }),
    };
});

vi.mock('@/agents/backendCatalog/useDaemonProjectionPluginSlices', () => {
    const emptySlices: readonly never[] = Object.freeze([]);
    return {
        useDaemonProjectionPluginSlices: () => emptySlices,
    };
});

vi.mock('@/components/appShell/plugins/mountedClientActionDemand', () => ({
    useMountedClientActionDemand: () => {},
}));

vi.mock('@/components/sessions/transcript/source/SessionTranscriptSourceContext', () => {
    const interaction = Object.freeze({ canSendMessages: true, canApprovePermissions: true });
    const authorship = Object.freeze({ viewerScope: null });
    const emptyMessages = Object.freeze({});
    const historyState = Object.freeze({
        hasMoreOlder: false,
        isLoadingOlder: false,
        isLoadingNewer: false,
    });
    const history = Object.freeze({
        useState: () => historyState,
    });
    const pendingRequests = Object.freeze({ permissionRequests: [], userActionRequests: [] });
    const source = Object.freeze({
        kind: 'app',
        serverId: 'server-1',
        sessionId: 'session-w29g-1',
        useInteraction: () => interaction,
        usePendingRequests: () => pendingRequests,
        useAuthorship: () => authorship,
        useForkSupportSource: () => null,
        useWorkspacePath: () => '/workspace/repo',
        useMessagesById: () => emptyMessages,
        useReducerState: () => null,
        history,
    });
    return {
        useSessionTranscriptSource: () => source,
    };
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    const emptyPending = Object.freeze({ messages: [], discarded: [], isLoaded: true });
    const refTarget = Object.freeze({ deleted: false, metadata: null });
    return createStorageModuleMock({
        importOriginal,
        overrides: {
            useSessionPendingMessages: () => emptyPending,
            useSessionReferenceTarget: () => refTarget,
        },
    });
});

vi.mock('@/sync/store/hooks', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
    const activeScope = Object.freeze({ serverId: 'server-1', accountId: 'account-1' });
    return {
        ...actual,
        useActiveServerAccountScope: () => activeScope,
        useServerScopedMachine: () => null,
    };
});

vi.mock('@/sync/domains/machines/reachability/useMachinePresenceSummary', async (importOriginal) => {
    const presence = Object.freeze({ reachability: 'unknown' as const });
    return {
        ...await importOriginal<typeof import('@/sync/domains/machines/reachability/useMachinePresenceSummary')>(),
        useMachinePresenceSummary: () => presence,
    };
});

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession', () => ({
    usePreferredServerIdForSession: () => 'server-1',
}));

const { useChatListRootState } = await import('./useChatListRootState');
const { runSessionMessagesPagePipeline } = await import('@/sync/engine/sessions/sessionMessagesPagePipeline');

describe('Heavy transcript mount & message page pipeline cost contracts (W29-G)', () => {
    beforeEach(() => {
        spyState.metadataSignatureCalls = 0;
        spyState.buildV2ProjectionCalls = 0;
        spyState.registrationListeners.clear();
        spyState.registrationRevision = 0;
        spyState.rawRecordSafeParseCalls = 0;
    });

    afterEach(() => {
        standardCleanup();
    });

    it('deduplicates owned metadata signature, defers pluginProjectionById until action resolve, and skips registration-revision re-renders when no plugin activities exist', async () => {
        const session = {
            id: 'session-w29g-1',
            serverId: 'server-1',
            active: true,
            thinking: false,
            access: { role: 'owner', capabilities: {} },
            metadata: {
                machineId: 'machine-1',
                path: '/workspace/repo',
            },
        } as unknown as Session;

        const props: ChatListProps = {
            session,
            sessionSurfaceKey: 'surface-1',
            approvalRequests: [],
        };

        let renderCount = 0;
        const hook = await renderHook(() => {
            renderCount += 1;
            return useChatListRootState(props);
        });

        const rendersAfterMount = renderCount;
        // 1. Owned session has ownerMetadata === props.session.metadata: must compute stability signature ONCE, not twice.
        expect(spyState.metadataSignatureCalls).toBe(1);
        // 2. No message action menu opened and no transcript activities: must NOT eagerly build V2 plugin projection map on mount.
        expect(spyState.buildV2ProjectionCalls).toBe(0);

        // 3. Unrelated client-executable registration commits must NOT re-render the transcript root when no activities exist.
        await act(async () => {
            spyState.registrationRevision += 1;
            for (const listener of spyState.registrationListeners) listener();
        });
        expect(renderCount).toBe(rendersAfterMount);

        // 4. Correctness control: invoking pluginMessageActionHost.resolveCurrent lazily builds the snapshot and preserves session identity.
        const host = hook.getCurrent().pluginMessageActionHost;
        expect(host).not.toBeNull();
        const resolved = host!.resolveCurrent({
            v: 1,
            sessionId: session.id,
            messageId: 'msg-1',
            observedRevision: 'revision-1',
        });
        expect(resolved).not.toBeNull();
        expect(resolved!.host.sessionId).toBe(session.id);
        expect(spyState.buildV2ProjectionCalls).toBe(1);

        // Subsequent resolves against the same snapshot reuse the memoized projection.
        const resolvedAgain = host!.resolveCurrent({
            v: 1,
            sessionId: session.id,
            messageId: 'msg-2',
            observedRevision: 'revision-1',
        });
        expect(resolvedAgain!.pluginProjectionById).toBe(resolved!.pluginProjectionById);
        expect(spyState.buildV2ProjectionCalls).toBe(1);

        await hook.unmount();
    });

    it('parses each plain-mode message RawRecordSchema once (not twice) across a 50-message page pipeline run', async () => {
        const messageCount = 50;
        const messages: SessionMessageV1[] = Array.from({ length: messageCount }, (_, index) => ({
            id: `msg-${index + 1}`,
            seq: index + 1,
            localId: `local-${index + 1}`,
            createdAt: 1_700_000_000_000 + index,
            updatedAt: 1_700_000_000_000 + index,
            content: {
                t: 'plain',
                v: {
                    role: 'user',
                    content: { type: 'text', text: `Message ${index + 1}` },
                },
            },
        })) as unknown as SessionMessageV1[];

        const applied: unknown[] = [];
        const received = new Map<string, Map<string, number>>();
        const result = await runSessionMessagesPagePipeline({
            sessionId: 'session-plain-1',
            purpose: 'initial',
            page: {
                direction: 'initial',
                requestPath: '/v1/sessions/session-plain-1/messages',
                scope: 'main',
            },
            prefetchedPage: {
                messages,
                hasMore: false,
                nextBeforeSeq: null,
            },
            lifecyclePolicy: 'suppress',
            sessionEncryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async () => new Response('{}', { status: 200 }),
            sessionReceivedMessages: received,
            applyMessages: (_sessionId, normalized) => { applied.push(...normalized); },
            log: { log: () => {} },
        });

        expect(result.applied).toBe(messageCount);
        expect(applied).toHaveLength(messageCount);
        expect(result.appliedMessageIds).toHaveLength(messageCount);
        expect(result.appliedSeqs).toHaveLength(messageCount);
        // Plain mode already validated each row via readStoredSessionMessage -> RawRecordSchema.safeParse;
        // the pipeline must NOT re-parse every row a second time!
        expect(spyState.rawRecordSafeParseCalls).toBe(messageCount);
    });
});
