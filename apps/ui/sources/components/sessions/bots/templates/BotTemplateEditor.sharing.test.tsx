import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen } from '@/dev/testkit';
import type { ArtifactHeader } from '@/sync/domains/artifacts/artifactTypes';
import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { projectBotTemplateArtifactHeaderV1, projectBotTemplateReleaseV1, type BotTemplateDraftV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { BotTemplateEditor } from './BotTemplateEditor';
import { ReviewedDocumentShareSheet } from '@/components/sharing/documents/ReviewedDocumentShareSheet';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { refreshStoredCredentialsForServer } from '@/auth/storage/refreshStoredCredentials';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests, createRenewableSignIn } from '@/dev/testkit/fixtures/accountToken';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { t } from '@/text';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { seedSkillsIntoBoundary } from '@/dev/testkit/harness/skillsSurfaceHarness';
import { createPromptRegistrySkillFixture } from '@/dev/testkit/harness/promptMachineTransferBoundary';
import { createUiRegistryHttpV1 } from '@/registries/registryHttpV1';
import { BUILT_IN_REGISTRY_SOURCES_V1, checkRegistryUpstreamV1, HAPPIER_PICKS_SOURCE_ID } from '@happier-dev/protocol/registries';
import { MarketplaceIndexSourceSnapshotV1Schema } from '@happier-dev/protocol/marketplace';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildRoleArtifactHeaderV1, RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; });

describe('reviewing a newer Bot template draft', () => {
    it.each(['description and instructions', 'setup and name', 'overlapping edits'] as const)(
        'recovers %s through the editor', async scenario => {
            const draftId = '20fe6b6d-2a3e-4fdb-ae3d-00c0e7cd664d';
            const serverUrl = 'https://template-draft-review.test';
            let source: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
            const sourceReads = createSessionReadBatchFetchBoundary(async input =>
                new URL(String(input)).pathname === '/v2/sessions/source' && source ? Response.json(source) : null);
            home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
                serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } }),
                handleRequest: (path, init) => sourceReads(serverUrl + path, init),
            });
            const serverId = home.home.id;
            source = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'source',
                metadata: { path: '/garden', host: 'author', work: { templateDraftRef: { serverId, artifactId: draftId } } } }));
            const draft: BotTemplateDraftV1 = { v: 1, state: 'draft', sourceSessionRef: { serverId, sessionId: 'source' },
                releaseArtifactId: 'f77c79f3-beb6-4e4b-8e89-5f3957a48589',
                content: { v: 1, identity: { name: 'Garden', description: 'Plant care' }, firstTask: 'Check the beds',
                    startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset',
                        name: 'Garden', createdAt: 1, updatedAt: 1 }),
                    role: RoleArtifactV1Schema.parse({ name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'),
                        runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }), skills: [] },
                    memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
                candidates: { skills: [], memoryRules: [] } };
            const seed = (body: BotTemplateDraftV1, version: number) => home!.boundary.replaceStoredRow(createPlainArtifactHttpFixture({
                id: draftId, title: body.content.identity.name, isDecrypted: true, header: projectBotTemplateArtifactHeaderV1(body),
                body: JSON.stringify(body), access: 'owner', publicAudience: 'none',
                headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version,
            }, 'artifact-account'));
            seed(draft, 1);
            const { ModalProvider } = await import('@/modal');
            const screen = await renderScreen(<ModalProvider><BotTemplateEditor artifactId={draftId} serverId={serverId} /></ModalProvider>);
            const confirm = vi.mocked(Modal.confirm);
            const readSaved = () => JSON.parse(home!.boundary.readPlainBody(draftId)!);
            const content = draft.content;
            const other = structuredClone(draft);
            const needs = [{ key: 'calendar', name: 'Garden calendar', requirement: 'required' as const,
                purpose: 'Track planting dates', skipConsequence: '', serviceId: 'calendar' }];
            const overlap = scenario === 'overlapping edits';
            const setup = scenario === 'setup and name';
            if (setup) other.content.needs.connectedAccounts = needs;
            else other.content.identity.description = 'Seasonal plant care';
            if (overlap) other.content.firstTask = 'Check the greenhouse';
            const testId = setup ? 'bot-template-name' : overlap ? 'bot-template-description' : 'bot-template-instructions';
            const local = setup ? 'Kitchen garden' : overlap ? 'Care for herbs' : 'Grow basil';
            const field = (id: string) => screen.find(node => node.props.testID === id && typeof node.props.onBlur === 'function');
            const edit = async (id: string, value: string) => {
                await act(async () => { field(id).props.onFocus(); });
                await act(async () => { screen.changeTextByTestId(id, value); });
            };
            const blur = async (id: string) => { await act(async () => { field(id).props.onBlur(); }); };
            const conflict = 'bot-template-conflict.action';
            const review = async () => {
                let decide!: (accepted: boolean) => void;
                confirm.mockImplementationOnce(() => new Promise(resolve => { decide = resolve; }));
                await screen.pressByTestIdAsync(conflict);
                await waitForHomeGovernance(() => expect(decide).toBeDefined());
                return decide;
            };
            try {
                await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-editor')).not.toBeNull());
                if (testId === 'bot-template-instructions') await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
                await edit(testId, local);
                seed(other, 2);
                await blur(testId);
                await waitForHomeGovernance(() => expect(screen.findByTestId(conflict)).not.toBeNull());
                if (overlap) {
                    const cancel = await review();
                    await act(async () => { cancel(false); });
                    expect(screen.findByTestId(conflict)).not.toBeNull();
                    expect(field(testId).props.value).toBe(local);
                    expect(readSaved()).toEqual(other);
                }
                const accept = await review();
                const message = confirm.mock.calls.at(-1)?.[1];
                expect(message).toContain(t(setup ? 'botTemplateRecipient.needs' : 'botTemplates.description'));
                if (overlap) {
                    expect(message).toContain(t('botTemplates.firstTask'));
                    expect(screen.findByTestId(conflict)).not.toBeNull();
                    expect(readSaved()).toEqual(other);
                    await edit('bot-template-firstTask', 'Check the basil');
                }
                await act(async () => { accept(true); });
                await blur(overlap ? 'bot-template-firstTask' : testId);
                const expected = { ...other.content,
                    identity: setup ? { ...content.identity, name: local }
                        : overlap ? { ...content.identity, description: local } : other.content.identity,
                    firstTask: overlap ? 'Check the basil' : other.content.firstTask,
                    startsAs: scenario === 'description and instructions' ? { ...content.startsAs, role: {
                        ...content.startsAs.role, instructions: roleInstructionsFromTextV1(local),
                    } } : other.content.startsAs,
                };
                await waitForHomeGovernance(() => expect(readSaved().content).toEqual(expected));
            } finally {
                confirm.mockClear();
                await screen.unmount();
            }
        },
    );
});

