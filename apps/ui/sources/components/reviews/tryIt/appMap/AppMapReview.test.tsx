import { createHash } from 'node:crypto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { APP_FEATURE_PAGE_FOLDER, writeAppFeaturePageV1, type AppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';
import { ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { createScmCapabilities, SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';
import { t } from '@/text';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import type { MediaPlayerVideoControls } from '@/components/workspaces/files/file/videoFrameAccess';

import { repositoryFilesPullRequestGitIdentity } from '../../../../../../../packages/protocol/src/scm/repositoryFilesPullRequest.testkit';
import type { AppMapWriter, AppMapWriteResult } from './appMapWriter';

// Transport: the project's files on the tester's computer.
const filesystem = vi.hoisted(() => ({ files: new Map<string, string>(), broken: false }));
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
vi.mock('@/sync/ops/workspaceFileSystem', async importOriginal => ({ ...await importOriginal<object>(),
    workspaceStatFile: async (_target: unknown, path: string, options?: { includeContentHash?: boolean }) => {
        if (filesystem.broken) return { success: false, errorCode: 'offline' };
        if (path === '.' || path === APP_FEATURE_PAGE_FOLDER) {
            return { success: true, exists: path === '.' || filesystem.files.size > 0, kind: 'directory' };
        }
        const text = filesystem.files.get(path.split('/').at(-1)!);
        return text === undefined ? { success: true, exists: false } : { success: true, exists: true,
            kind: 'file', sizeBytes: Buffer.byteLength(text), ...(options?.includeContentHash ? { contentHash: sha(text) } : {}) };
    },
    workspaceListDirectory: async () => ({ success: true, entries: [...filesystem.files.keys()].map(name => ({ type: 'file', name })) }),
    workspaceReadFile: async (_target: unknown, path: string) => ({ success: true, content: Buffer.from(filesystem.files.get(path.split('/').at(-1)!)!).toString('base64') }),
}));
// Media: bytes become an address without a decoder, and the film is always at hand.
vi.mock('@/components/ui/media/useFilePreviewSource', async importOriginal => ({ ...await importOriginal<object>(),
    useFilePreviewSource: ({ enabled, source }: { enabled: boolean; source: FilePreviewSource }) => !enabled ? { status: 'disabled', uri: null, error: null }
        : { status: 'loaded', error: null, uri: source.kind === 'resource' ? `held:${source.id}` : source.kind === 'workspace' ? `project:${source.filePath}` : source.kind === 'bytes' ? 'held:bytes' : source.kind === 'uri' ? source.uri : 'other' },
}));
vi.mock('@/components/workspaces/files/file/videoFrameAccess', () => ({
    withVideoFrameSource: (_uri: string, render: (controls: MediaPlayerVideoControls) => Promise<unknown>) => render({
        seekTo: () => {}, readFrame: async () => ({ width: 16, height: 10, timeSeconds: 1, uri: 'data:image/png;base64,AAAA' }) }),
}));

let width = 1440;
installSessionFilesViewBoundaries({ platformOS: 'web', reactNativeOverrides: { useWindowDimensions: () => ({ width, height: 900, scale: 2, fontScale: 1 }) } });
await prepareSessionFilesViewTestkit();
const { AppMapReview } = await import('./AppMapReview');
const { useAppMapWriter } = await import('./useAppMapWriter');
const { WorkspaceRouteBody: SavedAppMapRoute } = await import('@/app/(app)/projects/app-map');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
const { ReviewDetailHost } = await import('../../detail/ReviewDetailHost');
const { Modal } = await import('@/modal');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');

const SESSION = 'tester';
const page = (name: string, title: string, more: Partial<AppFeaturePageV1> = {}): AppFeaturePageV1 => ({ name, title, way: [`Open ${title}`], tests: [], worksWhen: `${title} is there.`, ...more });
const SALE = page('sale', 'Sale', { group: 'Every day' });
const FIND = page('find', 'Find a sale', { group: 'Every day' });
const INVITE = page('invite', 'Invite somebody', { group: 'Settings' });
const EXPORT: AppFeaturePageV1 = { name: 'export', title: 'Export', way: [], tests: [], notReached: 'It asks for a password.' };
const crop = { x: 0, y: 0, width: 16, height: 10 };
const report: ReviewTryItReportV1 = {
    v: 1, targets: [{ targetId: 'main', kind: 'browser' }], scenarios: [SALE, FIND, INVITE].map(({ name, title }) => ({ scenarioId: name, title })), notCovered: [],
    sourceTurn: { sessionId: SESSION, startSeqInclusive: 1, endSeqInclusive: 99, invocationRecordId: 'turn' },
    steps: [SALE, FIND, INVITE].map(({ name, title }) => ({ scenarioId: name, stepId: name, targetId: 'main', attempt: 1, occurrence: 1, title, verdict: 'passed' as const,
        actions: [{ requestId: `see-${name}`, actionId: 'browser.automation.click', status: 'succeeded' as const }], moments: [{ recordingId: 'film', chapterId: name }] })),
    recordings: [{ recordingId: 'film', sessionId: SESSION, targetId: 'main', coverage: 'complete', durationMs: 9000,
        mediaRef: { refKind: 'sessionMedia', mediaKind: 'video', mediaId: 'video', mimeType: 'video/mp4', sizeBytes: 1200 },
        chapters: [SALE, FIND, INVITE].map(({ name }, index) => ({ v: 1 as const, chapterId: name, actionId: 'browser.automation.click', actionKind: 'click',
            startOffsetMs: index * 1000, endOffsetMs: index * 1000 + 900, status: 'succeeded' as const, requesterClass: 'agent' as const, diagnosticsRefs: [] })) }],
};
/** The tester's Session already holds its instruction and first words. */
const FIRST_ROW = 11;
const rowOf = (feature: AppFeaturePageV1, index: number) => SessionMessageV1Schema.parse({ id: `row-${index + 1}`, seq: FIRST_ROW + index, localId: null, sidechainId: null, messageRole: 'agent', createdAt: index + 1,
    content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: `row-${index + 1}`, data: { type: 'worker-report', summary: feature.title, by: { kind: 'session', id: SESSION }, eventId: `row-${index + 1}`,
        appFeature: { page: feature, ...(feature.notReached ? {} : { evidence: { requestId: `see-${feature.name}`, targetId: 'main' }, picture: { kind: 'request', requestId: `see-${feature.name}`, crop } }) } } } } } });

