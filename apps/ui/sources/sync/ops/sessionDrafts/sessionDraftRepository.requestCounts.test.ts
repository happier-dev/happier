import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { SESSION_DRAFT_ROUTE_MUTATE } from '@happier-dev/protocol/drafts/sessionDrafts';
import {
    SESSION_DRAFT_V2_ROUTE_MUTATE,
    SESSION_DRAFT_V2_ROUTE_READ,
    SessionDraftMutateRequestV2Schema,
    SessionDraftMutateResponseV2Schema,
    type SessionDraftAddressV2,
} from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { act, createDeferred, createSessionFixture, renderHook } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { requireComposerDraftDocument } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const drafts = await import('./sessionDraftRepository');
const { discardSessionDraftPersistenceWrites } = await import('./sessionDraftPersistenceStorage');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { serverAccountScopeKeySuffix } = await import('@/sync/domains/scope/serverAccountScope');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { useDraft } = await import('@/hooks/session/useDraft');
const { createComposerTextStore } = await import('@/components/sessions/agentInput/composerTextStore');
const { useDiscussionDraft } = await import('@/components/discussions/useDiscussionDraft');
const { createNewSessionPromptStore } = await import('@/components/sessions/new/hooks/screenModel/newSessionPromptStore');
const { useNewSessionComposerDocument } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument');
const { useNewSessionProfileEditPersistence } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionProfileEditPersistence');
const { useNewSessionScreenAuthoringState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionScreenAuthoringState');
const { DEFAULT_NEW_SESSION_AUTOMATION_DRAFT } = await import('@/sync/domains/automations/automationDraft');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { buildBackendTargetRouteParams } = await import('@/agents/backendCatalog/backendTargetRouteParams');
const { useRouter } = await import('expo-router');
const { whenSyncRuntimeReady } = await import('@/sync/sync');

const sessionAddress = { kind: 'session', sessionId: 'draft-count-session' } as const;
const newSessionAddress = { kind: 'newSession', draftId: '00000000-0000-4000-8000-000000000002' } as const;
const discussionAddress = { kind: 'discussion', discussionId: 'draft-count-discussion' } as const;
const mutationRoutes = new Set<string>([SESSION_DRAFT_ROUTE_MUTATE, SESSION_DRAFT_V2_ROUTE_MUTATE]);
const burst = 'abcdefghijklmnopqrst';

beforeEach(async () => {
    await homes.reset();
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
});

afterEach(async () => {
    await discardSessionDraftPersistenceWrites();
    drafts.configureSessionDraftRepository({ syncEnabled: false });
    drafts.resetSessionDraftRepositoryForTests();
    await homes.reset();
});

async function createHomes(address: SessionDraftAddressV2, holdFirstMutation?: Promise<void>) {
    const activeId = await homes.addHome({
        name: 'Active Home', serverUrl: 'https://draft-count-active.test', serverIdentityId: 'srv_draft_count_active',
        accountId: 'draft-count-a', currentAccount: true,
    });
    const targetAccountId = 'draft-count-b';
    const targetToken = createAccountTokenForTests(targetAccountId, { currentAccount: true });
    const serverIdentityId = 'srv_draft_count_target';
    const targetId = await homes.addHome({
        name: 'Draft Home', serverUrl: 'https://draft-count-target.test', serverIdentityId,
        accountId: targetAccountId, credentials: { token: targetToken }, currentAccount: true, active: false,
    });
    const resolution = await resolveServerCredentialAccountScope(targetId);
    if (resolution.kind !== 'bound') throw new Error('The editor needs a signed-in Draft Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(resolution);
    const features = createRootLayoutFeaturesResponse({
        features: { sessions: { enabled: true, drafts: { enabled: true } } },
        capabilities: { serverIdentity: { serverIdentityId } },
    });
    primeServerFeaturesSnapshot({ serverId: targetId, snapshot: { status: 'ready', features } });
    for (const path of ['/v1/features', '/v1/features/authenticated']) {
        homes.answer(targetId, path, { body: features });
    }
    homes.answer(targetId, `POST ${SESSION_DRAFT_V2_ROUTE_READ}`, { body: { status: 'absent' } });
    const saved: Array<string | undefined> = [];
    for (const path of mutationRoutes) {
        homes.answer(targetId, `POST ${path}`, { select: (input, { init }) => {
            const request = SessionDraftMutateRequestV2Schema.parse(input);
            expect(request.address).toEqual(address);
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${targetToken}`);
            expect(request.expectedRevision).toBe(saved.length || 'absent');
            expect(request.content?.t).toBe('plain');
            if (request.content?.t !== 'plain') throw new Error('The fixture saves in plain mode');
            saved.push(requireComposerDraftDocument(request.content.v.document)?.composer.text.value);
            const revision = saved.length;
            return {
                body: SessionDraftMutateResponseV2Schema.parse({
                    status: 'updated', record: { address, content: request.content, revision, createdAt: 1, updatedAt: revision },
                }),
                ...(revision === 1 && holdFirstMutation ? { respondAfter: holdFirstMutation } : {}),
            };
        } });
    }

    return {
        scope: resolution.scope,
        lifetime,
        targetId,
        saved,
        requestOffset: () => homes.requests.length,
        waitForOpen: () => vi.waitFor(() => {
            expect(homes.requestsFor(SESSION_DRAFT_V2_ROUTE_READ).map(request => request.serverId)).toContain(targetId);
        }, { timeout: 10_000 }),
        waitForSave: (text: string) => vi.waitFor(() => {
            expect(saved.at(-1)).toBe(text);
            expect(drafts.getSessionDraftSnapshot(resolution.scope, address)?.status).toBe('clean');
        }, { timeout: 10_000 }),
        expectSaveRequests: (offset: number, end = homes.requests.length) => {
            const requests = homes.requests.slice(offset, end);
            expect(requests.filter(request => request.serverId === activeId)).toEqual([]);
            expect(requests.map(request => request.serverId)).toEqual(Array(requests.length).fill(targetId));
            // Count transport, admission and storage together, including the HTTP auth probe.
            expect(requests.map(request => mutationRoutes.has(request.path)
                ? `${request.method} draft mutation` : `${request.method} ${request.path}`).sort()).toEqual([
                `GET ${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`,
                address.kind === 'session' ? 'GET /v1/account/encryption' : `GET ${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`,
                'GET /v1/auth/ping',
                ...(address.kind === 'session' ? ['GET /v1/auth/ping'] : []),
                'POST draft mutation',
            ].sort());
        },
    };
}

async function typeCharacters(setText: (text: string) => void, prefix: string, text: string) {
    await act(async () => {
        for (let length = 1; length <= text.length; length += 1) {
            setText(prefix + text.slice(0, length));
        }
    });
}

describe('HTTP requests while typing in an inactive Home', () => {
    it('saves the first Session character immediately and coalesces the twenty typed while its write is in flight', async () => {
        const firstResponse = createDeferred<void>();
        const fixture = await createHomes(sessionAddress, firstResponse.promise);
        const session = createSessionFixture({ id: sessionAddress.sessionId, serverId: fixture.scope.serverId, encryptionMode: 'plain' });
        // The Session screen already has this Session before its editor receives a keystroke.
        getStorage().setState(state => ({ sessions: { ...state.sessions, [session.id]: session } }));
        homes.answer(fixture.targetId, `GET /v2/sessions/${session.id}`, {
            body: createPlainSessionByIdResponseFixture(session),
        });
        const textStore = createComposerTextStore('');
        const hook = await renderHook(() => useDraft(session.id, textStore, {
            accountLifetime: fixture.lifetime, session, active: true,
        }));
        try {
            await fixture.waitForOpen();
            const oneCharacter = fixture.requestOffset();
            await typeCharacters(textStore.setPrompt, '', 'x');
            await vi.waitFor(() => expect(fixture.saved).toEqual(['x']), { timeout: 10_000 });
            const twentyCharacters = fixture.requestOffset();
            await typeCharacters(textStore.setPrompt, 'x', burst);
            expect(fixture.saved).toEqual(['x']);
            firstResponse.resolve();
            await fixture.waitForSave('x' + burst);
            expect(fixture.saved).toEqual(['x', 'x' + burst]);
            fixture.expectSaveRequests(oneCharacter, twentyCharacters);
            fixture.expectSaveRequests(twentyCharacters);
        } finally {
            firstResponse.resolve();
            await hook.unmount();
        }
    });

    it('saves once for one character and once for twenty in New Session', async () => {
        const fixture = await createHomes(newSessionAddress);
        const draftScope = fixture.scope;
        const draftId = newSessionAddress.draftId;
        const promptStore = createNewSessionPromptStore('');
        const draftText = { getLength: () => promptStore.getPrompt().length, subscribe: promptStore.subscribe };
        const backendTarget = { kind: 'backend', backendId: 'codex' } as const;
        const backendTargetRouteParams = buildBackendTargetRouteParams({ fallbackTarget: backendTarget });
        const authoringParams: Parameters<typeof useNewSessionScreenAuthoringState>[0] = {
            automationDraft: DEFAULT_NEW_SESSION_AUTOMATION_DRAFT, automationFeatureEnabled: false,
            selectedMachineId: null, selectedMachine: null, targetServerId: draftScope.serverId,
            selectedPath: '', directoryKind: 'path', launchDirectoryKind: 'path',
            executionTarget: { kind: 'machine', target: { serverId: draftScope.serverId, machineId: 'draft-count-machine' } },
            organizationPlacement: { folderId: null, tagIds: [] }, checkoutCreationDraft: null,
            promptStore, staticAgentId: 'codex', backendTarget,
            agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex }, transcriptStorage: 'persisted',
            selectedProfileId: null, selectedSecretId: null,
            selectedSecretIdByProfileIdByEnvVarName: {}, getSessionOnlySecretValueEncByProfileIdByEnvVarName: () => ({}),
            resumeSessionId: '', permissionMode: 'default', modelSelection: null, capabilitySelection: null,
            agentNewSessionOptions: null, settings: settingsParse({}), effectiveWindowsRemoteSessionLaunchMode: null,
            windowsRemoteSessionLaunchModeOverride: null, acpSessionModeId: null, sessionConfigOptionOverrides: null,
            automationRequestedByRoute: false, backendNewSessionOptionStateByTargetKey: {}, draftScope, draftId,
        };
        const composerParams: Parameters<typeof useNewSessionComposerDocument>[0] = {
            promptStore, persistedAttachments: [], composerAttachmentEntriesById: {},
            draftScope, draftId, targetAccountLifetime: fixture.lifetime, scopeKey: serverAccountScopeKeySuffix(draftScope),
            canSubmitRef: { current: true }, isSubmitting: false,
        };
        const { sync } = await whenSyncRuntimeReady();
        await sync.prepareSessionDraftSurface(fixture.lifetime, [newSessionAddress], { demand: 'held' });
        await fixture.waitForOpen();
        const hook = await renderHook(() => {
            const router = useRouter();
            useNewSessionComposerDocument(composerParams);
            const authoring = useNewSessionScreenAuthoringState(authoringParams);
            useNewSessionProfileEditPersistence({
                router, draftId, draftScope, selectedMachineId: null, backendTargetRouteParams,
                ...authoring, draftText, draftChangeKey: '',
            });
        });
        try {
            const oneCharacter = fixture.requestOffset();
            await typeCharacters(promptStore.setPrompt, '', 'x');
            await fixture.waitForSave('x');
            fixture.expectSaveRequests(oneCharacter);
            const twentyCharacters = fixture.requestOffset();
            await typeCharacters(promptStore.setPrompt, 'x', burst);
            await fixture.waitForSave('x' + burst);
            fixture.expectSaveRequests(twentyCharacters);
        } finally {
            await hook.unmount();
        }
    });

    it('saves once for one character and once for twenty in a Discussion', async () => {
        const fixture = await createHomes(discussionAddress);
        const hook = await renderHook(() => useDiscussionDraft({
            scope: fixture.scope, address: discussionAddress, accountLifetime: fixture.lifetime,
        }));
        try {
            await fixture.waitForOpen();
            const oneCharacter = fixture.requestOffset();
            await typeCharacters(hook.getCurrent().setText, '', 'x');
            await fixture.waitForSave('x');
            fixture.expectSaveRequests(oneCharacter);
            const twentyCharacters = fixture.requestOffset();
            await typeCharacters(hook.getCurrent().setText, 'x', burst);
            await fixture.waitForSave('x' + burst);
            fixture.expectSaveRequests(twentyCharacters);
        } finally {
            await hook.unmount();
        }
    });
});
