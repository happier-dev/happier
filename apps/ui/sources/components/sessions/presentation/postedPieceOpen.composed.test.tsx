import * as React from 'react';
import type { UserTextMessage } from '@happier-dev/session-core/messages';
import { afterEach, describe, expect, it } from 'vitest';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { act, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { MessageView } = await import('@/components/sessions/transcript/MessageView');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { TranscriptComposerAttachmentDisplayContext } = await import('@/components/sessions/transcript/composerAttachments/messageComposerAttachments');
const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
const { createWorkspaceActionAdapter } = await import('@/components/appShell/workspace/workspaceActions');
const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
const { parseSessionPaneUrlState } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { useComposerScopePluginPresentation } = await import('./useComposerScopePluginPresentation');

const filePosition = { pluginId: 'happier.document-previews', position: { format: 'xlsx', sheet: 'Prices', range: 'B4:B9' } };
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
let release = () => {};
afterEach(async () => { release(); release = () => {}; await standardCleanup(); await fixture?.dispose(); fixture = undefined; });

/** Presses the sent piece in its real message and returns the address the App opens. */
async function pressPiece(input: Readonly<{ workspaceId?: string; machineId?: string; path?: string; cwd?: string; phone?: boolean }>) {
    fixture = await createSessionFilesViewFixture({ serverIdentityId: 'srv_posted_piece', rootPath: input.cwd ?? '/clay' });
    const { storage, session, scope } = fixture;
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [
        { id: 'clay', serverId: scope.serverId, machineId: scope.machineId, rootPath: '/clay', createdAtMs: 0 },
        { id: 'glaze', serverId: scope.serverId, machineId: scope.machineId, rootPath: '/glaze', createdAtMs: 0 },
        { id: 'clay-away', serverId: scope.serverId, machineId: 'm2', rootPath: '/clay', createdAtMs: 0 },
    ] });
    const metadata = { ...session.metadata!, workspaceId: 'clay' };
    await act(async () => { storage.getState().applySessions([{ ...session, metadata }]); });
    const hrefs: string[] = [];
    const state = createWorkspaceState({ id: 'session-tab', target: { kind: 'session', params: { id: session.id, serverId: scope.serverId } }, pinned: true, preview: false });
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
    const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog,
        dispatch() {}, createId: () => 'file-tab', onChange() {}, transport: { commit() {} } });
    const execute = createWorkspaceActionAdapter({ getState: () => state, readCanvas: () => null, createId: () => 'file-tab', phone: input.phone,
        navigation: { ...navigation, openHref: href => { hrefs.push(href); return true; } } });
    release = registerMountedWorkspaceAction(async request => execute(request.actionId, request.input, request.context));
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const message: UserTextMessage = { kind: 'user-text', id: 'asked', localId: 'asked', createdAt: 1, text: 'The third price should be €19.',
        meta: { happierStructuredInputV1: { v: 1, composerAttachments: [{ v: 1, instanceId: 'prices', key: 'prices', value: {},
            attachment: { pluginId: filePosition.pluginId, localId: 'office-selection' },
            presentation: { typeLabel: 'Workbook selection', label: 'Prices, B4 to B9', openFile: { kind: 'workspace_file',
                workspaceId: input.workspaceId ?? 'clay', machineId: input.machineId ?? scope.machineId,
                path: input.path ?? 'shop/prices.xlsx', filePosition } } }] } } };
    function Chat() {
        const { renderPostedAttachmentSurface } = useComposerScopePluginPresentation({
            composer: { kind: 'session', sessionId: session.id }, physicalTarget: { kind: 'session', sessionId: session.id },
            resourceContext: { kind: 'session', sessionId: session.id }, machineId: scope.machineId, serverId: scope.serverId,
            projectionPhase: 'ready', projectionInputs: null, accountLifetime, isScopeCurrent: () => true, attachmentsEnabled: true,
            includeSessionActions: false,
        });
        return <TranscriptComposerAttachmentDisplayContext.Provider value={renderPostedAttachmentSurface}>
            <MessageView message={message} metadata={metadata} sessionId={session.id} serverId={scope.serverId}
                interaction={{ canOpenFiles: true, canSendMessages: true, canApprovePermissions: false }} />
        </TranscriptComposerAttachmentDisplayContext.Provider>;
    }
    const screen = await fixture.render(<WorkspaceNavigationProvider value={{ active: true, state, phone: input.phone ? {} as never : undefined,
        canGoBack: false, canGoForward: false, openHref: () => false, activateTab() {}, closeTab() {}, closeTabs() {}, dispatch() {},
        navigationForTab: () => ({ push() {}, replace() {}, back() {} }), registerBackStep: () => () => {}, back() {}, forward() {} }}>
        <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={scope.serverId}><Chat /></AppSessionTranscriptSourceProvider>
    </WorkspaceNavigationProvider>);
    await screen.pressByTestIdAsync('transcript-composer-attachment:asked:prices');
    await expect.poll(() => hrefs, { timeout: 20_000 }).toHaveLength(1);
    const url = new URL(hrefs[0]!, 'https://happier.test');
    return { sessionId: session.id, pathname: url.pathname, details: parseSessionPaneUrlState(Object.fromEntries(url.searchParams))?.details };
}

describe('a piece of a file that was sent', { timeout: 60_000 }, () => {
    it.each([
        { stands: 'in the folder the Session works in', input: {} },
        { stands: 'there by its full path', input: { path: '/clay/shop/prices.xlsx' } },
    ])('opens beside the chat with its place when the file is $stands', async ({ input }) => {
        const opened = await pressPiece(input);
        expect(opened.pathname).toBe(`/session/${opened.sessionId}`);
        expect(opened.details).toMatchObject({ kind: 'file', path: 'shop/prices.xlsx', filePosition });
    });

    it('opens the same file when the Session works further down in that folder', async () => {
        const opened = await pressPiece({ cwd: '/clay/shop' });
        expect(opened.pathname).toBe(`/session/${opened.sessionId}`);
        expect(opened.details).toMatchObject({ kind: 'file', path: 'shop/prices.xlsx', rootPath: '/clay', filePosition });
    });

    it.each([
        { where: 'another folder', input: { workspaceId: 'glaze' } },
        { where: 'the same folder on another computer', input: { workspaceId: 'clay-away', machineId: 'm2' } },
        { where: 'its own folder, on a phone', input: { phone: true } },
    ])('opens the Project page for $where', async ({ input }) => {
        expect((await pressPiece(input)).pathname).toMatch(/^\/projects?\//);
    });
});
