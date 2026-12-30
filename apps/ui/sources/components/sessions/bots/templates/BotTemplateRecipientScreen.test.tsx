import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import * as ReactNative from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { BotTemplateReleaseV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { Modal } from '@/modal';
import type { ConnectSheetContentProps } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { BotTemplateRecipientScreen } from './BotTemplateRecipientScreen';
import { BotTemplatePreview, type BotTemplateGiveSetup } from './BotTemplatePreview';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { storage } from '@/sync/domains/state/storageStore';
import { act } from 'react-test-renderer';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { encodeBase64 } from '@/encryption/base64';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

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
afterEach(async () => {
    standardCleanup();
    await home?.dispose(); home = undefined;
});

const botFeatures = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } });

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

    it('gives the sole usable account in the window and merges setup into the same draft on reopen', async () => {
        const hydratedMachine = createMachineFixture({ id: 'garden-machine', activeAt: Date.now() });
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
        const account = (accountId: string, displayName: string, status: 'connected' | 'needs_reauth') => ({
            ref: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId },
            revisionSemantics: 'revisioned' as const, credentialRevision: `csr_${accountId.padEnd(22, '0')}`,
            status, kind: 'token' as const, authenticationModeId: 'fine-grained-pat', configurationReady: true,
            configurationRevision: null, displayName, scopes: [],
        });
        const publishAccounts = (...connected: ReturnType<typeof account>[]) => {
            storage.getState().applyProfile({ ...storage.getState().profile, id: 'artifact-account', connectedAccountsV4: [
                account('signed-out', 'Signed Out', 'needs_reauth'), ...connected,
            ] });
        };
        const work = account('garden-work', 'Garden Work', 'connected');
        const personal = account('garden-home', 'Garden Home', 'connected');
        publishAccounts(work);
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true, engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }, skills: [] },

                firstTask: 'Tell me what to plant this week.', memoryRules: [], needs: {
                    software: [{ key: 'git', name: 'Git', recipe: { pluginId: 'com.example.tools', recipeId: 'git', revision: '1' },
                        requirement: 'required', purpose: 'Read the garden log', skipConsequence: 'No history' }],
                    connectedAccounts: [{ key: 'issues', name: 'Issues', serviceId: 'github', requirement: 'required',
                        purpose: 'Read garden issues', skipConsequence: 'Cannot read issues' }],
                    mcpServers: [{ key: 'search', name: 'Search', requirement: 'optional', purpose: 'Search the index',
                        skipConsequence: 'Search unavailable', definition: { name: 'search', transport: 'stdio',
                            stdio: { command: { kind: 'literal', value: 'search-mcp' }, args: [] }, env: {}, inputs: [] } }],
                } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'reopen-template', ownerAccountId: 'artifact-account', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        const scope = { serverId: home.home.id, accountId: 'artifact-account' };
        const { listNewSessionDraftProjections } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const before = new Set(listNewSessionDraftProjections(scope).map(draft => draft.draftId));
        const createdDrafts = () => listNewSessionDraftProjections(scope).filter(draft => !before.has(draft.draftId));
        const onDraftOpened = vi.fn();
        const tree = (mount: number) => <InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><BotTemplateRecipientScreen key={mount}
                source={{ kind: 'artifact', serverId: home!.home.id, artifactId: 'reopen-template' }} serverId={home!.home.id} onDraftOpened={onDraftOpened} />
            </AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>;
        const screen = await renderScreen(tree(0));
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
        const needRow = (view: typeof screen, key: string) =>
            (view.root.findByType(BotTemplatePreview).props.setup as BotTemplateGiveSetup | undefined)?.needs.find(need => need.key === key);
        const accountRow = 'bot-template-need:connectedAccounts:issues';
        const mcpRow = 'bot-template-need:mcpServers:search';
        expect(needRow(screen, 'software:git')).toMatchObject({ state: 'unknown', canRepair: false });
        expect(needRow(screen, 'account:issues')).toMatchObject({ state: 'missing', alreadyConnected: true });
        await screen.pressByTestIdAsync(`${accountRow}:give`);
        expect(Modal.show).not.toHaveBeenCalled();
        expect(needRow(screen, 'account:issues')).toMatchObject({ state: 'ready', connectedAs: 'Garden Work' });
        await screen.pressByTestIdAsync(accountRow);
        expect(needRow(screen, 'account:issues')?.state).toBe('missing');
        await screen.pressByTestIdAsync(`${accountRow}:give`);
        await screen.pressByTestIdAsync(`${mcpRow}:give`);
        expect(needRow(screen, 'mcp:search')?.state).toBe('ready');
        expect(createdDrafts()).toHaveLength(0);
        await screen.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(onDraftOpened).toHaveBeenCalledOnce());
        expect(createdDrafts()).toHaveLength(1);
        const draftId = createdDrafts()[0]!.draftId;
        const opened = readNewSessionDraftFromRepository({ scope, draftId })!;
        expect(opened).toMatchObject({ sessionName: 'Garden', input: 'Tell me what to plant this week.',
            initialSessionFacts: { bot: { kind: 'bot' } },
            // The template's suggested Agent is the new Bot's starting choice (REAL-USER-PASS F5).
            agentTarget: { kind: 'agent', identity: { localId: 'codex' } },
            botTemplate: { source: { kind: 'artifact', artifactId: 'reopen-template' }, version: '1.0.0', revision: { headerVersion: 1, bodyVersion: 1 },
                setup: { accounts: [{ key: 'issues', selection: { action: 'connect', binding: { profileId: 'garden-work' } } }],
                    mcpServers: [{ key: 'search', selection: { action: 'bind', inputs: {} } }] } } });
        await act(async () => { writeNewSessionDraftToRepository({ scope, draftId, draft: { ...opened, sessionName: 'My herb keeper',
            input: 'Only the herbs.' } }); });
        await screen.unmount();
        publishAccounts(work, personal);
        const reopened = await renderScreen(tree(1));
        await vi.waitFor(() => expect(reopened.findByTestId('bot-template-make-own')).not.toBeNull());
        expect(needRow(reopened, 'account:issues')?.state).toBe('missing');
        await reopened.pressByTestIdAsync(`${accountRow}:give`);
        const sheet = vi.mocked(Modal.show).mock.lastCall?.[0]?.props as ConnectSheetContentProps | undefined;
        expect(sheet?.request).toMatchObject({ scope, service: personal.ref.service, intent: 'link' });
        await act(async () => sheet?.onResult({ kind: 'selected', account: personal.ref }));
        expect(needRow(reopened, 'account:issues')?.connectedAs).toBe('Garden Home');
        await reopened.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(onDraftOpened).toHaveBeenCalledTimes(2));
        expect(createdDrafts()).toHaveLength(1);
        expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ sessionName: 'My herb keeper', input: 'Only the herbs.',
            botTemplate: { version: '1.0.0',
                setup: { accounts: [{ key: 'issues', selection: { binding: { profileId: 'garden-home' } } }],
                    mcpServers: [{ key: 'search', selection: { action: 'bind' } }] } } });
        await reopened.unmount();
        const { captureNewSessionDraftLaunchCurrentness, clearCapturedNewSessionDraftAfterLaunch } = await import('@/components/sessions/new/modules/newSessionDraftLifecycle');
        await act(async () => {
            captureNewSessionDraftLaunchCurrentness({ scope, draftId, launchUserAttemptId: 'first-template-create' });
            await clearCapturedNewSessionDraftAfterLaunch({ scope, draftId, launchUserAttemptId: 'first-template-create' });
        });
        const again = await renderScreen(tree(2));
        await vi.waitFor(() => expect(again.findByTestId('bot-template-make-own')).not.toBeNull());
        await again.pressByTestIdAsync('bot-template-make-own');
        await vi.waitFor(() => expect(onDraftOpened).toHaveBeenCalledTimes(3));
        expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ sessionName: 'Garden', input: 'Tell me what to plant this week.' });
        await again.unmount();
    });
    it('shows the admitted release owner and sharing in the preview without creating a copy or reading inventories', async () => {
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
        expect(screen.findByTestId('bot-template-instructions-document')).toBeNull();
        await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
        const instructions = screen.findByTestId('bot-template-instructions-document');
        expect(instructions && screen.getTextContent(instructions)).toContain('Grow herbs');
        expect.soft(screen.getTextContent()).toContain('author=Maya Rowan');
        expect.soft(screen.getTextContent()).toContain('1.0.0');
        expect.soft(screen.getTextContent()).toContain('sharing=botTemplates.shared');
        expect(screen.findByTestId('bot-template-make-own')).not.toBeNull();
        expect(screen.findByTestId('bot-template-create')).toBeNull();
        expect(home.boundary.list()).toHaveLength(1);
        expect(home.requests.filter(request => request.method !== 'GET' && !request.path.endsWith('/read'))).toEqual([]);
        expect(home.requests.some(request => request.path.includes('/machines') || request.path.includes('/inventory')
            || request.path.includes('/profile') || request.path.includes('/users/'))).toBe(false);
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
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
await prepareSessionDraftPersistenceStorage();
