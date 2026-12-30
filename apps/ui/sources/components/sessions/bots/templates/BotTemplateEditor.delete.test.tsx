import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import * as ReactNative from 'react-native';
import { router } from 'expo-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, renderScreen } from '@/dev/testkit';
import { createArtifactReadBatchHttpResponse, createPlainArtifactHomeFixture, createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { ArtifactHttpReadV1Schema, type ArtifactHttpReadV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { V2SessionByIdNotFoundSchema } from '@happier-dev/protocol/sessions/control/contract';
import { projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { BotTemplateEditor } from './BotTemplateEditor';
import { useBotTemplateEditor } from './useBotTemplateEditor';
import { Modal } from '@/modal';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/session/source/template' }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));

// The first delete reaches the Action executor through a lazy import; load it outside the case's wait budget.
await import('@/sync/ops/actions/defaultActionExecutor');

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; vi.restoreAllMocks(); vi.mocked(router.replace).mockClear(); });

async function seedDraft(access: 'owner' | 'view' | 'team', options: Readonly<{
    releasedVersion?: string;
    refuse?: Readonly<{ error: string; reason: string }>;
    readSource?: () => Response;
}> = {}) {
    const draftId = 'ed10c191-207e-4076-99e9-8db2f392ae51';
    const serverUrl = `https://template-delete-${access}.test`;
    let teamDraft: ArtifactHttpReadV1 | undefined;
    const sourceReads = createSessionReadBatchFetchBoundary(async input =>
        new URL(String(input)).pathname === '/v2/sessions/source' ? options.readSource?.() ?? null : null);
    home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
        serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } }),
        handleRequest: async (path, init) => {
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (options.refuse && path === `/v1/artifacts/${draftId}`) return Response.json(options.refuse, { status: 409 });
            if (options.refuse && path === '/v1/artifacts/read' && init?.method === 'POST') {
                return createArtifactReadBatchHttpResponse(JSON.parse(String(init.body)), artifactId =>
                    ({ artifactId, ok: false, ...options.refuse!, status: 409, retryable: false }));
            }
            if (teamDraft && path === `/v1/artifacts/${draftId}`) return Response.json(teamDraft);
            if (teamDraft && path === '/v1/artifacts/read' && init?.method === 'POST') {
                return createArtifactReadBatchHttpResponse(JSON.parse(String(init.body)), artifactId =>
                    artifactId === draftId ? { artifactId, ok: true, artifact: teamDraft, recipientCensus: null }
                        : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false });
            }
            return sourceReads(`${serverUrl}${path}`, init);
        } });
    const draft = { v: 1 as const, state: 'draft' as const, sourceSessionRef: { serverId: home.home.id, sessionId: 'source' },
        releaseArtifactId: 'f77c79f3-beb6-4e4b-8e89-5f3957a48580', content: { v: 1 as const, identity: { name: 'Garden', description: 'Plant care' },
            startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
            needs: { software: [], connectedAccounts: [], mcpServers: [] } }, candidates: { skills: [], memoryRules: [] } };
    const row = createPlainArtifactHttpFixture({ id: draftId, title: 'Garden', isDecrypted: true,
        header: projectBotTemplateArtifactHeaderV1(draft), body: JSON.stringify(draft), access: access === 'team' ? 'admin' : access,
        publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        ...(access === 'view' ? { ownerAccountId: 'someone-else' } : {}) }, 'artifact-account');
    if (access === 'team') {
        const { ownerAccountId: _ownerAccountId, ...content } = projectArtifactBoundaryReadRow(row);
        teamDraft = ArtifactHttpReadV1Schema.parse({ ...content, owner: { kind: 'team', teamId: 'garden-team' },
            ownerDisplayName: 'Garden Team', canManageGrants: true, canDelete: true });
    } else {
        home.boundary.replaceStoredRow(row);
    }
    if (options.releasedVersion) {
        const release = { v: 1 as const, state: 'released' as const,
            release: { v: 1 as const, version: options.releasedVersion, releasedAtMs: 1, changelog: '', content: draft.content } };
        home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: draft.releaseArtifactId, title: 'Garden', isDecrypted: true,
            header: projectBotTemplateArtifactHeaderV1(release), body: JSON.stringify(release), access: access === 'team' ? 'admin' : access, publicAudience: 'none',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
    }
    return draftId;
}

