import * as React from 'react';
import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import type { WorkflowResultContract } from '@happier-dev/protocol/workflows/workflowV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { normalizePluginActionInputHintsV2, overlayPluginActionAuthoredInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectedActionV2Schema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { EXECUTION_RUN_STOP_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SECRET_REQUEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { databaseActionMetadata } from '@happier-dev/plugin-sdk/actions';
import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { formatQualifiedPluginActionId, pluginActionDeclarationRequiresConfirmationForInput } from '@happier-dev/protocol/plugins/actions/invocation';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ReviewEngineInventorySchema } from '@happier-dev/protocol/reviews/reviewEngines';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { WorkflowDefinitionArtifactBodyV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows';
import { readWorkflowActionOutputRefusalV1 } from '@happier-dev/protocol/workflows/workflowActionOutputRefusalV1';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { validateExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useWorkflowDeviceDraft } from '../screens/useWorkflowDeviceDraft';
import { resolveWorkflowActionFieldBinding } from '../../../../../cli/src/daemon/workflows/input';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture, createWorkflowRunRecentSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } from '@/text/i18n';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { resolveWorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { useWorkflowEditorHistory } from './useWorkflowEditorHistory';
import { completeWorkflowActionInputs } from './completeWorkflowActionInputs';
import { createWorkflowEditorReadable, useControlledWorkflowEditorDraftStore } from './workflowEditorDraftStore';

// Only native RPC, HTTP, credentials and platform rendering leave the process.
// Action admission, plugin discovery, codecs, scope and editor history stay real.
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async (importOriginal) => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const actual = await importOriginal<typeof import('@/text')>();
    return {
        ...createTextModuleMock({
            // Keep the How-and-where Agent clause readable in the binding tests.
            translate: (key: string, params?: Record<string, unknown>) => actual.getPreferredLanguage() === 'de'
                ? Reflect.apply(actual.t, undefined, [key, params])
                : key.startsWith('workflows.page.sections.howWhere') ? `${key}|agent=${params?.agent === null ? 'none' : String(params?.agent)}`
                    : key === 'workflows.issue.fieldInvalid' ? `${key}|${params?.field}` : key,
        }),
        getTranslationValue: actual.getTranslationValue,
        preloadTranslations: actual.preloadTranslations,
        usePreferredLanguage: actual.usePreferredLanguage,
    };
});
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
// Native/web portals are a platform boundary; retain the real menu and selection logic.
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' });
});

const child = createWorkflowDefinitionFixture({ inputs: [{ name: 'topic', valueType: 'string', required: true }],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
const definition = createWorkflowDefinitionFixture({ roles: [{ roleId: 'local_builder', name: 'Builder',
    instructions: roleInstructionsFromTextV1('Build carefully'), runsAs: { kind: 'session' }, workspaceWrites: 'deny' }] });
let harness: Awaited<ReturnType<typeof loadHarness>>;
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { resetWorkflowLibraryReadsForTests } = await import('../library/workflowLibraryReads');
const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
const { WorkflowHowAndWhereCard } = await import('./WorkflowHowAndWhereCard');
let serverId: string;

function childProjection(localId = 'child') {
    return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
        projection: { v: 2, generation: 1,
            installedPackagesById: { 'example.tools': { id: 'example.tools', displayName: 'Example tools', version: '1.0.0',
                enabled: true, source: { kind: 'path', locator: '/plugins/example.tools' } } },
            familiesById: { workflows: { family: 'workflows', entriesById: {
            [`example.tools/${localId}`]: { id: `example.tools/${localId}`, pluginId: 'example.tools',
                pluginVersion: '1.0.0', definition: { id: localId, title: 'Plugin child', definition: child } },
        } } }, actionsById: {} } });
}

