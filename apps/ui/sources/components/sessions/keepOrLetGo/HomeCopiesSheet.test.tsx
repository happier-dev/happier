import 'fake-indexeddb/auto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { Dimensions } from 'react-native';
import { BaseModal } from '@/modal/components/BaseModal';
import { ModalCardFrame } from '@/modal/components/card/ModalCardFrame';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { createMachineFixture, createPlainAccountEncryptionCurrentnessFixture, createPlainV2SessionRecordFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createMachineReadBatchResponseFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createCompactSessionListFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { Modal } from '@/modal';
import { ModalProvider } from '@/modal/ModalProvider';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { PlanHistorySection } from '@/components/settings/plans/PlanHistorySection';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { findDirectOriginals, readDirectHomeCopies } from '@/sync/domains/session/retention/directHomeCopies';
import { storage } from '@/sync/domains/state/storage';
import { SecretBoxEncryption } from '@/sync/encryption/encryptor';
import { t } from '@/text';

import { pageClaudeExternalSessionTranscript } from '../../../../../../packages/plugins/claude/src/agent/surfaces/sessions/external/transcript';
import { projectCodexExternalSessionTranscriptPageToAgent } from '../../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/models';
import { pageCodexExternalSessionTranscript } from '../../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/transcriptSource';

import { showHomeCopiesSheet } from './HomeCopiesSheet';
import { LeavingFoot } from './LeavingFoot';
import { LeavingSessionsProvider } from './leavingSessionsView';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

/** When the Sessions were made on the Home. */
const BEGAN = 1_760_000_000_000;
const MINUTE = 60_000;

/** A Session as the released 0.2 command line left it: one metadata document that names the Agent's own conversation. */
function direct02(id: string, facts: Partial<V2SessionRecord> = {}, codexSessionId?: string): V2SessionRecord {
    const { ownerMetadata: _owner, ...record } = createPlainV2SessionRecordFixture({ id, seq: 4 });
    return { ...record, metadataLayoutVersion: 0, currentStorageState: 'hosted', createdAt: BEGAN, metadata: JSON.stringify({
        path: '/home/mira/project', host: 'laptop', machineId: 'laptop-1', flavor: codexSessionId ? 'codex' : 'claude',
        ...(codexSessionId ? { codexSessionId } : { claudeSessionId: `remote-${id}` }),
        summary: { text: `Title of ${id}`, updatedAt: 1 },
        directSessionV1: { v: 1, providerId: codexSessionId ? 'codex' : 'claude', machineId: 'laptop-1', remoteSessionId: codexSessionId ?? `remote-${id}`,
            source: codexSessionId ? { kind: 'codexHome', home: 'user' } : { kind: 'claudeConfig', configDir: null, projectId: null }, linkedAtMs: 1 },
    }), ...facts } as V2SessionRecord;
}

let homeNumber = 0;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restoreActionLoader: (() => void) | undefined;
let listed: V2SessionRecord[];
let archived: V2SessionRecord[];
let deleted: string[];
/** What the computer answers for one conversation. */
type Page = Readonly<{ remoteSessionId: string; direction: string; cursor?: string }>;
let onComputer: (page: Page) => unknown;

/** What the person wrote in the Session, as the Home holds it; the shapes on both sides are what released 0.2 and Claude Code wrote. */
let onHome: Record<string, readonly unknown[]>;
let onHomePageFailure: (beforeSeq: number) => Response | undefined;
let homePageSize: number;
let onHomePage: (beforeSeq: number) => void;
let busyCopies: ReadonlySet<string>;
const ASKED = ['Please answer ONE', 'And again TWO'];
type HomeRow = Readonly<{ messageRole: string | null; content: unknown; sidechainId?: string }>;
const asked = (text: unknown) => ({ messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'cli', source: 'ui' } } } });
const answered = (messageRole: 'agent' | null = 'agent', text = 'Done.') => ({ messageRole, content: { t: 'plain', v: { role: 'agent',
    content: { type: 'acp', provider: 'claude', data: { type: 'message', message: text } } } } });
// cli-v0.2.29 buildStreamedTranscriptSegmentSnapshot.ts writes accumulated text in an ACP snapshot.
const streamedAnswer = (provider: 'claude' | 'codex', text: string): HomeRow => ({ messageRole: 'agent', content: { t: 'plain', v: {
    role: 'agent', content: { type: 'acp', provider, data: { type: 'message', message: text } },
    meta: { sentFrom: 'cli', source: 'cli', happierStreamSegmentV1: {
        v: 1, segmentKind: 'assistant', segmentLocalId: `${provider}-reply`, segmentState: 'complete',
        startedAtMs: BEGAN, updatedAtMs: BEGAN + MINUTE,
    } },
} } });
const homeTool = (): HomeRow => ({ messageRole: 'agent', content: { t: 'plain', v: { role: 'agent',
    content: { type: 'acp', provider: 'claude', data: { type: 'tool-call', callId: 'call-1', name: 'Read', input: { file_path: '/note' } } } } } });
/** A text stands for the question and its answer. */
const homeRows = (entries: readonly unknown[]) => entries
    .flatMap(entry => entry && typeof entry === 'object' && 'messageRole' in entry ? [entry as HomeRow] : [asked(entry), answered()])
    .map((row, index) => ({ ...row, id: `row-${index}`, seq: index + 1, localId: null, createdAt: index, updatedAt: index }));
let itemNumber = 0;
const item = (text: string, role = 'user', createdAtMs: number | null = BEGAN + MINUTE) => ({ id: `item-${++itemNumber}`, ...(createdAtMs === null ? {} : { createdAtMs }),
    raw: role === 'user' ? { role, content: { type: 'text', text } }
        : { role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: `item-${itemNumber}`, message: { role: 'assistant', content: [{ type: 'text', text }] } } } } });
const toolResult = () => ({ id: `item-${++itemNumber}`, createdAtMs: BEGAN + MINUTE, raw: { role: 'agent', content: { type: 'output', data: { type: 'user', uuid: `item-${itemNumber}`,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'ok' }] } } } } });
const page = (items: unknown[], older?: string) => ({ ok: true, items, hasMore: older !== undefined, ...(older ? { nextCursor: older } : {}) });

