import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { ConnectedServiceQuotaGetResultV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import {
    createMachineFixture,
    createSessionFixture,
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import {
    primeServerFeaturesSnapshot,
    resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { getStorage, storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { UsageResetPlannerWidget } from './UsageResetPlannerWidget';

const initialStorageState = getStorage().getState();
const SERVER_A = 'home-a';
const SERVER_B = 'home-b';
const SESSION_A = 'usage-reset-waiting-a';
const SESSION_B = 'usage-reset-waiting-b';
const SERVICE = {
    pluginId: 'happier.agent.claude',
    localId: 'claude-subscription',
};

function buildResetPlannerSlice(
    now: number,
    waitingEntry: Readonly<{ sessionId: string; localId: string }>,
) {
    const query = normalizeUsageQuery({});
    const recordKey = {
        providerId: 'anthropic',
        accountSubjectId: 'work',
        subjectKind: 'account',
        quotaScope: 'account',
    } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const read = ConnectedServiceQuotaGetResultV1Schema.parse({
        source: { ref: { service: SERVICE, accountId: 'work' }, bindingKind: 'account' },
        current: {
            v: 1,
            recordId,
            recordKey,
            providerId: 'anthropic',
            accountSubject: { kind: 'providerSubject', id: 'work' },
            observedAtMs: now,
            fetchedAtMs: now,
            staleAfterMs: 60_000,
            source: 'providerHttp',
            confidence: 'confirmed',
            state: 'loaded_data',
            planLabel: 'Max',
            meters: [
                {
                    meterId: 'weekly',
                    label: 'Weekly',
                    used: null,
                    limit: null,
                    usedPct: 40,
                    utilizationPct: 40,
                    unit: 'count',
                    status: 'ok',
                    resetAtMs: now + 3_600_000,
                    resetsAt: now + 3_600_000,
                },
            ],
        },
        pace: [],
        targets: [],
        waitingWork: {
            status: 'available',
            entries: [
                {
                    sessionId: waitingEntry.sessionId,
                    localId: waitingEntry.localId,
                    recordId,
                    meterId: 'weekly',
                    readiness: { status: 'waiting', reason: 'before_reset' },
                },
            ],
            unboundEntries: [],
        },
    });
    const slice = resolveUsagePageAggregation(
        { queries: [query], quota: { status: 'available', value: [read] } },
        bundledUsageModelPriceCatalog,
    ).results[0]!;
    return { query, slice };
}

const PRESENTATION = {
    size: 'small' as const,
    footprint: {
        columns: 2,
        columnSpan: 1,
        rowSpan: 1,
        width: 'half' as const,
        height: 'compact' as const,
    },
    geometry: { width: 320, height: 96 },
};

describe('UsageResetPlannerWidget WaitingRow scoped display-name subscription (mounted React.Profiler)', () => {
    beforeEach(() => {
        resetServerFeaturesClientForTests();
        const readyFeaturesSnapshot = {
            status: 'ready' as const,
            features: createRootLayoutFeaturesResponse(),
        };
        primeServerFeaturesSnapshot({ snapshot: readyFeaturesSnapshot, ttlMs: 60_000 });
        primeServerFeaturesSnapshot({ serverId: SERVER_A, snapshot: readyFeaturesSnapshot, ttlMs: 60_000 });
        primeServerFeaturesSnapshot({ serverId: SERVER_B, snapshot: readyFeaturesSnapshot, ttlMs: 60_000 });
        getStorage().setState(initialStorageState, true);
    });

    afterEach(async () => {
        await standardCleanup();
        resetServerFeaturesClientForTests();
        getStorage().setState(initialStorageState, true);
    });

    it('proves all 4 controls: 0 commits on streaming ticks, immediate rename update, target switch detach, and deleteSession/re-seed recovery', async () => {
        const now = Date.now();
        storage.setState((state) => ({
            ...state,
            machines: {
                ...state.machines,
                'machine-a': createMachineFixture({
                    id: 'machine-a',
                    active: true,
                    activeAt: now,
                    presenceProtocolVersion: 1,
                }),
                'machine-b': createMachineFixture({
                    id: 'machine-b',
                    active: true,
                    activeAt: now,
                    presenceProtocolVersion: 1,
                }),
            },
            sessions: {
                ...state.sessions,
                [SESSION_A]: createSessionFixture({
                    id: SESSION_A,
                    serverId: SERVER_A,
                    seq: 1,
                    active: true,
                    presence: 'online',
                    activeAt: now,
                    updatedAt: now,
                    meaningfulActivityAt: now,
                    thinking: true,
                    thinkingAt: now,
                    draft: '',
                    metadata: {
                        path: '/repo-a',
                        host: 'box-a',
                        machineId: 'machine-a',
                        name: 'Release Plan Session',
                    },
                }),
                [SESSION_B]: createSessionFixture({
                    id: SESSION_B,
                    serverId: SERVER_B,
                    seq: 1,
                    active: true,
                    presence: 'online',
                    activeAt: now,
                    updatedAt: now,
                    thinking: false,
                    thinkingAt: 0,
                    draft: '',
                    metadata: {
                        path: '/repo-b',
                        host: 'box-b',
                        machineId: 'machine-b',
                        name: 'Billing Plan Session',
                    },
                }),
            },
        }));

        const model = { refresh: async () => {} };
        const viewA = buildResetPlannerSlice(now, { sessionId: SESSION_A, localId: 'wait-a' });
        const viewB = buildResetPlannerSlice(now, { sessionId: SESSION_B, localId: 'wait-b' });
        let commits = 0;

        const renderPlanner = (
            view: typeof viewA,
            serverId: string,
        ) => (
            <InjectedAuthProvider credentials={null}>
                <WidgetPresentationProvider value={PRESENTATION}>
                    <React.Profiler id="usage-reset-planner-probe" onRender={() => { commits += 1; }}>
                        <UsageResetPlannerWidget
                            id="usage_resets"
                            model={model}
                            slice={view.slice}
                            query={view.query}
                            serverId={serverId}
                            testID="reset"
                        />
                    </React.Profiler>
                </WidgetPresentationProvider>
            </InjectedAuthProvider>
        );

        const screen = await renderScreen(renderPlanner(viewA, SERVER_A));
        await flushHookEffects();

        try {
            expect(screen.findByTestId('reset.waiting.wait-a')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Release Plan Session');

            // Control 1: 6 streaming/runtime ticks (seq, draft, updatedAt, activeAt, meaningfulActivityAt,
            // thinking, agentState) + sibling churn -> 0 commits (clean RED on base).
            const baselineCommits = commits;
            for (let index = 1; index <= 6; index += 1) {
                await act(async () => {
                    const prevA = storage.getState().sessions[SESSION_A]!;
                    const prevB = storage.getState().sessions[SESSION_B]!;
                    const tickAt = now + index * 250;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_A]: {
                                ...prevA,
                                seq: index + 1,
                                draft: `draft tick ${index}`,
                                updatedAt: tickAt,
                                activeAt: tickAt,
                                meaningfulActivityAt: tickAt,
                                thinking: index % 2 === 0,
                                thinkingAt: tickAt,
                                agentState: { requests: {}, completedRequests: null },
                            },
                            [SESSION_B]: {
                                ...prevB,
                                seq: index + 10,
                                updatedAt: tickAt,
                            },
                        },
                    }));
                });
            }

            expect(commits).toBe(baselineCommits);
            expect(screen.getTextContent()).toContain('Release Plan Session');

            // Control 2: Relevant display-name change triggers >= 1 commit with exact updated label.
            await act(async () => {
                const prevA = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevA,
                            metadata: {
                                ...prevA.metadata!,
                                name: 'Renamed Release Plan',
                            },
                        },
                    },
                }));
            });

            expect(commits).toBeGreaterThanOrEqual(baselineCommits + 1);
            expect(screen.getTextContent()).toContain('Renamed Release Plan');

            // Control 3: Target switch via screen.update detaches cleanly from old SESSION_A (0 commits on old session edits).
            await screen.update(renderPlanner(viewB, SERVER_B));
            await flushHookEffects();
            expect(screen.findByTestId('reset.waiting.wait-b')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Billing Plan Session');

            const commitsAfterSwitch = commits;
            await act(async () => {
                const prevOld = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevOld,
                            seq: 99,
                            thinking: false,
                            metadata: {
                                ...prevOld.metadata!,
                                name: 'Old Session Rename Ignored',
                            },
                        },
                    },
                }));
            });

            expect(commits).toBe(commitsAfterSwitch);
            expect(screen.getTextContent()).toContain('Billing Plan Session');

            // Control 4: Removal via canonical deleteSession falls back cleanly, and applySessions re-seed recovers.
            await act(async () => {
                storage.getState().deleteSession(SESSION_B, SERVER_B);
            });
            expect(screen.getTextContent()).toContain(t('usage.board.plans.waitingSession'));
            expect(screen.getTextContent()).not.toContain('Billing Plan Session');

            await act(async () => {
                const reseededAt = Date.now();
                storage.getState().applySessions([
                    createSessionFixture({
                        id: SESSION_B,
                        serverId: SERVER_B,
                        seq: 30,
                        active: true,
                        presence: 'online',
                        activeAt: reseededAt,
                        updatedAt: reseededAt,
                        thinking: true,
                        thinkingAt: reseededAt,
                        metadata: {
                            path: '/repo-b',
                            host: 'box-b',
                            machineId: 'machine-b',
                            name: 'Reseeded Billing Plan',
                        },
                    }),
                ]);
            });
            await flushHookEffects();
            expect(screen.getTextContent()).toContain('Reseeded Billing Plan');

            const commitsAfterReseed = commits;
            for (let index = 31; index <= 33; index += 1) {
                await act(async () => {
                    const prevB = storage.getState().sessions[SESSION_B]!;
                    const tickAt = Date.now() + index * 100;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_B]: {
                                ...prevB,
                                seq: index,
                                draft: `reseed draft ${index}`,
                                updatedAt: tickAt,
                                activeAt: tickAt,
                                thinking: index % 2 === 0,
                            },
                        },
                    }));
                });
            }
            expect(commits).toBe(commitsAfterReseed);
        } finally {
            await screen.unmount();
        }
    });
});
