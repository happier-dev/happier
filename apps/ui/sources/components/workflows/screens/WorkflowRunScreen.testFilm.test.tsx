import 'fake-indexeddb/auto';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { actionSpecToActionDefinitionV1, getActionSpec } from '@happier-dev/protocol/actions';
import { freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowInvocationFilmV1, type WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { sealWorkflowInvocationFilmStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { ReviewTryItPlayer } from '@/components/reviews/tryIt/ReviewTryItPlayer';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { encodeBase64 } from '@/encryption/base64';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { ModalProvider } from '@/modal';
import { getStorage } from '@/sync/domains/state/storageStore';
import { createBinaryContentEncryption, hashBinaryContent, sealBinaryBytes } from '@/sync/encryption/binaryContent';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { WorkflowRunScreen } from './WorkflowRunScreen';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
const video = vi.hoisted(() => ({ time: 0, playing: false, rate: 1, uris: [] as string[] }));
const RUN = '11111111-1111-4111-8111-111111111111';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Dimensions: { get: () => viewport } }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: () => '/', params: () => ({ runId: RUN }) }).module);
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The decoder is the platform's.
vi.mock('expo-video', async () => {
    const { createElement, useMemo } = await import('react');
    return {
        VideoView: (props: Record<string, unknown>) => createElement('VideoView', props),
        useVideoPlayer: (uri: string) => useMemo(() => {
            video.uris.push(uri);
            return {
                status: 'readyToPlay', duration: 60,
                get currentTime() { return video.time; }, set currentTime(value: number) { video.time = value; },
                get playbackRate() { return video.rate; }, set playbackRate(value: number) { video.rate = value; },
                play: () => { video.playing = true; }, pause: () => { video.playing = false; },
                addListener: () => ({ remove: () => {} }),
            };
        }, [uri]),
    };
});
installDisconnectedServerSocketBoundary();

const OWNER = 'account-a';
const CHILD = '3ea4ae13-d39e-4d38-a295-9e35408883c1';
const id = (index: number) => `44444444-4444-4444-8444-${String(index).padStart(12, '0')}`;
const click = (blockId: string, name: string) => ({ kind: 'action', id: blockId, name, actionId: 'browser.automation.click',
    input: { ...Object.fromEntries(Object.entries({ v: 1, automationRequestId: blockId, browserSessionId: 'ledger', viewId: 'ledger', navigationGeneration: 0,
        requestedBy: 'user', requesterRef: { kind: 'user', id: OWNER }, actionKind: 'click' }).map(([key, value]) => [key, { kind: 'literal', value }])),
    payload: { kind: 'literal', value: { locator: 'role=button', button: 'left' } } } });
const test = WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'test', blocks: [
    { kind: 'group', id: 'before', purpose: 'setup', body: [click('sign-in', 'Sign in')] }, click('open', 'Open the filter'), click('save', 'Save the filter')] });
const call = (blockId: string) => ({ kind: 'workflow', id: blockId, name: blockId, workflowRef: CHILD, input: {} });
/** The second test has a step of its own after it. */
const suite = WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'suite', blocks: [call('first'),
    { kind: 'group', id: 'around', body: [call('second')], always: [click('sign-out', 'Sign out')] }] });

type Row = Readonly<{ id: string; parent: string | null; block: string; inside?: string; /** The browser size it ran at. */ size?: number; frame?: true; kind: string; lifecycle: WorkflowInvocationLifecycleV1; at?: number; finishedAt?: number; indexedTimingOnly?: true; actionId?: string; failureCode?: string; film?: WorkflowInvocationFilmV1 }>;
const ROOT = id(1);
const SIGN_IN = id(11);
const OPEN = id(12);
const SAVE = id(13);
const SIGN_OUT = id(22);
const step = (rowId: string, parent: string, block: string, at: number, lifecycle: WorkflowInvocationLifecycleV1 = 'completed', inside?: string): Row =>
    ({ id: rowId, parent, block, inside, kind: 'action', lifecycle, at });
