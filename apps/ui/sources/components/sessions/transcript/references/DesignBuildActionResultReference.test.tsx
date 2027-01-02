import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { ARTIFACT_VIEW_ONLY_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { buildSessionMediaCategoryDirectory, buildSessionMediaSessionDirectory } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { createSessionAccessFixture, createSessionFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { DESIGN_STUDIO_ID } from '@happier-dev/plugins-design/studio-paths';

import { createDeferred, createTestSessionTranscriptSource, flushHookEffects, makeToolCall, renderScreen, standardCleanup } from '@/dev/testkit';
import { wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({}).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, params) => params ? `${key} ${JSON.stringify(params)}` : key,
}));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { ToolView } = await import('@/components/tools/shell/views/ToolView');
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
const { PluginSurfaceDestinationNavigationBindingProvider } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');

const SAVE = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave });
const CARD = 'transcript-design-build', COMPARE = 'artifacts.browser.designBuild.compare';
const picture = { blobId: 'f86876b8-2fa5-44bc-8cb3-c1d938d59f18', sha256: 'a'.repeat(64), mime: 'image/png', sizeBytes: 3, width: 390, height: 844 };
const phone = { id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light', state: 'empty', reference: picture, built: picture };
const openSurface = vi.fn(async (..._args: unknown[]) => ({ ok: true as const }));
let serverId: string;
let syncBridge: Readonly<{ dispose: () => void }> | null = null;
let reads: Record<string, unknown>[];
let builds: Record<number, unknown>;
let deleted: number | null;
let refusal: string | null;

const build = (number: number, observations: readonly unknown[] = []) => ({ number, manifest: {
    v: 1, design: { serverId, artifactId: 'design' },
    author: { kind: 'agent', accountId: 'requester' }, selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, views: [phone], observations } });
const saved = (result: unknown) => makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
    input: { actionId: SAVE, input: { designArtifactRef: { serverId, artifactId: 'design' } } }, result: JSON.stringify({ ok: true, result }) });

async function renderCard(result: unknown) {
    const transcript = createTestSessionTranscriptSource({ sessionId: 'session-1', serverId, navigate: vi.fn() });
    const screen = await renderScreen(<PluginSurfaceDestinationNavigationBindingProvider binding={{ openSurface } as never}>
        {wrapWithSessionTranscriptSource(<ToolView tool={saved(result)} metadata={null} messages={[]} sessionId="session-1" serverId={serverId} messageId="message" />,
            { ...transcript, kind: 'app' })}
    </PluginSurfaceDestinationNavigationBindingProvider>);
    await vi.waitFor(() => expect(screen.findByTestId(CARD)).toBeTruthy());
    await flushHookEffects({ cycles: 20 });
    return screen;
}

async function publishAccountList() {
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    replacePluginAccountAvailabilityProjection({
        scope: { serverId, accountId: 'requester' },
        snapshot: { availabilityCursor: 1, snapshots: [], materializations: [], intentReads: [] },
    });
}

beforeEach(async () => {
    openSurface.mockClear();
    reads = [];
    deleted = null;
    refusal = null;
    await home.reset();
    serverId = await home.addHome({ name: 'Design Home', serverUrl: 'https://home', accountId: 'requester', currentAccount: true });
    syncBridge ??= await loadSyncSingletonForTests();
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const active = getActiveServerSnapshot();
    const credentials = await TokenStorage.getCredentialsForServerUrl(active.serverUrl, { serverId: active.serverId });
    if (!credentials) throw new Error('The active Home holds no Account');
    await restoreConnectionToActiveServer(credentials);
    await publishAccountList();
});

