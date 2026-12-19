import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Render the platform drawing boundary with its web implementation; Bot identity and storage stay real.
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));

import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { WORKER_KIND_GLYPHS } from '@/components/sessions/work/workerKindGlyphs';
import {
    resetServerProfilesRuntimeForTests,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storage';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';

import { WorkflowRunItemBody } from './WorkflowRunItemBody';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const initialStorageState = storage.getInitialState();

const HOME_A_PROFILE: ServerProfile = {
    id: 'home-a',
    name: 'Home A',
    serverUrl: 'https://home-a.test',
    serverIdentityId: 'srv_home_a',
    legacyServerIds: ['legacy-home-a'],
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: 1,
};

const HOME_B_PROFILE: ServerProfile = {
    id: 'home-b',
    name: 'Home B',
    serverUrl: 'https://home-b.test',
    serverIdentityId: 'srv_home_b',
    createdAt: 2,
    updatedAt: 2,
    lastUsedAt: 2,
};

const SCOPE_A = { serverId: 'srv_home_a', accountId: 'acct-a' };
const SCOPE_B = { serverId: 'srv_home_b', accountId: 'acct-b' };

let nextTimestampMs = Date.now();

function makeMachine(
    id: string,
    displayName: string,
    active: boolean,
    overrides: Partial<Machine> = {},
): Machine {
    nextTimestampMs += 1;
    const now = nextTimestampMs;
    return createMachineFixture({
        id,
        presenceProtocolVersion: 1,
        seq: 1,
        active,
        activeAt: now,
        updatedAt: now,
        metadataVersion: 1,
        metadata: {
            host: `${id}.local`,
            platform: 'darwin',
            happyCliVersion: '1',
            happyHomeDir: '.happy',
            homeDir: `/Users/${id}`,
            displayName,
        },
        ...overrides,
    });
}

function makeBotSession(
    id: string,
    serverId: string,
    seed: string,
    overrides: Partial<Session> = {},
): Session {
    nextTimestampMs += 1;
    const now = nextTimestampMs;
    return createSessionFixture({
        id,
        serverId,
        active: true,
        updatedAt: now,
        metadataVersion: 1,
        metadata: {
            path: `/repo/${id}`,
            host: `${id}.local`,
            bot: { kind: 'bot' },
            botFace: { seed, style: 'planet', body: 'crab', palette: 'moss' },
        },
        ...overrides,
    });
}

function publishHomeSessionRows(serverId: string, sessions: readonly Session[]): void {
    storage.getState().applyServerScopedSessionListRows(
        serverId,
        sessions.map((session) => buildSessionListRenderableFromSession(session)),
        { source: 'ordinary', mode: 'replace' },
    );
}

function installDeliveryCounter() {
    let all = 0;
    let rowStorage = 0;
    const origSubscribePaths = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        const isPresenceOwnerWildcard = paths.some((path) => path[1] === 'machinePresenceById');
        return origSubscribePaths(paths, (event) => {
            if (event.kind === 'state') {
                all += 1;
                if (!isPresenceOwnerWildcard) {
                    rowStorage += 1;
                }
            }
            listener(event);
        });
    });
    return {
        get all() {
            return all;
        },
        get rowStorage() {
            return rowStorage;
        },
        reset() {
            all = 0;
            rowStorage = 0;
        },
    };
}

beforeEach(async () => {
    storage.setState(initialStorageState, true);
    await seedPersistedHomeProfilesForTests({
        profiles: [HOME_A_PROFILE, HOME_B_PROFILE],
        activeServerId: HOME_A_PROFILE.id,
    });
});

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    resetServerProfilesRuntimeForTests();
    storage.setState(initialStorageState, true);
});