beforeEach(async () => {
    deleted = [];
    listed = [direct02('there'), direct02('gone'), createPlainV2SessionRecordFixture({ id: 'ordinary', seq: 4 }),
        // Only opened, never written to: the Home holds no message of it.
        direct02('only-opened', { seq: 0 }),
        direct02('stays-on-computer', { currentStorageState: 'machine_only' })];
    archived = [direct02('archived', { archivedAt: 2 })];
    onHome = {};
    onHomePageFailure = () => undefined;
    homePageSize = 1;
    onHomePage = () => {};
    busyCopies = new Set();
    onComputer = ({ remoteSessionId }) => remoteSessionId === 'remote-gone'
        ? { ok: false, errorCode: 'invalid_request', error: 'candidate_not_found' } : page(ASKED.flatMap(text => [item(text), item('Done.', 'agent')]));
    installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            const call = payload as { method: string; params: Page };
            return { ok: true, result: call.method.endsWith(`:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE}`)
                ? await onComputer(call.params) : { ok: false, errorCode: 'agent_unavailable', error: 'not asked here' } };
        });
    });
    restoreActionLoader = await installRealActionExecutorModuleLoader();
    await connectHome();
});

/** The Home answers for each copy by itself; it can be too busy for one of them. */
function withBusyCopies(serve: ReturnType<typeof createCompactSessionListFetchBoundary>): typeof serve {
    return async (input, init) => {
        const response = await serve(input, init);
        if (!response || new URL(String(input), 'https://copies.example.test').pathname !== '/v2/sessions/read-batch') return response;
        const { results } = await response.json() as { results: { sessionId: string }[] };
        return Response.json({ results: results.map(row => busyCopies.has(row.sessionId)
            ? { sessionId: row.sessionId, detail: { status: 503, body: { error: 'session_read_unavailable' } } } : row) });
    };
}

async function connectHome(secret?: Uint8Array) {
    const now = Date.now();
    const machine = createMachineFixture({ id: 'laptop-1', activeAt: now, updatedAt: now });
    // An encrypted Account can open a plain Machine shared by a different custodian.
    const published = secret ? createPlainSharedMachineRowFixture({ id: machine.id, custodianAccountId: 'other-account', machine })
        : MachinePublishedRowV1Schema.parse({ id: machine.id, storageMode: 'plain', seq: 0, createdAt: now, updatedAt: now,
            active: true, activeAt: now, revokedAt: null, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    const serverUrl = `https://copies-${++homeNumber}.example.test`;
    const currentness = secret
        ? createLegacyAccountEncryptionCurrentnessFixture({ secret }) : createPlainAccountEncryptionCurrentnessFixture();
    setSocketInitialCurrentnessBoundary(url => url === serverUrl && secret ? currentness : null);
    connection = await restoreServerAccountForTest({
        serverUrl, accountId: 'account-a',
        ...(secret ? { credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url') } } : {}),
        request: withBusyCopies(createCompactSessionListFetchBoundary(async (input, init) => {
            const url = new URL(String(input), 'https://copies.example.test');
            const path = url.pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (path === '/v1/account/encryption') return Response.json({ mode: secret ? 'e2ee' : 'plain', updatedAt: 1 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => id === published.id ? published : null);
            }
            if (path === '/v1/machines/laptop-1') return Response.json({ machine: published });
            if (path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (path === '/v2/sessions') return Response.json({ sessions: listed, nextCursor: null, hasNext: false });
            if (path === '/v2/sessions/archived') return Response.json({ sessions: archived, nextCursor: null, hasNext: false });
            const copy = /^\/v2\/sessions\/([^/]+)\/retention\/copy$/.exec(path)?.[1];
            if (copy && init?.method === 'DELETE') {
                deleted.push(copy);
                return Response.json({ success: true });
            }
            const messagesOf = /^\/v1\/sessions\/([^/]+)\/messages$/.exec(path)?.[1];
            if (messagesOf) {
                // The Home pages from the newest row back and keeps to the roles it is asked for.
                const before = Number(url.searchParams.get('beforeSeq') ?? Infinity);
                const roles = url.searchParams.get('roles')?.split(',');
                const scope = url.searchParams.get('scope');
                onHomePage(before);
                if (!roles || roles.includes('agent')) {
                    const override = onHomePageFailure(before);
                    if (override) return override;
                }
                const rows = homeRows(onHome[messagesOf] ?? ASKED).filter(row => row.seq < before
                    && (scope === 'all' || !row.sidechainId)
                    && (!roles || roles.includes(row.messageRole ?? 'user'))).reverse();
                if (url.searchParams.has('afterSeq')) return Response.json({ messages: rows.reverse(), hasMore: false });
                const hasMore = rows.length > homePageSize;
                return Response.json({ messages: rows.slice(0, homePageSize), hasMore,
                    nextBeforeSeq: hasMore ? rows[homePageSize - 1]!.seq : null });
            }
            const held = [...listed, ...archived].find(record => path === `/v2/sessions/${record.id}`);
            return held ? Response.json({ session: held }) : null;
        })),
    });
    storage.setState({ machineListByServerId: { [getActiveServerSnapshot().serverId]: [machine] } });
}

afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    restoreActionLoader?.();
});

async function renderFoot() {
    const account = captureActiveServerAccountScopeLifetime();
    if (!account) throw new Error('The test Account is not connected');
    // The Session list reads these rows in the product.
    await act(async () => { await readDirectHomeCopies(account, new AbortController().signal); });
    return renderScreen(<ModalProvider><LeavingSessionsProvider enabled><LeavingFoot /></LeavingSessionsProvider></ModalProvider>);
}

it('tells once about the copies from 0.2, and deletes only one whose conversation is on its computer', async () => {
    // The sheet is the question; a press on Delete is the answer.
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    const screen = await renderFoot();
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-foot')).not.toBeNull());

    await act(async () => { showHomeCopiesSheet(); });
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-there')).not.toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-archived')).not.toBeNull());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Couldn’t find all of it on'));
    // The only copy, an ordinary Session and one the Home holds nothing of are never offered.
    expect(screen.findByTestId('home-copies-delete-gone')).toBeNull();
    expect(screen.findByTestId('home-copies-row-ordinary')).toBeNull();
    expect(screen.findByTestId('home-copies-row-stays-on-computer')).toBeNull();
    expect(screen.findByTestId('home-copies-row-only-opened')).toBeNull();
    expect(deleted).toEqual([]);
    expect(screen.getTextContent()).toContain('You can’t undo this.');

    await screen.pressByTestIdAsync('home-copies-delete-there');
    await vi.waitFor(() => expect(deleted).toEqual(['there']));
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-all')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('home-copies-delete-all');
    await vi.waitFor(() => expect(deleted).toEqual(['there', 'archived']));
    expect(confirm).not.toHaveBeenCalled();
    // Only the copy that has to stay is left, so there is nothing more to ask.
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-done')).not.toBeNull());
    await screen.pressByTestIdAsync('home-copies-done');
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-foot')).toBeNull());
});