async function serveSavedBuildReads() {
    // The Action call leaves the App here; what a saved build holds is the Home's answer.
    vi.spyOn(await import('@/components/sharing/documents/runDesignPreviewAction'), 'runDesignPreviewAction').mockImplementation(async (_scope, action, input) => {
        const read = { action, ...(input as object) } as Record<string, unknown>;
        reads.push(read);
        if (refusal) return { ok: false, code: refusal, reason: refusal };
        if (read.number === deleted) return { ok: false, reason: 'artifact_design_build_deleted', code: 'artifact_design_build_deleted' } as never;
        return { ok: true, result: action === 'builtList' ? { builds: [] } : read.picture ? { picture: { data: 'AQID', mime: 'image/png' } } : builds[read.number as number] } as never;
    });
}
afterEach(async () => {
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    syncBridge?.dispose();
    syncBridge = null;
    vi.restoreAllMocks();
    standardCleanup();
});

it('stands as one pair under the save, and opens the comparison at that build and size', async () => {
    builds = { 1: build(1), 2: build(2, [{ id: 'gap', number: 1, viewId: 'phone', text: 'The gap is wider' }]) };
    await serveSavedBuildReads();
    const screen = await renderCard({ number: 2 });
    const { blobId, sha256, sizeBytes, mime } = picture;
    const reference = { blobId, sha256, sizeBytes, mime };
    await vi.waitFor(() => expect(reads.filter(read => read.picture)).toEqual(expect.arrayContaining([
        expect.objectContaining({ number: 2, picture: { viewId: 'phone', kind: 'reference', reference } }),
        expect.objectContaining({ number: 2, picture: { viewId: 'phone', kind: 'built', reference } }),
    ])));
    expect(reads.filter(read => read.action === 'builtRead' && read.number === 2 && !read.picture)).toHaveLength(1);
    expect(reads.filter(read => read.picture)).toHaveLength(2);
    expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.design');
    expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.built {"n":2}');
    expect(screen.findByTestId(CARD)?.props.accessibilityLabel).toBe(`${COMPARE} {"n":2}`);
    await act(async () => { screen.pressByTestId(CARD); });
    expect(openSurface.mock.lastCall?.slice(0, 2)).toMatchObject([{
        destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID }, input: { built: { number: 2, viewId: 'phone' } } }, { serverId: 'home' }]);
});

it('still shows the pair when the build before it was deleted', async () => {
    builds = { 2: build(2) };
    deleted = 1;
    await serveSavedBuildReads();
    const screen = await renderCard({ number: 2 });
    await vi.waitFor(() => expect(reads.some(read => read.picture)).toBe(true));
    expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.built {"n":2}');
});