describe('reviewed template release from the editor', () => {
    it('shares with the selected Account after the author renews their sign-in', async () => {
        const draftId = 'ed10c191-207e-4076-99e9-8db2f392ae50';
        const releaseId = 'f77c79f3-beb6-4e4b-8e89-5f3957a48589';
        const account = { id: 'recipient', firstName: 'Ana', lastName: null, username: 'ana', avatar: null,
            bio: null, status: 'none', publicKey: null };
        const second = { ...account, id: 'later-recipient', firstName: 'Bo', username: 'bo' };
        const serverUrl = 'https://reviewed-template-share.test';
        const signInId = 'template-share-sign-in';
        const credentials = createRenewableSignIn('artifact-account', signInId);
        const renewed = {
            ...credentials,
            token: createAccountTokenForTests('artifact-account', {
                currentAccount: true, signInId, expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 1,
            }),
        };
        home = await createPlainArtifactHomeFixture(serverUrl, { credentials,
            serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } }),
            handleRequest: async path => {
                if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) return Response.json(renewed);
                if (path.startsWith('/v1/user/search?')) return Response.json({ users: [account, second], nextCursor: null });
                const recipient = [account, second].find(candidate => path === `/v1/user/${candidate.id}`);
                return recipient ? Response.json({ user: { ...recipient,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } }) : null;
            } });
        const draft = { v: 1 as const, state: 'draft' as const, sourceSessionRef: { serverId: home.home.id, sessionId: 'source' },
            releaseArtifactId: releaseId, content: { v: 1 as const, identity: { name: 'Garden', description: 'Plant care' },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                needs: { software: [], connectedAccounts: [], mcpServers: [] } }, candidates: { skills: [], memoryRules: [] } };
        home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: draftId, title: 'Garden', isDecrypted: true,
            header: projectBotTemplateArtifactHeaderV1(draft), body: JSON.stringify(draft), access: 'owner', publicAudience: 'none',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
        const { ModalProvider } = await import('@/modal');
        const screen = await renderScreen(<ModalProvider><BotTemplateEditor artifactId={draftId} serverId={home.home.id} /></ModalProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-release')).not.toBeNull());
        const notes = screen.find(node => node.props.accessibilityLabel === t('botTemplates.notes')
            && typeof node.props.onChangeText === 'function');
        await act(async () => notes.props.onChangeText('First public edition'));
        await screen.pressByTestIdAsync('bot-template-release');
        const sheet = screen.tree.root.findByType(ReviewedDocumentShareSheet);
        const buttonType = Reflect.get(RoundButton, 'type') ?? RoundButton;
        const primaryActions = sheet.findAll(button => button.type === buttonType
            && button.props.display !== 'inverted');
        expect(primaryActions.map(button => button.props.testID)).toEqual(['document-share-submit']);
        const chrome = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].chrome;
        expect(chrome?.kind === 'card' ? chrome.subtitle : undefined).toContain(t('botTemplates.templateSection'));
        expect(screen.getTextContent()).toContain(t('botTemplates.templateSectionDescription', { name: 'Garden' }));
        const search = await vi.waitFor(() => screen.find(node => node.props.testID === 'document-share-search'
            && typeof node.props.onFocus === 'function'));
        await act(async () => { search.props.onFocus(); });
        await vi.waitFor(() => expect(screen.findByTestId('document-share-candidate-account:recipient')).not.toBeNull());
        await screen.pressByTestIdAsync('document-share-candidate-account:recipient');
        expect(sheet.find(button => button.type === buttonType && button.props.testID === 'document-share-submit').props.disabled).toBe(false);
        const serverId = home.home.id;
        await act(async () => {
            const result = await refreshStoredCredentialsForServer({ serverUrl, serverId, credentials, force: true });
            expect(result?.token === renewed.token).toBe(true);
        });
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('bot-template-release')).not.toBeNull();
            expect(sheet.find(button => button.type === buttonType && button.props.testID === 'document-share-submit').props.disabled).toBe(false);
        });
        expect(home.boundary.readPlainBody(releaseId)).toBeNull();
        await screen.pressByTestIdAsync('document-share-submit');
        await vi.waitFor(() => expect(home!.boundary.readPlainBody(releaseId), JSON.stringify({
            banner: screen.findByTestId('document-share-error')?.props.title,
            text: screen.getTextContent().slice(-700), requests: home!.requests.map(row => ({ method: row.method, path: row.path })),
        })).not.toBeNull());
        expect(home.boundary.readGrants(releaseId)).toMatchObject([{ principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view' }]);
        expect(home.requests.filter(request => request.path === '/v1/artifacts' && request.method === 'POST')).toHaveLength(1);
        expect(home.requests.filter(request => request.path.includes('artifact-signed-in-links'))).toEqual([]);
        // Shared, the footer ends the sheet (lab give-share: Done), rather than a disabled "Shared" button.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('common.done')));
        expect(screen.findByTestId('document-share-submit')).toBeNull();
        await screen.pressByTestIdAsync('document-share-done');
        await vi.waitFor(() => expect(screen.tree.root.findAllByType(ReviewedDocumentShareSheet)).toHaveLength(0));
        expect(home.requests.filter(request => request.path === '/v1/artifacts' && request.method === 'POST')).toHaveLength(1);
        const originalRelease = home.boundary.readPlainBody(releaseId);
        await screen.unmount();

        const reopened = await renderScreen(<ModalProvider><BotTemplateEditor artifactId={draftId} serverId={home.home.id} /></ModalProvider>);
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(t('botTemplates.sharedSavedAsYouEdit', { version: '1.0.0' })));
        await act(async () => { reopened.changeTextByTestId('bot-template-name', 'Garden draft'); });
        await reopened.pressByTestIdAsync('bot-template-release');
        expect(reopened.getTextContent()).toContain(
            `${t('botTemplates.sharedSavedAsYouEdit', { version: '1.0.0' })} ${t('botTemplates.templateSectionDescription', { name: 'Garden' })}`);
        const reopenedSearch = await vi.waitFor(() => reopened.find(node => node.props.testID === 'document-share-search'
            && typeof node.props.onFocus === 'function'));
        await act(async () => { reopenedSearch.props.onFocus(); });
        const candidate = 'document-share-candidate-account:later-recipient';
        await vi.waitFor(() => expect(reopened.findByTestId(candidate)).not.toBeNull());
        await reopened.pressByTestIdAsync(candidate);
        if (reopened.findByTestId('document-share-submit')) await reopened.pressByTestIdAsync('document-share-submit');

        await vi.waitFor(() => expect(home!.boundary.readGrants(releaseId)).toEqual(expect.arrayContaining([
            expect.objectContaining({ principal: { kind: 'account', accountId: second.id }, accessLevel: 'view' }),
        ])));
        expect(home.boundary.readPlainBody(releaseId)).toBe(originalRelease);
        await reopened.unmount();
    });
    it('opens a cold editor at the version already published on the Home', async () => {
        home = await createPlainArtifactHomeFixture('https://cold-template-editor.test', { currentAccount: true,
            serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } }) });
        const draftId = 'c3875135-317a-4bdd-910a-27aed742377a';
        const releaseId = '983a05f5-2d13-49a9-9bd0-64c9c6edcdbd';
        const draft = { v: 1 as const, state: 'draft' as const, sourceSessionRef: { serverId: home.home.id, sessionId: 'source' },
            releaseArtifactId: releaseId, content: { v: 1 as const, identity: { name: 'Garden draft', description: 'Plant care' },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
                    role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
                        workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } }, candidates: { skills: [], memoryRules: [] } };
        const released = { v: 1 as const, state: 'released' as const,
            release: projectBotTemplateReleaseV1(draft, { version: '1.1.0', releasedAtMs: 1, changelog: 'Second edition' }) };
        for (const [id, artifact] of [[draftId, draft], [releaseId, released]] as const) {
            home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id, title: 'Garden draft', isDecrypted: true,
                header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact), access: 'owner', publicAudience: 'none',
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
        }
        const { ModalProvider } = await import('@/modal');
        const screen = await renderScreen(<ModalProvider><BotTemplateEditor artifactId={draftId} serverId={home.home.id} /></ModalProvider>);
        const sharingStatus = t('botTemplates.sharedSavedAsYouEdit', { version: '1.1.0' });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(sharingStatus));
        expect(screen.findByTestId('bot-template-version')?.props.value).toBe('1.1.0');
        await screen.pressByTestIdAsync('bot-template-release');
        expect(screen.getTextContent()).toContain(`${sharingStatus} ${t('botTemplates.templateSectionDescription', { name: 'Garden draft' })}`);
        await screen.pressByTestIdAsync('document-share-done');
        await screen.unmount();

        // A newer version goes to the people who have the template, at the access they have.
        home.boundary.seedAccountGrant(releaseId, 'reader', 'view');
        home.boundary.seedAccountGrant(releaseId, 'helper', 'edit');
        const grants = home.boundary.readGrants(releaseId);
        const editor = await renderScreen(<ModalProvider><BotTemplateEditor artifactId={draftId} serverId={home.home.id} /></ModalProvider>);
        await vi.waitFor(() => expect(editor.getTextContent()).toContain(sharingStatus));
        await act(async () => { editor.changeTextByTestId('bot-template-version', '1.2.0'); });
        await editor.pressByTestIdAsync('bot-template-release');
        const sheet = editor.tree.root.findByType(ReviewedDocumentShareSheet);
        const rows = (id: string) => sheet.findAll(node => node.props.testID === `document-share-grant-account:${id}`);
        await vi.waitFor(() => expect(rows('reader')).not.toHaveLength(0));
        expect(rows('helper')).not.toHaveLength(0);
        await editor.pressByTestIdAsync('document-share-submit');
        await vi.waitFor(() => expect(JSON.parse(home!.boundary.readPlainBody(releaseId)!).release.version).toBe('1.2.0'));
        await vi.waitFor(() => expect(editor.findByTestId('document-share-submit')).toBeNull());
        expect(home.boundary.readGrants(releaseId)).toEqual(grants);
        await editor.unmount();
    });
});