it('keeps the copies from the phone sheet and settles their notice', async () => {
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
    try {
        const screen = await renderFoot();
        try {
            await act(async () => { showHomeCopiesSheet(); });
            await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-there')).not.toBeNull());
            expect(screen.findAllByType(ModalCardFrame).some(frame => frame.props.presentation === 'sheet')).toBe(true);
            expect(screen.findByTestId('home-copies-keep')).not.toBeNull();
            await screen.pressByTestIdAsync('home-copies-keep');
            await vi.waitFor(() => expect(screen.findByTestId('home-copies-foot')).toBeNull());
            await vi.waitFor(() => expect(screen.findAllByType(BaseModal).some(modal => modal.props.visible)).toBe(false));
            expect(deleted).toEqual([]);
        } finally { await screen.unmount(); }
    } finally { dimensions.mockRestore(); }
});

it('leads from Settings to a copy whose Session is archived, which the notice cannot know', async () => {
    listed = [createPlainV2SessionRecordFixture({ id: 'ordinary', seq: 4 })];
    const screen = await renderScreen(<ModalProvider><PlanHistorySection /></ModalProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('plan-home-copies')).not.toBeNull());

    await screen.pressByTestIdAsync('plan-home-copies');
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-archived')).not.toBeNull());
    await screen.pressByTestIdAsync('home-copies-delete-archived');
    await vi.waitFor(() => expect(deleted).toEqual(['archived']));
});

it('shows no row in Settings to a person without such copies', async () => {
    listed = [createPlainV2SessionRecordFixture({ id: 'ordinary', seq: 4 })];
    archived = [createPlainV2SessionRecordFixture({ id: 'ordinary-archived', seq: 4, archivedAt: 2 })];
    const account = captureActiveServerAccountScopeLifetime()!;
    const screen = await renderScreen(<ModalProvider><PlanHistorySection /></ModalProvider>);
    await act(async () => { await readDirectHomeCopies(account, new AbortController().signal); });
    expect(screen.findByTestId('plan-local-history')).not.toBeNull();
    expect(screen.findByTestId('plan-home-copies')).toBeNull();
});

it('offers nothing to delete while the computer cannot be asked, and stays away once dismissed', async () => {
    onComputer = () => { throw new Error('The computer is off'); };
    const screen = await renderFoot();
    await act(async () => { showHomeCopiesSheet(); });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('can’t be reached'));
    expect(screen.findByTestId('home-copies-delete-there')).toBeNull();

    // Turned on again: the sheet asks once more, without being closed.
    onComputer = () => page(ASKED.flatMap(text => [item(text), item('Done.', 'agent')]));
    await screen.pressByTestIdAsync('home-copies-retry');
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-there')).not.toBeNull());

    await screen.pressByTestIdAsync('home-copies-foot-dismiss');
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-foot')).toBeNull());
    await screen.unmount();
    const again = await renderFoot();
    expect(again.findByTestId('home-copies-foot')).toBeNull();
});

it('keeps the only copy reviewable when a Home read fails, including just before removal', async () => {
    listed = [direct02('there')];
    archived = [];
    onHome = { there: [asked(ASKED[0]), homeTool(), answered(), homeTool()] };
    onHomePageFailure = () => new Response(null, { status: 503 });
    const screen = await renderFoot();
    const retry = () => screen.findAll(node => typeof node.type === 'string'
        && node.props.accessibilityLabel === t('common.retry')
        && typeof (node.props.onPress ?? node.props.onClick) === 'function').at(-1);

    await vi.waitFor(() => expect(screen.findByTestId('home-copies-foot-review')).not.toBeNull());
    await screen.pressByTestIdAsync('home-copies-foot-review');
    await vi.waitFor(() => expect(retry()).toBeDefined());
    expect(screen.findByTestId('home-copies-done')).toBeNull();
    expect(screen.findByTestId('home-copies-delete-there')).toBeNull();
    await screen.pressByTestIdAsync('modal-card-close');
    await vi.waitFor(() => expect(screen.findAllByType(BaseModal).some(modal => modal.props.visible)).toBe(false));

    await screen.pressByTestIdAsync('home-copies-foot-review');
    await vi.waitFor(() => expect(retry()).toBeDefined());
    onHomePageFailure = () => undefined;
    const retryButton = retry()!;
    await act(async () => { await (retryButton.props.onPress ?? retryButton.props.onClick)(); });
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-there')).not.toBeNull());

    // A later answer page can fail even after the first page was read successfully.
    onHomePageFailure = beforeSeq => beforeSeq === 4 ? new Response(null, { status: 503 }) : undefined;
    await screen.pressByTestIdAsync('home-copies-delete-there');
    await vi.waitFor(() => {
        expect(screen.findByTestId('home-copies-row-there')).not.toBeNull();
        expect(screen.findByTestId('home-copies-delete-there')).not.toBeNull();
        expect(screen.findByTestId('home-copies-done')).toBeNull();
    });
    expect(deleted).toEqual([]);
});

it('offers Retry when the Home cannot open one of the copies just now', async () => {
    listed = [direct02('there'), direct02('busy')];
    archived = [];
    const screen = await renderFoot();
    const retry = () => screen.findAll(node => typeof node.type === 'string'
        && node.props.accessibilityLabel === t('common.retry')
        && typeof (node.props.onPress ?? node.props.onClick) === 'function').at(-1);

    await vi.waitFor(() => expect(screen.findByTestId('home-copies-foot-review')).not.toBeNull());
    busyCopies = new Set(['busy']);
    await screen.pressByTestIdAsync('home-copies-foot-review');
    await vi.waitFor(() => expect(retry()).toBeDefined());
    expect(screen.findByTestId('home-copies-done')).toBeNull();

    busyCopies = new Set();
    const retryButton = retry()!;
    await act(async () => { await (retryButton.props.onPress ?? retryButton.props.onClick)(); });
    await vi.waitFor(() => {
        expect(screen.findByTestId('home-copies-delete-there')).not.toBeNull();
        expect(screen.findByTestId('home-copies-delete-busy')).not.toBeNull();
    });
    expect(deleted).toEqual([]);
});

