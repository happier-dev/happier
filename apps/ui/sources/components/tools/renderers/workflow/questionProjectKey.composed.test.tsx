import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SavedSecretCatalogEntryV1Schema, SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { PROJECT_DEFINITION_INSPECT_ACTION_ID, ProjectDefinitionInspectInputSchema, ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretCreateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { normalizeInteractionTransientQuestionsV1, toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountOrganizationV1Schema, ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowReadRequestV1Schema, buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { SessionNeedsYouRaiseInputV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { resolveProjectDefinitionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectDefinitionCompositionV1';
import { readProjectManifestDocument } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
import type { AgentState } from '@happier-dev/session-core/state';

import type { SessionTranscriptActions } from '@/components/sessions/transcript/source/types';
import { createDeferred, createMachineFixture, createSessionFixture, createTestSessionTranscriptSource, makeToolCall, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests, createRenewableSignIn } from '@/dev/testkit/fixtures/accountToken';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { listPendingRequestListsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import type { ProjectAccountRowsSnapshot } from '@/sync/store/domains/projectAccountRows';

// The page around the question belongs to another Project than the Session that asks.
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/projects/other-shop', params: { id: 'other-shop' },
}).module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

// An Action whose approval waits elsewhere answers this way; everything else runs for real.
const askedElsewhere = vi.hoisted(() => new Set<string>());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const createFrontDoorActionExecute: typeof original.createFrontDoorActionExecute = (...args) => {
        const execute = original.createFrontDoorActionExecute(...args);
        return Object.assign((async (...call) => askedElsewhere.has(call[0])
            ? { ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: call[0] } }
            : await execute(...call)) as typeof execute, { confirmed: execute.confirmed, prepare: execute.prepare });
    };
    return { ...original, createFrontDoorActionExecute };
});

// What somebody who was asked replied; the form is filled from it by the real code.
const advised = vi.hoisted(() => ({ text: null as string | null }));
vi.mock('@/components/questions/askSomebody/useQuestionConsultations', async importOriginal => {
    const asked = [{ id: 'asked', scope: { serverId: 'home', accountId: 'owner' }, askedAt: 1, occurrences: [], adviser: { kind: 'person', name: 'Mara', accountId: 'mara' },
        route: null, line: '', picked: [], share: false, state: 'sent' }];
    const none: never[] = [];
    return { ...await importOriginal<object>(), useQuestionConsultations: (_scope: unknown, occurrence: unknown) => occurrence && advised.text ? asked : none };
});
vi.mock('@/components/questions/askSomebody/consultationState', async importOriginal => {
    const record = { id: 'asked', scope: { serverId: 'home', accountId: 'owner' }, positions: { question: 1 }, questionCount: 1 };
    return { ...await importOriginal<object>(), readConsultationRecord: () => advised.text ? record : undefined, consultationOccurrenceKey: () => 'question' };
});
vi.mock('@/components/questions/askSomebody/useConsultationAdvice', async importOriginal => {
    const { useMemo } = await import('react');
    return { ...await importOriginal<object>(), useConsultationAdvice: (asked: unknown) => {
        const words = asked ? advised.text : null;
        return useMemo(() => ({ status: words ? 'advised' : 'sent', advice: words ? [{ text: words, author: 'Mara', at: 2 }] : [], open: null }), [words]);
    } };
});

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const disposeActionExecutor = await installRealActionExecutorModuleLoader();
const { storage } = await import('@/sync/domains/state/storage');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { ModalProvider } = await import('@/modal');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { ToolTimelineRow } = await import('../../shell/views/ToolTimelineRow');
await import('../../shell/views/ToolInlineBody');
const { retainQuestionForm } = await import('./useQuestionForm');
const { applyPageProposal } = await import('./questionPageProposal');
const { normalizeAskUserQuestionInput } = await import('./askUserQuestionContent');

beforeEach(() => {
    askedElsewhere.clear();
    advised.text = null;
    network.resetRequests();
    storage.setState(storage.getInitialState(), true);
});
afterEach(async () => { standardCleanup(); await disconnectActiveServerConnection(); });
afterAll(async () => { disposeActionExecutor(); await network.dispose(); });

