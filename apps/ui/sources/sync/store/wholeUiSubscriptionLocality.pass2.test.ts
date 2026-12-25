import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { getActiveServerSnapshot, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { useSessionManagedWakePresentation } from '@/components/sessions/pending/useSessionManagedWakePresentation';
import { useSessionPendingActivationPresentation } from '@/components/sessions/pending/useSessionPendingActivationPresentation';
import { useSessionRecapState } from '@/components/sessions/companion/summary/useSessionRecap';
import { useNewSessionBackgroundLaunchStatus } from '@/components/sessions/new/components/useNewSessionBackgroundLaunchStatus';
import { useWorkflowReferenceTitleRead } from '@/components/workflows/presentation/workflowReferenceOptions';
import { useDestinationInstanceTitleSources } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { DiscussionCheckInBanner } from '@/components/discussions/DiscussionCheckInBanner';
import { DiscussionProposalDocRead } from '@/components/discussions/DiscussionProposalDocRead';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/components/sessions/pending/useManagedPendingWakeObservation', () => ({
    useManagedPendingWakeObservation: () => ({ kind: 'idle' as const, machine: null }),
}));

vi.mock('@/components/sessions/new/modules/newSessionBackgroundLaunches', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/sessions/new/modules/newSessionBackgroundLaunches')>(),
    newSessionBackgroundLaunches: { dismiss: vi.fn() },
    useNewSessionBackgroundLaunches: () => ({
        starting: 0,
        latest: { kind: 'started' as const, href: '/session/sess-target' },
    }),
}));

