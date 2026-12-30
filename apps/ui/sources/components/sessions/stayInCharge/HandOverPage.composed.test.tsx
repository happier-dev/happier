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
import { Modal } from '@/modal';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';

installDisconnectedServerSocketBoundary();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';

import { HandOverPage } from './HandOverPage';

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let previous: ReturnType<ReturnType<typeof getStorage>['getState']>;
const moved = new Map<string, unknown>();
const told: { localId: string; content: unknown }[] = [];
// The note passes through the real send, which reads the chat first.
const SLOW = { timeout: 15_000 };
let lostAnswers = 0;
const base = stayInChargeWorkSources({ limited: false });
let work: SessionWorkSources = base;
const workOf = (facts: Partial<SessionWorkSources['projection']>): SessionWorkSources => ({ ...base, projection: { ...base.projection,
    sessions: base.projection.sessions.filter(({ open }) => open.kind === 'session' && ['page', 'tests'].includes(open.sessionId)), ...facts } });
const piece = (key: string, title: string, group: WorkPiece['group']): WorkPiece => ({ kind: 'piece', key, title, group,
    ref: { taskId: key } as unknown as WorkPiece['ref'], workerKeys: [], phase: null, picture: null });

beforeEach(async () => {
    await loadSyncSingletonForTests();
    previous = getStorage().getState();
    retireActiveServerAccountScopeLifetime();
    moved.clear();
    told.length = 0;
    lostAnswers = 0;
    work = workOf({});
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
            moved.set(helper, input);
            return Response.json({ ok: true, sessionId: helper, managerSessionId: input.managerSessionId, attachedAt: 1 });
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
                sessions: (second ? ['next-lead'] : ['lead', 'page', 'tests']).map(id => createCompactSessionListRowFixture(createPlainSessionByIdResponseFixture(createSessionFixture({ id })).session)) });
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

async function handOver(before?: (screen: Awaited<ReturnType<typeof renderScreen>>) => Promise<void>) {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Account of this chat');
    const screen = await renderScreen(<HandOverPage sessionId="lead" lifetime={lifetime} scopeId={null} />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>
            <SessionWorkSourcesProvider value={work}>{children}</SessionWorkSourcesProvider></InjectedAuthProvider>,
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
    expect([...first.rows, ...second.rows].map(row => row.address.sessionId)).toEqual(['next-lead']);
    await act(async () => { chooser.onSelectSession({ sessionId: 'next-lead' }); });
    vi.mocked(Modal.show).mockClear();
    await before?.(screen);
    await screen.pressByTestIdAsync('hand-over-go');
    return screen;
}

it('hands every helper over and tells the new lead after one press, without asking again for each helper', async () => {
    await handOver();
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
