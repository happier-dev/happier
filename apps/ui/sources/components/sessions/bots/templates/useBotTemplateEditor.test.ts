import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectBotTemplateArtifactHeaderV1, type BotTemplateDraftV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { useBotTemplateEditor } from './useBotTemplateEditor';
import { publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { BOT_TEMPLATE_ACTION_IDS_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { t } from '@/text';
import { encodeBase64 } from '@/encryption/base64';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;
afterEach(async () => {
    standardCleanup();
    try { await home?.dispose(); }
    finally { home = undefined; browser?.restore(); browser = undefined; vi.restoreAllMocks(); }
});

describe('template pane and page Account buffer', () => {
    it('keeps dirty Publish saves under the invoking agent policy while UI Publish still saves and opens', async () => {
        push.mockClear();
        const serverUrl = 'https://template-publish-invocation.test';
        const serverIdentityId = 'srv_template_publish';
        const artifactId = '18cc7cc8-6742-415c-a628-c80fb4cd19ca';
        const draftActionId = BOT_TEMPLATE_ACTION_IDS_V1[0];
        const settings = { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            actions: { [draftActionId]: { disabledSurfaces: ['agent'] } },
            approvalWaivedSurfaces: { [draftActionId]: ['ui'] },
        }) };
        let sourceResponse: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
        const sourceReads = createSessionReadBatchFetchBoundary(async input =>
            new URL(String(input)).pathname === '/v2/sessions/source' && sourceResponse ? Response.json(sourceResponse) : null);
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ descriptor: { serverUrl, homeServerIdentityId: serverIdentityId, displayName: 'Publish' },
            source: 'manual', suggestedName: 'Publish' });
        const features = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId } } });
        home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true, serverFeatures: features,
            handleRequest: async (path, init) => path === '/v1/features/authenticated' ? Response.json(features)
                : path === '/v2/account/settings' ? Response.json({ version: 1, content: { t: 'plain', v: settings } })
                    : sourceReads(`${serverUrl}${path}`, init) });
        await home.hydrateAccountSettings();
        const serverId = home.home.id;
        // Written by an Agent on a computer that knows this Home by a name of its own.
        const storedServerId = 'env_other-computer';
        sourceResponse = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'source',
            metadata: { path: '/garden', host: 'author', work: { templateDraftRef: { serverId: storedServerId, artifactId } } } }));
        const draft: BotTemplateDraftV1 = { v: 1, state: 'draft', sourceSessionRef: { serverId: storedServerId, sessionId: 'source' },
            releaseArtifactId: '08798d24-e9f7-4d6d-855d-400acfcf0296',
            content: { v: 1, identity: { name: 'Garden', description: 'Plant care' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Original'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
            candidates: { memoryRules: [], skills: [] } };
        home.boundary.replaceStoredRow({ id: artifactId, ownerAccountId: 'artifact-account', access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(draft)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(draft) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const { BotTemplatePublishButton } = await import('./BotTemplatePublishButton');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        let editor: ReturnType<typeof useBotTemplateEditor> | undefined;
        function Editor() {
            editor = useBotTemplateEditor(artifactId, serverId);
            return editor.buffer ? React.createElement(BotTemplatePublishButton, { artifactId, serverId,
                buffer: editor.buffer, save: editor.save }) : null;
        }
        const screen = await renderMountedCurrentUiContext(React.createElement(Editor));
        await vi.waitFor(() => expect(editor?.buffer).toBeTruthy());
        const buffer = editor!.buffer!;
        await act(async () => { buffer.edit(current => ({ ...current, content: { ...current.content, startsAs: { ...current.content.startsAs, role: { ...current.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('Private changes') } } } })); });
        const { readCurrentUiContextActionReader } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
        const command = await vi.waitFor(() => {
            const selected = readCurrentUiContextActionReader({ surface: 'agent' })?.readCurrentUiContext()?.commands
                .find(row => row.title === t('botTemplates.publishEllipsis'));
            expect(selected).toBeDefined();
            return selected!;
        });
        const { ACTION_ID_FAMILIES_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const executor = (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor();
        await act(async () => { await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], { commandId: command.id }, {
            surface: 'agent', authority: 'account_automation', expectedAccountId: 'artifact-account', serverId,
            actionRequestId: 'template-publish-dirty-agent',
        }); });
        expect(buffer.getSnapshot()).toMatchObject({ status: 'failed', errorCode: 'action_disabled' });
        expect(JSON.parse(home.boundary.readPlainBody(artifactId)!)).toMatchObject({ content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Original') } } } });
        expect(push).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('bot-template-publish');
        await vi.waitFor(() => expect(buffer.getSnapshot().status).toBe('saved'));
        expect(JSON.parse(home.boundary.readPlainBody(artifactId)!)).toMatchObject({ content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Private changes') } } } });
        expect(push).toHaveBeenCalled();
    });

    it('follows clean revisions and keeps dirty pane/page edits and CAS recovery through a retained key exchange', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', undefined);
        browser = await installBrowserRuntimeForTests({ url: 'https://template-editor-app.test' });
        const serverUrl = 'https://template-editor-buffer.test';
        const serverIdentityId = 'srv_template_editor';
        const token = createAccountTokenForTests('artifact-account', { currentAccount: true });
        const successor = createAccountTokenForTests('artifact-account', { currentAccount: true, signInId: 'template-author' });
        // This Plain Account retains its old recovery key for the Home key challenge.
        const credentials = { token, secret: encodeBase64(new Uint8Array(32).fill(7)), custody: 'historical' as const };
        const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
        let sourceResponse: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
        const sourceReads = createSessionReadBatchFetchBoundary(async input =>
            new URL(String(input)).pathname === '/v2/sessions/source' && sourceResponse
                ? Response.json(sourceResponse) : null);
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ descriptor: { serverUrl, homeServerIdentityId: serverIdentityId, displayName: 'Editor' },
            source: 'manual', suggestedName: 'Editor' });
        const features = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId }, auth: { keyChallenge: { v2: true } } } });
        home = await createPlainArtifactHomeFixture(serverUrl, {
            credentials,
            serverFeatures: features,
            handleRequest: async (path, init) => {
                if (path === '/v1/auth/challenge') return Response.json({
                    challengeId: 'template-editor-challenge', nonce: 'template-editor-nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: serverUrl, serverIdentityId },
                });
                if (path === '/v1/auth') {
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + token);
                    expect(JSON.parse(String(init?.body))).toMatchObject({ challengeId: 'template-editor-challenge',
                        requireExistingAccount: true });
                    return Response.json({ token: successor });
                }
                if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {} } });
                return sourceReads(serverUrl + path, init);
            },
        });
        const serverId = home.home.id;
        await home.hydrateAccountSettings();
        const artifactId = '20fe6b6d-2a3e-4fdb-ae3d-00c0e7cd664d';
        sourceResponse = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'source',
            metadata: { path: '/garden', host: 'author', work: { templateDraftRef: { serverId, artifactId } } } }));
        const draft: BotTemplateDraftV1 = { v: 1, state: 'draft', sourceSessionRef: { serverId, sessionId: 'source' },
            releaseArtifactId: '5bdb3f40-e1b4-4e6b-b079-3ae53c6f1db4',
            content: { v: 1, identity: { name: 'Garden', description: 'Plant care' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Original'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
            candidates: { memoryRules: [], skills: [] } };
        home.boundary.replaceStoredRow({ id: artifactId, ownerAccountId: 'artifact-account', access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(draft)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(draft) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        let pane = await renderHook(() => useBotTemplateEditor(artifactId, serverId));
        await expect.poll(() => ({ buffer: pane.getCurrent().buffer, errorCode: pane.getCurrent().errorCode }))
            .toMatchObject({ buffer: expect.objectContaining({ getSnapshot: expect.any(Function) }), errorCode: undefined });
        const buffer = pane.getCurrent().buffer!;
        let redraft = { ...draft, content: { ...draft.content, startsAs: { ...draft.content.startsAs, role: { ...draft.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('Bot redrafted this') } } } };
        const stored = home.boundary.read(artifactId)!;
        home.boundary.replaceStoredRow({ ...stored, headerVersion: 2, bodyVersion: 2,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(redraft) }) });
        await act(async () => {
            publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['artifact'], entityIds: [artifactId] }, 'socket');
        });
        await expect.poll(() => buffer.getSnapshot()).toMatchObject({ status: 'saved', revision: { headerVersion: 2, bodyVersion: 2 },
            draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Bot redrafted this') } } } } });
        await pane.unmount();
        redraft = { ...redraft, content: { ...redraft.content, startsAs: { ...redraft.content.startsAs, role: { ...redraft.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('Redrafted while closed') } } } };
        home.boundary.replaceStoredRow({ ...stored, headerVersion: 3, bodyVersion: 3,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(redraft) }) });
        pane = await renderHook(() => useBotTemplateEditor(artifactId, serverId));
        await expect.poll(() => pane.getCurrent().buffer?.getSnapshot()).toMatchObject({ status: 'saved',
            revision: { headerVersion: 3, bodyVersion: 3 }, draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Redrafted while closed') } } } } });
        expect(pane.getCurrent().buffer).toBe(buffer);
        redraft = { ...redraft, content: { ...redraft.content, startsAs: { ...redraft.content.startsAs, role: { ...redraft.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('Retry reads current') } } } };
        home.boundary.replaceStoredRow({ ...stored, headerVersion: 4, bodyVersion: 4,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(redraft) }) });
        await act(async () => { pane.getCurrent().retry(); });
        await expect.poll(() => buffer.getSnapshot()).toMatchObject({ revision: { headerVersion: 4, bodyVersion: 4 },
            draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Retry reads current') } } } } });
        const reads = home.requests.filter(request => request.method === 'GET' && request.path === `/v1/artifacts/${artifactId}`).length;
        expect(reads).toBeGreaterThan(0);
        await act(async () => {
            publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['artifact'], entityIds: ['another-template'] }, 'socket');
            publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['session'], entityIds: ['source'] }, 'socket');
        });
        expect(home.requests.filter(request => request.method === 'GET' && request.path === `/v1/artifacts/${artifactId}`)).toHaveLength(reads);
        await act(async () => {
            buffer.edit(current => ({ ...current, content: { ...current.content, startsAs: { ...current.content.startsAs, role: { ...current.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('Retain me') } } } }));
            buffer.editRelease({ version: '2.0.0', changelog: 'A careful edit' });
            buffer.editNeedAuthoring({ open: true, kind: 'mcpServers', name: 'Review helpers', endpoint: 'review-tools' });
            redraft = { ...redraft, content: { ...redraft.content, identity: { ...redraft.content.identity, description: 'Updated Bot description' },
                startsAs: { ...redraft.content.startsAs, role: { ...redraft.content.startsAs.role,
                    instructions: roleInstructionsFromTextV1('Concurrent Bot redraft') } } } };
            home!.boundary.replaceStoredRow({ ...stored, headerVersion: 5, bodyVersion: 5,
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(redraft) }) });
            publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['artifact'], entityIds: [artifactId] }, 'socket');
        });
        await pane.unmount();
        await act(async () => {
            await expect(refreshStoredCredentialsForServer({ serverUrl, serverId, serverIdentityId, credentials, force: true }))
                .resolves.toEqual({ ...credentials, token: successor });
        });
        const page = await renderHook(() => useBotTemplateEditor(artifactId, serverId));
        await expect.poll(() => page.getCurrent().buffer?.getSnapshot()).toMatchObject({ status: 'unsaved',
            revision: { headerVersion: 4, bodyVersion: 4 },
            draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Retain me') } } } }, releaseOptions: { version: '2.0.0', changelog: 'A careful edit' },
            needAuthoring: { open: true, kind: 'mcpServers', name: 'Review helpers', endpoint: 'review-tools' } });
        expect(home.requests.filter(request => request.method === 'GET' && request.path === `/v1/artifacts/${artifactId}`)).toHaveLength(reads);
        expect(home.boundary.readPlainBody(artifactId)).toBe(JSON.stringify(redraft));
        // Opening publication carries this saved private draft into the same generic
        // publisher. It must not create a release or mutate the author skill library.
        await act(async () => { await buffer.commit(page.getCurrent().save); });
        expect(buffer.getSnapshot()).toMatchObject({ status: 'conflict', errorCode: 'version_mismatch',
            draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Retain me') } } } } });
        buffer.useRevision({ draft: redraft, revision: { headerVersion: 5, bodyVersion: 5 } });
        const { BotTemplatePublishButton } = await import('./BotTemplatePublishButton');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const screen = await renderMountedCurrentUiContext(React.createElement(BotTemplatePublishButton, {
            artifactId, serverId, buffer, save: page.getCurrent().save,
        }));
        await screen.pressByTestIdAsync('bot-template-publish');
        await expect.poll(() => ({ status: buffer.getSnapshot().status, errorCode: buffer.getSnapshot().errorCode }))
            .toEqual({ status: 'saved', errorCode: undefined });
        expect(JSON.parse(home.boundary.readPlainBody(artifactId)!)).toMatchObject({
            content: { identity: { description: 'Updated Bot description' },
                startsAs: { role: { instructions: roleInstructionsFromTextV1('Retain me') } } } });
        await vi.waitFor(() => expect(push).toHaveBeenCalled());
        expect(push.mock.calls.at(-1)?.[0]).toMatchObject({ pathname: '/settings/plugins/publish',
            params: { templateArtifactId: artifactId, templateServerId: serverId } });
        expect(home.boundary.readPlainBody(draft.releaseArtifactId)).toBeNull();
        await page.unmount();
    });

    const templateTransitions = ['renewal', 'sign-out after renewal', 'a replacement sign-in'] as const;
    it.each(templateTransitions)('keeps template authoring scoped across %s', async transition => {
        vi.stubGlobal('__TAURI_INTERNALS__', undefined);
        const installedBrowser = await installBrowserRuntimeForTests({ url: 'https://template-editor-recheck-app.test' });
        browser = installedBrowser;
        const accountId = 'artifact-account';
        const signInId = 'template-author';
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true, signInId }),
            refreshCredential: 'template-refresh' };
        const successor = { token: createAccountTokenForTests(accountId, { currentAccount: true, signInId,
            expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60 }), refreshCredential: 'template-renewed-refresh' };
        const freshSignIn = { ...credentials, token: createAccountTokenForTests(accountId, {
            currentAccount: true, signInId: 'fresh-sign-in',
        }) };
        const releaseFreshRead = createDeferred<void>();
        let freshReadStarted = false;
        const { TokenStorage, subscribeHomeCredentialMutations } = await import('@/auth/storage/tokenStorage');
        const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
        const { retryServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        let sourceStarted = false;
        const releaseSource = createDeferred<void>();
        const artifactId = '3b0f4b9e-7c53-4a64-9c0e-6a1f8f0d2a11';
        let sourceResponse: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
        const sourceReads = createSessionReadBatchFetchBoundary(async input => {
            if (new URL(String(input)).pathname !== '/v2/sessions/source' || !sourceResponse) return null;
            sourceStarted = true;
            await releaseSource.promise;
            return Response.json(sourceResponse);
        });
        const savedWithSuccessor: boolean[] = [];
        const url = 'https://template-editor-recheck.test';
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ descriptor: { serverUrl: url, homeServerIdentityId: 'srv_template_recheck', displayName: 'Recheck' },
            source: 'manual', suggestedName: 'Recheck' });
        const features = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_template_recheck' } } });
        home = await createPlainArtifactHomeFixture(url, { currentAccount: true, serverFeatures: features,
            handleRequest: async (path, init) => {
                if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {} } });
                if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
                    const body = JSON.parse(String(init?.body));
                    return body?.refreshCredential === credentials.refreshCredential ? Response.json(successor)
                        : Response.json({ error: 'invalid_refresh_credential' }, { status: 401 });
                }
                if (path === '/v1/artifacts/' + artifactId && (init?.method ?? 'GET') === 'GET'
                    && new Headers(init?.headers).get('authorization') === 'Bearer ' + freshSignIn.token) {
                    freshReadStarted = true;
                    await releaseFreshRead.promise;
                }
                if (path === '/v1/artifacts/' + artifactId && init?.method === 'POST') {
                    const correctBearer = new Headers(init.headers).get('authorization') === 'Bearer ' + successor.token;
                    savedWithSuccessor.push(correctBearer);
                    if (!correctBearer) return Response.json({ error: 'invalid_token' }, { status: 401 });
                }
                return sourceReads(url + path, init);
            } });
        const serverId = home.home.id;
        const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
        expect(await TokenStorage.setCredentialsForServerUrl(url, { serverId: scopeId }, credentials)).toBe(true);
        await home.hydrateAccountSettings();
        sourceResponse = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'source',
            metadata: { path: '/garden', host: 'author', work: { templateDraftRef: { serverId, artifactId } } } }));
        const draft: BotTemplateDraftV1 = { v: 1, state: 'draft', sourceSessionRef: { serverId, sessionId: 'source' },
            releaseArtifactId: '9f2d86a4-2a3f-4e7c-8a45-0d2d3f4b5c66',
            content: { v: 1, identity: { name: 'Garden', description: 'Plant care' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Original'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
            candidates: { memoryRules: [], skills: [] } };
        home.boundary.replaceStoredRow({ id: artifactId, ownerAccountId: 'artifact-account', access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(draft)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(draft) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const storage = installedBrowser.storage;
        const credentialKey = Array.from({ length: storage.length }, (_, index) => storage.key(index))
            .find(key => key !== null && storage.getItem(key)?.includes(credentials.token));
        if (!credentialKey) throw new Error('The saved author sign-in is missing');
        let unavailable = false;
        const unsubscribe = subscribeHomeCredentialMutations(event => {
            if (event.kind === 'credentials_set' && event.credentials?.token === successor.token) unavailable = true;
        });
        const prototype: Storage = Object.getPrototypeOf(storage);
        const originalGetItem = prototype.getItem;
        const getItem = vi.spyOn(prototype, 'getItem').mockImplementation(function (this: Storage, key) {
            if (unavailable && key === credentialKey) throw new Error('Browser credential storage unavailable');
            return originalGetItem.call(this, key);
        });
        const editor = await renderHook(() => useBotTemplateEditor(artifactId, serverId));
        let save: Promise<void> | undefined;
        try {
            await expect.poll(() => editor.getCurrent().buffer).not.toBeNull();
            const buffer = editor.getCurrent().buffer!;
            if (transition === 'a replacement sign-in') {
                await act(async () => {
                    buffer.edit(current => ({ ...current, content: {
                        ...current.content, startsAs: { ...current.content.startsAs, role: { ...current.content.startsAs.role,
                            instructions: roleInstructionsFromTextV1('Previous sign-in only'),
                        } },
                    } }));
                });
                expect(editor.getCurrent().buffer?.getSnapshot().draft.content.startsAs.role.instructions)
                    .toEqual(roleInstructionsFromTextV1('Previous sign-in only'));
                await act(async () => {
                    expect(await TokenStorage.setCredentialsForServerUrl(url, { serverId: scopeId }, freshSignIn)).toBe(true);
                });
                await expect.poll(() => freshReadStarted).toBe(true);
                expect(editor.getCurrent().scope?.accountId).toBe(accountId);
                expect(editor.getCurrent().buffer).toBeNull();
                releaseFreshRead.resolve();
                await expect.poll(() => editor.getCurrent().buffer?.getSnapshot()).toMatchObject({
                    status: 'saved', draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Original') } } } },
                });
                return;
            }
            await act(async () => {
                buffer.edit(current => ({ ...current, content: { ...current.content, startsAs: {
                    ...current.content.startsAs, role: { ...current.content.startsAs.role,
                        instructions: roleInstructionsFromTextV1('Keep me'),
                    },
                } } }));
                save = buffer.commit(editor.getCurrent().save);
            });
            await expect.poll(() => sourceStarted).toBe(true);
            expect(buffer.getSnapshot()).toMatchObject({ status: 'saving' });
            await act(async () => {
                const renewed = await refreshStoredCredentialsForServer({ serverUrl: url, serverId: scopeId, credentials, force: true });
                expect(renewed?.token === successor.token).toBe(true);
            });
            await expect.poll(() => editor.getCurrent().scope).toBeNull();
            getItem.mockRestore();
            if (transition === 'sign-out after renewal') {
                await act(async () => { await TokenStorage.removeCredentialsForServerUrl(url, { serverId: scopeId }); });
            } else {
                await act(async () => retryServerCredentialAccountScope(scopeId));
                await expect.poll(() => editor.getCurrent().buffer).toBe(buffer);
            }
            await act(async () => { releaseSource.resolve(); await save; });
            if (transition === 'renewal') {
                expect(buffer.getSnapshot()).toMatchObject({ status: 'saved', revision: { headerVersion: 2, bodyVersion: 2 } });
                expect(savedWithSuccessor).toEqual([true]);
                expect(JSON.parse(home.boundary.readPlainBody(artifactId)!)).toMatchObject({ content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Keep me') } } } });
            } else {
                expect(editor.getCurrent().scope).toBeNull();
                expect(savedWithSuccessor).toEqual([]);
                expect(JSON.parse(home.boundary.readPlainBody(artifactId)!)).toMatchObject({ content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Original') } } } });
            }
        } finally {
            unsubscribe();
            getItem.mockRestore();
            releaseSource.resolve();
            releaseFreshRead.resolve();
            await save;
            await editor.unmount();
        }
    });
});
