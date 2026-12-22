import { expect, it } from 'vitest';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { type TargetActionApprovalRequestV1, TARGET_ACTION_APPROVAL_LIMITS_V1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import {
    createActionExecutor,
    createWorkflowAccountRunActionOwner,
    admitWorkflowProjectWorkspace,
    type ActionExecutorContext,
    type ActionExecutorDeps,
    actionSpecToActionDefinitionV1,
    freezeWorkflowActionContractV1,
    ACTION_INVOKE_ACTION_ID_V1,
    ActionIdSchema,
    getActionSpec,
    StrictJsonValueSchema,
    PluginPortableReleaseManifestV1Schema,
    createSessionBoardFailureV1,
    SessionBoardItemUpsertInputV1Schema,
    applySessionBoardItemPlacementV1,
    resolveSessionBoardItemPlacementDestinationV1,
    resolveConfiguredWidgetInputs,
    WorkflowRunStartRequestV1Schema,
    decodeExecutionRunProfileResult,
    validateActionSessionAddressV1,
    normalizePluginWorkflowContributionV1,
    materializeWorkflowAcceptedSnapshotV1,
} from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { SESSION_BOARD_ACTION_IDS_V1, WORKFLOW_RUN_START_ACTION_ID_V1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/plugin-sdk/automations';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '../../../../../apps/cli/src/daemon/workflows/workflowCoordinator.testkit';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from '../../../../../apps/cli/src/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createTargetActionExecutor } from '../../../../../apps/cli/src/plugins/runtime/invocation/actionExecutor';
import { createUnavailablePluginInvocationServiceBinding } from '../../../../../apps/cli/src/plugins/runtime/invocation/services/factory';
import { createTargetActionCurrentIntentAdapter } from '../../../../../apps/cli/src/session/actions/approvals/targetActionCurrentIntent';
import { createCliWidgetInputActionDepsV1 } from '../../../../../apps/cli/src/session/actions/widgetInputActionDeps';
import { readCliWidgetCatalogProjectionV1 } from '../../../../../apps/cli/src/session/actions/widgetCatalogProjection';
import { loadBundledPluginLocatorResult } from '../../../../../apps/cli/src/plugins/projection/registry/builtIn/locators';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../../../../../apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { projectLoadedPluginContributes } from '../../../../../apps/cli/src/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '../../../../../apps/cli/src/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginProjectionV2 } from '../../../../../apps/cli/src/plugins/projection/registry/projection/v2';
import { createPluginRuntimeOccurrenceId } from '../../../../../apps/cli/src/plugins/runtime/runtimeSlots';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { createDesignMixFixture, parentMessageRef, pinned, work } from '../../testkit/designMixFixture.js';
import { designPanelStartAction } from '../actions/designPanelActions.js';
import { designActions } from '../actions/designActions.js';
import { designPanelResultActions } from '../actions/designPanelResultActions.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { designPlacements, DESIGN_PANEL_CARD_ID } from '../ui/designPage.js';
import { designPanelPublication, DESIGN_PANEL_WORKFLOW } from './designPanel.js';
import { DesignPanelSummarySchema } from './designPanelResults.js';

