import { expect, it, onTestFinished } from 'vitest';
import { definePlugin, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/plugin-sdk/events';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { createActionExecutor, createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AutomationDefinitionDetailSchema, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { createAutomationPluginEventTriggerDefinitionV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { saveSite } from '../../../../../packages/plugins/seo/src/saveSite';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID, seoActionId } from '../../../../../packages/plugins/seo/src/seoActionIds';

const owner = 'growth-owner';
const machineId = 'machine-1';
const allSurfaces = Object.keys(ActionSurfaceSchema.shape);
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
                if (added?.trigger.kind !== 'pluginEvent' || 'triggerDefinitionEnvelope' in added.trigger
                    || 'homeViewCheck' in added.trigger) throw new Error('Expected a deploy trigger');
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

/** Home signed exactly this press before it delivered it to the Machine. */
const homeAdmission = {
    serverIdentityId: 'srv_home', signExternalActionApprovalInput: () => 'a'.repeat(4_412),
    externalActionTarget: { kind: 'machine', machineId },
    externalActionExecutionAuthorization: { v: 1, token: 'home-signed-press', binding: {
        accountId: owner, authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'srv_home', machineId,
        custodianAccountId: owner, installationId: 'installation-1', actionId: 'action.invoke', requestId: 'save-site',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
    } },
} satisfies Pick<ActionExecutorContext, 'serverIdentityId' | 'signExternalActionApprovalInput' | 'externalActionTarget' | 'externalActionExecutionAuthorization'>;

it.each([
    { save: 'pressed and confirmed in the open Growth form', by: 'form', asks: false },
    { save: 'pressed in the open Growth form without a question', by: 'formAllowed', asks: false },
    { save: 'pressed in the open Growth form and carried out later from an approval request', by: 'formLater', asks: false },
    // HTML an agent wrote has no open plugin page behind it, so it arrives as the App itself.
    { save: 'sent by HTML from a Session', by: 'html', asks: true },
    { save: 'sent by HTML from a Session and confirmed', by: 'htmlConfirmed', asks: true },
    // Agent approval names only the Site save, so it leaves deploy crawls asking.
    { save: 'approved for an agent', by: 'approval', asks: true },
    { save: 'approved by somebody else', by: 'colleague', asks: true },
    { save: 'let through without asking a person', by: 'nobody', asks: true },
] as const)('saves a site that crawls after deploys when the save was $save', async ({ by, asks }) => {
    const { triggers, readRow } = createTriggerOwner();
    const actionExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(owner),
        // Nobody has to approve a trigger change on its own here; saved consent is a separate question.
        readActionsSettings: () => normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
            'workflow.trigger.add': allSurfaces, ...(by === 'formAllowed' || by === 'html' ? { [seoActionId(SEO_ACTION_IDS.siteSave)]: allSurfaces } : {}) } }),
        // The Machine receives a press as action.invoke and hands it to the plugin's registry.
        invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: async () => {
            const lease = await fixture.controller.acquireRuntimeRegistry();
            return { ...lease, registry: { ...lease.registry,
                targetActionInvocations: { ...lease.registry.targetActionInvocations, ...registry } } };
        } }),
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, triggers, runs: { execute: unexpected },
            definitions: createWorkflowDefinitionActions({ encodeListCursor: () => 'unused', assertDefinitionWriteAllowed: unexpected,
                artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected } }) }),
    });
    const form = by === 'form' || by === 'formAllowed' || by === 'formLater';
    const html = by === 'html' || by === 'htmlConfirmed';
    const pressed = html || form && by !== 'formLater';
    const surface = form || html ? 'ui' : 'agent';
    const input = { displayName: 'Example', baseUrl: 'https://example.test/', homeMachineId: machineId, serverId: 'home',
        environmentId: 'production', crawlAfterDeploy: true, workspaceTarget: { machineId, directory: '/workspace' } };
    const host = { surface, authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const context: ActionExecutorContext = { surface, runtimeAccountId: owner, serverId: 'home', actionRequestId: 'save-site',
        ...(html ? host : { authority: 'account_automation' }), ...(form || html ? homeAdmission : {}),
        ...(by === 'colleague' ? { presentUserApproval: { artifactId: 'approval', actionId: 'action.invoke', requestId: 'save-site',
            inputDigest: 'a'.repeat(64), decidingAccountId: 'colleague' } } : {}) };
    const { materialization, resolveCurrentPluginMaterializationRef } = createPluginActionCallerMaterializationFixture(SEO_PLUGIN_ID, { machineId });
    const definition = { title: 'Save site', dangerLevel: 'writesRemote', scopes: ['global'], surfaces: ['ui', 'agent'],
        confirmation: { title: 'Save SEO site', body: 'Save this site.' }, confirmationWhen: { presentUserUi: false },
        inputSchema: { type: 'object', additionalProperties: true } } as const;
    const plugin = definePlugin({ id: SEO_PLUGIN_ID, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        actions: { [SEO_ACTION_IDS.siteSave]: { ...definition, run: unexpected } } });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: plugin.manifest,
        files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: plugin.activate }) }] });
    onTestFinished(() => fixture.dispose());
    const occurrenceId = fixture.registry.readPluginOccurrenceId(SEO_PLUGIN_ID)!;
    // The Machine recognises the open page and stamps it as the caller.
    if (form) Object.assign(context, { surface: 'plugin', mountedHostedUiAction: true, actionCaller: { kind: 'plugin', pluginId: SEO_PLUGIN_ID,
        occurrenceId, contributionLocalId: 'site-page', originSurface: 'ui' } } satisfies Partial<ActionExecutorContext>);
    const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
    const owners = createProductionPluginInvocationServiceOwners({ actionExecutor, invokeContributedAction: unexpected });
    const registry = createTargetActionInvocationRegistry({
        actions: [{ pluginId: SEO_PLUGIN_ID, pluginVersion: '1.0.0', localId: SEO_ACTION_IDS.siteSave, occurrenceId,
            sourceCustody: createManagedPluginSourceCustody('growth-generation'),
            definition: { id: SEO_ACTION_IDS.siteSave, ...definition, scopes: [...definition.scopes], surfaces: [...definition.surfaces] },
            handler: async (value, invocation) => ({ ...await saveSite(value as typeof input, invocation as PluginInvocationContext) }) }],
        resolveHostBinding: createTargetActionHostBindingResolver(),
        readCurrentPluginOccurrenceId: () => occurrenceId,
        readMachineLocalDatabaseAgentLevel: async () => undefined,
        resolveCurrentPluginMaterializationRef,
        resolveAuthorizationFacts: () => ({ generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
            resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
        createServices: (seed, binding) => {
            const { actions } = owners.createServices(seed, binding);
            // The deploy watcher and the site store are outside this save.
            return { ...createUnavailablePluginServices(),
                storage: { account: { collection: () => ({ async put(value: { id: string }) { return { rowId: value.id, revision: 1, value }; } }) } },
                growthPlacement: { read: async () => null },
                actions: {
                    execute: async (...args: Parameters<typeof actions.execute>) => (args as readonly unknown[])[0] !== 'workflow.events.list' ? await actions.execute(...args)
                        : { machineId, events: [{ event: { identity: eventRef }, setupAction: { identity: { ...eventRef, localId: 'deployment-succeeded/setup' } },
                            observationBinding: { executionOrigin: {}, materializationRef: { ...materialization, pluginId: eventRef.pluginId } } }] },
                    executeWithExecutionOrigin: async () => ({ result: { v: 1, sourceContractVersion: 1, sourceInstanceId: 'environment:production',
                        sourceConfig: {}, displayLabel: 'Production' } }),
                },
            } as unknown as PluginInvocationContext['services'];
        },
    });
    const save = (approvalContext: ActionExecutorContext) => registry.invoke({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.siteSave,
        input, surface, approvalContext,
        ...(form ? { confirmationAuthority: 'present_user' } : {}),
        ...(by === 'approval' || by === 'colleague' ? { requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint, artifactId: 'approval' }) } : {}),
        ...(by === 'nobody' ? { isApprovalRequiredByActionSettings: () => false } : {}) });
    try {
        const press = { action: { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.siteSave }, input };
        // The App binds the person's Confirm to its own press; Home signs that press afterwards.
        const { externalActionExecutionAuthorization: _signed, ...unsigned } = context;
        const { presentUserConfirmation } = bindPresentUserActionConfirmationV1('action.invoke', press, { ...unsigned, ...host });
        const invocation = by === 'form' || by === 'htmlConfirmed' ? { ...context, presentUserConfirmation } : context;
        const saved = pressed ? await actionExecutor.execute('action.invoke', press, invocation)
            : await save(by === 'formLater' ? { ...context, mountedHostedUiEffect: true, approvedActionReplay: { artifactId: 'approval' },
                hostReviewedChild: createHostReviewedChildPortV1({ actionId: 'action.invoke', input: press, context, reviewAdmitted: true }) } : context);

        const row = readRow();
        expect(saved, JSON.stringify(saved)).toMatchObject({ [pressed ? 'result' : 'value']: { site: { crawlAfterDeploy: true, workflowTriggers: { deploy: { automationId: row?.id } } } } });
        const recipe = row?.executionRecipe;
        if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected the saved crawl');
        const { actionApprovals = [] } = recipe.workflow.v as { actionApprovals?: unknown[] };
        expect(actionApprovals).toMatchObject(asks ? [] : [{ operation: { approvedBy: { accountId: owner },
            steps: [{ actionId: seoActionId(SEO_ACTION_IDS.crawlRun) }, { actionId: seoActionId(SEO_ACTION_IDS.indexNowSubmit) }] } }]);
    } finally { registry.dispose(); }
});
