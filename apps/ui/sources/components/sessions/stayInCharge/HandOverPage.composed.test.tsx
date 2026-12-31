import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import type { SessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createCompactSessionListRowFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { WorkPiece } from '@/components/sessions/work/workPieces';
import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { Modal } from '@/modal';
import { RawRecordSchema } from '@happier-dev/session-core/raw';
import { TranscriptEventRow } from '@/components/sessions/transcript/events/TranscriptEventRow';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';

installDisconnectedServerSocketBoundary();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';

// The saved job's own call, which leaves for the Home; everything else keeps its real way.
const editJob = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...actual, createFrontDoorActionExecute: (): ReturnType<typeof actual.createFrontDoorActionExecute> => {
        const execute = actual.createFrontDoorActionExecute();
        return Object.assign(((action, ...rest) => action === 'tasks.internal.edit' ? editJob(...rest) : execute(action, ...rest)) as typeof execute, { confirmed: execute.confirmed });
    } };
});

import { HandOverPage } from './HandOverPage';

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let previous: ReturnType<ReturnType<typeof getStorage>['getState']>;
const moved = new Map<string, unknown>();
const told: { localId: string; content: unknown }[] = [];
// The note passes through the real send, which reads the chat first.
const SLOW = { timeout: 15_000 };
let lostAnswers = 0;
/** What the old chat keeps, by the row's own id. */
const written: { url: string; localId: string; content: { v: unknown } }[] = [];
let refusals = 0;
const base = stayInChargeWorkSources({ limited: false });
let work: SessionWorkSources = base;
/** What the page is given after `work` changed. */
let showWork: () => void = () => {};
function Work({ children }: { children: React.ReactNode }) {
    const [, again] = React.useReducer((count: number) => count + 1, 0);
    showWork = again;
    return <SessionWorkSourcesProvider value={work}>{children}</SessionWorkSourcesProvider>;
}
/** A step of a Workflow among the person's own chats. */
let step = false;
const workOf = (facts: Partial<SessionWorkSources['projection']>): SessionWorkSources => ({ ...base, projection: { ...base.projection,
    sessions: base.projection.sessions.filter(({ open }) => open.kind === 'session' && ['page', 'tests'].includes(open.sessionId)), ...facts } });
const jobRef = { kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: 'home', id: 'job' } } as const;
const withSavedJob = (sources: SessionWorkSources): SessionWorkSources => ({ ...sources, taskItems: { sessionId: 'lead', scope: { serverId: 'home', accountId: 'account_a' },
    items: { linkedRefs: [jobRef], items: new Map([[buildWorkBoardItemKeyV1(jobRef), { title: 'Gift cards', task: { address: { ownerAccountId: 'account_a', taskId: 'job' },
        savedTaskHandover: { leadSessionId: 'lead', expectedVersion: 4 } } }]]) } } as unknown as SessionWorkSources['taskItems'] });
const piece = (key: string, title: string, group: WorkPiece['group']): WorkPiece => ({ kind: 'piece', key, title, group,
    ref: { taskId: key } as unknown as WorkPiece['ref'], workerKeys: [], phase: null, picture: null });