it('says that the agent could not look, beside the design', async () => {
    await serveSavedBuildReads();
    const screen = await renderCard({ failedLook: { title: 'The site did not open', reason: 'The route returned 404', viewIds: [] } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.notLookedAt'));
    expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.noPictureYet');
    expect(reads).toEqual([expect.objectContaining({ action: 'builtList', projection: 'newest' })]);
});

it.each(['artifact_access_forbidden', 'artifact_design_build_deleted', 'artifact_not_found'])('shows Unavailable for %s', async code => {
    refusal = code;
    await serveSavedBuildReads();
    const screen = await renderScreen(wrapWithSessionTranscriptSource(<ToolView tool={saved({ number: 1 })} metadata={null} messages={[]} sessionId="session-1"
        serverId={serverId} messageId="message" />, { ...createTestSessionTranscriptSource({ sessionId: 'session-1', serverId, navigate: vi.fn() }), kind: 'app' }));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.unavailable'));
    expect(screen.findByTestId(CARD)).toBeNull();
    expect(reads).toHaveLength(1);
});

const SAVE_BUTTON = 'transcript-design-build-save';
const REQUEST_ID = 'ee129ad7-a36a-4bf0-8073-e855f4eb9d22';
const SESSION_ID = 'session-1';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64');
const { default: WaitingCard } = await import('./DesignBuildActionResultReference');

async function serveRefusedBuild(artifactId: string, accessLevel: 'owner' | 'view' = 'owner', referenceRefused = false, repoMachineId?: string) {
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const { hashBinaryContent } = await import('@/sync/encryption/binaryContent');
    const session = createSessionFixture({
        id: SESSION_ID, serverId, ownerAccountId: 'requester', access: createSessionAccessFixture(accessLevel),
    });
    const store = getStorage();
    const before = store.getState().sessions;
    store.setState({ sessions: { ...before, [SESSION_ID]: session } });
    home.answer(serverId, `GET /v2/sessions/${SESSION_ID}`, { body: createPlainSessionByIdResponseFixture(session) });
    const refusal = refuseAgentActionWithoutRequesterSignInV1();
    const bucket = buildSessionMediaSessionDirectory(buildSessionMediaCategoryDirectory('artifacts'), SESSION_ID);
    const media = (name: string) => ({
        mediaId: name, mediaKind: 'image', width: 1, height: 1, sizeBytes: png.length,
        file: { sessionId: SESSION_ID, storage: 'session', path: `${bucket}/${name}.png`, sha256: hashBinaryContent(png), mimeType: 'image/png' },
    });
    const render = (contentDemand = true, requestId = REQUEST_ID) => {
        const tool = makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
            input: { actionId: SAVE, input: { designArtifactRef: { serverId, artifactId }, requestId, sessionId: SESSION_ID,
                selection: repoMachineId
                    ? { kind: 'repo', ref: { kind: 'repo', workspaceId: 'repo', machineId: repoMachineId, path: '.happier/designs/checkout/work.json' },
                        revision: { manifestHash: 'a'.repeat(64), files: {} }, frameRevisions: { checkout: 7 } }
                    : { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 },
                        ...(referenceRefused ? { frameRevisions: { checkout: 7 } } : {}) },
                views: [
                    { id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light', built: media('built'), ...(referenceRefused ? { missing: { reference: refusal.error } } : { reference: media('reference') }) },
                    { id: 'desktop', frameId: 'checkout', viewportId: 'wide', modeId: 'light', missing: { reference: 'Frame not mounted', built: 'Site unavailable' } },
                ],
            } },
            result: { isError: true, content: [{ type: 'text', text: JSON.stringify(refusal) }], structuredContent: refusal },
        });
        return renderScreen(<WaitingCard tool={tool} sessionId={SESSION_ID} serverId={serverId} contentDemand={contentDemand} />);
    };
    return { render, restore: () => store.setState({ sessions: before }) };
}

it('offers to save the real pre-effect refusal with a built picture and no reference', async () => {
    home.answer(serverId, 'POST /v1/artifacts/design/design-builds/admission', { body: { readers: [] } });
    const card = await serveRefusedBuild('design', 'owner', true);
    onTestFinished(card.restore);
    const screen = await card.render();
    await vi.waitFor(() => expect(screen.findByTestId(SAVE_BUTTON)).toBeTruthy());
});

it.each(['view-only-design', 'non-owner-session'])('withholds the save control for %s', async mode => {
    const path = '/v1/artifacts/design/design-builds/admission';
    home.answer(serverId, `POST ${path}`, { status: 403, body: { error: ARTIFACT_VIEW_ONLY_V1 } });
    const card = await serveRefusedBuild('design', mode === 'non-owner-session' ? 'view' : 'owner');
    try {
        const screen = await card.render();
        if (mode === 'view-only-design') await vi.waitFor(() => expect(screen.getTextContent()).toContain('session.sharing.viewOnly'));
        else await flushHookEffects({ cycles: 12 });
        expect(home.requestsFor(path)).toHaveLength(mode === 'view-only-design' ? 1 : 0);
        expect(screen.findByTestId(SAVE_BUTTON)).toBeNull();
        expect(screen.findByTestId(CARD)).toBeNull();
    } finally { card.restore(); }
});