describe('whole-UI keyed storage subscription locality pass 2 cost contracts', () => {
    it('keeps pass-2 keyed session/pending/message/artifact/workflowRun selectors at 0 evaluations across 20 unrelated store writes', async () => {
        const previousState = storage.getState();
        const previousServerId = getActiveServerSnapshot().serverId;
        const home = await upsertAndActivateServer({ serverUrl: 'https://locality-pass2.test' });
        const serverId = home.id;
        const scope = { serverId, accountId: 'acct-p2' } as const;
        const targetRunId = 'run-target';
        const targetRunKey = workflowRunStoreKey(targetRunId, scope);

        let sessionSelectorReads = 0;
        let pendingSelectorReads = 0;
        let messageSelectorReads = 0;
        let artifactSelectorReads = 0;
        let workflowRunSelectorReads = 0;

        const targetSessionBase = {
            id: 'sess-target',
            serverId,
            active: true,
            activeAt: 1000,
            archivedAt: null,
            resumingAt: 1234,
            pendingBlockedCount: 0,
            pendingActivationAuthorization: { requestId: 'req-1', machineId: 'm-1', expiresAt: 9_999_999_999_999 },
            pendingActivationFailureDetails: null,
            lastRuntimeIssue: null,
            metadata: { path: '/repo', host: 'HostA', machineId: 'm-1' },
            access: { capabilities: { editSessionRecords: true } },
        } as any;
        const targetSession = new Proxy(targetSessionBase, {
            get(target, prop, receiver) {
                if (prop === 'resumingAt' || prop === 'pendingBlockedCount' || prop === 'encryptionMode') {
                    sessionSelectorReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const targetPendingBase = {
            messages: [] as any[],
            isLoaded: true,
        } as any;
        const targetPending = new Proxy(targetPendingBase, {
            get(target, prop, receiver) {
                if (prop === 'messages') {
                    pendingSelectorReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const targetMessagesBase = {
            messages: [],
            messagesById: {},
            messagesMap: {},
            isLoaded: true,
            latestWorkerUpdates: { latestMessage: null, session: {} },
        } as any;
        const targetMessages = new Proxy(targetMessagesBase, {
            get(target, prop, receiver) {
                if (prop === 'latestWorkerUpdates' || prop === 'isLoaded') {
                    messageSelectorReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const targetArtifactBase = {
            id: 'art-target',
            isDecrypted: true,
            title: 'Workflow Target',
            ownerAccountId: 'acct-p2',
            access: { level: 'owner' },
            headerVersion: 1,
            bodyVersion: 2,
            seq: 3,
            rawHeader: { v: 1, kind: 'workflow-definition.v1', title: 'Workflow Target' },
        } as any;
        const targetArtifact = new Proxy(targetArtifactBase, {
            get(target, prop, receiver) {
                if (prop === 'headerVersion' || prop === 'isDecrypted') {
                    artifactSelectorReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const rawWorkflowRuns: Record<string, any> = {
            [targetRunKey]: { runId: targetRunId, status: 'running' },
        };
        const workflowRunsByIdProxy = new Proxy(
            rawWorkflowRuns,
            {
                get(target, prop, receiver) {
                    if (prop === targetRunKey) {
                        workflowRunSelectorReads += 1;
                    }
                    return Reflect.get(target, prop, receiver);
                },
            },
        );

        const accountLifetime = {
            scope,
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        } as any;
        const address = { serverId, sessionId: 'sess-target' } as const;
        const participantIds = ['sess-target'] as const;
        const workflowRefs = ['art-target'] as const;
        const emptyPending: readonly any[] = [];
        const launchActions = { openSession: vi.fn(), openDraft: vi.fn() };
        const docClient = {
            scope,
            readDoc: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
        } as any;
        const onDocRead = vi.fn();
        const destinationCatalog: readonly any[] = [];
        const destinationEntries = [
            {
                key: 'run:target',
                ref: { kind: 'workflowRun', params: { runId: targetRunId, serverId } },
                fallbackTitle: 'Run',
                instanceKey: 'run:target',
            },
        ] as any;

        let latestPendingActivation: ReturnType<typeof useSessionPendingActivationPresentation> | undefined;
        function LocalityProbe() {
            useSessionManagedWakePresentation({
                session: targetSessionBase,
                accountLifetime,
                machineReachable: true,
                pendingMessages: emptyPending,
                pendingLoaded: true,
            });
            latestPendingActivation = useSessionPendingActivationPresentation({
                sessionId: 'sess-target',
                session: targetSessionBase,
                ownerMetadata: targetSessionBase.metadata,
                machineReachable: true,
                canWrite: true,
                canStart: true,
                pendingMessages: emptyPending,
                managedWakeProjection: null,
            });
            useSessionRecapState(address, false);
            useNewSessionBackgroundLaunchStatus(launchActions);
            useWorkflowReferenceTitleRead(workflowRefs, true, accountLifetime);
            useDestinationInstanceTitleSources(destinationCatalog, destinationEntries);
            return React.createElement(
                React.Fragment,
                null,
                React.createElement(DiscussionCheckInBanner, {
                    serverId,
                    participantSessionIds: participantIds,
                }),
                React.createElement(DiscussionProposalDocRead, {
                    artifactId: 'art-target',
                    client: docClient,
                    accountLifetime,
                    onRead: onDocRead,
                }),
            );
        }

        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            storage.setState({
                profileScope: scope,
                settingsScope: scope,
                sessions: { 'sess-target': targetSession },
                sessionPending: { 'sess-target': targetPending },
                sessionMessages: { 'sess-target': targetMessages },
                artifacts: { 'art-target': targetArtifact },
                workflowRunsById: workflowRunsByIdProxy,
            });

            screen = await renderScreen(React.createElement(LocalityProbe));

            expect(latestPendingActivation?.resumingAt).toBe(1234);
            expect(sessionSelectorReads).toBeGreaterThan(0);
            expect(pendingSelectorReads).toBeGreaterThan(0);
            expect(messageSelectorReads).toBeGreaterThan(0);
            expect(artifactSelectorReads).toBeGreaterThan(0);
            expect(workflowRunSelectorReads).toBeGreaterThan(0);

            // Reset counters after initial mount.
            sessionSelectorReads = 0;
            pendingSelectorReads = 0;
            messageSelectorReads = 0;
            artifactSelectorReads = 0;
            workflowRunSelectorReads = 0;

            // Perform 20 unrelated writes to OTHER sessions, pending queues, messages, artifacts, and workflow runs.
            await act(async () => {
                for (let i = 0; i < 20; i += 1) {
                    const prev = storage.getState();
                    const otherRunKey = workflowRunStoreKey(`other-run-${i}`, scope);
                    rawWorkflowRuns[otherRunKey] = { runId: `other-run-${i}`, status: 'running' };
                    const nextWorkflowRuns = markChangedStorageKeys(
                        new Proxy(
                            { ...rawWorkflowRuns },
                            {
                                get(target, prop, receiver) {
                                    if (prop === targetRunKey) workflowRunSelectorReads += 1;
                                    return Reflect.get(target, prop, receiver);
                                },
                            },
                        ),
                        prev.workflowRunsById,
                        [otherRunKey],
                    );
                    storage.setState({
                        sessions: { ...prev.sessions, [`other-session-${i}`]: { id: `other-session-${i}` } as any },
                        sessionPending: { ...prev.sessionPending, [`other-session-${i}`]: { messages: [], isLoaded: true } as any },
                        sessionMessages: { ...prev.sessionMessages, [`other-session-${i}`]: { messages: [], messagesById: {}, messagesMap: {}, isLoaded: true } as any },
                        artifacts: { ...prev.artifacts, [`other-art-${i}`]: { id: `other-art-${i}`, title: `Other ${i}` } as any },
                        workflowRunsById: nextWorkflowRuns,
                    });
                }
            });

            expect({
                sessionSelectorReads,
                pendingSelectorReads,
                messageSelectorReads,
                artifactSelectorReads,
                workflowRunSelectorReads,
            }).toEqual({
                sessionSelectorReads: 0,
                pendingSelectorReads: 0,
                messageSelectorReads: 0,
                artifactSelectorReads: 0,
                workflowRunSelectorReads: 0,
            });

            // Real targeted write must still propagate immediately.
            await act(async () => {
                const prev = storage.getState();
                storage.setState({
                    sessions: {
                        ...prev.sessions,
                        'sess-target': { ...targetSessionBase, resumingAt: 5678 },
                    },
                });
            });
            expect(latestPendingActivation?.resumingAt).toBe(5678);
        } finally {
            await screen?.unmount();
            if (previousServerId) await setActiveServerId(previousServerId);
            await removeServerProfile(home.id);
            storage.setState(previousState, true);
        }
    });
});
