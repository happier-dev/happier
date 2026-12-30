import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createAnalyticsClient } from '@happier-dev/analytics';
import { ANALYTICS_PUBLICATION_CAMPAIGN_KEY } from '@happier-dev/analytics/attribution';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { createPurposeTargetResolver } from '@happier-dev/cli-common/connectedAccounts';
import { createInMemoryAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { QualifiedConnectedAccountProfileV4Schema, StrictJsonValueSchema, type ActionExecutorContext } from '@happier-dev/protocol';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationDefinitionDetailSchema, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { openAutomationStoredWorkflowDefinitionV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionExecutor, createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isDynamicPluginResourceContributionV2 } from '@happier-dev/protocol/plugins/contributions/v2';

import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { bindAutomationWorkflowInputs, resolveAutomationWorkflowOccurrenceSeed, resolveWorkflowActionFieldBinding } from '@/daemon/workflows/input';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { buildTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/buildTargetActionRegistry';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createDefaultPluginAccessScopeRegistry } from '@/plugins/store/install/accessScopeRegistry';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { SOCIAL_ACTIONS as ids, SOCIAL_PURPOSE } from '../../../../../packages/plugins/social/src/actionIds';
import { SOCIAL_GRANT_KEY } from '../../../../../packages/plugins/social/src/accounts';
import { socialDrafts } from '../../../../../packages/plugins/social/src/drafts';
import { plugin } from '../../../../../packages/plugins/social/src/manifest';
import { scheduledPosts } from '../../../../../packages/plugins/social/src/postRecords';
import { PUBLISH_SCHEDULED } from '../../../../../packages/plugins/social/src/scheduled';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../../../../../packages/plugins/seo/src/seoActionIds';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from '../../../../../packages/plugins/telemetry/src/analytics/sqliteStore';
import { createCaptureRuntime } from '../../../../../packages/plugins/telemetry/src/runtime';
import { captureMigrations } from '../../../../../packages/plugins/telemetry/src/store/capture';
import { startTelemetryCollector } from '../../../../../packages/plugins/telemetry/src/telemetry/collector';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite';

vi.mock('@/persistence', async original => ({
    ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => null,
}));

const providerToken = 'growth-fixture-provider-secret';
type SocialFixtureRequest = Parameters<typeof createStablePluginHttpHost>[0]['adapter']['request'];

type FixtureActionTransport = NonNullable<Parameters<typeof createActionExecutor>[0]['invokeContributedAction']>;

async function createSocialFixture(send: SocialFixtureRequest, options: Readonly<{
    invokeContributedAction?: FixtureActionTransport;
    secondDestination?: boolean;
}> = {}) {
    const project = { machineId: 'growth-machine', directory: '/growth-project' };
    const owner = 'growth-account';
    const account = { service: { pluginId: plugin.manifest.id, localId: 'x' }, accountId: 'owner-x' };
    const accountRefs = options.secondDestination ? [account, { ...account, accountId: 'owner-studio' }] : [account];
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    const manifest = readCanonicalPluginManifest(plugin.manifest);
    if (!manifest) throw new Error('Social declares an invalid manifest');
    const descriptor = manifest.contributes.connectedAccountDescriptors.find(candidate => candidate.id === account.service.localId);
    if (!descriptor) throw new Error('Missing X Account declaration');
    const access = [...manifest.hostAccess?.required ?? [], ...manifest.hostAccess?.optional ?? []].find(candidate => candidate.id === SOCIAL_PURPOSE);
    if (!access) throw new Error('Missing Social Connected Account purpose');
    const optionalAccess = createDefaultPluginAccessScopeRegistry().createSelection({
        pluginId: plugin.manifest.id, accessId: access.id, capability: access.capability, scope: access.scope, selectedAtMs: Date.now(),
    });
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const profiles = accountRefs.map(ref => QualifiedConnectedAccountProfileV4Schema.parse({ ref, status: 'connected',
        authenticationModeId: descriptor.authentication.defaultModeId, revisionSemantics: 'revisioned', credentialRevision: revision,
        configurationReady: true, configurationRevision: null, kind: 'oauth', expiresAt: null, displayName: ref.accountId, scopes: [] }));
    const accounts = createConnectedAccountPurposeBindingOwner({
        credentialOwnerAccountId: owner,
        store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: createPurposeTargetResolver({ available: true, resolveService: async () => ({
            service: account.service, authentication: descriptor.authentication,
        }), listAccounts: async () => profiles }),
        resolveCredentialRevision: async () => revision,
        async materializeAccount({ account: admitted, request, credentialRevisionBasis }) {
            expect(accountRefs).toContainEqual(admitted);
            expect(request).toMatchObject({ kind: 'environment', keys: [SOCIAL_GRANT_KEY] });
            credentialRevisionBasis?.captureCredentialRevision(revision);
            return { kind: 'environment', env: { [SOCIAL_GRANT_KEY]: JSON.stringify({
                token: admitted.accountId === account.accountId ? providerToken : `${providerToken}-studio`, scopes: [], identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://x.com/alice' },
            }) } };
        },
        projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
    });
    const { collection, control } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: plugin.manifest.id });
    const drafts = createInMemoryAccountCollection({ definition: socialDrafts, pluginId: plugin.manifest.id }).collection;
    const automations = new Map<string, AutomationDefinitionDetail>();
    const encryption = { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } } as const;
    let id = 0;
    const triggers = createAccountWorkflowTriggerActions({
        automations: {
            get: async automationId => automations.get(automationId) ?? null,
            list: async () => ({ automations: [...automations.values()], nextCursor: null }),
            listDetails: async () => ({ automations: [...automations.values()], nextCursor: null }),
            create: async ({ automationId, assignments, triggers, ...input }) => {
                const row = AutomationDefinitionDetailSchema.parse({ ...input, id: automationId,
                    description: input.description ?? null, targetType: null, existingSessionId: null,
                    templateVersion: 1, lastRunAt: null, createdAt: Date.now(), updatedAt: Date.now(),
                    assignments: assignments?.map(assignment => ({ ...assignment, priority: 0, updatedAt: Date.now() })),
                    triggers: triggers.map(({ triggerId, trigger }) => {
                        if (trigger.kind !== 'schedule' || trigger.schedule.kind !== 'once') throw new Error('Expected a one-shot Automation');
                        return { ...trigger, id: triggerId, revision: 0, createdAt: Date.now(), updatedAt: Date.now(),
                            nextRunAt: trigger.schedule.scheduledAt, triggerDefinitionEnvelope: null };
                    }),
                });
                automations.set(row.id, row);
                return row;
            },
            reconcile: async (automationId, input) => {
                const previous = automations.get(automationId);
                const stored = previous?.triggers[0];
                const edit = input.triggers[0];
                if (!previous || stored?.kind !== 'schedule' || edit?.kind !== 'existing'
                    || edit.trigger?.kind !== 'schedule' || edit.trigger.schedule.kind !== 'once') {
                    throw new Error('Expected to reconcile the retained one-shot Automation');
                }
                expect(input.expectedTemplateVersion).toBe(previous.templateVersion);
                expect(input.triggers).toHaveLength(1);
                expect(input.removedTriggers).toHaveLength(0);
                expect(edit.triggerId).toBe(stored.id);
                expect(edit.expectedRevision).toBe(stored.revision);
                const row = AutomationDefinitionDetailSchema.parse({
                    ...previous,
                    name: input.name,
                    description: input.description,
                    enabled: input.enabled,
                    executionRecipe: input.executionRecipe ?? previous.executionRecipe,
                    templateVersion: previous.templateVersion + 1,
                    updatedAt: Date.now(),
                    triggers: [{
                        ...stored,
                        schedule: edit.trigger.schedule,
                        enabled: edit.enabled ?? stored.enabled,
                        nextRunAt: edit.trigger.schedule.scheduledAt,
                        revision: stored.revision + 1,
                        updatedAt: Date.now(),
                    }],
                });
                automations.set(row.id, row);
                return row;
            },
            delete: unexpected,
        },
        resolveEncryption: async () => encryption, resolveWorkflow: unexpected, resolveSession: unexpected,
        randomBytes: length => new Uint8Array(length).fill(17), newId: () => `growth-${++id}`,
    });
    const actionExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        invokeContributedAction: options.invokeContributedAction,
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, triggers,
            definitions: createWorkflowDefinitionActions({ artifactStore: {
                read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected,
            }, encodeListCursor: () => { throw new Error('Unexpected Workflow list'); }, assertDefinitionWriteAllowed: unexpected }),
            runs: { execute: unexpected },
        }),
    });

    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    onTestFinished(() => kit.dispose());
    const pluginRoot = new URL('../../../../../packages/plugins/social/', import.meta.url);
    const packagedResources = manifest.contributes.resources.filter(resource => !isDynamicPluginResourceContributionV2(resource));
    const resources = await Promise.all(packagedResources.map(async ({ path }) =>
        [path, await readFile(new URL(path, pluginRoot))] as const));
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: plugin.manifest, files: {
            ...Object.fromEntries(resources),
            [requireDaemonEntrypoint(plugin.manifest)]: 'export function activate() {}',
        },
            instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
    });
    onTestFinished(() => fixture.dispose());
    const owners = { invokeContributedAction: unexpected, connectedAccounts: accounts,
        storagePaths: resolvePluginStorePaths({ happyHomeDir: fixture.happyHomeDir }),
        accountStorage: { bind: () => ({ collection: (definition: Parameters<PluginAccountStorageScope['collection']>[0]) => {
            if (definition.id === socialDrafts.id) return drafts;
            expect(definition.id).toBe(scheduledPosts.id);
            return collection;
        } }) as PluginAccountStorageScope },
        http: createStablePluginHttpHost({ adapter: { request: send, openWebSocket: unexpected } }) };
    const targetConfig = {

        contributes: fixture.registry.contributes,
        readMachineLocalDatabaseAgentLevel: async () => undefined,
        targetActivationFacts: fixture.registry.targetActivationFacts,
        targetRegistrations: fixture.registry.targetActivationFacts.flatMap(fact => fact.bound.flatMap(binding => {
            if (binding.family !== 'actions') return [];
            const handler = kit.registration('actions', binding.localId);
            if (!handler) throw new Error(`Action did not activate: ${binding.localId}`);
            return [{ pluginId: fact.pluginId, occurrenceId: fact.occurrenceId, registration: { ...binding, family: 'actions' as const, value: handler } }];
        })),
        readCurrentPluginOccurrenceId: fixture.registry.readPluginOccurrenceId,
        readCurrentPluginSourceCustody: fixture.registry.readPluginSourceCustody,
        actionFormConnectedAccounts: accounts,
        resolveOptionalAccess: () => [optionalAccess],
        resolveAuthorizationFacts: ({ occurrenceId }: { occurrenceId: string }) => ({
            generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
            resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
        }),
    };
    const computer = buildTargetActionInvocationRegistry({
        ...targetConfig, ...createProductionPluginInvocationServiceOwners({ ...owners, actionExecutor }),
    });
    const createInvoker = (targetActionInvocations: typeof computer, executionRealm?: 'account') =>
        createCommittedContributedActionInvoker({
            acquireRuntimeRegistryLease: async () => {
                const lease = await fixture.controller.acquireRuntimeRegistry();
                return { ...lease, registry: { ...lease.registry, targetActionInvocations, executionRealm } };
            },
        });
    const invokeOnComputer = createInvoker(computer);
    const accountBindings = manifest.contributes.actions.flatMap(action => action.execution.target === 'account'
        ? [{ family: 'actions' as const, localId: action.id }] : []);
    const socialDaemon = fixture.registry.targetActivationFacts.find(fact =>
        fact.pluginId === plugin.manifest.id && fact.status === 'active');
    if (!socialDaemon) throw new Error('Social occurrence did not activate');
    const accountHost = buildTargetActionInvocationRegistry({
        ...targetConfig, executionRealm: 'account',
        targetActivationFacts: [{ ...socialDaemon, required: accountBindings, bound: accountBindings }],
        targetRegistrations: accountBindings.map(binding => {
            const handler = kit.registration(binding.family, binding.localId);
            if (!handler) throw new Error(`Account Action did not activate: ${binding.localId}`);
            return { pluginId: socialDaemon.pluginId, occurrenceId: socialDaemon.occurrenceId, registration: { ...binding, value: handler } };
        }),
        ...createProductionPluginInvocationServiceOwners({
            ...owners,
            actionExecutor: { async execute(actionId, operands, context) {
                if (actionId !== ACTION_INVOKE_ACTION_ID_V1) return actionExecutor.execute(actionId, operands, context);
                const invocation = ActionInvokeInputSchema.parse(operands);
                if (invocation.action.pluginId !== plugin.manifest.id) return actionExecutor.execute(actionId, operands, context);
                if (!context) throw new Error('Social Computer continuation must carry the Account approval context');
                expect(context.actionCaller).toMatchObject({ kind: 'plugin', pluginId: plugin.manifest.id });
                return invokeOnComputer({ ...invocation, input: invocation.input, context });
            } },
        }),
    });
    onTestFinished(async () => {
        await Promise.all([computer.dispose(), accountHost.dispose()]);
    });
    const invokeOnAccount = createInvoker(accountHost, 'account');
    const invoke: FixtureActionTransport = call => {
        const action = readResolvedActionContribution(fixture.registry.contributes, call.action);
        return (action?.definition.execution?.target === 'account' ? invokeOnAccount : invokeOnComputer)(call);
    };

    const address = (localId: string) => ({ pluginId: plugin.manifest.id, localId });
    const human = { surface: 'ui', authority: 'present_user', runtimeAccountId: owner,
        authenticatedLocalRootCustody: { accountId: owner, machineId: project.machineId, installationId: 'installation', serverIdentityId: 'home' } } as const;
    return { kit, project, owner, account, accountRefs, collection, drafts, control, automations, encryption, invoke, address, human };
}