/** The first test stopped at its last step; the second passed, and its own step after it failed. */
const suiteRows = (first: WorkflowInvocationFilmV1 | undefined, second?: WorkflowInvocationFilmV1): Row[] => [
    { id: ROOT, parent: null, block: '$root', kind: 'root', lifecycle: 'failed' },
    { id: id(2), parent: ROOT, block: 'first', kind: 'workflow', lifecycle: 'failed', film: first },
    { id: id(10), parent: id(2), block: 'before', inside: 'first', kind: 'group', lifecycle: 'completed' },
    step(SIGN_IN, id(10), 'sign-in', 1, 'completed', 'first'), step(OPEN, id(2), 'open', 12, 'completed', 'first'), step(SAVE, id(2), 'save', 30, 'failed', 'first'),
    { id: id(3), parent: ROOT, block: 'around', kind: 'group', lifecycle: 'failed' },
    { id: id(20), parent: id(3), block: 'second', kind: 'workflow', lifecycle: 'completed', film: second },
    step(SIGN_OUT, id(3), 'sign-out', 50, 'failed'),
];

const FILM = new TextEncoder().encode('the recording of one failed test');
const download = { blobId: '77777777-7777-4777-8777-777777777777', mime: 'video/mp4', sizeBytes: FILM.length, sha256: hashBinaryContent(FILM) };
const chapter = (index: number, startSeconds: number) => ({ v: 1 as const, chapterId: `chapter-${index}`, actionId: 'browser.automation.click', actionKind: 'click',
    startOffsetMs: startSeconds * 1000, endOffsetMs: startSeconds * 1000 + 800, status: 'succeeded' as const, requesterClass: 'agent' as const, diagnosticsRefs: [] });
const kept = (...starts: readonly number[]): WorkflowInvocationFilmV1 => ({ status: 'kept', chapters: starts.map((start, index) => chapter(index, start)), download });

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

