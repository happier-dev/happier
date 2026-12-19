import { expect, it, onTestFinished, vi } from 'vitest';
import { createPurposeTargetResolver } from '@happier-dev/cli-common/connectedAccounts';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { QualifiedConnectedAccountProfileV4Schema, type ActionExecutorContext } from '@happier-dev/protocol';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationDefinitionDetailSchema, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { openAutomationStoredWorkflowDefinitionV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionExecutor, createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { bindAutomationWorkflowInputs, resolveAutomationWorkflowOccurrenceSeed, resolveWorkflowActionFieldBinding } from '@/daemon/workflows/input';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { buildTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/buildTargetActionRegistry';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createDefaultPluginAccessScopeRegistry } from '@/plugins/store/install/accessScopeRegistry';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { SOCIAL_ACTIONS as ids, SOCIAL_PURPOSE } from '../../../../../packages/plugins/social/src/actionIds';
import { SOCIAL_GRANT_KEY } from '../../../../../packages/plugins/social/src/accounts';
import { plugin } from '../../../../../packages/plugins/social/src/manifest';
import { scheduledPosts } from '../../../../../packages/plugins/social/src/postRecords';
import { PUBLISH_SCHEDULED } from '../../../../../packages/plugins/social/src/scheduled';

vi.mock('@/persistence', async original => ({
    ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => null,
}));

it('publishes the retained one-shot Workflow and refuses bypasses at the committed CLI Action boundary', async () => {
    const clock = vi.spyOn(Date, 'now');
    onTestFinished(() => clock.mockRestore());
    const due = Date.now() + 60_000;
    const project = { machineId: 'growth-machine', directory: '/growth-project' };
    const owner = 'growth-account';
    const member = 'another-person';
    const account = { service: { pluginId: plugin.manifest.id, localId: 'x' }, accountId: 'owner-x' };
    const token = 'growth-fixture-provider-secret';
    const send = vi.fn<Parameters<typeof createStablePluginHttpHost>[0]['adapter']['request']>(async request => {
        expect(request).toMatchObject({ method: 'POST', url: 'https://api.x.com/2/tweets' });
        expect(new Headers(request.headers).get('authorization')).toBe('Bearer ' + token);
        expect(JSON.parse(Buffer.from(request.body!).toString())).toEqual({ text: 'Updated and ready to ship' });
        return { status: 201, finalUrl: request.url, headers: {}, body: Buffer.from('{"data":{"id":"tweet-123"}}') };
    });
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    const descriptor = plugin.manifest.contributes.connectedAccountDescriptors.find(candidate => candidate.id === account.service.localId);
    if (!descriptor) throw new Error('Missing X Account declaration');
    const access = [...plugin.manifest.hostAccess.required, ...plugin.manifest.hostAccess.optional].find(candidate => candidate.id === SOCIAL_PURPOSE);
    if (!access) throw new Error('Missing Social Connected Account purpose');
    const optionalAccess = createDefaultPluginAccessScopeRegistry().createSelection({
        pluginId: plugin.manifest.id, accessId: access.id, capability: access.capability, scope: access.scope, selectedAtMs: Date.now(),
    });
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, status: 'connected',
        authenticationModeId: descriptor.authentication.defaultModeId, revisionSemantics: 'revisioned', credentialRevision: revision,
        configurationReady: true, configurationRevision: null, kind: 'oauth', expiresAt: null, displayName: 'Owner X', scopes: [] });
    const accounts = createConnectedAccountPurposeBindingOwner({
        credentialOwnerAccountId: owner,
        store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: createPurposeTargetResolver({ available: true, resolveService: async () => ({
            service: account.service, authentication: descriptor.authentication,
        }), listAccounts: async () => [profile] }),
        resolveCredentialRevision: async () => revision,
        async materializeAccount({ account: admitted, request, credentialRevisionBasis }) {
            expect(admitted).toEqual(account);
            expect(request).toMatchObject({ kind: 'environment', keys: [SOCIAL_GRANT_KEY] });
            credentialRevisionBasis?.captureCredentialRevision(revision);
            return { kind: 'environment', env: { [SOCIAL_GRANT_KEY]: JSON.stringify({
                token, scopes: [], identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://x.com/alice' },
            }) } };
        },
        projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
    });
    const { collection, control } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: plugin.manifest.id });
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
            reconcile: unexpected, delete: unexpected,
        },
        resolveEncryption: async () => encryption, resolveWorkflow: unexpected, resolveSession: unexpected,
        randomBytes: length => new Uint8Array(length).fill(17), newId: () => `growth-${++id}`,
    });
    const actionExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, triggers,
            definitions: createWorkflowDefinitionActions({ artifactStore: {
                read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected,
            }, encodeListCursor: () => { throw new Error('Unexpected Workflow list'); }, assertDefinitionWriteAllowed: unexpected }),
            runs: { execute: unexpected },
        }),
    });

    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    onTestFinished(() => kit.dispose());
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: plugin.manifest, files: { [requireDaemonEntrypoint(plugin.manifest)]: 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
    });
    onTestFinished(() => fixture.dispose());
    const owners = createProductionPluginInvocationServiceOwners({ actionExecutor, invokeContributedAction: unexpected, connectedAccounts: accounts,
        storagePaths: resolvePluginStorePaths({ happyHomeDir: fixture.happyHomeDir }),
        accountStorage: { bind: () => ({ collection: definition => {
            expect(definition.id).toBe(scheduledPosts.id);
            return collection;
        } }) as PluginAccountStorageScope },
        http: createStablePluginHttpHost({ adapter: { request: send, openWebSocket: unexpected } }) });
    const targets = buildTargetActionInvocationRegistry({
        ...owners,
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
        resolveAuthorizationFacts: ({ occurrenceId }) => ({
            generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
            resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
        }),
    });
    onTestFinished(() => targets.dispose());
    const invoke = createCommittedContributedActionInvoker({
        acquireRuntimeRegistryLease: async () => {
            const lease = await fixture.controller.acquireRuntimeRegistry();
            return { ...lease, registry: { ...lease.registry, targetActionInvocations: targets } };
        },
    });

    const address = (localId: string) => ({ pluginId: plugin.manifest.id, localId });
    const human = { surface: 'ui', authority: 'present_user', runtimeAccountId: owner,
        authenticatedLocalRootCustody: { accountId: owner, machineId: project.machineId, installationId: 'installation', serverIdentityId: 'home' } } as const;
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
    await expect(invoke({ ...edit, context: { ...human, hostReviewedChild: editApproval } })).resolves.toMatchObject({ ok: true });
    expect(await collection.get(scheduledPostId)).toMatchObject({ value: {
        automationId, scheduledAt: due, parts: updatedParts, contentHash: expect.not.stringMatching(contentHash),
    } });
    const stored = automations.get(automationId);
    const trigger = stored?.triggers[0];
    if (stored?.executionRecipe?.v !== 2 || trigger?.kind !== 'schedule' || trigger.schedule.kind !== 'once') {
        throw new Error('Missing retained one-shot definition');
    }
    expect(trigger.schedule.scheduledAt).toBe(due);
    expect(stored.assignments).toMatchObject([{ machineId: project.machineId, enabled: true }]);
    const opened = openAutomationStoredWorkflowDefinitionV2({ workflow: stored.executionRecipe.workflow, encryption });
    if (opened.kind !== 'available' || !opened.definition.inlineDefinition) throw new Error('Missing stored Social Workflow');
    const { inlineDefinition: definition, inputs: constants } = opened.definition;
    const declared = plugin.manifest.contributes.workflows.find(workflow => workflow.id === PUBLISH_SCHEDULED)?.definition;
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
    expect(JSON.stringify({ published, row })).not.toContain(token);
});