async function switchAccount(accountId: string) {
    await home.switchAccount(serverId, accountId);
    getStorage().setState({ profileScope: { serverId, accountId } });
}
async function loadHarness() {
    return { ...(await import('./WorkflowInspector')), ...(await import('./WorkflowNestedWorkflowBlockEditor')),
        ...(await import('./WorkflowActionBlockEditor')) };
}
beforeAll(async () => { await loadSyncSingletonForTests(); harness = await loadHarness(); }, 300_000);
beforeEach(async () => {
    await home.reset();
    serverId = await home.addHome({ name: 'Editor bindings', serverUrl: 'https://editor-bindings.test', accountId: 'account-a' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    getStorage().setState({ profileScope: { serverId, accountId: 'account-a' } });
    // Publish through the same Home-scoped inventory owner as the live Machine list.
    await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [createMachineFixture({ id: 'machine-a', activeAt: Date.now(),
        access: createPlainMachineRowFixture({ id: 'machine-a', accountId: 'account-a' }).access })]);
    clearDaemonMergedProjectionCacheForTests(); resetWorkflowLibraryReadsForTests();
    machineRpc.mockReset();
    machineRpc.mockResolvedValue(childProjection());
    home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
});
afterEach(async () => { await standardCleanup(); resetWorkflowLibraryReadsForTests(); await home.reset(); });

describe('workflow editor declared bindings', () => {
    it('reads the last run from the library summaries alone, once More settings is open', async () => {
        const definitionId = '00000000-0000-4000-8000-000000000029';
        const run = createWorkflowRunSummaryFixture({ id: 'recent-first', ownerAccountId: 'account-a', machineId: 'machine-a',
            sourceArtifactId: definitionId, workflowCustodyState: null });
        const recent = [createWorkflowRunRecentSummaryFixture({ runId: run.id, state: run.state })];
        const requests: string[] = [];
        home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Missing operation');
            requests.push(String(input.operation));
            if (input.operation !== 'summaries') throw new Error('The last run must not acquire Run details');
            return { body: { summaries: [{ sourceArtifactId: definitionId,
                lastRun: { ...recent[0], canEdit: true, createdAt: run.createdAt, startedAt: run.createdAt, finishedAt: null },
                recent, needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [] } };
        } });
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'recent-rows', name: 'Review changes', definition });
        const screen = await renderScreen(<WorkflowMoreSettings draftStore={createWorkflowEditorReadable(draft)} onChange={() => {}}
            documentEditable authoringFacts={undefined} workflowDefinitionId={definitionId} testIDPrefix="rows" />);
        // Closed, the last run is not read at all.
        expect(requests).toEqual([]);
        await screen.pressByTestIdAsync('rows-more-settings-toggle');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.runState.running'));
        expect(requests).toEqual(['summaries']);
    });
    it.each(['queued', 'running', 'succeeded'] as const)('says beside when it runs that a Run is under way, open or closed (%s)', async state => {
        const definitionId = '00000000-0000-4000-8000-000000000030';
        const run = createWorkflowRunSummaryFixture({ id: 'under-way', ownerAccountId: 'account-a', state, sourceArtifactId: definitionId });
        const recent = [createWorkflowRunRecentSummaryFixture({ runId: run.id, state })];
        const answered = vi.fn();
        home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: () => {
            answered();
            return { body: { summaries: [{ sourceArtifactId: definitionId,
                lastRun: { ...recent[0], canEdit: true, createdAt: run.createdAt, startedAt: run.createdAt, finishedAt: null },
                recent, needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [] } };
        } });
        const { WorkflowWhenItRunsCard } = await import('./WorkflowWhenItRunsCard');
        const card = (expanded: boolean) => <WorkflowWhenItRunsCard workflowDefinitionId={definitionId} summary="No more occurrences"
            expanded={expanded} onExpandedChange={() => {}} testIDPrefix="page">{null}</WorkflowWhenItRunsCard>;
        const screen = await renderScreen(card(true));
        const word = `workflows.runState.${state}`;
        const shown = state !== 'succeeded';
        await waitForHomeGovernance(() => expect(answered).toHaveBeenCalledTimes(1));
        await waitForHomeGovernance(() => expect(screen.getTextContent().includes(word)).toBe(shown));
        await screen.update(card(false));
        expect(screen.getTextContent().includes(word)).toBe(shown);
        expect(screen.getTextContent()).toContain('No more occurrences');
    });
    it('offers the chosen Agent\'s connected service among Who runs it', async () => {
        const claude = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
        const base = buildWorkflowEditorDraftFromDefinition({ draftId: 'services', name: 'Workflow', definition });
        const draft = { ...base, defaults: { ...base.defaults, agentTarget: claude } };
        const screen = await renderScreen(<WorkflowHowAndWhereCard draftStore={createWorkflowEditorReadable(draft)} onChange={() => {}}
            documentEditable showsWorkflowAgent accountLifetime={null} whereRef={React.createRef()}
            projectTarget={null} machineName={null} projectMachines={undefined} onChangeProjectTarget={undefined}
            executionTarget={undefined} runAsTargets={undefined} onChangeExecutionTarget={undefined}
            authoringFacts={{
                agentTargets: [{ id: 'agent:happier.agent.claude/claude', label: 'Claude Code', target: claude, agentId: 'claude',
                    connectedAccounts: [{ service: { pluginId: 'happier.connect.github', localId: 'github' }, purpose: 'auth' }] }],
                connectedServices: { serverId },
            }}
            expanded onExpandedChange={() => {}} testIDPrefix="services" />);
        // The composer's own four: the engine, Connected Services, permissions and approvals, as field selects.
        expect(screen.findByTestId('services-header-engine-connectedServices-unavailable')).toBeNull();
        expect(screen.findByTestId('services-header-engine-agentTarget')).not.toBeNull();
        expect(screen.findByTestId('services-header-engine-permissionMode')).not.toBeNull();
    });
    it('reads no run history for an unsaved workflow', async () => {
        const requests: string[] = [];
        home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: input => {
            requests.push(String((input as { operation?: unknown }).operation));
            return { body: { summaries: [], remainingSourceArtifactIds: [] } };
        } });
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'recent', name: 'Review changes', definition });
        const screen = await renderScreen(<WorkflowMoreSettings draftStore={createWorkflowEditorReadable(draft)} onChange={() => {}}
            documentEditable authoringFacts={undefined} testIDPrefix="recent" />);
        await screen.pressByTestIdAsync('recent-more-settings-toggle');
        expect(screen.findByTestId('recent-more-settings-last-run')).toBeNull();
        expect(requests).toEqual([]);
    });
    it('names a built-in child without reading saved or plugin inventories', async () => {
        const builtin = (await import('../presentation/workflowReferenceOptions')).listBuiltinWorkflowReferenceOptions()[0]!;
        const block = { kind: 'workflow' as const, id: 'builtin', workflowRef: builtin.ref, input: {} };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'builtin', name: 'Parent',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const screen = await renderScreen(<harness.WorkflowNestedWorkflowBlockEditor block={block} draft={draft}
            ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={() => {}} testIDPrefix="editor" />);
        expect(screen.getTextContent()).toContain(builtin.title);
        expect(home.requests.filter(request => new URL(request.path, request.serverUrl).pathname === '/v1/artifacts')).toHaveLength(0);
        expect(machineRpc).not.toHaveBeenCalled();
    });
    it('uses the German built-in input title on a nested workflow binding', async () => {
        await preloadTranslations('de');
        const priorLanguage = getPreferredLanguage();
        setPreferredLanguageFromSettings('de');
        try {
            const block = { kind: 'workflow' as const, id: 'review', workflowRef: 'builtin:review-and-converge', input: {} };
            const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'review', name: 'Parent',
                definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
            const screen = await renderScreen(<harness.WorkflowNestedWorkflowBlockEditor block={block} draft={draft}
                ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={() => {}} testIDPrefix="editor" />);
            try {
                expect(screen.getTextContent()).toContain('Prüfende Agenten');
            } finally {
                await screen.unmount();
            }
        } finally {
            setPreferredLanguageFromSettings(priorLanguage);
        }
    });
    it('says that a plugin Action needs a computer without blaming private content', async () => {
        const block = { kind: 'action' as const, id: 'missing', actionId: 'example.tools/actions/missing', input: {} };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'missing', name: 'Missing Action',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            editable={false} ordinal={1} total={1} actions={[]} onSelect={() => {}}
            onChangeBlock={() => {}} testIDPrefix="editor" />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionNeedsComputer'));
        expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionNotInCatalog');
        expect(screen.getTextContent()).not.toContain('workflows.contentUnavailable');
    });
    it('authors command delivery for a secret request without an answer field', async () => {
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'secret', actionId: SECRET_REQUEST_ACTION_ID_V1,
            input: { purpose: { kind: 'literal', value: 'Deploy with the requested credential' } } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'secret', name: 'Request access',
            definition: createWorkflowDefinitionFixture({ blocks: [initial] }) });
        const changed = vi.fn<(block: WorkflowActionLeafV1) => void>();
        function Editor() {
            const [block, setBlock] = React.useState(initial);
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={1}
                actions={[]} onSelect={() => {}} onChangeBlock={next => { setBlock(next); changed(next); }} testIDPrefix="editor" />;
        }
        const screen = await renderScreen(<Editor />);
        await screen.pressByTestIdAsync('editor-action-secret-field-delivery-set');
        await act(async () => screen.changeTextByTestId('editor-action-secret-field-delivery-literal:delivery.variable', 'API_TOKEN'));
        expect(changed.mock.lastCall?.[0].input).toEqual({ ...initial.input,
            delivery: { kind: 'literal', value: { kind: 'session_commands', variable: 'API_TOKEN' } } });
        expect(screen.findByTestId('editor-action-secret-field-value')).toBeNull();
    });
    it('folds what the trigger already answers and leaves what the person decides in view', async () => {
        const event = { pluginId: 'happier.host', localId: 'question' };
        const block: WorkflowActionLeafV1 = { kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
            sessionId: { kind: 'origin_session_id' }, requestId: { kind: 'trigger_event', event, path: ['requestId'] },
            reason: { kind: 'trigger_event', event, path: ['reason'] }, decision: { kind: 'literal', value: 'approve' } } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'answer', name: 'Answer',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const props = { block, draft, selected: true, ordinal: 1, total: 1, actions: [], onSelect: () => {}, onChangeBlock: () => {}, testIDPrefix: 'editor' };
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor {...props} />);
        const row = (key: string) => screen.findByTestId(`editor-action-answer-field-${key}`);
        expect([row('sessionId'), row('requestId')]).toEqual([null, null]);
        expect(row('reason')).not.toBeNull();
        expect(row('decision')).not.toBeNull();
        await screen.pressByTestIdAsync('editor-action-answer-more-settings');
        expect(row('requestId')).not.toBeNull();
        // One that no longer fits is never hidden.
        const refused = await renderScreen(<harness.WorkflowActionBlockEditor {...props} fieldIssues={{ requestId: 'No longer available' }} />);
        expect(refused.findByTestId('editor-action-answer-field-requestId')).not.toBeNull();
        expect(refused.findByTestId('editor-action-answer-field-sessionId')).toBeNull();
    });
    it('removes a previously bound optional Side Question flag from a Stop a run step', async () => {
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        const run = { sessionId: { kind: 'literal', value: 'session-a' }, runId: { kind: 'literal', value: 'run-a' } } as const;
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'stop', actionId: EXECUTION_RUN_STOP_ACTION_ID_V1,
            input: { ...run, sideQuestion: { kind: 'literal', value: true } } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'stop', name: 'Stop a run',
            definition: createWorkflowDefinitionFixture({ blocks: [initial] }) });
        const changed = vi.fn<(block: WorkflowActionLeafV1) => void>();
        function Editor() {
            const [block, setBlock] = React.useState(initial);
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={1}
                actions={[]} onSelect={() => {}} onChangeBlock={next => { setBlock(next); changed(next); }} testIDPrefix="editor" />;
        }
        const screen = await renderScreen(<Editor />);
        const row = 'editor-action-stop-field-sideQuestion';
        expect(screen.findByTestId(row)).not.toBeNull();
        await chooseDropdownMenuItem(screen, `${row}-input-0-actions`, 'remove');
        expect(changed.mock.lastCall?.[0].input).toEqual(run);
    });
    it('sets an ordinary switch to off, the value it shows', async () => {
        const block: WorkflowActionLeafV1 = { kind: 'action', id: 'connect', actionId: 'providers.connections.create_contribution', input: {} };
        const changed = vi.fn<(block: WorkflowActionLeafV1) => void>();
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'connect', name: 'Connect',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={1}
            actions={[]} onSelect={() => {}} onChangeBlock={changed} testIDPrefix="editor" />);
        await screen.pressByTestIdAsync('editor-action-connect-more-settings');
        await screen.pressByTestIdAsync('editor-action-connect-field-enable-set');
        expect(changed.mock.lastCall?.[0].input.enable).toEqual({ kind: 'literal', value: false });
    });

    it('offers a switch that can only be on, and leaves it out again when it is switched off', async () => {
        const { HappierToggle } = await import('@happier-dev/plugin-ui/presentation');
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'teardown', actionId: 'deployments.teardown',
            input: { reason: { kind: 'literal', value: 'manual' } } };
        const changed = vi.fn<(block: WorkflowActionLeafV1) => void>();
        function Editor() {
            const [block, setBlock] = React.useState(initial);
            const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'teardown', name: 'Take down',
                definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={1}
                actions={[]} onSelect={() => {}} onChangeBlock={next => { setBlock(next); changed(next); }} testIDPrefix="editor" />;
        }
        const screen = await renderScreen(<Editor />);
        const row = 'editor-action-teardown-field-removeEnvironment';
        await screen.pressByTestIdAsync('editor-action-teardown-more-settings');
        await screen.pressByTestIdAsync(`${row}-set`);
        expect(changed.mock.lastCall?.[0].input.removeEnvironment).toEqual({ kind: 'literal', value: true });
        const toggle = screen.findAllByType(HappierToggle).find(node => node.props.value === true);
        await act(async () => toggle?.props.onChange(false));
        expect(changed.mock.lastCall?.[0].input).toEqual(initial.input);
        expect(screen.findByTestId(`${row}-set`)).not.toBeNull();
    });
    it('runs a reopened conflict-list step with a numeric limit and no cursor', async () => {
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'conflicts', actionId: 'workspace.sync.conflicts.list',
            input: {
                controllerMachineId: { kind: 'literal', value: 'machine-a' },
                relationshipId: { kind: 'literal', value: 'linked-folders' },
            } };
        let saved = initial;
        function Editor({ block: initialBlock }: { block: WorkflowActionLeafV1 }) {
            const [block, setBlock] = React.useState(initialBlock);
            const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'conflicts', name: 'List conflicts',
                definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={1}
                actions={[]} onSelect={() => {}} onChangeBlock={next => { saved = next; setBlock(next); }} testIDPrefix="editor" />;
        }
        const field = 'editor-action-conflicts-field-limit';
        const first = await renderScreen(<Editor block={initial} />);
        if (!first.findByTestId(`${field}-set`)) {
            await first.pressByTestIdAsync('editor-action-conflicts-more-settings');
        }
        await first.pressByTestIdAsync(`${field}-set`);
        const inputTestId = first.findByTestId(`${field}-literal`) ? `${field}-literal` : `${field}-text`;
        await act(async () => first.changeTextByTestId(inputTestId, '25'));
        await first.unmount();

        const stored = JSON.stringify({ kind: 'workflow-definition.v1', definition: createWorkflowDefinitionFixture({ blocks: [saved] }) });
        const reopened = WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(stored)).definition.blocks[0];
        if (reopened?.kind !== 'action') throw new Error('Expected the saved Action block');
        const screen = await renderScreen(<Editor block={reopened} />);
        expect((screen.findByTestId(`${field}-literal`) ?? screen.findByTestId(`${field}-text`))?.props.value).toBe('25');

        const unexpectedReference = async () => { throw new Error('This step uses literal inputs'); };
        const spec = getActionSpec('workspace.sync.conflicts.list');
        const entries = await Promise.all(Object.entries(reopened.input).map(async ([name, binding]) => [
            name, await resolveWorkflowActionFieldBinding(binding, {
                inputs: {}, resolveResult: unexpectedReference, resolveWorkspace: unexpectedReference,
            }),
        ] as const));
        expect(spec.inputSchema.parse(Object.fromEntries(entries))).toEqual({
            controllerMachineId: 'machine-a', relationshipId: 'linked-folders', limit: 25,
        });
    });
    it('reads input-bound fields as their own rows, with no summary line repeating them', async () => {
        const block = { kind: 'action' as const, id: 'verify', actionId: 'machines.command.run', input: {
            command: { kind: 'literal' as const, value: 'echo hi' },
            env: { kind: 'input' as const, name: 'backupTarget', path: ['environmentId'] },
            cwd: { kind: 'input' as const, name: 'backupTarget', path: ['machineId'] },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'verify', name: 'Verify',
            definition: createWorkflowDefinitionFixture({ blocks: [block], inputs: [
                { name: 'backupTarget', valueType: 'json', required: true },
            ] }) });
        const props = { block, draft, ordinal: 1, total: 1, actions: [], onSelect: () => {}, onChangeBlock: () => {}, testIDPrefix: 'editor' };
        const atRest = await renderScreen(<harness.WorkflowActionBlockEditor {...props} />);
        expect(atRest.findByTestId('editor-action-verify-field-env')).not.toBeNull();
        expect(atRest.findByTestId('editor-action-verify-field-cwd')).not.toBeNull();
        expect(atRest.findByTestId('editor-action-verify-field-command')).not.toBeNull();
        expect(atRest.findByTestId('editor-action-verify-asks')).toBeNull();
        const selected = await renderScreen(<harness.WorkflowActionBlockEditor {...props} selected />);
        expect(selected.findByTestId('editor-action-verify-asks')).toBeNull();
        expect(selected.findByTestId('editor-action-verify-field-env')).not.toBeNull();
    });

    it.each(['title', 'message'] as const)('warns when Notify me %s gets a whole object or list', async field => {
        const whole: Extract<WorkflowActionLeafV1['input'][string], { kind: 'result' }> = {
            kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [],
        };
        const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
        const token = formatInlineReferenceTokenV1({ label: 'Check', ref });
        const prefixed = { kind: 'text' as const, document: {
            text: `Done: ${token}`, references: [{ kind: MENTION_KIND_V1.workflowInput, ref, label: 'Check', token }],
        }, input: [whole] };
        const render = async (output: WorkflowResultContract | undefined, value: typeof whole | typeof prefixed = whole) => {
            const block = { kind: 'action' as const, id: 'tell', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, input: {
                message: { kind: 'literal' as const, value: 'Done' }, [field]: value,
            } };
            const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'tell', name: 'Tell me',
                definition: createWorkflowDefinitionFixture({ blocks: [
                    { kind: 'code', id: 'check', name: 'Check', input: [], code: 'return {};', ...(output === undefined ? {} : { output }) }, block,
                ] }) });
            const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={2}
                actions={[]} onSelect={() => {}} onChangeBlock={() => {}} testIDPrefix="editor" />);
            return screen.findByTestId(`editor-action-tell-field-${field}-issue`);
        };
        const named: WorkflowResultContract = { kind: 'json', schema: { type: 'object',
            properties: { folder: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } } } };
        const issue = await render(named);
        expect(issue?.props.children).toBe('workflows.page.blocks.oneValueOnly');
        expect(await render({ kind: 'json', schema: { type: 'array', items: { type: 'string' } } })).not.toBeNull();
        expect(await render(named, { ...whole, path: ['files'] })).not.toBeNull();
        expect(await render(named, { ...whole, path: ['folder'] })).toBeNull();
        expect(await render(named, prefixed)).toBeNull();
        expect(await render(undefined)).toBeNull();
    });

    it('shows a saved Task graph as a Plan list and leaves its JSON editable', async () => {
        const block = { kind: 'action' as const, id: 'phase', actionId: INTERNAL_TASK_CREATE_ACTION_ID_V1, input: {
            plan: { kind: 'literal' as const, value: { kind: 'workflow', title: 'Release checklist',
                tasks: [{ id: 'build', title: 'Build binaries', howTested: 'Check the logs' }] } },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'phase', name: 'Release checklist',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={() => {}} testIDPrefix="editor" selected />);
        const list = screen.tree.root.findAll(node => node.props.accessibilityRole === 'list')[0]!;
        expect(list.findAll(node => node.props.children === 'Build binaries').length).toBeGreaterThan(0);
        expect(screen.findByTestId('editor-action-phase-field-plan')).not.toBeNull();
        expect(screen.findByTestId('editor-action-phase-field-fields')).toBeNull();
    });

    it('keeps unset optional fields behind one more-settings control until asked for', async () => {
        const block = { kind: 'action' as const, id: 'quiet', actionId: 'machines.command.run', input: {
            command: { kind: 'literal' as const, value: 'echo hi' },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'quiet', name: 'Quiet',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const props = { block, draft, ordinal: 1, total: 1, actions: [], onSelect: () => {}, onChangeBlock: () => {}, testIDPrefix: 'editor' };
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor {...props} selected />);
        // What is set (and anything required) stays; an option nobody set waits behind one control.
        expect(screen.findByTestId('editor-action-quiet-field-command')).not.toBeNull();
        expect(screen.findByTestId('editor-action-quiet-field-env')).toBeNull();
        expect(screen.findByTestId('editor-action-quiet-more-settings')).not.toBeNull();
        await screen.pressByTestIdAsync('editor-action-quiet-more-settings');
        expect(screen.findByTestId('editor-action-quiet-field-env')).not.toBeNull();
        // A reader never sees the control: unset fields already say nothing there.
        const reading = await renderScreen(<harness.WorkflowActionBlockEditor {...props} editable={false} />);
        expect(reading.findByTestId('editor-action-quiet-more-settings')).toBeNull();
        // A resting card reads what is set; the disclosure belongs to the selected step (round 1116 S6).
        const resting = await renderScreen(<harness.WorkflowActionBlockEditor {...props} />);
        expect(resting.findByTestId('editor-action-quiet-more-settings')).toBeNull();
        expect(resting.findByTestId('editor-action-quiet-field-command')).not.toBeNull();
    });

    it('admits SQL typed into a manually added step on demand and on a schedule, including a bound write', async () => {
        const { addWorkflowEditorBlock } = await import('./WorkflowBlockListEditor');
        const { HappierChoiceField } = await import('@happier-dev/plugin-ui/presentation');
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        const { findTestInstanceByTypeContainingText, pressTestInstanceAsync } = await import('@/dev/testkit/render/renderScreen');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { resolvePluginProjectedActionPresentation } = await import('@/sync/domains/plugins/ui/actionPresentation');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const { teamSummaryFixture } = await import('@/dev/testkit/fixtures/teamFixtures');
        const machineId = 'machine-a';
        const serverIdentityId = 'srv_sql_workflow';
        serverId = await home.addHome({ name: 'SQL Workflow', serverUrl: 'https://sql-workflow.test', serverIdentityId,
            accountId: 'account-a', currentAccount: true, active: true, teamsEnabled: true });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: { serverId, accountId: 'account-a' } });
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [createMachineFixture({ id: machineId, activeAt: Date.now(),
            access: createPlainMachineRowFixture({ id: machineId, accountId: 'account-a' }).access })]);
        const teamId = 'platform-team';
        home.answer(serverId, '/v1/teams/list', { select: raw => {
            const more = (raw as { cursor?: string }).cursor === 'next-teams';
            const ids = more ? ['app-team', 'ops-team'] : [teamId, 'data-team'];
            return { body: { items: ids.map(id => teamSummaryFixture({ id })), nextCursor: more ? null : 'next-teams' } };
        } });
        const personal = { kind: 'connection', ownerAccountId: 'account-a', connectionId: 'fixture' } as const;
        const target = { kind: 'connection', ownerAccountId: 'account-b', connectionId: 'fixture' } as const;
        const connections = [
            { ...createDatabaseDescriptorV1Fixture(), target: personal, label: 'Personal reporting' },
            { ...createDatabaseDescriptorV1Fixture(), target, label: 'Shared warehouse' },
        ];
        const readId = databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1);
        const readMetadata = databaseActionMetadata[DATABASE_TARGETS_LIST_ACTION_ID_V1];
        const executionOrigin = { serverIdentityId, materializationRef: { machineId,
            pluginId: DATABASE_PLUGIN_ID_V1, materializationId: 'workflow-database' } };
        const catalogueAction = PluginProjectedActionV2Schema.parse({
            id: readId, pluginId: DATABASE_PLUGIN_ID_V1, occurrenceId: 'workflow-database-list',
            title: readMetadata.title, dangerLevel: readMetadata.dangerLevel, readOnly: readMetadata.readOnly,
            placementBindings: readMetadata.placementBindings, scopes: ['global', 'machine'], surfaces: ['ui'],
            execution: { target: 'daemon' }, available: true,
        });
        const withdraw = publishCommittedAppShellPluginUiProjection(() => ({ ...EMPTY_PLUGIN_UI_PROJECTION,
            actionsById: { [`${DATABASE_PLUGIN_ID_V1}/${readId}`]: { ...catalogueAction,
                executionOrigin, hostOrigin: { serverId, machineId, interactionEnabled: true, phase: 'current', executionOrigin } } },
        }));
        onTestFinished(withdraw);
        const slowTeam = createDeferred<void>();
        const unlistedTeam = createDeferred<void>();
        let operationsStarted = false;
        onTestFinished(() => {
            slowTeam.resolve();
            unlistedTeam.resolve();
        });
        const catalogueScopes: string[] = [];
        let shared = true;
        let ownsConnection = true;
        let teamCatalogueUnavailable = false;
        await answerExternalActionAccountForHome(home, serverId, { actionId: 'action.invoke', tokenEpoch: 0, machineId,
            installationId: 'installation', execute: async request => {
                const { input } = request as { input: { scope: { kind: string; teamId?: string; ownerAccountId?: string } } };
                const { scope } = input;
                if (scope.kind === 'catalog') {
                    catalogueScopes.push(scope.teamId ?? 'personal');
                    if (scope.teamId === teamId) await slowTeam.promise;
                    if (scope.teamId === 'data-team' && teamCatalogueUnavailable) {
                        return { targets: [], completeness: { complete: false, reason: 'transport_unproven' } };
                    }
                    if (scope.teamId === 'ops-team' && shared) {
                        const first = !operationsStarted;
                        operationsStarted = true;
                        if (first) await unlistedTeam.promise;
                        return { targets: [{ ...connections[1], target: { ...target, connectionId: 'ops' },
                            label: first ? 'Old operations' : 'Operations' }],
                            completeness: { complete: true } };
                    }
                }
                const targets = scope.kind === 'connection' ? connections.filter(({ target }) => target.kind === 'connection'
                    && target.ownerAccountId === scope.ownerAccountId && (shared || target.ownerAccountId === personal.ownerAccountId))
                    : scope.teamId === undefined && ownsConnection ? connections.slice(0, 1)
                        : scope.teamId === teamId && shared ? connections.slice(1) : [];
                return { targets, completeness: { complete: true } };
            } });
        const actionId = DATABASE_STATEMENT_RUN_ACTION_ID_V1;
        const localId = databaseActionLocalIdV1(actionId);
        const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
            new URL('../../../../../cli/assets/bundled-plugin-manifests/database-workbench.json', import.meta.url)));
        const explainId = databaseActionLocalIdV1(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1);
        const readDeclaration = (id: typeof localId | typeof explainId) => {
            const declaration = manifest.contributes.actions.find(candidate => candidate.id === id);
            if (!declaration?.inputSchema || !declaration.resultSchema) throw new Error('Expected the bundled SQL contract');
            const { inputSchema, resultSchema } = declaration;
            const derivedHints = normalizePluginActionInputHintsV2(declaration.inputHints, inputSchema);
            if (!derivedHints) throw new Error('Expected SQL editor fields');
            return { declaration, inputSchema, resultSchema, projection: { id, pluginId: manifest.id, occurrenceId: `occurrence-${id}`,
                title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces, execution: { target: 'daemon' },
                dangerLevel: declaration.dangerLevel, confirmation: declaration.confirmation, confirmationWhen: declaration.confirmationWhen,
                available: true, inputHints: overlayPluginActionAuthoredInputHintsV2(derivedHints, declaration.inputHints) } };
        };
        const run = readDeclaration(localId);
        const explain = readDeclaration(explainId);
        const { declaration: action, inputSchema, resultSchema } = run;
        const { inputHints } = resolvePluginProjectedActionPresentation({
            pluginId: manifest.id, presentation: run.projection, projection: undefined,
        });
        machineRpc.mockResolvedValue({ protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            familiesById: {}, installedPackagesById: { [manifest.id]: { id: manifest.id, displayName: 'Database',
                version: manifest.version, enabled: true, source: { kind: 'path', locator: '/plugins/database-workbench' } } },
            actionsById: { [`${manifest.id}/${localId}`]: run.projection, [`${manifest.id}/${explainId}`]: explain.projection,
                [`${manifest.id}/${readId}`]: catalogueAction } }) });
        const complete = (next: ReturnType<typeof buildWorkflowEditorDraftFromDefinition>) =>
            completeWorkflowActionInputs(next, id => id === actionId ? inputHints ?? undefined : undefined);
        let draft: ReturnType<typeof createWorkflowEditorDraft> = {
            ...createWorkflowEditorDraft({ draftId: 'sql', name: 'SQL', blocks: [] }),
            inputs: [
                { name: 'Mode', valueType: 'string', required: false },
                { name: 'Database', valueType: 'json', required: false },
            ],
        };
        addWorkflowEditorBlock({ draft, list: { kind: 'root' }, request: { kind: 'action', actionId },
            onChange: next => { draft = complete(next); }, onSelect: () => {} });
        const added = draft.blocks[0];
        if (added?.kind !== 'action') throw new Error('Expected Run SQL');
        const block = added;
        function Editor({ start = block as WorkflowActionLeafV1 }: Readonly<{ start?: WorkflowActionLeafV1 }>) {
            const [current, update] = React.useState(start);
            return <harness.WorkflowActionBlockEditor block={current} draft={draft}
                composerScope={{ kind: 'machine', machineId: 'machine-a' }} selected ordinal={1} total={1} actions={[]}
                onSelect={() => {}} testIDPrefix="sql" onChangeBlock={next => {
                    draft = complete({ ...draft, blocks: [next] });
                    update(draft.blocks[0] as WorkflowActionLeafV1);
                }} />;
        }
        const screen = await renderScreen(<Editor />);
        const field = (name: string) => `sql-action-${block.id}-field-${name}`;
        await vi.waitFor(() => expect(screen.findByTestId(`${field('mode')}-set`)).not.toBeNull());
        expect(screen.findByTestId(`${field('savedQuery')}-literal`)).not.toBeNull();
        const targetMenu = () => screen.tree.root.findAllByType(DropdownMenu)
            .find(menu => menu.props.testID === `${field('target')}-connection`);
        const hasConnection = (label: string) => targetMenu()!.props.items.some((item: { title: string }) => item.title === label);
        await act(async () => targetMenu()!.props.onOpenChange(true));
        await vi.waitFor(() => expect(catalogueScopes).toContain(teamId));
        const personalBeforeTeam = await vi.waitFor(() => {
            expect(hasConnection('Personal reporting')).toBe(true);
            return true;
        }).catch(() => false);
        expect.soft(personalBeforeTeam, 'Personal rows appear while a Team response is pending').toBe(true);
        const searchConnections = async (value: string) => {
            const search = screen.tree.root.findAll(node => node.props.placeholder === 'common.search'
                && typeof node.props.onChangeText === 'function').at(-1);
            if (!search) throw new Error('Expected the connection menu search');
            await act(async () => search.props.onChangeText(value));
        };
        await searchConnections('Shared warehouse');
        expect(screen.getTextContent()).toContain('common.loading');
        expect(screen.getTextContent()).not.toContain('common.noMatches');
        expect(screen.getTextContent()).not.toContain('workflows.bi.resultIncomplete');
        expect(catalogueScopes.slice().sort()).toEqual(['data-team', 'personal', teamId]);

        await act(async () => slowTeam.resolve());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shared warehouse'));
        expect(screen.getTextContent()).not.toContain('common.loading');
        expect(catalogueScopes.slice().sort()).toEqual(['data-team', 'personal', teamId]);

        teamCatalogueUnavailable = true;
        await act(async () => targetMenu()!.props.onOpenChange(false));
        await act(async () => targetMenu()!.props.onOpenChange(true));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflows.bi.resultIncomplete'));
        await searchConnections('unknown database');
        expect(screen.getTextContent()).toContain('common.noMatches');
        expect(screen.getTextContent()).not.toContain('common.loading');
        await searchConnections('');
        catalogueScopes.splice(0, 3);
        await act(async () => targetMenu()!.props.onSelect('more'));
        const allScopes = ['app-team', 'data-team', 'ops-team', 'personal', teamId];
        await vi.waitFor(() => expect(catalogueScopes).toEqual(expect.arrayContaining(allScopes)));
        expect.soft(catalogueScopes.slice().sort(), 'Show more reads only the two newly admitted Teams').toEqual(allScopes);
        expect(hasConnection('Personal reporting')).toBe(true);
        expect(hasConnection('Shared warehouse')).toBe(true);
        teamCatalogueUnavailable = false;
        await act(async () => targetMenu()!.props.onOpenChange(false));
        await act(async () => targetMenu()!.props.onOpenChange(true));
        await vi.waitFor(() => expect(hasConnection('Operations')).toBe(true));
        expect(screen.getTextContent()).not.toContain('workflows.bi.resultIncomplete');
        expect(catalogueScopes.slice(allScopes.length).sort()).toEqual(allScopes);
        await searchConnections('unknown database');
        expect(screen.getTextContent()).toContain('common.noMatches');
        expect(screen.getTextContent()).not.toContain('common.loading');
        await searchConnections('');
        await act(async () => unlistedTeam.resolve());
        expect(hasConnection('Old operations')).toBe(false);
        const chooseConnection = async (label: string, menu = targetMenu) => {
            expect(menu(), 'Runs in offers a dropdown').toBeDefined();
            await act(async () => menu()!.props.onOpenChange(true));
            await vi.waitFor(() => expect(menu()!.props.items).toContainEqual(expect.objectContaining({ title: label })));
            const option = menu()!.props.items.find((item: { title: string }) => item.title === label);
            if (!option) throw new Error(`Missing connection: ${label}`);
            await act(async () => menu()!.props.onSelect(option.id));
        };
        await chooseConnection('Personal reporting');
        expect((draft.blocks[0] as WorkflowActionLeafV1).input.target).toEqual({ kind: 'literal', value: personal });
        await chooseConnection('Shared warehouse');
        const reopen = async (sourceDraft = draft, editable = false) => {
            const saved = validateWorkflowEditorDraft(sourceDraft).normalizedDefinition;
            if (!saved) throw new Error('Expected to save the selected connection');
            const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: 'sql-reopened', name: 'SQL', definition: saved });
            const savedBlock = reopened.blocks[0];
            if (savedBlock?.kind !== 'action') throw new Error('Expected a saved Run SQL step');
            return renderScreen(<harness.WorkflowActionBlockEditor block={savedBlock} draft={reopened}
                composerScope={{ kind: 'machine', machineId }} editable={editable} selected={editable} ordinal={1} total={1} actions={[]}
                onSelect={() => {}} onChangeBlock={() => {}} testIDPrefix="reopened" />);
        };
        const typeSql = async (sql: string) => {
            const set = `${field('statement')}-set`;
            if (screen.findByTestId(set)) await screen.pressByTestIdAsync(set);
            await act(async () => screen.changeTextByTestId(`${field('statement')}-literal:statement.sql`, sql));
        };
        await screen.pressByTestIdAsync(`${field('mode')}-set`);
        await pressTestInstanceAsync(findTestInstanceByTypeContainingText(screen.tree, 'Pressable', 'Read'), 'Read');
        await typeSql('SELECT 1');
        const reopened = await reopen();
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain('Shared warehouse'));
        expect(reopened.getTextContent()).not.toContain('account-b');
        await reopened.unmount();
        expect(screen.findByTestId(`sql-action-${block.id}-more-settings`)).toBeNull();
        expect((draft.blocks[0] as WorkflowActionLeafV1).input.target).toEqual({ kind: 'literal', value: target });
        const project = { machineId: 'machine-a', directory: '/project', checkoutRootPath: '/project' };
        type RunInputs = Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['inputs'];
        const admit = async (scheduled: boolean, inputs: RunInputs = {}, sourceDraft = draft) => {
            const saved = validateWorkflowEditorDraft(sourceDraft).normalizedDefinition;
            if (saved === null) throw new Error('Expected a savable Workflow');
            const stored = JSON.stringify({ kind: 'workflow-definition.v1', definition: saved });
            const { definition } = WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(stored));
            return materializeWorkflowAcceptedSnapshotV1({
                definition, context: { source: scheduled ? { kind: 'automation', automationId: 'schedule' } : { kind: 'inline' },
                    inputs, machineId: project.machineId, executionTarget: { kind: 'session' }, workspaceTarget: { project },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
                admission: scheduled ? { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('SQL has no Agent start'); } } : { kind: 'user' },
                effects: { resolveTargetAvailability: async () => true,
                    readActionContract: async id => id === actionId ? { inputSchema, outputSchema: resultSchema } : null },
            });
        };
        const missingTable = 'SELECT value FROM walk4_missing';
        for (const sql of ['SELECT value FROM walk4_workflow', missingTable]) {
            await typeSql(sql);
            for (const scheduled of [false, true]) {
                const admission = await admit(scheduled);
                expect.soft(admission, JSON.stringify(admission.ok ? null : admission.error)).toMatchObject({
                    ok: true, snapshot: { startedBy: scheduled ? 'trigger' : 'user', materializedLeaves: [{
                        actionInput: { target, operation: 'statement.run', mode: 'read', statement: { sql } },
                    }] },
                });
                if (admission.ok && sql === missingTable) {
                    // This is the response from PostgreSQL through the bundled Action's result contract.
                    const message = 'relation "walk4_missing" does not exist';
                    const output = { ok: false, status: 'failed', code: 'database_engine_error',
                        cause: { source: 'engine', code: '42P01', message } };
                    expect(validateExecutionRunProfileResult(output, { kind: 'json', schema: resultSchema }).ok).toBe(true);
                    expect(readWorkflowActionOutputRefusalV1(actionId, output, admission.snapshot.materializedLeaves[0]?.actionInput))
                        .toEqual({ code: 'database_engine_error', message });
                }
            }
        }
        const sql = 'UPDATE walk4_workflow\nSET value = 43';
        await typeSql(sql);
        const sqlControl = screen.findByTestId(`${field('statement')}-literal:statement.sql`);
        expect(sqlControl?.props.multiline).toBe(true);
        await pressTestInstanceAsync(findTestInstanceByTypeContainingText(screen.tree, 'Pressable', 'Write'), 'Write');
        expect(await admit(false)).toMatchObject({
            ok: true, snapshot: { materializedLeaves: [{ actionInput: { target, mode: 'write', statement: { sql } } }] },
        });
        await chooseDropdownMenuItem(screen, `${field('mode')}-input-0-value-trigger`, JSON.stringify({ kind: 'input', name: 'Mode' }));
        expect(draft.blocks[0]).toMatchObject({ input: { mode: { kind: 'input', name: 'Mode' } } });
        for (const scheduled of [false, true]) {
            const written = await admit(scheduled, { Mode: 'write' });
            expect.soft(written, JSON.stringify(written.ok ? null : written.error)).toMatchObject({
                ok: true, snapshot: { materializedLeaves: [{ actionInput: { target, mode: 'write', statement: { sql } } }] },
            });
            if (written.ok) expect(pluginActionDeclarationRequiresConfirmationForInput(
                action, 'workflow', written.snapshot.materializedLeaves[0]?.actionInput)).toBe(true);
        }

        const current = draft.blocks[0] as WorkflowActionLeafV1;
        const refused = await admit(false, { Mode: 'read' }, { ...draft, blocks: [{ ...current,
            input: { ...current.input, target: { kind: 'literal', value: { ...target, connectionId: 123 } } } }] });
        if (refused.ok) throw new Error('Expected to refuse a malformed connection');
        const failure = WorkflowActionFailureV1Schema.parse({
            ok: false, errorCode: refused.error.code, error: refused.error.code, details: refused.error,
        });
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure,
        }), 'start').message).toContain('workflows.page.fields.target');
        shared = false;
        const missing = await reopen();
        await vi.waitFor(() => expect(missing.getTextContent()).toContain('common.unavailable'));
        expect(missing.getTextContent()).not.toContain('account-b');
        await missing.unmount();
        await chooseConnection('Personal reporting');
        expect((draft.blocks[0] as WorkflowActionLeafV1).input.target).toEqual({ kind: 'literal', value: personal });
        await chooseDropdownMenuItem(screen, `${field('target')}-input-0-value-trigger`, JSON.stringify({ kind: 'input', name: 'Database' }));
        expect(draft.blocks[0]).toMatchObject({ input: { target: { kind: 'input', name: 'Database' } } });
        expect(await admit(false, { Mode: 'write', Database: personal })).toMatchObject({
            ok: true, snapshot: { materializedLeaves: [{ actionInput: { target: personal } }] },
        });
        await screen.unmount();

        const worktree = createDatabaseDescriptorV1Fixture().target;
        const worktreeDraft = { ...draft, blocks: [{ ...current,
            input: { ...current.input, target: { kind: 'literal' as const, value: worktree } } }] };
        expect(await admit(false, { Mode: 'write' }, worktreeDraft)).toMatchObject({
            ok: true, snapshot: { materializedLeaves: [{ actionInput: { target: worktree } }] },
        });
        const worktreeEditor = await reopen(worktreeDraft);
        expect(worktreeEditor.getTextContent()).toContain('DATABASE_URL');
        await worktreeEditor.unmount();

        ownsConnection = false;
        const explainBlock: WorkflowActionLeafV1 = { ...block, actionId: DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, input: {} };
        const explainEditor = await renderScreen(<harness.WorkflowActionBlockEditor block={explainBlock} draft={draft}
            composerScope={{ kind: 'machine', machineId }} selected ordinal={1} total={1} actions={[]}
            onSelect={() => {}} onChangeBlock={() => {}} testIDPrefix="sql" />);
        const explainMenu = () => explainEditor.findAllByType(DropdownMenu)
            .find(menu => menu.props.testID === `${field('target')}-connection`);
        await vi.waitFor(() => expect(explainMenu()).toBeDefined());
        await act(async () => explainMenu()!.props.onOpenChange(true));
        await vi.waitFor(() => expect(explainMenu()!.props.emptyLabel).toBe('plugins.database.catalogue.empty'));
        expect(explainMenu()!.props.items).toEqual([]);
        await explainEditor.unmount();

        const ref = { ownerAccountId: 'account-a', rowId: 'orders:2', revision: 2 };
        await answerExternalActionAccountForHome(home, serverId, {
            actionId: 'action.options.resolve', tokenEpoch: 0, machineId, installationId: 'installation',
            execute: () => ({ actionId, fieldPath: 'savedQuery', optionsSourceId: null,
                options: [{ value: ref, label: 'Recent orders', description: '#2' }] }),
        });
        // Most people choose the database first; the saved query then brings its own.
        const savedEditor = await renderScreen(<Editor start={{ ...block, input: { ...block.input,
            target: { kind: 'literal', value: personal } } } as WorkflowActionLeafV1} />);
        const queryPicker = () => savedEditor.findAllByType(HappierChoiceField)
            .find(choice => choice.props.triggerTestID === `${field('savedQuery')}-literal`);
        await vi.waitFor(() => expect(queryPicker()?.props.options).toEqual([{ value: ref, label: 'Recent orders', description: '#2' }]));
        await savedEditor.pressByTestIdAsync(`${field('savedQuery')}-literal`);
        await pressTestInstanceAsync(findTestInstanceByTypeContainingText(savedEditor.tree, 'Pressable', 'Recent orders'), 'Recent orders');
        expect(draft.blocks[0]).toMatchObject({ input: {
            savedQuery: { kind: 'literal', value: ref }, mode: { kind: 'literal', value: 'read' },
            parameters: { kind: 'literal', value: [] },
        } });
        expect(savedEditor.findByTestId(`${field('target')}-connection`)).toBeNull();
        expect(savedEditor.findByTestId(`${field('statement')}-set`)).toBeNull();
        expect(await admit(false)).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
            { actionInput: { operation: 'statement.run', mode: 'read', savedQuery: ref, parameters: [] } },
        ] } });
        await savedEditor.unmount();
        const reopenedSaved = await reopen(draft, true);
        await vi.waitFor(() => expect(reopenedSaved.getTextContent()).toContain('Recent orders'));
        await reopenedSaved.unmount();
    });
    it.each([
        { actionId: 'paths.list_recent', initialValues: {}, fields: { limit: 25 }, expected: { limit: 25 } },
        { actionId: 'projects.list', initialValues: { includeHidden: true, includeUnlisted: false },
            fields: { limit: 25 }, expected: { limit: 25 } },
        { actionId: 'prompts.invocations.list', initialValues: {}, fields: { limit: 25 }, expected: { limit: 25 } },
        { actionId: 'prompt_doc.update', initialValues: { artifactId: 'doc', title: 'Doc', markdown: 'body' },
            fields: { 'expectedRevision.headerVersion': 4, 'expectedRevision.bodyVersion': 8 },
            expected: { expectedRevision: { headerVersion: 4, bodyVersion: 8 } } },
        { actionId: 'prompt_bundle.update', initialValues: { artifactId: 'bundle', title: 'Bundle', skillMarkdown: '# Bundle' },
            fields: { 'expectedRevision.headerVersion': 4, 'expectedRevision.bodyVersion': 8 },
            expected: { expectedRevision: { headerVersion: 4, bodyVersion: 8 } } },
        { actionId: 'providers.connections.update', initialValues: { action: 'update', connectionId: 'pc_custom', displayName: 'Models' },
            fields: { expectedRevision: 4 }, expected: { expectedRevision: 4 } },
    ] as const)('saves numeric Workflow literals for $actionId', async ({ actionId, initialValues, fields, expected }) => {
        const { getActionSpec: readActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        const { WorkflowDefinitionArtifactBodyV1Schema: artifactSchema } = await import('@happier-dev/protocol/workflows/workflowDefinitionV1');
        const { resolveWorkflowActionFieldBinding: resolveBinding } = await import('../../../../../cli/src/daemon/workflows/input');
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'numeric', actionId,
            input: Object.fromEntries(Object.entries(initialValues).map(([field, value]) => [field, { kind: 'literal', value }])) };
        let saved = initial;
        function Editor() {
            const [block, setBlock] = React.useState(initial);
            const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'numeric', name: 'Edit numbers',
                definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={1}
                actions={[]} onSelect={() => {}} onChangeBlock={next => { saved = next; setBlock(next); }} testIDPrefix="editor" />;
        }
        const screen = await renderScreen(<Editor />);
        const revealed = new Set<string>();
        for (const [path, number] of Object.entries(fields)) {
            const [field, child] = path.split('.');
            const row = `editor-action-numeric-field-${field}`;
            if (!revealed.has(row)) {
                if (!screen.findByTestId(`${row}-set`)) {
                    await screen.pressByTestIdAsync('editor-action-numeric-more-settings');
                }
                await screen.pressByTestIdAsync(`${row}-set`);
                revealed.add(row);
            }
            const control = child ? `${row}-literal:${path}`
                : screen.findByTestId(`${row}-literal`) ? `${row}-literal` : `${row}-text`;
            await act(async () => screen.changeTextByTestId(control, String(number)));
        }

        const stored = JSON.stringify({ kind: 'workflow-definition.v1', definition: createWorkflowDefinitionFixture({ blocks: [saved] }) });
        const reopened = artifactSchema.parse(JSON.parse(stored)).definition.blocks[0];
        if (reopened?.kind !== 'action') throw new Error('Expected the saved Action block');
        const unexpectedReference = async () => { throw new Error('This step uses literal inputs'); };
        const entries = await Promise.all(Object.entries(reopened.input).map(async ([name, binding]) => [
            name, await resolveBinding(binding, { inputs: {}, resolveResult: unexpectedReference, resolveWorkspace: unexpectedReference }),
        ] as const));
        expect(readActionSpec(actionId).inputSchema.parse(Object.fromEntries(entries))).toMatchObject({ ...initialValues, ...expected });
    });

    it('reads a declared default as the field\'s value and edits it with the same field a chosen value gets (FIN-DESIGN-ACCEPT-10 M4)', async () => {
        const { workflowEditorStyles } = await import('./workflowEditorStyles');
        const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        const block = { kind: 'action' as const, id: 'notify', actionId: 'notifications.notify_me', input: {} };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'notify', name: 'Notify',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const resolveFieldOptions = Object.assign(() => [{ value: 'push', label: 'Push notifications' }], {});
        const changed = vi.fn();
        const props = { draft, ordinal: 1, total: 1, actions: [], onSelect: () => {}, onChangeBlock: changed,
            resolveFieldOptions, testIDPrefix: 'editor' };
        const defaultText = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAll((node) => typeof node.type !== 'string'
            && node.props.children === 'Your delivery default' && node.props.style !== undefined)[0];
        // At rest the default is the value, in the value's role, not a caption.
        const resting = await renderScreen(<harness.WorkflowActionBlockEditor {...props} block={block} />);
        expect(defaultText(resting)?.props.style).toBe(workflowEditorStyles.actionFieldText);
        // A field with no default keeps its "+ Set".
        expect(resting.findByTestId('editor-action-notify-field-message-set')).not.toBeNull();
        // Selected, the same field select a chosen destination draws, reading the default.
        const selected = await renderScreen(<harness.WorkflowActionBlockEditor {...props} block={block} selected />);
        const row = selected.findByTestId('editor-action-notify-field-channels')!;
        const field = row.findAllByType(ActionInputFields)[0];
        expect(field).toBeDefined();
        expect(selected.getTextContent()).toContain('Your delivery default');
        expect(selected.findByTestId('editor-action-notify-field-message-set')).not.toBeNull();
        await act(async () => field!.props.onPatch({ channels: ['push'] }));
        expect(changed.mock.lastCall?.[0]).toEqual({ ...block, input: { channels: { kind: 'literal', value: ['push'] } } });
        // Chosen, the field's "…" returns it to the default.
        const bound = { ...block, input: { channels: { kind: 'literal' as const, value: ['push'] } } };
        const chosen = await renderScreen(<harness.WorkflowActionBlockEditor {...props} block={bound} selected />);
        expect(chosen.getTextContent()).toContain('Push notifications');
        await chooseDropdownMenuItem(chosen, 'editor-action-notify-field-channels-input-0-actions', 'remove');
        expect(changed.mock.lastCall?.[0]).toEqual({ ...block, input: {} });
    });

    it('names who a Board digest step goes to, never its ids or JSON', async () => {
        const { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const email = 'happier.channel.email/alerts';
        const block: WorkflowActionLeafV1 = { kind: 'action', id: 'digest', actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, input: {
            boardId: { kind: 'literal', value: 'board-id-1' },
            widgets: { kind: 'literal', value: [{ widgetId: 'widget-id-1' }] },
            channelDestinations: { kind: 'literal', value: [{ channelId: email, destination: { connectionId: 'mail-1',
                endpoint: { kind: 'direct', audience: 'direct', id: 'owner@example.test', label: 'owner@example.test' } } }] },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'digest', name: 'Digest',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const props = { block, draft, composerScope: { kind: 'machine', machineId: 'machine-a' } as const, ordinal: 1, total: 1, actions: [],
            onSelect: () => {}, onChangeBlock: () => {}, resolveFieldOptions: Object.assign(() => [{ value: email, label: 'Email' }], {}), testIDPrefix: 'editor' };
        for (const selected of [false, true]) {
            const screen = await renderScreen(<harness.WorkflowActionBlockEditor {...props} selected={selected} />);
            const text = screen.getTextContent();
            expect(text).toContain('owner@example.test');
            expect(text).not.toMatch(/widgetId|board-id-1|channelId/);
            expect(text).not.toContain('Your delivery default');
            for (const path of ['channelDestinations', 'admittedSources', 'machineId', 'pricing'])
                expect(screen.findByTestId(`editor-action-digest-field-${path}`)).toBeNull();
            await screen.unmount();
        }
    });

    it('asks who receives a Notify me step sent by Email, and names them in Send to', async () => {
        const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        const { Modal } = await import('@/modal');
        const email = 'happier.channel.email/alerts';
        const channel = { channelId: email, destination: { connectionId: 'mail-1',
            endpoint: { kind: 'direct', audience: 'direct', id: 'shop@example.test', label: 'owner@example.test' },
            newThread: { recipients: ['owner@example.test'], subject: 'Alert' } } };
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
            input: { channels: { kind: 'literal', value: ['push'] } } };
        let saved = initial;
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'notify', name: 'Notify',
            definition: createWorkflowDefinitionFixture({ blocks: [initial] }) });
        const resolveFieldOptions = Object.assign(() => [{ value: 'push', label: 'Push' }, { value: email, label: 'Email' }], {});
        function Editor() {
            const [block, setBlock] = React.useState(saved);
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} composerScope={{ kind: 'machine', machineId: 'machine-a' }}
                selected ordinal={1} total={1} actions={[]} onSelect={() => {}} resolveFieldOptions={resolveFieldOptions} testIDPrefix="editor"
                onChangeBlock={next => { saved = next; setBlock(next); }} />;
        }
        // The modal host is the boundary; its form is the real Channels selection.
        const showModal = vi.spyOn(Modal, 'show').mockReturnValue('recipient');
        type RecipientForm = Readonly<{ replaceInput: (input: Readonly<Record<string, unknown>>) => void; getInput: () => Readonly<Record<string, unknown>> }>;
        type RecipientSheet = Readonly<{ form: RecipientForm; validateInput?: (input: Readonly<Record<string, unknown>>) => unknown }>;
        try {
            const screen = await renderScreen(<Editor />);
            const row = 'editor-action-notify-field-channels';
            const choose = (channels: readonly string[]) => act(async () => {
                screen.findByTestId(row)!.findAllByType(ActionInputFields)[0]!.props.onPatch({ channels });
            });
            await choose(['push', email]);
            // Nothing is sent to a channel whose recipient is not known yet.
            expect(saved.input).toEqual(initial.input);
            await vi.waitFor(() => expect(showModal).toHaveBeenCalled());
            const { form, validateInput } = (showModal.mock.lastCall![0] as unknown as Readonly<{ props: RecipientSheet }>).props;
            // Without a recipient the sheet can't be finished; choosing one finishes it.
            expect(validateInput?.(form.getInput())).toBeDefined();
            await act(async () => form.replaceInput({ channel }));
            await vi.waitFor(() => expect(saved.input).toEqual({
                channelDestinations: { kind: 'literal', value: [{ channelId: 'push' }, channel] } }));
            // The stored selection is not a second field beside Send to.
            await screen.pressByTestIdAsync('editor-action-notify-more-settings');
            expect(screen.findByTestId('editor-action-notify-field-channelDestinations')).toBeNull();
            await choose([email]);
            expect(saved.input).toEqual({ channelDestinations: { kind: 'literal', value: [channel] } });
            expect(screen.getTextContent()).toContain('owner@example.test');
            await chooseDropdownMenuItem(screen, `${row}-input-0-actions`, 'remove');
            expect(saved.input).toEqual({});
            await screen.unmount();
        } finally {
            showModal.mockRestore();
        }
    });

    it('edits command text literally while preserving its environment binding', async () => {
        const block = { kind: 'action' as const, id: 'command', actionId: 'machines.command.run', input: {
            command: { kind: 'literal' as const, value: 'printf "%s\\n" "$MESSAGE"' },
            env: { kind: 'input' as const, name: 'environment' },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'command', name: 'Command',
            definition: createWorkflowDefinitionFixture({ blocks: [block], inputs: [
                { name: 'environment', valueType: 'json', required: true },
            ] }) });
        const changed = vi.fn();
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            ordinal={1} total={1} actions={[]} onSelect={() => {}} selected
            onChangeBlock={changed} testIDPrefix="editor" />);
        // A field that only takes a typed value offers nothing to pick; one that can bind offers the picker.
        expect(screen.findByTestId('editor-action-command-field-command-input-0-value')).toBeNull();
        expect(screen.findByTestId('editor-action-command-field-env-input-0-value')).not.toBeNull();
        await act(async () => screen.changeTextByTestId('editor-action-command-field-command-literal', 'echo "$MESSAGE"'));
        expect(changed.mock.lastCall?.[0]).toEqual({ ...block, input: { ...block.input,
            command: { kind: 'literal', value: 'echo "$MESSAGE"' },
        } });
    });

    it.each([
        ['webhooks.call', 'body'],
        ['machines.command.run', 'env'],
    ] as const)('binds %s %s through the existing workflow input grammar', async (actionId, field) => {
        const block = { kind: 'action' as const, id: 'bound', actionId, input: {
            ...(actionId === 'webhooks.call' ? { url: { kind: 'literal' as const, value: 'https://example.com/hook' } }
                : { command: { kind: 'literal' as const, value: 'echo "$MESSAGE"' } }),
            [field]: { kind: 'literal' as const, value: {} },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'bound', name: 'Bound',
            definition: createWorkflowDefinitionFixture({ blocks: [block], inputs: [
                { name: 'payload', valueType: 'json', required: true },
            ] }) });
        const changed = vi.fn();
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            ordinal={1} total={1} actions={[]} onSelect={() => {}} selected
            onChangeBlock={changed} testIDPrefix="editor" />);
        const source = screen.findAllByType(DropdownMenu).find(node => node.props.testID === `editor-action-bound-field-${field}-input-0-value`)!;
        const payload = (source.props.items as ReadonlyArray<Readonly<{ id: string; title: string }>>).find((item) => item.title === 'Payload')!;
        await act(async () => source.props.onSelect(payload.id));
        expect(changed.mock.lastCall?.[0]).toEqual({ ...block, input: { ...block.input,
            [field]: { kind: 'input', name: 'payload' },
        } });
    });

    it('reads declared input titles rather than wire keys in a read-only settings pane', async () => {
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'builtin', name: 'Built-in',
            definition: createWorkflowDefinitionFixture({ inputs: [
                { name: 'maxRounds', valueType: 'number', required: false },
                { name: 'secondOpinion', valueType: 'boolean', required: false },
                { name: 'customKey', valueType: 'string', required: false },
            ] }) });
        // What a run asks for lives on the "How and where it runs" card (owner 2026-11-15).
        const { WorkflowHowAndWhereCard } = await import('./WorkflowHowAndWhereCard');
        const { createWorkflowEditorReadable } = await import('./workflowEditorDraftStore');
        const screen = await renderScreen(<WorkflowHowAndWhereCard draftStore={createWorkflowEditorReadable(draft)} onChange={() => {}}
            documentEditable={false} showsWorkflowAgent={false} accountLifetime={null} whereRef={React.createRef()}
            projectTarget={null} machineName={null} projectMachines={undefined} onChangeProjectTarget={undefined}
            executionTarget={undefined} runAsTargets={undefined} onChangeExecutionTarget={undefined} authoringFacts={undefined}
            expanded onExpandedChange={() => {}} testIDPrefix="editor" />);
        const text = screen.getTextContent();
        expect(text).toContain('workflows.page.fields.maxRounds');
        expect(text).toContain('workflows.page.fields.secondOpinion');
        expect(text).toContain('Custom key');
        expect(text).not.toContain('customKey');
    });
    it('reads Review workflow input titles in German in read-only settings', async () => {
        const previousLanguage = getPreferredLanguage();
        onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
        await preloadTranslations('de');
        setPreferredLanguageFromSettings('de');

        const { resolveBuiltinWorkflowDefinitionV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const { localizeWorkflowBuiltinDefinition } = await import('../presentation/workflowBuiltinInputPresentation');
        const builtin = resolveBuiltinWorkflowDefinitionV1('review-and-converge')!;
        const definition = localizeWorkflowBuiltinDefinition('builtin:review-and-converge', builtin.definition);
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'review', name: 'Review', definition });
        const screen = await renderScreen(<WorkflowHowAndWhereCard draftStore={createWorkflowEditorReadable(draft)} onChange={() => {}}
            documentEditable={false} showsWorkflowAgent={false} accountLifetime={null} whereRef={React.createRef()}
            projectTarget={null} machineName={null} projectMachines={undefined} onChangeProjectTarget={undefined}
            executionTarget={undefined} runAsTargets={undefined} onChangeExecutionTarget={undefined} authoringFacts={undefined}
            expanded onExpandedChange={() => {}} testIDPrefix="review" />);
        try {
            expect(screen.getTextContent()).toContain('Prüfende Agenten');
            expect(screen.getTextContent()).toContain('Schritte');
            expect(screen.getTextContent()).not.toContain('Steps');
        } finally {
            await screen.unmount();
        }
    });
    it('reads a builtin Action with human execution values, not its wire fields', async () => {
        const block = { kind: 'action' as const, id: 'panel', actionId: 'subagents.plan.start', input: {
            target: { kind: 'literal' as const, value: { kind: 'detached' } },
            permissionMode: { kind: 'literal' as const, value: 'read_only' },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'panel', name: 'Panel',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            editable={false} ordinal={1} total={1} actions={[]} onSelect={() => {}}
            onChangeBlock={() => {}} testIDPrefix="editor" />);
        expect(screen.getTextContent()).toContain('workflows.page.sections.aBackgroundRun');
        expect(screen.getTextContent()).toContain('executionRuns.newRun.permissionModes.readOnly');
        expect(screen.getTextContent()).not.toContain('detached');
        expect(screen.getTextContent()).not.toContain('read_only');
        expect(screen.getTextContent()).not.toContain('(json)');
        // Unnamed, the heading carries the card's identity once (DESIGN-7): its title and "· Happier".
        const card = screen.findByTestId('editor-action-panel-card')!;
        expect(card.findAll((node) => node.props.testID === 'editor-action-panel-card-title')).toHaveLength(0);
        expect(JSON.stringify(screen.findByTestId('editor-action-panel-label-source')?.props.children)).toContain('Happier');
        expect(screen.tree.findHostByTestId('editor-action-panel-label')?.props.accessibilityLabel).toContain('workflows.a11y.stepContext');
    });

    it('labels a selected Review Action’s background Run without editing its binding', async () => {
        const block = { kind: 'action' as const, id: 'review', actionId: REVIEW_START_ACTION_ID_V1, input: {
            target: { kind: 'literal' as const, value: { kind: 'detached' } },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'review', name: 'Review the repository',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const onChangeBlock = vi.fn();
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            editable selected ordinal={1} total={1} actions={[]} onSelect={() => {}}
            onChangeBlock={onChangeBlock} testIDPrefix="editor" />);
        const target = () => screen.findByTestId('editor-action-review-field-target-input-0-literal')!;
        expect(target().props.value).toBe('workflows.page.sections.aBackgroundRun');

        await act(async () => target().props.onFocus());
        expect(target().props.value).toBe(JSON.stringify(block.input.target.value));
        await act(async () => target().props.onBlur());
        expect(target().props.value).toBe('workflows.page.sections.aBackgroundRun');
        expect(onChangeBlock).not.toHaveBeenCalled();
    });

    it('reads unlimited fix rounds as words, takes a number, and goes back to no limit when emptied', async () => {
        const noLimit = getActionSpec(REVIEW_START_ACTION_ID_V1).inputSchema.parse({
            reviewers: [{ kind: 'engine', engineId: 'reviewer' }], instructions: 'Review', then: 'improve', automaticFixRounds: Number.MAX_SAFE_INTEGER - 1,
        }) as { automaticFixRounds: number };
        const start: WorkflowActionLeafV1 = { kind: 'action', id: 'review', actionId: REVIEW_START_ACTION_ID_V1, input: {
            then: { kind: 'literal', value: 'improve' },
            automaticFixRounds: { kind: 'literal', value: noLimit.automaticFixRounds },
        } };
        let stored = start;
        function Form({ editable }: Readonly<{ editable: boolean }>) {
            const [block, setBlock] = React.useState(start);
            stored = block;
            return <harness.WorkflowActionBlockEditor block={block} draft={buildWorkflowEditorDraftFromDefinition({ draftId: 'review', name: 'Review',
                definition: createWorkflowDefinitionFixture({ blocks: [block] }) })} editable={editable} selected ordinal={1} total={1} actions={[]}
                onSelect={() => {}} onChangeBlock={next => setBlock(next as WorkflowActionLeafV1)} testIDPrefix="editor" />;
        }
        const id = 'editor-action-review-field-automaticFixRounds-literal';
        const screen = await renderScreen(<Form editable />);
        const field = () => screen.findByTestId(id)!.props;
        expect(field()).toMatchObject({ value: '', placeholder: 'No limit' });
        expect(stored).toBe(start);

        await act(async () => screen.changeTextByTestId(id, '2'));
        expect(stored.input.automaticFixRounds).toEqual({ kind: 'literal', value: 2 });
        expect(field().value).toBe('2');

        await act(async () => screen.changeTextByTestId(id, ''));
        expect(stored.input.automaticFixRounds).toEqual(start.input.automaticFixRounds);
        expect(field()).toMatchObject({ value: '', placeholder: 'No limit' });

        const reader = await renderScreen(<Form editable={false} />);
        expect(reader.getTextContent()).toContain('No limit');
        expect(JSON.stringify(reader.tree.toJSON())).not.toContain(String(noLimit.automaticFixRounds));
    });

    it('edits the selected Review profile option in the literal reviewer binding', async () => {
        const profileId = 'example.review/scan';
        const custody = { kind: 'managed', immutableGenerationId: 'generation', installSource: 'archive' };
        const inventory = ReviewEngineInventorySchema.parse({
            items: [{ engineId: 'reviewer', value: 'reviewer', label: 'Reviewer', enabled: true,
                capabilities: { structuredNarration: false }, profileId, profileSourceCustody: custody }],
            executionRunProfiles: [{ id: profileId, intent: 'review', title: 'Review', promptAsset: 'scan',
                compatibleAgents: ['reviewer'], sourceCustody: custody, available: true,
                defaults: { retention: 'ephemeral', runClass: 'bounded', io: 'streaming' },
                optionsInputHints: { fields: [{ path: 'level', widget: 'text', title: 'Level of detail' }] } }],
        });
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        serverId = await home.addHome({ name: 'Review Workflow', serverUrl: 'https://review-workflow.test',
            serverIdentityId: 'srv_review_workflow', accountId: 'account-a', currentAccount: true });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: { serverId, accountId: 'account-a' } });
        const read = vi.fn();
        await answerExternalActionAccountForHome(home, serverId, {
            actionId: 'review.engines.list', tokenEpoch: 0, machineId: 'machine-a', installationId: 'installation',
            requesterInvocation: 'none', execute: async input => {
                read(getActionSpec('review.engines.list').inputSchema.parse(input));
                return inventory;
            },
        });
        const block: WorkflowActionLeafV1 = { kind: 'action', id: 'review', actionId: REVIEW_START_ACTION_ID_V1, input: {
            reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'reviewer' },
                { kind: 'engine', engineId: 'reviewer', options: { level: 'sibling' } }] },
            engines: { kind: 'literal', value: { reviewer: { level: 'summary', focus: 'storage' } } },
            instructions: { kind: 'input', name: 'instructions' },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'review', name: 'Review',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const onChangeBlock = vi.fn();
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            composerScope={{ kind: 'machine', serverId, machineId: 'machine-a' }} editable selected ordinal={1} total={1}
            actions={[]} onSelect={() => {}} onChangeBlock={onChangeBlock} testIDPrefix="editor" />);
        await waitForHomeGovernance(() => expect(read)
            .toHaveBeenCalledWith(expect.objectContaining({ machineId: 'machine-a', includeExecutionRunProfiles: true })));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-review-options:0:0:header')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('Level of detail');
        await screen.pressByTestIdAsync('workflow-review-options:0:0:header');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Level of detail'));
        const field = screen.tree.root.findAll(node => node.props.field?.path === 'level'
            && typeof node.props.onChange === 'function')[0]!;
        expect(field.props.value).toBe('summary');
        await act(async () => field.props.onChange('full'));
        expect(onChangeBlock).toHaveBeenCalledWith({ ...block, input: { ...block.input,
            reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'reviewer', options: { level: 'full', focus: 'storage' } },
                { kind: 'engine', engineId: 'reviewer', options: { level: 'sibling' } }] },
        } });
    });

    it('edits workflow-local role pins through the same undo history without changing Settings', async () => {
        const initial = buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', name: 'Workflow', definition });
        const changed = vi.fn();
        let undo = () => {};
        let currentDraft = initial;
        function Host() {
            const [draft, setDraft] = React.useState(initial);
            currentDraft = draft;
            const history = useWorkflowEditorHistory<typeof initial>('draft', setDraft);
            undo = history.controls.undo;
            const store = useControlledWorkflowEditorDraftStore(draft);
            return <WorkflowMoreSettings draftStore={store} documentEditable authoringFacts={undefined} testIDPrefix="editor" onChange={(next) => {
                history.record(draft, next, 'roles'); setDraft(next); changed(next);
            }} />;
        }
        const settings = getStorage().getState().settings;
        const screen = await renderScreen(<Host />);
        await screen.pressByTestIdAsync('editor-more-settings-toggle');
        await screen.pressByTestIdAsync('editor-more-settings-roles');
        await screen.pressByTestIdAsync('editor-more-settings-roles-role-local_builder-target:background_run');
        expect(changed.mock.lastCall?.[0].roles).toEqual([{ ...definition.roles?.[0],
            runsAs: { kind: 'background_run', intent: 'task' } }]);
        await act(async () => undo());
        expect(currentDraft.roles).toEqual(initial.roles);
        expect(screen.getTextContent()).toContain('Builder');
        expect(getStorage().getState().settings).toBe(settings);
    });

    it('offers a fresh plugin child’s declared inputs and preserves authored unavailable fields', async () => {
        const block = { kind: 'workflow' as const, id: 'child', workflowRef: 'plugin:example.tools/child',
            input: { oldField: { kind: 'literal' as const, value: 'Keep me' } } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', name: 'Parent',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const changed = vi.fn();
        const requestsBeforeMount = home.requests.length;
        const screen = await renderScreen(<harness.WorkflowNestedWorkflowBlockEditor block={block} draft={draft}
            ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={changed} testIDPrefix="editor" />);
        expect(screen.findByTestId('editor-workflow-child-input-topic')).not.toBeNull();
        expect(screen.findByTestId('editor-workflow-child-input-oldField')).not.toBeNull();
        expect(changed).not.toHaveBeenCalled();
        expect(home.requests.slice(requestsBeforeMount).filter(request => new URL(request.path, request.serverUrl).pathname === '/v1/artifacts')).toHaveLength(0);
    });

    it.each([false, true])('reads an exact plugin child, retaining bindings and retrying a failed lookup (%s)', async (failPage) => {
        let failing = failPage;
        const successor = createDeferred<void>();
        machineRpc.mockImplementation(async () => {
            if (failing) throw new Error('Plugin lookup unavailable');
            return childProjection('later-child');
        });
        // A page-sized unrelated library must never be demanded to resolve one plugin reference.
        const firstPage = Array.from({ length: 500 }, (_, index) => ({
            id: `document-${index}`, ownerAccountId: 'account-a', access: 'view', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ kind: 'note.v1' }),
            body: encodePlainArtifactStoredContent({ body: '' }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        } satisfies Artifact));
        home.answer(serverId, '/v1/artifacts', { body: firstPage });
        const block = { kind: 'workflow' as const, id: 'later', workflowRef: 'plugin:example.tools/later-child',
            input: { oldField: { kind: 'literal' as const, value: 'Keep me' } } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', name: 'Parent',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const changed = vi.fn();
        const requestsBeforeMount = home.requests.length;
        const screen = await renderScreen(<harness.WorkflowNestedWorkflowBlockEditor block={block} draft={draft}
            ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={changed} testIDPrefix="editor" />);
        if (failPage) {
            await vi.waitFor(() => expect(screen.findByTestId('editor-workflow-later-retry')).not.toBeNull());
            expect(screen.findByTestId('editor-workflow-later-input-topic')).toBeNull();
            expect(screen.findByTestId('editor-workflow-later-input-oldField')).not.toBeNull();
            failing = false;
            await screen.pressByTestIdAsync('editor-workflow-later-retry');
        }
        await vi.waitFor(() => expect(screen.findByTestId('editor-workflow-later-input-topic')).not.toBeNull());
        expect(screen.findByTestId('editor-workflow-later-input-oldField')).not.toBeNull();
        expect(home.requests.slice(requestsBeforeMount).filter(request => new URL(request.path, request.serverUrl).pathname === '/v1/artifacts')).toHaveLength(0);
        expect(machineRpc.mock.calls.some(([request]) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toBe(true);
        expect(changed).not.toHaveBeenCalled();
        if (!failPage) {
            machineRpc.mockImplementation(async () => { await successor.promise;
                return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
                    projection: { v: 2, generation: 1, familiesById: {}, actionsById: {} } }); });
            await act(async () => switchAccount('account-b'));
            expect(screen.findByTestId('editor-workflow-later-input-topic')).toBeNull();
            expect(screen.findByTestId('editor-workflow-later-input-oldField')).not.toBeNull();
            await act(async () => successor.resolve());
            expect(screen.findByTestId('editor-workflow-later-input-topic')).toBeNull();
            expect(changed).not.toHaveBeenCalled();
        }
    });

    it('adds, edits and removes an inline workflow role without creating an Account preset', async ({ onTestFinished }) => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        const initial = buildWorkflowEditorDraftFromDefinition({ draftId: 'roles-add', name: 'Workflow', definition });
        let current = initial;
        function Host() {
            const [draft, setDraft] = React.useState(initial);
            current = draft;
            const store = useControlledWorkflowEditorDraftStore(draft);
            return <WorkflowMoreSettings draftStore={store} documentEditable authoringFacts={undefined} testIDPrefix="editor" onChange={setDraft} />;
        }
        const settings = getStorage().getState().settings;
        const screen = await renderScreen(<Host />);
        await screen.pressByTestIdAsync('editor-more-settings-toggle');
        await screen.pressByTestIdAsync('editor-more-settings-roles');
        await screen.pressByTestIdAsync('editor-more-settings-roles-add-role-trigger');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        await screen.pressByTestIdAsync('editor-more-settings-roles-add-role-inline');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(current.roles?.map((role) => role.roleId)).toEqual(['local_builder', 'workflow_role_1']);
        await act(async () => screen.changeTextByTestId('editor-more-settings-roles-role-workflow_role_1-name', 'Local reviewer'));
        await act(async () => screen.changeTextByTestId('editor-more-settings-roles-role-workflow_role_1-instructions', 'Review this workflow'));
        expect(current.roles?.[1]).toMatchObject({ name: 'Local reviewer', instructions: roleInstructionsFromTextV1('Review this workflow') });
        await screen.pressByTestIdAsync('editor-more-settings-roles-role-workflow_role_1-reset');
        expect(current.roles).toEqual(initial.roles);
        expect(getStorage().getState().settings).toBe(settings);
    });

    it('uses shared child Get disclosure, retries denial and retires old Account schema content', async () => {
        const ref = '24c7a5d2-1d30-4f7a-9abc-888888888888';
        let deny = false;
        const successor = createDeferred<void>();
        await createWorkflowDefinition({ definitionId: ref, definition: child, metadata: { title: 'Shared child' } });
        getStorage().setState({ artifacts: {} });
        const row = home.artifacts(serverId).read(ref);
        if (!row) throw new Error('Missing produced child Artifact');
        home.answer(serverId, `/v1/artifacts/${ref}`, { select: () => deny
            ? { status: 403, body: { error: 'run_access_denied' } }
            : { body: { ...row, access: 'view' },
                ...(getStorage().getState().profileScope?.accountId === 'account-b' ? { respondAfter: successor.promise } : {}) } });
        const block = { kind: 'workflow' as const, id: 'shared', workflowRef: ref,
            input: { oldField: { kind: 'literal' as const, value: 'Keep me' } } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', name: 'Parent',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const changed = vi.fn();
        const requestsBeforeMount = home.requests.length;
        const screen = await renderScreen(<harness.WorkflowNestedWorkflowBlockEditor block={block} draft={draft}
            ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={changed} testIDPrefix="editor" />);
        await vi.waitFor(() => expect(screen.findByTestId('editor-workflow-shared-input-topic')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Shared child');
        expect(home.requests.slice(requestsBeforeMount).filter(request => new URL(request.path, request.serverUrl).pathname === '/v1/artifacts')).toHaveLength(0);
        await act(async () => { await switchAccount('account-b'); });
        expect(screen.findByTestId('editor-workflow-shared-input-topic')).toBeNull();
        expect(screen.findByTestId('editor-workflow-shared-input-oldField')).not.toBeNull();
        await act(async () => successor.resolve());
        await vi.waitFor(() => expect(screen.findByTestId('editor-workflow-shared-input-topic')).not.toBeNull());
        deny = true;
        await act(async () => { await switchAccount('account-a'); });
        expect(screen.findByTestId('editor-workflow-shared-input-topic')).toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('editor-workflow-shared-retry')).not.toBeNull());
        deny = false;
        await screen.pressByTestIdAsync('editor-workflow-shared-retry');
        await vi.waitFor(() => expect(screen.findByTestId('editor-workflow-shared-input-topic')).not.toBeNull());
        expect(changed).not.toHaveBeenCalled();
    });

    it('creates a Design MD registry using the Workflow kind choice', async () => {
        const { WorkflowDefinitionArtifactBodyV1Schema: artifactSchema } = await import('@happier-dev/protocol/workflows/workflowDefinitionV1');
        const { resolveWorkflowActionFieldBinding: resolveBinding } = await import('../../../../../cli/src/daemon/workflows/input');
        const { createRegistryHostV1 } = await import('@happier-dev/protocol/registries/registryHostV1');
        const repository = 'https://github.com/example/designs';
        const api = 'https://api.github.com/repos/example/designs';
        const commit = '1'.repeat(40);
        const url = `${repository}/blob/main/systems/base/DESIGN.md`;
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'design', actionId: 'registries.sources.create',
            input: { url: { kind: 'literal', value: url }, kinds: { kind: 'literal', value: [] } } };
        let saved = initial;
        function Editor() {
            const [block, setBlock] = React.useState(initial);
            const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'design', name: 'Add a design registry',
                definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={1}
                actions={[]} onSelect={() => {}} onChangeBlock={next => { saved = next; setBlock(next); }} testIDPrefix="editor" />;
        }
        const screen = await renderScreen(<Editor />);
        await screen.pressByTestIdAsync('editor-action-design-field-kinds-literal');
        const choice = screen.findAll(node => node.props.accessibilityLabel === 'Design systems' && typeof node.props.onPress === 'function')[0];
        expect(choice).toBeDefined();
        await act(async () => choice!.props.onPress());

        const stored = JSON.stringify({ kind: 'workflow-definition.v1', definition: createWorkflowDefinitionFixture({ blocks: [saved] }) });
        const reopened = artifactSchema.parse(JSON.parse(stored)).definition.blocks[0];
        if (reopened?.kind !== 'action') throw new Error('Expected the saved Action block');
        const unexpectedReference = async () => { throw new Error('This step uses literal inputs'); };
        const entries = await Promise.all(Object.entries(reopened.input).map(async ([name, binding]) => [
            name, await resolveBinding(binding, { inputs: {}, resolveResult: unexpectedReference, resolveWorkspace: unexpectedReference }),
        ] as const));
        const success = <T,>(value: T) => ({ ok: true as const, value, fetchedAt: 1 });
        const missing = { ok: false as const, status: { state: 'unreachable' as const } };
        const savedSources: unknown[] = [];
        const host = createRegistryHostV1({ host: 'node', readSources: async () => [], http: {
            async getJson(request) {
                if (request === `${api}/commits/main`) return success({ sha: commit });
                if (request === `${api}/git/trees/${commit}?recursive=1`) return success({ sha: 'c'.repeat(40), tree: [
                    { path: 'systems/base', type: 'tree', mode: '040000', sha: 'a'.repeat(40) },
                    { path: 'systems/base/DESIGN.md', type: 'blob', mode: '100644', sha: 'b'.repeat(40) },
                ] });
                if (request === api) return success({ name: 'designs' });
                return missing;
            },
            async getText(request) {
                return request === `https://raw.githubusercontent.com/example/designs/${commit}/systems/base/DESIGN.md`
                    ? success('# Base\n\nUse a neutral surface.') : missing;
            },
            async getBytes() { throw new Error('Unexpected byte read'); },
        }, mutateSources: async mutation => {
            if (mutation.kind !== 'create') throw new Error('Expected a new registry source');
            savedSources.push(mutation.source);
            return { status: 'updated', revision: 1 };
        } });
        const source = { format: 'design-md', kinds: ['designSystem'], url };
        await expect(host.execute('registries.sources.create', Object.fromEntries(entries))).resolves.toMatchObject({ source });
        expect(savedSources).toMatchObject([source]);
    });

    it('edits a plugin Action field on the selected machine without discarding unknown bindings', async () => {
        // Daemon-shaped: the Action keeps its local id under its qualified key, beside its installed package.
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
            installedPackagesById: childProjection().projection.installedPackagesById, actionsById: {
            'example.tools/summarize': { id: 'summarize', pluginId: 'example.tools', occurrenceId: 'occurrence-a',
                title: 'Summarize', scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
                inputHints: { fields: [{ path: 'topic', title: 'Topic', widget: 'text', required: true }] } },
        } });
        machineRpc.mockResolvedValue({ protocolVersion: 1, projection });
        const block = { kind: 'action' as const, id: 'plugin', actionId: 'example.tools/actions/summarize',
            input: { oldField: { kind: 'literal' as const, value: 'Keep me' } } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', name: 'Workflow',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const changed = vi.fn();
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            composerScope={{ kind: 'machine', machineId: 'machine-a' }} ordinal={1} total={1} actions={[]}
            onSelect={() => {}} onChangeBlock={changed} testIDPrefix="editor" />);
        // The selected machine's Action catalog is read on demand, so its declared field arrives after mount.
        await vi.waitFor(() => expect(screen.findByTestId('editor-action-plugin-field-topic')).not.toBeNull());
        expect(screen.findByTestId('editor-action-plugin-field-oldField')).not.toBeNull();
        await screen.pressByTestIdAsync('editor-action-plugin-field-topic-set');
        expect(changed.mock.lastCall?.[0]).toEqual({ ...block, input: { ...block.input, topic: { kind: 'literal', value: '' } } });
        const authored = { ...block, input: { ...block.input, topic: { kind: 'literal' as const, value: 'Authored topic' } } };
        await screen.update(<harness.WorkflowActionBlockEditor block={authored} draft={draft}
            composerScope={{ kind: 'machine', machineId: null }} ordinal={1} total={1} actions={[]}
            onSelect={() => {}} onChangeBlock={changed} testIDPrefix="editor" />);
        expect(screen.getTextContent()).toContain('workflows.page.blocks.menuAction');
        expect(screen.getTextContent()).not.toContain(block.actionId);
        // Without a computer nobody can name the fields, so the step asks for one and keeps what it stores.
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionNeedsComputer'));
        expect(screen.findByTestId('editor-action-plugin-field-topic')).toBeNull();
        expect(screen.findByTestId('editor-action-plugin-field-oldField')).toBeNull();
        expect(changed).toHaveBeenCalledTimes(1);
    });
    it('binds two saved Data Views to separate Read Data View steps in reverse creation order', async () => {
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        const { ANALYTICS_VIEW_ACTION_IDS } = await import('@happier-dev/protocol/artifacts/artifactActionIdsV1');
        const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
            new URL('../../../../../cli/assets/bundled-plugin-manifests/analytics-views.json', import.meta.url)));
        const action = manifest.contributes.actions.find(candidate => candidate.id === ANALYTICS_VIEW_ACTION_IDS.read)!;
        machineRpc.mockResolvedValue({ protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
            installedPackagesById: { [manifest.id]: { id: manifest.id, displayName: 'Data Views', version: manifest.version,
                enabled: true, source: { kind: 'path', locator: '/plugins/analytics-views' } } },
            actionsById: { [`${manifest.id}/${action.id}`]: { id: action.id, pluginId: manifest.id, occurrenceId: 'occurrence-a',
                title: 'Read Data View', scopes: action.scopes, surfaces: action.surfaces, execution: { target: 'daemon' },
                dangerLevel: action.dangerLevel, available: true,
                inputHints: normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema) } } }) });
        const alpha = { id: '07699560-e1e2-48bd-9798-2104dde643a9', title: 'Alpha orders' };
        const beta = { id: '07d9c4a0-6326-4001-988d-08c7a5010659', title: 'Beta orders' };
        for (const { id, title } of [alpha, beta]) {
            const { header, body } = encodeAnalyticsViewArtifact({ title,
                source: { kind: 'database-query', savedQuery: { ownerAccountId: 'account-a', rowId: 'query-orders', revision: 1 } },
                presentation: { kind: 'table' } });
            await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id,
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, kind: deriveArtifactStoredKindV1(header),
                header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }) }) });
        }
        const actionId = formatQualifiedPluginActionId({ pluginId: manifest.id, localId: action.id });
        const initial: WorkflowActionLeafV1[] = [
            { kind: 'action', id: 'read-0', actionId, input: {} },
            { kind: 'action', id: 'read-1', actionId, input: { artifactId: { kind: 'literal', value: `${alpha.id}41` } } },
        ];
        let saved = initial;
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'orders', name: 'Read orders',
            definition: createWorkflowDefinitionFixture({ blocks: initial }) });
        function Editor() {
            const [selected, setSelected] = React.useState(saved);
            return <>{selected.map((block, index) => <harness.WorkflowActionBlockEditor key={block.id} block={block} draft={draft}
                composerScope={{ kind: 'machine', machineId: 'machine-a' }} selected ordinal={index + 1} total={selected.length}
                actions={[]} onSelect={() => {}} testIDPrefix="editor"
                onChangeBlock={next => { saved = saved.map(current => current.id === next.id ? next : current); setSelected(saved); }} />)}</>;
        }
        const screen = await renderScreen(<Editor />);
        for (const [index, view] of [beta, alpha].entries()) {
            const field = `editor-action-read-${index}-field-artifactId-literal`;
            const choice = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === field);
            await vi.waitFor(() => expect(choice()).toBeDefined());
            await act(async () => choice()!.props.onOpenChange(true));
            await waitForHomeGovernance(() => expect(choice()?.props.items.map((item: { title: string }) => item.title))
                .toEqual(expect.arrayContaining([alpha.title, beta.title])));
            await chooseDropdownMenuItem(screen, field, `view:${view.id}`);
        }
        expect(saved.map(block => block.input.artifactId)).toEqual([
            { kind: 'literal', value: beta.id }, { kind: 'literal', value: alpha.id },
        ]);
        await screen.unmount();
    });
    it('chooses the Data View of a series step by name and fills in what the step reads', async () => {
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        const { pluginId, localId } = WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1;
        const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
            new URL('../../../../../cli/assets/bundled-plugin-manifests/analytics-views.json', import.meta.url)));
        const action = manifest.contributes.actions.find(candidate => candidate.id === localId)!;
        machineRpc.mockResolvedValue({ protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Data Views', version: manifest.version,
                enabled: true, source: { kind: 'path', locator: '/plugins/analytics-views' } } },
            actionsById: { [`${pluginId}/${localId}`]: { id: localId, pluginId, occurrenceId: 'occurrence-a',
                title: 'Read Data View series', scopes: action.scopes, surfaces: action.surfaces, execution: { target: 'daemon' },
                dangerLevel: action.dangerLevel, available: true,
                inputHints: normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema) } } }) });
        const savedQuery = { ownerAccountId: 'account-a', rowId: 'query-revenue', revision: 1 };
        for (const [id, title, presentation] of [
            ['view-revenue', 'Revenue per day', { kind: 'chart', series: { periodColumn: 'day', measureColumn: 'revenue', granularity: 'day' } }],
            ['view-orders', 'Open orders', { kind: 'table' }],
        ] as const) {
            const { header, body } = encodeAnalyticsViewArtifact({ title, source: { kind: 'database-query', savedQuery }, presentation });
            await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id,
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, kind: deriveArtifactStoredKindV1(header),
                header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }) }) });
        }
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'series',
            actionId: formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1), input: {} };
        let saved = initial;
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'series', name: 'Metric alert',
            definition: createWorkflowDefinitionFixture({ blocks: [initial] }) });
        function Editor() {
            const [block, setBlock] = React.useState(saved);
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} composerScope={{ kind: 'machine', machineId: 'machine-a' }}
                selected ordinal={1} total={1} actions={[]} onSelect={() => {}} testIDPrefix="editor"
                onChangeBlock={next => { saved = next; setBlock(next); }} />;
        }
        const field = 'editor-action-series-data-view';
        const screen = await renderScreen(<Editor />);
        await vi.waitFor(() => expect(screen.findByTestId(field)).not.toBeNull());
        // The two stored values behind the choice are not fields of their own.
        expect(screen.findByTestId('editor-action-series-field-viewRef')).toBeNull();
        expect(screen.findByTestId('editor-action-series-field-range')).toBeNull();
        const views = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === field)!;
        await act(async () => views().props.onOpenChange(true));
        await waitForHomeGovernance(() => expect(views().props.items.map((item: { title: string }) => item.title))
            .toEqual(expect.arrayContaining(['Revenue per day', 'Open orders'])));

        // A View without numbers over time says so and leaves the step as it was.
        await chooseDropdownMenuItem(screen, field, 'view:view-orders');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.bi.seriesViewNoPeriod'));
        expect(saved.input).toEqual({});

        await chooseDropdownMenuItem(screen, field, 'view:view-revenue');
        await waitForHomeGovernance(() => expect(saved.input).toEqual({
            viewRef: { kind: 'literal', value: { artifactId: 'view-revenue', revision: { headerVersion: 1, bodyVersion: 1 } } },
            range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 },
        }));
        expect(screen.getTextContent()).not.toContain('workflows.bi.seriesViewNoPeriod');
        await screen.unmount();

        const validateRunInput = async (block: WorkflowActionLeafV1) => {
            const unexpectedReference = async (): Promise<never> => { throw new Error('Unexpected reference'); };
            const input = Object.fromEntries(await Promise.all(Object.entries(block.input).map(async ([name, binding]) => [
                name, await resolveWorkflowActionFieldBinding(binding, { inputs: {}, metricSeriesAnchorMs: Date.UTC(2026, 11, 28),
                    resolveResult: unexpectedReference, resolveWorkspace: unexpectedReference }),
            ])));
            return validateExecutionRunProfileResult(input, { kind: 'json', schema: action.inputSchema! });
        };
        expect(await validateRunInput(saved)).toMatchObject({ ok: true });
        const legacyDraft = { ...draft, blocks: [{ ...saved, input: { range: saved.input.range! } }] };
        expect(await validateRunInput(legacyDraft.blocks[0]!)).toMatchObject({ ok: false, issues: [{ pointer: '/viewRef' }] });
        expect.soft(validateWorkflowEditorDraft(legacyDraft).issues).toContainEqual(
            expect.objectContaining({ code: 'missing_required_input', blockId: saved.id, path: '/input/viewRef', severity: 'error' }),
        );

        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(lifetime).not.toBeNull();
        const openDraft = () => renderHook(() => useWorkflowDeviceDraft(lifetime, 'new:series'));
        const device = await openDraft();
        device.getCurrent().write({ baseRevision: null, snapshot: {
            draft: { ...draft, blocks: [saved] }, description: '', projectTarget: null, executionTarget: 'session',
            triggers: { rows: [], project: null, inputs: {} }, incompleteTriggers: { pending: [], edits: {} },
        } });
        await device.unmount();
        const recovery = await openDraft();
        const stored = recovery.getCurrent().recovered;
        recovery.getCurrent().write(null);
        await recovery.unmount();
        const block = stored?.snapshot.draft.blocks[0];
        if (block?.kind !== 'action') throw new Error('The saved step did not recover');
        expect(await validateRunInput(block)).toMatchObject({ ok: true });
        saved = block;

        // Reopened, the step names the View from the Account's opened documents; a View bound to an earlier result keeps its own fields.
        await act(async () => getStorage().getState().applyArtifacts([{ id: 'view-revenue', title: 'Revenue per day',
            header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Revenue per day' }, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true }]));
        const reopened = await renderScreen(<Editor />);
        await waitForHomeGovernance(() => expect(reopened.findAllByType(DropdownMenu).find(node => node.props.testID === field)?.props.items)
            .toContainEqual(expect.objectContaining({ id: 'view:view-revenue', title: 'Revenue per day' })));
        await reopened.unmount();
        saved = { ...initial, input: { ...saved.input, viewRef: { kind: 'input', name: 'view' } } };
        const bound = await renderScreen(<Editor />);
        await vi.waitFor(() => expect(bound.findByTestId('editor-action-series-field-viewRef')).not.toBeNull());
        expect(bound.findByTestId(field)).toBeNull();
        await bound.unmount();

        // Added from the menu, the step is named after its Action: the heading says it, the card does not repeat it.
        saved = { ...initial, name: 'Read Data View series' };
        const named = await renderScreen(<Editor />);
        await vi.waitFor(() => expect(named.findByTestId(field)).not.toBeNull());
        expect(named.findByTestId('editor-action-series-card-title')).toBeNull();
        await named.unmount();
        saved = { ...initial, name: 'Shop revenue' };
        const renamed = await renderScreen(<Editor />);
        await vi.waitFor(() => expect(renamed.findByTestId('editor-action-series-card-title')).not.toBeNull());
        await renamed.unmount();
    });
    it('sets, clears and reopens the review options the real Prepare Action declares', async () => {
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        // The shipped declaration, completed as the daemon completes it, so the test fails if the Action stops declaring them.
        const localId = 'entries/prepare-pull-request-review-v1';
        const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
            new URL('../../../../../cli/assets/bundled-plugin-manifests/triage.json', import.meta.url)));
        const action = manifest.contributes.actions.find(candidate => candidate.id === localId)!;
        const completed = normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema)!;
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
            installedPackagesById: { [manifest.id]: { id: manifest.id, displayName: 'Reviews', version: manifest.version,
                enabled: true, source: { kind: 'path', locator: '/plugins/triage' } } },
            actionsById: { [`${manifest.id}/${localId}`]: { id: localId, pluginId: manifest.id, occurrenceId: 'occurrence-a',
                title: 'Prepare review', scopes: action.scopes, surfaces: action.surfaces, execution: { target: 'daemon' },
                dangerLevel: action.dangerLevel, available: true,
                confirmation: action.confirmation, confirmationWhen: action.confirmationWhen,
                inputHints: overlayPluginActionAuthoredInputHintsV2(completed, action.inputHints) } } });
        machineRpc.mockResolvedValue({ protocolVersion: 1, projection });
        const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'prepare', actionId: `${manifest.id}/actions/${localId}`,
            input: { sessionId: { kind: 'literal', value: 'session-a' } } };
        let saved = initial;
        const changed = vi.fn();
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'prepare', name: 'Review',
            definition: createWorkflowDefinitionFixture({ blocks: [initial] }) });
        function Editor() {
            const [block, setBlock] = React.useState(saved);
            return <harness.WorkflowActionBlockEditor block={block} draft={draft} composerScope={{ kind: 'machine', machineId: 'machine-a' }}
                selected ordinal={1} total={1} actions={[]} onSelect={() => {}} testIDPrefix="editor"
                onChangeBlock={next => { saved = next; changed(); setBlock(next); }} />;
        }
        const row = 'editor-action-prepare-field-reviewRules';
        const paths = `${row}-literal:reviewRules.ignorePaths`;
        // What a saved Workflow keeps is JSON: each opening reads it back through that.
        const open = async (block: WorkflowActionLeafV1) => {
            saved = JSON.parse(JSON.stringify(block));
            changed.mockClear();
            const screen = await renderScreen(<Editor />);
            await vi.waitFor(() => expect(screen.findByTestId('editor-action-prepare-more-settings')).not.toBeNull());
            return screen;
        };
        const severity = (screen: Awaited<ReturnType<typeof open>>) => screen.root.findAll(node =>
            node.props.field?.path === 'reviewRules.inlineThreshold' && typeof node.props.onChange === 'function')[0]!;

        const first = await open(initial);
        expect(first.findByTestId(row)).toBeNull();
        await first.pressByTestIdAsync('editor-action-prepare-more-settings');
        // Both inputs the Action takes stay in the form, and neither one's own fields became required of the other.
        expect(first.findByTestId('editor-action-prepare-field-comparisonSource')).not.toBeNull();
        expect(first.findByTestId('editor-action-prepare-field-expectedHeadSha-required')).toBeNull();
        await first.pressByTestIdAsync(`${row}-set`);
        // Open for its fields, with nothing written until one has a value.
        expect(changed).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(severity(first).props.options.map((option: { label: string }) => option.label))
            .toEqual(['Blocker', 'High', 'Medium', 'Low', 'Nit']));
        await act(async () => first.changeTextByTestId(paths, 'dist/**\ndocs/**'));
        await act(async () => severity(first).props.onChange('high'));
        const both = { ...initial.input, reviewRules: { kind: 'literal', value: { ignorePaths: ['dist/**', 'docs/**'], inlineThreshold: 'high' } } };
        expect(saved.input).toEqual(both);
        await first.unmount();

        const reopened = await open(saved);
        expect(reopened.findByTestId(paths)?.props.value).toBe('dist/**\ndocs/**');
        expect(severity(reopened).props.value).toBe('high');
        expect(changed).not.toHaveBeenCalled();
        await act(async () => reopened.changeTextByTestId(paths, ''));
        expect(saved.input).toEqual({ ...initial.input, reviewRules: { kind: 'literal', value: { inlineThreshold: 'high' } } });
        await reopened.unmount();

        // Its last field emptied, the group is no longer an input, and its field stays to type in.
        const last = await open({ ...initial, input: { ...initial.input, reviewRules: { kind: 'literal', value: { ignorePaths: ['dist/**'] } } } });
        await act(async () => last.changeTextByTestId(paths, ''));
        expect(saved.input).toEqual(initial.input);
        await act(async () => last.changeTextByTestId(paths, 'docs/**'));
        expect(saved.input.reviewRules).toEqual({ kind: 'literal', value: { ignorePaths: ['docs/**'] } });
        await chooseDropdownMenuItem(last, `${row}-input-0-actions`, 'remove');
        expect(saved.input).toEqual(initial.input);
        expect(last.findByTestId(paths)).toBeNull();
        await last.unmount();

        // The built-in review binds the group to a Workflow input; a fixed value in its place starts as the group's fields.
        const bound = await open({ ...initial, input: { ...initial.input, reviewRules: { kind: 'input', name: 'reviewRules' } } });
        await chooseDropdownMenuItem(bound, `${row}-input-0-value-trigger`, '$fixed');
        expect(saved.input).toEqual(initial.input);
        await act(async () => severity(bound).props.onChange('low'));
        expect(saved.input.reviewRules).toEqual({ kind: 'literal', value: { inlineThreshold: 'low' } });
        await bound.unmount();

        const resolved: WorkflowActionLeafV1 = {
            ...initial,
            input: { ...initial.input, kind: { kind: 'literal', value: 'resolvedPullRequestForSession' } },
        };
        const reopenedResolved = await open(resolved);
        await reopenedResolved.pressByTestIdAsync('editor-action-prepare-more-settings');
        expect(reopenedResolved.findByTestId('editor-action-prepare-field-kind')).not.toBeNull();
        expect(reopenedResolved.findByTestId(row)).toBeNull();
        expect(saved.input).toEqual(resolved.input);
        expect(changed).not.toHaveBeenCalled();
    });
    it.each([
        { actionId: 'mcp.rules.set', key: 'items', before: [{ serverId: 'github', name: 'GitHub' }], after: [{ serverId: 'github', name: 'GitHub' }, { serverId: 'linear', name: 'Linear' }] },
        { actionId: 'machines.presets.create', key: 'recipients', before: [{ accountId: 'account-b' }], after: [{ accountId: 'account-c' }] },
    ])('keeps the saved $key list of $actionId readable and editable as a list', async ({ actionId, key, before, after }) => {
        const block: WorkflowActionLeafV1 = { kind: 'action', id: 'list', actionId, input: { [key]: { kind: 'literal', value: before } } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'list', name: 'List',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const changed = vi.fn<(block: WorkflowActionLeafV1) => void>();
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft} selected ordinal={1} total={1}
            actions={[]} onSelect={() => {}} onChangeBlock={changed} testIDPrefix="editor" />);
        const list = `editor-action-list-field-${key}-input-0-literal`;
        expect(JSON.parse(screen.findByTestId(list)?.props.value)).toEqual(before);
        expect(changed).not.toHaveBeenCalled();
        await act(async () => screen.changeTextByTestId(list, JSON.stringify(after)));
        expect(changed.mock.lastCall?.[0].input[key]).toEqual({ kind: 'literal', value: after });
    });
});

