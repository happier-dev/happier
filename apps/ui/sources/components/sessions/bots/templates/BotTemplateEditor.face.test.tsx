import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactHttpReadV1Schema, type ArtifactHttpReadV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { projectBotTemplateArtifactHeaderV1, type BotTemplateContentV1, type BotTemplateDraftV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import type { AccountPetLibraryEntryV1 } from '@happier-dev/protocol/pets/accountLibrary';
import { act, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createArtifactReadBatchHttpResponse, createPlainArtifactHomeFixture, createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { storage } from '@/sync/domains/state/storageStore';
import { BotTemplateEditor } from './BotTemplateEditor';
import { BotTemplateFace } from './BotTemplateFace';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/session/source/template' }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));
// The popover's portal and window measurement are its platform boundary; the chooser beneath it is real.
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

// The first save reaches the Action executor through a lazy import; load it outside the case's wait budget.
await import('@/sync/ops/actions/defaultActionExecutor');

const DRAFT_ID = 'ed10c191-207e-4076-99e9-8db2f392ae52';
const MOSS: NonNullable<BotTemplateContentV1['pet']> = { name: 'Moss', source: { kind: 'registry', sourceId: 'petdex', itemId: 'moss' } };
const FACE_BUTTON = 'new-bot-draft-face-button';

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; });

