import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { deploymentNoticeIndexedKindV1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createServiceHealthNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { profileDefaults, profileParse } from '@/sync/domains/profiles/profile';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { projectArtifactInventoryIndex } from '@/sync/store/domains/artifactInventoryIndex';
import { projectAuthoringMemory } from '@/sync/store/domains/authoringMemory';
import { SavedReviewCommentNotes } from '@/components/ui/code/reviewComments/savedReviewComments';
import { useWorkflowEditorAccountMemory } from '@/components/workflows/screens/useWorkflowEditorAccountMemory';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useDeploymentNoticeHeaders } from '@/hooks/inbox/useDeploymentNoticeHeaders';
import { useOpenManagedMachineStartApprovalId } from '@/hooks/inbox/useOpenManagedMachineStartApprovalId';
import { useFriendsIdentityReadiness } from '@/hooks/server/useFriendsIdentityReadiness';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/sync/sync', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/sync')>();
    return {
        ...original,
        retainArtifactBodies: () => () => {},
        sync: {
            ...original.sync,
            acquireAccountInventories: () => () => {},
            observeArtifactInventory: () => () => {},
            requestArtifactInventoryRead: () => {},
            hydrateSessionApprovalArtifacts: async () => {},
        },
    };
});

const initialStorageState = storage.getInitialState();
const createdServerIds: string[] = [];
const originalServerId = getActiveServerSnapshot().serverId;

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    storage.setState(initialStorageState, true);
    for (const id of createdServerIds.splice(0)) {
        try {
            removeServerProfile(id);
        } catch {
            // ignore already-removed server profile
        }
    }
    if (originalServerId) {
        try {
            await setActiveServerId(originalServerId);
        } catch {
            // ignore if original server is no longer present
        }
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function createTrackedMap<T extends Record<string, unknown>>(
    entries: T,
    watchedKey: string,
    onRead: () => void,
): T {
    return new Proxy(entries, {
        get(target, prop, receiver) {
            if (prop === watchedKey) {
                onRead();
            }
            return Reflect.get(target, prop, receiver);
        },
    });
}

function createManagedPowerApprovalArtifact(params: Readonly<{
    id: string;
    serverId: string;
    accountId: string;
    homeId: string;
    managedId: string;
    status?: 'open' | 'rejected';
    version?: number;
}>): Extract<DecryptedArtifact, { isDecrypted: true }> {
    const version = params.version ?? 1;
    const status = params.status ?? 'open';
    const request = ApprovalRequestV2Schema.parse({
        v: 2,
        status,
        createdAtMs: 100,
        updatedAtMs: 100 + version,
        createdBy: { surface: 'agent' },
        requestedSurface: 'agent',
        executionOriginV1: {
            v: 1,
            authority: 'account_automation',
            surface: 'agent',
            caller: { kind: 'host' },
            serverId: params.serverId,
            accountId: params.accountId,
            actionId: MANAGED_POWER_SET_ACTION_ID_V1,
            requestId: params.id,
        },
        actionId: MANAGED_POWER_SET_ACTION_ID_V1,
        actionArgs: {
            homeId: params.homeId,
            managedId: params.managedId,
            intent: 'start',
            when: 'now',
            expectedRevision: 1,
        },
        ...(status === 'rejected' ? { decision: { kind: 'reject', decidedAtMs: 100 + version } } : {}),
        summary: 'Set Machine power',
    });
    const header = buildApprovalRequestArtifactHeaderV1(request);
    return {
        id: params.id,
        header,
        rawHeader: header,
        title: header.title,
        body: JSON.stringify(request),
        isDecrypted: true,
        headerVersion: version,
        bodyVersion: version,
        seq: version,
        updatedAt: 100 + version,
        createdAt: 100,
        ownerAccountId: params.accountId,
        access: 'owner',
        publicAudience: 'none',
        sourceServerId: params.serverId,
    };
}

function createPlainUnrelatedArtifact(params: Readonly<{
    id: string;
    serverId: string;
    accountId: string;
    title: string;
    version: number;
}>): Extract<DecryptedArtifact, { isDecrypted: true }> {
    const header = { title: params.title };
    return {
        id: params.id,
        header,
        rawHeader: header,
        title: params.title,
        body: `body-${params.version}`,
        isDecrypted: true,
        headerVersion: params.version,
        bodyVersion: params.version,
        seq: params.version,
        updatedAt: 200 + params.version,
        createdAt: 200,
        ownerAccountId: params.accountId,
        access: 'owner',
        publicAudience: 'none',
        sourceServerId: params.serverId,
    };
}

function createDeploymentNoticeArtifact(params: Readonly<{
    id: string;
    serverId: string;
    accountId: string;
    environmentId: string;
    title?: string;
    healthPhase?: 'open' | 'recovered';
    version?: number;
}>): Extract<DecryptedArtifact, { isDecrypted: true }> {
    const version = params.version ?? 1;
    const healthPhase = params.healthPhase ?? 'open';
    const service = {
        kind: 'deployment',
        machineId: 'machine-1',
        environmentId: params.environmentId,
        environmentInstanceId: 'instance-1',
        composeService: 'web',
        serviceId: 'instance-1/web',
    } as const;
    return createServiceHealthNoticeArtifactFixture(params.serverId, {
        id: params.id,
        ownerAccountId: params.accountId,
        sourceServerId: params.serverId,
        kindHint: deploymentNoticeIndexedKindV1(params.environmentId),
        headerVersion: version,
        bodyVersion: version,
        seq: version,
        updatedAt: 100 + version,
        createdAt: 100,
        header: {
            title: params.title ?? 'Deployment notice initial',
            source: { kind: 'host', topic: 'service_health', subject: service },
            page: {
                kind: 'host',
                page: 'machine_service',
                machine: { serverId: params.serverId, machineId: service.machineId },
                service,
                environment: {
                    serverId: params.serverId,
                    projectSourceId: 'project-1',
                    environmentId: params.environmentId,
                },
            },
            healthPhase,
            type: healthPhase === 'open' ? 'blocked' : 'update',
        },
    });
}

function createTriggerSetFixture(id: string, title: string): WorkflowTriggerSetV1 {
    return {
        automationId: id,
        name: title,
        enabled: true,
        revision: 1,
        health: 'available',
        triggers: [
            {
                id: `${id}-trigger-1`,
                kind: 'schedule',
                enabled: true,
                schedule: { kind: 'interval', everyMs: 60_000 },
            },
        ],
    } as unknown as WorkflowTriggerSetV1;
}

describe('unscoped useStorage & useProfile sweep wave 3 cost contracts', () => {
    it('scopes useFriendsIdentityReadiness to profile.username and profile.linkedProviders', async () => {
        const server = await upsertAndActivateServer({ serverUrl: 'https://wave3-friends.example.test', scope: 'device' });
        createdServerIds.push(server.id);
        primeServerFeaturesSnapshot({
            serverId: server.id,
            snapshot: {
                status: 'ready',
                features: createRootLayoutFeaturesResponse({
                    features: {
                        social: {
                            friends: {
                                enabled: true,
                            },
                        },
                    },
                    capabilities: {
                        social: {
                            friends: {
                                allowUsername: true,
                                requiredIdentityProviderId: null,
                            },
                        },
                    },
                }),
            },
        });

        const baseProfile = profileParse({ ...profileDefaults, id: 'acct-1', username: 'alice', linkedProviders: [] });
        storage.setState({ profile: baseProfile });

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useFriendsIdentityReadiness();
        });
        expect(hook.getCurrent().isReady).toBe(true);

        renders = 0;
        let usernameReads = 0;
        let rawProfile = baseProfile;
        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                const prev = storage.getState().profile;
                const nextRaw = { ...rawProfile, timestamp: rawProfile.timestamp + 1_000, firstName: `Tick-${i}` };
                rawProfile = nextRaw;
                const next = createTrackedMap(
                    nextRaw,
                    'username',
                    () => {
                        usernameReads += 1;
                    },
                );
                markChangedStorageKeys(next, prev, ['timestamp', 'firstName']);
                storage.setState({ profile: next });
            });
        }
        expect(usernameReads).toBe(0);
        expect(renders).toBe(0);

        await act(async () => {
            const prev = storage.getState().profile;
            const next = { ...rawProfile, username: null };
            markChangedStorageKeys(next, prev, ['username']);
            storage.setState({ profile: next });
        });
        expect(hook.getCurrent().isReady).toBe(false);
        expect(hook.getCurrent().reason).toBe('needsUsername');
        await hook.unmount();
    });

    it('scopes useWorkflowEditorAccountMemory to authoringMemory sub-keys', async () => {
        const baseMemory = projectAuthoringMemory({
            recentMachinePaths: [{ machineId: 'm1', path: '/repo' }],
            lastUsedProfile: 'profile-a',
            lastEngineSelectionsByScopeV1: {},
            workflowProjectTargetsByDefinitionId: {},
        });
        storage.setState({ authoringMemory: baseMemory });

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useWorkflowEditorAccountMemory(undefined, { workspaceRefs: false });
        });
        expect(hook.getCurrent().recentMachinePaths).toEqual([{ machineId: 'm1', path: '/repo' }]);

        renders = 0;
        let recentReads = 0;
        let rawMemory = baseMemory;
        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                const prev = storage.getState().authoringMemory;
                const nextRaw = { ...rawMemory, lastUsedProfile: `profile-${i}` };
                rawMemory = nextRaw;
                const next = createTrackedMap(
                    nextRaw,
                    'recentMachinePaths',
                    () => {
                        recentReads += 1;
                    },
                );
                markChangedStorageKeys(next, prev, ['lastUsedProfile']);
                storage.setState({ authoringMemory: next });
            });
        }
        expect(recentReads).toBe(0);
        expect(renders).toBe(0);

        const updatedPaths = [{ machineId: 'm2', path: '/repo-2' }];
        await act(async () => {
            const prev = storage.getState().authoringMemory;
            const next = { ...rawMemory, recentMachinePaths: updatedPaths };
            markChangedStorageKeys(next, prev, ['recentMachinePaths']);
            storage.setState({ authoringMemory: next });
        });
        expect(hook.getCurrent().recentMachinePaths).toEqual(updatedPaths);
        await hook.unmount();
    });

    it('isolates useOpenManagedMachineStartApprovalId from unrelated artifact mutations', async () => {
        const scope = { serverId: 'home-w3-mm', accountId: 'acct-w3-mm' };
        const machine = { homeId: 'managed-home', managedId: 'mm-target' };
        const ownId = '11111111-1111-4111-8111-999999999901';
        const unrelatedId = '11111111-1111-4111-8111-999999999999';
        const ownArtifact = createManagedPowerApprovalArtifact({
            id: ownId,
            serverId: scope.serverId,
            accountId: scope.accountId,
            homeId: machine.homeId,
            managedId: machine.managedId,
        });
        const unrelatedArtifact = createPlainUnrelatedArtifact({
            id: unrelatedId,
            serverId: scope.serverId,
            accountId: scope.accountId,
            title: 'Unrelated 0',
            version: 1,
        });
        const initialArtifacts: Record<string, DecryptedArtifact> = {
            [ownId]: ownArtifact,
            [unrelatedId]: unrelatedArtifact,
        };
        const initialIndex = projectArtifactInventoryIndex(new Map(), {}, initialArtifacts, Object.keys(initialArtifacts));
        storage.setState({
            profileScope: scope,
            settingsScope: scope,
            artifacts: initialArtifacts,
            artifactInventoryIndex: initialIndex,
        });

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useOpenManagedMachineStartApprovalId(machine);
        });
        expect(hook.getCurrent()).toBe(ownId);

        renders = 0;
        let ownArtifactReads = 0;
        let rawArtifacts = initialArtifacts;
        for (let i = 2; i <= 6; i += 1) {
            await act(async () => {
                const prev = storage.getState().artifacts;
                const nextUnrelated = createPlainUnrelatedArtifact({
                    id: unrelatedId,
                    serverId: scope.serverId,
                    accountId: scope.accountId,
                    title: `Unrelated ${i}`,
                    version: i,
                });
                const nextRaw: Record<string, DecryptedArtifact> = { ...rawArtifacts, [unrelatedId]: nextUnrelated };
                rawArtifacts = nextRaw;
                const next = createTrackedMap(
                    nextRaw,
                    ownId,
                    () => {
                        ownArtifactReads += 1;
                    },
                );
                markChangedStorageKeys(next, prev, [unrelatedId]);
                storage.setState({ artifacts: next });
            });
        }
        expect(ownArtifactReads).toBe(0);
        expect(renders).toBe(0);

        const rejected = createManagedPowerApprovalArtifact({
            id: ownId,
            serverId: scope.serverId,
            accountId: scope.accountId,
            homeId: machine.homeId,
            managedId: machine.managedId,
            status: 'rejected',
            version: 2,
        });
        await act(async () => {
            const prev = storage.getState().artifacts;
            const next: Record<string, DecryptedArtifact> = { ...rawArtifacts, [ownId]: rejected };
            markChangedStorageKeys(next, prev, [ownId]);
            const nextIndex = projectArtifactInventoryIndex(storage.getState().artifactInventoryIndex, rawArtifacts, next, [ownId]);
            storage.setState({ artifacts: next, artifactInventoryIndex: nextIndex });
        });
        expect(hook.getCurrent()).toBeNull();
        await hook.unmount();
    });

    it('isolates useDeploymentNoticeHeaders from unrelated artifact mutations', async () => {
        const scope = { serverId: 'home-w3-dep', accountId: 'acct-w3-dep' };
        const noticeId = '22222222-2222-4222-8222-999999999901';
        const unrelatedId = '22222222-2222-4222-8222-999999999999';
        const noticeArtifact = createDeploymentNoticeArtifact({
            id: noticeId,
            serverId: scope.serverId,
            accountId: scope.accountId,
            environmentId: 'env-1',
        });
        const unrelatedArtifact = createPlainUnrelatedArtifact({
            id: unrelatedId,
            serverId: scope.serverId,
            accountId: scope.accountId,
            title: 'Unrelated 0',
            version: 1,
        });
        const initialArtifacts: Record<string, DecryptedArtifact> = {
            [noticeId]: noticeArtifact,
            [unrelatedId]: unrelatedArtifact,
        };
        const initialIndex = projectArtifactInventoryIndex(new Map(), {}, initialArtifacts, Object.keys(initialArtifacts));
        storage.setState({
            profileScope: scope,
            settingsScope: scope,
            artifacts: initialArtifacts,
            artifactInventoryIndex: initialIndex,
        });

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useDeploymentNoticeHeaders(scope, 'env-1', true);
        });
        expect(hook.getCurrent().items).toHaveLength(1);
        expect(hook.getCurrent().items[0]?.artifact.id).toBe(noticeId);
        expect(hook.getCurrent().items[0]?.header.title).toBe('Deployment notice initial');
        expect(hook.getCurrent().items[0]?.header.healthPhase).toBe('open');

        renders = 0;
        let noticeReads = 0;
        let rawArtifacts = initialArtifacts;
        for (let i = 2; i <= 6; i += 1) {
            await act(async () => {
                const prev = storage.getState().artifacts;
                const nextUnrelated = createPlainUnrelatedArtifact({
                    id: unrelatedId,
                    serverId: scope.serverId,
                    accountId: scope.accountId,
                    title: `Unrelated ${i}`,
                    version: i,
                });
                const nextRaw: Record<string, DecryptedArtifact> = { ...rawArtifacts, [unrelatedId]: nextUnrelated };
                rawArtifacts = nextRaw;
                const next = createTrackedMap(
                    nextRaw,
                    noticeId,
                    () => {
                        noticeReads += 1;
                    },
                );
                markChangedStorageKeys(next, prev, [unrelatedId]);
                storage.setState({ artifacts: next });
            });
        }
        expect(noticeReads).toBe(0);
        expect(renders).toBe(0);

        const updatedNotice = createDeploymentNoticeArtifact({
            id: noticeId,
            serverId: scope.serverId,
            accountId: scope.accountId,
            environmentId: 'env-1',
            title: 'Deployment notice recovered',
            healthPhase: 'recovered',
            version: 2,
        });
        await act(async () => {
            const prev = storage.getState().artifacts;
            const next: Record<string, DecryptedArtifact> = { ...rawArtifacts, [noticeId]: updatedNotice };
            markChangedStorageKeys(next, prev, [noticeId]);
            const nextIndex = projectArtifactInventoryIndex(storage.getState().artifactInventoryIndex, rawArtifacts, next, [noticeId]);
            storage.setState({ artifacts: next, artifactInventoryIndex: nextIndex });
        });
        expect(hook.getCurrent().items).toHaveLength(1);
        expect(hook.getCurrent().items[0]?.artifact.id).toBe(noticeId);
        expect(hook.getCurrent().items[0]?.header.title).toBe('Deployment notice recovered');
        expect(hook.getCurrent().items[0]?.header.healthPhase).toBe('recovered');
        await hook.unmount();
    });

    it('scopes useWorkflowTriggerSets to its query key and member trigger set IDs', async () => {
        const ownSet = createTriggerSetFixture('set-own', 'Own trigger set');
        const otherSet = createTriggerSetFixture('set-other', 'Other trigger set');
        storage.setState({
            workflowTriggerSetIdsByQuery: {
                account_inline: ['set-own'],
                'session:unrelated': ['set-other'],
            },
            workflowTriggerSetsById: {
                'set-own': ownSet,
                'set-other': otherSet,
            },
        });

        const request = { scope: 'account_inline' as const };
        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useWorkflowTriggerSets(request, undefined, { demanded: false });
        });
        expect(hook.getCurrent().sets.map(set => set.automationId)).toEqual(['set-own']);

        renders = 0;
        let ownSetReads = 0;
        let rawTriggerSetsById: Record<string, WorkflowTriggerSetV1> = {
            'set-own': ownSet,
            'set-other': otherSet,
        };
        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                const prevById = storage.getState().workflowTriggerSetsById;
                const nextRaw: Record<string, WorkflowTriggerSetV1> = {
                    ...rawTriggerSetsById,
                    'set-other': createTriggerSetFixture('set-other', `Other ${i}`),
                };
                rawTriggerSetsById = nextRaw;
                const nextById = createTrackedMap(
                    nextRaw,
                    'set-own',
                    () => {
                        ownSetReads += 1;
                    },
                );
                markChangedStorageKeys(nextById, prevById, ['set-other']);
                storage.setState({ workflowTriggerSetsById: nextById });
            });
        }
        expect(ownSetReads).toBe(0);
        expect(renders).toBe(0);

        const updatedOwn = createTriggerSetFixture('set-own', 'Own updated');
        await act(async () => {
            const prevById = storage.getState().workflowTriggerSetsById;
            const nextById: Record<string, WorkflowTriggerSetV1> = { ...rawTriggerSetsById, 'set-own': updatedOwn };
            markChangedStorageKeys(nextById, prevById, ['set-own']);
            storage.setState({ workflowTriggerSetsById: nextById });
        });
        expect(hook.getCurrent().sets[0]?.name).toBe('Own updated');
        await hook.unmount();
    });

    it('keeps SavedReviewCommentNotes idle on unrelated profile mutations and unsubscribed for non-user comments', async () => {
        const baseProfile = profileParse({ ...profileDefaults, id: 'viewer-1', name: 'Viewer' });
        storage.setState({ profile: baseProfile });

        const pluginComment = buildReviewCommentFixture({
            id: 'comment-plugin',
            author: { kind: 'plugin', pluginId: 'review-coderabbit' },
            flags: { redacted: true },
        });
        const userComment = buildReviewCommentFixture({
            id: 'comment-user',
            author: { kind: 'user', userId: 'viewer-1' },
            flags: { redacted: true },
        });

        const screen = await renderScreen(<SavedReviewCommentNotes comments={[pluginComment, userComment]} />);

        let profileIdReads = 0;
        let rawProfile = baseProfile;
        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                const prev = storage.getState().profile;
                const nextRaw = { ...rawProfile, timestamp: rawProfile.timestamp + 1_000, firstName: `Updated-${i}` };
                rawProfile = nextRaw;
                const next = createTrackedMap(
                    nextRaw,
                    'id',
                    () => {
                        profileIdReads += 1;
                    },
                );
                markChangedStorageKeys(next, prev, ['timestamp', 'firstName']);
                storage.setState({ profile: next });
            });
        }
        expect(profileIdReads).toBe(0);
        await screen.unmount();
    });
});