describe('How and where it runs sentence (QA-WAVE-1115)', () => {
    const claude = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const renderCard = async (defaults: Record<string, unknown>, showsWorkflowAgent: boolean, phone?: Readonly<{ expanded: boolean }>) => {
        const base = buildWorkflowEditorDraftFromDefinition({ draftId: 'sentence', name: 'Workflow', definition });
        const { WorkflowHowAndWhereCard } = await import('./WorkflowHowAndWhereCard');
        const { createWorkflowEditorReadable } = await import('./workflowEditorDraftStore');
        const { WorkflowDocumentGridContext } = await import('./workflowEditorStyles');
        return renderScreen(<WorkflowHowAndWhereCard draftStore={createWorkflowEditorReadable({ ...base, defaults: { ...base.defaults, ...defaults } })}
            onChange={() => {}} documentEditable showsWorkflowAgent={showsWorkflowAgent} accountLifetime={null} whereRef={React.createRef()}
            projectTarget={null} machineName={null} projectMachines={undefined} onChangeProjectTarget={undefined}
            executionTarget={undefined} runAsTargets={undefined} onChangeExecutionTarget={undefined}
            authoringFacts={{ agentTargets: [{ id: 'agent:happier.agent.claude/claude', label: 'Claude Code', target: claude, agentId: 'claude' }], profiles: [{ id: 'kiln-job', label: 'Kiln job' }] }}
            expanded={phone?.expanded ?? false} onExpandedChange={() => {}} testIDPrefix="sentence" />, { wrapper: ({ children }: React.PropsWithChildren) =>
            <WorkflowDocumentGridContext.Provider value={phone ? 'compact' : 'wide'}>{children}</WorkflowDocumentGridContext.Provider> });
    };
    const summary = (screen: Awaited<ReturnType<typeof renderCard>>) => String(screen.findByTestId('sentence-how-where-summary')?.props.children);

    it('keeps the inherited Session settings when every step chooses its own engine (WF-REDESIGN-1116)', async () => {
        // An engine override drops only the engine, model and effort: permissions, approvals and the
        // connected service still come from the workflow, so "Who runs it" stays, without the engine.
        const base = buildWorkflowEditorDraftFromDefinition({ draftId: 'own-engine', name: 'Workflow', definition });
        const { WorkflowHowAndWhereCard } = await import('./WorkflowHowAndWhereCard');
        const { createWorkflowEditorReadable } = await import('./workflowEditorDraftStore');
        const screen = await renderScreen(<WorkflowHowAndWhereCard draftStore={createWorkflowEditorReadable(base)}
            onChange={() => {}} documentEditable showsWorkflowAgent={false} hasSteps usesApprovalProfile accountLifetime={null} whereRef={React.createRef()}
            projectTarget={null} machineName={null} projectMachines={undefined} onChangeProjectTarget={undefined}
            executionTarget={undefined} runAsTargets={undefined} onChangeExecutionTarget={undefined}
            authoringFacts={{ agentTargets: [{ id: 'agent:happier.agent.claude/claude', label: 'Claude Code', target: claude, agentId: 'claude' }] }}
            expanded onExpandedChange={() => {}} testIDPrefix="sentence" />);
        expect(screen.findByTestId('sentence-how-where-who')).not.toBeNull();
        expect(screen.findByTestId('sentence-header-engine-agentTarget')).toBeNull();
    });

    it('sets the first default Preset for a step that selects its own Role', async () => {
        const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
        const { readWorkflowBlockShape, resolveEffectiveWorkflowStepExecution } = await import('@/sync/domains/workflows/workflowAuthoring');
        const base = buildWorkflowEditorDraftFromDefinition({ draftId: 'default-preset', name: 'Workflow',
            definition: { ...definition, blocks: definition.blocks.map(block => block.kind === 'step'
                ? { ...block, execution: { roleId: 'local_builder' } } : block) } });
        const step = base.blocks[0];
        if (step?.kind !== 'step') throw new Error('Expected the Builder step');
        const changed = vi.fn<(draft: typeof base) => void>();
        const screen = await renderScreen(<WorkflowHowAndWhereCard draftStore={createWorkflowEditorReadable(base)}
            onChange={changed} documentEditable {...readWorkflowBlockShape(base)} accountLifetime={null} whereRef={React.createRef()}
            projectTarget={null} machineName={null} projectMachines={undefined} onChangeProjectTarget={undefined}
            executionTarget={undefined} runAsTargets={undefined} onChangeExecutionTarget={undefined}
            authoringFacts={{ profiles: [{ id: 'guest-preset', label: 'Guest OpenCode' }] }}
            testIDPrefix="defaults" />);
        await screen.pressByTestIdAsync('defaults-header-engine-profileId');
        const picker = screen.findAllByType(AgentInputChipPickerPopover).find(node => node.props.open);
        expect(picker?.props.options).toContainEqual(expect.objectContaining({ id: 'guest-preset', label: 'Guest OpenCode' }));
        await act(async () => picker?.props.onSelect('guest-preset'));
        const saved = changed.mock.lastCall?.[0];
        expect(saved?.defaults.profileId).toBe('guest-preset');
        expect(saved?.blocks[0]).toMatchObject({ execution: { roleId: 'local_builder' } });
        expect(saved && resolveEffectiveWorkflowStepExecution(saved, step).profileId).toBe('guest-preset');
    });

    it.each([true, false])('names and offers the chosen Preset once (an Agent step uses it: %s)', async (showsWorkflowAgent) => {
        const defaults = { profileId: 'kiln-job' };
        const closed = await renderCard(defaults, showsWorkflowAgent, { expanded: false });
        expect.soft(summary(closed).match(/Kiln job/g)).toEqual(['Kiln job']);
        const opened = await renderCard(defaults, showsWorkflowAgent, { expanded: true });
        await opened.pressByTestIdAsync('sentence-more-settings-toggle');
        expect(['sentence-header-engine-profileId', 'sentence-more-settings-session-profileId']
            .filter(id => opened.findByTestId(id) !== null)).toEqual(['sentence-header-engine-profileId']);
    });

    it('leaves the Agent out until the workflow chooses one, and when no step uses it', async () => {
        expect(summary(await renderCard({}, true))).toBe('workflows.page.sections.howWhereNoMachineSession|agent=none');
        expect(summary(await renderCard({ agentTarget: claude }, false))).toBe('workflows.page.sections.howWhereNoMachineSession|agent=none');
        const chosen = summary(await renderCard({ agentTarget: claude }, true));
        expect(chosen).not.toContain('agent=none');
        expect(chosen).not.toContain('agentInput.agent.unselected');
    });
});