it('protects a copy encrypted under a lost key and lets the other copy be deleted', async () => {
    const secret = new Uint8Array(32).fill(17);
    const currentKey = new SecretBoxEncryption(secret);
    const lostKey = new SecretBoxEncryption(new Uint8Array(32).fill(19));
    const seal = async (value: unknown, key: SecretBoxEncryption) => encodeBase64((await key.encrypt([value]))[0]!);
    const encryptCopy = async (id: string, key: SecretBoxEncryption) => {
        const session = direct02(id);
        const rows = [asked(ASKED[0]), answered()];
        onHome[id] = await Promise.all(rows.map(async row => ({
            messageRole: row.messageRole,
            content: { t: 'encrypted', c: await seal(row.content.v, key) },
        })));
        return { ...session, encryptionMode: 'e2ee' as const,
            metadata: await seal(JSON.parse(session.metadata!), currentKey) };
    };

    await connection?.dispose();
    listed = [await encryptCopy('locked', lostKey), await encryptCopy('there', currentKey)];
    archived = [];
    await connectHome(secret);

    const screen = await renderFoot();
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-foot-review')).not.toBeNull());
    await screen.pressByTestIdAsync('home-copies-foot-review');
    await vi.waitFor(() => {
        expect(screen.getTextContent()).not.toContain(t('keepOrLetGo.homeCopies.loadFailed'));
        expect(screen.findByTestId('home-copies-delete-there')).not.toBeNull();
    });
    expect(screen.findByTestId('home-copies-row-locked')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Couldn’t find all of it on');
    expect(screen.findByTestId('home-copies-delete-locked')).toBeNull();

    await screen.pressByTestIdAsync('home-copies-delete-there');
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-done')).not.toBeNull());
    expect(screen.findByTestId('home-copies-row-locked')).not.toBeNull();
    expect(screen.findByTestId('home-copies-delete-locked')).toBeNull();
    expect(screen.findByTestId('home-copies-retry')).toBeNull();
    expect(deleted).toEqual(['there']);
});

it('offers a copy only where everything the person wrote is in the conversation the Session is linked to', async () => {
    const [ONE, TWO] = ASKED as [string, string];
    const cases: Record<string, Readonly<{ home?: readonly unknown[]; computer: readonly (string | ReturnType<typeof item> | ReturnType<typeof toolResult>)[]; deletable: boolean }>> = {
        whole: { computer: ASKED, deletable: true },
        // Taken over: the conversation began days before the Session, and the Home holds only what came after.
        'taken-over': { home: [TWO], computer: [item(ONE, 'user', BEGAN - 9_000 * MINUTE), item('Done.', 'agent', BEGAN - 9_000 * MINUTE), TWO], deletable: true },
        // Taken over, and the Home was given the old part too: written before the Session, so it isn't proven.
        'taken-over-with-the-old-part': { computer: [item(ONE, 'user', BEGAN - 9_000 * MINUTE), item('Done.', 'agent', BEGAN - 9_000 * MINUTE), TWO], deletable: false },
        // The computer's clock runs a little behind.
        'clock-behind': { computer: ASKED.flatMap(text => [item(text, 'user', BEGAN - 2 * MINUTE), item('Done.', 'agent', BEGAN - 2 * MINUTE)]), deletable: true },
        undated: { computer: ASKED.flatMap(text => [item(text, 'user', null), item('Done.', 'agent', null)]), deletable: false },
        // `/clear` began a new conversation and the Session was linked to that one; the Home kept both parts.
        cleared: { computer: [TWO], deletable: false },
        // The first question was stopped before any answer, then `/clear`, then the same words again.
        'cleared-before-answer': { home: [ONE, ONE], computer: [ONE], deletable: false },
        // `/resume` picked an older conversation and went on there.
        resumed: { computer: ['Something from last week', TWO], deletable: false },
        // Begun with "hi"; the older conversation picked with `/resume` has a "hi" as well.
        'resumed-same-words': { home: ['hi', TWO], computer: [item('hi', 'user', BEGAN - 9_000 * MINUTE), item('Done.', 'agent', BEGAN - 9_000 * MINUTE), TWO], deletable: false },
        // The last answer is on the Home only, with and without a role on its row.
        'last-answer-cut': { computer: [ONE, item(TWO)], deletable: false },
        'last-answer-cut-no-role': { home: [ONE, asked(TWO), answered(null)], computer: [ONE, item(TWO)], deletable: false },
        // An earlier answer is on the Home only, with and without a role on its row, or before a later question.
        'first-answer-missing': { computer: [item(ONE), TWO], deletable: false },
        'first-answer-missing-no-role': { home: [asked(ONE), answered(null), TWO], computer: [item(ONE), TWO], deletable: false },
        'middle-answer-missing': { home: [ONE, 'And then', TWO], computer: [ONE, item('And then'), TWO], deletable: false },
        // Tool work isn't the answer the Home holds.
        'only-tool-work': { computer: [item(ONE), toolResult(), TWO], deletable: false },
        'only-tool-work-at-the-end': { computer: [ONE, item(TWO), toolResult()], deletable: false },
        'tool-work-before-the-answer': { computer: [item(ONE), toolResult(), item('Done.', 'agent'), TWO], deletable: true },
        // The same words once more, later, don't make up for it.
        'asked-again-later': { home: [ONE, asked(TWO)], computer: [item(ONE), TWO, item(TWO)], deletable: false },
        // The Agent wrote the end of an answer while two messages waited, and got both as one.
        'waiting-sent-as-one': { home: [ONE, asked('And then'), TWO], computer: [ONE, `And then\n${TWO}`], deletable: true },
        // The first of the two was stopped, so nobody answered it on either side.
        'stopped-then-asked-again': { home: [asked(ONE), TWO], computer: [item(ONE), TWO], deletable: true },
        // Stopped before any answer: there is none to miss.
        'never-answered': { home: [ONE, asked(TWO)], computer: [ONE, item(TWO)], deletable: true },
        // Typed in the terminal with a picture: 0.2 stored the person's words in the shape of the Agent's output.
        'text-and-picture': { home: [ONE, { messageRole: 'user', content: { t: 'plain', v: { role: 'agent', content: { type: 'output', data: { type: 'user', uuid: 'picture',
            message: { role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] } } } } } }, TWO],
        computer: [ONE, TWO], deletable: false },
        'cut-at-the-end': { computer: [ONE], deletable: false },
        'other-order': { computer: [TWO, ONE], deletable: false },
        // Lines put around the text, other line ends, and two waiting messages sent as one.
        wrapped: { home: [asked('First line\r\nsecond line '), TWO], computer: [`<note>\nfrom the phone\n</note>\nFirst line\nsecond line\n${TWO}`], deletable: true },
        'only-inside-a-word': { home: ['ok'], computer: ['Have a look at the book, ok?'], deletable: false },
        'slash-command': { home: [ONE, '/compact'], computer: [ONE, '<command-name>/compact</command-name>'], deletable: false },
        'only-an-attachment': { home: [ONE, ''], computer: [ONE, '[Image]'], deletable: false },
        // Neither side can say what this was, so the two marks for it must not count as the same text.
        unreadable: { home: [ONE, { no: 'text' }], computer: [ONE, '[Unparsed user message]'], deletable: false },
        // An Agent that can only be read backwards from the end.
        backwards: { computer: ASKED, deletable: true },
    };
    listed = Object.keys(cases).map(id => direct02(id));
    archived = [];
    onHome = Object.fromEntries(Object.entries(cases).flatMap(([id, { home }]) => home ? [[id, home]] : []));
    onComputer = ({ remoteSessionId, direction, cursor }) => {
        const id = remoteSessionId.replace('remote-', '');
        const items = cases[id]!.computer.flatMap(entry => typeof entry === 'string' ? [item(entry), item('Done.', 'agent')] : [entry]);
        if (id === 'backwards') return direction === 'newer' ? { ok: false, errorCode: 'agent_unavailable', error: 'unsupported' }
            : cursor ? page(items.slice(0, 2)) : page(items.slice(2), 'older-page');
        // One item a page, from the beginning.
        const at = Number(cursor ?? 0);
        return page([items[at]], at + 1 < items.length ? String(at + 1) : undefined);
    };
    const screen = await renderFoot();
    await act(async () => { showHomeCopiesSheet(); });
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-all')?.props.disabled).toBe(false));
    const offered = Object.keys(cases).filter(id => screen.findByTestId(`home-copies-delete-${id}`));
    expect(offered).toEqual(Object.keys(cases).filter(id => cases[id]!.deletable));
});

