import * as React from 'react';
import { act } from 'react-test-renderer';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { Modal } from '@/modal';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION } from '@/sync/domains/session/agentActivity';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { sync } from '@/sync/syncEngine';
import { t } from '@/text';

import { SessionWorkBoard, WorkAskingCauses } from './SessionWorkBoard';
import { SessionWorkFlow } from './SessionWorkFlow';
import { SessionWorkOverview } from './SessionWorkOverview';
import { toWorkReportSessionSource } from './sessionWorkSources';
import { projectSessionWorkTaskPieces } from './sessionWorkTaskItems';
import { WorkPieceSection } from './WorkPieceRow';
import { projectWork, type WorkManagedRunSource, type WorkProjection } from './workProjection';

const routerPush = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
// A card names what everybody waits for, so the words themselves are read here.
vi.mock('@/text', async () => vi.importActual<typeof import('@/text')>('@/text'));

let HOME = 'home';
const NOW = Date.now();
const initial = storage.getState();
const showComputers = () => storage.setState({ machineListByServerId: { [HOME]: [['mini', 'Workshop Mini'], ['studio', 'Studio Mac']].map(([id, displayName]) =>
        createMachineFixture({ id: id!, metadata: createMachineMetadataFixture({ host: id!, displayName: displayName! }) })) } });
beforeEach(() => { HOME = 'home'; showComputers(); });
afterEach(async () => { storage.setState(initial, true); routerPush.mockClear(); await standardCleanup(); });

type Kind = 'working' | 'question' | 'limit' | 'signed_out' | 'off' | 'failed' | 'read_failure';
const QUESTION = 'Should sale prices be rounded?';
const viewer = (reason: 'user_action_required' | 'failed') => createSessionViewerFixture({ attention: { needsAttention: true, reasons: [reason], primary: reason, presentation: 'full' } });