describe('workflow and step settings (round 1116b)', () => {
    const claude = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const facts = () => ({ agentTargets: [{ id: 'agent:happier.agent.claude/claude', label: 'Claude Code', target: claude, agentId: 'claude' as const }],
        connectedServices: { serverId } });
    const draftWith = (stepExecution: Record<string, unknown> = {}) => {
        const base = buildWorkflowEditorDraftFromDefinition({ draftId: 'scopes', name: 'Workflow', definition });
        return { ...base, defaults: { ...base.defaults, agentTarget: claude },
            blocks: base.blocks.map((block) => block.kind === 'step' ? { ...block, execution: stepExecution } : block) };
    };

    it('shows an Agent step’s Session as chips at its foot: inherited quiet, changed marked (WF-REDESIGN-1116)', async () => {
        const { WorkflowStepOptionChips } = await import('./WorkflowStepCardChips');
        const { readWorkflowStepRunsIn, resolveEffectiveWorkflowStepExecution } = await import('@/sync/domains/workflows/workflowAuthoring');
        const render = async (stepExecution: Record<string, unknown>) => {
            const draft = draftWith(stepExecution);
            const step = draft.blocks.find((block) => block.kind === 'step');
            if (step?.kind !== 'step') throw new Error('fixture has no step');
            return renderScreen(<WorkflowStepOptionChips editable step={step} effective={resolveEffectiveWorkflowStepExecution(draft, step)}
                runsIn={readWorkflowStepRunsIn(draft, step)} workflowSettings={draft.defaults.settings} changes={[]} onOpenOptions={() => {}} authoringFacts={facts()} inheritedWorkspaceLabel="Same as the workflow"
                blockLabel="Analyze" testIDPrefix="foot" />);
        };
        // A step that changes nothing still shows who runs it and where it works.
        const plain = await render({});
        expect(plain.findHostByTestId('foot-session-approvalProfileId')).not.toBeNull();
        expect(plain.findHostByTestId('foot-session-approvalProfileId')?.props.accessibilityHint).not.toBe('workflows.page.changedForStep');
        expect(plain.findHostByTestId('foot-workspace')).not.toBeNull();
        // A changed field is the marked chip.
        const changed = await render({ permissionMode: 'plan' });
        expect(changed.findHostByTestId('foot-session-permissionMode')?.props.accessibilityHint).toBe('workflows.page.changedForStep');
    });

    it('keeps an Agent step’s Session chips on its card at rest, read-only (WF-REDESIGN-1116)', async () => {
        const { WorkflowBlockSummary } = await import('./WorkflowBlockSummary');
        const draft = draftWith({});
        const step = draft.blocks.find((block) => block.kind === 'step');
        if (step?.kind !== 'step') throw new Error('fixture has no step');
        const selected = vi.fn();
        const screen = await renderScreen(<WorkflowBlockSummary block={step} summary="Analyze it" draft={draft} authoringFacts={facts()}
            ordinal={1} visibleOrdinal="1" total={1} actions={[]} issue={null} onSelect={selected} inLane={false} testIDPrefix="rest" />);
        expect(screen.findHostByTestId(`rest-step-${step.id}-session-approvalProfileId`)).not.toBeNull();
        expect(screen.findHostByTestId(`rest-step-${step.id}-workspace`)).not.toBeNull();
        // "…" at rest opens the step: its options live with the open card.
        await screen.pressByTestIdAsync(`rest-step-${step.id}-customize`);
        expect(selected).toHaveBeenCalledWith(step.id);
    });

    it('leaves Agent-owned fields out of More settings while no workflow engine answers them (WF-REDESIGN-1116)', async () => {
        const base = buildWorkflowEditorDraftFromDefinition({ draftId: 'no-engine', name: 'Workflow', definition });
        const screen = await renderScreen(<WorkflowMoreSettings draftStore={createWorkflowEditorReadable(base)} onChange={() => {}}
            documentEditable authoringFacts={facts()} testIDPrefix="scope" />);
        await screen.pressByTestIdAsync('scope-more-settings-toggle');
        // The engine is "Who runs it" or each step's header: rows waiting on it would only say "Unavailable".
        const unavailable = screen.root.findAll((node) => typeof node.props?.testID === 'string'
            && node.props.testID.startsWith('scope-more-settings-session-') && node.props.testID.endsWith('-unavailable'));
        expect(unavailable.map((node) => node.props.testID)).toEqual([]);
    });

    it('lists every Session field a step inherits in More settings, the tool policy included', async () => {
        const screen = await renderScreen(<WorkflowMoreSettings draftStore={createWorkflowEditorReadable(draftWith())} onChange={() => {}}
            documentEditable authoringFacts={facts()} testIDPrefix="scope" />);
        await screen.pressByTestIdAsync('scope-more-settings-toggle');
        expect(screen.findByTestId('scope-more-settings-session-allowedTools-input')).not.toBeNull();
        expect(screen.findByTestId('scope-more-settings-session-unlistedTools')
            ?? screen.findByTestId('scope-more-settings-session-unlistedTools-unavailable')).not.toBeNull();
    });

    it('resets a changed step field through its own chip picker', async () => {
        const changed = vi.fn();
        const screen = await renderScreen(<harness.WorkflowInspector subject={{ kind: 'block', blockId: 'analyze' }} presentation="popover"
            draft={draftWith({ permissionMode: 'plan' })} testIDPrefix="step" onChange={changed} authoringFacts={facts()} />);
        // The engine lives in the card header; the popover holds the remaining Session chips.
        expect(screen.findByTestId('step-agent-row')).toBeNull();
        expect(screen.findHostByTestId('step-control-permissionMode')?.props.accessibilityHint).toBe('workflows.page.changedForStep');
        await screen.pressByTestIdAsync('step-control-permissionMode');
        const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
        const picker = screen.findAllByType(AgentInputChipPickerPopover).find(node => node.props.open);
        expect(picker).toBeDefined();
        await act(async () => { picker!.props.onSelect(picker!.props.options[0].id); });
        const next = changed.mock.calls.at(-1)?.[0];
        const step = next.blocks.find((block: { id: string }) => block.id === 'analyze');
        expect(Object.hasOwn(step.execution ?? {}, 'permissionMode')).toBe(false);
    });

    it('renders an editable built-in Action step without triggering eager Action catalog discovery', async () => {
        const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        const { readCachedDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const { WORKFLOW_STEP_ACTION_CATALOG_SECTIONS } = await import('@/sync/domains/plugins/ui/projectionSections');
        const unrelated = getActionSpec('teams.archive');
        const deferred = Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get;
        const block = { kind: 'action' as const, id: 'cmd', actionId: 'machines.command.run', input: {
            command: { kind: 'literal' as const, value: 'echo ok' },
        } };
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'builtin-action', name: 'Built-in Action',
            definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
        const screen = await renderScreen(<harness.WorkflowActionBlockEditor block={block} draft={draft}
            composerScope={{ kind: 'machine', machineId: 'machine-a', serverId }}
            ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={() => {}} testIDPrefix="editor" />);
        expect(screen.findByTestId('editor-action-cmd-field-command')).not.toBeNull();
        expect(machineRpc).not.toHaveBeenCalled();
        expect(readCachedDaemonMergedProjectionCacheEntry({
            machineId: 'machine-a', serverId, sections: WORKFLOW_STEP_ACTION_CATALOG_SECTIONS,
        })?.workflowActionCatalog.current ?? null).toBeNull();
        if (typeof deferred === 'function') {
            expect(Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get).toBe(deferred);
        }
    });

    it('defers Action trigger catalog discovery until the Action picker opens', async () => {
        const { WorkflowTriggerBlock } = await import('../triggers/WorkflowTriggerBlock');
        const { readCachedDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const { WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS } = await import('@/sync/domains/plugins/ui/projectionSections');
        const screen = await renderScreen(<WorkflowTriggerBlock
            testID="trigger"
            enabled
            title="Before running a command"
            when={{ kind: 'action', phase: 'before', actionIds: ['machines.command.run'] }}
            incomplete={false}
            startOptions={[]}
            machineId="machine-a"
            serverId={serverId}
            onChangeWhen={() => {}}
            onSelectStart={() => {}}
            onRemove={() => {}}
        />);
        expect(machineRpc).not.toHaveBeenCalled();
        expect(readCachedDaemonMergedProjectionCacheEntry({
            machineId: 'machine-a', serverId, sections: WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS,
        })?.workflowActionCatalog.current ?? null).toBeNull();
        await screen.pressByTestIdAsync('trigger-action.trigger');
        await waitForHomeGovernance(() => expect(machineRpc).toHaveBeenCalled());
    });
});