it('compares the answers too before offering Direct copies for removal', async () => {
    const [one, two] = ASKED as [string, string];
    const home = [asked(one), answered('agent', 'First answer.'), homeTool(), answered('agent', 'Second answer.'), two];
    const matching = [item(one), item('First answer.', 'agent'), toolResult(), item('Second answer.', 'agent'), item(two), item('Done.', 'agent')];
    const cases = {
        matching: { home, computer: matching, expected: 'found' },
        retargeted: { home, computer: [item(one), item('Start over.', 'agent'), item(two), item('Try later.', 'agent')], expected: 'missing' },
        'first-of-several': { home, computer: [matching[0], item('A different first answer.', 'agent'), ...matching.slice(2)], expected: 'missing' },
        reordered: { home, computer: [matching[0], matching[3], matching[2], matching[1], ...matching.slice(4)], expected: 'missing' },
        omitted: { home, computer: [matching[0], ...matching.slice(2)], expected: 'missing' },
        'inside-a-line': { home, computer: [matching[0], item('Quoted: First answer.', 'agent'), ...matching.slice(2)], expected: 'missing' },
        'after-another-prompt': { home: [asked(one), answered('agent', 'First answer.')],
            computer: [matching[0], item('Different prompt'), matching[1]], expected: 'missing' },
        'after-an-undated-prompt': { home: [asked(one), answered('agent', 'First answer.')],
            computer: [matching[0], item('Different prompt', 'user', null), matching[1]], expected: 'missing' },
        'line-ends': { home: [asked(one), answered('agent', '\r\nFirst line\r\nSecond line\r\n\r\n')],
            computer: [item(one), item('\nFirst line\nSecond line\n', 'agent')], expected: 'found' },
        'shared-answer': { home: [asked(one), asked(two), answered('agent', 'Shared answer.')],
            computer: [item(one + '\n' + two), item('Shared answer.', 'agent')], expected: 'found' },
        unreadable: { home: [asked(one), { messageRole: 'agent', content: { t: 'plain', v: null } }, answered('agent', 'Second answer.')],
            computer: [matching[0], matching[3]], expected: 'missing' },
    };
    const byId: Record<string, (typeof cases)[keyof typeof cases]> = cases;
    const ids = Object.keys(byId);
    listed = ids.map(id => direct02(id));
    onHome = Object.fromEntries(ids.map(id => [id, byId[id]!.home]));
    onComputer = ({ remoteSessionId }) => page(byId[remoteSessionId.slice('remote-'.length)]!.computer);
    const results: [string, string][] = [];

    await findDirectOriginals({
        account: captureActiveServerAccountScopeLifetime()!,
        sessionIds: ids,
        signal: new AbortController().signal,
        onResult: (id, result) => results.push([id, result]),
    });

    expect(results).toEqual(ids.map(id => [id, byId[id]!.expected]));
});

it('reads each Home transcript page once for a 2,000-row copy', async () => {
    // Home's released-copy review uses the server's ordinary 150-row message page.
    homePageSize = 150;
    const turns = 20;
    const questions = Array.from({ length: turns }, (_, turn) => `Question ${turn + 1}`);
    const tools = Array.from({ length: 98 }, homeTool);
    listed = [direct02('large')];
    onHome = { large: questions.flatMap(question => [asked(question), ...tools, answered()]) };
    onComputer = () => page(questions.flatMap(question => [item(question), item('Done.', 'agent')]));
    const cursors: number[] = [];
    onHomePage = cursor => cursors.push(cursor);
    const onResult = vi.fn();

    await findDirectOriginals({
        account: captureActiveServerAccountScopeLifetime()!,
        sessionIds: ['large'],
        signal: new AbortController().signal,
        onResult,
    });

    expect(onResult.mock.calls).toEqual([['large', 'found']]);
    expect(cursors).toEqual([Infinity, ...Array.from({ length: 13 }, (_, index) => 1851 - index * homePageSize)]);
});