it('waits for the first Account list before asking Home and keeps the slot when admission is unavailable', async () => {
    const { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const scope = { serverId, accountId: 'requester' };
    clearPluginAccountAvailabilityProjection();
    expect(readPluginAccountAvailability(scope).readCurrentAccountExecution(DESIGN_PLUGIN_ID))
        .toMatchObject({ kind: 'unavailable', code: 'account_availability_not_loaded' });
    const path = '/v1/artifacts/design/design-builds/admission';
    const admission = createDeferred<{ status: number; body: { error: string } }>();
    home.answer(serverId, `POST ${path}`, { select: () => admission.promise });
    const card = await serveRefusedBuild('design');
    onTestFinished(card.restore);
    const screen = await card.render();
    await flushHookEffects({ cycles: 12 });
    expect(screen.getTextContent()).toContain('common.loading');
    expect(home.requestsFor(path)).toHaveLength(0);
    await publishAccountList();
    await vi.waitFor(() => expect(home.requestsFor(path)).toHaveLength(1));
    expect(screen.getTextContent()).toContain('common.loading');
    admission.resolve({ status: 503, body: { error: 'artifact_content_unavailable' } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.unavailable'));
    expect(screen.findByTestId(SAVE_BUTTON)).toBeNull();
    expect(home.requestsFor(path)).toHaveLength(1);
});

it.each([
    { repoMachineId: 'other-machine', drawn: false },
    { repoMachineId: 'machine-1', drawn: true },
])('saves a Restricted Built only when repo Machine $repoMachineId can draw its design', async ({ repoMachineId, drawn }) => {
    const { manifest, activateAccount } = await import('@happier-dev/plugins-design/manifest');
    const { designWorkDocument } = await import('../../../../../../../packages/plugins/design/src/artifacts/designWorkCreation');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { createHydratedPlainMachineFixture, createPlainSharedMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { ArtifactDesignBuildUploadV1Schema } = await import('@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1');
    const { decodeBinaryUploadMetadataV1 } = await import('@happier-dev/transfers');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime: account.accountLifetime });
    onTestFinished(() => installed.dispose());
    const { header, snapshot } = designWorkDocument({ title: 'Checkout' });
    const { artifactId } = await account.createArtifactDocument({ header, body: snapshot });
    const machines = ['machine-1', 'other-machine'].map(id => {
        const machine = createHydratedPlainMachineFixture({ id, accountId: 'custodian',
            machine: { active: true, activeAt: Date.now() } });
        const shared = createPlainSharedMachineRowFixture({ id, custodianAccountId: 'custodian', machine });
        return { ...machine, access: shared.access };
    });
    await publishMachineInventoryForTest(account.accountLifetime.scope, machines);
    home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
        body: createPlainProjectAccountRowListFixture({ workspaceRefs: [{
            id: 'repo', rootPath: '/work/storefront', machineId: 'machine-1', serverId, label: 'Storefront', createdAtMs: 1,
        }] }),
    });
    const path = `/v1/artifacts/${artifactId}/design-builds`;
    home.answer(serverId, `POST ${path}/admission`, { body: { readers: [] } });
    type Upload = ReturnType<typeof ArtifactDesignBuildUploadV1Schema.parse>;
    const uploads: Upload[] = [];
    home.answer(serverId, `POST ${path}`, { async select(_input, { init }) {
        const body = init?.body;
        const frame = Buffer.from(body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
            ? await new (await import('expo-file-system')).File(body.uri).bytes()
            : new Uint8Array(await new Response(body).arrayBuffer()));
        const headerEnd = frame.indexOf(10);
        uploads.push(ArtifactDesignBuildUploadV1Schema.parse(decodeBinaryUploadMetadataV1(frame.subarray(0, headerEnd))));
        return { body: { number: 1 } };
    } });
    vi.spyOn(await import('@/sync/domains/transfers/runtime/transferRuntime'), 'downloadDaemonWorkspaceFileToDestination')
        .mockImplementation(async ({ destination }) => {
            await destination.writeBytes(png);
            await destination.close();
            return { ok: true, name: 'capture.png', sizeBytes: png.length };
        });
    const action = await import('@/components/sharing/documents/runDesignPreviewAction');
    const builtAction = action.runDesignPreviewAction;
    const screenshot = vi.fn(async (_input: Parameters<typeof builtAction>[2]) =>
        ({ ok: true as const, result: { pngBase64: png.toString('base64'), width: 1, height: 1 } }));
    const dispatch = vi.spyOn(action, 'runDesignPreviewAction').mockImplementation((...args) =>
        args[1] === 'screenshot' ? screenshot(args[2]) : builtAction(...args));
    const card = await serveRefusedBuild(artifactId, 'owner', true, repoMachineId);
    onTestFinished(card.restore);
    const screen = await card.render();
    const { Modal } = await import('@/modal');
    const answer = createDeferred<boolean>();
    const confirm = vi.spyOn(Modal, 'confirm').mockReturnValue(answer.promise);
    await vi.waitFor(() => expect(screen.findByTestId(SAVE_BUTTON)).toBeTruthy());
    await act(async () => screen.pressByTestId(SAVE_BUTTON));
    if (!drawn) {
        // The Server keeps pairs only, so nothing is sent and the card says why.
        expect(await dispatch.mock.results[0]?.value).toMatchObject({ ok: false, code: 'artifact_design_build_reference_elsewhere' });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.designElsewhere'));
        expect(screenshot).not.toHaveBeenCalled();
        expect(uploads).toHaveLength(0);
        expect(confirm).not.toHaveBeenCalled();
        return;
    }
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(screenshot).not.toHaveBeenCalled();
    expect(uploads).toHaveLength(0);
    await act(async () => {
        answer.resolve(true);
        expect(await dispatch.mock.results[0]?.value).toMatchObject({ ok: true, result: { number: 1 } });
    });
    expect(screenshot).toHaveBeenCalledTimes(1);
    expect(screenshot).toHaveBeenCalledWith(expect.objectContaining({ ref: expect.objectContaining({ machineId: repoMachineId }), frameRevision: 7 }));
    expect(screenshot.mock.calls[0]?.[0]).not.toHaveProperty('destination');
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.blobs).toHaveLength(2);
    const stored = uploads[0]?.manifest;
    expect(stored?.t).toBe('plain');
    const views = stored?.t === 'plain' ? (stored.v as { views: unknown[] }).views : [];
    expect(views[0]).toMatchObject({ id: 'phone', built: { width: 1 },
        missing: { reference: refuseAgentActionWithoutRequesterSignInV1().error } });
    expect(views[0]).toHaveProperty('reference', expect.objectContaining({ width: 1 }));
    expect(views[1]).toMatchObject({ id: 'desktop', missing: { built: 'Site unavailable' } });
});