type State = 'running' | 'completed' | 'failed' | 'cancelled';
const roundOf = (state: State) => ({ ordinal: 1, state, startedAt: 1_767_200_000_000, ...(state === 'running' ? { finishedAt: null } : { finishedAt: 1_767_200_600_000 }), reviewerIds: ['qa'], tryItReviewerIds: ['qa'],
    reviewerDisplayNames: { qa: 'Claude' }, runs: [], reviewerOutcomes: [{ reviewerId: 'qa', outcome: state === 'running' ? 'completed' as const : state, tryIt: report }] });
type Writer = { result: AppMapWriteResult; calls: Parameters<AppMapWriter['write']>[0][] };

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
let rows: ReturnType<typeof rowOf>[] = [];
beforeEach(() => { rows = []; filesystem.files.clear(); filesystem.broken = false; width = 1440; localStorage.clear(); installImageAnnotationCanvasBoundary({ width: 16, height: 10, pixels: new Uint8ClampedArray(16 * 10 * 4) }); });
afterEach(async () => { retirePresentationNotice(); vi.restoreAllMocks(); vi.unstubAllGlobals(); await standardCleanup(); await fixture?.dispose(); fixture = undefined; });

const OID = 'a'.repeat(40);
const scmFacts = {
    projectKey: 'm1:/work/ledger', fetchedAt: 1, capabilities: createScmCapabilities({ writeCommit: true, writeCommitPathSelection: true, writeCommitExpectedBase: true }),
    repo: { isRepo: true, rootPath: '/work/ledger', backendId: 'git', mode: '.git', worktrees: [], remotes: [] },
    branch: { head: 'feature', headOid: OID, detached: false, upstream: null, ahead: 0, behind: 0 },
    hostingProvider: null, hasConflicts: false, entries: [],
    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
};

async function home(reviewId: string, rpc?: NonNullable<Parameters<typeof createSessionFilesViewFixture>[0]>['rpc']) {
    const session = createSessionFixture({ id: SESSION, encryptionMode: 'plain', access: createSessionAccessFixture('owner'), metadata: { path: '/work/ledger', machineId: 'm1', host: 'tester.local' } });
    fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, sessionId: SESSION, rootPath: '/work/ledger', settings: { scmGitIdentity: repositoryFilesPullRequestGitIdentity }, rpc, request: createSessionReadBatchFetchBoundary(async url => {
        const { pathname, searchParams } = new URL(String(url));
        if (pathname === `/v2/sessions/${SESSION}`) return Response.json(createPlainSessionByIdResponseFixture(session));
        if (pathname === `/v1/sessions/${SESSION}/messages`) return Response.json({ messages: rows.filter(({ seq }) => seq > Number(searchParams.get('afterSeq') ?? 0)), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
        if (pathname === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
        return Response.json({}, { status: 404 });
    }) });
    if (rpc) {
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected the requester Account to be restored');
        fixture.storage.getState().applySettingsForScope(scope, { ...fixture.storage.getState().settings, scmGitIdentity: repositoryFilesPullRequestGitIdentity }, 1);
    }
    return fixture;
}

/** The Review's page with what stands around it: the window it opens, and a round that changes. */
async function open(options: Readonly<{ reviewId?: string; state?: State; writer?: Writer; stopped?: string }> = {}) {
    const reviewId = options.reviewId ?? 'explored';
    const { storage, scope, render } = fixture ?? await home(reviewId);
    type Sheet = { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
    let sheet: Sheet | null = null;
    let redraw = () => {};
    vi.spyOn(Modal, 'show').mockImplementation(config => { sheet = config as unknown as Sheet; redraw(); return 'sheet'; });
    let setState!: (state: State) => void;
    const writer: AppMapWriter | null = options.writer ? { repository: 'ledger/ledger', visibility: 'private', branch: 'main', ways: ['pull_request', 'commit'], openUrl: () => {},
        write: async input => { options.writer!.calls.push(input); return options.writer!.result; } } : null;
    function Page() {
        const [state, set] = React.useState<State>(options.state ?? 'completed');
        const [, draw] = React.useReducer((count: number) => count + 1, 0);
        setState = set;
        redraw = draw;
        const { binding: lifetime } = useServerCredentialAccountScopeBinding(scope.serverId);
        const round = React.useMemo(() => ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [roundOf(state)] }).rounds[0]!, [state]);
        return <>
            <AppMapReview lifetime={lifetime} reviewId={reviewId} title="Go through ledger" round={round} workflowRunId={null} enabled active nameOf={() => 'Claude'}
                stop={state === 'running' ? { title: 'Stop', onPress: () => {} } : null} stopWatch={null} stopped={options.stopped ?? null} writer={options.reviewId === 'real-writer' ? undefined : writer}><div data-testid="ordinary" /></AppMapReview>
            {sheet ? <sheet.component {...sheet.props} onClose={() => { sheet = null; draw(); }} /> : null}
        </>;
    }
    const screen = await render(<Page />);
    const there = (id: string) => vi.waitFor(() => { const node = screen.findHostByTestId(id); expect(node, `${id} in ${screen.getTextContent()}`).not.toBeNull(); return node!; }, { timeout: 5000 });
    const gone = (id: string) => vi.waitFor(() => expect(screen.findHostByTestId(id), id).toBeNull(), { timeout: 5000 });
    const press = async (id: string) => { await there(id); await screen.pressByTestIdAsync(id); };
    return { screen, there, gone, press, sheetOpen: () => sheet !== null,
        async arrive(feature: AppFeaturePageV1) {
            rows.push(rowOf(feature, rows.length));
            const current = storage.getState().sessions[SESSION]!;
            await act(async () => { storage.getState().applySessions([{ ...current, seq: FIRST_ROW + rows.length - 1 }]); });
        },
        async round(state: State) { await act(async () => setState(state)); },
        async menu(name: string, item: string) { await press(`app-map:more:${name}`); await press(`app-map:menu:${item}`); },
        async type(id: string, value: string) { const field = await there(id); await act(async () => { field.props.onChangeText(value); }); await act(async () => { (await there(id)).props.onSubmitEditing(); }); },
        async undo() { await act(async () => readPresentationNotice()!.undo!.run()); } };
}
/** The route Edit opens, on the files as they stand in the project. */
async function openSaved(test: string, repo: ReturnType<typeof repository>, feature = 'sale') {
    const { render, scope, storage } = await home(test, repo.rpc);
    await act(async () => applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'ledger', serverId: scope.serverId, machineId: 'm1', rootPath: '/work/ledger', createdAtMs: 1 }] }));
    const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), canGoBack: () => true };
    let sheet: { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> } | null = null;
    let redraw = () => {};
    vi.spyOn(Modal, 'show').mockImplementation(config => { sheet = config as never; redraw(); return 'sheet'; });
    const value = { tabId: 'app-map', ref: { kind: 'projects', params: { workspaceRefId: 'ledger', serverId: scope.serverId, feature } }, pathname: '/projects/app-map',
        focused: true, visible: true, isFocused: () => true, navigation };
    function Page() {
        const [, draw] = React.useReducer((count: number) => count + 1, 0);
        redraw = draw;
        return <DestinationInstanceContext.Provider value={value as never}>
            <SavedAppMapRoute />
            {sheet ? <sheet.component {...sheet.props} onClose={() => { sheet = null; draw(); }} /> : null}
        </DestinationInstanceContext.Provider>;
    }
    const screen = await render(<Page />);
    const there = (id: string) => vi.waitFor(() => { const node = screen.findHostByTestId(id); expect(node, `${id} in ${screen.getTextContent()}`).not.toBeNull(); return node!; }, { timeout: 5000 });
    const press = async (id: string) => { await there(id); await screen.pressByTestIdAsync(id); };
    const name = async (id: string, title: string) => { const field = await there(`app-map:name-field:${id}`); await act(async () => { field.props.onChangeText(title); });
        await act(async () => { (await there(`app-map:name-field:${id}`)).props.onSubmitEditing(); }); };
    return { screen, there, press, name, navigation, sheetOpen: () => sheet !== null };
}
const has = (screen: { getTextContent: () => string }, ...words: string[]) => { for (const word of words) expect(screen.getTextContent()).toContain(word); };

