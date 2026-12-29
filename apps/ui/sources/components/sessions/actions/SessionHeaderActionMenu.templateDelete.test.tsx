import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createSessionAccessFixture, createSessionFixture, createRootLayoutFeaturesResponse, renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { readSessionTemplateDraftRef } from '@/components/sessions/bots/templates/openBotTemplate';
import { clearUiSessionTemplateDraftRef } from '@/sync/ops/actions/botTemplateActionDeps';
import { projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { storage } from '@/sync/domains/state/storage';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SessionHeaderActionMenu } from './SessionHeaderActionMenu';
import { Modal } from '@/modal';
import { router } from 'expo-router';
import { BotTemplateEditor } from '@/components/sessions/bots/templates/BotTemplateEditor';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

// Presentation/native adapters and HTTP are boundaries; menu, scope, Action and store stay real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));

/** Rows exist only on an open menu: open the ⋯ the way its trigger does, then read them. */
async function renderOpenMenu(element: React.ReactElement) {
    const screen = await renderScreen(element);
    await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
    return screen;
}

let restorePopoverGlobals: (() => void) | undefined;
let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let previousState: ReturnType<typeof storage.getState> | undefined;
afterEach(async () => {
    standardCleanup();
    restorePopoverGlobals?.(); restorePopoverGlobals = undefined;
    await home?.dispose(); home = undefined;
    if (previousState) storage.setState(previousState, true);
    vi.clearAllMocks();
});

it.each(['slow', 'failed'] as const)('keeps Delete available with a %s draft header read', async (outcome) => {
    previousState = storage.getState();
    const pending = createDeferred<Response | null>();
    home = await createPlainArtifactHomeFixture('https://template-header.test', { currentAccount: true,
        serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } }),
        handleRequest: async (path, init) => path === '/v1/artifacts/read'
            && typeof init?.body === 'string' && JSON.parse(init.body).projection === 'headers' ? pending.promise : null });
    const artifactId = 'ed10c191-207e-4076-99e9-8db2f392ae50';
    const source = createSessionFixture({ id: 'source', serverId: home.home.id,
        metadata: { path: '/Users/tester/project', host: 'tester.local', bot: { kind: 'bot' },
            work: { templateDraftRef: { serverId: home.home.id, artifactId } } } });
    storage.setState({ sessions: { [source.id]: source } });
    restorePopoverGlobals = withPopoverWebGlobals();
    const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={source.id} session={source} />);
    const offersDelete = () => screen.findByType(DropdownMenu).props.items
        .some((item: { id: string }) => item.id === 'header.deleteBotTemplate');
    try {
        await vi.waitFor(() => expect(home?.requests.some(row => row.projection === 'headers')).toBe(true));
        if (outcome === 'slow') {
            expect(offersDelete()).toBe(true);
            // Let the real Home boundary answer successfully for the missing draft.
            await act(async () => { pending.resolve(null); });
            await vi.waitFor(() => expect(offersDelete()).toBe(false));
        } else {
            const response = Response.json({ error: 'unavailable' }, { status: 503 });
            const readFailure = vi.spyOn(response, 'ok', 'get');
            await act(async () => { pending.resolve(response); });
            await vi.waitFor(() => expect(readFailure).toHaveBeenCalled());
            expect(offersDelete()).toBe(true);
        }
    } finally {
        pending.resolve(null);
        await screen.unmount();
    }
});