it.each([
    { judge: 'absent', allFailed: false },
    { judge: 'large_seed', allFailed: false },
    { judge: 'failed', allFailed: false },
    { judge: 'ranked', allFailed: false },
    { judge: 'retained', allFailed: false },
    { judge: 'foreign_reference', allFailed: false },
    { judge: 'unreadable', allFailed: false },
    { judge: 'no_candidates', allFailed: true },
    { judge: 'hallucinated_reference', allFailed: false },
    { judge: 'seed_reference', allFailed: false },
    { judge: 'save_failed', allFailed: false },
] as const)('publishes the retained variants and handles the $judge judge when allFailed=$allFailed', async ({ judge, allFailed }) => {
    const workspace = { machineId: 'remote-machine', directory: '/repo', checkoutRootPath: '/repo' };
    const runId = '1283b2cc-47fb-4324-b19a-3053514b5001';
    const originSessionId = 'coding-session';
    const accountId = 'requester';
    const session = { serverId: 'home', sessionId: originSessionId };
    const target = { ref: { serverId: 'home', artifactId: 'artifact' }, revision: { headerVersion: 1, bodyVersion: 3 },
        frames: [{ frameId: 'hero', frameRevision: 3 }] };
    const signal = new AbortController().signal;
    const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
    const store = createInMemoryWorkflowCoordinatorStore();
    const requests: unknown[] = [];
    const candidateReads: { id: string; input: unknown }[] = [];
    const retained = judge === 'retained';
    const refOnly = judge === 'hallucinated_reference' || judge === 'seed_reference';
    const saveFails = judge === 'save_failed';
    const largeSeed = judge === 'large_seed';
    const savedRevision = { headerVersion: largeSeed ? 1 : 2, bodyVersion: 1 };
    const originalText = largeSeed ? 'Original pinned hero '.repeat(11_500) : 'Original hero';
    const seed = work(originalText, { ...pinned('artifact'), frameId: 'hero', frameRevision: 3 });
    seed.themeModes = [
        { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-brand': '#f03' } },
        { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-brand': '#09f' } },
    ];
    seed.viewports = [{ id: 'phone', name: 'Phone', width: 390, height: 844 }];
    seed.frames.hero!.viewportId = 'phone';
    seed.frames.hero!.modeId = 'light';
    seed.breakpoints = [1024];
    seed.designSystem = { serverId: 'home', artifactId: 'brand-system', bodyVersion: 2 };
    if (largeSeed) expect(Buffer.byteLength(JSON.stringify(seed))).toBeGreaterThan(TARGET_ACTION_APPROVAL_LIMITS_V1.artifactJsonBytes);
    const seedReads: unknown[] = [];
    const saved = new Map<string, { header: Record<string, unknown>; body: ReturnType<typeof work> }>();
    const candidate = (artifactId: string) => ({
        variant: { serverId: 'home', artifactId, revision: savedRevision },
        frameIds: Object.keys(saved.get(artifactId)!.body.frames),
    });
    const judgeInputs: unknown[] = [];
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const panelPlacement = designPlacements.find(placement => placement.id === DESIGN_PANEL_CARD_ID);
    if (panelPlacement?.container !== 'widget') throw new Error('Expected the Design Panel widget placement');
    const { inputs, inputSchema, sizeDeclaration, sessionInputPath } = panelPlacement;
    const descriptor = { inputs, inputSchema, sizeDeclaration, sessionInputPath };
    const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(candidate => candidate.pluginId === DESIGN_PLUGIN_ID);
    if (!locator) throw new Error('Expected the bundled Design plugin');
    const loaded = loadBundledPluginLocatorResult([locator]);
    expect(loaded.pluginFailures).toEqual([]);
    const projection = buildPluginProjectionV2({ generation: 1, registry: createResolvedContributionRegistry(
        { ...projectLoadedPluginContributes({ loadResult: { loadedPlugins: loaded.loadedPlugins, diagnosticsByPluginId: {} },
            admittedGraph: loaded.admittedGraph, provenance: 'first_party' }),
        occurrenceIdsByPluginId: { [DESIGN_PLUGIN_ID]: createPluginRuntimeOccurrenceId(DESIGN_PLUGIN_ID) } },
    ) });
    const widgetCandidates = readCliWidgetCatalogProjectionV1(projection);
    const panelActions = {
        ...designPanelResultActions,
        [DESIGN_ACTION_IDS.read]: designActions[DESIGN_ACTION_IDS.read],
        [DESIGN_ACTION_IDS.create]: designActions[DESIGN_ACTION_IDS.create],
    };
    const declarations = manifest.contributes.actions.filter(action => Object.hasOwn(panelActions, action.id))
        .map(action => projectDaemonContributedActionDefinition(manifest, action));
    const listDeclarations = () => declarations;
    const approvals = new Map<string, TargetActionApprovalRequestV1>();
    const unavailableReasons: string[] = [];
    // The test stores approval Artifacts in memory. Creation, consent, and
    // settlement still use the same target Action owners as the Workflow host.
    const readApproval = async (id: string) => approvals.get(id) ?? null;
    const updateApproval = async ({ artifactId, request }: { artifactId: string; request: TargetActionApprovalRequestV1 }) => {
        const previous = approvals.get(artifactId);
        if (!previous) throw new Error('Expected the published Save approval');
        const result = admitTargetActionApprovalTransition(previous, request);
        if (result.ok) approvals.set(artifactId, request);
        return result;
    };
    const decide = createTargetActionApprovalDecision({
        read: readApproval, update: updateApproval, hasLiveInvocation: id => approvals.has(id),
    });
    const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
        async create(request, onReady) {
            const artifactId = `save-approval-${approvals.size + 1}`;
            approvals.set(artifactId, request);
            onReady?.({ artifactId, request });
            return { artifactId };
        },
        read: readApproval, update: updateApproval,
    });
    const existingTabs = judge === 'absent' ? [] : [{ id: 'notes', title: 'Notes', items: [{ itemId: 'original', width: 'full' as const }] }];
    const deps: ActionExecutorDeps = {
        listContributedActionDefinitions: listDeclarations,
        readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDeclarations),
        async invokeContributedAction({ action, input, context, signal }) {
            if (action.pluginId !== DESIGN_PLUGIN_ID || !Object.hasOwn(panelActions, action.localId)) {
                throw new Error('Unexpected contributed Workflow Action');
            }
            const handler = panelActions[action.localId as keyof typeof panelActions];
            // The account executor transport is the only fixture boundary here.
            const port = {
                plugin: { id: DESIGN_PLUGIN_ID, version: PLUGIN_MANIFEST.version }, signal: signal ?? context.signal,
                accountScope: { serverId: context.serverId, accountId: context.expectedAccountId },
                services: { storage: { account: { kv: { get: async () => ({ value: { breakpoints: [390], alwaysIncludePersonalBreakpoints: true } }) } } }, actions: { async execute(id: string, value: unknown) {
                    expect(context.expectedAccountId).toBe(accountId);
                    if (id === 'artifact.create') {
                        const create = ArtifactActionInputSchemasV1[id].parse(value);
                        if (!('body' in create)) throw new Error('Expected the inline Design variant');
                        if (saveFails) throw new PluginError({ code: 'artifact_create_failed', message: 'Save failed' });
                        expect(create.header.kind).toBe(DESIGN_WORK_ARTIFACT_KIND_V1);
                        const artifactId = `committed-${saved.size + 1}`;
                        saved.set(artifactId, { header: create.header, body: DesignWorkV1Schema.parse(JSON.parse(create.body)) });
                        return { artifactId, revision: savedRevision };
                    }
                    if (id !== 'artifact.get') throw new Error(`Unexpected Artifact read: ${id}`);
                    const read = ArtifactActionInputSchemasV1[id].parse(value);
                    if (read.artifactId === 'artifact') {
                        seedReads.push(read);
                        return { artifact: { artifactId: read.artifactId, revision: read.revision,
                            header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Seed' }, body: JSON.stringify(seed) } };
                    }
                    candidateReads.push({ id, input: value });
                    if (judge === 'unreadable') throw new PluginError({ code: 'artifact_encryption_material_unavailable', message: 'Artifact unavailable' });
                    const artifact = saved.get(read.artifactId);
                    if (!artifact) throw new PluginError({ code: 'artifact_not_found', message: 'Artifact unavailable' });
                    expect(read.revision).toEqual(savedRevision);
                    return { artifact: {
                        artifactId: read.artifactId, revision: retained ? { ...savedRevision, headerVersion: 3 } : savedRevision,
                        header: artifact.header, body: JSON.stringify(artifact.body),
                    } };
                } } },
            } as unknown as PluginAccountActionContext;
            const payload = StrictJsonValueSchema.parse(input);
            if (!largeSeed || action.localId !== DESIGN_ACTION_IDS.panelSaveVariant) {
                return { ok: true, result: await handler.run(payload, port) };
            }
            const save = designPanelResultActions[DESIGN_ACTION_IDS.panelSaveVariant];
            const targetExecutor = createTargetActionExecutor({
                resolve: () => ({ ...save, qualifiedId: `${DESIGN_PLUGIN_ID}/actions/${action.localId}`,
                    pluginId: DESIGN_PLUGIN_ID, localId: action.localId, occurrenceId: 'save-occurrence', input: payload,
                    hostAccess: [], accountId, sourceCustody: { kind: 'development', registeredRootId: 'design' },
                    policyFingerprint: 'b'.repeat(64) }),
                resolveAuthorizationFacts: () => ({ generation: { targetGeneration: 'save-occurrence',
                    desiredGeneration: 'save-occurrence', appliedGeneration: 'save-occurrence' },
                    resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
                resolveHostBinding: async resolved => ({ action: resolved,
                    serviceBinding: createUnavailablePluginInvocationServiceBinding('save-occurrence', 'panel-save') }),
                requestCurrentIntent: request => requestCurrentIntent({
                    ...request, approvalInputCustody: 'live_only',
                    reportUnavailable: reason => unavailableReasons.push(reason),
                    async onLiveApprovalRequested(artifactId) {
                        expect(saved.size).toBe(0);
                        expect(await decide({ artifactId, decision: 'approve',
                            context: { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId } }))
                            .toMatchObject({ ok: true });
                    },
                }),
                invoke: async resolved => ({ status: 'executed', value: await save.run(StrictJsonValueSchema.parse(resolved.input), port) }),
            });
            const outcome = await targetExecutor.execute({ pluginId: DESIGN_PLUGIN_ID, localId: action.localId,
                input: payload, surface: 'agent', invocationAuthority: 'account_automation', requireCurrentIntent: true, signal });
            return outcome.status === 'executed' ? { ok: true, result: outcome.value }
                : { ok: false, errorCode: 'code' in outcome ? outcome.code : 'approval_required', error: 'Panel Save did not execute' };
        },
        widgetAccountScope: () => ({ serverId: 'home', accountId: 'requester' }),
        ...createCliWidgetInputActionDepsV1({
            getDeps: () => deps, serverId: session.serverId, accountId,
            readCandidates: async (_signal, owner) => owner?.sessionId === originSessionId ? widgetCandidates : [],
            validateSession: async address => address.serverId === session.serverId && address.sessionId === session.sessionId,
        }),
        sessionBoardAction: async ({ actionId, input }) => {
            if (actionId === SESSION_BOARD_ACTION_IDS_V1[0]) return {
                v: 1, serverId: session.serverId, sessionId: originSessionId,
                capabilities: { readTranscript: true, editSessionRecords: true },
                layout: existingTabs.length ? { revision, document: { v: 1, tabs: existingTabs } } : null,
                items: [], incomplete: false, page: { hasNext: false, cursor: null },
            };
            const request = SessionBoardItemUpsertInputV1Schema.parse(input);
            const placement = { itemId: request.itemId, placement: request.placement ?? {} };
            const placed = applySessionBoardItemPlacementV1({ v: 1, tabs: existingTabs }, placement);
            if (!placed.ok) return createSessionBoardFailureV1(placed.error);
            expect(placed.layout.tabs.slice(0, existingTabs.length)).toEqual(existingTabs);
            const destination = resolveSessionBoardItemPlacementDestinationV1(placed.layout, placement);
            if (!destination) throw new Error('Expected the published Board placement');
            if (!('item' in request) || request.item.source.kind !== 'widget') throw new Error('Expected a Widget');
            expect(resolveConfiguredWidgetInputs({ instance: request.item.source.instance, descriptor,
                providedContext: {}, viewerValues: {} })).toMatchObject({ status: 'ready', input: { session, panelRunId: runId } });
            requests.push(request);
            return { v: 1, serverId: 'home', sessionId: originSessionId,
                result: { operation: 'upsert_item', itemId: request.itemId, outcome: 'created',
                    itemRevision: revision, layoutRevision: revision },
                destination, itemDestination: request.destination,
                preview: { title: 'Design panel', sourceKind: 'widget' } };
        },
    };
    const executor = createActionExecutor(deps);
    if (judge === 'absent') {
        const { source } = designPanelPublication(runId, session);
        const boardInput = { sessionId: originSessionId, itemId: runId, expectedItemRevision: null, destination: 'both', placement: {},
            item: { v: 1, title: 'Design panel', frame: 'card', height: { mode: 'auto', fallback: 'regular' }, source } };
        const boardContext = { surface: 'agent', serverId: session.serverId, defaultSessionId: originSessionId,
            expectedAccountId: accountId, bypassApprovals: true } as const;
        await expect(executor.execute(SESSION_BOARD_ACTION_IDS_V1[1], { ...boardInput, item: { ...boardInput.item,
            source: { ...source, instance: { ...source.instance, definition: { kind: 'installed',
                surface: { pluginId: DESIGN_PLUGIN_ID, localId: 'missing-widget' } } } },
        } }, boardContext)).resolves.toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid',
            details: { fields: [{ path: 'input', reasonCode: 'widget_type_unavailable' }] } });
    }
    const muse = { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } } as const;
    const judgeAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const engines = ['meta/muse-spark-1.3-contributor', 'meta/muse-spark-1.2-contributor']
        .map(modelId => ({ agentTarget: muse, modelSelection: {
            v: 2, updatedAt: 1, ref: { source: 'team_resource', agentTargetKey: 'agent:happier.agent.muse/muse',
                modelId, teamId: 'design-team', resourceId: 'muse-share', expectedResourceRevision: 7, deliveryMode: 'brokered' },
        } }));
    const launches: unknown[] = [];
    const critiques: unknown[] = [];
    let bothStarted!: () => void;
    const parallel = new Promise<void>(resolve => { bothStarted = resolve; });
    const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({ ok: true, workspace }),
        async executeStep(params) {
            await params.beforeInputAdmission();
            if (params.step.id === 'critique') {
                expect(params.execution.permissionMode).toBe('read-only');
                judgeInputs.push(params.input.values);
                critiques.push({ target: params.execution.agentTarget, placement: params.executionTarget.kind });
                if (judge === 'failed') return { kind: 'failed', code: 'provider_unavailable' };
                return { kind: 'completed', resultEncoding: 'typed', result: {
                    ranking: [...saved.keys()].map(artifactId => ({
                        variant: candidate(artifactId).variant,
                        observations: ['Clearer contrast'],
                    })).map(entry => judge === 'foreign_reference'
                        ? { ...entry, variant: { ...entry.variant, artifactId: 'unadmitted' } } : entry),
                    missing: [],
                } };
            }
            expect(requests).toHaveLength(1);
            expect(params.input.values).toContainEqual(seed);
            launches.push({ target: params.execution.agentTarget, modelSelection: params.execution.modelSelection,
                placement: params.executionTarget.kind });
            if (launches.length === 2) bothStarted();
            await parallel;
            if (allFailed || (judge !== 'ranked' && params.item!.index === 1)) return { kind: 'failed', code: 'provider_unavailable' };
            // The provider returns a draft or an old-style reference without invoking any tools.
            const reply = refOnly ? {
                variant: { serverId: 'home', artifactId: judge === 'seed_reference' ? target.ref.artifactId : 'missing',
                    revision: target.revision },
                frameIds: ['hero'],
            } : { title: `Clearer hero ${params.item!.index}`, html: `<h1>Clearer hero ${params.item!.index}</h1>` };
            const decoded = decodeExecutionRunProfileResult(JSON.stringify(reply), params.step.result);
            return decoded.ok ? { kind: 'completed', result: decoded.value, resultEncoding: 'typed' }
                : { kind: 'failed', code: 'invalid_output' };
        },
        action: {
            executor,
            buildContext: async ({ signal }): Promise<ActionExecutorContext> => ({
                surface: 'agent', authority: 'account_automation', serverId: 'home',
                defaultSessionId: originSessionId, expectedAccountId: accountId, bypassApprovals: true, signal,
            }),
            observeRun: async () => { throw new Error('Unexpected Run observer'); },
        },
    });
    const { definition } = normalizePluginWorkflowContributionV1(DESIGN_PANEL_WORKFLOW, DESIGN_PLUGIN_ID);
    // Fixture port from the portable Action host to the real coordinator. Other
    // portable capabilities are absent, since this Action only starts a Workflow.
    const context = {
        plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal,
        sessionTargetsV1: { targets: [session] },
        services: { actions: { async execute(id: string, value: unknown, options: { sessionAddress: typeof session }) {
            expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
            expect(options.sessionAddress).toEqual(session);
            const start = WorkflowRunStartRequestV1Schema.parse(value);
            const route = { actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
                sessionTarget: getActionSpec(WORKFLOW_RUN_START_ACTION_ID_V1).sessionTarget, input: start,
                sessionAddress: options.sessionAddress, admittedParentSessionTargets: { targets: [session] } };
            const binding = validateActionSessionAddressV1(route);
            expect(binding).toMatchObject({ ok: true, sessionAddress: session, workflowOrigin: true });
            if (judge === 'absent') {
                expect(validateActionSessionAddressV1({ ...route, sessionAddress: { ...session, sessionId: 'unadmitted' } }))
                    .toMatchObject({ ok: false, errorCode: 'session_address_unsupported' });
            }
            if (!binding.ok) throw new Error(binding.errorCode);
            const admittedOriginSessionId = binding.sessionAddress.sessionId;
            expect(start.source).toMatchObject({ kind: 'catalog', workflow: formatWorkflowDefinitionRefV1({
                kind: 'plugin', contribution: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_WORKFLOW.id },
            }) });
            const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
                context: { source: { kind: 'inline' }, inputs: start.inputs ?? {}, machineId: workspace.machineId,
                    executionTarget: start.executionTarget ?? { kind: 'session' }, workspaceTarget: { project: workspace },
                    origin: { kind: 'direct', originSessionId: admittedOriginSessionId }, authorization: { principal: { kind: 'host' } } },
                admission: { kind: 'user' }, effects: {
                    resolveTargetAvailability: async () => true,
                    async readActionContract(id) {
                        const declaration = declarations.find(entry => entry.id === id);
                        if (declaration) return freezeWorkflowActionContractV1(declaration);
                        const native = ActionIdSchema.safeParse(id);
                        return native.success ? freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(native.data))) : null;
                    },
                },
            });
            if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
            return coordinator.run({ ...accepted.snapshot, runId: start.runId, originSessionId: admittedOriginSessionId, signal });
        } } },
    } as unknown as PluginAccountActionContext;
    const start = { runId, sessionId: originSessionId, brief: 'Create a clearer hero', target, engines };
    await expect(async () => designPanelStartAction.run({ ...start, target: { ...target, ref: {
        ...target.ref, serverId: 'another-home',
    } } }, context)).rejects.toMatchObject({ code: 'session_target_unavailable' });
    expect(store.list()).toEqual([]);
    const request = { ...start,
        ...(judge === 'absent' || largeSeed ? {} : { judgeEngine: { agentTarget: judgeAgent } }),
    };
    const outcome = await designPanelStartAction.run(request, context);
    expect(outcome, JSON.stringify({ outcome, steps: store.list()
        .map(({ blockId, lifecycle, reason, reasonMessage }) => ({ blockId, lifecycle, reason, reasonMessage })) }))
        .toMatchObject({ state: 'succeeded' });
    if (largeSeed) {
        expect([...approvals.values()], JSON.stringify({ reasons: unavailableReasons,
            steps: store.list().map(({ blockId, reason }) => ({ blockId, reason })) })).toHaveLength(1);
        const approval = [...approvals.values()][0]!;
        expect(approval).toMatchObject({ status: 'executed', execution: { ok: true }, input: { target } });
        expect(JSON.stringify(approval.input)).not.toContain('Original pinned hero');
        expect(saved.size).toBe(1);
    }
    expect(launches).toEqual(expect.arrayContaining(engines.map(({ agentTarget, modelSelection }) =>
        ({ target: agentTarget, modelSelection, placement: 'detached_run' }))));
    const candidates = [...saved.keys()].map(candidate);
    const expectedCount = allFailed || refOnly || saveFails ? 0 : judge === 'ranked' ? 2 : 1;
    const summary = DesignPanelSummarySchema.parse(outcome && typeof outcome === 'object' && 'finalOutput' in outcome
        ? outcome.finalOutput : undefined);
    expect(summary.variants.filter(row => row.status === 'completed').map(row => row.results.variant))
        .toEqual(candidates);
    expect(saved.size).toBe(expectedCount);
    expect(seedReads).toEqual(Array.from({ length: 1 + (saveFails ? 1 : expectedCount) }, () =>
        ({ artifactId: target.ref.artifactId, revision: target.revision })));
    expect(summary.variants.filter(row => row.status === 'failed')).toEqual(expectedCount === 2 ? [] : [
        ...(expectedCount === 0 ? [{ status: 'failed', index: 0,
            reason: allFailed ? 'provider_unavailable' : refOnly ? 'invalid_output' : 'artifact_create_failed' }] : []),
        { status: 'failed', index: 1, reason: 'provider_unavailable' },
    ]);
    for (const [artifactId, artifact] of saved) {
        expect(artifactId).not.toBe(target.ref.artifactId);
        const frame = artifact.body.frames[candidate(artifactId).frameIds[0]!]!;
        expect(artifact.body.themeModes).toEqual(seed.themeModes);
        expect(artifact.body.breakpoints).toEqual(seed.breakpoints);
        expect(artifact.body.designSystem).toEqual(seed.designSystem);
        expect(frame.viewportId).toBe('phone');
        expect(frame.modeId).toBe('light');
        for (const mode of seed.themeModes) {
            expect(resolveDesignRenderScene(artifact.body, { frameId: frame.frameId, frameRevision: 1, modeId: mode.id }))
                .toMatchObject({ ok: true, viewport: { width: 390, height: 844 }, tokens: mode.tokens });
        }
        expect(Object.values(frame.layerTree.nodes)).toContainEqual({ kind: 'text', text: artifact.header.title });
    }
    expect(candidateReads).toEqual(judge === 'absent' || largeSeed ? [] : candidates.map(({ variant }) =>
        ({ id: 'artifact.get', input: { artifactId: variant.artifactId, revision: variant.revision } })));
    const shouldCritique = !largeSeed && judge !== 'absent' && judge !== 'unreadable' && expectedCount > 0;
    expect(critiques).toEqual(shouldCritique ? [{ target: judgeAgent, placement: 'detached_run' }] : []);
    if (shouldCritique) {
        expect(judgeInputs).toEqual([['Create a clearer hero', candidates]]);
        expect(summary.critique).toEqual(judge === 'ranked' || retained ? {
            status: 'completed', ranking: candidates.map(({ variant }) => ({ variant, observations: ['Clearer contrast'] })), missing: [],
        } : { status: 'failed', reason: judge === 'failed' ? 'provider_unavailable' : 'invalid_candidate_reference' });
    } else expect(summary.critique).toBeUndefined();
    if (judge === 'failed') {
        await expect(designPanelStartAction.run(request, context)).resolves.toEqual(outcome);
        if (!outcome || typeof outcome !== 'object' || !('finalOutput' in outcome)) throw new Error('Expected the settled panel summary');
        const { variants } = DesignPanelSummarySchema.parse(outcome.finalOutput);
        const retained = variants.find(variant => variant.status === 'completed')?.results.variant;
        if (!retained?.frameIds[0]) throw new Error('Expected a retained panel variant to mix');
        const { revision, ...ref } = retained.variant;
        const mix = await createDesignMixFixture({ team: true,
            firstVariant: { ref, revision, frameId: retained.frameIds[0], frameRevision: 1 },
        });
        try {
            await expect(mix.invoke(DESIGN_ACTION_IDS.mixApply, { ...mix.selection,
                proposal: { parentMessageRef, localId: 'panel-mix-proposal' },
            })).resolves.toMatchObject({ kind: 'proposed' });
            expect(mix.proposals).toEqual([expect.objectContaining({ content: {
                kind: 'canvas_edit_proposal', proposal: expect.objectContaining({ target: expect.objectContaining({
                    ref: mix.selection.destination.ref, baseRevision: mix.selection.destination.revision,
                }) }),
            } })]);
            expect(mix.revisions.get(mix.selection.destination.ref.artifactId)).toEqual(mix.selection.destination.revision);
        } finally { await mix.dispose(); }
    }
    expect(requests).toEqual([expect.objectContaining({
        sessionId: originSessionId, itemId: runId, destination: 'both',
        item: expect.objectContaining({ height: { mode: 'fixed', size: 'tall' } }),
    })]);
}, 60_000);