it('publishes the retained one-shot Workflow and refuses bypasses at the committed CLI Action boundary', async () => {
    const clock = vi.spyOn(Date, 'now');
    onTestFinished(() => clock.mockRestore());
    const due = Date.now() + 60_000;
    const member = 'another-person';
    const send = vi.fn<SocialFixtureRequest>(async request => {
        expect(request).toMatchObject({ method: 'POST', url: 'https://api.x.com/2/tweets' });
        expect(new Headers(request.headers).get('authorization')).toBe('Bearer ' + providerToken);
        expect(JSON.parse(Buffer.from(request.body!).toString())).toEqual({ text: 'Updated and ready to ship' });
        return { status: 201, finalUrl: request.url, headers: {}, body: Buffer.from('{"data":{"id":"tweet-123"}}') };
    });
    const { kit, project, owner, account, collection, control, automations, encryption, invoke, address, human } = await createSocialFixture(send);
    expect(kit.registrations()).toEqual(expect.arrayContaining([{ family: 'actions', localId: ids.scheduledPublish }]));
    const parts = [{ text: 'Ready to ship' }];
    const prepared = await invoke({ action: address(ids.contentHash), input: { parts }, context: human });
    expect(prepared).toMatchObject({ ok: true, result: { contentHash: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const { contentHash } = prepared.result as { contentHash: string };
    const schedule = { action: address(ids.schedule), input: { account, project, parts, scheduledAt: due, contentHash } };
    const confirmed = createHostReviewedChildPortV1({ actionId: 'action.invoke', input: schedule, context: human, reviewAdmitted: true });
    const scheduled = await invoke({ ...schedule, context: { ...human, hostReviewedChild: confirmed } });
    if (!scheduled.ok) throw new Error(JSON.stringify(scheduled));
    expect(scheduled).toMatchObject({ ok: true, result: { automationId: expect.any(String), scheduledPostId: expect.any(String) } });
    const { scheduledPostId, automationId } = scheduled.result as { scheduledPostId: string; automationId: string };
    expect((await collection.get(scheduledPostId))?.value.contentHash).toBe(contentHash);
    const updatedParts = [{ text: 'Updated and ready to ship' }];
    const edit = { action: address(ids.scheduledUpdate), input: { account, scheduledPostId, parts: updatedParts } };
    const editApproval = createHostReviewedChildPortV1({ actionId: 'action.invoke', input: edit, context: human, reviewAdmitted: true });
    const edited = await invoke({ ...edit, context: { ...human, hostReviewedChild: editApproval } });
    if (!edited.ok) throw new Error(`Social edit failed: ${readActionErrorCodeV1(edited)} (${edited.error}); provider requests ${send.mock.calls.length}`);
    expect(await collection.get(scheduledPostId)).toMatchObject({ value: {
        automationId, scheduledAt: due, parts: updatedParts, contentHash: expect.not.stringMatching(contentHash),
    } });
    const stored = automations.get(automationId);
    const trigger = stored?.triggers[0];
    if (stored?.executionRecipe?.v !== 2 || trigger?.kind !== 'schedule' || trigger.schedule.kind !== 'once') {
        throw new Error('Missing retained one-shot definition');
    }
    expect(trigger.schedule.scheduledAt).toBe(due);
    expect(stored.templateVersion).toBe(2);
    expect(trigger.revision).toBe(1);
    expect(stored.assignments).toMatchObject([{ machineId: project.machineId, enabled: true }]);
    const opened = openAutomationStoredWorkflowDefinitionV2({ workflow: stored.executionRecipe.workflow, encryption });
    if (opened.kind !== 'available' || !opened.definition.inlineDefinition) throw new Error('Missing stored Social Workflow');
    const { inlineDefinition: definition, inputs: constants } = opened.definition;
    const declared = plugin.manifest.contributes.workflows?.find(workflow => workflow.id === PUBLISH_SCHEDULED)?.definition;
    expect(declared).toBeDefined();
    expect(definition.blocks).toMatchObject(declared!.blocks);
    const [block] = definition.blocks;
    if (block?.kind !== 'action') throw new Error('Missing Workflow Action');
    const action = parseQualifiedPluginActionId(block.actionId);
    if (!action) throw new Error('Invalid Workflow Action');
    expect(formatQualifiedPluginActionId(action)).toBe(formatQualifiedPluginActionId(address(ids.scheduledPublish)));
    expect(send).not.toHaveBeenCalled();

    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: trigger.id,
        triggerRevision: trigger.revision, occurredAt: due,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id, evidence: { v: 1, kind: 'schedule', scheduledFor: due } }),
        evidence: { scheduledFor: due } });
    const manual = AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: due });
    const fire = async (automationCause = cause, sourceId = automationId, requester = owner) => {
        const inputs = bindAutomationWorkflowInputs({ definition,
            evidence: resolveAutomationWorkflowOccurrenceSeed({ automationId: sourceId, cause: automationCause, openedEvidence: null }), constants });
        const runtime = { inputs, resolveResult: async () => { throw new Error('Unexpected result reference'); },
            resolveWorkspace: async () => { throw new Error('Unexpected workspace reference'); } };
        const input = Object.fromEntries(await Promise.all(Object.entries(block.input).map(async ([name, binding]) =>
            [name, await resolveWorkflowActionFieldBinding(binding, runtime)])));
        expect(input).toEqual({ scheduledPostId, account });
        const context = buildWorkflowActionContext({
            runId: 'workflow-run', source: { kind: 'automation', automationId: sourceId }, automationCause,
            authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
            workspace: { machineId: project.machineId },
        });
        return invoke({ action, input, context: { ...context, runtimeAccountId: requester } });
    };
    const refused = async (result: Promise<unknown>, code: string, posts = 0) => {
        const settled = await result;
        expect(settled).toMatchObject({ ok: false, errorCode: code });
        expect(readActionErrorCodeV1(settled)).toBe(code);
        expect(send).toHaveBeenCalledTimes(posts);
    };
    const input = { scheduledPostId, account };
    const direct = (surface: ActionExecutorContext['surface']) => invoke({ action, input,
        context: { surface, runtimeAccountId: owner } });
    // Positive control and refusal cases use the same mounted Action contract.
    clock.mockReturnValue(due - 1);
    await refused(fire(), 'not_due');
    clock.mockReturnValue(due + 1);
    await refused(direct('agent'), 'scheduled_automation_required');
    await refused(direct('cli'), 'plugin_action_unavailable');
    await refused(fire(manual), 'scheduled_automation_required');
    await refused(fire(cause, 'forged-automation'), 'scheduled_automation_required');
    await refused(fire(cause, automationId, member), 'plugin_action_form_connected_account_options_unavailable');
    expect((await collection.get(scheduledPostId))?.value.outcome).toBeNull();

    const published = await fire();
    expect(send).toHaveBeenCalledTimes(1);
    expect(published).toMatchObject({ ok: true, result: { status: 'published', posts: [{ id: 'tweet-123' }] } });
    const row = await collection.get(scheduledPostId);
    expect(row?.value.outcome).toMatchObject({
        status: 'published', publishedAt: due + 1, posts: [{ id: 'tweet-123', url: 'https://x.com/i/web/status/tweet-123' }],
    });
    await refused(fire(), 'already_settled', 1);
    expect(control.inspect(scheduledPostId)?.revision).toBe(row?.revision);
    expect(JSON.stringify({ published, row })).not.toContain(providerToken);
});