/** The Home's stored Run and its file: the external system. Every parser, key and decision above it is the shipped one. */
async function openHome(rows: readonly Row[], options: Readonly<{ mode?: 'plain' | 'e2ee'; damaged?: true; definition?: WorkflowDefinitionV1; child?: WorkflowDefinitionV1; succeeded?: true; indexedTimingOnly?: true; savedFrom?: string }> = {}) {
    const mode = options.mode ?? 'plain';
    const definition = options.definition ?? suite;
    const secret = new Uint8Array(32).fill(24);
    const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
    const material = mode === 'e2ee' ? createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }) : null;
    const witness = material ? { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }
        : { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const crypt: WorkflowRunDataKeyV1 = material ? { mode: 'e2ee', runDataKey: randomBytes(32) } : { mode: 'plain' };
    const seal = crypt.mode === 'e2ee' ? { ...crypt, randomBytes } : crypt;
    const envelope = crypt.mode === 'plain' ? null : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
        contentRoot: deriveAccountContentRootV2(secret), dataKey: crypt.runDataKey, randomBytes }));
    const census = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: RUN, ownerAccountId: OWNER, access: 'owner', encryptionMode: mode, visibleTeamId: null,
        dataEncryptionKey: envelope, callerDataEncryptionKey: envelope, recipients: [], ownerAccountCurrentness: witness });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' }, context: {
        source: { kind: 'inline', ...(options.savedFrom === undefined ? {} : { sourceArtifactId: options.savedFrom }) }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'detached_run' }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
    } as never, effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async (ref) => ref.kind === 'artifact' ? { definition: options.child ?? test, sourceKey: ref.artifactId } : null,
        readActionContract: async (actionId) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))) } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const run = createWorkflowRunSummaryFixture({ id: RUN, ownerAccountId: OWNER, state: options.succeeded ? 'succeeded' : 'failed', workflowCustodyState: 'settled', origin: { kind: 'direct' },
        ...(options.succeeded ? {} : { errorCode: 'workflow_tests_failed' }), finishedAt: '2026-09-08T10:01:00.000Z' } as never);
    const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ ...seal, accountId: OWNER, runId: RUN, acceptedSnapshot: accepted.snapshot });
    const time = (seconds: number) => new Date(Date.parse('2026-09-08T10:00:00.000Z') + seconds * 1000).toISOString();
    const stored = rows.map((row, position) => {
        const index = createWorkflowInvocationIndexFixture({ id: row.id, runId: RUN, lifecycle: row.lifecycle, parentRecordId: row.parent,
            sequence: String(position), memberOrdinal: String(row.parent === null ? 0 : position),
            ...(row.at === undefined ? {} : { createdAt: time(row.at), updatedAt: time(row.at + 1) }) });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: row.id, attempt: index.attempt, blockKind: row.kind,
            invocationPath: { blockId: row.block, scope: [
                ...(row.size === undefined ? [] : [{ kind: 'iteration', blockId: 'sizes', index: row.size }]), ...(row.inside ? [{ kind: 'workflow', blockId: row.inside }] : [])] },
            ...(row.frame ? { frame: { ownerBlockId: row.block, source: { kind: 'item', index: String(row.size) } } } : {}),
            ...(row.at === undefined ? {} : {
                ...(options.indexedTimingOnly || row.indexedTimingOnly ? {} : { timing: { startedAt: time(row.at), finishedAt: time(row.finishedAt ?? row.at + 1) } }),
                execution: { kind: 'action', actionId: row.actionId ?? 'browser.automation.click', actionRequestId: `request-${row.id}`, localInputId: `input-${row.id}`, input: {} } }),
            ...(row.lifecycle === 'failed' && row.at !== undefined ? { reason: { code: row.failureCode ?? 'action_failed', message: 'It did not answer.' } } : {}) });
        return { index, parentRevision: run.revision,
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...seal, progress,
                binding: { v: 1, purpose: 'invocation_progress', accountId: OWNER, runId: RUN, recordId: row.id, sequence: index.sequence, parentRecordId: row.parent,
                    memberOrdinal: index.memberOrdinal, attempt: index.attempt } })),
            ...(row.film ? { filmEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({ ...seal, film: row.film,
                binding: { v: 1, purpose: 'invocation_film', accountId: OWNER, runId: RUN, recordId: row.id } })) } : {}) };
    });
    const fileBytes = async (key: WorkflowRunDataKeyV1) => new Uint8Array(await sealBinaryBytes(FILM, key.mode, key.mode === 'e2ee' ? createBinaryContentEncryption(key.runDataKey) : null));
    const home = { files: [] as string[], filmReads: [] as string[], file: await fileBytes(crypt) };
    const whole = home.file;
    if (options.damaged) home.file = whole.map((byte, index) => index === whole.length - 1 ? byte ^ 1 : byte);
    const answer = (operation: Record<string, any>) => {
        switch (operation.operation) {
            case 'get': return { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus: census };
            case 'list': return { runs: [run], displayEnvelopesByRunId: { [RUN]: displayEnvelope }, keyCensusByRunId: { [RUN]: census } };
            case 'invocations.list': { const found = stored.filter((row) => !operation.lifecycles || operation.lifecycles.includes(row.index.lifecycle));
                return { parentRevision: run.revision, invocations: found.map((row) => row.index), ...(operation.progressEnvelopes ? { keyCensus: census,
                    progressEnvelopesByInvocationId: Object.fromEntries(found.map((row) => [row.index.id, row.contentEnvelope])) } : {}) }; }
            case 'invocations.get': { const found = stored.find((row) => row.index.id === operation.invocationId) ?? null;
                if (found && rows.find((row) => row.id === operation.invocationId)?.at === undefined) home.filmReads.push(operation.invocationId);
                return { invocation: found, keyCensus: census }; }
            case 'run-key.census': return census;
            case 'read_state.set': return { run };
            case 'summaries': return { summaries: [], automationSummaries: [], testResults: [] };
            default: throw new Error(`Unexpected Run storage operation: ${String(operation.operation)}`);
        }
    };
    await loadSyncSingletonForTests();
    const baseline = createWorkflowActionHttpTransport({ accountId: () => OWNER, fixtureResponse: async () => ({ ok: true, result: undefined }) });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://server-a', serverIdentityId: 'srv_test_film', accountId: OWNER,
        credentials: { ...(mode === 'e2ee' ? { secret: encodeBase64(secret, 'base64url') } : {}),
            token: `e30.${Buffer.from(JSON.stringify({ sub: OWNER, tokenEpoch: 0,
                provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'account', authority: 'present_user' }) })).toString('base64url')}.signature` },
        configureSocket: (socket) => {
            configureConnectedServerSocketBoundary(socket);
            socket.timeout = () => socket;
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event) => event === SOCKET_RPC_EVENTS.CALL ? { ok: true, result: { ok: true } } : {});
        },
        request: async (url, init) => {
            const { pathname } = new URL(String(url));
            if (pathname.includes('/files/')) { home.files.push(pathname); return new Response(new Uint8Array(home.file)); }
            if (pathname === '/v3/automations/runs/workflow-storage') return Response.json(answer(JSON.parse(String(init?.body))));
            if (mode === 'e2ee' && pathname === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
            if (mode === 'e2ee' && pathname === '/v1/account/encryption/currentness') return Response.json({ ...witness, signingKeyFingerprint: null, updatedAt: 0,
                recipientEnvelopeReadiness: { status: 'available' } });
            return baseline.fetch(url, init);
        } });
    const base = createMachineFixture();
    getStorage().setState({ machines: {}, machineListByServerId: {}, workflowRunsById: {}, workflowRunDetailsById: {}, workflowRunInvocationsByRunId: {}, workflowRunListWindows: {}, artifacts: {} });
    getStorage().getState().applyMachines([createMachineFixture({ storageMode: 'plain', activeAt: Date.now(), metadata: { ...base.metadata!, homeDir: '/Users/me' },
        access: createPlainMachineRowFixture({ id: base.id, accountId: OWNER }).access })], true, { sourceServerId: connection.home.id, sourceAccountId: OWNER });
    publishAppliedActiveServerSnapshot((await import('@/sync/domains/server/serverRuntime')).getActiveServerSnapshot());
    const credentials = await TokenStorage.getCredentials();
    const screen = await renderScreen(<AppPaneProvider><ModalProvider><WorkflowRunScreen /></ModalProvider></AppPaneProvider>, {
        wrapper: ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={credentials}><AccountNoticeInvestigationBoundary>{children}</AccountNoticeInvestigationBoundary></InjectedAuthProvider> });
    const { WorkflowRunContent } = await import('../run/WorkflowRunContent');
    const content = () => screen.findAllByType(WorkflowRunContent)[0];
    await vi.waitFor(() => expect(content()?.props.invocations).toHaveLength(rows.length));
    return { home, whole, screen, close: () => act(async () => { content()!.props.onDeselectInvocation(); }),
        select: (invocationId: string) => act(async () => { content()!.props.onSelectInvocation(invocationId); }) };
}
type Opened = Awaited<ReturnType<typeof openHome>>;
const STAGE = 'review-try-it:stage';
/** The browser's own layout: the stage gets its width. */
const showStage = async ({ screen }: Opened) => {
    await vi.waitFor(() => expect(screen.findHostByTestId(STAGE)).not.toBeNull());
    await act(async () => { screen.findHostByTestId(STAGE)!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 590, height: 369 } } }); });
};
const missing = ({ screen }: Opened) => screen.findByTestId('workflow-run-film-missing');