it('deletes only the owner’s template draft after menu confirmation and hides deletion from recipients', async () => {
    previousState = storage.getState();
    const sessionHome = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
    const readSessions = createSessionReadBatchFetchBoundary(async (input, init) => sessionHome.handle(input, init));
    home = await createPlainArtifactHomeFixture('https://template-menu-delete.test', { currentAccount: true,
        serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } }),
        handleRequest: async (path, init) => path === '/v2/account/settings'
            ? Response.json({ content: { t: 'plain', v: {} }, version: 1 })
            : readSessions(`https://template-menu-delete.test${path}`, init) });
    const draftId = 'ed10c191-207e-4076-99e9-8db2f392ae50';
    const releaseId = 'f77c79f3-beb6-4e4b-8e89-5f3957a48589';
    // Written by an Agent on a computer that knows this Home by a name of its own.
    const storedServerId = 'env_other-computer';
    const source = createSessionFixture({ id: 'source', serverId: home.home.id,
        metadata: { path: '/Users/tester/project', host: 'tester.local', bot: { kind: 'bot' }, work: { templateDraftRef: { serverId: storedServerId, artifactId: draftId } } } });
    const content = { v: 1 as const, identity: { name: 'Garden', description: 'Plant care' },
        startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
        needs: { software: [], connectedAccounts: [], mcpServers: [] } };
    const draft = { v: 1 as const, state: 'draft' as const, sourceSessionRef: { serverId: storedServerId, sessionId: source.id },
        releaseArtifactId: releaseId, content, candidates: { skills: [], memoryRules: [] } };
    const release = { v: 1 as const, state: 'released' as const,
        release: { v: 1 as const, version: '1.0.0', releasedAtMs: 1, changelog: '', content } };
    for (const [id, template] of [[draftId, draft], [releaseId, release]] as const) {
        home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id, title: 'Garden', isDecrypted: true,
            header: projectBotTemplateArtifactHeaderV1(template), body: JSON.stringify(template), access: 'owner', publicAudience: 'none',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
    }
    const published = home.boundary.read(releaseId);
    const storedDraft = home.boundary.read(draftId)!;
    const recipient = { ...source, access: createSessionAccessFixture('admin') };
    storage.setState({ sessions: { [source.id]: recipient } });
    restorePopoverGlobals = withPopoverWebGlobals();
    const other = await renderOpenMenu(<SessionHeaderActionMenu sessionId={source.id} session={recipient} />);
    expect(other.findByType(DropdownMenu).props.items.some((item: { id: string }) => item.id === 'header.deleteBotTemplate')).toBe(false);
    await other.unmount();
    storage.setState({ sessions: { [source.id]: source } });
    const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={source.id} session={source} />);
    const menu = screen.findByType(DropdownMenu);
    await vi.waitFor(() => expect(menu.props.items.find((item: { id: string }) => item.id === 'header.deleteBotTemplate'))
        .toMatchObject({ destructive: true }));
    let respond: ((confirmed: boolean) => void) | undefined;
    vi.mocked(Modal.confirm).mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    await act(async () => { menu.props.onSelect('header.deleteBotTemplate'); });
    await vi.waitFor(() => expect(respond).toBeTypeOf('function'));
    expect(Modal.confirm).toHaveBeenLastCalledWith(expect.any(String), expect.any(String), expect.objectContaining({ destructive: true }));
    expect(home.boundary.read(draftId)).not.toBeNull();
    await act(async () => { respond!(false); });
    expect(home.requests.filter(row => row.method === 'DELETE')).toEqual([]);
    await act(async () => { menu.props.onSelect('header.deleteBotTemplate'); });
    await act(async () => { respond!(true); });
    await vi.waitFor(() => expect(home!.boundary.read(draftId), JSON.stringify(vi.mocked(Modal.alert).mock.calls)).toBeNull());
    expect(home.requests.filter(row => row.method === 'DELETE').map(row => row.path)).toEqual([`/v1/artifacts/${draftId}/revision/1/1`]);
    expect(home.boundary.read(releaseId)).toEqual(published);
    // REAL-USER-PASS-2 G12: deleting from the Bot's own menu keeps the person on that Bot.
    expect(router.replace).not.toHaveBeenCalled();
    // The Bot no longer names the deleted draft, so its menu stops offering to delete it, also when opened again.
    await vi.waitFor(() => expect(readSessionTemplateDraftRef(storage.getState().sessions[source.id]!, home!.home.id)).toBeNull());
    expect(Modal.alert).not.toHaveBeenCalled();
    await screen.unmount();
    const offersDelete = (opened: Awaited<ReturnType<typeof renderOpenMenu>>) => opened.findByType(DropdownMenu).props.items
        .some((item: { id: string }) => item.id === 'header.deleteBotTemplate');
    const after = await renderOpenMenu(<SessionHeaderActionMenu sessionId={source.id} session={storage.getState().sessions[source.id]!} />);
    expect(offersDelete(after)).toBe(false);
    await after.unmount();

    // A delete from the list or CLI leaves the Bot's link but makes Delete inapplicable.
    sessionHome.replaceSession(source.id);
    storage.setState({ sessions: { [source.id]: source } });
    const priorHeaderReads = home.requests.filter(row => row.projection === 'headers').length;
    const stale = await renderOpenMenu(<SessionHeaderActionMenu sessionId={source.id} session={source} />);
    await vi.waitFor(() => expect(home!.requests.filter(row => row.projection === 'headers').length).toBeGreaterThan(priorHeaderReads));
    await vi.waitFor(() => expect(offersDelete(stale)).toBe(false));
    expect(home.requests.filter(row => row.method === 'DELETE')).toHaveLength(1);

    const publishDraftChange = () => publishHomeAccountChange(home!.home.id, [draftId], {
        changeKinds: ['artifact'], feedPageConsumed: true,
    });
    await act(async () => {
        home!.boundary.replaceStoredRow(storedDraft);
        publishDraftChange();
    });
    await vi.waitFor(() => expect(offersDelete(stale)).toBe(true));
    await act(async () => {
        const deleted = await home!.boundary.handle(`/v1/artifacts/${draftId}/revision/1/1`, { method: 'DELETE' });
        expect(deleted?.ok).toBe(true);
        publishDraftChange();
    });
    await vi.waitFor(() => expect(offersDelete(stale)).toBe(false));
    expect(Modal.alert).not.toHaveBeenCalled();
    await stale.unmount();

    // A Bot that already names another draft keeps that address.
    const otherId = 'ed10c191-207e-4076-99e9-8db2f392ae51';
    const renamed = { ...source, metadata: { ...source.metadata!, work: { templateDraftRef: { serverId: storedServerId, artifactId: otherId } } } };
    sessionHome.replaceSession(source.id);
    storage.setState({ sessions: { [source.id]: renamed } });
    await clearUiSessionTemplateDraftRef({ serverId: home.home.id, sessionId: source.id, artifactId: draftId, expectedAccountId: 'artifact-account' });
    expect(readSessionTemplateDraftRef(storage.getState().sessions[source.id]!, home.home.id)?.artifactId).toBe(otherId);

    const recovery = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home.home.id} sourceSessionId={source.id} />);
    await vi.waitFor(() => expect(recovery.findByType(SurfaceStateCard).props.action?.label).toBe(t('botTemplates.createTemplate')));
    expect(home.boundary.read(releaseId)).toEqual(published);
    await recovery.unmount();
});