describe('the Role carried by a Bot template', () => {
    it('can choose another Role and compare previously edited instructions after reopening the Bot template draft', async () => {
        const draftId = 'c01b2650-9e97-4a75-91ac-33f699e6ea60';
        const releaseId = '814622b7-2c00-4f90-bd7f-4efb76dc2ed5';
        const pickedId = 'f7d7172a-b10c-4bfd-8927-b5d251c6fa0e';
        const serverUrl = 'https://bot-template-role-authoring.test';
        const homeServerIdentityId = 'srv_bot_template_role_authoring';
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ descriptor: { serverUrl, homeServerIdentityId, displayName: 'Role authoring' },
            source: 'manual', suggestedName: 'Role authoring' });
        const features = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } } });
        const catalog = createPromptLibraryCatalogBoundary();
        let source: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
        const sourceReads = createSessionReadBatchFetchBoundary(async input =>
            new URL(String(input)).pathname === '/v2/sessions/source' && source ? Response.json(source) : null);
        home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true, serverFeatures: features,
            handleRequest: async (path, init) => {
                if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {} } });
                const url = new URL(path, serverUrl);
                return await catalog.handle(url.pathname, init) ?? await sourceReads(`${serverUrl}${path}`, init);
            },
        });
        await home.hydrateAccountSettings();
        const serverId = home.home.id;
        source = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'source',
            metadata: { path: '/garden', host: 'author', work: { templateDraftRef: { serverId, artifactId: draftId } } } }));
        const previousRole = RoleArtifactV1Schema.parse({ name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'),
            runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true });
        const picked = RoleArtifactV1Schema.parse({ ...previousRole, name: 'Release notes',
            instructions: roleInstructionsFromTextV1('Check the tag.\nDescribe what shipped.') });
        const changedText = 'Use the latest tag.\nDescribe what shipped.';
        const previouslyEdited = { ...picked, instructions: roleInstructionsFromTextV1(changedText) };
        const draft = { v: 1 as const, state: 'draft' as const, sourceSessionRef: { serverId, sessionId: 'source' },
            releaseArtifactId: releaseId, content: { v: 1 as const, identity: { name: 'Garden', description: 'Plant care' },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
                    role: previousRole, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
            candidates: { skills: [], memoryRules: [] } };
        const seedRow = (id: string, title: string, header: Record<string, unknown>, body: unknown) =>
            home!.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id, title, isDecrypted: true,
                header: { ...header, title }, body: JSON.stringify(body), access: 'owner', publicAudience: 'none',
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
        seedRow(draftId, 'Garden', projectBotTemplateArtifactHeaderV1(draft), draft);
        seedRow(pickedId, picked.name, buildRoleArtifactHeaderV1(picked), picked);
        const { ModalProvider } = await import('@/modal');
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        const authoring = <InjectedAuthProvider credentials={credentials}><ModalProvider>
            <AppPaneProvider><BotTemplateEditor artifactId={draftId} serverId={serverId} /></AppPaneProvider>
        </ModalProvider></InjectedAuthProvider>;
        const screen = await renderScreen(authoring);
        let closed = false;
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-role'), 'the addressed Bot draft exposes its Role picker').not.toBeNull());
            await screen.pressByTestIdAsync('bot-template-role');
            const pick = `roles-rail-option:${pickedId}`;
            await waitForHomeGovernance(() => expect(screen.findByTestId(pick),
                `the open Roles rail offers the Role seeded on this Home. Render: ${screen.getTextContent().slice(0, 700)}`).not.toBeNull());
            vi.mocked(Modal.alert).mockClear();
            await screen.pressByTestIdAsync(pick);
            expect(Modal.alert, 'the current Home admits reading the picked Role and saving the addressed draft').not.toHaveBeenCalled();
            const expectSavedRole = (role: typeof picked) => expect(JSON.parse(home!.boundary.readPlainBody(draftId)!),
                'the acknowledged Home draft contains the chosen Role and the current instructions').toMatchObject({
                candidates: { roleSourceId: pickedId }, content: { startsAs: { role } },
            });
            await waitForHomeGovernance(() => expectSavedRole(picked));
            await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
            expect(screen.findByTestId('bot-template-instructions')?.props.value).toBe('Check the tag.\nDescribe what shipped.');
            const editor = screen.find(node => node.props.testID === 'bot-template-instructions'
                && typeof node.props.onFocus === 'function' && typeof node.props.onBlur === 'function');
            await act(async () => { editor.props.onFocus(); });
            await act(async () => { screen.changeTextByTestId('bot-template-instructions', changedText); });
            await act(async () => { editor.props.onBlur(); });
            await waitForHomeGovernance(() => expectSavedRole(previouslyEdited));

            await screen.unmount();
            closed = true;
            const reopened = await renderScreen(authoring);
            try {
                await waitForHomeGovernance(() => expect(reopened.getTextContent()).toContain(picked.name));
                await waitForHomeGovernance(() => expect(reopened.getTextContent(),
                    'the closed Instructions row compares the acknowledged draft with the original Role').toContain('2 lines differ from yours'));
                await reopened.pressByTestIdAsync('bot-template-instructions-disclosure');
                expect(reopened.findByTestId('bot-template-instructions')?.props.value).toBe(changedText);
            } finally {
                await reopened.unmount();
            }
            expect(JSON.parse(home.boundary.readPlainBody(pickedId)!)).toEqual(picked);
            expect(home.boundary.readPlainBody(releaseId)).toBeNull();
        } finally {
            if (!closed) await screen.unmount();
        }
    });
});