beforeEach(() => {
    Object.assign(viewport, { width: 1440, height: 900 });
    Object.assign(video, { time: 0, playing: false, rate: 1, uris: [] });
    let next = 0;
    vi.stubGlobal('URL', class extends URL {
        static createObjectURL() { return `blob:film-${++next}`; }
        static revokeObjectURL() {}
    });
});
afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    connection = null;
    vi.unstubAllGlobals();
});

it.each(['plain', 'e2ee'] as const)('shows the film of a failed test from a %s Run standing shortly before it broke, and goes to the moment of each pressed step', async (mode) => {
    const opened = await openHome(suiteRows(kept(3, 14, 33)), { mode });
    const { close, home, screen, select } = opened;
    await select(SAVE);
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(31));
    expect(video.playing).toBe(false);
    expect(home.files).toEqual([`/v3/workflow-runs/${RUN}/files/${download.blobId}`]);
    const reads = [...home.filmReads];
    for (const control of ['play', 'track', 'speed', 'full-screen']) expect(screen.findHostByTestId(`review-try-it:${control}`)).not.toBeNull();

    await select(OPEN);
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(12));
    await select(SIGN_IN);
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(1));
    // One test, one film: neither its record nor its bytes are read again.
    expect(home.filmReads).toEqual(reads);
    expect(home.files).toHaveLength(1);

    await close();
    expect(screen.findHostByTestId(STAGE)).toBeNull();
});

