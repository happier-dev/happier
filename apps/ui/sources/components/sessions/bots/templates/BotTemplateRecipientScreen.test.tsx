import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import * as ReactNative from 'react-native';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import 'fake-indexeddb/auto';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { BotTemplateReleaseV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { MachineSetupObservationV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { Modal } from '@/modal';
import { BotTemplateRecipientScreen } from './BotTemplateRecipientScreen';
import BotTemplateCopyForm from './BotTemplateCopyForm';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { storage } from '@/sync/domains/state/storageStore';
import { act } from 'react-test-renderer';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { CurrentUiContextProvider, useOptionalCurrentUiContextReader, usePublishCurrentUiContext, type CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { registerCurrentUiContextActionPort } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { createCurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { machineRowKeysFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { encodeBase64 } from '@/encryption/base64';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { NewSessionEmbeddedHostProvider, type NewSessionEmbeddedHost } from '@/components/sessions/new/navigation/newSessionHost';
import { buildAccountPetCreateRequestV1 } from '@happier-dev/protocol/pets/importActionV1';
import { computeAccountPetPackageDigestV1 } from '@happier-dev/protocol/pets/portablePetV1';
import type { AccountPetLibraryEntryV1 } from '@happier-dev/protocol/pets/accountLibrary';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRowMutationV1Schema,
    ProfileRowReadRequestV1Schema, type ProfileRowV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { createEmptyAccountMigrationCensusHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { NewSessionMachineSelectionContent } from '@/components/sessions/new/components/NewSessionMachineSelectionContent';
import { BotFacePet } from '../face/BotFacePet';
import { NewBotDraftFace } from '@/components/sessions/bots/NewBotDraftHeader';
import { Switch } from '@/components/ui/forms/Switch';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { upsertServerProfileOnly } from '@/sync/domains/server/serverRuntime';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/bots/templates/phone-template' }).module);
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router/build/react-navigation/native/index', async importOriginal => ({
    ...await importOriginal<typeof import('expo-router/build/react-navigation/native/index')>(),
    useIsFocused: () => true,
    useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
}));

await loadSyncSingletonForTests();

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let commandReader: CurrentUiContextReader | null = null;
let unregisterCommands: (() => void) | undefined;
afterEach(async () => {
    standardCleanup();
    unregisterCommands?.(); unregisterCommands = undefined; commandReader = null;
    await home?.dispose(); home = undefined;
});

function createCopyPetFixture() {
    const bytes = Uint8Array.of(1, 2, 3);
    const pkg = buildAccountPetCreateRequestV1({
        manifest: { id: 'capy', displayName: 'Capy', description: 'A companion', spritesheetPath: 'spritesheet.webp', spriteVersionNumber: 1 },
        mediaType: 'image/webp', spritesheetBytes: bytes, origin: { kind: 'manualImport' },
    });
    const heldPet: AccountPetLibraryEntryV1 = {
        accountPetId: 'my-capy', manifest: pkg.manifest, origin: pkg.origin, packageFormat: 'codex-compatible-atlas-v1',
        spritesheetAssetRef: { assetId: 'my-sheet', mediaType: pkg.spritesheet.mediaType, digest: pkg.spritesheet.digest, sizeBytes: bytes.length },
        digest: computeAccountPetPackageDigestV1(pkg.manifest, bytes), sizeBytes: bytes.length, createdAt: 1, updatedAt: 1,
    };
    return { bytes, pkg, heldPet };
}

const botFeatures = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } });

const petSyncFeatures = (enabled: boolean) => createRootLayoutFeaturesResponse({
    features: { bots: { enabled: true }, pets: { companion: { enabled: true }, sync: { enabled } } },
});