it('offers Leave out for a Skill the Store withdrew and keeps the installed Skill untouched', async () => {
    const draftId = 'c25f8d1d-c7f6-4d60-a120-67660f6807b9';
    const releaseId = '6a0655f9-2ba4-4e16-b7c7-e640645e873d';
    const skillId = '73956ced-ecd9-423a-b154-2b593c896530';
    const localId = '57f59910-a477-4955-af3a-6432a1c94ac5';
    const serverUrl = 'https://bot-template-withdrawn-skill.test';
    const homeServerIdentityId = 'srv_bot_template_withdrawn_skill';
    const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
    await adoptHomeProfile({ descriptor: { serverUrl, homeServerIdentityId, displayName: 'Skill authoring' },
        source: 'manual', suggestedName: 'Skill authoring' });
    const catalog = createPromptLibraryCatalogBoundary();
    let sourceSession: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
    const sessionReads = createSessionReadBatchFetchBoundary(async input =>
        new URL(String(input)).pathname === '/v2/sessions/source' && sourceSession ? Response.json(sourceSession) : null);
    home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
        serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } } }),
        handleRequest: async (path, init) => {
            if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {} } });
            return await catalog.handle(new URL(path, serverUrl).pathname, init) ?? await sessionReads(`${serverUrl}${path}`, init);
        },
    });
    await home.hydrateAccountSettings();
    const serverId = home.home.id;
    sourceSession = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'source',
        metadata: { path: '/release', host: 'author', work: { templateDraftRef: { serverId, artifactId: draftId } } } }));
    const markdown = '---\nname: release-guide\ndescription: Help with releases\n---\nReview the release notes.';
    const curated = BUILT_IN_REGISTRY_SOURCES_V1.find(source => source.id === HAPPIER_PICKS_SOURCE_ID);
    if (!curated || !('url' in curated) || typeof curated.url !== 'string') throw new Error('Expected the curated Skill source');
    const fixture = createPromptRegistrySkillFixture({ sourceId: curated.id, itemId: 'release-guide', title: 'Release guide',
        files: [{ path: 'SKILL.md', content: markdown }] });
    if (fixture.item.payload.kind !== 'skill') throw new Error('Expected the Skill fixture');
    const registry = { sourceId: curated.id, sourceUrl: curated.url, format: curated.format, itemId: 'release-guide',
        importedAt: 1, ref: fixture.item.payload.skill.ref };
    const listing = MarketplaceIndexSourceSnapshotV1Schema.parse({ source: { id: curated.id, title: curated.title,
        kind: 'curated', sourceUrl: curated.url }, freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], diagnostics: [], picks: [] });
    const http = createUiRegistryHttpV1(async request => {
        expect(String(request)).toBe(curated.url);
        return Response.json(listing);
    });
    const upstream = (await checkRegistryUpstreamV1({ http }, { sources: [curated],
        items: [{ key: skillId, provenance: registry }] })).get(skillId);
    expect(upstream).toEqual({ state: 'removed_from_source' });
    await seedSkillsIntoBoundary(home.boundary, [
        { id: skillId, text: markdown, header: { skillLock: { provenance: { kind: 'registry', registry }, updatePolicy: 'manual', upstream } } },
        { id: localId, text: markdown.replaceAll('release-guide', 'local-guide') },
    ]);
    const entry = { path: 'SKILL.md', contentKind: 'utf8' as const, contentBase64: encodeBase64(new TextEncoder().encode(markdown)) };
    const candidates = { memoryRules: [], skills: [
        { key: 'release-guide', title: 'Release guide', bundleSchemaId: 'skills.skill_md_v1' as const, selection: 'as_is' as const,
            entries: [entry], sourceSkillId: skillId },
        { key: 'local-guide', title: 'Local guide', bundleSchemaId: 'skills.skill_md_v1' as const, selection: 'as_is' as const,
            entries: [entry], sourceSkillId: localId },
    ] };
    const draft = { v: 1 as const, state: 'draft' as const, sourceSessionRef: { serverId, sessionId: 'source' }, releaseArtifactId: releaseId,
        content: { v: 1 as const, identity: { name: 'Release Bot', description: '' },
            startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Release Bot', createdAt: 1, updatedAt: 1 }),
                role: RoleArtifactV1Schema.parse({ name: 'Release Bot', instructions: [], runsAs: { kind: 'session' },
                    workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }), skills: [] }, memoryRules: [],
            needs: { software: [], connectedAccounts: [], mcpServers: [] } }, candidates };
    home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: draftId, title: 'Release Bot', isDecrypted: true,
        header: projectBotTemplateArtifactHeaderV1(draft), body: JSON.stringify(draft), access: 'owner', publicAudience: 'none',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
    const initialSkill = home.boundary.readPlainBody(skillId);
    expect(initialSkill).not.toBeNull();
    const { ModalProvider } = await import('@/modal');
    const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><ModalProvider>
        <AppPaneProvider><BotTemplateEditor artifactId={draftId} serverId={serverId} /></AppPaneProvider>
    </ModalProvider></InjectedAuthProvider>);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-tools'), 'the addressed draft mounts').not.toBeNull());
        const leaveOut = 'bot-template-skill:release-guide:leave-out';
        await waitForHomeGovernance(() => expect(screen.findByTestId(leaveOut),
            'the closed Tools row offers Leave out for the installed Skill with a confirmed Store withdrawal').not.toBeNull());
        expect(screen.findByTestId('bot-template-skill:local-guide:leave-out')).toBeNull();
        expect(JSON.parse(home.boundary.readPlainBody(draftId)!).candidates.skills).toEqual(candidates.skills);
        await screen.pressByTestIdAsync(leaveOut);
        await waitForHomeGovernance(() => expect(JSON.parse(home!.boundary.readPlainBody(draftId)!).candidates.skills).toMatchObject([
            { key: 'release-guide', selection: 'private', entries: [entry] }, { key: 'local-guide', selection: 'as_is' },
        ]));
        expect(home.boundary.readPlainBody(skillId)).toBe(initialSkill);
        expect(home.boundary.readPlainBody(releaseId)).toBeNull();
    } finally { await screen.unmount(); }
});