it('fills the map one feature after the other, shows it again after reopening, and goes over into the proposal', async () => {
    await home('filling');
    const first = await open({ reviewId: 'filling', state: 'running' });
    await first.there('ordinary');
    await first.arrive(SALE);
    await first.there('app-map:found:sale');
    expect(first.screen.findHostByTestId('ordinary')).toBeNull();
    expect(first.screen.findHostByTestId('app-map:found:find')).toBeNull();
    await first.arrive(FIND);
    await first.there('app-map:found:find');
    await first.arrive(EXPORT);
    await first.there('app-map:found:export');
    has(first.screen, 'Going through ledger', 'Every day', 'Not reached');
    await first.screen.unmount();

    const again = await open({ reviewId: 'filling', state: 'running' });
    await again.there('app-map:found:sale');
    await again.there('app-map:found:export');
    await again.round('completed');
    await again.there('app-map:proposal');
    has(again.screen, 'This is what ledger can do', 'It asks for a password.');
    await again.screen.unmount();
});

it('renames, joins under one name, takes all of it back with one press, and separates again', async () => {
    await home('joining');
    rows = [SALE, FIND, INVITE].map(rowOf);
    const map = await open({ reviewId: 'joining' });
    await map.press('app-map:name:sale');
    await map.type('app-map:name-field:sale', 'Sell something');
    await map.there('app-map:name:sale');
    has(map.screen, 'Sell something');
    await map.menu('find', 'join');
    await map.there('app-map:joining');
    await map.press('app-map:picture-button:sale');
    await map.type('app-map:name-field:sale', 'Sales');
    await map.there('app-map:joined:sale');
    await map.gone('app-map:tile:find');
    has(map.screen, 'Sales');
    await map.undo();
    await map.there('app-map:tile:find');
    has(map.screen, 'Sell something');
    await map.menu('find', 'join');
    await map.there('app-map:joining');
    await map.press('app-map:picture-button:sale');
    await map.gone('app-map:tile:find');
    await map.menu('sale', 'separate');
    await map.there('app-map:tile:find');
    await map.menu('invite', 'out');
    await map.gone('app-map:tile:invite');
    await map.undo();
    await map.there('app-map:tile:invite');
    // Without somebody who can write it, nothing offers to.
    expect(map.screen.findHostByTestId('app-map:keep')).toBeNull();
    await map.screen.unmount();
});

it('leaves a picture out for good: after reopening, after joining, and out of what goes into the project', async () => {
    await home('no-picture');
    rows = [SALE, FIND].map(rowOf);
    const writer: Writer = { result: { kind: 'pull_request', number: 12, url: 'https://example.test/12' }, calls: [] };
    const first = await open({ reviewId: 'no-picture', writer });
    await first.there('app-map:picture:sale:image');
    await first.menu('sale', 'picture');
    await first.press('app-map-picture:choice:none');
    await first.press('app-map-picture:use');
    await first.gone('app-map:picture:sale:image');
    await first.there('app-map:picture:find:image');
    await first.screen.unmount();

    const again = await open({ reviewId: 'no-picture', writer });
    await again.there('app-map:picture:find:image');
    expect(again.screen.findHostByTestId('app-map:picture:sale:image')).toBeNull();
    await again.press('app-map:keep');
    await again.press('app-map-keep:page:sale');
    await again.there('app-map-keep:text:sale');
    await again.press('app-map-keep:write');
    await again.there('app-map:pull-request');
    has(again.screen, 'Pull request #12 is open', '2 pages and 1 picture, as you left them.');
    expect(writer.calls[0]).toMatchObject({ way: 'pull_request' });
    expect(writer.calls[0]!.files.map(({ path }) => path).sort()).toEqual(['.happier/app/find.md', '.happier/app/find.png', '.happier/app/sale.md']);
    const text = (name: string) => String(writer.calls[0]!.files.find(({ path }) => path.endsWith(`${name}.md`))!.content);
    expect(text('find')).toContain('find.png');
    expect(text('sale')).not.toContain('.png');
    await again.screen.unmount();
});