/** A Session as the Home sends it: what it waits for is only in its own record. */
function session(id: string, kind: Kind, { account = 'nora-claude', machineId = 'mini' }: Readonly<{ account?: string; machineId?: string }> = {}): Session {
    const base = { id, serverId: HOME, manager: { sessionId: 'lead' }, encryptionMode: 'plain' as const, latestTurnId: `${id}-turn`, latestTurnStatusObservedAt: NOW,
        metadata: { path: '/work/shop', host: machineId, machineId, name: id } };
    const issue = (more: Partial<SessionRuntimeIssueV1>) => ({ v: 1, scope: 'primary_session', status: 'failed', agentId: 'claude', agentTurnId: `${id}-turn`, occurredAt: NOW, ...more }) as SessionRuntimeIssueV1;
    const live = { ...base, active: true, activeAt: NOW };
    switch (kind) {
        case 'working': return createSessionFixture({ ...live, latestTurnStatus: 'in_progress' });
        case 'question': return createSessionFixture({ ...live, latestTurnStatus: 'in_progress', viewer: viewer('user_action_required'), agentState: { requests: { [`${id}-asks`]: {
            tool: 'AskUserQuestion', kind: 'user_action', createdAt: NOW, turnId: `${id}-turn`,
            arguments: { questions: [{ id: 'rounding', selection: 'single', required: true, question: QUESTION, options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] },
            questionV1: { mode: 'wait', type: 'decision', lasting: false } } } } });
        case 'limit': return createSessionFixture({ ...live, latestTurnStatus: 'failed', lastRuntimeIssue: issue({ source: 'usage_limit', code: 'usage_limit',
            usageLimit: { v: 1, resetAtMs: NOW + 3_600_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait',
                connectedService: { serviceId: 'claude-subscription', profileId: account, groupId: null } } as never }) });
        case 'signed_out': return createSessionFixture({ ...live, latestTurnStatus: 'failed', viewer: viewer('failed'), lastRuntimeIssue: issue({ source: 'auth_error', code: 'provider_endpoint_auth_required' }) });
        case 'failed': return createSessionFixture({ ...live, latestTurnStatus: 'failed', viewer: viewer('failed') });
        case 'read_failure': return createSessionFixture({ ...base, active: false, activeAt: NOW - 60_000, latestTurnStatus: 'failed', viewer: createSessionViewerFixture() });
        case 'off': return createSessionFixture({ ...base, active: false, activeAt: NOW - 3_600_000, presence: NOW - 3_600_000, latestTurnStatus: 'in_progress' });
    }
}

const run = (id: string, more: Partial<WorkflowRunSummaryV1>, machine: Partial<WorkManagedRunSource> = {}): WorkManagedRunSource => ({
    run: createWorkflowRunSummaryFixture({ id, machineId: 'mini', origin: { kind: 'direct', originSessionId: 'lead' }, ...more }), title: id, word: 'Working', machineName: 'Workshop Mini', ...machine });
const slot = (id: string, machine?: Partial<WorkManagedRunSource>, machineId = 'mini') => run(id, { state: 'running', startWaitReason: 'machine_start_capacity', machineId }, machine);

type Task = Readonly<{ id: string; on?: string; run?: string; after?: readonly string[] }>;
type Work = Readonly<{ background?: Readonly<Record<string, SessionRuntimeIssueV1>>; sessions?: readonly Session[]; runs?: readonly WorkManagedRunSource[]; tasks: readonly Task[] }>;

/** The records of the Home through the real sources of Work. */
function project({ background = {}, runs = [], sessions = [], tasks }: Work, previous?: WorkProjection): WorkProjection {
    const refs = tasks.map(({ id }) => ({ kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: HOME, id } }) as const);
    const items = new Map(tasks.map(({ after, id, on, run: runId }, index) => [buildWorkBoardItemKeyV1(refs[index]!), { title: `Screen ${id}`, task: {
        address: { ownerAccountId: 'nora', taskId: id },
        ...(on || runId ? { state: 'started', claim: runId ? { sessionId: 'lead', runId } : { sessionId: on } } : { state: 'unstarted' }),
        ...(after ? { readiness: { ready: false, reason: 'blocker_not_terminal' }, blockedBy: after.map(taskId => ({ ownerAccountId: 'nora', taskId })) } : on || runId ? {} : { readiness: { ready: true } }),
    } }]));
    return projectWork({
        sessionId: 'lead', serverId: HOME, accountId: 'nora', workflowHeadlineRuns: [], ownTriggerRunIds: new Set(),
        agentEntries: Object.keys(background).map(id => ({ id, kind: 'execution_run', status: 'failed', title: id, metaDetail: null, startedAtMs: NOW, endedAtMs: NOW, provenance: 'local', detailState: 'loaded',
            parentId: null, runId: id, sidechainId: null, subagentId: id, attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION })),
        readExecutionRunFailure: id => ({ code: 'provider_endpoint_auth_required', message: id, runtimeIssueV1: background[id]! }),
        managedRuns: runs, reportSessions: sessions.map(record => toWorkReportSessionSource(record, NOW)),
        pieceSources: projectSessionWorkTaskPieces({ sessionId: 'lead', scope: { serverId: HOME, accountId: 'nora' }, items: { items, linkedRefs: refs } } as unknown as Parameters<typeof projectSessionWorkTaskPieces>[0]),
        describeAgentStatus: entry => entry.status, describeProgress: () => '',
    }, previous);
}

const board = (projection: WorkProjection, onOpenItem = vi.fn()) => <SessionWorkBoard projection={projection} layout="columns" onOpenItem={onOpenItem} />;
const CARD = 'session-work-waiting-together';
const pieces = (count: number, behind = 0) => t('sessionWork.waitingTogether.pieces', { count, behind });

async function open(projection: WorkProjection, view: (projection: WorkProjection) => React.ReactElement = board) {
    const screen = await renderScreen(view(projection));
    return { screen, cards: () => screen.findAllByTestId(CARD).filter(({ type }) => typeof type === 'string').map(card => screen.getTextContent(card)),
        column: (group: string) => screen.getTextContent(screen.findHostByTestId(`session-work-board:column:${group}`)!),
        show: (next: WorkProjection) => screen.update(view(next)) };
}