it.each(['cancel', 'embed', 'portable'] as const)('copies a Bot through its existing destination sheet (%s)', async mode => {
    const draftId = 'c3875135-317a-4bdd-910a-27aed742377a';
    const documentId = '983a05f5-2d13-49a9-9bd0-64c9c6edcdbd';
    const skillId = 'b7948a21-0226-4730-9fc9-caf6d0f51c07';
    const serverUrl = 'https://bot-template-portable-copy.test';
    let bot: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
    const sessions = createSessionReadBatchFetchBoundary(async input =>
        new URL(String(input)).pathname === '/v2/sessions/target-bot' && bot ? Response.json(bot) : null);
    home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
        serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } }),
        handleRequest: (path, init) => sessions(serverUrl + path, init),
    });
    const serverId = home.home.id;
    const target = createSessionFixture({ id: 'target-bot', serverId,
        metadata: { path: '/garden', host: 'author', bot: { kind: 'bot' } } });
    bot = createPlainSessionByIdResponseFixture(target);
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applySessions([target]);
    storage.setState({ isDataReady: true });
    const previousSkill = '---\nname: original\ndescription: Private\n---\nOld notes.';
    const currentSkill = '---\nname: replacement\ndescription: Current\n---\nRead the new guide.';
    const draft: BotTemplateDraftV1 = { v: 1, state: 'draft', sourceSessionRef: { serverId, sessionId: 'original-bot' },
        releaseArtifactId: 'f77c79f3-beb6-4e4b-8e89-5f3957a48589',
        content: { v: 1, identity: { name: 'Garden', description: '' },
            startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden',
                    createdAt: 1, updatedAt: 1, ...(mode === 'portable' ? {} : { approvalProfileId: 'personal-approval' }) }),
                role: RoleArtifactV1Schema.parse({ name: 'Garden', instructions: [...roleInstructionsFromTextV1('Grow herbs'),
                    ...(mode === 'portable' ? [] : [{ kind: 'reference', id: 'guide', scope: 'user_prompt',
                        ref: { kind: 'doc', artifactId: documentId }, enabled: true }])],
                    runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }), skills: [] },
            memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
        candidates: mode === 'portable' ? { skills: [], memoryRules: [] } : {
            skills: [{ key: 'original', title: 'Private garden Skill', bundleSchemaId: 'skills.skill_md_v1', selection: 'private',
                entries: [{ path: 'SKILL.md', contentKind: 'utf8', contentBase64: encodeBase64(new TextEncoder().encode(previousSkill)) }] }],
            memoryRules: [{ key: 'house', text: 'Private address', selected: false, personal: true }],
        },
    };
    const seed = (id: string, header: ArtifactHeader, body: unknown) =>
        home!.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id, title: String(header.title), isDecrypted: true,
            header, body: JSON.stringify(body), access: 'owner', publicAudience: 'none',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
    seed(draftId, projectBotTemplateArtifactHeaderV1(draft), draft);
    seed(documentId, { v: 1, kind: 'prompt_doc.v2', title: 'Seasonal instructions' },
        { v: 1, markdown: 'Sow basil this week.', createdAtMs: 1, updatedAtMs: 1 });
    await seedSkillsIntoBoundary(home.boundary, [{ id: skillId, text: currentSkill }]);
    const before = home.boundary.list();
    const { ModalProvider } = await import('@/modal');
    const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><ModalProvider>
        <BotTemplateEditor artifactId={draftId} serverId={serverId} />
    </ModalProvider></InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('bot-template-editor:more')).not.toBeNull());
        await screen.pressByTestIdAsync('bot-template-editor:more');
        await screen.pressByTestIdAsync('bot-template-editor:copy-to');
        const targetRow = 'bot-template-source-option-target-bot';
        await vi.waitFor(() => expect(screen.findByTestId(targetRow)).not.toBeNull());
        await screen.pressByTestIdAsync(targetRow);
        const destination = 'artifact-copy-destination';
        await vi.waitFor(() => expect(screen.findByTestId(`${destination}:yours`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${destination}:yours`);
        let copy: Promise<void> | undefined;
        await act(async () => { copy = screen.pressByTestIdAsync(`${destination}.copy`); });
        const reviewId = 'team-artifact-reference-review';
        if (mode !== 'portable') {
            await vi.waitFor(() => expect(screen.findByTestId(`${reviewId}.continue`)).not.toBeNull());
            expect(home.boundary.list()).toEqual(before);
            const text = screen.getTextContent();
            for (const name of ['Seasonal instructions', 'Private garden Skill', 'Private address', t('workflows.editor.approvalProfile')]) {
                expect(text).toContain(name);
            }
            if (mode === 'cancel') {
                await screen.pressByTestIdAsync(`${reviewId}.cancel`);
                await copy;
                expect(home.boundary.list()).toEqual(before);
                return;
            }
            for (const [name, id] of [['Seasonal instructions', documentId], ['Private garden Skill', skillId]]) {
                const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
                const field = screen.findAllByType(ValueFieldSelect).find(node => node.props.label.includes(name));
                expect(field?.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: `replace:${id}` })]));
                await act(async () => { field!.props.onSelect(`replace:${id}`); });
            }
            await screen.pressByTestIdAsync(`${reviewId}.continue`);
        }
        await copy;
        const savedId = await vi.waitFor(() => {
            const row = home!.boundary.list().find(row => !before.some(original => original.id === row.id));
            expect(row).toBeTruthy();
            return row!.id;
        });
        expect(vi.mocked(Modal.show).mock.calls.filter(([modal]) => modal.chrome?.testID === reviewId))
            .toHaveLength(mode === 'portable' ? 0 : 1);
        const saved: BotTemplateDraftV1 = JSON.parse(home.boundary.readPlainBody(savedId)!);
        expect(saved.sourceSessionRef.sessionId).toBe('target-bot');
        expect(saved.content.startsAs.preset.approvalProfileId).toBeUndefined();
        expect(saved.candidates).toEqual({ skills: [], memoryRules: [] });
        expect(saved.content.startsAs.role.instructions.map(entry => entry.kind === 'inline' ? entry.text : entry.ref))
            .toEqual(mode === 'portable' ? ['Grow herbs'] : ['Grow herbs', 'Sow basil this week.']);
        expect(saved.content.startsAs.skills.map(skill => skill.entries[0]?.contentBase64)).toEqual(mode === 'portable' ? []
            : [encodeBase64(new TextEncoder().encode(currentSkill))]);
        expect(projectBotTemplateReleaseV1(saved, { version: '1.0.0', releasedAtMs: 2, changelog: '' }).content).toEqual(saved.content);
    } finally { await screen.unmount(); }
});