it('saves each Restricted comparison once as its Session agent and routes Repair there', async () => {
    const { manifest, activateAccount } = await import('@happier-dev/plugins-design/manifest');
    const { designWorkDocument } = await import('../../../../../../../packages/plugins/design/src/artifacts/designWorkCreation');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { createHydratedPlainMachineFixture, createPlainSharedMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { ArtifactDesignBuildUploadV1Schema } = await import('@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1');
    const { decodeBinaryUploadMetadataV1 } = await import('@happier-dev/transfers');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime: account.accountLifetime });
    onTestFinished(() => installed.dispose());
    const { header, snapshot } = designWorkDocument({ title: 'Checkout' });
    const { artifactId } = await account.createArtifactDocument({ header, body: snapshot });
    const machine = createHydratedPlainMachineFixture({ id: 'machine-1', accountId: 'custodian',
        machine: { active: true, activeAt: Date.now() } });
    const shared = createPlainSharedMachineRowFixture({ id: machine.id, custodianAccountId: 'custodian', machine });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [{ ...machine, access: shared.access }]);
    const path = `/v1/artifacts/${artifactId}/design-builds`;
    const roundTwo = 'ee129ad7-a36a-4bf0-8073-e855f4eb9d23';
    const expired = 'ee129ad7-a36a-4bf0-8073-e855f4eb9d24';
    const reader = { principal: { kind: 'account', accountId: 'new-reader' }, display: { kind: 'person', name: 'New Reader' } };
    const uploads = new Map<string, ReturnType<typeof ArtifactDesignBuildUploadV1Schema.parse>>();
    home.answer(serverId, `POST ${path}/admission`, { select(input) {
        const requestId = [REQUEST_ID, roundTwo, expired].find(requestId =>
            (input as { requestId?: string } | undefined)?.requestId === requestId);
        expect(input).toEqual({ sessionId: SESSION_ID, requestId });
        const savedBuildNumber = requestId ? [...uploads.keys()].indexOf(requestId) + 1 : 0;
        if (requestId === roundTwo && !savedBuildNumber) return { status: 409, body: {
            error: 'artifact_design_build_audience_widened', buildNumber: 2, readers: [reader],
        } };
        return { body: { readers: [], ...(savedBuildNumber ? { savedBuildNumber } : {}) } };
    } });
    home.answer(serverId, `POST ${path}`, { async select(_input, { init }) {
        const body = init?.body;
        const frame = Buffer.from(body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
            ? await new (await import('expo-file-system')).File(body.uri).bytes()
            : new Uint8Array(await new Response(body).arrayBuffer()));
        const headerEnd = frame.indexOf(10);
        expect(headerEnd).toBeGreaterThan(0);
        const upload = ArtifactDesignBuildUploadV1Schema.parse(decodeBinaryUploadMetadataV1(frame.subarray(0, headerEnd)));
        expect(frame.subarray(headerEnd + 1)).toEqual(Buffer.concat([png, png]));
        expect(uploads.has(upload.requestId)).toBe(false);
        uploads.set(upload.requestId, upload);
        return { body: { number: uploads.size } };
    } });
    for (const [number, requestId] of [[1, REQUEST_ID], [2, roundTwo]] as const) {
        home.answer(serverId, `GET ${path}/${number}`, { select: () => ({
            body: { number, bytes: png.length * 2, createdAt: 1, manifest: uploads.get(requestId)?.manifest },
        }) });
    }
    const download = vi.spyOn(await import('@/sync/domains/transfers/runtime/transferRuntime'), 'downloadDaemonWorkspaceFileToDestination')
        .mockImplementation(async ({ accountScope, destination }) => {
            expect(accountScope).toEqual({ serverId, accountId: 'requester' });
            await destination.writeBytes(png);
            await destination.close();
            return { ok: true, name: 'capture.png', sizeBytes: png.length };
        });
    const card = await serveRefusedBuild(artifactId);
    onTestFinished(card.restore);
    const screen = await card.render();
    await vi.waitFor(() => expect(screen.findByTestId(SAVE_BUTTON)).toBeTruthy());
    expect(home.requestsFor(`${path}/admission`)).toHaveLength(1);
    const waiting = await serveRefusedBuild(artifactId, 'owner', true);
    const second = await waiting.render(true, roundTwo);
    await vi.waitFor(() => expect(second.findByTestId(SAVE_BUTTON)).toBeTruthy());
    expect(download).not.toHaveBeenCalled();
    const action = await import('@/components/sharing/documents/runDesignPreviewAction');
    const invoke = vi.spyOn(action, 'runDesignPreviewAction');
    await act(async () => {
        screen.pressByTestId(SAVE_BUTTON);
        screen.pressByTestId(SAVE_BUTTON);
    });
    expect(invoke).toHaveBeenCalled();
    const outcome = await invoke.mock.results[0]?.value;
    expect(outcome, JSON.stringify({
        outcome, downloads: download.mock.calls.length, requests: home.requestsFor(path).map(request => request.method),
        admissionReads: home.requestsFor(`${path}/admission`).length,
    })).toMatchObject({ ok: true, result: { number: 1 } });
    expect(uploads.size).toBe(1);
    expect(download).toHaveBeenCalledTimes(2);
    expect(uploads.get(REQUEST_ID)).toMatchObject({ requestId: REQUEST_ID, sessionId: SESSION_ID,
        manifest: { t: 'plain', v: { author: { kind: 'agent', accountId: 'requester', sessionId: SESSION_ID },
            views: [expect.anything(), { id: 'desktop', missing: { reference: 'Frame not mounted', built: 'Site unavailable' } }] } } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.built {"n":1}'));
    expect(screen.findByTestId(SAVE_BUTTON)).toBeNull();
    expect(second.findByTestId(SAVE_BUTTON)).toBeTruthy();
    const { Modal } = await import('@/modal');
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValue(true);
    const { createHostedMountedRenderBridge } = await import('@/components/plugins/surfaces/mountedRenderReceiver');
    const target = { ref: { serverId, artifactId }, revision: { headerVersion: 1, bodyVersion: 1 },
        frameId: 'checkout', frameRevision: 7, viewportId: 'narrow', modeId: 'light' };
    let canDraw = false;
    const renderBoundary = vi.fn();
    const bridge = createHostedMountedRenderBridge({
        serverId,
        scope: { serverId, accountId: 'requester', onRetire: () => ({ dispose() {} }),
            register: () => () => {}, watchArtifactAccess(_artifactId, notify) { notify(true); return () => {}; } },
        push(message) {
            if (message.kind !== 'capture') return;
            renderBoundary(message.request);
            bridge.handle({ kind: 'result', requestId: message.requestId, response: {
                v: 1, status: 'rendered', target, requesterAccountId: 'requester', engine: 'chromium',
                viewport: { width: 1, height: 1 }, observation: { kind: 'screenshot', pngBase64: canDraw ? png.toString('base64') : 'AQID' },
            } });
        },
    });
    onTestFinished(bridge.dispose);
    expect(bridge.handle({ kind: 'ready', targets: [target] })).toBe(true);
    const presses = () => invoke.mock.results.filter((_, index) => invoke.mock.calls[index]?.[1] === 'builtSave');
    await act(async () => second.pressByTestId(SAVE_BUTTON));
    await presses().at(-1)?.value;
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toContain('approvals.designBuildPictures.title');
    expect(renderBoundary).not.toHaveBeenCalled();
    expect(uploads.size).toBe(1);
    await vi.waitFor(() => expect(second.getTextContent()).not.toContain('common.unavailable'));

    await act(async () => second.pressByTestId(SAVE_BUTTON));
    await vi.waitFor(() => expect(second.getTextContent()).toContain('artifacts.browser.designBuild.designNotDrawn'));
    expect(await presses().at(-1)?.value).toMatchObject({
        ok: false, code: 'artifact_design_build_reference_unavailable', effectAttempted: false,
        details: { reason: 'invalid_render_response' },
    });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(second.findByTestId(SAVE_BUTTON)).toBeTruthy();
    expect(uploads.size).toBe(1);

    canDraw = true;
    await act(async () => second.pressByTestId(SAVE_BUTTON));
    await vi.waitFor(() => expect(second.getTextContent()).toContain('artifacts.browser.designBuild.built {"n":2}'));
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(renderBoundary.mock.calls).toEqual([
        [{ v: 1, target, requesterAccountId: 'requester', operation: { kind: 'screenshot' } }],
        [{ v: 1, target, requesterAccountId: 'requester', operation: { kind: 'screenshot' } }],
    ]);
    expect(uploads.get(roundTwo)).toMatchObject({
        audienceApproval: { requesterAccountId: 'requester', designArtifactId: artifactId, sessionId: SESSION_ID, principals: [reader.principal] },
        manifest: { t: 'plain', v: {
            views: [
                { id: 'phone', reference: { width: 1, height: 1 }, built: { width: 1, height: 1 }, missing: { reference: expect.any(String) } },
                { id: 'desktop', missing: { reference: 'Frame not mounted', built: 'Site unavailable' } },
            ],
        } },
    });
    expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.built {"n":1}');
    expect(invoke.mock.calls.filter(([, actionId]) => actionId === 'builtSave')).toHaveLength(4);
    await screen.unmount();
    await second.unmount();

    const designArtifactRef = { serverId, artifactId };
    const { createSavedDesignBuildHandoff } = await import('../../../../../../../packages/plugins/design/src/ui/built/savedDesignBuildHandoff');
    const { DESIGN_ACTION_IDS } = await import('../../../../../../../packages/plugins/design/src/actions/designActionIds');
    const send = vi.fn(async (_actionId: string, _input: unknown) => ({
        kind: 'composed', destination: { kind: 'existing', session: { serverId, sessionId: SESSION_ID } },
    }));
    const repair = createSavedDesignBuildHandoff({
        openNewSession: vi.fn(),
        async executeAction(actionId, input, { signal }) {
            if (actionId === DESIGN_ACTION_IDS.mixHandoff) return send(actionId, input);
            expect(actionId).toBe(DESIGN_ACTION_IDS.builtRead);
            const read = await action.runDesignPreviewAction(account.accountLifetime.scope, 'builtRead', input, () => !signal.aborted, signal);
            return read.ok ? read.result : undefined;
        },
    });
    await repair({ intent: 'repair', designArtifactRef, number: 1, viewId: 'phone' }, { signal: new AbortController().signal });
    expect(send).toHaveBeenCalledWith(DESIGN_ACTION_IDS.mixHandoff, expect.objectContaining({ sessionId: SESSION_ID }));

    for (const [number, requestId] of [[1, REQUEST_ID], [2, roundTwo]] as const) {
        const reopened = await card.render(true, requestId);
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(`artifacts.browser.designBuild.built {"n":${number}}`));
        expect(reopened.findByTestId(SAVE_BUTTON)).toBeNull();
        await reopened.unmount();
    }
    expect(home.requestsFor(path).filter(request => request.method === 'POST')).toHaveLength(2);
    expect(download).toHaveBeenCalledTimes(4);

    download.mockResolvedValue({ ok: false, error: 'File does not exist', errorCode: 'file_not_found' });
    const old = await card.render(true, expired);
    await vi.waitFor(() => expect(old.findByTestId(SAVE_BUTTON)).toBeTruthy());
    await act(async () => old.pressByTestId(SAVE_BUTTON));
    await vi.waitFor(() => expect(old.getTextContent()).toContain('artifacts.browser.designBuild.builtPictureGone'));
    expect(uploads.size).toBe(2);
});