describe("the owner's template page", () => {
    // FINAL-QA r29: the owner's expanded template page had no header ⋯ and so no "Delete template…".
    it('offers Delete template… in its header ⋯ and deletes the draft through artifact.delete', async () => {
        const draftId = await seedDraft('owner');
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-editor:more')).not.toBeNull());
        const menu = screen.tree.root.findAll(node => node.type === ItemRowActions
            && node.props.overflowTriggerTestID === 'bot-template-editor:more')[0]!;
        const remove = menu.props.actions.find((action: { id: string }) => action.id === 'bot-template-editor:delete');
        expect(remove).toMatchObject({ destructive: true });
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        await remove.onPress();
        await vi.waitFor(() => expect(home!.boundary.read(draftId), JSON.stringify(vi.mocked(Modal.alert).mock.calls)).toBeNull());
        // REAL-USER-PASS-2 G12: the page then landed on the Artifacts list; it returns to the Bot it was made from.
        expect(router.replace).toHaveBeenCalledWith(`/session/source?serverId=${encodeURIComponent(home!.home.id)}`);
        await screen.unmount();
    });

    it('keeps unsaved editor text after another client deletes the default draft', async () => {
        let draftId = '';
        draftId = await seedDraft('owner', { readSource: () => Response.json(createPlainSessionByIdResponseFixture(
            createSessionFixture({ id: 'source', metadata: { path: '/garden', host: 'author',
                work: { templateDraftRef: { serverId: home!.home.id, artifactId: draftId } } } }))) });
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        const secondClient = await renderHook(() => useBotTemplateEditor(draftId, home!.home.id));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('bot-template-description')?.props.value).toBe('Plant care'));
            await vi.waitFor(() => expect(secondClient.getCurrent().buffer).toBeTruthy());
            const field = () => screen.find(node => node.props.testID === 'bot-template-description' && typeof node.props.onBlur === 'function');
            await act(async () => { field().props.onFocus?.(); screen.changeTextByTestId('bot-template-description', 'My unsaved edit'); });
            await act(async () => {
                expect(await secondClient.getCurrent().execute('artifact.delete', { artifactId: draftId,
                    expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, { confirmed: true })).toMatchObject({ ok: true });
            });
            await act(async () => { field().props.onBlur(); });
            await vi.waitFor(() => expect(screen.findByTestId('bot-template-save-failed')).not.toBeNull());
            expect(screen.findByTestId('bot-template-description')?.props.value).toBe('My unsaved edit');
            expect(home!.boundary.read(draftId)).toBeNull();
        } finally {
            await secondClient.unmount();
            await screen.unmount();
        }
    });

    it('shows the new content of a template created again at its deleted address', async () => {
        const draftId = await seedDraft('owner');
        const row = home!.boundary.read(draftId)!;
        const body = JSON.parse(home!.boundary.readPlainBody(draftId)!);
        const editor = await renderHook(() => useBotTemplateEditor(draftId, home!.home.id));
        await vi.waitFor(() => expect(editor.getCurrent().buffer?.getSnapshot().draft.content.identity.description).toBe('Plant care'));
        const deleted = await editor.getCurrent().execute('artifact.delete', { artifactId: draftId,
            expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, { confirmed: true });
        expect(deleted.ok).toBe(true);
        await act(async () => editor.getCurrent().retry());
        await vi.waitFor(() => expect(editor.getCurrent().errorCode).toBe('artifact_not_found'));

        // A new Artifact starts at version 1 again.
        body.content.identity.description = 'Watering';
        home!.boundary.replaceStoredRow({ ...row, body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }) });
        await act(async () => editor.getCurrent().retry());
        await vi.waitFor(() => expect(editor.getCurrent().buffer?.getSnapshot().draft.content.identity.description).toBe('Watering'));
        await editor.unmount();
    });

    // REAL-USER-PASS-2 G6: after Share released v1.0.0 the byline and footer still said "Private draft".
    it('says Shared and names the shared version once a version is released', async () => {
        const draftId = await seedDraft('owner', { releasedVersion: '1.0.0' });
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shared v1.0.0'));
        const byline = screen.getTextContent();
        expect(byline).toContain('v1.0.0 · Shared');
        expect(byline).not.toContain('Private draft');
        await screen.unmount();
    });

    it('stays a private draft until a version is shared', async () => {
        const draftId = await seedDraft('owner');
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Private draft · saved as you edit'));
        await screen.unmount();
    });

    // REAL-USER-PASS-2 G14: a cold phone load of the template page had no way back.
    it('draws a phone Back on the full template page', async () => {
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const draftId = await seedDraft('owner');
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-editor')).not.toBeNull());
        expect(screen.root.findAll(node => typeof node.type === 'string' && node.props.testID === 'bot-template-editor:back').length).toBeGreaterThan(0);
        await screen.unmount();
    });

    it('never shows the owner ⋯ to someone who is not the owner', async () => {
        const draftId = await seedDraft('view');
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        // The author editor opens only the owner's draft; anyone else never reaches its header.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Template unavailable'));
        expect(screen.findByTestId('bot-template-editor:more')).toBeNull();
        await screen.unmount();
    });
});

describe('a template this Account can\'t open', () => {
    it('says that an Account without end-to-end encryption needs it, and offers no Retry', async () => {
        const draftId = await seedDraft('view', { refuse: { error: 'recipient_key_unavailable', reason: 'plain_account' } });
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('need an encrypted Account'));
            expect(screen.getTextContent()).not.toContain('Retry');
        } finally { await screen.unmount(); }
    });
});

describe('a Team draft with a source Session', () => {
    it('offers editing to a Team admin who owns the source', async () => {
        const draftId = await seedDraft('team', { readSource: () => Response.json(createPlainSessionByIdResponseFixture(
            createSessionFixture({ id: 'source' }))) });
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('bot-template-editor:more')).not.toBeNull());
        } finally { await screen.unmount(); }
    });

    it('keeps Preview and Copy to available when the source Session is missing', async () => {
        const draftId = await seedDraft('team', { readSource: () =>
            Response.json(V2SessionByIdNotFoundSchema.parse({ error: 'Session not found' }), { status: 404 }) });
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('bot-template-team-preview')).not.toBeNull());
            expect(screen.findByTestId('bot-template-editor:copy-to')).not.toBeNull();
            expect(screen.findByTestId('bot-template-editor')).toBeNull();
            expect(screen.findByTestId('bot-template-editor:more')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('offers Retry when the source Session request fails', async () => {
        const readSource = vi.fn(() => Response.json({ error: 'service_unavailable' }, { status: 503 }));
        const draftId = await seedDraft('team', { readSource });
        const screen = await renderScreen(<BotTemplateEditor artifactId={draftId} serverId={home!.home.id} presentation="page" />);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Template unavailable'));
            expect(readSource).toHaveBeenCalled();
            expect(screen.getTextContent()).toContain('Retry');
            expect(screen.findByTestId('bot-template-editor:copy-to')).toBeNull();
        } finally { await screen.unmount(); }
    });
});
