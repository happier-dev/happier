import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { InjectOptions } from 'fastify';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '../../../../ui/sources/dev/testkit/harness/syncSingletonLoader';
import { renderScreen as renderTestScreen } from '../../../../ui/sources/dev/testkit/render/renderScreen';
import { standardCleanup } from '../../../../ui/sources/dev/testkit/cleanup/standardCleanup';

const routeBoundary = vi.hoisted(() => ({ pathname: '/new', params: {} as Record<string, string> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('../../../../ui/sources/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => routeBoundary.pathname, params: () => routeBoundary.params }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('../../../../ui/sources/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        useWindowDimensions: () => ({ width: 1280, height: 844, scale: 1, fontScale: 1 }),
    });
});
vi.mock('../../../../ui/sources/components/ui/code/editor/CodeEditor', async () => (
    import('../../../../ui/sources/components/ui/code/editor/CodeEditor.native')
));
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('../../../../ui/sources/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
let sqlite: LightSqliteHarness;

beforeAll(async () => {
    sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-composer-conflict-', initAuth: false });
    await loadSyncSingletonForTests();
}, 120_000);
afterAll(async () => { await sqlite?.close(); });

it('opens and edits the saved Composer Workflow after a real Home create conflict, then arms it alongside the incumbent', async () => {
    const { captureActiveServerAccountScopeLifetime } = await import('../../../../ui/sources/sync/domains/scope/activeServerAccountScope');
    const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
        await import('../../../../ui/sources/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('../../../../ui/sources/sync/domains/server/serverRuntime');
    const { createRootLayoutFeaturesResponse } = await import('../../../../ui/sources/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('../../../../ui/sources/sync/api/capabilities/serverFeaturesClient');
    const { createPlainMachineRowFixture, createMachineFixture } = await import('../../../../ui/sources/dev/testkit/fixtures/machineFixtures');
    const { getStorage } = await import('../../../../ui/sources/sync/domains/state/storageStore');
    const { AppPaneProvider } = await import('../../../../ui/sources/components/appShell/panes/AppPaneProvider');
    const { ModalProvider } = await import('../../../../ui/sources/modal');
    const { AuthProvider } = await import('../../../../ui/sources/auth/context/AuthContext');
    const { AgentInput } = await import('../../../../ui/sources/components/sessions/agentInput');
    const { prepareSessionDraftPersistenceStorage } = await import('../../../../ui/sources/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    const { writeNewSessionDraft } = await import('../../../../ui/sources/sync/ops/sessionDrafts/sessionDraftRepository');
    const { buildNewSessionAuthoringDraftFromTempData } = await import('../../../../ui/sources/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
    const { createNewSessionPromptStore } = await import('../../../../ui/sources/components/sessions/new/hooks/screenModel/newSessionPromptStore');
    const { useNewSessionComposerDocument } = await import('../../../../ui/sources/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument');
    const { useNewSessionAutomationCreation } = await import('../../../../ui/sources/components/sessions/new/hooks/screenModel/useNewSessionAutomationCreation');
    const { NewSessionAutomationStatusLine } = await import('../../../../ui/sources/components/sessions/new/components/NewSessionAutomationStatusLine');
    const { getWorkflowDefinition } = await import('../../../../ui/sources/sync/domains/workflows/workflowDefinitionActions');
    const { WorkflowEditorRoute } = await import('../../../../ui/sources/components/workflows/screens/WorkflowEditorRoute');
    const { WorkflowEditorBody } = await import('../../../../ui/sources/components/workflows/screens/WorkflowEditorBody');
    const { router } = await import('expo-router');
    const accountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
    const definitionId = randomUUID();
    const incumbentWorkflowId = 'builtin:keep-going';
    const homeIdentity = await getOrCreateServerIdentityId();
    const serverUrl = 'https://composer-conflict-home.test';
    const serverId = await home.addHome({ name: 'Composer conflict Home', serverUrl, accountId, serverIdentityId: homeIdentity, currentAccount: true });
    const token = home.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('Expected the Home credential');

    await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
        const path = '/v3/automations';
        const response = await app.inject({ method: 'POST', url: path, headers: { 'x-test-user-id': accountId },
            payload: { automationId: definitionId, workflowDefinitionId: incumbentWorkflowId, name: 'Incumbent schedule',
                enabled: true, executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/incumbent', prompt: 'Incumbent prompt' }),
                assignments: [{ machineId }], triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()),
                    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 86_400_000 } } }],
            } });
        expect(response.statusCode, response.body).toBe(200);
        const readIncumbent = () => db.automation.findUniqueOrThrow({ where: { id: definitionId }, include: { triggers: true, assignments: true } });
        const incumbent = await readIncumbent();
        expect(incumbent).toMatchObject({ workflowDefinitionId: incumbentWorkflowId, enabled: true, triggers: [{ enabled: true }] });
        const createReplies: { status: number; body: unknown }[] = [];
        for (const endpoint of [`POST ${path}`, `POST ${path}/query`, `GET ${path}`, `GET ${path}/${definitionId}`]) {
            home.answer(serverId, endpoint, { select: async (input, request) => {
                const url = new URL(request.url);
                const method = (request.init?.method ?? 'GET') as InjectOptions['method'];
                const requestHeaders = Object.fromEntries(new Headers(request.init?.headers).entries());
                const reply = await app.inject({ method, url: url.pathname + url.search,
                    headers: { ...requestHeaders, 'x-test-user-id': accountId },
                    ...(method === 'POST' && input != null ? { payload: JSON.stringify(input) } : {}) });
                const body: unknown = reply.json();
                if (method === 'POST' && url.pathname === path) createReplies.push({ status: reply.statusCode, body });
                return { status: reply.statusCode, body };
            } });
        }
        const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        home.answer(serverId, 'POST /v1/machines/read-batch', { body: { results: [{ machineId, status: 'found',
            machine: createPlainMachineRowFixture({ id: machineId, accountId,
                machine: createMachineFixture({ id: machineId, accessClass: 'full' }) }) }] } });
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const credentials = { token };
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeIdentity, accountId,
            credentials, request: home.request });
        try {
            await (await import('../../../../ui/sources/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
            const applied = getActiveServerSnapshot();
            expect(applied.serverId).toBe(connection.serverId);
            publishAppliedActiveServerSnapshot(applied);
            primeServerFeaturesSnapshot({ serverId: connection.serverId, snapshot: { status: 'ready', features } });
            const scope = { serverId: connection.serverId, accountId };
            const machine = createMachineFixture({ id: machineId });
            getStorage().setState({ profileScope: scope, settingsScope: scope, isDataReady: true, isSessionDraftsReady: true,
                machines: { [machineId]: machine }, machineListByServerId: {} });

            async function renderScreen(element: React.ReactElement, options: Parameters<typeof renderTestScreen>[1]) {
                const screen = await renderTestScreen(<></>, { ...options, wrapper: ({ children }) => (
                    <AuthProvider initialCredentials={credentials}><ModalProvider>{children}</ModalProvider></AuthProvider>
                ) });
                await screen.update(element);
                return screen;
            }
            await prepareSessionDraftPersistenceStorage();
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime?.isCurrent()) throw new Error('Expected the signed-in Composer scope');
            const initial = { pendingAutomationId: definitionId, creationMode: 'composer', name: '', description: '', enabled: true,
                triggers: [{ clientId: '7dc5735c-2924-4a63-ae9a-bd025ab40fdd', definition: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } } }] } as const;
            const draftId = 'new-scheduled-draft';
            const promptStore = createNewSessionPromptStore('Original review');
            writeNewSessionDraft({ scope, draftId, patch: { text: promptStore.getPrompt() }, materializationIntent: 'userEdit' });
            const authoring = buildNewSessionAuthoringDraftFromTempData({ prompt: promptStore.getPrompt(), directory: '/repo',
                executionTarget: { kind: 'machine', target: { machineId, serverId: scope.serverId } },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } });
            const attachments = [] as const;
            const attachmentEntries = {};
            const canSubmitRef = { current: true };
            let submit: (() => Promise<void>) | undefined;
            let composerStatus: unknown;
            function ComposerRecovery() {
                const [draft, setDraft] = React.useState<import('../../../../ui/sources/sync/domains/automations/automationDraft').NewSessionAutomationDraft>(initial);
                const composerDocument = useNewSessionComposerDocument({ draftId, draftScope: scope, scopeKey: scope.accountId, promptStore,
                    persistedAttachments: attachments, composerAttachmentEntriesById: attachmentEntries, canSubmitRef, isSubmitting: false });
                const action = useNewSessionAutomationCreation({ availability: 'available', draft, setDraft, accountLifetime,
                    buildAuthoringDraft: () => authoring, readComposer: composerDocument.readCurrentDocumentSnapshot, composerDocument, router });
                submit = action.automationSubmit?.submit;
                composerStatus = action.status;
                return action.status ? <NewSessionAutomationStatusLine status={action.status} onOpen={action.openCreated}
                    onRetry={action.automationSubmit ? () => { void action.automationSubmit?.submit(); } : undefined} /> : null;
            }
            const screen = await renderScreen(<AppPaneProvider><ComposerRecovery /></AppPaneProvider>, {
                createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                    addEventListener: () => {}, removeEventListener: () => {}, scrollTo: () => {},
                    measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
            });
            try {
                if (!submit) throw new Error('Expected the Composer Create action');
                const firstRequest = home.requests.length;
                await act(submit);
                expect(createReplies, JSON.stringify({ status: composerStatus, requests: home.requests.slice(firstRequest).map(({ path, method }) => ({ path, method })) })).toEqual([{ status: 409, body: { error: 'automation_create_conflict' } }]);
                expect(await db.automation.count({ where: { accountId } })).toBe(1);
                expect(await readIncumbent()).toEqual(incumbent);
                const saved = await getWorkflowDefinition({ definitionId });
                expect(saved.definition.blocks[0]).toMatchObject({ document: { text: 'Original review' } });
                await act(async () => { promptStore.setPrompt('Unsubmitted composer edit'); });
                expect(screen.findHostByTestId('new-session-automation-open')).not.toBeNull();
                await screen.pressByTestIdAsync('new-session-automation-open');
                const href = vi.mocked(router.push).mock.calls.at(-1)?.[0];
                if (typeof href !== 'string') throw new Error('Expected the recovery control to open the saved Workflow');
                const destination = new URL(href, 'https://happier.invalid');
                expect(destination.pathname).toBe(`/workflows/${definitionId}`);
                expect(destination.searchParams.get('serverId')).toBe(homeIdentity);
                routeBoundary.pathname = destination.pathname;
                routeBoundary.params = { ...Object.fromEntries(destination.searchParams), id: decodeURIComponent(destination.pathname.split('/').at(-1)!) };
                await screen.update(<AppPaneProvider><WorkflowEditorRoute /></AppPaneProvider>);
                await waitForHomeGovernance(() => expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(1));
                const stepId = screen.findByType(WorkflowEditorBody).props.draftStore.get().blocks[0]?.id;
                if (!stepId) throw new Error('Expected the saved step');
                await screen.pressByTestIdAsync(`workflow-editor-step-${stepId}-summary-prompt`);
                const changePrompt = screen.findByType(AgentInput).props.onChangeText;
                if (!changePrompt) throw new Error('Expected the saved Workflow prompt to be editable');
                await act(async () => changePrompt('Corrected Workflow prompt'));
                const setProject = screen.findByType(WorkflowEditorBody).props.onChangeProjectTarget;
                if (!setProject) throw new Error('Expected the Workflow placement control');
                await act(async () => setProject({ machineId: machineId, directory: '/repo' }));
                if (!screen.findByTestId('workflow-editor-when-body')) {
                    await screen.pressByTestIdAsync('workflow-editor-when-caret');
                }
                await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-triggers-add')).not.toBeNull());
                await screen.pressByTestIdAsync('workflow-editor-triggers-add');
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-editor-triggers-add:schedule')).not.toBeNull());
                await screen.pressByTestIdAsync('workflow-editor-triggers-add:schedule');
                await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-new-trigger-popover-submit')?.props.disabled).toBe(false));
                await screen.pressByTestIdAsync('workflows-column-new-trigger-popover-submit');
                await screen.pressByTestIdAsync('workflow-editor-save');
                await waitForHomeGovernance(async () => expect(await db.automation.findMany({
                    where: { accountId, workflowDefinitionId: definitionId },
                    include: { triggers: true, assignments: true },
                })).toMatchObject([{
                    id: expect.not.stringMatching(definitionId), enabled: true,
                    triggers: [{ kind: 'schedule', enabled: true }],
                    assignments: [{ machineId, enabled: true }],
                }]));
                const corrected = await getWorkflowDefinition({ definitionId });
                expect(corrected.revision.bodyVersion).toBeGreaterThan(saved.revision.bodyVersion);
                expect(corrected.definition.blocks[0]).toMatchObject({ document: { text: 'Corrected Workflow prompt' } });
                expect(await readIncumbent()).toEqual(incumbent);
                expect(await db.automation.count({ where: { accountId } })).toBe(2);
                expect(await db.automationRun.count({ where: { accountId } })).toBe(0);
            } finally {
                await screen.unmount();
            }
        } finally {
            await standardCleanup();
            await connection.dispose();
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });
}, 90_000);