beforeEach(async () => {
    await loadSyncSingletonForTests();
    previous = getStorage().getState();
    retireActiveServerAccountScopeLifetime();
    moved.clear();
    told.length = 0;
    lostAnswers = 0;
    written.length = 0;
    refusals = 0;
    step = false;
    work = workOf({});
    editJob.mockReset().mockResolvedValue({ ok: true, result: { status: 'applied' } });
    vi.mocked(Modal.show).mockClear();
    const request = createSessionReadBatchFetchBoundary(async (url, init) => {
        const { pathname: path, searchParams } = new URL(String(url));
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            const features = createRootLayoutFeaturesResponse();
            features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
            return Response.json(features);
        }
        if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
        if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'account_a' });
        const helper = /^\/v1\/sessions\/(page|tests)\/manager$/.exec(path)?.[1];
        if (helper) {
            const input = JSON.parse(String(init?.body)) as { managerSessionId: string };
            if (refusals > 0) { refusals -= 1; return Response.json({ error: 'unavailable' }, { status: 503 }); }
            moved.set(helper, input);
            return Response.json({ ok: true, sessionId: helper, managerSessionId: input.managerSessionId, attachedAt: 1 });
        }
        const row = /^\/v2\/sessions\/lead\/messages\/by-local-id\/(.+)$/.exec(path)?.[1];
        if (row) {
            const kept = written.find(({ localId }) => localId === decodeURIComponent(row));
            return kept ? Response.json({ message: { id: 'line', seq: 1, localId: kept.localId, createdAt: 1, updatedAt: 1, content: kept.content } }) : Response.json({}, { status: 404 });
        }
        if (/^\/v2\/sessions\/[^/]+\/messages$/.test(path) && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as (typeof written)[number];
            written.push({ url: path, localId: body.localId, content: body.content });
            return Response.json({ didWrite: true, message: { id: 'line', seq: 1, localId: body.localId, createdAt: 1 } });
        }
        if (path === '/v2/sessions/next-lead/pending' && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as { localId: string; requestedAction: unknown; content: unknown };
            told.push({ localId: body.localId, content: body.content });
            if (lostAnswers-- > 0) throw new TypeError('Failed to fetch');
            return Response.json({ requestedAction: body.requestedAction, pending: { localId: body.localId }, didWrite: true });
        }
        if (path === '/v2/sessions') {
            const second = searchParams.get('cursor') === 'page-2';
            return Response.json({ nextCursor: second ? null : 'page-2', hasNext: !second,
                sessions: (second ? [...(step ? ['step'] : []), 'next-lead'] : ['lead', 'page', 'tests']).map(id => ({
                    ...createCompactSessionListRowFixture(createPlainSessionByIdResponseFixture(createSessionFixture({ id })).session), ...(id === 'step' ? { origin: { kind: 'run_step', runId: 'run' } } : {}) })) });
        }
        const stored = path.startsWith('/v2/sessions/') ? getStorage().getState().sessions[path.split('/').at(-1)!] : undefined;
        return Response.json(stored ? createPlainSessionByIdResponseFixture(stored) : {});
    });
    account = await restoreServerAccountForTest({ serverUrl: 'https://hand-over.test', accountId: 'account_a', request });
    getStorage().setState({ profileScope: { serverId: account.home.id, accountId: 'account_a' }, sessions: Object.fromEntries(
        [createSessionFixture({ id: 'lead', serverId: account.home.id }), createSessionFixture({ id: 'next-lead', serverId: account.home.id, accessLevel: 'edit' }),
            ...['page', 'tests'].map(id => createSessionFixture({ id, serverId: account.home.id, manager: { sessionId: 'lead' } }))].map(session => [session.id, session])) });
    const state = getStorage().getState();
    if (!state.settingsScope) throw new Error('Expected the settings of this Home');
    state.applySettingsForScope(state.settingsScope, state.settings, 1);
});
afterEach(async () => { standardCleanup(); await account?.dispose(); retireActiveServerAccountScopeLifetime(); getStorage().setState(previous, true); });

async function handOver(before?: (screen: Awaited<ReturnType<typeof renderScreen>>) => Promise<void>, offered = ['next-lead']) {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Account of this chat');
    const screen = await renderScreen(<HandOverPage sessionId="lead" lifetime={lifetime} scopeId={null} />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>
            <Work>{children}</Work></InjectedAuthProvider>,
    });
    // The cards are placed once the page knows its width.
    await act(async () => { screen.findByTestId('hand-over')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 704, height: 600 } } }); });
    await screen.pressByTestIdAsync('hand-over-choose');
    const chooser = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props as {
        readPage: SessionSelectionPageReader; onSelectSession: (choice: { sessionId: string }) => void;
    };
    // The next lead stands on the second page: a chat this App hasn't loaded yet can still be found.
    const signal = new AbortController().signal;
    const first = await chooser.readPage.read(null, signal);
    const second = await chooser.readPage.read(first.nextCursor, signal);
    expect([...first.rows, ...second.rows].map(row => row.address.sessionId)).toEqual(offered);
    await act(async () => { chooser.onSelectSession({ sessionId: 'next-lead' }); });
    vi.mocked(Modal.show).mockClear();
    await before?.(screen);
    await screen.pressByTestIdAsync('hand-over-go');
    return screen;
}

it('hands every helper over and tells the new lead after one press, without asking again for each helper', async () => {
    const { sessions } = work.projection;
    // A step of a Workflow answers to its run: it isn't counted and doesn't move.
    work = workOf({ sessions: [...sessions, { ...sessions[0]!, key: 'session:photos', title: 'Take the photos', runStep: true, open: { kind: 'session', sessionId: 'photos' } }] });
    await handOver(async screen => { expect(screen.getTextContent()).not.toContain('Take the photos'); expect(screen.findByTestId('hand-over:helper:tests')).not.toBeNull(); expect(screen.findByTestId('hand-over:helper:photos')).toBeNull(); });
    await vi.waitFor(() => expect([...moved.keys()].sort()).toEqual(['page', 'tests']), SLOW);
    expect([...moved.values()]).toEqual(Array(2).fill(expect.objectContaining({ managerSessionId: 'next-lead', expectedManagerSessionId: 'lead' })));
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(Modal.show).not.toHaveBeenCalled();
});

it('asks once more when the answer about the note got lost, and never writes a second note', async () => {
    lostAnswers = 1;
    const screen = await handOver();
    await vi.waitFor(() => expect(told).toHaveLength(2), SLOW);
    expect(told[1]).toEqual(told[0]);
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:message:again')).toBeNull(), SLOW);
});

it('keeps the name of the note when the person tries again', async () => {
    lostAnswers = 2;
    const screen = await handOver();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:message:again')).not.toBeNull(), SLOW);
    await screen.pressByTestIdAsync('hand-over:message:again');
    await vi.waitFor(() => expect(told).toHaveLength(3), SLOW);
    expect(new Set(told.map(note => note.localId)).size).toBe(1);
});