it.each([
    { name: 'tool work on every page', older: homeTool(), computerAnswered: false, expected: 'found' },
    { name: 'a real answer on a later page missing from the computer', older: answered(), computerAnswered: false, expected: 'missing' },
    { name: 'a real answer on a later page present on the computer', older: answered(), computerAnswered: true, expected: 'found' },
    { name: 'an unreadable later row', older: { messageRole: 'agent', content: { t: 'plain', v: null } }, computerAnswered: false, expected: 'missing' },
])('checks Home history with $name', async ({ name, older, computerAnswered, expected }) => {
    const question = ASKED[0]!;
    // Pages hold one row. The real answer (if any) is behind the newest tool, with another tool on an older page.
    listed = [direct02('paged')];
    archived = [];
    onHome = { paged: [asked(question), homeTool(), older, homeTool()] };
    onComputer = () => page([item(question), toolResult(), ...(computerAnswered ? [item('Done.', 'agent')] : [])]);
    const cursors: number[] = [];
    onHomePage = beforeSeq => cursors.push(beforeSeq);
    const account = captureActiveServerAccountScopeLifetime()!;
    const onResult = vi.fn();

    await findDirectOriginals({ account, sessionIds: ['paged'], signal: new AbortController().signal, onResult });

    expect(onResult.mock.calls).toEqual([['paged', expected]]);
    expect(cursors).toEqual(name === 'an unreadable later row' ? [Infinity, 4] : [Infinity, 4, 3, 2]);
});

// Body shapes from the cli-v0.2.29 Claude scanner, attachment router and transcript fixtures,
// and Codex MCP token_count ingress. These are stored inside the released writers' output and codex carriers.
const claudeHomeOutput = (messageRole: HomeRow['messageRole'], data: unknown): HomeRow => ({
    messageRole, content: { t: 'plain', v: { role: 'agent', content: { type: 'output', data } } },
});
it.each([
    {
        name: 'a complete matching answer',
        home: [asked(ASKED[0]), answered()],
        computer: [item(ASKED[0]!), item('Done.', 'agent')],
        expected: 'found',
    },
    {
        name: 'a quoted whole line inside a different answer',
        home: [asked(ASKED[0]), answered()],
        computer: [item(ASKED[0]!), item('The earlier draft said:\nDone.\nThat was wrong. The work failed.', 'agent')],
        expected: 'missing',
    },
    {
        name: 'several Home answers quoted inside one different answer',
        home: [asked(ASKED[0]), answered('agent', 'Tests passed.'), answered('agent', 'Deployed.')],
        computer: [item(ASKED[0]!), item('These claims are false:\nTests passed.\nDeployed.', 'agent')],
        expected: 'missing',
    },
    {
        name: 'answered Home turns combined into one Computer turn',
        home: [asked(ASKED[0]), answered('agent', 'First reply.'), asked(ASKED[1]), answered('agent', 'Second reply.')],
        computer: [item(ASKED.join('\n')), item('First reply.', 'agent'), item('Second reply.', 'agent')],
        expected: 'missing',
    },
    {
        name: 'a Home-only peer report in the transcript',
        home: [asked(ASKED[0]), claudeHomeOutput('user', {
            type: 'user', uuid: 'local-peer-report',
            origin: { kind: 'peer', from: 'a1', senderTaskId: 'a1', name: 'general-purpose', handback: true },
            message: { role: 'user', content: 'From general-purpose:\n\nThe missing configuration is in /repo/settings.' },
        }), answered()],
        computer: [item(ASKED[0]!), item('Done.', 'agent')],
        expected: 'missing',
    },
])('protects the copy with $name', async ({ home, computer, expected }) => {
    listed = [direct02('there')];
    archived = [];
    onHome = { there: home };
    onComputer = () => page(computer);
    const onResult = vi.fn();

    await findDirectOriginals({
        account: captureActiveServerAccountScopeLifetime()!,
        sessionIds: ['there'],
        signal: new AbortController().signal,
        onResult,
    });

    expect(onResult.mock.calls).toEqual([['there', expected]]);
});

it.each([
    { name: 'exact reply text', home: 'print("ok")', computer: 'print("ok")', expected: 'found' },
    { name: 'CRLF and outer blank lines', home: '\r\n\nDone.\r\n', computer: '\nDone.\n', expected: 'found' },
    { name: 'reply indentation', home: '    print("ok")', computer: 'print("ok")', expected: 'missing' },
])('normalizes only reply line endings and outer blank lines for $name', async ({ home, computer, expected }) => {
    listed = [direct02('there')];
    archived = [];
    onHome = { there: [asked(ASKED[0]), answered('agent', home)] };
    onComputer = () => page([item(ASKED[0]!), item(computer, 'agent')]);
    const onResult = vi.fn();

    await findDirectOriginals({
        account: captureActiveServerAccountScopeLifetime()!,
        sessionIds: ['there'],
        signal: new AbortController().signal,
        onResult,
    });

    expect(onResult.mock.calls).toEqual([['there', expected]]);
});

const stopHook = claudeHomeOutput('agent', { type: 'system', subtype: 'stop_hook_summary', uuid: 'sys-stop-1',
    hookCount: 1, hookInfos: [], hookErrors: [], preventedContinuation: false, stopReason: '' });
const codexTokenCount: HomeRow = { messageRole: 'agent', content: { t: 'plain', v: { role: 'agent',
    content: { type: 'codex', data: { type: 'token_count', thread_id: 'selected-thread', id: 'usage' } } } } };

it.each([
    { name: 'Claude stop hooks', between: [stopHook], newest: [stopHook], computerAnswered: true, expected: 'found' },
    { name: 'Codex token counts without usage', between: [codexTokenCount], newest: [codexTokenCount], computerAnswered: true, expected: 'found' },
    { name: 'Codex token counts ahead of an unmatched answer', between: [codexTokenCount], newest: [codexTokenCount], computerAnswered: false, expected: 'missing' },
    { name: 'Claude isMeta user prompts', between: [claudeHomeOutput('user', { type: 'user', uuid: 'note', isMeta: true,
        turnCompanion: true, usageLimitNote: 'wrap_up', message: { role: 'user', content: 'Wrap up now.' } })], newest: [], computerAnswered: true, expected: 'found' },
    { name: 'Claude tool results with a user tag', between: [claudeHomeOutput('user', { type: 'user', uuid: 'result',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'ok' }] } })], newest: [], computerAnswered: true, expected: 'found' },
    { name: 'an unsupported transcript record', between: [], newest: [{ messageRole: 'agent', content: { t: 'plain', v: {
        role: 'agent', content: { type: 'acp', agentId: 'claude',
            data: { type: 'event', id: 'broken-event', data: { type: 'worker-update' } } },
    } } }], computerAnswered: true, expected: 'missing' },
])('checks released history with $name', async ({ between, newest, computerAnswered, expected }) => {
    const question = ASKED[0]!;
    listed = [direct02('released')];
    archived = [];
    onHome = { released: [asked(question), ...between, answered(), ...newest] };
    onComputer = () => page([item(question), ...(computerAnswered ? [item('Done.', 'agent')] : [])]);
    const onResult = vi.fn();

    await findDirectOriginals({
        account: captureActiveServerAccountScopeLifetime()!,
        sessionIds: ['released'],
        signal: new AbortController().signal,
        onResult,
    });

    expect(onResult.mock.calls).toEqual([['released', expected]]);
});