it('keeps the real Home SQL scheduling refusal through the Workflow save Action', async () => {
    sqlite.resetEnv({ HAPPIER_HOSTED_SQL_CONCURRENCY: '' });
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const view = await db.dataView.create({ data: {
        accountId: owner.id, viewArtifactId: randomUUID(), sourceKind: 'database_query',
        sourceRef: { kind: 'saved_database_query' }, revision: 2,
        hostedSourceCiphertext: Buffer.from('server-sealed-view'), rowLimit: 1000, outputBytesLimit: 65536,
    } });
    const homeIdentity = await getOrCreateServerIdentityId();
    const serverUrl = 'https://composer-sql-capacity-home.test';
    const serverId = await home.addHome({ name: 'SQL schedules Home', serverUrl, accountId: owner.id,
        serverIdentityId: homeIdentity, currentAccount: true });
    const token = home.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('Expected the Home credential');
    const { createRootLayoutFeaturesResponse } = await import('../../../../ui/sources/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('../../../../ui/sources/sync/api/capabilities/serverFeaturesClient');
    const { captureActiveServerAccountScopeLifetime } = await import('../../../../ui/sources/sync/domains/scope/activeServerAccountScope');
    const { addWorkflowTrigger } = await import('../../../../ui/sources/sync/domains/workflows/workflowTriggerActions');
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true }, automations: { enabled: true } } });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    await home.setActionPolicy(serverId, ['workflow.trigger.add'], 'ui', 'allowed');

    await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
        const creates: { status: number; body: unknown }[] = [];
        home.answer(serverId, 'POST /v3/automations', { select: async (input, request) => {
            const url = new URL(request.url);
            const reply = await app.inject({ method: 'POST', url: url.pathname + url.search,
                headers: { ...Object.fromEntries(new Headers(request.init?.headers).entries()), 'x-test-user-id': owner.id },
                payload: JSON.stringify(input) });
            const response = { status: reply.statusCode, body: reply.json() as unknown };
            creates.push(response);
            return response;
        } });
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeIdentity, accountId: owner.id,
            credentials: { token }, request: home.request });
        try {
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected the installed Account scope');
            const result = await addWorkflowTrigger({ observationOnly: { kind: 'observationOnly' },
                cloudDataView: { dataViewId: view.id, revision: view.revision },
                trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '15 8 * * *', everyMs: null, timezone: 'UTC' } },
            }, { accountLifetime, context: { actionRequestId: randomUUID() } }).catch(error => error);
            expect(creates, `${result instanceof Error ? result.stack : ''} ${JSON.stringify(result)}`).toEqual([{ status: 400, body: { error: 'hosted_sql_concurrency_unavailable' } }]);
            expect(await db.automation.count({ where: { accountId: owner.id } })).toBe(0);
            expect(result).toMatchObject({ rawCode: 'hosted_sql_concurrency_unavailable' });
        } finally {
            await connection.dispose();
        }
    });
});