it('tells the new lead the summary as the person left it, and draws only what there is', async () => {
    work = workOf({ pieces: [piece('front', 'Front page', 'done'), piece('mail', 'The mail', 'working')] });
    const screen = await handOver(async shown => {
        expect(['goal', 'back', 'todo', 'question'].filter(key => shown.findByTestId(`hand-over:${key}`))).toEqual(['back', 'todo']);
        await shown.pressByTestIdAsync('hand-over:helper:tests');
        await shown.pressByTestIdAsync('hand-over-summary');
        const field = shown.findByTestId('hand-over-message')!;
        expect(field.props.value).toContain('The mail');
        await act(async () => { field.props.onChangeText('Go on with the mail.'); });
    });
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect([...moved.keys()]).toEqual(['page']);
    expect(JSON.stringify(told[0]!.content)).toContain('Go on with the mail.');
    // What was handed over stays on the page, and the new lead can be opened from it.
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-open')).not.toBeNull(), SLOW);
    expect(screen.findByTestId('hand-over:back')).not.toBeNull();
});

it('gives the saved job to the new lead first, and lets the rest follow', async () => {
    work = withSavedJob(work);
    await handOver();
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(editJob.mock.calls.map(([input]) => input)).toEqual([{ ownerAccountId: 'account_a', taskId: 'job', expectedVersion: 4, expectedLeadSessionId: 'lead',
        fields: { assignee: { kind: 'session', sessionId: 'next-lead' } } }]);
    expect([...moved.keys()].sort()).toEqual(['page', 'tests']);
});

it('keeps everybody here and sends no note when the saved job is refused, and can be pressed again', async () => {
    work = withSavedJob(work);
    editJob.mockResolvedValueOnce({ ok: true, result: { status: 'refused', reason: 'task_lead_changed' } });
    const screen = await handOver();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:job')).not.toBeNull(), SLOW);
    expect(moved.size).toBe(0);
    expect(told).toHaveLength(0);
    await screen.pressByTestIdAsync('hand-over:job:again');
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(moved.size).toBe(2);
});

it('doesn’t offer a step of a Workflow: its Work leads nobody', async () => {
    step = true;
    await handOver();
});

it('hands nothing over while the saved Tasks can’t be read, and everything once they are', async () => {
    const unread = (nativeTasksRead: 'loading' | 'failed') => ({ ...work, taskItems: { sessionId: 'lead', scope: { serverId: 'home', accountId: 'account_a' },
        items: { linkedRefs: [], items: new Map(), complete: false, settled: true, nativeTasksRead, refresh: () => { work = withSavedJob(workOf({})); showWork(); } }, links: [] } }) as unknown as SessionWorkSources;
    work = unread('failed');
    await handOver(async screen => {
        expect(screen.findByTestId('hand-over-go')!.props.disabled).toBe(true);
        expect(screen.findByTestId('hand-over:tasks')).not.toBeNull();
        await act(async () => { work = unread('loading'); showWork(); });
        expect(screen.findByTestId('hand-over-go')!.props.disabled).toBe(true);
        await act(async () => { work = unread('failed'); showWork(); });
        await screen.pressByTestIdAsync('hand-over:tasks:again');
        expect(screen.findByTestId('hand-over:tasks')).toBeNull();
    });
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(editJob).toHaveBeenCalledTimes(1);
    expect(moved.size).toBe(2);
});

it('hands a saved job over where no helper is left', async () => {
    work = withSavedJob(workOf({ sessions: [] }));
    await handOver(undefined, ['page', 'tests', 'next-lead']);
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(editJob).toHaveBeenCalledTimes(1);
    expect(moved.size).toBe(0);
});

it.each([['a helper alone', false], ['a saved job', true]])('keeps one line in the old chat about who leads now, with %s', async (_name, saved) => {
    if (saved) work = withSavedJob(work); else refusals = 1;
    const screen = await handOver();
    await vi.waitFor(() => expect(written).toHaveLength(1), SLOW);
    if (!saved) {
        // One helper did not go over at first: handing it over later is the same hand over.
        const again = screen.findAll(node => typeof node.type === 'string' && /^hand-over:.*:again$/.test(String(node.props.testID)))[0];
        await screen.pressByTestIdAsync(String(again!.props.testID));
        await vi.waitFor(() => expect(moved.size).toBe(2), SLOW);
    }
    await screen.unmount();
    expect(written.map(({ url }) => url)).toEqual(['/v2/sessions/lead/messages']);
    const record = RawRecordSchema.parse(written[0]!.content.v);
    if (record.role !== 'agent' || record.content.type !== 'event' || record.content.data.type !== 'message') throw new Error('Expected a line of the chat');
    expect(record.content.data.message).toContain('leads from now on');
    const reopened = await renderScreen(<TranscriptEventRow event={record.content.data} messageId="line" sessionId="lead" serverId={account.home.id} createdAt={new Date(2026, 0, 2, 14, 32).getTime()} />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
    expect(reopened.getTextContent()).toMatch(/leads since .*2:32/);
});