it.each([['refused', { kind: 'refused', message: 'Somebody changed sale.md.' }, ['Nothing was written', 'Somebody changed sale.md.']],
    ['partly written', { kind: 'partly', message: 'The computer went away.', paths: ['.happier/app/sale.md'], branch: 'main', leftover: '/work/map' }, ['Only a part was written', 'The computer went away.', 'Written: .happier/app/sale.md', 'still there: /work/map']],
    ['perhaps written', { kind: 'unknown', message: '' }, ['It isn’t certain whether this was written', 'Look in the project before you save it again.']]] as const)('says when it was %s, and keeps the window for another try', async (_name, result, words) => {
    await home('refused');
    rows = [SALE].map(rowOf);
    const writer: Writer = { result, calls: [] };
    const map = await open({ reviewId: 'refused', writer });
    await map.press('app-map:keep');
    await map.press('app-map-keep:way:commit');
    await map.press('app-map-keep:write');
    await map.there('app-map-keep:problem');
    has(map.screen, ...words);
    expect(map.sheetOpen()).toBe(true);
    writer.result = { kind: 'committed', branch: 'main' };
    await map.press('app-map-keep:write');
    await map.there('app-map:committed');
    expect(writer.calls.map(({ way }) => way)).toEqual(['commit', 'commit']);
    await map.screen.unmount();
});

it('offers no write when the project already has all of it, and none while its pages can’t be read', async () => {
    await home('unchanged');
    // Exactly what this exploration found, picture and all, is in the project already.
    rows = [EXPORT].map(rowOf);
    filesystem.files.set('export.md', writeAppFeaturePageV1({ ...EXPORT, order: 1 }));
    const map = await open({ reviewId: 'unchanged', writer: { result: { kind: 'committed', branch: 'main' }, calls: [] } });
    await map.there('app-map:nothing-changed');
    expect(map.screen.findHostByTestId('app-map:keep')).toBeNull();
    await map.press('app-map:name:export');
    await map.type('app-map:name-field:export', 'Export everything');
    await map.there('app-map:keep');
    await map.screen.unmount();

    filesystem.broken = true;
    const offline = await open({ reviewId: 'unchanged', writer: { result: { kind: 'committed', branch: 'main' }, calls: [] } });
    await offline.there('app-map:unread');
    expect(offline.screen.findHostByTestId('app-map:keep')).toBeNull();
    await offline.screen.unmount();
});

it('keeps what a stopped exploration found, says why it stopped, and removes nothing it didn’t get to', async () => {
    await home('stopped');
    rows = [SALE].map(rowOf);
    filesystem.files.set('invite.md', writeAppFeaturePageV1({ ...INVITE, order: 4 }));
    const writer: Writer = { result: { kind: 'committed', branch: 'main' }, calls: [] };
    const map = await open({ reviewId: 'stopped', state: 'failed', stopped: 'Claude reached its usage limit.', writer });
    await map.there('app-map:tile:invite');
    await map.there('app-map:tile:sale');
    has(map.screen, 'It stopped before the end', 'Claude reached its usage limit.');
    await map.press('app-map:keep');
    await map.press('app-map-keep:write');
    await map.there('app-map:committed');
    expect(writer.calls[0]!.files.map(({ path, content }) => [path, content === null])).toEqual([['.happier/app/sale.md', false], ['.happier/app/sale.png', false]]);
    await map.screen.unmount();
});

it('can be corrected with the keyboard alone', async () => {
    await home('keyboard');
    rows = [SALE, FIND].map(rowOf);
    vi.stubGlobal('window', new EventTarget());
    const map = await open({ reviewId: 'keyboard' });
    await map.press('app-map:name:sale');
    const field = await map.there('app-map:name-field:sale');
    await act(async () => { field.props.onChangeText('Something else'); });
    await act(async () => { field.props.onKeyPress({ nativeEvent: { key: 'Escape' }, stopPropagation: () => {} }); });
    await map.there('app-map:name:sale');
    expect(map.screen.getTextContent()).not.toContain('Something else');
    await map.menu('find', 'join');
    await map.there('app-map:joining');
    await act(async () => { window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })); });
    await map.gone('app-map:joining');
    await map.menu('find', 'picture');
    const none = await map.there('app-map-picture:choice:none');
    expect(none.props.tabIndex).toBe(-1);
    const radios = map.screen.findAll(node => typeof node.type === 'string' && String(node.props.testID ?? node.props['data-testid'] ?? '').startsWith('app-map-picture:choice:'));
    const on = radios.find(radio => radio.props.tabIndex === 0)!;
    await act(async () => { on.props.onKeyDown({ key: 'ArrowLeft', nativeEvent: { key: 'ArrowLeft' }, preventDefault: () => {}, stopPropagation: () => {} }); });
    expect((await map.there('app-map-picture:choice:none')).props.tabIndex).toBe(0);
    await map.screen.unmount();
});