it('reopens a rescheduled backup from Home without changing another Project’s schedule', async () => {
    const { createDeploymentActions } = await import('../../../../ui/sources/components/projects/deployments/deploymentActions');
    const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { createPlainMachineRowFixture } = await import('../../../../ui/sources/dev/testkit/fixtures/machineFixtures');
    const { createRootLayoutFeaturesResponse } = await import('../../../../ui/sources/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('../../../../ui/sources/sync/api/capabilities/serverFeaturesClient');
    const { captureActiveServerAccountScopeLifetime } = await import('../../../../ui/sources/sync/domains/scope/activeServerAccountScope');
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
    const homeIdentity = await getOrCreateServerIdentityId();
    const serverUrl = 'https://backup-schedule-home.test';
    const serverId = await home.addHome({ name: 'Backup schedule Home', serverUrl, accountId, serverIdentityId: homeIdentity, currentAccount: true });
    const token = home.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('Expected the Home credential');
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true }, automations: { enabled: true } } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    home.answer(serverId, `GET /v1/machines/${machineId}`, {
        body: { machine: { ...createPlainMachineRowFixture({ id: machineId, accountId }), accessClass: 'full' } },
    });

    await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
        const forward = { select: async (input: unknown, request: { url: string; init?: RequestInit }) => {
            const { pathname, search } = new URL(request.url);
            const reply = await app.inject({ method: (request.init?.method ?? 'GET') as InjectOptions['method'],
                url: pathname + search, headers: { ...Object.fromEntries(new Headers(request.init?.headers)), 'x-test-user-id': accountId },
                ...(input == null ? {} : { payload: JSON.stringify(input) }) });
            return { status: reply.statusCode, body: reply.json() as unknown };
        } };
        home.answer(serverId, 'POST /v3/automations', forward);
        home.answer(serverId, 'POST /v3/automations/query', forward);
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeIdentity, accountId,
            credentials: { token }, request: home.request });
        try {
            primeServerFeaturesSnapshot({ serverId: connection.serverId, snapshot: { status: 'ready', features } });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the backup authoring Account');
            const openProject = (id: string, projectSourceId: string) => {
                const header = createDeploymentEnvironmentHeaderV1({ id, projectSourceId, serverId: homeIdentity,
                    controllerMachineId: machineId, runtimeTargetLinkId: undefined });
                return { environment: { ...header, capabilities: { ...header.capabilities, manage: false } },
                    actions: createDeploymentActions(lifetime, projectSourceId) };
            };
            const appProject = openProject('app-environment', 'app-project');
            const otherProject = openProject('other-environment', 'other-project');
            const at = (scheduleExpr: string) => ({ kind: 'cron' as const, scheduleExpr, everyMs: null, timezone: 'Europe/Amsterdam' });
            const { set: added } = await appProject.actions.addBackupSchedule({ environment: appProject.environment,
                controllerMachineId: machineId, schedule: at('0 2 * * *') });
            const { set: other } = await otherProject.actions.addBackupSchedule({ environment: otherProject.environment,
                controllerMachineId: machineId, schedule: at('20 6 * * *') });
            const { automationId } = added;
            const triggerId = added.triggers[0]!.id;
            home.answer(serverId, `/v3/automations/${automationId}`, forward);
            home.answer(serverId, `/v3/automations/${automationId}/triggers`, forward);
            const readTrigger = (id: string) => db.automationTrigger.findUniqueOrThrow({ where: { id } });
            const before = await readTrigger(triggerId);
            expect(before).toMatchObject({ scheduleExpr: '0 2 * * *', nextRunAt: expect.any(Date) });
            const otherBefore = await readTrigger(other.triggers[0]!.id);

            await appProject.actions.changeBackupSchedule({ environmentId: appProject.environment.id, automationId, triggerId,
                schedule: at('45 4 * * *') });
            const changed = await readTrigger(triggerId);
            expect(changed).toMatchObject({ enabled: true, scheduleExpr: '45 4 * * *', nextRunAt: expect.any(Date) });
            expect(changed.nextRunAt).not.toEqual(before.nextRunAt);
            await expect(appProject.actions.backupScheduleSets({ environmentId: appProject.environment.id })).resolves.toMatchObject([
                { automationId, triggers: [{ id: triggerId, schedule: { scheduleExpr: '45 4 * * *' } }] },
            ]);
            expect(await readTrigger(otherBefore.id)).toEqual(otherBefore);
        } finally {
            await standardCleanup();
            await connection.dispose();
        }
    });
}, 90_000);