it('saves a scheduled Run’s proposals without a question, unless the person asked to be asked', async () => {
    const { owner, account, collection, drafts, invoke, address } = await createSocialFixture(async () => { throw new Error('Nothing may be posted'); });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'weekly', triggerRevision: 0, occurredAt: 1,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'weekly', evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
        evidence: { scheduledFor: 1 } });
    const context = { ...buildWorkflowActionContext({ runId: 'weekly-run', source: { kind: 'automation', automationId: 'weekly-proposals' },
        automationCause: cause, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } }), runtimeAccountId: owner };
    const save = (settings: Partial<ActionExecutorContext> = {}) => invoke({ action: address(ids.proposalsSave), context: { ...context, ...settings },
        input: { targets: [{ campaign: 'launch', accounts: [account], keywordListIds: [] }], proposals: [{ campaign: 'launch', text: 'What changed this week' }] } });
    const stored = async () => (await drafts.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' })).rows.map(row => row.value);

    const asked = await save({ actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [formatQualifiedPluginActionId(address(ids.proposalsSave))]: { approvalRequiredSurfaces: ['agent'] } } }) });
    expect(asked).toMatchObject({ ok: false });
    expect(await stored()).toEqual([]);

    const saved = await save();
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, result: { draftIds: [expect.any(String)] } });
    expect(await stored()).toEqual([expect.objectContaining({ text: 'What changed this week', proposed: true, campaign: 'launch', accounts: [account] })]);
    expect((await collection.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' })).rows).toEqual([]);
});