it('opens setup from a returned encrypted Run and keeps the selected step on reopen', async () => {
    onTestFinished(withPopoverWebGlobals({ frameScheduler: globalThis.requestAnimationFrame }));
    const definition = createWorkflowDefinitionFixture({
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    });
    const { screen: runScreen } = await openHome([
        { id: ROOT, parent: null, block: '$root', kind: 'root', lifecycle: 'completed' },
    ], { mode: 'e2ee', definition, succeeded: true });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useWorkflowRunDetailRead } = await import('../run/useOpenedWorkflowRunDetail');
    const { useSaveRunAsSkill } = await import('../run/useSaveRunAsSkill');
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const result = { serverId: lifetime.scope.serverId, returned: { v: 1, at: 1, by: { kind: 'workflow_run', id: RUN } } } as const;
    let readSetup: ReturnType<typeof useSaveRunAsSkill>['readResultSetup'] | undefined;
    function ResultMenu() {
        const { detail } = useWorkflowRunDetailRead(RUN, lifetime);
        const capture = useSaveRunAsSkill({ runId: RUN, finished: detail?.run.state === 'succeeded',
            ownerAccountId: detail?.run.ownerAccountId, title: 'Release notes', accountLifetime: lifetime,
            acceptedContext: detail?.acceptedContext ?? null, definition: detail?.definition ?? null });
        readSetup = capture.readResultSetup;
        return capture.panel;
    }
    await runScreen.unmount();
    const screen = await renderScreen(<ModalProvider><ResultMenu /></ModalProvider>);
    await vi.waitFor(() => expect(readSetup?.(result)?.kind).toBe('skill'));
    await act(async () => { expect(readSetup?.(result)?.open()).toBe(true); });
    const step = 'discussion-pattern-capture-message:analyze';
    await vi.waitFor(() => expect(screen.findByTestId(step)).not.toBeNull());
    expect(screen.getTextContent()).toContain('Analyze the repository');
    await screen.pressByTestIdAsync(step);
    await screen.pressByTestIdAsync('discussion-pattern-capture-cancel');
    await act(async () => { expect(readSetup?.(result)?.open()).toBe(true); });
    expect(screen.findByTestId(step)?.props.accessibilityState?.checked).toBe(true);
});

it('seeks to steps recorded with index timestamps only', async () => {
    const opened = await openHome(suiteRows(kept(3, 14, 33)), { indexedTimingOnly: true });

    await opened.select(SAVE);
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(31));

    await opened.select(OPEN);
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(12));
});