it('still says of a helper that failed that it failed once its chat was opened', () => {
    const { sessions } = project({ sessions: [session('email', 'read_failure'), session('photos', 'failed')], tasks: [{ id: 'a', on: 'email' }] });
    expect(sessions.map(({ status }) => status.word)).toEqual(Array(2).fill(t('status.error')));
    expect(sessions[0]!.status.state).toBe(sessions[1]!.status.state);
});

describe('pieces that wait for one and the same thing', () => {
    it('stand as Waiting under the name of the full computer, apart from those of another one, and leave it when they start', async () => {
        const work = (started = false): Work => ({
            runs: [started ? run('a', { state: 'running' }) : slot('a'), slot('b'), slot('c'), slot('d', { machineName: 'Studio Mac' }, 'studio'), slot('e', { machineName: 'Studio Mac' }, 'studio')],
            tasks: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, run: id })),
        });
        const projection = project(work());
        expect(projection.pieces.map(({ group }) => group)).toEqual(Array(5).fill('waiting'));
        const { cards, screen, show } = await open(projection);
        expect(cards()).toHaveLength(2);
        expect(cards()[0]).toContain('Workshop Mini');
        expect(cards()[0]).toContain(pieces(3));
        expect(cards()[1]).toContain('Studio Mac');
        expect(cards()[1]).toContain(pieces(2));
        // The cause is said once, and none of it reads as failed.
        expect(screen.getTextContent().split(cards()[0]!)).toHaveLength(2);
        expect(screen.findByTestId('session-work-failed-together')).toBeNull();
        await pressTestInstanceAsync(screen.findAllByTestId('session-work-cause-repair')[0]!);
        expect(String(JSON.stringify(routerPush.mock.calls[0]))).toContain('mini');

        const next = project(work(true), projection);
        expect(next.pieces[0]!.group).toBe('working');
        await show(next);
        expect(cards()[0]).toContain(pieces(2));
        await screen.unmount();
    }, 180_000);

    it('are not grouped where nobody may read which computer it is, or nothing says what they wait for', async () => {
        const projection = project({ runs: [slot('a', { machineName: null }), slot('b', { machineName: null }), run('c', { state: 'queued' }), run('d', { state: 'queued' })],
            tasks: ['a', 'b', 'c', 'd'].map(id => ({ id, run: id })) });
        expect(projection.pieces.map(({ group }) => group)).toEqual(Array(4).fill('waiting'));
        const { cards, screen } = await open(projection);
        expect(cards()).toEqual([]);
        await screen.unmount();
    }, 180_000);

    it('are one question where one agent asks for all of its pieces: they need the person, and the press opens it', async () => {
        const onOpenItem = vi.fn();
        const projection = project({ sessions: [session('prices', 'question'), session('other', 'question')],
            tasks: [{ id: 'a', on: 'prices' }, { id: 'b', on: 'prices' }, { id: 'c', on: 'prices' }, { id: 'd', on: 'other' }] });
        expect(projection.pieces.map(({ group }) => group)).toEqual(Array(4).fill('needs_you'));
        const { cards, column, screen } = await open(projection, value => board(value, onOpenItem));
        expect(cards()).toHaveLength(1);
        expect(column('needs_you')).toContain(cards()[0]!);
        expect(cards()[0]).toContain(QUESTION);
        expect(cards()[0]).toContain(pieces(3));
        // The column holds what needs the person: this question and the other one.
        expect(column('needs_you').replace(/\s/g, '')).toMatch(new RegExp(`^${describePieceGroup('needs_you').replace(/\s/g, '')}2(?!\\d)`));
        await pressTestInstanceAsync(screen.findByTestId('session-work-cause-repair')!);
        expect(onOpenItem.mock.calls.map(([item]) => item.key)).toEqual(['session:prices']);

        const answered = project({ sessions: [session('prices', 'working'), session('other', 'question')],
            tasks: [{ id: 'a', on: 'prices' }, { id: 'b', on: 'prices' }, { id: 'c', on: 'prices' }, { id: 'd', on: 'other' }] }, projection);
        await screen.update(board(answered));
        expect(cards()).toEqual([]);
        await screen.unmount();
    }, 180_000);

    it('wait for the limit of one account, whether their own agent or a helper of the lead has them', async () => {
        const projection = project({
            sessions: [session('cart', 'limit'), session('delivery', 'limit'), session('codes', 'limit', { account: 'shop-claude' })],
            tasks: [{ id: 'a', on: 'cart' }, { id: 'b', on: 'delivery' }, { id: 'c', on: 'codes' }],
        });
        expect(new Set(projection.pieces.map(({ group }) => group))).toEqual(new Set(['waiting']));
        const { cards, screen } = await open(projection);
        expect(cards()).toHaveLength(1);
        expect(cards()[0]).toContain(pieces(2));
        await screen.unmount();
    }, 180_000);

    it('open the sign-in that an agent’s computer misses, once for all that it stopped', async () => {
        // The way to a sign-in names the Home by its own identity.
        const locks = installWebLockManagerMock();
        const serverUrl = 'https://work-sign-in.test';
        ({ id: HOME } = await upsertServerProfile({ serverUrl, name: 'Shop' }));
        await setServerProfileIdentityForUrl(serverUrl, 'srv_work_sign_in');
        showComputers();
        const projection = project({ sessions: [session('cart', 'signed_out'), session('delivery', 'signed_out'), session('codes', 'signed_out', { machineId: 'studio' })],
            tasks: [{ id: 'a', on: 'cart' }, { id: 'b', on: 'delivery' }, { id: 'c', on: 'codes' }] });
        const { cards, column, screen } = await open(projection);
        // Only the person can end it, so it needs them. The other computer's sign-in is another one.
        expect(projection.pieces.map(({ group }) => group)).toEqual(Array(3).fill('needs_you'));
        expect(cards()).toHaveLength(1);
        expect(column('needs_you')).toContain(cards()[0]!);
        expect(cards()[0]).toContain(pieces(2));
        expect(cards()[0]).toContain(t('session.accountSignedOut.action'));
        expect(column('needs_you').replace(/\s/g, '')).toMatch(new RegExp(`^${describePieceGroup('needs_you').replace(/\s/g, '')}2(?!\\d)`));
        expect(screen.findByTestId('session-work-failed-together')).toBeNull();
        await pressTestInstanceAsync(screen.findByTestId('session-work-cause-repair')!);
        expect(JSON.stringify(routerPush.mock.calls)).toContain('mini');
        await screen.unmount();
        locks.restore();
    }, 180_000);

    it('sign in the connected account they ran on, once for all it stopped, and stop asking when it is signed in', async () => {
        const accountId = 'work-owner';
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const home = await restoreServerAccountForTest({ serverUrl: 'https://work-account.test', serverIdentityId: 'srv_work_account', accountId });
        HOME = home.serverId;
        showComputers();
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        try {
            storage.getState().activateProfileScope({ serverId: HOME, accountId });
            const setStatus = (status: 'needs_reauth' | 'connected') => storage.getState().applyProfile({ ...storage.getState().profile, id: accountId,
                connectedAccountsV4: [QualifiedConnectedAccountProfileV4Schema.parse({
                    ref: { service, accountId: 'work' }, status, authenticationModeId: 'oauth', displayName: 'Work login',
                    revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true, configurationRevision: null,
                })] });
            setStatus('needs_reauth');
            const onAccount = (id: string, profileId: string | null, more: Partial<Session> = {}, issue: Partial<SessionRuntimeIssueV1> = {}): Session => {
                const failed = session(id, 'signed_out', { machineId: id === 'delivery' ? 'studio' : 'mini' });
                return { ...failed, access: createSessionAccessFixture(), ...more, lastRuntimeIssue: { ...failed.lastRuntimeIssue!, agentId: 'codex',
                    usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual',
                        connectedService: { serviceId: 'happier.agent.codex/openai-codex', groupId: null, profileId } }, ...issue } };
            };
            const cart = onAccount('cart', 'work');
            // Another computer, another Agent's own code, and a background Run: it is one account.
            const sessions = [cart, onAccount('delivery', 'work', {}, { agentId: 'opencode', code: 'agent_session_error', failureCause: { phase: 'turn', failureReason: 'authentication_required' } })];
            const other = onAccount('codes', 'private');
            storage.getState().applySessions([...sessions, other]);
            const projection = project({ sessions: [...sessions, other], background: { review: cart.lastRuntimeIssue! },
                tasks: [{ id: 'a', on: 'cart' }, { id: 'b', on: 'delivery' }, { id: 'c', on: 'codes' }, { id: 'd', run: 'review' }] });
            expect(projection.pieces.map(({ group }) => group)).toEqual(Array(4).fill('needs_you'));
            const { cards, screen } = await open(projection);
            expect(cards()).toHaveLength(2);
            const sharedAccountCard = () => cards().find(card => card.includes(pieces(3)));
            expect(sharedAccountCard()).toContain('Work login');
            expect(sharedAccountCard()).toContain(t('session.accountSignedOut.action'));
            await pressTestInstanceAsync(screen.findByTestId('session-work-cause-repair')!);
            expect(routerPush).not.toHaveBeenCalled();
            expect(show).toHaveBeenCalledTimes(1);
            expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
                request: expect.objectContaining({ intent: 'reconnect', account: { service, accountId: 'work' } }),
            }) }));
            await act(async () => setStatus('connected'));
            expect(screen.findByTestId('session-work-cause-repair')).toBeNull();
            expect(sharedAccountCard()).toContain('Work login');
            expect(sharedAccountCard()).toContain(t('connectedServices.detail.profiles.connected'));
            await screen.unmount();

            // A helper that was never opened here is read for its card.
            setStatus('needs_reauth');
            const unopened = onAccount('unopened', 'work');
            const read = vi.spyOn(sync, 'ensureSessionVisibleForMessageRoute').mockImplementation(async sessionId => {
                storage.getState().applySessions([unopened]);
                return { kind: 'available', sessionId, serverId: HOME };
            });
            const fresh = await open(project({ sessions: [unopened], tasks: [{ id: 'a', on: 'unopened' }] }));
            await vi.waitFor(() => expect(fresh.cards()[0]).toContain('Work login'));
            expect(fresh.screen.findByTestId('session-work-cause-repair')).not.toBeNull();
            await fresh.screen.unmount();
            read.mockRestore();

            // Whoever reads somebody else's Session can't sign its account in, named or withheld.
            setStatus('needs_reauth');
            for (const profileId of ['work', null]) {
                const shared = onAccount('cart', profileId, { access: createSessionAccessFixture('view'), accessLevel: 'view' });
                storage.getState().applySessions([shared]);
                const reader = await open(project({ sessions: [shared], tasks: [{ id: 'a', on: 'cart' }, { id: 'b', on: 'cart' }] }));
                expect(reader.cards()).toHaveLength(1);
                expect(reader.cards()[0]).not.toContain('Work login');
                expect(reader.screen.findByTestId('session-work-cause-repair')).toBeNull();
                await reader.screen.unmount();
            }
        } finally {
            show.mockRestore();
            await home.dispose();
        }
    }, 180_000);

    it('wait for a computer that went off, by its name, in the List as on the Board', async () => {
        const projection = project({ sessions: [session('cart', 'off'), session('delivery', 'off')], tasks: [{ id: 'a', on: 'cart' }, { id: 'b', on: 'delivery' }] });
        const list = await open(projection, value => <WorkPieceSection projection={value} onOpenItem={vi.fn()} />);
        expect(list.cards()).toHaveLength(1);
        expect(list.cards()[0]).toContain('Workshop Mini');
        await list.screen.unmount();
    }, 180_000);

    it('wait for one and the same piece, which the press opens; Flow draws that itself', async () => {
        const onOpenItem = vi.fn();
        const work: Work = { sessions: [session('cart', 'working')], tasks: [{ id: 'basket', on: 'cart' }, { id: 'a', after: ['basket'] }, { id: 'b', after: ['basket'] }, { id: 'c', after: ['a'] }] };
        const projection = project(work);
        const { cards, screen } = await open(projection, value => board(value, onOpenItem));
        expect(cards()).toHaveLength(1);
        expect(cards()[0]).toContain('Screen basket');
        expect(cards()[0]).toContain(pieces(2, 1));
        await pressTestInstanceAsync(screen.findByTestId('session-work-cause-repair')!);
        expect(onOpenItem.mock.calls.length + routerPush.mock.calls.length).toBe(1);
        await screen.unmount();
        const flow = await open(projection, value => <SessionWorkFlow projection={value} onOpenItem={vi.fn()} />);
        expect(flow.cards()).toEqual([]);
        await flow.screen.unmount();
    }, 180_000);

    it('puts what holds up the most first, with everything that comes after it', async () => {
        const projection = project({ runs: [slot('a'), slot('b'), slot('c'), slot('d', { machineName: 'Studio Mac' }, 'studio'), slot('e', { machineName: 'Studio Mac' }, 'studio')],
            tasks: [...['a', 'b', 'c', 'd', 'e'].map(id => ({ id, run: id })), { id: 'f', after: ['d'] }, { id: 'g', after: ['f'] }] });
        const { cards, screen } = await open(projection);
        expect(cards()).toHaveLength(2);
        expect(cards()[0]).toContain('Studio Mac');
        expect(cards()[0]).toContain(pieces(2, 2));
        expect(cards()[1]).toContain(pieces(3));
        await screen.unmount();
    }, 180_000);

    it('stand before the picture of the job on a phone, and not a second time in the column', async () => {
        const onOpenItem = vi.fn();
        const ids = Array.from({ length: 8 }, (_, index) => String(index));
        const projection = project({ sessions: [session('prices', 'question')], tasks: ids.map(id => ({ id, on: 'prices' })) });
        const { cards, screen } = await open(projection, value => <>
            <SessionWorkOverview projection={value} size="pane" onOpenItem={onOpenItem} asking={<WorkAskingCauses projection={value} onOpenItem={onOpenItem} />} />
            <SessionWorkBoard projection={value} layout="tabs" onOpenItem={onOpenItem} />
        </>);
        expect(cards()).toHaveLength(1);
        expect(screen.getTextContent(screen.findHostByTestId('session-work-overview')!)).toContain(cards()[0]!);
        expect(screen.getTextContent(screen.findHostByTestId('session-work-board-tabs')!).replace(/\s/g, '')).toBe(`${describePieceGroup('needs_you')}1`.replace(/\s/g, ''));
        await pressTestInstanceAsync(screen.findByTestId('session-work-cause-repair')!);
        expect(onOpenItem.mock.calls.map(([item]) => item.key)).toEqual(['session:prices']);
        await screen.unmount();
    }, 180_000);

    it('are three causes among 300 pieces, and the one that says nothing keeps its own card', async () => {
        const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
        const full = ids('full', 40); const signedOut = ids('signed-out', 12); const done = ids('busy', 244);
        const projection = project({
            runs: [...full.map(id => slot(id)), run('unknown', { state: 'queued' })],
            sessions: [...signedOut.map(id => session(id, 'signed_out')), session('prices', 'question'), ...done.map(id => session(id, 'working'))],
            tasks: [...full.map(id => ({ id, run: id })), { id: 'unknown', run: 'unknown' }, ...signedOut.map(id => ({ id, on: id })), ...ids('asks', 3).map(id => ({ id, on: 'prices' })), ...done.map(id => ({ id, on: id }))],
        });
        expect(projection.pieces).toHaveLength(300);
        const { cards, screen } = await open(projection, value => <SessionWorkBoard projection={value} layout="stacked" onOpenItem={vi.fn()} />);
        expect(cards()).toHaveLength(3);
        expect(cards()[0]).toContain(pieces(12));
        expect(cards()[1]).toContain(QUESTION);
        expect(cards()[1]).toContain(pieces(3));
        expect(cards()[2]).toContain('Workshop Mini');
        expect(cards()[2]).toContain(pieces(40));
        expect(screen.getTextContent()).toContain('Screen unknown');
        await screen.unmount();
    }, 180_000);
});
