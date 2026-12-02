import { expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { createWidgetActionInputResolverV1 } from '@happier-dev/protocol/widgets/widgetActionInputResolverV1';
import { SessionBoardItemUpsertInputV1Schema } from '@happier-dev/protocol/sessions/board/actions';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { normalizePluginWorkflowContributionV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceV1';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '../../../../../apps/cli/src/daemon/workflows/workflowCoordinator.testkit';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from '../../../../../apps/cli/src/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { createDesignMixFixture, parentMessageRef, pinned, work } from '../../testkit/designMixFixture.js';
import { designPanelStartAction } from '../actions/designPanelActions.js';
import { designPanelResultActions } from '../actions/designPanelResultActions.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { designPlacements, DESIGN_PANEL_CARD_ID } from '../ui/designPage.js';
import { DESIGN_PANEL_WORKFLOW } from './designPanel.js';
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
    const signal = new AbortController().signal;
    const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
    const store = createInMemoryWorkflowCoordinatorStore();
    const requests: unknown[] = [];
    const candidateReads: { id: string; input: unknown }[] = [];
    const repeated = judge === 'repeated_retained';
    const retained = judge === 'retained' || repeated;
    const candidate = { variant: { serverId: 'home', artifactId: 'variant', revision: { headerVersion: 1, bodyVersion: 1 } }, frameIds: ['hero'] };
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const panelPlacement = designPlacements.find(placement => placement.id === DESIGN_PANEL_CARD_ID);
    if (panelPlacement?.container !== 'widget') throw new Error('Expected the Design Panel widget placement');
    const declarations = manifest.contributes.actions.filter(action => Object.hasOwn(designPanelResultActions, action.id))
        .map(action => projectDaemonContributedActionDefinition(manifest, action));
    const listDeclarations = () => declarations;
    const executor = createActionExecutor({
        listContributedActionDefinitions: listDeclarations,
        readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDeclarations),
        async invokeContributedAction({ action, input, context, signal }) {
            if (action.pluginId !== DESIGN_PLUGIN_ID || !Object.hasOwn(designPanelResultActions, action.localId)) {
                throw new Error('Unexpected contributed Workflow Action');
            }
            const handler = designPanelResultActions[action.localId as keyof typeof designPanelResultActions];
            // The account executor transport is the only fixture boundary here.
            const port = {
                plugin: { id: DESIGN_PLUGIN_ID, version: PLUGIN_MANIFEST.version }, signal: signal ?? context.signal,
                accountScope: { serverId: context.serverId, accountId: context.expectedAccountId },
                services: { actions: { async execute(id: string, value: unknown) {
                    expect(context.expectedAccountId).toBe(accountId);
                    candidateReads.push({ id, input: value });
                    if (judge === 'unreadable') throw new PluginError({ code: 'artifact_encryption_material_unavailable', message: 'Artifact unavailable' });
                    const artifactId = candidate.variant.artifactId;
                    const body = JSON.stringify(work('Variant', { ...pinned(artifactId), frameId: 'hero' }));
                    if (id === 'artifact.revisions.list' && retained) return { artifactId, retentionCount: 10,
                        revisions: [{ bodyVersion: candidate.variant.revision.bodyVersion, body, createdAt: 1, sizeBytes: 1 }],
                    };
                    if (id !== 'artifact.get') throw new Error(`Unexpected Artifact read: ${id}`);
                    return { artifact: {
                        artifactId, revision: retained ? { headerVersion: 2, bodyVersion: 2 } : candidate.variant.revision,
                        header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Variant' },
                        body: retained ? JSON.stringify(work('New head')) : body,
                    } };
                } } },
            } as unknown as PluginAccountActionContext;
            return { ok: true, result: await handler.run(StrictJsonValueSchema.parse(input), port) };
        },
        widgetAccountScope: () => ({ serverId: 'home', accountId: 'requester' }),
        widgetInputs: createWidgetActionInputResolverV1({
            readDescriptor: async () => ({
                sizeDeclaration: panelPlacement.sizeDeclaration,
                inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
            }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
        }),
        sessionBoardAction: async ({ input }) => {
            const request = SessionBoardItemUpsertInputV1Schema.parse(input);
            requests.push(request);
            return { v: 1, serverId: 'home', sessionId: originSessionId,
                result: { operation: 'upsert_item', itemId: request.itemId, outcome: 'created',
                    itemRevision: revision, layoutRevision: revision },
                destination: { tabId: 'overview', width: 'full' }, itemDestination: request.destination,
                preview: { title: 'Design panel', sourceKind: 'widget' } };
        },
    });
    const firstEngine = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const secondEngine = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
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
                critiques.push({ target: params.execution.agentTarget, placement: params.executionTarget.kind });
                if (judge === 'failed') return { kind: 'failed', code: 'provider_unavailable' };
                return { kind: 'completed', resultEncoding: 'typed', result: {
                    ranking: [{ variant: judge === 'foreign_reference'
                        ? { ...candidate.variant, artifactId: 'unadmitted' } : candidate.variant, observations: ['Clearer contrast'] }],
                    missing: [],
                } };
            }
            expect(requests).toHaveLength(1);
            launches.push({ target: params.execution.agentTarget, placement: params.executionTarget.kind });
            if (launches.length === 2) bothStarted();
            await parallel;
            if (allFailed || !repeated && params.item!.index === 1) return { kind: 'failed', code: 'provider_unavailable' };
            return { kind: 'completed', result: candidate, resultEncoding: 'typed' };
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
            expect(start.source).toMatchObject({ kind: 'catalog', workflow: formatWorkflowDefinitionRefV1({
                kind: 'plugin', contribution: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_WORKFLOW.id },
            }) });
            const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
                context: { source: { kind: 'inline' }, inputs: start.inputs ?? {}, machineId: workspace.machineId,
                    executionTarget: start.executionTarget ?? { kind: 'session' }, workspaceTarget: { project: workspace },
                    origin: { kind: 'direct', originSessionId }, authorization: { principal: { kind: 'host' } } },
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
            return coordinator.run({ ...accepted.snapshot, runId: start.runId, originSessionId, signal });
        } } },
    } as unknown as PluginAccountActionContext;
    const target = { ref: { serverId: 'home', artifactId: 'artifact' }, revision: { headerVersion: 1, bodyVersion: 3 },
        frames: [{ frameId: 'hero', frameRevision: 3 }] };
    const start = { runId, sessionId: originSessionId, brief: 'Create a clearer hero', target,
        engines: [{ agentTarget: firstEngine }, { agentTarget: secondEngine }] };
    await expect(async () => designPanelStartAction.run({ ...start, target: { ...target, ref: {
        ...target.ref, serverId: 'another-home',
    } } }, context)).rejects.toMatchObject({ code: 'session_target_unavailable' });
    expect(store.list()).toEqual([]);
    const request = { ...start,
        ...(judge === 'absent' ? {} : { judgeEngine: { agentTarget: secondEngine } }),
    };
    const outcome = await designPanelStartAction.run(request, context);
    expect(outcome, JSON.stringify({ outcome, failures: store.list().filter(row => row.lifecycle === 'failed')
        .map(({ blockId, reason, reasonMessage }) => ({ blockId, reason, reasonMessage })) }))
        .toMatchObject({ state: 'succeeded' });
    expect(launches).toEqual(expect.arrayContaining([
        { target: firstEngine, placement: 'detached_run' }, { target: secondEngine, placement: 'detached_run' },
    ]));
    const variants = store.list().filter(row => row.blockId === 'variant');
    expect(variants.filter(row => row.lifecycle === 'failed')).toHaveLength(allFailed ? 2 : repeated ? 0 : 1);
    expect(variants.filter(row => row.lifecycle === 'completed').map(row => row.result))
        .toEqual(allFailed ? [] : repeated ? [candidate, candidate] : [candidate]);
    const artifactInput = { artifactId: candidate.variant.artifactId };
    expect(candidateReads, JSON.stringify(store.list().filter(row => row.blockId === 'prepareJudge')
        .map(({ lifecycle, reason, reasonMessage }) => ({ lifecycle, reason, reasonMessage }))))
        .toEqual(judge === 'absent' || allFailed ? [] : [
            { id: 'artifact.get', input: artifactInput },
            ...(retained ? [{ id: 'artifact.revisions.list', input: artifactInput }] : []),
        ]);
    const shouldCritique = judge !== 'absent' && judge !== 'unreadable' && !allFailed;
    expect(critiques).toEqual(shouldCritique ? [{ target: secondEngine, placement: 'detached_run' }] : []);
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
        item: expect.objectContaining({ height: { mode: 'fixed', size: 'tall' }, input: { panelRunId: runId, session: { serverId: 'home', sessionId: originSessionId } }, source: { kind: 'widget', instance: {
            v: 1, id: runId, definition: { kind: 'installed', surface: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_CARD_ID } },
            bindings: {},
        } } }),
    })]);
}, 60_000);