it('attributes both destinations from reviewed Social Preview through the provider and Collector to the chosen goal', async () => {
    const origin = 'https://shop.example';
    const siteId = 'shop-site';
    const posted: Array<{ url: URL; token: string | null }> = [];
    const send = vi.fn<SocialFixtureRequest>(async request => {
        expect(request).toMatchObject({ method: 'POST', url: 'https://api.x.com/2/tweets' });
        const { text } = JSON.parse(Buffer.from(request.body!).toString());
        expect(typeof text).toBe('string');
        posted.push({ url: new URL(text), token: new Headers(request.headers).get('authorization') });
        return { status: 201, finalUrl: request.url, headers: {}, body: Buffer.from(JSON.stringify({ data: { id: `post-${posted.length}` } })) };
    });
    const readSite = vi.fn<FixtureActionTransport>(async ({ action, context, input }) => {
        // The authorized Site listing crosses the contributed Action transport.
        expect(action).toEqual({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.sitesList });
        expect(context.actionCaller).toMatchObject({ kind: 'plugin', pluginId: plugin.manifest.id });
        expect(input).toEqual({ siteId });
        expect(context.surface).toBe('plugin');
        return { ok: true, result: { items: [{ id: siteId, baseUrl: origin, serverId: 'home', environmentId: 'shop' }] } };
    });
    const { accountRefs, address, collection, human, invoke } = await createSocialFixture(send, {
        secondDestination: true, invokeContributedAction: readSite,
    });
    const targets = accountRefs.map((account, index) => ({
        account, parts: [{ text: `${origin}/${index === 0 ? 'pricing' : 'guide'}?utm_campaign=launch` }],
    }));
    const preview = await invoke({ action: address(ids.preview), context: human, input: { siteId, targets } });
    const retained = () => collection.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' });
    expect(send).toHaveBeenCalledTimes(0);
    expect((await retained()).rows).toHaveLength(0);
    if (!preview.ok) throw new Error(`Social Preview failed: ${readActionErrorCodeV1(preview)} (${preview.error}); Site reads ${readSite.mock.calls.length}`);
    expect(preview).toMatchObject({ ok: true, result: { attributionSiteId: siteId,
        targets: accountRefs.map(account => ({ account, publicToken: expect.any(String) })) } });
    const { targets: reviewed } = preview.result as { targets: { publicToken: string; parts: { text: string }[] }[] };
    const keys = reviewed.map(target => target.publicToken);
    expect(new Set(keys).size).toBe(2);
    const publish = { action: address(ids.publish), input: StrictJsonValueSchema.parse(preview.result) };
    const approved = createHostReviewedChildPortV1({ actionId: 'action.invoke', input: publish, context: human, reviewAdmitted: true });
    const published = await invoke({ ...publish, context: { ...human, hostReviewedChild: approved } });
    if (!published.ok) throw new Error(`Reviewed publish failed: ${readActionErrorCodeV1(published)} (${published.error})`);
    expect(published).toMatchObject({
        ok: true, result: { targets: accountRefs.map(account => ({ account, outcome: { status: 'published' } })) },
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(readSite).toHaveBeenCalledTimes(1);
    expect(posted.map(({ url }) => url.href)).toEqual(reviewed.map(target => target.parts[0]!.text));
    expect(posted.map(({ token, url }) => [token, url.searchParams.get('utm_campaign'),
        url.searchParams.get(ANALYTICS_PUBLICATION_CAMPAIGN_KEY)])).toEqual([
        [`Bearer ${providerToken}`, 'launch', keys[0]], [`Bearer ${providerToken}-studio`, 'launch', keys[1]],
    ]);
    const { rows } = await retained();
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining(accountRefs.map((account, index) => expect.objectContaining({
        value: expect.objectContaining({ account, attributionSiteId: siteId, publicToken: keys[index] }),
    }))));

    const capture = createCaptureSqliteFixture();
    const analytics = createCaptureSqliteFixture();
    onTestFinished(() => { analytics.close(); capture.close(); });
    for (const migration of captureMigrations) await migration.up(capture.db);
    for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(analytics.db);
    const runtime = await createCaptureRuntime({ database: capture.db,
        normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
    const store = createSqliteAnalyticsStore(analytics.db, () => {});
    const key = 'pub_social_preview';
    const collector = await startTelemetryCollector({ port: 0, runtime, analytics: store,
        readAssignments: async () => [{ environmentId: 'shop', tokenHash: null, capabilities: { events: true },
            eventsPublicKeyHash: createHash('sha256').update(key).digest('hex'), eventsAllowedOrigins: [origin] }],
        subscribeAssignmentsChanged: () => () => {},
    });
    const endpoint = collector.endpoint();
    try {
        if (!endpoint) throw new Error('Collector did not start');
        const since = Date.now() - 1;
        const accepted: unknown[] = [];
        for (const [index, { url }] of posted.entries()) {
            const client = createAnalyticsClient({ url: `${endpoint}/v1/analytics/events`, key, flushOnPageHide: false,
                fetch: async (target, init) => {
                    const headers = new Headers(init?.headers);
                    headers.set('origin', origin);
                    const response = await fetch(target, { ...init, headers });
                    accepted.push(await response.clone().json());
                    return response;
                } });
            try {
                client.identify(`anonymous-reader-${index}`);
                client.pageview(`${url.pathname}${url.search}`);
                if (index === 0) client.capture('subscription');
                await client.flush();
            } finally { client.dispose(); }
        }
        expect(accepted).toEqual([{ accepted: 3 }, { accepted: 2 }]);
        const until = Date.now() + 1;
        const statementsBefore = analytics.statements.length;
        const result = await store.queryReferralChannels({ partition: 'environment:shop', since, until,
            attribution: { goalEvents: ['subscription'] },
        });
        expect(result).toMatchObject({ rows: [{ channel: 'social_referrals', entries: 2 }], attribution: {
            since, until, observedEntries: 2, posts: expect.arrayContaining(keys.map((postKey, index) => ({
                postKey, siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: index === 0 ? 1 : 0 }],
            }))),
        } });
        expect(result.attribution?.posts).toHaveLength(2);
        expect(analytics.statements.length - statementsBefore).toBe(1);
    } finally { await collector.stop(); }
});
