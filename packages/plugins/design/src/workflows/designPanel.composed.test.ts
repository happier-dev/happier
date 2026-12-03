import { expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { SESSION_BOARD_ACTION_IDS_V1 } from '@happier-dev/plugin-sdk/actions';
import { createSessionBoardFailureV1, SessionBoardItemUpsertInputV1Schema } from '@happier-dev/protocol/sessions/board/actions';
import { applySessionBoardItemPlacementV1, resolveSessionBoardItemPlacementDestinationV1 } from '@happier-dev/protocol/sessions/board/layoutOperations';
import { resolveConfiguredWidgetInputs } from '@happier-dev/protocol/widgets/widgetInputAdmissionV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { decodeExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { validateActionSessionAddressV1 } from '@happier-dev/protocol/actions/executor/sessionTargets';
import { normalizePluginWorkflowContributionV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceV1';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/plugin-sdk/automations';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '../../../../../apps/cli/src/daemon/workflows/workflowCoordinator.testkit';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from '../../../../../apps/cli/src/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliWidgetInputActionDepsV1 } from '../../../../../apps/cli/src/session/actions/widgetInputActionDeps';
import { readCliWidgetCatalogProjectionV1 } from '../../../../../apps/cli/src/session/actions/widgetCatalogProjection';
import { loadBundledPluginLocatorResult } from '../../../../../apps/cli/src/plugins/projection/registry/builtIn/locators';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../../../../../apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { projectLoadedPluginContributes } from '../../../../../apps/cli/src/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '../../../../../apps/cli/src/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginProjectionV2 } from '../../../../../apps/cli/src/plugins/projection/registry/projection/v2';
import { createPluginRuntimeOccurrenceId } from '../../../../../apps/cli/src/plugins/runtime/runtimeSlots';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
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
    { judge: 'failed', allFailed: false },
    { judge: 'ranked', allFailed: false },
    { judge: 'retained', allFailed: false },
    { judge: 'repeated_retained', allFailed: false },
    { judge: 'foreign_reference', allFailed: false },
    { judge: 'unreadable', allFailed: false },
    { judge: 'no_candidates', allFailed: true },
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
    const repeated = judge === 'repeated_retained';
    const retained = judge === 'retained' || repeated;
    const candidate = { variant: { serverId: 'home', artifactId: 'variant', revision: { headerVersion: 1, bodyVersion: 1 } }, frameIds: ['hero'] };
    const seed = work('Original hero', { ...pinned('artifact'), frameId: 'hero', frameRevision: 3 });
    const seedReads: unknown[] = [];
    const saved: ReturnType<typeof work>[] = [];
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
                services: { storage: { account: { kv: { get: async () => null } } }, actions: { async execute(id: string, value: unknown) {
                    expect(context.expectedAccountId).toBe(accountId);
                    if (id === 'artifact.create') {
                        const create = ArtifactActionInputSchemasV1[id].parse(value);
                        if (!('body' in create)) throw new Error('Expected the inline Design variant');
                        saved.push(DesignWorkV1Schema.parse(JSON.parse(create.body)));
                        const { artifactId, revision } = candidate.variant;
                        return { artifactId, revision };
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
                    const artifactId = candidate.variant.artifactId;
                    const body = JSON.stringify(saved[0]);
                    return { artifact: {
                        artifactId, revision: retained ? { ...candidate.variant.revision, headerVersion: 2 } : candidate.variant.revision,
                        header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Variant' },
                        body,
                    } };
                } } },
            } as unknown as PluginAccountActionContext;
            return { ok: true, result: await handler.run(StrictJsonValueSchema.parse(input), port) };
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
                critiques.push({ target: params.execution.agentTarget, placement: params.executionTarget.kind });
                if (judge === 'failed') return { kind: 'failed', code: 'provider_unavailable' };
                return { kind: 'completed', resultEncoding: 'typed', result: {
                    ranking: [{ variant: judge === 'foreign_reference'
                        ? { ...candidate.variant, artifactId: 'unadmitted' } : candidate.variant, observations: ['Clearer contrast'] }],
                    missing: [],
                } };
            }
            expect(requests).toHaveLength(1);
            expect(params.execution.permissionMode).toBe('default');
            launches.push({ target: params.execution.agentTarget, modelSelection: params.execution.modelSelection,
                placement: params.executionTarget.kind });
            if (launches.length === 2) bothStarted();
            await parallel;
            if (allFailed || !repeated && params.item!.index === 1) return { kind: 'failed', code: 'provider_unavailable' };
            // Fixture at the provider boundary. The Design Actions and the detached
            // result decoder below use the same contracts as the live Run.
            const actionContext = { surface: 'agent', serverId: 'home', expectedAccountId: accountId, bypassApprovals: true } as const;
            const opened = await executor.execute(ACTION_INVOKE_ACTION_ID_V1, {
                action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.read },
                input: { ref: target.ref, revision: target.revision },
            }, actionContext);
            if (!opened.ok) return { kind: 'failed', code: opened.errorCode };
            expect(opened.result).toMatchObject({ work: seed, revision: target.revision });
            const variant = structuredClone(seed);
            variant.frames.hero!.layerTree.nodes.copy = { kind: 'text', text: 'Clearer hero' };
            const created = await executor.execute(ACTION_INVOKE_ACTION_ID_V1, {
                action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.create },
                input: { title: 'Clearer hero', work: variant },
            }, actionContext);
            if (!created.ok) return { kind: 'failed', code: created.errorCode };
            const acknowledgement = ArtifactActionOutputSchemasV1['artifact.create'].parse(created.result);
            const decoded = decodeExecutionRunProfileResult(JSON.stringify({
                variant: { serverId: 'home', artifactId: acknowledgement.artifactId, revision: acknowledgement.revision },
                frameIds: Object.keys(variant.frames),
            }), params.step.result);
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
        ...(judge === 'absent' ? {} : { judgeEngine: { agentTarget: judgeAgent } }),
    };
    const outcome = await designPanelStartAction.run(request, context);
    expect(outcome, JSON.stringify({ outcome, steps: store.list()
        .map(({ blockId, lifecycle, reason, reasonMessage }) => ({ blockId, lifecycle, reason, reasonMessage })) }))
        .toMatchObject({ state: 'succeeded' });
    expect(launches).toEqual(expect.arrayContaining(engines.map(({ agentTarget, modelSelection }) =>
        ({ target: agentTarget, modelSelection, placement: 'detached_run' }))));
    const variants = store.list().filter(row => row.blockId === 'variant');
    expect(variants.filter(row => row.lifecycle === 'failed')).toHaveLength(allFailed ? 2 : repeated ? 0 : 1);
    expect(variants.filter(row => row.lifecycle === 'completed').map(row => row.result))
        .toEqual(allFailed ? [] : repeated ? [candidate, candidate] : [candidate]);
    expect(seedReads).toEqual(Array.from({ length: allFailed ? 0 : repeated ? 2 : 1 },
        () => ({ artifactId: target.ref.artifactId, revision: target.revision })));
    expect(saved).toHaveLength(allFailed ? 0 : repeated ? 2 : 1);
    for (const variant of saved) {
        expect(variant.frames.hero?.layerTree.nodes.copy).toEqual({ kind: 'text', text: 'Clearer hero' });
    }
    const artifactInput = { artifactId: candidate.variant.artifactId, revision: candidate.variant.revision };
    expect(candidateReads, JSON.stringify(store.list().filter(row => row.blockId === 'prepareJudge')
        .map(({ lifecycle, reason, reasonMessage }) => ({ lifecycle, reason, reasonMessage }))))
        .toEqual(judge === 'absent' || allFailed ? [] : [
            { id: 'artifact.get', input: artifactInput },
        ]);
    const shouldCritique = judge !== 'absent' && judge !== 'unreadable' && !allFailed;
    expect(critiques).toEqual(shouldCritique ? [{ target: judgeAgent, placement: 'detached_run' }] : []);
    if (shouldCritique) expect(outcome).toMatchObject({ finalOutput: {
        critique: judge === 'ranked' || retained ? {
            status: 'completed', ranking: [{ variant: candidate.variant, observations: ['Clearer contrast'] }], missing: [],
        } : { status: 'failed', reason: judge === 'failed' ? 'provider_unavailable' : 'invalid_candidate_reference' },
    } });
    else expect(outcome).not.toHaveProperty('finalOutput.critique');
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