/** One test at two browser sizes; it stopped at the second. */
const sized = WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'suite', blocks: [{ kind: 'loop', id: 'sizes',
    repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes', items: { kind: 'literal', value: [
        { name: 'Phone', emulation: { kind: 'custom', width: 412, height: 839 } }, { name: 'Till', emulation: { kind: 'custom', width: 1024, height: 600 } }] } },
    body: [{ ...call('first'), input: { browser_size: { kind: 'item', field: 'value', path: ['emulation'] } } }] }] });
const sizedTest = WorkflowDefinitionV1Schema.parse({ ...test, inputs: [{ name: 'browser_size', valueType: 'json', required: false, default: { kind: 'custom', width: 1024, height: 600 } }] });
const sizedRows = (film: WorkflowInvocationFilmV1): Row[] => [
    { id: ROOT, parent: null, block: '$root', kind: 'root', lifecycle: 'failed' },
    { id: id(30), parent: ROOT, block: 'sizes', kind: 'loop', lifecycle: 'failed' },
    ...[0, 1].flatMap((size): Row[] => {
        const at = (index: number) => id(40 + size * 10 + index);
        const inside = { inside: 'first', size };
        return [{ id: at(0), parent: id(30), block: 'sizes', size, frame: true, kind: 'loop', lifecycle: size === 0 ? 'completed' : 'failed' },
            { id: at(1), parent: at(0), block: 'first', size, kind: 'workflow', lifecycle: size === 0 ? 'completed' : 'failed', film: size === 0 ? { status: 'dropped', reason: 'passed' } : film },
            { ...step(at(2), at(1), 'open', 12), ...inside }, { ...step(at(3), at(1), 'save', 30, size === 0 ? 'completed' : 'failed'), ...inside }];
    }),
];

it('plays the test that stopped from the grid of sizes, reads only its film, and stands where it broke', async () => {
    const opened = await openHome(sizedRows(kept(3, 33)), { definition: sized, child: sizedTest });
    const { home, screen } = opened;
    await vi.waitFor(() => expect(screen.findByTestId('workflow-run-suite-view:replay')).not.toBeNull());
    await opened.select(id(53));
    await vi.waitFor(() => expect(home.filmReads).toContain(id(51)));
    await screen.pressByTestIdAsync('workflow-run-suite-view:replay');
    await vi.waitFor(() => expect(screen.findAllByTestId('workflow-run-suite-replay').length).toBeGreaterThan(0));
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(31));
    expect(new Set(home.filmReads)).toEqual(new Set([id(51)]));
    // Its steps stand beside it with their place in the film.
    expect(screen.getTextContent(screen.findHostByTestId('workflow-run-suite-replay-tests')!)).toContain('0:33');

    await screen.pressByTestIdAsync('workflow-run-suite-replay-size:0');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflowSuites.recording.passedNotKept'));
    expect(home.filmReads.at(-1)).toBe(id(41));
    expect(home.files.length).toBeLessThanOrEqual(2);
});

it('fetches no film while only the list of tests is shown', async () => {
    Object.assign(viewport, { width: 390, height: 844 });
    const { home, screen } = await openHome(suiteRows(kept(3, 14, 33)));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('It did not answer.'));
    await act(async () => {});
    expect(screen.findHostByTestId(STAGE)).toBeNull();
    expect(home.files).toEqual([]);
});