it.each([['running', 'app-map:making'], ['failed', 'app-map:proposal'], ['cancelled', 'app-map:proposal']] as const)('stands on the page of an ordinary Review whose round is %s', async (state, shown) => {
    const reviewId = `host-${state}`;
    const { artifacts, render, scope } = await home(reviewId);
    rows = [SALE].map(rowOf);
    const artifact = { id: reviewId, sourceServerId: scope.serverId, title: 'Ledger', isDecrypted: true, header: { kind: 'review.v1' as const, v: 1 as const, reviewId, title: 'Ledger' },
        body: JSON.stringify({ v: 1, rounds: [roundOf(state)] }), ownerAccountId: 'alice', access: 'owner' as const, storageMode: 'plain' as const, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact as never, 'alice'));
    const screen = await render(<ReviewDetailHost artifact={artifact as never} bodyState="ready" onRetry={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId(shown), screen.getTextContent()).not.toBeNull(), { timeout: 10_000 });
    expect(screen.findHostByTestId('app-map:stopped') !== null).toBe(state !== 'running');
    // One sentence says that it stopped.
    if (state === 'cancelled') expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.glanceStopped'));
    await screen.unmount();
}, 30_000);

it.each(['tester session', 'Project checkout'] as const)('shows map pictures and fallback text for unreached features of a %s review', async source => {
    const reviewId = source === 'tester session' ? 'chosen-features' : 'chosen-project-features';
    const { artifacts, render, scope } = await home(reviewId);
    filesystem.files.set('invite.md', writeAppFeaturePageV1({ ...INVITE, picture: { file: 'invite.png', date: '2026-12-31' } }));
    filesystem.files.set('find.md', writeAppFeaturePageV1(FIND));
    const { sourceTurn, ...withoutTurn } = report;
    const round = { ...roundOf('completed'), ...(source === 'Project checkout' ? {
        comparisonCapture: { target: { kind: 'machine', machineId: scope.machineId }, input: {
            cwd: scope.rootPath, comparisonId: 'c'.repeat(64), source: { kind: 'workingTree' },
        } },
    } : {}) };
    const tryIt = { ...withoutTurn, ...(source === 'tester session' ? { sourceTurn } : {}),
        steps: report.steps.filter(step => step.scenarioId === 'sale'),
        scenarios: [SALE, INVITE, FIND].map(({ name, title }) => ({ scenarioId: name, title, reason: 'Uses the changed list' })) };
    const artifact = { id: reviewId, sourceServerId: scope.serverId, title: 'Ledger', isDecrypted: true, header: { kind: 'review.v1' as const, v: 1 as const, reviewId, title: 'Ledger' },
        body: JSON.stringify({ v: 1, rounds: [{ ...round, reviewerOutcomes: [{ reviewerId: 'qa', outcome: 'completed', tryIt }] }] }), ownerAccountId: 'alice', access: 'owner' as const, storageMode: 'plain' as const, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact as never, 'alice'));
    const screen = await render(<ReviewDetailHost artifact={artifact as never} bodyState="ready" onRetry={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa'), screen.getTextContent()).not.toBeNull(), { timeout: 10_000 });
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:feature:invite')?.findAll(node => node.props?.source?.uri === 'project:.happier/app/invite.png').length, screen.getTextContent())
        .toBeGreaterThan(0), { timeout: 10_000 });
    expect(screen.getTextContent()).toContain(FIND.worksWhen);
    await screen.unmount();
}, 30_000);

type MachineRpc = NonNullable<NonNullable<Parameters<typeof createSessionFilesViewFixture>[0]>['rpc']>;
const MAIN = 'b'.repeat(40);
const MADE = 'c'.repeat(40);
const worktree = { path: '/work/ledger/.worktrees/app-map', branchName: 'app-map-2' };
const provider = { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com', nameWithOwner: 'acme/ledger', urlSafety: { allowedSchemes: ['https:'] } };
const appPath = (name: string) => `${APP_FEATURE_PAGE_FOLDER}/${name}`;
const original = 'old page\r\n';
const changedFile = { path: appPath('sale.md'), content: 'new page', previousText: original };
const newFile = { path: appPath('find.md'), content: 'new feature' };
const png = { path: appPath('sale.png'), content: Uint8Array.of(0, 1, 255) };
const committed = { kind: 'commit', headCommit: MADE, branchName: 'feature' };

function repository(options: { hosted?: boolean; exists?: boolean; offline?: boolean; act?: (method: string) => unknown } = {}) {
    const writes: { method: string; input: unknown }[] = [];
    const snapshots = vi.fn();
    const baseReads: unknown[] = [];
    const rpc: MachineRpc = ({ method, payload }) => {
        const input = payload && typeof payload === 'object' && 'input' in payload && 'kind' in payload && payload.kind === 'targeted_action_rpc'
            ? payload.input : payload;
        switch (method) {
            case RPC_METHODS.SCM_BACKEND_DESCRIBE:
                return { success: true, backendId: 'git', isRepo: options.exists !== false, capabilities: scmFacts.capabilities };
            case RPC_METHODS.SCM_STATUS_SNAPSHOT:
                snapshots(input);
                if (options.offline) return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE, error: 'RPC target unavailable' };
                return { success: true, snapshot: { ...scmFacts, repo: { ...scmFacts.repo, isRepo: options.exists !== false,
                    ...(options.hosted ? { defaultBranch: 'main', defaultRef: 'origin/main' } : {}) }, hostingProvider: options.hosted ? provider : null } };
            case RPC_METHODS.SCM_LOG_LIST:
                return { success: true, entries: [], revisionRange: { kind: 'revisionRange', historyComplete: true,
                    baseOid: OID, headOid: MAIN, headRef: 'origin/main' } };
            case RPC_METHODS.SCM_FILE_READ: {
                baseReads.push(input);
                const path = input && typeof input === 'object' && 'path' in input ? input.path : null;
                return path === changedFile.path
                    ? { success: true, contentBase64: Buffer.from(original).toString('base64'), sizeBytes: Buffer.byteLength(original), sha256: sha(original) }
                    : { success: false, errorCode: 'not_found' };
            }
            case RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES:
            case RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES:
                writes.push({ method, input });
                return options.act ? options.act(method) : committed;
            default:
                return undefined;
        }
    };
    return { rpc, snapshots, writes, baseReads };
}