it.each([
    { target: { machineId: 'runner', directory: '/requester/project', workspaceRefId: 'requester-ref' }, refusal: null },
    { target: undefined, refusal: { code: 'target_unavailable' } },
    { target: { machineId: 'runner', directory: '/installed-owner/project', workspaceRefId: 'installed-owner-ref' },
        refusal: { code: 'target_unavailable', details: { errorCode: 'workspace_conflict' } } },
] as const)('starts a Sessionless Design panel through the requester workspace admission ($target)', async ({ target, refusal }) => {
    const runId = '1283b2cc-47fb-4324-b19a-3053514b5002';
    const accountId = 'requester';
    const { definition } = normalizePluginWorkflowContributionV1(DESIGN_PANEL_WORKFLOW, DESIGN_PLUGIN_ID);
    const workflow = formatWorkflowDefinitionRefV1({
        kind: 'plugin', contribution: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_WORKFLOW.id },
    });
    const admissionWrites: unknown[] = [];
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const panelActions = manifest.contributes.actions.map(action => projectDaemonContributedActionDefinition(manifest, action));
    const owner = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => accountId,
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
        randomBytes: () => { throw new Error('Plain Account requires no key material'); },
        definitions: { get: async () => { throw new Error('Expected the installed Design Workflow'); } },
        readPluginWorkflows: () => [{ workflow, pluginId: DESIGN_PLUGIN_ID, version: PLUGIN_MANIFEST.version, title: 'Design panel', definition }],
        admitProjectWorkspace: async ({ projectTarget, accountId: requester, executionTargetKind, signal }) => {
            const admitted = await admitWorkflowProjectWorkspace({
                projectTarget, executionTargetKind, accountId: requester, currentServerId: 'home', signal,
                pathIsDirectory: async () => true,
                inspectLocation: async () => null,
                // The Account rows transport returns only the requesting person's rows.
                resolveWorkspaceRef: refId => {
                    const ownedRef = requester === accountId ? 'requester-ref' : 'installed-owner-ref';
                    return refId === ownedRef ? {
                        id: ownedRef, serverId: 'home', machineId: 'runner', rootPath: `/${requester}/project`, createdAtMs: 1,
                    } : null;
                },
            });
            return admitted.ok ? { ok: true, prepareWorkspace: admitted.prepare } : admitted;
        },
        resolveMaterializationContext: async () => ({ effects: {
            resolveTargetAvailability: async () => true,
            async readActionContract(id) {
                const declaration = panelActions.find(action => action.id === id);
                if (declaration) return freezeWorkflowActionContractV1(declaration);
                const native = ActionIdSchema.safeParse(id);
                return native.success ? freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(native.data))) : null;
            },
        } }),
        storage: { async execute(operation) {
            if (operation.operation === 'get') throw Object.assign(new Error('Run does not exist'), { code: 'run_not_found' });
            if (operation.operation !== 'admit') throw new Error('Unexpected Run storage operation');
            admissionWrites.push(operation);
            return { kind: 'created', run: {
                id: runId, sourceArtifactId: null, ownerAccountId: accountId, visibleTeamId: null,
                origin: { kind: 'direct' }, state: 'queued', revision: 0, machineId: 'runner',
                workflowCustodyState: 'pending', originDeliveryAckRevision: null,
                finishedAt: null, attentionSeenFailureAt: null, failureUnseen: false, invocationAttentionRequired: false,
                attentionRequired: false, availability: { pause: true, resumeBoundary: false, restoreWorkspace: false,
                    cancel: true, inspectExecution: false, disabledReasons: [] },
                createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
            } };
        } },
    });
    const signal = new AbortController().signal;
    const context = {
        plugin: { id: DESIGN_PLUGIN_ID, version: PLUGIN_MANIFEST.version }, signal,
        accountScope: { serverId: 'home', accountId },
        services: { actions: { async execute(id: string, value: unknown) {
            expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
            return owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: WorkflowRunStartRequestV1Schema.parse(value),
                context: { surface: 'plugin', authority: 'account_automation', serverId: 'home', expectedAccountId: accountId,
                    callerPermissionMode: 'default',
                    externalActionTarget: target ? { kind: 'machine', machineId: target.machineId, project: target } : undefined,
                    signal } });
        } } },
    } as unknown as PluginAccountActionContext;
    const start = () => Promise.resolve().then(() => designPanelStartAction.run({
        runId, brief: 'Create a clearer hero',
        target: { ref: { serverId: 'home', artifactId: 'artifact' }, revision: { headerVersion: 1, bodyVersion: 3 },
            frames: [{ frameId: 'hero', frameRevision: 3 }] },
        engines: ['agent:happier.agent.claude/claude'],
    }, context));
    if (refusal) {
        await expect(start()).rejects.toMatchObject(refusal);
        expect(admissionWrites).toEqual([]);
    } else {
        await expect(start()).resolves.toMatchObject({ admission: 'created', run: { id: runId, ownerAccountId: accountId } });
        expect(admissionWrites).toHaveLength(1);
    }
});