it('seeks to and marks a missing control on a retained film with an earlier matching chapter', async () => {
    const navigate = 'browser.automation.navigate';
    const open = click('open', 'Open Ledger');
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'test', blocks: [
        { ...open, actionId: navigate, input: { ...open.input, actionKind: { kind: 'literal', value: 'navigate' },
            payload: { kind: 'literal', value: { url: 'https://ledger.test' } } } },
        click('save', 'Click Save filter'),
    ] });
    const film: WorkflowInvocationFilmV1 = { status: 'kept', download,
        chapters: [{ ...chapter(0, 3), actionId: navigate, actionKind: 'navigate' }] };
    const opened = await openHome([
        { id: ROOT, parent: null, block: '$root', kind: 'root', lifecycle: 'failed', film },
        { ...step(OPEN, ROOT, 'open', 12), actionId: navigate },
        { ...step(SAVE, ROOT, 'save', 16, 'failed'), failureCode: 'selector_not_found' },
    ], { definition });

    await opened.select(SAVE);
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(5));
    expect(video.playing).toBe(false);
    expect(opened.screen.findAllByType(ReviewTryItPlayer)[0]?.props.parts).toEqual([
        { key: 'chapter-0', verdict: 'passed', startMs: 3000, endMs: 3800, breakMs: null },
        { key: SAVE, verdict: 'failed', startMs: 7000, endMs: 8000, breakMs: 8000 },
    ]);
});

it.each([
    { name: 'uses the later click after a navigation clipped to zero', includeClippedNavigation: true, expectedFailureStartMs: 8000 },
    { name: 'ignores a clipped navigation when it is the only match', includeClippedNavigation: true, omitClick: true },
    { name: 'ignores a matched click with index timestamps only', indexOnlyClick: true },
    { name: 'leaves a failed step with index timestamps only unmarked', indexOnlyFailure: true },
])('film clock $name', async ({ includeClippedNavigation, omitClick, indexOnlyClick, indexOnlyFailure, expectedFailureStartMs }) => {
    const navigate = 'browser.automation.navigate';
    const press = 'browser.automation.press';
    const open = click('open', 'Open Ledger');
    const save = click('save', 'Press Enter to save');
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'test', blocks: [
        { ...open, actionId: navigate, input: { ...open.input, actionKind: { kind: 'literal', value: 'navigate' },
            payload: { kind: 'literal', value: { url: 'https://ledger.test' } } } },
        click('select', 'Select a filter'),
        { ...save, actionId: press, input: { ...save.input, actionKind: { kind: 'literal', value: 'press' },
            payload: { kind: 'literal', value: { key: 'Enter' } } } },
    ] });
    const chapters = [
        ...(includeClippedNavigation ? [{ ...chapter(0, 0), actionId: navigate, actionKind: 'navigate', endOffsetMs: 1000 }] : []),
        ...(omitClick ? [] : [chapter(1, 5)]),
    ];
    const opened = await openHome([
        { id: ROOT, parent: null, block: '$root', kind: 'root', lifecycle: 'failed', film: { status: 'kept', download, chapters } },
        ...(includeClippedNavigation ? [{ ...step(OPEN, ROOT, 'open', 7), actionId: navigate, finishedAt: 11 }] : []),
        ...(omitClick ? [] : [{ ...step(id(14), ROOT, 'select', 15), indexedTimingOnly: indexOnlyClick ? true as const : undefined }]),
        { ...step(SAVE, ROOT, 'save', 18, 'failed'), actionId: press, indexedTimingOnly: indexOnlyFailure ? true : undefined },
    ], { definition });

    await opened.select(SAVE);
    await showStage(opened);
    await vi.waitFor(() => expect(video.uris).toHaveLength(1));

    const failed = opened.screen.findAllByType(ReviewTryItPlayer)[0]?.props.parts.filter((part: { verdict: string }) => part.verdict === 'failed');
    if (expectedFailureStartMs === undefined) {
        expect(failed).toEqual([]);
        expect(video.time).toBe(0);
    } else {
        expect(failed).toEqual([{ key: SAVE, verdict: 'failed', startMs: expectedFailureStartMs, endMs: 9000, breakMs: 9000 }]);
        await vi.waitFor(() => expect(video.time).toBe(6));
        expect(video.playing).toBe(false);
    }
});