async function writerFor(test: string, repo: ReturnType<typeof repository>) {
    const { scope, render } = await home(test, repo.rpc);
    const projectScope = { serverId: scope.serverId, machineId: 'm1', rootPath: '/work/ledger' };
    let writer: AppMapWriter | null = null;
    function Probe() {
        const { binding: lifetime } = useServerCredentialAccountScopeBinding(scope.serverId);
        return lifetime ? <WithLifetime lifetime={lifetime} /> : null;
    }
    function WithLifetime({ lifetime }: { lifetime: NonNullable<ReturnType<typeof useServerCredentialAccountScopeBinding>['binding']> }) {
        ({ writer } = useAppMapWriter({ lifetime, scope: projectScope, active: true }));
        return null;
    }
    const screen = await render(<Probe />);
    const ready = async () => {
        await vi.waitFor(() => expect(writer, JSON.stringify(repo.snapshots.mock.calls)).not.toBeNull(), { timeout: 5000 });
        return writer!;
    };
    return { screen, ready, writer: () => writer };
}

it('offers Keep on the proposal when the tester checkout has a branch and no writer is supplied', async () => {
    const repo = repository();
    await home('real-writer', repo.rpc);
    rows = [SALE].map(rowOf);
    const map = await open({ reviewId: 'real-writer', state: 'running' });
    await map.there('app-map:found:sale');
    expect(repo.snapshots).not.toHaveBeenCalled();
    await map.round('completed');
    await map.there('app-map:proposal');
    await map.press('app-map:keep');
    expect(map.screen.findHostByTestId('app-map-keep:way:pull_request')).toBeNull();
    await map.press('app-map-keep:write');
    await map.there('app-map:committed');
    expect(repo.writes).toEqual([{ method: RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES, input: expect.objectContaining({ baseCommit: OID, baseBranch: 'feature' }) }]);
});

it('offers Keep when the Review is opened before its tester’s Session was ever loaded', async () => {
    const repo = repository();
    const { storage } = await home('real-writer', repo.rpc);
    rows = [SALE].map(rowOf);
    await act(async () => { storage.setState(({ sessions: { [SESSION]: _, ...sessions } }) => ({ sessions, sessionListRowsByServerId: {} })); });
    expect(storage.getState().sessions[SESSION]).toBeUndefined();
    const map = await open({ reviewId: 'real-writer' });
    await map.there('app-map:proposal');
    await map.there('app-map:keep');
});

it('names unreadable pages when every saved page is unreadable', async () => {
    await home('unreadable-map');
    filesystem.files.set('broken.md', 'No title.');
    filesystem.files.set('other.md', '## Notes');
    rows = [SALE].map(rowOf);
    const map = await open({ reviewId: 'unreadable-map' });
    await map.there('app-map:unread');
    has(map.screen, '2 files', 'broken.md', 'other.md');
    expect(map.screen.findHostByTestId('app-map:nothing')).toBeNull();
    expect(map.screen.findHostByTestId('app-map:keep')).toBeNull();
});

it('names the one page that can’t be read and says that the others are shown', async () => {
    await home('one-unreadable');
    filesystem.files.set('broken.md', 'No title.');
    filesystem.files.set('other.md', '# Take a month as a file\n');
    rows = [SALE].map(rowOf);
    const map = await open({ reviewId: 'one-unreadable' });
    await map.there('app-map:unread');
    has(map.screen, 'broken.md can’t be read right now', 'The others are shown', 'Take a month as a file');
});

it('takes the ordinary Session’s original Markdown into the proposal without a Project row', async () => {
    await home('session-map');
    const markdown = '\uFEFF---\nowner: operations\n---\n# Session sales\n\n## Notes\nKeep this.\n';
    filesystem.files.set('sale.md', markdown);
    const writer: Writer = { result: { kind: 'committed', branch: 'main' }, calls: [] };
    rows = [FIND].map(rowOf);
    const map = await open({ reviewId: 'session-map', writer });
    await map.press('app-map:name:sale');
    await map.type('app-map:name-field:sale', 'Session deals');
    await map.press('app-map:keep');
    await map.press('app-map-keep:write');
    await map.there('app-map:committed');
    expect(writer.calls[0]?.files).toContainEqual(expect.objectContaining({
        path: '.happier/app/sale.md', previousText: markdown,
        content: expect.stringContaining('## Notes\nKeep this.'),
    }));
});

it('says that the project can’t be read when its computer doesn’t answer, and offers Keep after Retry', async () => {
    const options = { offline: true };
    const repo = repository(options);
    await home('real-writer', repo.rpc);
    rows = [SALE].map(rowOf);
    const map = await open({ reviewId: 'real-writer' });
    await map.there('app-map:unread');
    expect(map.screen.findHostByTestId('app-map:keep')).toBeNull();
    options.offline = false;
    await map.press('app-map:unread-action');
    await map.there('app-map:keep');
    await map.gone('app-map:unread');
});

it('commits the changed page, new page and picture with exact file expectations in one Action', async () => {
    const repo = repository();
    filesystem.files.set('sale.md', original);
    filesystem.files.set('sale.png', 'old picture bytes');
    const writer = await (await writerFor('commit-map', repo)).ready();
    expect(writer).toMatchObject({ repository: 'ledger', visibility: 'unknown', ways: ['commit'] });
    await expect(writer.write({ way: 'commit', title: 'Keep map', files: [changedFile, newFile, png] }, new AbortController().signal))
        .resolves.toEqual({ kind: 'committed', branch: 'feature' });
    expect(repo.writes).toEqual([{ method: RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES, input: expect.objectContaining({
        cwd: '/work/ledger', baseCommit: OID, baseBranch: 'feature', files: [
            { path: changedFile.path, content: changedFile.content, expectedHash: sha(original) },
            { ...newFile, expectedHash: null },
            { path: png.path, content: { base64: 'AAH/' }, expectedHash: sha('old picture bytes') },
        ],
    }) }]);
});

it('refuses a stale page even when a new page was first in the request', async () => {
    filesystem.files.set('sale.md', 'changed elsewhere');
    const repo = repository();
    const writer = await (await writerFor('stale-map', repo)).ready();
    await expect(writer.write({ way: 'commit', title: 'Keep map', files: [newFile, changedFile] }, new AbortController().signal))
        .resolves.toMatchObject({ kind: 'refused' });
    expect(repo.writes).toEqual([]);
});

