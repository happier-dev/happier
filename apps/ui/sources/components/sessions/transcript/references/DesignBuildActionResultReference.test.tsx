import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID } from '@happier-dev/plugins-design';

import { createTestSessionTranscriptSource, flushHookEffects, makeToolCall, renderScreen, standardCleanup } from '@/dev/testkit';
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
    // The Action call leaves the App here; what a saved build holds is the Home's answer.
    vi.spyOn(await import('@/components/sharing/documents/runDesignPreviewAction'), 'runDesignPreviewAction').mockImplementation(async (_scope, action, input) => {
        const read = { action, ...(input as object) } as Record<string, unknown>;
        reads.push(read);
        if (refusal) return { ok: false, code: refusal, reason: refusal };
        if (read.number === deleted) return { ok: false, reason: 'artifact_design_build_deleted', code: 'artifact_design_build_deleted' } as never;
        return { ok: true, result: action === 'builtList' ? { builds: [] } : read.picture ? { picture: { data: 'AQID', mime: 'image/png' } } : builds[read.number as number] } as never;
    });
});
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
    const screen = await renderCard({ number: 2 });
    await vi.waitFor(() => expect(reads.some(read => read.picture)).toBe(true));
    expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.built {"n":2}');
});

it('says that the agent could not look, beside the design', async () => {
    const screen = await renderCard({ failedLook: { title: 'The site did not open', reason: 'The route returned 404', viewIds: [] } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.notLookedAt'));
    expect(screen.getTextContent()).toContain('artifacts.browser.designBuild.noPictureYet');
    expect(reads).toEqual([expect.objectContaining({ action: 'builtList', projection: 'newest' })]);
});

it.each(['artifact_access_forbidden', 'artifact_design_build_deleted', 'artifact_not_found'])('shows Unavailable for %s', async code => {
    refusal = code;
    const screen = await renderScreen(wrapWithSessionTranscriptSource(<ToolView tool={saved({ number: 1 })} metadata={null} messages={[]} sessionId="session-1"
        serverId={serverId} messageId="message" />, { ...createTestSessionTranscriptSource({ sessionId: 'session-1', serverId, navigate: vi.fn() }), kind: 'app' }));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.unavailable'));
    expect(screen.findByTestId(CARD)).toBeNull();
    expect(reads).toHaveLength(1);
});

it('keeps the card in place while reading and aborts when the chat closes', async () => {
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