it('keeps a copy when the computer can no longer read a piece of the conversation', async () => {
    const [ONE, TWO] = ASKED as [string, string];
    const line = (type: 'user' | 'assistant', content: unknown) => ({ type, uuid: `line-${++itemNumber}`, sessionId: 'local',
        timestamp: new Date(BEGAN + MINUTE + itemNumber).toISOString(), message: { role: type, content } });
    const text = (value: string) => ({ type: 'text', text: value });
    const thinking = { type: 'thinking', thinking: 'Private thought.', signature: 'test' };
    const tool = { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/note' } };
    const prompt = line('user', ONE);
    const mixedAnswer = line('assistant', [thinking, text('Let me look.'), tool]);
    const splitAnswer = line('assistant', [thinking, text('Let me look.'), text('I’ll check the file.'), tool]);
    const separatedAnswer = line('assistant', [text('Let me look.'), tool, text('I’ll check the file.')]);
    const hiddenBoundary = line('assistant', [text('Let me look.'), { type: 'future-native-block' }, text('I’ll check the file.')]);
    const report = 'Delivered report from the subagent.';
    const peerOrigin = { kind: 'peer', from: 'a1', senderTaskId: 'a1', name: 'general-purpose', handback: true };
    const peer = { ...line('user', report), origin: { ...peerOrigin, body: report } };
    const homePeer = claudeHomeOutput('user', { ...line('user', `From general-purpose:\n\n${report}`), origin: peerOrigin });
    const answer = JSON.stringify(line('assistant', [text('The answer to ONE.')]));
    const after = [JSON.stringify(line('user', TWO)), JSON.stringify(line('assistant', [text('Done.')]))];
    const before = [JSON.stringify(prompt), JSON.stringify(mixedAnswer)];
    const split = [JSON.stringify(prompt), JSON.stringify(splitAnswer), answer, ...after];
    /** Claude Code's own files, read the way the computer reads them. */
    const files: Record<string, readonly string[]> = {
        whole: [...before, answer, ...after],
        // The answer was only half written; the Agent's words around it are still there.
        'half-written-answer': [...before, answer.slice(0, 60), ...after],
        // A line of a kind this version doesn't know holds none of the conversation.
        'unknown-line': [...before, answer, JSON.stringify({ type: 'future-line', sessionId: 'local' }), ...after],
        'streamed-joined': split,
        'raw-adjacent': split,
        'same-tool-boundary': [JSON.stringify(prompt), JSON.stringify(separatedAnswer), answer, ...after],
        'different-tool-boundary': split,
        'unknown-block-boundary': split,
        'distinct-native-rows': [JSON.stringify(prompt), JSON.stringify(line('assistant', [text('Let me look.')])),
            JSON.stringify(line('assistant', [text('I’ll check the file.')])), answer, ...after],
        'peer-handback': [JSON.stringify(prompt), JSON.stringify(peer), ...before.slice(1), answer, ...after],
        'handback-as-primary': [JSON.stringify(prompt), JSON.stringify(line('assistant', [text(report)])), ...before.slice(1), answer, ...after],
        'unavailable-child': [...before, answer, ...after],
        'child-tool-only': [...before, answer, ...after],
    };
    const configDir = await mkdtemp(join(tmpdir(), 'happier-home-copies-'));
    try {
        await mkdir(join(configDir, 'projects', 'project'), { recursive: true });
        for (const [id, lines] of Object.entries(files)) {
            await writeFile(join(configDir, 'projects', 'project', `remote-${id}.jsonl`), `${lines.join('\n')}\n`);
        }
        homePageSize = 20;
        listed = [...Object.keys(files), 'cut-off'].map(id => direct02(id));
        // cli-v0.2.29 sessionClient.ts:prepareClaudeSessionMessage wraps the whole JSONL observation.
        onHome = Object.fromEntries(Object.keys(files).map(id => [id, [
            asked(ONE), claudeHomeOutput('agent', mixedAnswer), streamedAnswer('claude', 'The answer to ONE.'), TWO,
        ]]));
        // The released SDK and the native reader both join adjacent text blocks without a separator.
        onHome['streamed-joined'] = [asked(ONE), streamedAnswer('claude', 'Let me look.I’ll check the file.'),
            streamedAnswer('claude', 'The answer to ONE.'), TWO];
        const restOfConversation = [streamedAnswer('claude', 'The answer to ONE.'), TWO];
        for (const [id, row] of [
            ['raw-adjacent', splitAnswer], ['same-tool-boundary', separatedAnswer],
            ['different-tool-boundary', separatedAnswer], ['unknown-block-boundary', hiddenBoundary], ['distinct-native-rows', splitAnswer],
        ] as const) {
            onHome[id] = [asked(ONE), claudeHomeOutput('agent', row), ...restOfConversation];
        }
        const homeMain = onHome.whole!;
        onHome['peer-handback'] = onHome['handback-as-primary'] = [homeMain[0], homePeer, ...homeMain.slice(1)];
        onHome['unavailable-child'] = [...homeMain, { ...asked('Child prompt.'), sidechainId: 'child-1' },
            { ...answered('agent', 'Child answer.'), sidechainId: 'child-1' }];
        onHome['child-tool-only'] = [...homeMain, { ...homeTool(), sidechainId: 'child-1' }];
        onHome['cut-off'] = ASKED.flatMap(question => [asked(question), answered()]);
        archived = [];
        onComputer = async ({ remoteSessionId, direction, cursor }) => remoteSessionId === 'remote-cut-off'
            // The reader had to stop here, and can't go on from here either.
            ? { ...page(ASKED.flatMap(text => [item(text), item('Done.', 'agent')])), truncated: true }
            : { ok: true, ...await pageClaudeExternalSessionTranscript({ source: { kind: 'claudeConfig', configDir, projectId: null }, env: process.env,
                providerSessionId: remoteSessionId, direction: direction === 'older' ? 'older' : 'newer', cursor, maxBytes: 1_000_000, maxItems: 20 }) };
        const screen = await renderFoot();
        await act(async () => { showHomeCopiesSheet(); });
        await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-all')?.props.disabled).toBe(false));
        const safeCopies = ['whole', 'unknown-line', 'streamed-joined', 'raw-adjacent', 'same-tool-boundary', 'peer-handback', 'child-tool-only'];
        expect(listed.map(({ id }) => id).filter(id => screen.findByTestId(`home-copies-delete-${id}`))).toEqual(safeCopies);

        await screen.pressByTestIdAsync('home-copies-delete-all');
        await vi.waitFor(() => expect(deleted).toHaveLength(safeCopies.length));
        expect(deleted.sort()).toEqual([...safeCopies].sort());
    } finally {
        await rm(configDir, { recursive: true, force: true });
    }
});

it.each([
    { boundary: 'one item', expected: 'found' },
    { boundary: 'successive items', expected: 'missing' },
    { boundary: 'reasoning between items', expected: 'missing' },
])('checks a released Codex snapshot against $boundary', async ({ boundary, expected }) => {
    const remoteSessionId = '11111111-1111-1111-1111-111111111111';
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-home-copy-codex-'));
    const timestamp = new Date(BEGAN + MINUTE).toISOString();
    const question = ASKED[0]!;
    const answerParts = ['First line.', ' Second line.'];
    const record = (role: 'user' | 'assistant', content: unknown) => ({
        type: 'response_item', timestamp: role === 'user' ? timestamp : new Date(BEGAN + MINUTE + 1_000).toISOString(),
        payload: { type: 'message', role, content },
    });
    try {
        const day = join(codexHome, 'sessions', '2025', '10', '09');
        await mkdir(day, { recursive: true });
        await writeFile(join(day, `rollout-2025-10-09T08-54-20-${remoteSessionId}.jsonl`), [
            { type: 'session_meta', timestamp, payload: { id: remoteSessionId, timestamp, cwd: '/repo' } },
            record('user', [{ type: 'input_text', text: question }]),
            ...(boundary === 'one item' ? [record('assistant', answerParts.map(text => ({ type: 'output_text', text })))] : [
                record('assistant', [{ type: 'output_text', text: answerParts[0] }]),
                ...(boundary === 'reasoning between items' ? [{
                    type: 'response_item', timestamp, payload: { type: 'reasoning',
                        summary: [{ type: 'summary_text', text: 'First check' }] },
                }] : []),
                record('assistant', [{ type: 'output_text', text: answerParts[1] }]),
            ]),
        ].map(value => JSON.stringify(value)).join('\n') + '\n');

        listed = [direct02('codex', {}, remoteSessionId)];
        // cli-v0.2.29 joins blocks within an item with LF and appends successive items with no separator.
        onHome = { codex: [asked(question), streamedAnswer('codex', answerParts.join(boundary === 'one item' ? '\n' : ''))] };
        onComputer = async ({ direction, cursor }) => {
            if (direction === 'newer') return { ok: false, errorCode: 'agent_unavailable', error: 'older only' };
            const page = await pageCodexExternalSessionTranscript({
                source: { kind: 'codexHome', home: 'user' }, env: { ...process.env, CODEX_HOME: codexHome }, remoteSessionId,
                activeServerDir: join(codexHome, 'active-server'), direction: 'older', cursor, maxBytes: 1_000_000, maxItems: 10,
            });
            const projected = projectCodexExternalSessionTranscriptPageToAgent(page);
            return projected ? { ok: true, ...projected } : { ok: false, errorCode: 'agent_error', error: 'invalid projection' };
        };
        const onResult = vi.fn();

        await findDirectOriginals({
            account: captureActiveServerAccountScopeLifetime()!,
            sessionIds: ['codex'], signal: new AbortController().signal, onResult,
        });

        expect(onResult.mock.calls).toEqual([['codex', expected]]);
    } finally {
        await rm(codexHome, { recursive: true, force: true });
    }
});

it.each([
    { homeAnswer: asked('<bash-stdout>/home/mira</bash-stdout>'), expected: 'found' },
    { homeAnswer: answered('agent', '```\n/home/mira\n```'), expected: 'missing' },
])('distinguishes shell output from an answer ($expected)', async ({ homeAnswer, expected }) => {
    const question = ASKED[0]!;
    const shellInput = '<bash-input>pwd</bash-input>';
    listed = [direct02('there')];
    archived = [];
    // The released Claude bridge relayed the shell input and output as user text.
    onHome = { there: [asked(question), asked(shellInput), homeAnswer] };
    const configDir = await mkdtemp(join(tmpdir(), 'happier-shell-home-copy-'));
    try {
        const directory = join(configDir, 'projects', 'project');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'remote-there.jsonl'), [
            question, shellInput, '<bash-stdout>/home/mira</bash-stdout>',
        ].map((text, index) => JSON.stringify({
            type: 'user', uuid: `shell-history-${index}`, sessionId: 'remote-there',
            timestamp: new Date(BEGAN + MINUTE + index).toISOString(),
            message: { role: 'user', content: text },
        })).join('\n') + '\n');
        onComputer = async ({ remoteSessionId, direction, cursor }) => ({
            ok: true,
            ...await pageClaudeExternalSessionTranscript({
                source: { kind: 'claudeConfig', configDir, projectId: null }, env: process.env,
                providerSessionId: remoteSessionId, direction: direction === 'older' ? 'older' : 'newer', cursor,
                maxBytes: 1_000_000, maxItems: 10,
            }),
        });
        const onResult = vi.fn();
        await findDirectOriginals({
            account: captureActiveServerAccountScopeLifetime()!,
            sessionIds: ['there'],
            signal: new AbortController().signal,
            onResult,
        });
        expect(onResult.mock.calls).toEqual([['there', expected]]);
    } finally {
        await rm(configDir, { recursive: true, force: true });
    }
});

it('asks the computer once more right before it deletes', async () => {
    const screen = await renderFoot();
    await act(async () => { showHomeCopiesSheet(); });
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-there')).not.toBeNull());

    // The linked conversation has the same prompts with different answers when the person presses Remove.
    onComputer = () => page(ASKED.flatMap(text => [item(text), item('A different answer.', 'agent')]));
    await screen.pressByTestIdAsync('home-copies-delete-there');
    await vi.waitFor(() => expect(screen.findByTestId('home-copies-delete-there')).toBeNull());
    expect(deleted).toEqual([]);
});