it('checks the immutable base, omits an absent removal, and continues an acknowledged pull request', async () => {
    const url = 'https://github.com/acme/ledger/pull/12';
    const issue = vi.fn().mockReturnValueOnce({ kind: 'partial', stage: 'pullRequest', errorCode: 'COMMAND_FAILED',
        writtenPaths: [changedFile.path, newFile.path], worktree, headCommit: MADE }).mockReturnValueOnce({
        kind: 'pullRequest', headCommit: MADE, branchName: worktree.branchName,
        pullRequest: { provider, number: null, title: 'Keep map', url, baseBranch: 'main', headBranch: worktree.branchName, state: 'open' },
    });
    filesystem.files.set('sale.md', 'current checkout differs from the base');
    const repo = repository({ hosted: true, act: issue });
    const writer = await (await writerFor('pull-map', repo)).ready();
    const signal = new AbortController().signal;
    expect(writer).toMatchObject({ ways: ['pull_request', 'commit'], repository: 'acme/ledger', visibility: 'unknown' });
    const input = { way: 'pull_request' as const, title: 'Keep map', files: [changedFile, newFile,
        { path: appPath('removed.md'), content: null, previousText: 'only on the checkout' }] };
    await expect(writer.write(input, signal)).resolves.toMatchObject({ kind: 'partly', paths: [changedFile.path, newFile.path],
        branch: worktree.branchName, leftover: worktree.path });
    await expect(writer.write(input, signal)).resolves.toEqual({ kind: 'pull_request', number: null, url });
    expect(repo.baseReads).toEqual(input.files.map(({ path }) => expect.objectContaining({ path, selector: { commit: MAIN } })));
    const write = { cwd: '/work/ledger', baseCommit: MAIN, baseBranch: 'main', title: input.title,
        files: [{ path: changedFile.path, content: changedFile.content }, newFile] };
    expect(repo.writes).toEqual([
        { method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES, input: expect.objectContaining(write) },
        { method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES, input: expect.objectContaining({ ...write,
            continuation: { worktree, headCommit: MADE, writtenPaths: [changedFile.path, newFile.path] } }) },
    ]);
});

it.each([
    ['declined', { ok: false, errorCode: 'approval_rejected', error: 'Declined' }, 'not_run'],
    ['lost', { ok: false, errorCode: 'outcome_unknown', error: 'Acknowledgement lost', effectAttempted: true }, 'unknown'],
    ['unreadable', { kind: 'unexpected' }, 'unknown'],
] as const)('reports a %s answer without claiming a refusal', async (scenario, reply, kind) => {
    const repo = repository({ act: () => reply });
    const writer = await (await writerFor(`answer-${scenario}`, repo)).ready();
    const result = await writer.write({ way: 'commit', title: 'Keep map', files: [newFile] }, new AbortController().signal);
    expect(result).toEqual(kind === 'not_run' ? { kind } : { kind, message: expect.any(String) });
    expect(repo.writes).toHaveLength(1);
});

it('says in words that the project changed meanwhile when the computer refuses', async () => {
    const repo = repository({ act: () => ({ kind: 'partial', stage: 'commit', errorCode: 'COMMIT_HEAD_CHANGED' }) });
    const writer = await (await writerFor('moved-map', repo)).ready();
    await expect(writer.write({ way: 'commit', title: 'Keep map', files: [newFile] }, new AbortController().signal))
        .resolves.toEqual({ kind: 'refused', message: expect.stringContaining('changed meanwhile'), changed: true });
});

it.each(['EACCES', 'EROFS'])('keeps the sheet and what was typed when the project folder is read-only (%s)', async errorCode => {
    const repo = repository({ act: () => ({ kind: 'partial', stage: 'commit', errorCode }) });
    const copied = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: copied } });
    await home('real-writer', repo.rpc);
    rows = [SALE].map(rowOf);
    const map = await open({ reviewId: 'real-writer' });
    await map.press('app-map:name:sale');
    await map.type('app-map:name-field:sale', 'Sell something');
    await map.press('app-map:keep');
    await map.press('app-map-keep:write');
    await map.there('app-map-keep:problem');
    has(map.screen, 'These files can’t be written', 'Copy');
    expect(map.screen.getTextContent()).not.toContain('Nothing was written');
    expect(map.sheetOpen()).toBe(true);
    await map.press('app-map-keep:problem-action');
    await vi.waitFor(() => expect(copied).toHaveBeenCalledWith(expect.stringContaining('# Sell something')));
    has(map.screen, 'Sell something', 'Copied');
});

it.each(['COMMAND_FAILED', 'COMMIT_HEAD_CHANGED', 'BACKEND_UNAVAILABLE'])('never calls the folder read-only for %s', async errorCode => {
    const repo = repository({ act: () => ({ kind: 'partial', stage: 'commit', errorCode }) });
    const writer = await (await writerFor(`other-${errorCode.toLowerCase()}`, repo)).ready();
    const result = await writer.write({ way: 'commit', title: 'Keep map', files: [newFile] }, new AbortController().signal);
    expect(result).toMatchObject({ kind: 'refused', message: expect.any(String) });
    expect(result).not.toHaveProperty('readOnly');
});

it('stays unavailable in a folder with no repository', async () => {
    const repo = repository({ exists: false });
    const probe = await writerFor('folder-map', repo);
    await vi.waitFor(() => expect(repo.snapshots).toHaveBeenCalled());
    expect(probe.writer()).toBeNull();
    expect(repo.writes).toEqual([]);
});

it('does not send a write after cancellation or closure', async () => {
    const repo = repository();
    const probe = await writerFor('closed-map', repo);
    const writer = await probe.ready();
    const controller = new AbortController();
    controller.abort();
    const input = { way: 'commit' as const, title: 'Keep map', files: [newFile] };
    await expect(writer.write(input, controller.signal)).resolves.toEqual({ kind: 'not_run' });
    await probe.screen.unmount();
    await expect(writer.write(input, new AbortController().signal)).resolves.toEqual({ kind: 'not_run' });
    expect(repo.writes).toEqual([]);
});

