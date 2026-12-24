import { expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/plugin-sdk/events';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { createActionExecutor, createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AutomationDefinitionDetailSchema, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { createAutomationPluginEventTriggerDefinitionV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { saveSite } from '../../../../../packages/plugins/seo/src/saveSite';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID, seoActionId } from '../../../../../packages/plugins/seo/src/seoActionIds';

const owner = 'growth-owner';
const machineId = 'machine-1';
const unexpected = async (): Promise<never> => { throw new Error('Unexpected outside call'); };

/** The Account's saved automations are the outside; the trigger owner and its consent are real. */
function createTriggerOwner() {
    let row: AutomationDefinitionDetail | undefined;
    let id = 0;
    const triggers = createAccountWorkflowTriggerActions({
        automations: {
            get: async () => row ?? null, delete: unexpected, reconcile: unexpected,
            list: async () => ({ automations: [], nextCursor: null }), listDetails: async () => ({ automations: [], nextCursor: null }),
            readTriggerEventDeclarations: async ({ triggerEventDeclarations }) => ({
                triggerEvents: triggerEventDeclarations.map(({ eventRef }) => ({ event: eventRef, payloadSchema: null })) }),
            async create({ automationId, assignments, triggers: [added], ...input }) {
                if (added?.trigger.kind !== 'pluginEvent' || 'triggerDefinitionEnvelope' in added.trigger) throw new Error('Expected a deploy trigger');
                const { trigger } = added;
                const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('00000000-0000-4000-8000-000000000001');
                row = AutomationDefinitionDetailSchema.parse({ id: automationId, name: input.name, description: null, enabled: true,
                    targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
                    workflowDefinitionId: null, executionRecipe: input.executionRecipe,
                    assignments: assignments?.map(assignment => ({ ...assignment, priority: 0, updatedAt: 1 })),
                    triggers: [{ kind: 'pluginEvent', id: added.triggerId, revision: 0, createdAt: 1, updatedAt: 1, enabled: true,
                        eventRef: trigger.eventRef, sourceSelectorId, sourceContractVersion: 1,
                        observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
                        triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                            binding: { v: 1, automationId, triggerId: AutomationTriggerIdSchema.parse(added.triggerId), triggerRevision: 0,
                                triggerKind: 'pluginEvent', eventRef: trigger.eventRef, sourceSelectorId },
                            definition: createAutomationPluginEventTriggerDefinitionV1(trigger) })) }] });
                return row;
            },
        },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true,
            readActionContract: async () => ({ inputSchema: { type: 'object', additionalProperties: true }, outputSchema: { type: 'object', additionalProperties: true }, secretInputPaths: [] }) } }),
        resolveWorkflow: unexpected, resolveSession: unexpected,
        randomBytes: length => new Uint8Array(length), newId: () => `growth-${++id}`,
        nativeAccount: { accountId: owner, serverId: 'home', isCurrent: async () => true },
    });
    return { triggers, readRow: () => row };
}

it.each([
    { save: 'pressed in the App', by: 'press', asks: false },
    { save: 'approved for an agent', by: 'approval', asks: true },
    { save: 'approved by somebody else', by: 'colleague', asks: true },
    { save: 'let through without asking a person', by: 'nobody', asks: true },
] as const)('saves a site that crawls after deploys when the save was $save', async ({ by, asks }) => {
    const { triggers, readRow } = createTriggerOwner();
    const actionExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(owner),
        // Nobody has to approve a trigger change on its own here; saved consent is a separate question.
        readActionsSettings: () => normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'workflow.trigger.add': Object.keys(ActionSurfaceSchema.shape) } }),
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, triggers, runs: { execute: unexpected },
            definitions: createWorkflowDefinitionActions({ encodeListCursor: () => 'unused', assertDefinitionWriteAllowed: unexpected,
                artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected } }) }),
    });
    const surface = by === 'press' ? 'ui' : 'agent';
    const action = { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.siteSave };
    const input = { displayName: 'Example', baseUrl: 'https://example.test/', homeMachineId: machineId, serverId: 'home',
        environmentId: 'production', crawlAfterDeploy: true, workspaceTarget: { machineId, directory: '/workspace' } };
    const context: ActionExecutorContext = { surface, runtimeAccountId: owner, serverId: 'home', actionRequestId: 'save-site',
        ...(by === 'press' ? { authority: 'present_user', actionCaller: { kind: 'host' } } : { authority: 'account_automation' }),
        ...(by === 'colleague' ? { presentUserApproval: { artifactId: 'approval', actionId: 'action.invoke', requestId: 'save-site',
            inputDigest: 'a'.repeat(64), decidingAccountId: 'colleague' } } : {}) };
    const { parent } = createHostReviewedChildPortV1({ actionId: 'action.invoke', input: { action, input }, context, reviewAdmitted: true });
    const { materialization, resolveCurrentPluginMaterializationRef } = createPluginActionCallerMaterializationFixture(SEO_PLUGIN_ID, { machineId });
    const actions = createPluginInvocationActionsService({
        seed: { plugin: { id: SEO_PLUGIN_ID, version: '1.0.0' }, occurrenceId: 'growth', correlationId: 'save-site', surface,
            contribution: { id: action.localId, qualifiedId: formatQualifiedPluginActionId(action) },
            sourceCustody: { kind: 'development', registeredRootId: 'growth' }, resolveCurrentPluginMaterializationRef, approvalContext: context,
            ...(by === 'press' ? { reviewedParent: parent, reviewedParentByPress: true as const } : by === 'nobody' ? {} : { currentIntentParent: parent }),
            signal: new AbortController().signal, isOccurrenceCurrent: () => true },
        actionExecutor, invokeContributedAction: unexpected,
    });
    // The deploy watcher and the site store are outside this save.
    const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
    const invocation = { signal: new AbortController().signal, services: {
        storage: { account: { collection: () => ({ async put(value: { id: string }) { return { rowId: value.id, revision: 1, value }; } }) } },
        growthPlacement: { read: async () => null },
        actions: {
            execute: async (...args: Parameters<typeof actions.execute>) => (args as readonly unknown[])[0] !== 'workflow.events.list' ? await actions.execute(...args)
                : { machineId, events: [{ event: { identity: eventRef }, setupAction: { identity: { ...eventRef, localId: 'deployment-succeeded/setup' } },
                    observationBinding: { executionOrigin: {}, materializationRef: { ...materialization, pluginId: eventRef.pluginId } } }] },
            executeWithExecutionOrigin: async () => ({ result: { v: 1, sourceContractVersion: 1, sourceInstanceId: 'environment:production',
                sourceConfig: {}, displayLabel: 'Production' } }),
        },
    } } as unknown as PluginInvocationContext;

    const { site } = await saveSite(input, invocation);

    const row = readRow();
    expect(site).toMatchObject({ crawlAfterDeploy: true, workflowTriggers: { deploy: { automationId: row?.id } } });
    const recipe = row?.executionRecipe;
    if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected the saved crawl');
    const { actionApprovals = [] } = recipe.workflow.v as { actionApprovals?: unknown[] };
    expect(actionApprovals).toMatchObject(asks ? [] : [{ operation: { approvedBy: { accountId: owner },
        steps: [{ actionId: seoActionId(SEO_ACTION_IDS.crawlRun) }, { actionId: seoActionId(SEO_ACTION_IDS.indexNowSubmit) }] } }]);
});