async function openEditor(slug: string, options: Readonly<{
    pet?: BotTemplateContentV1['pet']; face?: BotTemplateContentV1['identity']['face'];
    pets?: 'on' | 'off'; library?: readonly AccountPetLibraryEntryV1[]; petsRefused?: boolean; teamView?: boolean;
}> = {}) {
    const serverUrl = `https://template-face-${slug}.test`;
    let teamDraft: ArtifactHttpReadV1 | undefined;
    const sourceReads = createSessionReadBatchFetchBoundary(async input => new URL(String(input)).pathname === '/v2/sessions/source'
        ? Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'source', metadata: { path: '/garden', host: 'author',
            work: { templateDraftRef: { serverId: home!.home.id, artifactId: DRAFT_ID } } } }))) : null);
    const petsOn = options.pets === 'on';
    home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
        serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true },
            pets: { companion: { enabled: petsOn }, sync: { enabled: petsOn } } } }),
        handleExternalRequest: async () => Response.json({ error: 'not_found' }, { status: 404 }),
        handleRequest: async (path, init) => {
            if (path === '/v1/account/pets') return options.petsRefused ? Response.json({ ok: false, errorCode: 'forbidden', error: 'forbidden' }, { status: 403 })
                : Response.json({ ok: true, pets: options.library ?? [] });
            if (teamDraft && path === `/v1/artifacts/${DRAFT_ID}`) return Response.json(teamDraft);
            if (teamDraft && path === '/v1/artifacts/read' && init?.method === 'POST') {
                return createArtifactReadBatchHttpResponse(JSON.parse(String(init.body)), artifactId => artifactId === DRAFT_ID
                    ? { artifactId, ok: true, artifact: teamDraft, recipientCensus: null }
                    : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false });
            }
            return sourceReads(`${serverUrl}${path}`, init);
        } });
    storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'pets.companion': petsOn, 'pets.sync': petsOn } });
    storage.getState().applyAccountPets([...options.library ?? []]);
    const draft: BotTemplateDraftV1 = { v: 1, state: 'draft', sourceSessionRef: { serverId: home.home.id, sessionId: 'source' },
        releaseArtifactId: 'f77c79f3-beb6-4e4b-8e89-5f3957a48581',
        content: { v: 1, identity: { name: 'Garden', description: 'Plant care', ...(options.face ? { face: options.face } : {}) },
            ...(options.pet ? { pet: options.pet } : {}),
            startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
                role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' },
                    workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }, skills: [] },
            memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
        candidates: { skills: [], memoryRules: [] } };
    const row = createPlainArtifactHttpFixture({ id: DRAFT_ID, title: 'Garden', isDecrypted: true,
        header: projectBotTemplateArtifactHeaderV1(draft), body: JSON.stringify(draft), access: options.teamView ? 'view' : 'owner',
        publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account');
    if (options.teamView) {
        const { ownerAccountId: _ownerAccountId, ...content } = projectArtifactBoundaryReadRow(row);
        teamDraft = ArtifactHttpReadV1Schema.parse({ ...content, owner: { kind: 'team', teamId: 'garden-team' },
            ownerDisplayName: 'Garden Team', canManageGrants: false, canDelete: false });
    } else home.boundary.replaceStoredRow(row);
    const render = () => renderScreen(<BotTemplateEditor artifactId={DRAFT_ID} serverId={home!.home.id} presentation="page" />);
    return { render, saved: () => JSON.parse(home!.boundary.readPlainBody(DRAFT_ID)!).content as BotTemplateContentV1 };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const openPicker = async (screen: Screen) => {
    await vi.waitFor(() => expect(screen.findByTestId(FACE_BUTTON)).not.toBeNull());
    await screen.pressByTestIdAsync(FACE_BUTTON);
};
const drawnFace = (screen: Screen) => screen.root.findAllByType(BotTemplateFace)[0]!.props;
const chosen = (screen: Screen, testID: string) =>
    screen.root.find(node => node.props.testID === testID && typeof node.props.onPress === 'function').props['aria-checked'];

describe("a Bot template's face in its editor", () => {
    it('saves the face chosen from the header into the draft, and shows it again when the editor reopens', async () => {
        const { render, saved } = await openEditor('choose', { face: { seed: 'garden-seed', palette: 'sand' } });
        const screen = await render();
        await openPicker(screen);
        await screen.pressByTestIdAsync('bot-face-body:crab');
        const face = { seed: 'garden-seed', palette: 'sand', body: 'crab' };
        expect(drawnFace(screen).identity.face).toEqual(face);
        await vi.waitFor(() => expect(saved().identity).toEqual({ name: 'Garden', description: 'Plant care', face }));
        await screen.unmount();

        const reopened = await render();
        await openPicker(reopened);
        expect(drawnFace(reopened).identity.face).toEqual(face);
        expect(chosen(reopened, 'bot-face-body:crab')).toBe(true);
        await reopened.pressByTestIdAsync('bot-face-use-default');
        await vi.waitFor(() => expect(saved().identity).toEqual({ name: 'Garden', description: 'Plant care' }));
        await reopened.unmount();
    });

    it('shows the pet that travels as the face worn; another face takes it off and the open chooser still offers it', async () => {
        const { render, saved } = await openEditor('travelling', { pets: 'on', pet: MOSS, face: { seed: 'garden-seed' } });
        const screen = await render();
        await openPicker(screen);
        expect(chosen(screen, 'bot-face-style:pet')).toBe(true);
        expect(chosen(screen, 'bot-face-pet:travelling')).toBe(true);
        await screen.pressByTestIdAsync('bot-face-style:solid');
        await vi.waitFor(() => expect(saved()).toMatchObject({ identity: { face: { seed: 'garden-seed', style: 'solid' } } }));
        expect(saved().pet).toBeUndefined();
        await screen.pressByTestIdAsync('bot-face-style:pet');
        await vi.waitFor(() => expect(saved().pet).toEqual(MOSS));
        expect(saved().identity.face).toEqual({ seed: 'garden-seed', style: 'solid' });
        await screen.unmount();
    });

    it('keeps a travelling pet that this person cannot see, because pets are off, when the face under it changes', async () => {
        const { render, saved } = await openEditor('pets-off', { pets: 'off', pet: MOSS, face: { seed: 'garden-seed' } });
        const screen = await render();
        await openPicker(screen);
        await screen.pressByTestIdAsync('bot-face-body:crab');
        await vi.waitFor(() => expect(saved().identity.face).toEqual({ seed: 'garden-seed', body: 'crab' }));
        expect(saved().pet).toEqual(MOSS);
        await screen.unmount();
    });

    const mochi: AccountPetLibraryEntryV1 = { accountPetId: 'my-mochi', packageFormat: 'codex-compatible-atlas-v1',
        manifest: { id: 'mochi', displayName: 'Mochi', description: 'Mochi', spritesheetPath: 'spritesheet.webp' },
        spritesheetAssetRef: { assetId: 'mochi-asset', mediaType: 'image/webp', digest: 'sha256:asset', sizeBytes: 3 },
        digest: 'sha256:package', sizeBytes: 3, createdAt: 1, updatedAt: 1, origin: { kind: 'registry', sourceId: 'petdex', itemId: 'mochi' } };

    it("carries the person's own pet with the template instead of a reference only their Account can read", async () => {
        const { render, saved } = await openEditor('own-pet', { pets: 'on', library: [mochi], face: { seed: 'garden-seed', pet: { kind: 'builtIn', petId: 'milo' } } });
        const screen = await render();
        await openPicker(screen);
        await screen.pressByTestIdAsync('bot-face-pet:accountPet:my-mochi');
        await vi.waitFor(() => expect(saved().pet).toEqual({ name: 'Mochi', source: { kind: 'registry', sourceId: 'petdex', itemId: 'mochi' } }));
        expect(saved().identity.face).toEqual({ seed: 'garden-seed' });
        await vi.waitFor(() => expect(chosen(screen, 'bot-face-pet:accountPet:my-mochi')).toBe(true));
        await screen.unmount();
    });

    it('leaves the draft as it was and says so in the chooser when the own pet cannot be read', async () => {
        const face = { seed: 'garden-seed', pet: { kind: 'builtIn' as const, petId: 'milo' } };
        const { render, saved } = await openEditor('own-pet-refused', { pets: 'on', library: [mochi], petsRefused: true, face });
        const screen = await render();
        await openPicker(screen);
        await screen.pressByTestIdAsync('bot-face-pet:accountPet:my-mochi');
        const { t } = await import('@/text');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('bots.face.failed')));
        expect(saved().identity.face).toEqual(face);
        await screen.unmount();
    });

    it('gives someone who may only view a Team draft the face without the control', async () => {
        const { render } = await openEditor('team-view', { teamView: true, face: { seed: 'garden-seed', body: 'crab' } });
        const screen = await render();
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-team-preview')).not.toBeNull());
        expect(drawnFace(screen).identity.face).toEqual({ seed: 'garden-seed', body: 'crab' });
        expect(screen.findByTestId(FACE_BUTTON)).toBeNull();
        await act(async () => { await screen.unmount(); });
    });
});