it('discovers a previously saved Built with one visible admission read and none hidden', async () => {
    const path = '/v1/artifacts/design/design-builds/admission';
    home.answer(serverId, `POST ${path}`, { body: { readers: [], savedBuildNumber: 2 } });
    builds = { 2: build(2) };
    deleted = 1;
    await serveSavedBuildReads();
    const card = await serveRefusedBuild('design');
    try {
        const hidden = await card.render(false);
        await flushHookEffects({ cycles: 12 });
        expect(home.requestsFor(path)).toHaveLength(0);
        expect(hidden.findByTestId(SAVE_BUTTON)).toBeNull();
        await hidden.unmount();
        for (const expected of [1, 2]) {
            const screen = await card.render();
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.built {"n":2}'));
            expect(screen.findByTestId(SAVE_BUTTON)).toBeNull();
            expect(home.requestsFor(path)).toHaveLength(expected);
            await screen.unmount();
        }
    } finally { card.restore(); }
});

it('keeps the card in place while reading and aborts when the chat closes', async () => {
    await serveSavedBuildReads();
    const { runDesignPreviewAction } = await import('@/components/sharing/documents/runDesignPreviewAction');
    const read = vi.mocked(runDesignPreviewAction).mockImplementation(async (_scope, _action, _input, _isCurrent, signal) => {
        if (!signal) throw new Error('Expected the card read signal');
        if (!signal.aborted) {
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        }
        return { ok: false, code: 'unavailable', reason: 'plugin_ui_invocation_aborted' };
    });
    const screen = await renderCard({ number: 1 });
    const pending = read.mock.calls.flatMap(([, , , , signal]) => signal && !signal.aborted ? [signal] : []);
    expect(pending).toHaveLength(1);
    expect(screen.findByTestId(CARD)).toBeTruthy();
    expect(screen.getTextContent()).not.toContain('common.unavailable');
    await screen.unmount();
    expect(pending[0]?.aborted).toBe(true);
});