const SECRET = 'sk-never-shown-4711';
const raised = SessionNeedsYouRaiseInputV1Schema.parse({
    mode: 'wait', type: 'blocked',
    task: { taskId: 'basket', ownerAccountId: 'owner' },
    projectSecret: { name: 'SHOP_KEY', choiceId: 'give' },
    questions: [{ id: 'key', type: 'singleChoice', prompt: 'Can I have the key for the shop’s list of products?', choices: [
        { id: 'give', label: 'The key for the shop’s list of products', description: '“Show the basket” reads prices with it' },
        { id: 'without', label: 'Go on without prices' },
    ] }],
});
if (!('questions' in raised)) throw new Error('Expected a raised question');
const questionInput = toStructuredQuestionPermissionInput({
    ...normalizeInteractionTransientQuestionsV1({ kind: 'questions', questions: raised.questions }),
    task: { taskId: 'basket', ownerAccountId: 'owner' }, projectSecret: raised.projectSecret,
});

const OLDER_KEY = 'sk-kept-last-year';
const olderKey = SavedSecretCatalogEntryV1Schema.parse({
    ref: 'happier:shared-secret:v1:older-key', source: 'shared_resource', relationship: 'owner', name: 'Shop key from last year', kind: 'apiKey',
    encryptionMode: 'plain', ownerAccountId: 'owner', revision: 3, materialStatus: 'ready', audience: { accounts: [], teams: [], groups: [] },
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
});
const olderKeyMaterial = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
    resourceId: 'older-key', encryptionMode: 'plain', recipientEnvelope: null, entry: olderKey,
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'older-key', mode: 'plain',
        content: { v: 1, name: 'Shop key from last year', kind: 'apiKey', value: OLDER_KEY } }),
}] });