const SAVED = '---\nowner: operations\n---\n# Sale\n\nIt works when Sale is there.\n\n## Notes\nKeep this.\n';

it('opens the editor on the saved page and keeps what was corrected, with the rest of its Markdown', async () => {
    filesystem.files.set('sale.md', SAVED);
    filesystem.files.set('find.md', writeAppFeaturePageV1({ ...FIND, picture: { file: 'find.png', date: '2025-12-28' } }));
    const repo = repository();
    const editor = await openSaved('saved-map', repo);
    await editor.there('app-map:name-field:sale');
    has(editor.screen, 'Find a sale', 'Cancel');
    expect(editor.screen.getTextContent()).not.toContain('Nothing would change');
    // Its pictures are in the project already; none goes there from here.
    expect(editor.screen.getTextContent()).not.toContain('exactly as it stands here');
    // Nothing is corrected yet, so there is nothing to keep.
    expect(editor.screen.findHostByTestId('app-map:keep')).toBeNull();
    await editor.name('sale', 'Sell something');
    await editor.press('app-map:keep');
    await editor.press('app-map-keep:write');
    await editor.there('app-map:committed');
    expect(repo.writes).toEqual([{ method: RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES, input: expect.objectContaining({
        files: [{ path: appPath('sale.md'), content: SAVED.replace('# Sale', '# Sell something'), expectedHash: sha(SAVED) }] }) }]);
});

it('leaves a saved page as it is on Cancel', async () => {
    filesystem.files.set('sale.md', SAVED);
    const repo = repository();
    const editor = await openSaved('saved-cancel', repo);
    const ask = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    const answer = async (text: string) => { await vi.waitFor(() => expect(ask).toHaveBeenCalled());
        await act(async () => { ask.mock.calls.at(-1)![2]!.find(button => button.text === text)!.onPress!(); }); ask.mockClear(); };
    await editor.name('sale', 'Sell something');
    await editor.press('app-map:not-now');
    await answer('Keep editing');
    expect(editor.navigation.back).not.toHaveBeenCalled();
    has(editor.screen, 'Sell something');
    await editor.press('app-map:not-now');
    await answer('Discard');
    expect(editor.navigation.back).toHaveBeenCalledOnce();
    expect(repo.writes).toEqual([]);
});

it('leaves without a question when nothing was corrected', async () => {
    filesystem.files.set('sale.md', SAVED);
    const editor = await openSaved('saved-untouched', repository());
    const ask = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    await editor.press('app-map:not-now');
    await vi.waitFor(() => expect(editor.navigation.back).toHaveBeenCalledOnce());
    expect(ask).not.toHaveBeenCalled();
});

it('keeps a corrected page while another one can’t be read, and names that one', async () => {
    filesystem.files.set('sale.md', SAVED);
    filesystem.files.set('notes.md', 'Only some notes, without a title.\n');
    const repo = repository();
    const editor = await openSaved('saved-beside-unread', repo);
    await editor.there('app-map:unread');
    has(editor.screen, 'notes.md');
    await editor.name('sale', 'Sell something');
    await editor.press('app-map:keep');
    has(editor.screen, 'notes.md');
    await editor.press('app-map-keep:write');
    await editor.there('app-map:committed');
    expect(repo.writes).toEqual([{ method: RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES, input: expect.objectContaining({
        files: [{ path: appPath('sale.md'), content: SAVED.replace('# Sale', '# Sell something'), expectedHash: sha(SAVED) }] }) }]);
});

it('keeps what was typed and the editor open when the saved page’s folder is read-only', async () => {
    filesystem.files.set('sale.md', SAVED);
    const editor = await openSaved('saved-read-only', repository({ act: () => ({ kind: 'partial', stage: 'commit', errorCode: 'EACCES' }) }));
    await editor.name('sale', 'Sell something');
    await editor.press('app-map:keep');
    await editor.press('app-map-keep:write');
    await editor.there('app-map-keep:problem');
    has(editor.screen, 'These files can’t be written', 'Copy', 'Sell something');
    expect(editor.sheetOpen()).toBe(true);
    await editor.press('app-map-keep:cancel');
    await editor.there('app-map:proposal');
    has(editor.screen, 'Sell something');
    await editor.there('app-map:keep');
});

it('doesn’t overwrite a saved page somebody changed since it was opened', async () => {
    filesystem.files.set('sale.md', SAVED);
    const repo = repository();
    const editor = await openSaved('saved-changed', repo);
    await editor.name('sale', 'Sell something');
    filesystem.files.set('sale.md', `${SAVED}More.\n`);
    await editor.press('app-map:keep');
    await editor.press('app-map-keep:write');
    await editor.there('app-map-keep:problem');
    has(editor.screen, 'changed meanwhile', 'Sell something');
    expect(editor.screen.getTextContent()).not.toContain('These files can’t be written');
    expect(repo.writes).toEqual([]);
    // Read again, what was corrected stands on what is there now.
    has(editor.screen, 'Read again');
    await editor.press('app-map-keep:problem-action');
    await editor.press('app-map:keep');
    await editor.press('app-map-keep:write');
    await editor.there('app-map:committed');
    const now = `${SAVED}More.\n`;
    expect(repo.writes).toEqual([{ method: RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES, input: expect.objectContaining({
        files: [{ path: appPath('sale.md'), content: now.replace('# Sale', '# Sell something'), expectedHash: sha(now) }] }) }]);
});

it('says that the saved pages can’t be read and reads them again', async () => {
    filesystem.files.set('sale.md', SAVED);
    filesystem.broken = true;
    const editor = await openSaved('saved-unread', repository());
    await editor.there('app-map:unread');
    expect(editor.screen.findHostByTestId('app-map:proposal')).toBeNull();
    filesystem.broken = false;
    await editor.press('app-map:unread-action');
    await editor.there('app-map:name-field:sale');
});
