import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import {
    presentQualifiedConnectedAccountTarget,
    presentQualifiedConnectedAccountTargets,
    type QualifiedConnectedAccountPresentationAccount,
    type QualifiedConnectedAccountPresentationGroup,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import type { ConnectedAccountIdentityPresenter } from '@/sync/domains/connectedServices/maskAccountEmail';
import {
    useConnectedServiceRecoveryCreditMachineTarget,
} from './useConnectedServiceRecoveryCreditMachineTarget';

const CODEX_LEGACY_SERVICE_ID = 'openai-codex';
const CODEX_SERVICE_KEY = 'happier.agent.codex/openai-codex';

function makeMachine(id: string): Machine {
    const row = createMachineFixture({
        id,
        active: true,
        activeAt: Date.now(),
        presenceProtocolVersion: 1,
        metadata: createMachineMetadataFixture({ host: id }),
    });
    publishMachineActivity(row, { active: row.active, activeAt: row.activeAt }, []);
    return row;
}

function makeSession(params: Readonly<{
    id: string;
    machineId: string;
    serviceKey?: string;
    profileId?: string;
    active?: boolean;
    seq?: number;
}>): Session {
    return {
        id: params.id,
        seq: params.seq ?? 1,
        createdAt: 1,
        updatedAt: 1,
        active: params.active ?? true,
        activeAt: 1,
        metadata: {
            agentId: 'codex',
            flavor: 'codex',
            host: params.machineId,
            machineId: params.machineId,
            path: '/repo',
            ...(params.serviceKey && params.profileId
                ? {
                    connectedServices: {
                        v: 2,
                        bindingsByServiceId: {
                            [params.serviceKey]: {
                                source: 'connected',
                                selection: 'profile',
                                profileId: params.profileId,
                            },
                        },
                    },
                }
                : {}),
        },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    };
}

describe('connected services UI performance cost contracts (W30-D)', () => {
    const initialStorage = storage.getState();

    afterEach(() => {
        clearMachineRequestReachabilityForTest();
        retireActiveServerAccountScopeLifetime();
        storage.setState(initialStorage, true);
        vi.restoreAllMocks();
    });

    it('triggers 0 re-renders in useConnectedServiceRecoveryCreditMachineTarget across 40 unrelated session updates while updating on real target change', async () => {
        const browserStorage = installLocalStorageMock();
        const server = await upsertAndActivateServer({
            serverUrl: 'https://w30d-recovery-target.test',
            scope: 'device',
        });
        const scope = { serverId: server.id, accountId: 'acct-w30d' };
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);

        const machineA = makeMachine('machine-a');
        const machineB = makeMachine('machine-b');
        const boundSession = makeSession({
            id: 'session-bound',
            machineId: machineA.id,
            serviceKey: CODEX_SERVICE_KEY,
            profileId: 'work',
        });
        const unrelatedSession = makeSession({
            id: 'session-unrelated',
            machineId: machineB.id,
            serviceKey: CODEX_SERVICE_KEY,
            profileId: 'personal',
        });

        storage.setState({
            ...initialStorage,
            isDataReady: true,
            profileScope: scope,
            profile: { ...profileDefaults, id: scope.accountId, connectedServicesV2: [] },
            machines: { [machineA.id]: machineA, [machineB.id]: machineB },
            machineListByServerId: { [server.id]: [machineA, machineB] },
            sessions: {
                [boundSession.id]: boundSession,
                [unrelatedSession.id]: unrelatedSession,
            },
        }, true);

        let renders = 0;
        const rendered = await renderHook(() => {
            renders += 1;
            return useConnectedServiceRecoveryCreditMachineTarget({
                serviceId: CODEX_LEGACY_SERVICE_ID,
                profileId: 'work',
            });
        });

        try {
            expect(rendered.getCurrent()).toEqual({ machineId: machineA.id, sessionId: boundSession.id });
            const rendersAfterMount = renders;

            // 40 unrelated session updates (streaming seq/thinking/inactive churn) must cause 0 re-renders.
            for (let i = 0; i < 40; i += 1) {
                await act(async () => {
                    const prev = storage.getState().sessions;
                    storage.setState({
                        sessions: {
                            ...prev,
                            [unrelatedSession.id]: {
                                ...prev[unrelatedSession.id]!,
                                seq: i + 2,
                                updatedAt: i + 2,
                                thinking: i % 2 === 0,
                            },
                        },
                    });
                });
            }
            expect(renders - rendersAfterMount).toBe(0);
            expect(rendered.getCurrent()).toEqual({ machineId: machineA.id, sessionId: boundSession.id });

            // Real change: bound session moves to machineB -> must re-render and reflect machineB.
            await act(async () => {
                const prev = storage.getState().sessions;
                storage.setState({
                    sessions: {
                        ...prev,
                        [boundSession.id]: makeSession({
                            id: boundSession.id,
                            machineId: machineB.id,
                            serviceKey: CODEX_SERVICE_KEY,
                            profileId: 'work',
                            seq: 99,
                        }),
                    },
                });
            });
            expect(rendered.getCurrent()).toEqual({ machineId: machineB.id, sessionId: boundSession.id });
            expect(renders - rendersAfterMount).toBe(1);

            // A different matching Session on the same Machine must replace the Action witness.
            const replacementSession = makeSession({ id: 'session-replacement', machineId: machineB.id,
                serviceKey: CODEX_SERVICE_KEY, profileId: 'work' });
            await act(async () => {
                storage.setState({ sessions: {
                    [unrelatedSession.id]: unrelatedSession,
                    [replacementSession.id]: replacementSession,
                } });
            });
            expect(rendered.getCurrent()).toEqual({ machineId: machineB.id, sessionId: replacementSession.id });
            expect(renders - rendersAfterMount).toBe(2);
        } finally {
            await rendered.unmount();
            browserStorage.restore();
        }
    });

    it('presents 50 targets over 40 accounts in O(A log A + T) with 40 identity presentations instead of 2000 and byte-identical output', () => {
        const serviceA = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const serviceB = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const accounts: QualifiedConnectedAccountPresentationAccount[] = [];
        for (let i = 0; i < 20; i += 1) {
            accounts.push({
                ref: { service: serviceA, accountId: `codex-${i}` },
                displayName: i < 3 ? 'Work' : `Codex ${i}`,
                providerIdentity: { email: `codex${i}@example.test`, accountId: `pid-c-${i}` },
            });
            accounts.push({
                ref: { service: serviceB, accountId: `claude-${i}` },
                displayName: i < 3 ? 'Work' : `Claude ${i}`,
                providerIdentity: { email: `claude${i}@example.test`, accountId: `pid-a-${i}` },
            });
        }
        const groups: QualifiedConnectedAccountPresentationGroup[] = [
            {
                ref: { service: serviceA, groupId: 'pool-a' },
                displayName: 'Codex Pool',
                members: [{ enabled: true }, { enabled: true }],
                activeConnectedAccountId: 'codex-0',
            },
            {
                ref: { service: serviceB, groupId: 'pool-b' },
                displayName: 'Claude Pool',
                members: [{ enabled: true }],
                activeConnectedAccountId: 'claude-0',
            },
        ];

        const targets = [
            ...accounts.map((account, index) => ({
                key: `acct:${index}`,
                target: { kind: 'account' as const, account: account.ref },
                serviceTitle: account.ref.service.localId === 'openai-codex' ? 'Codex' : 'Claude',
            })),
            ...Array.from({ length: 5 }, (_, i) => ({
                key: `pool-a:${i}`,
                target: { kind: 'group' as const, service: serviceA, groupId: 'pool-a' },
                serviceTitle: 'Codex',
            })),
            ...Array.from({ length: 5 }, (_, i) => ({
                key: `pool-b:${i}`,
                target: { kind: 'group' as const, service: serviceB, groupId: 'pool-b' },
                serviceTitle: 'Claude',
            })),
        ];

        let batchIdentityCalls = 0;
        const batchPresenter: ConnectedAccountIdentityPresenter = (input) => {
            batchIdentityCalls += 1;
            return { label: input.label ?? null, email: input.email ?? null, accountId: input.accountId ?? null };
        };

        const batched = presentQualifiedConnectedAccountTargets({
            targets,
            accounts,
            groups,
            labelsByKey: {},
            sourceNegotiation: 'advertised-v4',
            presentIdentity: batchPresenter,
        });

        // Cost contract: each of the 40 accounts is named once per service (40 calls), not 50 * 20 = 1000+ calls.
        expect(batchIdentityCalls).toBe(accounts.length);

        // Byte-identical output parity against scalar presentQualifiedConnectedAccountTarget.
        const scalarPresenter: ConnectedAccountIdentityPresenter = (input) => ({
            label: input.label ?? null,
            email: input.email ?? null,
            accountId: input.accountId ?? null,
        });
        for (const item of targets) {
            expect(batched[item.key]).toEqual(presentQualifiedConnectedAccountTarget({
                target: item.target,
                serviceTitle: item.serviceTitle,
                accounts,
                groups,
                labelsByKey: {},
                sourceNegotiation: 'advertised-v4',
                presentIdentity: scalarPresenter,
            }));
        }
    });
});