async function selectOtherPetHome(label: string, selectedSync: boolean,
    credentials: Awaited<ReturnType<typeof TokenStorage.getCredentialsForServerUrl>>) {
    if (!credentials) throw new Error('Missing fixture credentials');
    const selected = await upsertServerProfileOnly({ serverUrl: `https://selected-for-pet-${label}.test` });
    const restoreCredentials = await TokenStorage.setCredentialsForServerUrlWithRollback(selected.serverUrl, { serverId: selected.id }, credentials);
    const removeOverlay = pushRuntimeFetchOverlay(next => async (input, init) => {
        const url = new URL(String(input));
        return url.origin === selected.serverUrl && (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated')
            ? Response.json(petSyncFeatures(selectedSync)) : next(input, init);
    });
    const selection: { previous?: Parameters<Parameters<typeof updateEffectiveHomeViewState>[0]>[0] } = {};
    await updateEffectiveHomeViewState(current => {
        selection.previous = current;
        return { ...current, activeTargetKind: 'server', activeTargetId: selected.id };
    }, { scope: 'device' });
    onTestFinished(async () => {
        if (selection.previous) await updateEffectiveHomeViewState(() => selection.previous!, { scope: 'device' });
        removeOverlay();
        await restoreCredentials?.rollback();
    });
}

function PublishRecipientCommands() {
    commandReader = useOptionalCurrentUiContextReader();
    const commands = useCurrentUiContextComposedCommands();
    const enrichment = React.useMemo(() => ({ commands }), [commands]);
    usePublishCurrentUiContext(enrichment);
    React.useEffect(() => {
        if (!commandReader) return;
        const reader = commandReader;
        unregisterCommands = registerCurrentUiContextActionPort(surface => createCurrentUiContextVoiceToolPort({
            reader, invocationSurface: surface, readProjection: () => null, readNavigationBinding: () => null,
        }));
        return unregisterCommands;
    }, []);
    return null;
}

describe('recipient template page', () => {
    it('shows the Action refusal when a recipient tries to download a skill file', async () => {
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'template.export_file': { disabledSurfaces: ['ui'] } } });
        home = await createPlainArtifactHomeFixture('https://template-download-refusal.test', { currentAccount: true,
            handleRequest: async path => path === '/v2/account/settings'
                ? Response.json({ version: 1, content: { t: 'plain', v: { actionsSettingsV1 } } }) : null });
        await home.hydrateAccountSettings();
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1(''), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [{ key: 'garden', title: 'Garden', bundleSchemaId: 'skills.skill_md_v1', entries: [
                    { path: 'SKILL.md', contentKind: 'utf8', contentBase64: encodeBase64(new TextEncoder().encode('---\nname: garden\ndescription: Grow plants\n---\nWater the plants.')) },
                    { path: 'reference.bin', contentKind: 'binary', contentBase64: 'AP+A' },
                ] }] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'released-template', ownerAccountId: 'artifact-account', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><BotTemplateRecipientScreen source={{ kind: 'artifact',
            serverId: home.home.id, artifactId: 'released-template' }} serverId={home.home.id} /></InjectedAuthProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-skill:garden')).not.toBeNull());
        await screen.pressByTestIdAsync('bot-template-skill:garden');
        await screen.pressByTestIdAsync('bot-template:file:garden:reference.bin');
        await screen.pressByTestIdAsync('bot-template:file:garden:reference.bin:download');
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', 'actionConfirmations.turnedOffUnnamedMessage'));
        await screen.unmount();
    });

    it('offers a computer that gets no sign-in for a template Bot like every other one', async () => {
        const named = (id: string, sessionStart?: 'scoped') => createMachineFixture({ id, activeAt: Date.now(),
            metadata: { ...createMachineFixture({ id }).metadata!, displayName: id },
            ...(sessionStart ? { access: { custodian: { accountId: 'artifact-account', displayName: 'Test Account' }, role: 'manage' as const,
                resourceMode: 'plain' as const, accessState: 'ready' as const, sessionStart } } : {}) });
        const machines = [named('locked-box', 'scoped'), named('own-box')];
        const rows = machines.map(machine => createPlainMachineRowFixture({ id: machine.id, accountId: 'artifact-account', machine }));
        home = await createPlainArtifactHomeFixture('https://template-computers.test', { currentAccount: true, serverFeatures: botFeatures,
            handleRequest: async (path, init) => {
                if (path === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
                if (path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (path === '/v1/machines') return Response.json(rows);
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                    machineId => rows.find(row => row.id === machineId) ?? null);
                return null;
            } });
        storage.setState({ isSessionDraftsReady: true });
        storage.getState().applyMachines(machines, true, { sourceServerId: home.home.id });
        storage.setState({ machineListByServerId: { [home.home.id]: machines }, machineListStatusByServerId: { [home.home.id]: 'idle' } });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION,
                id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
            role: { name: 'Garden', instructions: roleInstructionsFromTextV1(''), runsAs: { kind: 'session' as const },
                workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
            memoryRules: [], pausedWorkflows: [{ kind: 'memoryUpkeep', key: 'upkeep' }], needs: { software: [], connectedAccounts: [], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'computers-template', ownerAccountId: 'artifact-account', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><MainAppTabStateProvider><AppPaneProvider>
            <BotTemplateRecipientScreen source={{ kind: 'artifact', serverId: home.home.id, artifactId: 'computers-template' }} serverId={home.home.id} />
        </AppPaneProvider></MainAppTabStateProvider></InjectedAuthProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
        await screen.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-create-reason')).not.toBeNull());
        // The picker this page hands to its machine chip.
        const popover: NonNullable<React.ComponentProps<typeof AgentInput>['machinePopover']> = screen.findByType<typeof AgentInput>(AgentInput).props.machinePopover!;
        const renderContent = popover.renderContent;
        if (typeof renderContent !== 'function') throw new Error('Expected machine popover content');
        const picker = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            {renderContent({ maxHeight: 600, requestClose: () => {} })}</InjectedAuthProvider>);
        await vi.waitFor(() => {
            const { groups } = picker.findByType<typeof NewSessionMachineSelectionContent>(NewSessionMachineSelectionContent).props;
            expect(groups?.flatMap(group => group.machines.map(machine => machine.id)).sort()).toEqual(['locked-box', 'own-box']);
        });
        // On the locked computer the Account's setting doesn't switch the weekly upkeep on, so the page says that the person does.
        const upkeepLine = () => screen.findAll(node => node.props.testID === 'bot-template-automation:upkeep' && node.props.subtitle)[0]?.props.subtitle;
        for (const [chosen, line] of [['own-box', 'botTemplateRecipient.usesMemoryUpkeepDefault'], ['locked-box', 'botTemplateRecipient.automationStartsOff']] as const) {
            const { groups, onSelectScopedMachine } = picker.findByType<typeof NewSessionMachineSelectionContent>(NewSessionMachineSelectionContent).props;
            const machine = groups!.flatMap(group => group.machines).find(({ id }) => id === chosen)!;
            await act(async () => { onSelectScopedMachine(machine); });
            await vi.waitFor(() => expect(upkeepLine(), chosen).toBe(line));
        }
        await picker.unmount();
        await screen.unmount();
    });

    it.each(['Bot Templates', 'Bots Surfaces'])('edits a %s specimen copy without writing a signed-in Account draft', async surface => {
        home = await createPlainArtifactHomeFixture('https://template-specimen.test', { currentAccount: true,
            handleRequest: async path => path === '/v2/account/session-drafts/read' ? Response.json({ status: 'absent' }) : null });
        storage.setState({ isSessionDraftsReady: true });
        const scope = { serverId: home.home.id, accountId: 'artifact-account' };
        const { listNewSessionDraftProjections } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { BotTemplatesSpecimen } = await import('@/components/dev/botTemplates/BotTemplatesSpecimen');
        const { default: BotsSurfacesSpecimen } = await import('@/components/dev/botsSurfaces/BotsSurfacesSpecimen');
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        const before = listNewSessionDraftProjections(scope);
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider>{surface === 'Bot Templates'
                ? <BotTemplatesSpecimen frame="preview" /> : <BotsSurfacesSpecimen scene="template" />}
            </AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-make-own')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('bot-template-make-own');
        expect(screen.findByTestId('bot-template-copy')).not.toBeNull();
        await act(async () => screen.changeTextByTestId('bot-template-copy-name', 'Specimen rename'));
        expect(screen.findByTestId('bot-template-copy-name')?.props.value).toBe('Specimen rename');
        expect(listNewSessionDraftProjections(scope)).toEqual(before);
        expect(home.requests.filter(request => request.path.endsWith('/session-drafts/mutate'))).toEqual([]);
    });

    it('reopens one template draft with the edited identity and creation choices intact', async () => {
        const recipe = { pluginId: 'com.example.tools', recipeId: 'git', revision: '1' };
        const hydratedMachine = createMachineFixture({ id: 'garden-machine', activeAt: Date.now(), daemonState: {
                setup: MachineSetupObservationV1Schema.parse({ version: 1, desiredRevision: 0, status: 'satisfied',
                    recipes: [{ ref: recipe, status: 'satisfied', steps: [{ stepId: 'git', status: 'satisfied',
                        packages: [{ manager: 'apt', name: 'git', present: true, version: '2.47.1' }] }] }] }),
            } });
        const machine = createPlainMachineRowFixture({ id: 'garden-machine', accountId: 'artifact-account', machine: hydratedMachine });
        home = await createPlainArtifactHomeFixture('https://template-draft-reopen.test', { currentAccount: true, serverFeatures: botFeatures,
            handleRequest: async (path, init) => {
                if (path === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
                if (path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (path === '/v1/machines') return Response.json([machine]);
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                    machineId => machineId === machine.id ? machine : null);
                if (path === '/v1/machines/garden-machine') return Response.json({ machine });
                return null;
            } });
        storage.setState({ isSessionDraftsReady: true });
        storage.getState().applyMachines([hydratedMachine], false, { sourceServerId: home.home.id });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true, engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }, skills: [] },

                memoryRules: [], needs: { software: [{ key: 'git', name: 'Git', recipe,
                    requirement: 'optional', purpose: 'Read history', skipConsequence: 'History is unavailable' }],
                    connectedAccounts: [], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'reopen-template', ownerAccountId: 'artifact-account', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        const scope = { serverId: home.home.id, accountId: 'artifact-account' };
        const { listNewSessionDraftProjections, getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const before = new Set(listNewSessionDraftProjections(scope).map(draft => draft.draftId));
        const createdDrafts = () => listNewSessionDraftProjections(scope).filter(draft => !before.has(draft.draftId));
        const tree = (mount: number) => <InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><BotTemplateRecipientScreen key={mount}
                source={{ kind: 'artifact', serverId: home!.home.id, artifactId: 'reopen-template' }} serverId={home!.home.id} />
            </AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>;
        const screen = await renderScreen(tree(0));
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
        await screen.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-copy-name')).not.toBeNull());
        expect(screen.findByTestId('bot-template-need:software:git')).toBeNull();
        // Opening the copy keeps no draft until the person changes something in it.
        expect(createdDrafts()).toHaveLength(0);
        // The copy's own name and face lead the setup as "Your copy".
        expect(screen.findByTestId('bot-template-your-copy')).not.toBeNull();
        // Making a copy adds the template's Role to the person's Roles (template.instantiate); Your copy says so before Create.
        expect(screen.findByTestId('bot-template-copy-role')).not.toBeNull();
        expect(screen.getTextContent()).toContain('botTemplates.roleAdds(name=Garden)');
        await act(async () => { screen.changeTextByTestId('bot-template-copy-name', 'My herb keeper'); });
        expect(createdDrafts()).toHaveLength(1);
        const draftId = createdDrafts()[0]!.draftId;
        // The template's suggested Agent is the copy's starting choice (REAL-USER-PASS F5).
        expect(readNewSessionDraftFromRepository({ scope, draftId })?.agentTarget).toMatchObject({ kind: 'agent', identity: { localId: 'codex' } });
        // Create is blocked in this harness (no Agent credentials), so the footer says why instead of what Create would do.
        expect(screen.findByTestId('bot-template-create-reason')).not.toBeNull();
        await screen.pressByTestIdAsync('bot-template-cancel');
        expect(screen.findByTestId('bot-template-make-own')).not.toBeNull();
        await screen.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-copy-name')).not.toBeNull());
        expect(createdDrafts()).toHaveLength(1);
        expect(screen.findByTestId('bot-template-copy-name')!.props.value).toBe('My herb keeper');
        // Apply the external draft edit between mounts, after the old composer
        // has finished its authoring writes.
        await screen.unmount();
        const authored = { ...readNewSessionDraftFromRepository({ scope, draftId })!, selectedMachineId: machine.id,
            targetServerId: scope.serverId, executionTarget: { kind: 'machine' as const, target: { serverId: scope.serverId, machineId: machine.id } },
            agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            // The authoring adapter binds model selection to the chosen Agent.
            modelSelection: null,
            permissionMode: 'safe-yolo' as const };
        await act(async () => { writeNewSessionDraftToRepository({ scope, draftId, draft: authored }); });
        expect(readNewSessionDraftFromRepository({ scope, draftId })?.permissionMode).toBe('safe-yolo');
        const reloaded = await renderScreen(tree(1));
        await vi.waitFor(() => expect(reloaded.findByTestId('bot-template-make-own')).not.toBeNull());
        await reloaded.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(reloaded.findByTestId('bot-template-copy-name')).not.toBeNull());
        expect(createdDrafts()).toHaveLength(1);
        expect(reloaded.findByTestId('bot-template-copy-name')!.props.value).toBe('My herb keeper');
        expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ sessionName: 'My herb keeper',
            selectedMachineId: machine.id, agentTarget: authored.agentTarget, permissionMode: 'safe-yolo' });
        expect(storage.getState().machines[machine.id]?.daemonState?.setup).toMatchObject({ status: 'satisfied' });
        await vi.waitFor(() => expect(reloaded.getTextContent()).toContain('2.47.1'));
        const { captureNewSessionDraftLaunchCurrentness, clearCapturedNewSessionDraftAfterLaunch } = await import('@/components/sessions/new/modules/newSessionDraftLifecycle');
        // Simulate a completed launch after leaving the composer; the mounted
        // composer would otherwise remain an active writer of this draft.
        await reloaded.unmount();
        await act(async () => {
            captureNewSessionDraftLaunchCurrentness({ scope, draftId, launchUserAttemptId: 'first-template-create' });
            await clearCapturedNewSessionDraftAfterLaunch({ scope, draftId, launchUserAttemptId: 'first-template-create' });
        });
        const reopened = await renderScreen(tree(2));
        await vi.waitFor(() => expect(reopened.findByTestId('bot-template-make-own')).not.toBeNull());
        await reopened.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(reopened.findByTestId('bot-template-copy-name')).not.toBeNull());
        expect(createdDrafts()).toHaveLength(0);
        await vi.waitFor(() => expect(reopened.findByTestId('bot-template-copy-name')!.props.value).toBe('Garden'));
        expect(getSessionDraftSnapshot(scope, { kind: 'newSession', draftId })?.localSupplement.launchUserAttemptId).toBeUndefined();
        await reopened.unmount();
    });
    it.each([true, false])('uses the mounted setup and starts the Copy with pet sync %s', async copySync => {
        const { pkg, heldPet } = createCopyPetFixture();
        const serverUrl = `https://template-setup-draft-${copySync}.test`;
        let sessionBirthRequests = 0;
        let bornMetadata: unknown;
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ descriptor: { serverUrl: serverUrl,
            homeServerIdentityId: 'srv_template_setup', displayName: 'Setup' }, source: 'manual', suggestedName: 'Setup' });
        const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(23));
        const machine = { ...createPlainMachineRowFixture({ id: 'selected-machine', accountId: 'artifact-account' }),
            installationId: 'selected-machine-installation', ...machineRowKeysFixture(installation, 'selected-machine-installation') };
        // A Home names the caller's access class only when the read asks for it, and custody needs that answer.
        const machineRow = (init?: RequestInit) => new Headers(init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) === '1'
            ? { ...machine, accessClass: 'full' as const } : machine;
        // Copying a template saves its Preset through the Account's rows before the Session starts.
        const presets: ProfileRowV1[] = [];
        const presetGuard = () => presets.length || 'absent';
        const features = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true },
            pets: { companion: { enabled: true }, sync: { enabled: copySync } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_template_setup' } } });
        home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
            serverFeatures: features,
            handleRequest: async (path, init) => {
                if (path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
                if (path === '/v1/account/pets') return init?.method === 'POST'
                    ? Response.json({ ok: true, pet: heldPet }) : Response.json({ ok: true, pets: [] });
                if (path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (path === '/v1/machines') return Response.json([machineRow(init)]);
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                    machineId => machineId === machine.id ? machineRow(init) : null);
                if (path === '/v1/machines/selected-machine') return Response.json({ machine: machineRow(init) });
                if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ status: 'listed', rows: presets, nextCursor: null, complete: true,
                    diagnostics: [], referenceGuardRevision: presetGuard(), transferControl: { status: 'absent' } });
                if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: presetGuard() });
                if (path === PROFILE_RECORD_READ_ROUTE_V1) {
                    const row = presets.find(({ id }) => id === ProfileRowReadRequestV1Schema.parse(JSON.parse(String(init?.body))).id);
                    return Response.json({ row: row ? { status: 'present', content: row.content, revision: row.revision } : { status: 'absent' },
                        transferControl: { status: 'absent' } });
                }
                if (path === PROFILE_RECORDS_ROUTE_V1) {
                    const mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init?.body)));
                    const existing = presets.find(row => row.id === mutation.id);
                    if (existing && mutation.expectedRevision === 'absent') {
                        return Response.json({ status: 'conflict', revision: existing.revision });
                    }
                    presets.push({ id: mutation.id, revision: 1, content: mutation.content });
                    return Response.json({ status: 'updated', revision: 1, cursor: 1, referenceGuardRevision: presetGuard() });
                }
                // Requester-local template creation reaches the ordinary Session
                // birth owner; it does not mint a template root authorization.
                if (path !== '/v1/sessions') return createEmptyAccountMigrationCensusHttpResponse(path, init);
                sessionBirthRequests++;
                bornMetadata = JSON.parse(JSON.parse(String(init?.body)).sharedMetadata.ciphertext);
                const refusal = projectExternalActionHttpError('credential_scope_denied', 'setup-copy');
                return Response.json(refusal.payload, { status: refusal.statusCode });
            } });
        storage.setState({ isSessionDraftsReady: true });
        storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'pets.companion': true, 'pets.sync': true } });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice', face: { seed: 'template-face', body: 'tall' } },
                pet: { name: 'Capy', source: { kind: 'package', package: pkg } },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [{
                    key: 'search', name: 'Search', requirement: 'optional', purpose: 'Find plants', skipConsequence: 'No search',
                    definition: { name: 'search', transport: 'stdio', stdio: { command: { kind: 'literal', value: 'search-mcp' }, args: [] },
                        env: { INDEX: { kind: 'input', key: 'index' }, REGION: { kind: 'input', key: 'region' } },
                        inputs: [
                            { key: 'index', label: 'Index', purpose: 'Choose index', secret: false, required: true },
                            { key: 'region', label: 'Region', purpose: 'Choose region', secret: false, required: true },
                        ] },
                }] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'setup-template', ownerAccountId: 'artifact-account', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        await selectOtherPetHome(`setup-${copySync}`, !copySync, credentials);
        const executor = (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor();
        const authority = captureActiveServerAccountScopeLifetime();
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    <CurrentUiContextCommandsProvider authority={authority}>
                        <PublishRecipientCommands /><BotTemplateRecipientScreen source={{ kind: 'artifact', serverId: home.home.id,
                            artifactId: 'setup-template' }} serverId={home.home.id} />
                    </CurrentUiContextCommandsProvider>
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-make-own'), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-mcp-search-index')).not.toBeNull());
        const commands = commandReader!.readCurrentUiContext()!.commands;
        const read = commands.find(command => command.description === JSON.stringify({ draft: 'setup', operation: 'read' }));
        expect(read).toBeDefined();
        const patch = commands.find(command => command.id !== read!.id && command.description?.includes('"selections"'))!;
        const invokeRead = () => executor.execute('ui.current_context.command.invoke', { commandId: read!.id }, { surface: 'agent' });
        await act(async () => { screen.changeTextByTestId('bot-template-mcp-search-index', 'herbs'); });
        const uiEditedRead = await invokeRead();
        expect(uiEditedRead).toMatchObject({ ok: true, result: { value: { selections: { mcpServers: [{ key: 'search',
            selection: { action: 'bind', inputKeys: ['index'] } }] } } } });
        expect(JSON.stringify(uiEditedRead)).not.toContain('herbs');
        const selections = { software: [], accounts: [], mcpServers: [{ key: 'search', selection: { action: 'bind',
            inputs: { index: { t: 'literal', v: 'trees' } } } }] };
        await act(async () => { expect(await executor.execute('ui.current_context.command.invoke', { commandId: patch.id,
            input: { selections } }, { surface: 'agent' })).toMatchObject({ ok: true }); });
        expect(screen.findByTestId('bot-template-mcp-search-index')!.props.value).toBe('trees');
        const agentEditedRead = await invokeRead();
        expect(agentEditedRead).toMatchObject({ ok: true, result: { value: { source: { kind: 'artifact', serverId: home.home.id,
            artifactId: 'setup-template' }, expectedVersion: '1.0.0', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
            selections: { software: [], accounts: [], mcpServers: [{ key: 'search',
                selection: { action: 'bind', inputKeys: ['index'] } }] } } } });
        expect(JSON.stringify(agentEditedRead)).not.toContain('trees');
        expect(screen.getTextContent()).toContain('botTemplateRecipient.setupIncomplete');
        await screen.pressByTestIdAsync('bot-template-mcp-search-skip');
        expect(screen.getTextContent()).not.toContain('botTemplateRecipient.setupIncomplete');
        expect(screen.findByTestId('bot-template-mcp-search-index')?.props.value).toBe('');
        expect(await invokeRead()).toMatchObject({ ok: true, result: { value: { selections: {
            mcpServers: [{ key: 'search', selection: { action: 'skip' } }],
        } } } });
        const petSwitch = () => screen.root.find(node => node.type === Switch && node.props.testID === 'bot-template-copy-pet-switch');
        await vi.waitFor(() => expect(petSwitch().props).toMatchObject({ value: copySync, disabled: !copySync }));
        if (copySync) await act(async () => { petSwitch().props.onValueChange(false); });
        expect(screen.findByType(NewBotDraftFace).props.face).toMatchObject({ seed: 'template-face', body: 'tall' });
        onTestFinished(withPopoverWebGlobals());
        await screen.pressByTestIdAsync('new-bot-draft-face-button');
        await screen.pressByTestIdAsync('bot-face-use-default');
        // Exercise the typed creation port that the real NewSession model consumes, stopping at the Home boundary.
        const host: NewSessionEmbeddedHost = screen.findByType(NewSessionEmbeddedHostProvider).props.host;
        const draftId = host.params.draftId;
        if (typeof draftId !== 'string') throw new Error('Missing template copy draft id');
        expect(screen.findByType(NewBotDraftFace).props.face).toEqual({ seed: draftId });
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { withNewBotDraftFaceSeed } = await import('@/components/sessions/bots/newBotDraftFace');
        const copyProps: React.ComponentProps<typeof BotTemplateCopyForm> = screen.findByType<typeof BotTemplateCopyForm>(BotTemplateCopyForm).props;
        const copyScope = copyProps.execution.binding?.scope;
        if (!copyScope) throw new Error('Missing template copy Account scope');
        const draft = readNewSessionDraftFromRepository({ scope: copyScope, draftId });
        if (!draft) throw new Error('Missing template copy draft');
        const creation = { creationKey: SessionCreationKeyV1Schema.parse('setup-copy'), executionTarget: { serverId: home.home.id, machineId: 'selected-machine' },
            directory: { kind: 'managed' as const }, agentTarget: { kind: 'agent' as const,
                identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, permissionMode: 'default' as const, title: 'My Garden',
            identity: withNewBotDraftFaceSeed(draft.initialSessionFacts, draftId) };
        if (copySync) await act(async () => { petSwitch().props.onValueChange(true); });
        let result: unknown;
        await act(async () => {
            result = await host.executeSpawnAction!(creation, { surface: 'ui', authority: 'present_user',
                serverId: home!.home.id, actionRequestId: 'setup-copy' });
        });
        expect(sessionBirthRequests, JSON.stringify(result)).toBe(1);
        expect(bornMetadata).toMatchObject({ bot: { kind: 'bot' } });
        expect(bornMetadata).toHaveProperty('botFace', { seed: draftId, ...(copySync
            ? { pet: { kind: 'accountPet', accountPetId: heldPet.accountPetId, displayName: heldPet.manifest.displayName } } : {}) });
        expect(home.requests.some(request => request.path === '/v1/account/pets' && request.method === 'POST')).toBe(copySync);
        // The ordinary Session HTTP refusal is this fixture's stopping point.
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, error: 'credential_scope_denied',
            failureCause: { httpStatus: 403 } });
        // Your copy says the saved Role and preset are used again, and the same mounted draft submits a fresh launch attempt with them.
        expect(screen.getTextContent()).toContain('botTemplates.roleSaved(name=Garden)');
        const [savedPreset] = presets;
        expect(savedPreset).toBeDefined();
        let secondRefusal: unknown;
        await act(async () => {
            secondRefusal = await host.executeSpawnAction!({ ...creation, creationKey: SessionCreationKeyV1Schema.parse('setup-copy-again') },
                { surface: 'ui', authority: 'present_user', serverId: home!.home.id, actionRequestId: 'setup-copy-again' });
        });
        expect(secondRefusal).toMatchObject({ ok: false, error: 'credential_scope_denied', failureCause: { httpStatus: 403 } });
        expect(sessionBirthRequests, JSON.stringify(secondRefusal)).toBe(2);
        expect(presets).toEqual([savedPreset]);
        expect(home.boundary.list()).toHaveLength(2);
        await screen.unmount();
    });
    it('shows the admitted release owner and sharing in preview and copy controls without creating a copy or reading inventories', async () => {
        home = await createPlainArtifactHomeFixture('https://template-recipient.test', { currentAccount: true, serverFeatures: botFeatures,
            handleRequest: async path => path === '/v2/account/session-drafts/read' ? Response.json({ status: 'absent' }) : null });
        // This route opens inside an authenticated app whose empty draft collection is already hydrated.
        storage.setState({ isSessionDraftsReady: true });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [{ key: 'issues', name: 'Issues',
                    serviceId: 'happier.service.github/github', requirement: 'required', purpose: 'Read repository issues',
                    skipConsequence: 'Cannot read issues' }], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'released-template', ownerAccountId: 'artifact-account', ownerDisplayName: 'Maya Rowan', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        home.boundary.seedAccountGrant('released-template', 'recipient-account', 'view');
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><BotTemplateRecipientScreen source={{ kind: 'artifact', serverId: home.home.id,
            artifactId: 'released-template' }} serverId={home.home.id} /></InjectedAuthProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-instructions-disclosure')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('Grow herbs');
        await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
        expect(screen.getTextContent()).toContain('Grow herbs');
        expect.soft(screen.getTextContent()).toContain('author=Maya Rowan');
        expect.soft(screen.getTextContent()).toContain('1.0.0');
        expect.soft(screen.getTextContent()).toContain('sharing=botTemplates.shared');
        expect(screen.findByTestId('bot-template-make-own')).not.toBeNull();
        expect(screen.findByTestId('bot-template-create')).toBeNull();
        expect(home.boundary.list()).toHaveLength(1);
        expect(home.requests.filter(request => request.method !== 'GET' && !request.path.endsWith('/read'))).toEqual([]);
        expect(home.requests.some(request => request.path.includes('/machines') || request.path.includes('/inventory')
            || request.path.includes('/profile') || request.path.includes('/users/'))).toBe(false);
        await screen.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('botTemplateRecipient.create'));
        expect(screen.getTextContent()).not.toContain('Grow herbs');
        await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
        expect(screen.getTextContent()).toContain('Grow herbs');
        expect.soft(screen.getTextContent()).toContain('author=Maya Rowan');
        expect.soft(screen.getTextContent()).toContain('1.0.0');
        expect.soft(screen.getTextContent()).toContain('sharing=botTemplates.shared');
        expect(screen.findByTestId('new-session-composer-input')).toBeNull();
        expect(screen.findByTestId('new-session-composer-send')).toBeNull();
        expect(screen.findByTestId('bot-template-connect-issues')).not.toBeNull();
        expect(screen.getTextContent()).toContain('botTemplateRecipient.setupIncomplete');
        expect(home.boundary.list()).toHaveLength(1);
        await screen.unmount();
    });

    it.each([
        { kind: 'registry', copySync: true, selectedSync: false },
        { kind: 'package', copySync: true, selectedSync: false },
        { kind: 'package', copySync: true, selectedSync: true },
        { kind: 'package', copySync: false, selectedSync: true },
    ] as const)('uses the Copy Home for $kind pets (Copy sync=$copySync, selected sync=$selectedSync)', async ({ kind, copySync, selectedSync }) => {
        const { bytes, pkg, heldPet } = createCopyPetFixture();
        const petFeatures = petSyncFeatures(copySync);
        home = await createPlainArtifactHomeFixture(`https://template-recipient-pet-${kind}-${copySync}-${selectedSync}.test`, { currentAccount: true, serverFeatures: petFeatures,
            handleRequest: async path => {
                if (path === '/v1/features/authenticated') return Response.json(petFeatures);
                if (path === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
                if (path === '/v1/account/pets') return Response.json({ ok: true, pets: kind === 'package' ? [heldPet] : [] });
                if (path === '/v1/account/pets/my-capy/spritesheet') return new Response(bytes, { headers: { 'Content-Type': 'image/webp' } });
                return null;
            } });
        storage.setState({ isSessionDraftsReady: true });
        storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'pets.companion': true, 'pets.sync': true } });
        storage.getState().applyAccountPets(kind === 'package' ? [heldPet] : []);
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice', face: { seed: 'fallback' } },
                pet: { name: 'Capy', source: kind === 'package' ? { kind, package: pkg } : { kind, sourceId: 'codex-pets', itemId: 'capy' } },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                needs: { software: [], connectedAccounts: [], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'pet-template', ownerAccountId: 'artifact-account', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });

        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        await selectOtherPetHome(`${kind}-${copySync}-${selectedSync}`, selectedSync, credentials);
        let selectedFeatureState: string | undefined;
        function SelectedHomeSyncProbe() {
            selectedFeatureState = useFeatureDecision('pets.sync')?.state;
            return null;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <SelectedHomeSyncProbe />
            <BotTemplateRecipientScreen source={{ kind: 'artifact', serverId: home.home.id,
                artifactId: 'pet-template' }} serverId={home.home.id} />
        </InjectedAuthProvider>);
        await vi.waitFor(() => expect(selectedFeatureState).toBe(selectedSync ? 'enabled' : 'disabled'));
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
        await screen.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-copy')).not.toBeNull());
        const petSwitch = () => screen.root.find(node => node.type === Switch && node.props.testID === 'bot-template-copy-pet-switch');
        if (!copySync) {
            expect(screen.findByType(NewBotDraftFace)).toBeTruthy();
            expect(petSwitch().props).toMatchObject({ value: false, disabled: true });
            await screen.unmount();
            return;
        }
        expect(screen.getTextContent()).toContain('petShare.copyRow');
        // Selected by default: the copy wears the pet, so "Your copy" shows it rather than the face chooser.
        await vi.waitFor(() => expect(petSwitch().props).toMatchObject({ value: true, disabled: false }));
        expect(screen.findByTestId('bot-template-copy-pet-face')).not.toBeNull();
        if (kind === 'package') {
            await vi.waitFor(() => {
                const face = screen.findAllByType(BotFacePet).find(node => node.props.testID === 'bot-template-copy-pet-face');
                expect(face?.props.spritesheetSource).toEqual(selectedSync
                    ? 'data:image/webp;base64,AQID'
                    : { uri: 'data:image/webp;base64,AQID' });
                if (selectedSync) {
                    expect(home?.requests.some(request => request.path === '/v1/account/pets/my-capy/spritesheet')).toBe(true);
                }
            });
        }
        expect(screen.root.findAllByType(NewBotDraftFace)).toHaveLength(0);
        await act(async () => { petSwitch().props.onValueChange(false); });
        expect(petSwitch().props.value).toBe(false);
        expect(screen.getTextContent()).toContain('petShare.copyRowOff');
        expect(screen.root.findAllByType(NewBotDraftFace)).toHaveLength(1);
        expect(screen.findByTestId('bot-template-copy-pet-face')).toBeNull();
        const copyProps: React.ComponentProps<typeof BotTemplateCopyForm> = screen.findByType<typeof BotTemplateCopyForm>(BotTemplateCopyForm).props;
        expect(copyProps.preview.release.content.pet?.name).toBe('Capy');
        await screen.unmount();
    });

    // REAL-USER-PASS F13: on a phone the template page had no way back.
    it('draws a phone Back on the template page', async () => {
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        home = await createPlainArtifactHomeFixture('https://template-recipient-phone.test', { currentAccount: true, serverFeatures: botFeatures,
            handleRequest: async path => path === '/v2/account/session-drafts/read' ? Response.json({ status: 'absent' }) : null });
        storage.setState({ isSessionDraftsReady: true });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'phone-template', ownerAccountId: 'artifact-account', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><BotTemplateRecipientScreen source={{ kind: 'artifact', serverId: home.home.id,
            artifactId: 'phone-template' }} serverId={home.home.id} /></InjectedAuthProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
        expect(screen.root.findAll(node => typeof node.type === 'string' && node.props.testID === 'bot-template:back').length).toBeGreaterThan(0);
        await screen.unmount();
    });
});
import '@/sync/syncEngine';
import './BotTemplateCopyForm';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
await prepareSessionDraftPersistenceStorage();