/** One Home with two Projects; the asking Session works in the first. */
async function arrange(home: Readonly<{ name: string; asksFor?: readonly string[]; privateNames?: readonly string[]; path?: string; access?: 'owner' | 'edit' }>) {
    const serverIdentityId = `srv_question_key_${home.name}`;
    const accountId = 'owner';
    const signIn = createRenewableSignIn(accountId, 'phone');
    const server = await network.addHome(`https://question-key-${home.name}.test`, accountId, { serverIdentityId, credentials: signIn });
    const folder = (id: string) => ({ id, serverId: serverIdentityId, machineId: 'studio', rootPath: `/home/owner/${id}`, label: id, createdAtMs: 1 });
    const workspaceRefs = [folder('tax-shop'), folder('other-shop')];
    let organizations: ProjectAccountRowsSnapshot['organizations'] = [];
    const state = { refuseInspection: false, refuseBinding: false, refuseSecret: false, inspected: 0 };
    const saving: { hold: Promise<void> | null } = { hold: null };
    const secrets: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>[] = [];
    const inspection = await createExternalActionAccountHttpBoundary({
        serverUrl: server.serverUrl, serverIdentityId, accountId, machineId: 'studio',
        tokenEpoch: 0, actionId: PROJECT_DEFINITION_INSPECT_ACTION_ID, requesterInvocation: 'none',
        execute: async input => {
            ProjectDefinitionInspectInputSchema.parse(input);
            if (state.refuseInspection) throw new Error('The folder could not be read');
            const document = readProjectManifestDocument(JSON.stringify({
                version: 1, environmentVariables: (home.asksFor ?? ['SHOP_KEY']).map(name => ({ name, kind: 'secret', required: true })),
            }));
            state.inspected += 1;
            return ProjectDefinitionInspectOutputSchema.parse({
                definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document },
                effectiveDefinition: resolveProjectDefinitionV1({
                    repositoryManifest: document.status === 'valid' ? document.manifest : null,
                    // What `projects.setup.set` writes for `addVariableNames`.
                    ...(home.privateNames ? { setupOverrides: { version: 1, environmentVariables: home.privateNames.map(name => ({ name, kind: 'secret', required: false })) } } : {}),
                }),
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
                importCandidates: [], setupReadiness: { kind: 'notRequired', reviewedEffectDigest: 'reviewed' },
            });
        },
    });
    network.setHttpResponder(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs, organizations }));
        if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
            const asked = buildProjectAccountRowPhysicalKeyV1(ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body))).key);
            const row = createPlainProjectAccountRowListFixture({ workspaceRefs, organizations }).rows
                .find(entry => buildProjectAccountRowPhysicalKeyV1(entry.key) === asked);
            return Response.json(row ? { status: 'present', row } : { status: 'absent' });
        }
        if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`) {
            if (state.refuseBinding) return Response.json({ error: 'unavailable' }, { status: 503 });
            const mutation = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(init?.body))).mutations[0]!;
            if (mutation.key.kind !== 'project-organization' || mutation.content?.t !== 'plain' || !('value' in mutation.content.v)) {
                throw new Error('Expected the Project organization row');
            }
            organizations = [{ key: mutation.key, value: ProjectAccountOrganizationV1Schema.parse(mutation.content.v.value), revision: 0 }];
            return Response.json({ status: 'updated', rows: [{ key: mutation.key, content: mutation.content, revision: 0 }], cursor: 1 });
        }
        if (url.pathname === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'] && init?.method === 'POST') {
            if (state.refuseSecret) return Response.json({ error: `refused ${SECRET}` }, { status: 400 });
            const secret = SharedSavedSecretCreateInputV1Schema.parse(JSON.parse(String(init.body)));
            secrets.push(secret);
            await saving.hold;
            return Response.json({ resourceId: secret.resourceId, revision: 7 });
        }
        if (url.pathname === '/v1/account/saved-secrets/resources') return Response.json({ resources: [olderKey] });
        if (url.pathname === '/v1/account/saved-secrets/resources/materials') return Response.json(olderKeyMaterial);
        if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (url.pathname === '/v1/machines') return Response.json([inspection.machine]);
        if (url.pathname === '/v1/machines/read-batch') {
            return createMachineReadBatchResponseFixture(init?.body, id => id === 'studio' ? inspection.machine : null);
        }
        if (url.pathname === '/v1/machines/studio') return Response.json({ machine: inspection.machine });
        return await inspection.handle(url, init);
    });
    await upsertAndActivateServer({ serverUrl: server.serverUrl });
    await restoreConnectionToActiveServer(signIn);
    await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual({ serverId: serverIdentityId, accountId }));
    const machine = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now(), storageMode: 'plain' });
    storage.getState().applyMachines([machine], false, { sourceServerId: serverIdentityId, sourceAccountId: accountId,
        activityUpdates: [{ id: machine.id, active: true, activeAt: machine.activeAt }] });
    await vi.waitFor(() => expect(storage.getState().projectAccountRows?.workspaceRefs).toHaveLength(2));

    const metadata = { path: home.path ?? '/home/owner/tax-shop', host: 'studio', machineId: 'studio' };
    const agentState: AgentState = { requests: { ask: { tool: 'AskUserQuestion', kind: 'user_action', source: SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1,
        turnId: 'turn-1', createdAt: 12, arguments: questionInput, questionV1: { mode: 'wait', type: 'blocked', lasting: false } } } };
    const answerUserAction = vi.fn<SessionTranscriptActions['answerUserAction']>(async () => {});
    const session = createSessionFixture({ id: 'asking', serverId: serverIdentityId, metadata, agentState, access: createSessionAccessFixture(home.access ?? 'owner') });
    storage.setState({ sessions: { asking: session } });
    const source = { ...createTestSessionTranscriptSource({
        sessionId: 'asking', serverId: serverIdentityId, metadata, interaction: { canSendMessages: true, canApprovePermissions: true }, agentState,
        actions: { respondToPermission: async () => {}, answerUserAction, abort: async () => {}, submitMessage: async () => {} },
    }), usePendingUserActionRequest: (requestId: string | null) =>
        listPendingRequestListsFromSession(session, undefined, () => null).userActionRequests.find(request => request.id === requestId) ?? null };
    const tool = makeToolCall({ id: 'ask', name: 'AskUserQuestion', state: 'running', createdAt: 12, startedAt: null, completedAt: null, input: questionInput,
        permission: { id: 'ask', turnId: 'turn-1', requestCreatedAt: 12, source: SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1, kind: 'user_action', status: 'pending' } });
    const open = async () => {
        const screen = await renderWithSessionTranscriptSource(
            <AppPaneProvider><ModalProvider /><ToolTimelineRow tool={tool} sessionId="asking" serverId={serverIdentityId} messageId="message-1" metadata={metadata} /></AppPaneProvider>, source);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(`${key}.note`)).not.toBeNull(); }, { timeout: 10_000 });
        return screen;
    };
    /** The same sign-in gets its next token. */
    const renewSignIn = () => act(async () => {
        const token = createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'phone', expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 1 });
        expect(await TokenStorage.setCredentialsForServerUrl(server.serverUrl, { serverId: server.id }, { ...signIn, token })).toBe(true);
    });
    return { state, saving, secrets, answerUserAction, open, renewSignIn, organization: () => organizations[0], serverId: serverIdentityId };
}

type Screen = Awaited<ReturnType<Awaited<ReturnType<typeof arrange>>['open']>>;
const key = 'ask-user-question.project-key';
const text = (screen: Screen, testID: string) => { const node = screen.findByTestId(testID); return node ? screen.getTextContent(node) : null; };
const field = (screen: Screen) => screen.root.findAllByProps({ testID: `${key}.value` }).find(node => typeof node.props.onChangeText === 'function');
const paste = (screen: Screen, value: string) => act(async () => { field(screen)!.props.onChangeText(value); });
const keepOff = (screen: Screen) => screen.root.findAllByProps({ testID: `${key}.keep` }).some(node => node.props.disabled === true);
/** The button is on once the Project's own row was read. */
const pressKeep = async (screen: Screen) => {
    await vi.waitFor(async () => { await act(async () => {}); expect(keepOff(screen)).toBe(false); }, { timeout: 10_000 });
    await screen.pressByTestIdAsync(`${key}.keep`);
};
const submitOff = (screen: Screen) => screen.root.findAllByProps({ testID: 'ask-user-question.submit' }).some(node => node.props.disabled === true);
const settled = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); }, { timeout: 10_000 });

describe('a question whose choice gives the asking Session’s Project a key', () => {
    it('keeps what was pasted, gives it to that Project and answers, without the value in the answer', async () => {
        const home = await arrange({ name: 'keeps' });
        const screen = await home.open();
        expect(text(screen, `${key}.note`)).toContain('tax-shop');
        // The agent's words end as a sentence before the App's own begin; the helper puts a space between text parts.
        expect(text(screen, key)).toMatch(/reads prices with it ?\. Agents can use it\./u);
        expect(text(screen, `${key}.caution`)).toBeNull();
        expect(field(screen)?.props.secureTextEntry).toBe(true);
        // Its choice isn't also one to pick; the other one is.
        expect(screen.findByTestId('ask-user-question.option:0:0')).toBeNull();
        expect(screen.findByTestId('ask-user-question.option:0:1')).not.toBeNull();
        await paste(screen, '   ');
        expect(keepOff(screen)).toBe(true);

        await paste(screen, SECRET);
        await pressKeep(screen);
        await settled(() => expect(home.answerUserAction).toHaveBeenCalledOnce());
        expect(home.secrets).toHaveLength(1);
        expect(home.secrets[0]).toMatchObject({ accountGrants: [], teamGrants: [], groupGrants: [] });
        expect(JSON.stringify(home.secrets[0]?.storedContent)).toContain('SHOP_KEY');
        expect(home.organization()?.key.projectKey).toContain('tax-shop');
        expect(home.organization()?.value.environmentBindings?.bindings).toEqual({
            SHOP_KEY: { ref: expect.stringContaining(home.secrets[0]!.resourceId), revision: 7 },
        });
        expect(home.answerUserAction.mock.calls[0]?.[0]).toMatchObject({ id: 'ask', answers: { key: ['give'] } });
        expect(JSON.stringify(home.answerUserAction.mock.calls)).not.toContain(SECRET);
        expect(screen.getTextContent()).not.toContain(SECRET);
    });

    it('gives the Project a key the person already has, keeps no new one, and goes on after a first refusal', async () => {
        const home = await arrange({ name: 'saved' });
        home.state.refuseBinding = true;
        const screen = await home.open();
        await settled(() => expect(screen.findByTestId(`${key}.use-saved`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${key}.use-saved`);
        const row = `saved-secret-picker:saved:${olderKey.ref}`;
        await settled(() => expect(screen.findAllByTestId(row).length).toBeGreaterThan(0));
        await screen.pressByTestIdAsync(row);
        await settled(() => expect(text(screen, `${key}.failure`)).toContain('tax-shop'));
        expect(home.answerUserAction).not.toHaveBeenCalled();
        expect(screen.findByTestId(`${key}.use-saved`)).toBeNull();

        home.state.refuseBinding = false;
        await pressKeep(screen);
        await settled(() => expect(home.answerUserAction).toHaveBeenCalledOnce());
        expect(home.organization()?.value.environmentBindings?.bindings).toEqual({ SHOP_KEY: { ref: olderKey.ref, revision: 3 } });
        expect(home.secrets).toHaveLength(0);
        expect(home.answerUserAction.mock.calls[0]?.[0]).toMatchObject({ id: 'ask', answers: { key: ['give'] } });
        expect(JSON.stringify(home.answerUserAction.mock.calls)).not.toContain(OLDER_KEY);
    });

    it('keeps the question open when the Project didn’t get it, and the next press gives it the key that is saved', async () => {
        const home = await arrange({ name: 'partial' });
        home.state.refuseBinding = true;
        const screen = await home.open();
        await paste(screen, SECRET);
        await pressKeep(screen);
        await settled(() => expect(text(screen, `${key}.failure`)).toContain('tax-shop'));
        expect(home.answerUserAction).not.toHaveBeenCalled();
        expect(home.organization()).toBeUndefined();
        expect(field(screen)).toBeUndefined();

        home.state.refuseBinding = false;
        await pressKeep(screen);
        await settled(() => expect(home.answerUserAction).toHaveBeenCalledOnce());
        expect(home.secrets).toHaveLength(1);
        expect(home.organization()?.value.environmentBindings?.bindings.SHOP_KEY?.revision).toBe(7);
    });

    it('says why the key was not saved, without its value, and leaves it to be sent again', async () => {
        const home = await arrange({ name: 'refused' });
        home.state.refuseSecret = true;
        const screen = await home.open();
        await paste(screen, SECRET);
        await pressKeep(screen);
        await settled(() => expect(text(screen, `${key}.failure`)).toBeTruthy());
        expect(text(screen, `${key}.failure`)).not.toContain(SECRET);
        expect(home.organization()).toBeUndefined();
        expect(home.answerUserAction).not.toHaveBeenCalled();
        expect(field(screen)?.props.value).toBe(SECRET);
    });

    it('answers what is left when only the answer didn’t go through', async () => {
        const home = await arrange({ name: 'unanswered' });
        home.answerUserAction.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'session_not_found' }));
        const screen = await home.open();
        await paste(screen, SECRET);
        await pressKeep(screen);
        await settled(() => expect(text(screen, `${key}.failure`)).toBeTruthy());
        await pressKeep(screen);
        await settled(() => expect(home.answerUserAction).toHaveBeenCalledTimes(2));
        expect(home.secrets).toHaveLength(1);
    });

    it('says before anything is pasted that the Project doesn’t ask for the name yet, and still keeps the key', async () => {
        const home = await arrange({ name: 'undeclared', asksFor: ['MAIL_KEY'] });
        const screen = await home.open();
        await settled(() => expect(text(screen, `${key}.caution`)).toContain('SHOP_KEY'));
        expect(field(screen)?.props.value).toBe('');
        await paste(screen, SECRET);
        await pressKeep(screen);
        await settled(() => expect(home.answerUserAction).toHaveBeenCalledOnce());
    });

    it('says before anything is pasted that the Project already has a key under that name, and not about the one just given', async () => {
        const home = await arrange({ name: 'replaces' });
        home.answerUserAction.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'session_not_found' }));
        const first = await home.open();
        await settled(() => expect(home.state.inspected).toBeGreaterThan(0));
        expect(text(first, `${key}.caution`)).toBeNull();
        await paste(first, SECRET);
        await pressKeep(first);
        await settled(() => expect(text(first, `${key}.failure`)).toBeTruthy());
        expect(home.organization()?.value.environmentBindings?.bindings.SHOP_KEY).toBeDefined();
        expect(text(first, `${key}.caution`)).toBeNull();
        await first.unmount();

        const again = await home.open();
        await settled(() => expect(text(again, `${key}.caution`)).toContain('SHOP_KEY'));
        expect(field(again)?.props.value).toBe('');
        await paste(again, SECRET);
        await pressKeep(again);
        await settled(() => expect(home.secrets).toHaveLength(2));
    });

    it('asks in place first when the person wants to be asked, and leaves the pasted key when they say no', async () => {
        const home = await arrange({ name: 'ask-first' });
        await act(async () => { storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions: { 'secrets.shared.create': { approvalRequiredSurfaces: ['ui'] } } }) } }); });
        const screen = await home.open();
        await paste(screen, SECRET);
        await pressKeep(screen);
        const review = 'actions.confirmation-review.decision';
        await settled(() => expect(screen.findByTestId(`${review}-reject`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${review}-reject`);
        await settled(() => expect(keepOff(screen)).toBe(false));
        expect(field(screen)?.props.value).toBe(SECRET);
        expect(home.secrets).toEqual([]);
        await screen.pressByTestIdAsync(`${key}.keep`);
        await settled(() => expect(screen.findByTestId(`${review}-approve`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${review}-approve`);
        await settled(() => expect(home.answerUserAction).toHaveBeenCalledOnce());
    });

    it('says that it waits for the person’s approval instead of turning on', async () => {
        const home = await arrange({ name: 'approval' });
        askedElsewhere.add('projects.organization.update');
        const screen = await home.open();
        await paste(screen, SECRET);
        await pressKeep(screen);
        await settled(() => expect(screen.findByTestId(`${key}.approval`)).not.toBeNull());
        expect(screen.root.findAllByProps({ testID: `${key}.keep` }).some(node => node.props.loading === true)).toBe(false);
        expect(keepOff(screen)).toBe(true);
        expect(screen.getTextContent()).not.toContain(SECRET);
        expect(home.answerUserAction).not.toHaveBeenCalled();
    });

    describe.each([
        { by: 'a reply with its label', reply: 'The key for the shop’s list of products' },
        { by: 'a reply with its number', reply: '1' },
        { by: 'the question’s page' },
    ])('when its key choice is proposed by $by', ({ by, reply }) => {
        const openProposed = async (name: string) => {
            advised.text = reply ?? null;
            const home = await arrange({ name: `${name}-${by.length}` });
            const screen = await home.open();
            const form = retainQuestionForm({ serverId: home.serverId, accountId: 'owner' }, 'asking', { id: 'ask', turnId: 'turn-1', createdAt: 12 });
            if (!reply) await act(async () => form.update(current => applyPageProposal(current, normalizeAskUserQuestionInput(questionInput)!.questions[0]!, 0, { values: ['give'] }) ?? current));
            await settled(() => expect([...form.getState().selections.get(0) ?? []]).toEqual([0]));
            form.dispose();
            return { home, screen };
        };

        it('is not answered until the key is given in its row', async () => {
            const { home, screen } = await openProposed('proposed');
            const off = submitOff(screen);
            if (!off) await screen.pressByTestIdAsync('ask-user-question.submit');
            expect({ off, sent: home.answerUserAction.mock.calls.map(([sent]) => sent.answers) }).toEqual({ off: true, sent: [] });
            expect(field(screen)?.props.editable).toBe(true);

            await paste(screen, SECRET);
            await pressKeep(screen);
            await settled(() => expect(home.answerUserAction.mock.calls.map(([sent]) => sent.answers)).toEqual([{ key: ['give'] }]));
            expect(home.secrets).toHaveLength(1);
        });

        it('leaves the other choice to be picked and sent', async () => {
            const { home, screen } = await openProposed('other');
            await screen.pressByTestIdAsync('ask-user-question.option:0:1');
            expect(submitOff(screen)).toBe(false);
            await screen.pressByTestIdAsync('ask-user-question.submit');
            await settled(() => expect(home.answerUserAction.mock.calls.map(([sent]) => sent.answers)).toEqual([{ key: ['without'] }]));
            expect(home.secrets).toEqual([]);
        });
    });

    it('goes on through a renewed sign-in, with what was pasted', async () => {
        const home = await arrange({ name: 'renewed' });
        const screen = await home.open();
        await paste(screen, SECRET);
        await home.renewSignIn();
        expect(field(screen)?.props.value).toBe(SECRET);

        const saved = createDeferred<void>();
        home.saving.hold = saved.promise;
        await pressKeep(screen);
        await settled(() => expect(home.secrets).toHaveLength(1));
        await home.renewSignIn();
        await act(async () => { saved.resolve(); });
        // Either it goes on by itself, or the row says how far it came.
        await settled(() => expect(home.answerUserAction.mock.calls.length > 0 || Boolean(text(screen, `${key}.failure`))).toBe(true));
        if (home.answerUserAction.mock.calls.length === 0) await pressKeep(screen);
        await settled(() => expect(home.answerUserAction).toHaveBeenCalledOnce());
        expect(home.secrets).toHaveLength(1);
        expect(home.organization()?.value.environmentBindings?.bindings.SHOP_KEY?.revision).toBe(7);
    });

    it('counts a name that only the person’s own setup declares', async () => {
        const home = await arrange({ name: 'private-name', asksFor: ['MAIL_KEY'], privateNames: ['SHOP_KEY'] });
        // The question stays open, so its row is still there once the Project's setup has been read.
        home.state.refuseBinding = true;
        const screen = await home.open();
        await settled(() => expect(home.state.inspected).toBeGreaterThan(0));
        await paste(screen, SECRET);
        await pressKeep(screen);
        await settled(() => expect(text(screen, `${key}.failure`)).toBeTruthy());
        expect(text(screen, `${key}.note`)).toBeTruthy();
        expect(text(screen, `${key}.caution`)).toBeNull();
    });

    it('says that the Project could not be read, and leaves the field open', async () => {
        const home = await arrange({ name: 'unreadable' });
        home.state.refuseInspection = true;
        const screen = await home.open();
        await settled(() => expect(text(screen, `${key}.caution`)).toContain('SHOP_KEY'));
        expect(field(screen)?.props.editable).toBe(true);
        // What was pasted lives in the field alone: opened again, the question starts empty.
        await paste(screen, SECRET);
        await screen.unmount();
        expect(field(await home.open())?.props.value).toBe('');
    });

    it.each([
        { name: 'colleague', access: 'edit' as const },
        { name: 'no-project', path: '/home/owner/downloads' },
    ])('offers no field where the key can’t be given, and leaves the other choice: $name', async options => {
        const home = await arrange(options);
        const screen = await home.open();
        expect(text(screen, `${key}.note`)).toBeTruthy();
        expect(field(screen)).toBeUndefined();
        expect(screen.findByTestId(`${key}.keep`)).toBeNull();
        await screen.pressByTestIdAsync('ask-user-question.option:0:1');
        await screen.pressByTestIdAsync('ask-user-question.submit');
        await settled(() => expect(home.answerUserAction.mock.calls.map(([sent]) => sent.answers)).toEqual([{ key: ['without'] }]));
        expect(home.secrets).toEqual([]);
    });
});