describe('WorkflowRunItemBody Home-scoped bot-face subscription (mounted React.Profiler + 4 controls)', () => {
    it('keeps WorkflowRunItemBody at 0 deliveries/commits on foreign-Home churn and passes all 4 controls', async () => {
        storage.setState({ profileScope: SCOPE_A });
        storage.getState().applyMachines([makeMachine('m-a1', 'Alpha Box', true)], true, { sourceServerId: 'srv_home_a' });
        storage.getState().markMachineListSettled('srv_home_a');
        storage.getState().applyMachines([makeMachine('m-b1', 'Beta Box', true)], true, { sourceServerId: 'srv_home_b' });
        storage.getState().markMachineListSettled('srv_home_b');

        const botA = makeBotSession('bot-a', 'srv_home_a', 'bot-a-v1');
        const botB = makeBotSession('bot-b', 'srv_home_b', 'bot-b-v1');
        publishHomeSessionRows('srv_home_a', [botA]);
        publishHomeSessionRows('srv_home_b', [botB]);

        const runA = createWorkflowRunSummaryFixture({
            id: 'run-a',
            machineId: 'm-a1',
            startedBy: 'agent',
            origin: { kind: 'direct', originSessionId: botA.id },
        });
        const runB = createWorkflowRunSummaryFixture({
            id: 'run-b',
            machineId: 'm-b1',
            startedBy: 'agent',
            origin: { kind: 'direct', originSessionId: botB.id },
        });
        storage.getState().upsertWorkflowRuns(
            [workflowRunRowFromSummary(runA, { kind: 'available', value: { title: 'Run Alpha' } })],
            SCOPE_A,
        );
        storage.getState().upsertWorkflowRuns(
            [workflowRunRowFromSummary(runB, { kind: 'available', value: { title: 'Run Beta' } })],
            SCOPE_B,
        );

        const deliveryCounter = installDeliveryCounter();
        let commits = 0;

        const renderRow = (runId: string, serverId: string, dataActive = true) => (
            <React.Profiler id="workflow-run-row" onRender={() => { commits += 1; }}>
                <WorkflowRunItemBody
                    kind="workflow_run"
                    runId={runId}
                    serverId={serverId}
                    dataActive={dataActive}
                />
            </React.Profiler>
        );

        const screen = await renderScreen(renderRow(runA.id, 'home-a', true));
        try {
            expect(screen.findAllByType(SessionBotFace)).toHaveLength(1);
            expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('bot-a-v1');

            // 1a. Foreign-Home session-list row churn -> 0 total deliveries & 0 commits
            deliveryCounter.reset();
            commits = 0;
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    publishHomeSessionRows('srv_home_b', [
                        makeBotSession('bot-b', 'srv_home_b', `bot-b-${step}`, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                        }),
                    ]);
                });
            }
            expect(deliveryCounter.all).toBe(0);
            expect(commits).toBe(0);
            expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('bot-a-v1');

            // 1b. Foreign-Home machine heartbeats -> 0 row-storage deliveries & 0 commits
            deliveryCounter.reset();
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-b1', `Beta Box ${step}`, true, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                            daemonStateVersion: step + 1,
                        }),
                    ], false, { sourceServerId: 'srv_home_b' });
                });
            }
            expect(deliveryCounter.rowStorage).toBe(0);
            expect(commits).toBe(0);

            // 2. Positive control: same-Home Bot face update commits immediately with updated seed
            commits = 0;
            await act(async () => {
                publishHomeSessionRows('srv_home_a', [
                    makeBotSession('bot-a', 'srv_home_a', 'bot-a-v2', {
                        seq: 2,
                        metadataVersion: 2,
                    }),
                ]);
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('bot-a-v2');

            // 3. Switch target runId / serverId to Home B: detaches cleanly from Home A and from inactive rows
            await act(async () => {
                storage.setState({ profileScope: SCOPE_B });
            });
            await screen.update(renderRow(runB.id, 'home-b', true));
            expect(screen.findAllByType(SessionBotFace)).toHaveLength(1);
            expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('bot-b-10');

            deliveryCounter.reset();
            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    publishHomeSessionRows('srv_home_a', [
                        makeBotSession('bot-a', 'srv_home_a', `bot-a-retired-${step}`, {
                            seq: 10 + step,
                            metadataVersion: 10 + step,
                        }),
                    ]);
                });
            }
            expect(deliveryCounter.all).toBe(0);
            expect(commits).toBe(0);

            // Hidden/inactive row detaches completely and retains its last face
            await screen.update(renderRow(runB.id, 'home-b', false));
            deliveryCounter.reset();
            commits = 0;
            await act(async () => {
                publishHomeSessionRows('srv_home_b', [
                    makeBotSession('bot-b', 'srv_home_b', 'bot-b-while-hidden', {
                        seq: 20,
                        metadataVersion: 20,
                    }),
                ]);
            });
            expect(deliveryCounter.all).toBe(0);
            expect(commits).toBe(0);
            expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('bot-b-10');

            await screen.update(renderRow(runB.id, 'home-b', true));
            expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('bot-b-while-hidden');

            // 4. Canonical deleteSession clears bot face to workflow glyph + re-seed recovers cleanly
            commits = 0;
            await act(async () => {
                storage.getState().deleteSession('bot-b', 'home-b');
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(screen.findAllByType(SessionBotFace)).toHaveLength(0);
            expect(screen.findAll((node) => node.props?.name === WORKER_KIND_GLYPHS.workflow_run).length).toBeGreaterThan(0);

            deliveryCounter.reset();
            commits = 0;
            await act(async () => {
                publishHomeSessionRows('srv_home_a', [
                    makeBotSession('bot-a', 'srv_home_a', 'bot-a-foreign-after-delete', {
                        seq: 30,
                        metadataVersion: 30,
                    }),
                ]);
            });
            expect(deliveryCounter.all).toBe(0);
            expect(commits).toBe(0);

            await act(async () => {
                publishHomeSessionRows('srv_home_b', [
                    makeBotSession('bot-b', 'srv_home_b', 'bot-b-recovered', {
                        seq: 40,
                        metadataVersion: 40,
                    }),
                ]);
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(screen.findAllByType(SessionBotFace)).toHaveLength(1);
            expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('bot-b-recovered');
        } finally {
            await screen.unmount();
        }
    });
});
