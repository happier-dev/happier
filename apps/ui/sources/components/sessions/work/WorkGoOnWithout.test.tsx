import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// The calls that leave for the Home.
const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: () => Object.assign(execute, { confirmed: execute }) }));
installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
    // The message itself is what is checked here.
    text: () => vi.importActual<typeof import('@/text')>('@/text'),
});
installDisconnectedServerSocketBoundary();

const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { SessionWorkBoard } = await import('./SessionWorkBoard');
const { projectWorkPieces } = await import('./workPieces');
const { projectWork } = await import('./workProjection');
const { WorkStopsProvider } = await import('./workStops');

import type { WorkItem } from './workProjection';

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let initial: ReturnType<typeof storage.getState>;
let delivered: { to: string; message: string }[];
/** Who refuses its first message. */
let refuses: string | null;
/** The piece everybody waits for came back. */
let formDone: boolean;
/** One of the agents can't be written to. */
let oneIsClosed: boolean;
let changed: () => void = () => {};

beforeEach(async () => {
    delivered = []; refuses = 'reviewer'; formDone = false; oneIsClosed = false;
    execute.mockReset().mockImplementation(async (action: string, input: {
        sessionId: string | { addresses: { serverId: string; sessionId: string }[] }; recipient?: { runId: string }; message: string; localId: string;
    }) => {
        if (action !== SESSION_MESSAGE_SEND_ACTION_ID_V1) return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
        const answer = (to: string) => {
            const refused = to === refuses && !delivered.some(row => row.to === to);
            delivered.push({ to, message: input.message });
            return refused ? { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } : { ok: true, result: { status: 'accepted', localId: input.localId } };
        };
        return typeof input.sessionId === 'string' ? answer(input.recipient?.runId ?? input.sessionId)
            : { ok: true, result: { kind: 'fanout', results: input.sessionId.addresses.map(target => ({ target, result: answer(target.sessionId) })) } };
    });
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://work-go-without.test', serverIdentityId: 'srv_work_go_without', accountId: 'nora',
        request: createSessionReadBatchFetchBoundary(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v2/sessions/cart') return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                id: 'cart', active: true, metadataVersion: 1, metadata: { flavor: 'codex', machineId: 'mac', path: '/work/shop', host: 'mac' },
            }) });
            return Response.json({}, { status: 404 });
        }),
    });
    initial = storage.getState();
    storage.setState({ sessionListRowsByServerId: {}, sessions: { lead: createSessionFixture({ id: 'lead', serverId: connection.serverId }) } });
});
afterEach(async () => {
    await standardCleanup();
    retirePresentationNotice();
    storage.setState(initial, true);
    await connection.dispose();
});

/** One Session and two Runs came back from a piece that can't go on before the form is there; one of them holds two. */
function readWork() {
    const { serverId } = connection;
    const agent = (id: string, run: boolean): WorkItem => ({
        key: id, title: id, agentId: 'codex', kind: run ? 'background_run' : 'session', settled: true,
        facts: [], level: 0, parentKey: null, progress: null, status: { bucket: 'finished', state: 'ready', tone: 'neutral', attentionType: null, word: 'Ready' },
        open: run ? { kind: 'agent_activity', entryId: id, subagentId: null, runId: id } : { kind: 'session', sessionId: id },
        ...(oneIsClosed && id === 'reviewer' ? {} : { changeAddress: { leadSessionId: 'lead', expectedAccountId: 'nora', target: run ? { serverId, sessionId: 'lead', runId: id } : { serverId, sessionId: id } } }),
    });
    const sessions = [agent('cart', false)];
    const backgroundRuns = [agent('scribe', true), agent('reviewer', true)];
    const ref = (taskId: string) => ({ kind: 'task' as const, ownerAccountId: 'nora', taskId });
    const empty = projectWork({ sessionId: 'lead', managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set(), reportSessions: [], agentEntries: [], describeAgentStatus: entry => entry.status, describeProgress: () => '' });
    const pieces = projectWorkPieces([
        { ref: ref('form'), title: 'Address form', classification: { state: formDone ? 'completed' : 'unstarted' } },
        ...[['Cart', 'cart'], ['Delivery', 'scribe'], ['Payment', 'reviewer'], ['Receipt', 'reviewer']].map(([title, worker]) => ({
            ref: ref(title!), title: title!, workerKeys: [worker!], blockedBy: [{ ownerAccountId: 'nora', taskId: 'form' }],
            classification: { state: 'started' as const, readiness: formDone ? { ready: true as const } : { ready: false as const, reason: 'blocker_not_terminal' as const, blockerTaskId: 'form' } },
        })),
    ] as Parameters<typeof projectWorkPieces>[0], [...sessions, ...backgroundRuns]);
    return { ...empty, ...pieces, sessions, backgroundRuns };
}
function Work() {
    const [, again] = React.useReducer((count: number) => count + 1, 0);
    changed = again;
    const projection = readWork();
    const binding = { scope: { serverId: connection.serverId, accountId: 'nora' }, isCurrent: () => true } as React.ComponentProps<typeof WorkStopsProvider>['binding'];
    const [held] = React.useState(binding);
    return <WorkStopsProvider sessionId="lead" binding={held} rows={new Map([...projection.sessions, ...projection.backgroundRuns].map(item => [item.key, item]))}>
        <SessionWorkBoard projection={projection} layout="stacked" onOpenItem={() => {}} />
    </WorkStopsProvider>;
}
const open = () => renderScreen(<Work />, {
    wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider> });

it('tells each agent once to go on without what all wait for, tries only the one that refused again, and stays until they go on', async () => {
    const screen = await open();
    const card = () => screen.findByTestId('session-work-waiting-together');
    expect(screen.getTextContent()).toContain('Waits for Address form');
    expect(delivered).toEqual([]);

    await screen.pressByTestIdAsync('session-work-go-without');
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('session-work-go-without-retry')).not.toBeNull(), { timeout: 30_000 }); });
    // Two pieces at one agent are one message.
    expect([...delivered].sort((a, b) => a.to.localeCompare(b.to))).toEqual(['cart', 'reviewer', 'scribe'].map(to => ({ to, message: 'Go on without Address form.' })));
    expect(screen.findByTestId('session-work-go-without')).toBeNull();
    expect(screen.getTextContent(screen.findHostByTestId('session-work-go-without-note')!)).toContain('1 not sent');
    expect(readPresentationNotices()).toEqual([]);

    await screen.pressByTestIdAsync('session-work-go-without-retry');
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('session-work-go-without-retry')).toBeNull(), { timeout: 30_000 }); });
    expect(delivered.slice(3)).toEqual([{ to: 'reviewer', message: 'Go on without Address form.' }]);
    expect(card()).not.toBeNull();
    // That everybody was reached is said once, in the App's notice, and no longer on the card.
    expect(readPresentationNotices().map(({ message }) => message)).toEqual(['Those 4 go on without Address form']);
    expect(screen.findByTestId('session-work-go-without-note')).toBeNull();

    formDone = true;
    await act(async () => { changed(); });
    expect(card()).toBeNull();
}, 60_000);

it('offers it only where a message reaches every one of these pieces', async () => {
    oneIsClosed = true;
    const screen = await open();
    expect(screen.findByTestId('session-work-waiting-together')).not.toBeNull();
    expect(screen.findByTestId('session-work-go-without')).toBeNull();
});