it.each([
    ['before the repair it is decided on', 'selector_not_found', 'workflow-run-locator-repair', true],
    ['after what to do about any other failure', 'action_failed', 'workflow-run-recovery-card', false],
] as const)('shows the film %s', async (_where, failureCode, answer, filmLeads) => {
    const opened = await openHome([
        { id: ROOT, parent: null, block: '$root', kind: 'root', lifecycle: 'failed', film: kept(3, 14, 33) },
        { ...step(SAVE, ROOT, 'save', 30, 'failed'), failureCode },
    ], { definition: WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'test', blocks: [click('save', 'Click Save filter')] }), savedFrom: CHILD });
    await opened.select(SAVE);
    await showStage(opened);
    const page = JSON.stringify(opened.screen.tree.toJSON());
    const [film, decision] = ['workflow-run-film', answer].map((testID) => page.indexOf(`"testID":"${testID}"`));
    expect([film, decision]).not.toContain(-1);
    expect(film! < decision!).toBe(filmLeads);
});

it('stands at the beginning when the film can’t be matched to the steps', async () => {
    const opened = await openHome(suiteRows(kept(3, 14, 20, 33)));
    await opened.select(SAVE);
    await showStage(opened);
    await vi.waitFor(() => expect(video.uris).toHaveLength(1));
    expect(video.time).toBe(0);
});

it('shows the film of the one test whose own step after it failed', async () => {
    const opened = await openHome(suiteRows(undefined, kept(5)));
    await opened.select(SIGN_OUT);
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(3));
    expect(opened.home.filmReads).toContain(id(20));
});

it('finds the film of a single test’s Run at the Run itself', async () => {
    const rows: Row[] = [{ id: ROOT, parent: null, block: '$root', kind: 'root', lifecycle: 'failed', film: kept(3, 14, 33) },
        { id: id(10), parent: ROOT, block: 'before', kind: 'group', lifecycle: 'completed' },
        step(SIGN_IN, id(10), 'sign-in', 1), step(OPEN, ROOT, 'open', 12), step(SAVE, ROOT, 'save', 30, 'failed')];
    const opened = await openHome(rows, { definition: test });
    await opened.select(SAVE);
    await showStage(opened);
    await vi.waitFor(() => expect(video.time).toBe(31));
});

it.each([
    [{ status: 'saving' }, 'notYet'],
    [{ status: 'not_kept', reason: 'quota_exceeded' }, 'noStorage'],
    [{ status: 'not_kept', reason: 'capture_failed' }, 'couldNotRecord'],
    [{ status: 'not_kept', reason: 'session_closed' }, 'cutShort'],
    [{ status: 'not_kept', reason: 'capture_unavailable' }, 'notRecorded'],
] as const)('says one line when there is nothing to watch: %o', async (film, words) => {
    const opened = await openHome(suiteRows(film));
    await opened.select(SAVE);
    await vi.waitFor(() => expect(missing(opened)).not.toBeNull());
    expect(opened.screen.getTextContent()).toContain(`workflowSuites.recording.${words}`);
    expect(opened.screen.findHostByTestId(STAGE)).toBeNull();
    expect(opened.home.files).toEqual([]);
});

it.each([[{ status: 'dropped', reason: 'passed' }], [undefined]] as const)('says nothing about a film that nobody misses: %o', async (film) => {
    const opened = await openHome(suiteRows(film));
    await opened.select(SAVE);
    await vi.waitFor(() => expect(opened.home.filmReads).toContain(id(2)));
    await act(async () => {});
    expect(missing(opened)).toBeNull();
    expect(opened.screen.findHostByTestId(STAGE)).toBeNull();
});

it('offers to try again when the kept film can’t be opened', async () => {
    const opened = await openHome(suiteRows(kept(3, 14, 33)), { mode: 'e2ee', damaged: true });
    const { home, screen, whole } = opened;
    await opened.select(SAVE);
    await showStage(opened);
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:recording-failed')).not.toBeNull());
    home.file = whole;
    await screen.pressByTestIdAsync('review-try-it:recording-failed-action');
    await vi.waitFor(() => expect(video.time).toBe(31));
});
