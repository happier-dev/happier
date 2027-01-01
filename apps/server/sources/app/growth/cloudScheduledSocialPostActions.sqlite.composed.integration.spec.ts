import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';

import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { StoredApprovalRequestSchema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { computeExternalActionRequestEnvelopeDigestV1, HAPPIER_CLOUD_PLANS_CONFIG_V1, WorkflowDefinitionV1Schema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createDaemonExternalActionContributedInvoker } from '../../../../cli/src/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createDeferred } from '../../../../cli/src/testkit/async/deferred';
import { createExternalActionRuntime } from '../../../../cli/src/daemon/externalActions/externalActionRuntime.testkit';
import { createCliWorkflowTriggerActions } from '../../../../cli/src/session/actions/workflowTriggers';
import { createCliCloudSocialPostAction } from '../../../../cli/src/session/actions/cliActionDeps/cloudSocialPosts';
import { projectExternalActionRequesterHttpAuthorization } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { requesterActionContext } from '../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext';
import { createPluginRuntimeOccurrenceId } from '../../../../cli/src/plugins/runtime/runtimeSlots';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '../../../../cli/src/testkit/actionTransportDeps';
import { createProductionPluginInvocationServiceOwners } from '../../../../cli/src/plugins/runtime/invocation/services/production';
import { executeContributedAction } from '../../../../cli/src/plugins/runtime/invocation/actions/executeContributedAction';
import * as social from '../../../../../packages/plugins/social/src/manifest';
import { SOCIAL_ACTIONS } from '../../../../../packages/plugins/social/src/actionIds';
import { projectSocialQueue } from '../../../../../packages/plugins/social/src/ui/model';
import type { HistoryRow } from '../../../../../packages/plugins/social/src/ui/surfaceData';
import { listScheduled } from '../../../../../packages/plugins/social/src/scheduled';
import { scheduledPosts } from '../../../../../packages/plugins/social/src/postRecords';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createHostedGrowthStore } from './growthStore';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { registerCloudScheduledSocialPostRoutes } from './cloudScheduledSocialPostRoutes';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import { SOCIAL_SCHEDULED_POST_BODY_PATH_V1 } from '@happier-dev/protocol/growth/socialScheduledPostActionsV1';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-social-action-', initAuth: true, initEncrypt: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it.each([
    'publish', 'cancel', 'remove', 'failed edit', 'saved Ask', 'foreign page', 'agent', 'mcp', 'background',
    'approve cancel row', 'decline cancel row', 'decline cancel schedule', 'cancel row error', 'cancel schedule error', 'running',
    'cancel group', 'decline edit row', 'decline edit schedule', 'edit projection error', 'decline remove', 'delete schedule',
] as const)(
    'takes the Cloud Social %s through the Actions and Home routes', async operation => {
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) });
        const owner = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain', plan: 'pro', planSource: 'manual' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        const scheduledAt = Date.now() + 60_000;
        await createHostedGrowthStore(owner.id).createPlacement(siteId, { kind: 'cloud' });
        const editing = operation === 'failed edit' || operation.startsWith('decline edit') || operation === 'edit projection error';
        const secondId = operation === 'cancel group' ? randomUUID() : null;
        const connectedAccount = { service: { pluginId: social.manifest.id, localId: 'x' }, accountId: 'sender' };
        const secondAccount = { ...connectedAccount, accountId: 'other-sender' };
        const workflowContext = {
            ...(secondId ? { inputs: { targets: [
                { scheduledPostId, account: connectedAccount }, { scheduledPostId: secondId, account: secondAccount },
            ] } } : {}),
            display: { name: 'Cloud Social post', description: null }, workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
            inlineDefinition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'action', id: 'notice',
                actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Social post' } } }] }) };
        const hasSchedule = operation === 'publish' || operation === 'saved Ask' || operation === 'delete schedule' || editing
            || operation.includes('cancel') || operation === 'running';
        const automation = hasSchedule ? await db.automation.create({ data: {
            accountId: owner.id, name: 'Automation', enabled: true, templateVersion: 1,
            templateCiphertext: JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
                v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: workflowContext },
            })),
            cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            ...(secondId ? { cloudGrowthTarget: { additionalScheduledPostIds: [secondId] } } : {}),
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(scheduledAt), nextRunAt: new Date(scheduledAt) } },
        }, include: { triggers: true } }) : null;
        const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        enableErrorHandlers(app);
        registerCloudScheduledSocialPostRoutes(app);
        registerAutomationV3Routes(app);
        registerAccountEncryptionRoutes(app);
        const runRequests: { path: string; ceiling: unknown; idempotencyKey: unknown }[] = [];
        let armed = false;
        let postWrites = 0;
        app.addHook('onRequest', async (request, reply) => {
            if (armed && request.method === 'PUT' && request.url === `${SOCIAL_SCHEDULED_POST_BODY_PATH_V1}/${scheduledPostId}`) {
                postWrites += 1;
                if (operation === 'cancel row error' || operation === 'edit projection error' && postWrites === 2) {
                    return reply.code(409).send({ error: 'plugin_collection_conflict' });
                }
            }
            if (armed && operation === 'cancel schedule error' && request.method === 'PUT'
                && request.url.split('?')[0] === `/v3/automations/${automation?.id}`) {
                return reply.code(409).send({ error: 'automation_trigger_revision_conflict' });
            }
            if (request.method === 'POST' && request.url.endsWith('/run-now')) {
                runRequests.push({
                    path: request.url,
                    ceiling: request.headers[AUTHORITY_CEILING_HEADER_V1],
                    idempotencyKey: request.headers['idempotency-key'],
                });
            }
        });
        const refusals: string[] = [];
        app.addHook('onSend', async (request, reply, payload) => {
            if (reply.statusCode >= 400) refusals.push(`${request.method} ${request.url} ${payload}`);
            return payload;
        });
        try {
            const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
            const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const headers = { authorization: `Bearer ${token}` };
            const parts = [{ text: 'Original' }];
            const rowPath = `${SOCIAL_SCHEDULED_POST_BODY_PATH_V1}/${scheduledPostId}`;
            const initial = { id: scheduledPostId, siteId, account: connectedAccount, parts, scheduledAt, automationId: null,
                outcome: null, cloudCredential: { resourceId: 'unused-secret', revision: 1 } };
            const created = await app.inject({ method: 'POST', url: SOCIAL_SCHEDULED_POST_BODY_PATH_V1, headers,
                payload: { value: initial, serverReadableApproved: true } });
            expect(created.statusCode, created.body).toBe(201);
            if (automation) {
                const linked = await app.inject({ method: 'PUT', url: rowPath, headers,
                    payload: { value: { ...initial, automationId: automation.id }, expectedRevision: 1 } });
                expect(linked.statusCode, linked.body).toBe(200);
                if (operation === 'delete schedule') {
                    const historyNotice = () => db.accountChange.findFirst({
                        where: { accountId: owner.id, entityId: buildPluginDomainAccountChangeEntityId({
                            pluginDomain: 'dataKv', pluginId: social.manifest.id, full: true,
                        }) }, select: { cursor: true },
                    });
                    const beforeDeletion = await historyNotice();
                    expect(beforeDeletion?.cursor).toBeGreaterThan(0);
                    const deleted = await app.inject({ method: 'DELETE', url: `/v3/automations/${automation.id}`, headers });
                    expect(deleted.statusCode, deleted.body).toBe(200);
                    expect(await db.automation.findUnique({ where: { id: automation.id }, select: { deletedAt: true } }))
                        .toEqual({ deletedAt: expect.any(Date) });
                    expect((await historyNotice())?.cursor ?? 0).toBeGreaterThan(beforeDeletion?.cursor ?? 0);
                    return;
                }
                if (operation === 'failed edit') {
                    const stored = await createHostedGrowthStore(owner.id).readScheduledSocialPost(scheduledPostId);
                    if (!stored) throw new Error('Expected the Cloud post');
                    await createHostedGrowthStore(owner.id).putScheduledSocialPost(
                        { ...stored.value, outcome: { status: 'failed', code: 'media_file_missing' } }, stored.revision);
                }
            }

            if (secondId && automation) {
                const sibling = { ...initial, id: secondId, account: secondAccount, parts: [{ text: 'Sibling' }] };
                expect((await app.inject({ method: 'POST', url: SOCIAL_SCHEDULED_POST_BODY_PATH_V1, headers,
                    payload: { value: sibling, serverReadableApproved: true } })).statusCode).toBe(201);
                expect((await app.inject({ method: 'PUT', url: `${SOCIAL_SCHEDULED_POST_BODY_PATH_V1}/${secondId}`, headers,
                    payload: { value: { ...sibling, automationId: automation.id }, expectedRevision: 1 } })).statusCode).toBe(200);
            }
            if (operation === 'running' && automation) {
                const due = new Date(scheduledAt);
                await db.automationRun.create({ data: {
                    accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id,
                    cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
                    triggerId: automation.triggers[0]!.id, causeKind: 'trigger', causeTriggerKind: 'schedule',
                    causeTriggerRevision: automation.triggers[0]!.revision, causeOccurredAt: due, causeScheduledFor: due,
                    scheduledAt: due, dueAt: due, state: 'running', startedAt: due, occurrenceKey: randomUUID(),
                } });
            }
            const approvalDecision = operation === 'approve cancel row' ? 'approve' : 'reject';
            const heldAction = operation === 'decline remove' ? SOCIAL_SCHEDULED_POST_ACTION_V1.delete
                : operation === 'decline cancel schedule' || operation === 'decline edit schedule' ? WORKFLOW_TRIGGER_UPDATE_ACTION_ID
                : operation === 'approve cancel row' || operation === 'decline cancel row' || operation === 'decline edit row'
                    ? SOCIAL_SCHEDULED_POST_ACTION_V1.put
                    : null;
            const ask = operation === 'saved Ask' ? SOCIAL_SCHEDULED_POST_ACTION_V1.put : heldAction;
            const settings = normalizeActionsSettingsV1({
                v: 1,
                actions: ask ? { [ask]: { approvalRequiredSurfaces: ['plugin'] } } : {},
                ...(operation === 'publish' ? { approvalWaivedSurfaces: { [WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID]: ['plugin'] } } : {}),
            });
            const questions: string[] = [];
            const waiting = createDeferred();
            const coordinator = createBlockingApprovalCoordinator();
            const retirement = new AbortController();
            const approvals = new Map<string, ApprovalRequest>();
            let onArtifactChange: (() => void) | undefined;
            const unexpected = async (): Promise<never> => { throw new Error('Unexpected Workflow operation'); };
            const definitions = createWorkflowDefinitionActions({
                artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected },
                encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unexpected,
            });
            const credentials = { token, encryption: null };
            const triggers = createCliWorkflowTriggerActions({ credentials, serverHttpBaseUrl, resolveWorkflow: unexpected });
            const isCurrent = async () => true;
            const actionDeps: ActionExecutorDeps = {
                ...createUnavailableActionTransportDeps(),
                actionAutomations: createEmptyActionAutomationPort(owner.id),
                readActionsSettings: () => settings,
                isApprovalExecutionOriginCurrent: isCurrent,
                workflowAction: createWorkflowActionExecutor({
                    definitions, triggers, isWorkflowFeatureEnabled: () => true, runs: { execute: unexpected },
                }),
                cloudSocialPostAction: createCliCloudSocialPostAction({
                    home: serverHttpBaseUrl, admit: async () => null,
                    resolveHeaders: async (context, effectActionId, request) =>
                        await context.externalActionExecutionAuthorization?.requesterHttpProjection?.createRequestHeaders({
                            ...request, effectActionId,
                        }) ?? null,
                }),
                approvalsCreate: async ({ request }) => {
                    const id = randomUUID();
                    questions.push(request.actionId);
                    approvals.set(id, StoredApprovalRequestSchema.parse(request));
                    return { artifactId: id };
                },
                approvalsGet: async ({ artifactId }) => approvals.get(artifactId) ?? null,
                approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
                    const current = approvals.get(artifactId);
                    if (!current) throw new Error('Expected the saved step approval');
                    const transition = decideApprovalRequestTransition(current, request, { expectedStatus });
                    if (transition.ok) {
                        approvals.set(artifactId, StoredApprovalRequestSchema.parse(request));
                        onArtifactChange?.();
                    }
                    return transition;
                },
                approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
                approvalsWaitForDecision: args => {
                    const decision = coordinator.waitForDecision({ ...args, readRequest: async () => approvals.get(args.artifactId) ?? null,
                        subscribeChanges: onChange => {
                            onArtifactChange = onChange;
                            return { dispose() { onArtifactChange = undefined; } };
                        },
                    });
                    waiting.resolve();
                    return decision;
                },
            };
            const daemonActions = createActionExecutor(actionDeps);
            const owners = createProductionPluginInvocationServiceOwners({
                actionExecutor: { ...daemonActions, bindInvocation: (_signal, hostActionApprovalLifetime) =>
                    createActionExecutor({ ...actionDeps, hostActionApprovalLifetime }) },
                invokeContributedAction: unexpected,
            });
            const localPosts = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id }).collection;
            // Legacy saved posts enter the Computer handler after the Account Action has chosen placement.
            const computerAction = operation === 'publish' || editing;
            const localId = operation === 'publish' ? SOCIAL_ACTIONS.publishOnComputer
                : editing ? SOCIAL_ACTIONS.scheduledUpdateOnComputer : SOCIAL_ACTIONS.scheduledCancel;
            const declaration = social.manifest.contributes.actions.find(action => action.id === localId);
            if (!declaration) throw new Error('Expected the Social Action declaration');
            const input = { scheduledPostId, ...(operation === 'publish' ? { parts }
                : editing ? { parts: [{ text: 'Edited' }], scheduledAt: scheduledAt + 60_000 } : {}) };
            type QueueRow = ReturnType<typeof projectSocialQueue>[number];
            let loadedQueue: readonly QueueRow[] | undefined;
            let rereadQueue: readonly QueueRow[] | undefined;

            const occurrenceId = createPluginRuntimeOccurrenceId(social.manifest.id);
            const runtime = createExternalActionRuntime('global', social.manifest.id, undefined, undefined, undefined,
                undefined, owners, 'writesRemote', undefined, {
                    localId, occurrenceId, surfaces: computerAction ? ['plugin'] : ['ui', 'agent', 'mcp', 'plugin'],
                    placementBindings: ['detailsPanel'], confirmation: declaration.confirmation, inputSchema: declaration.inputSchema,
                    ...('confirmationWhen' in declaration ? { confirmationWhen: declaration.confirmationWhen } : {}),
                    run: async (actionInput, context) => {
                        // This post lives on Home. The installed collection has no matching row.
                        const fixtureContext = { ...context, services: { ...context.services,
                            storage: { ...context.services.storage, account: { collection: () => localPosts } },
                            connectedAccounts: { ...context.services.connectedAccounts,
                                getBinding: async () => ({ account: connectedAccount }),
                                materialize: async () => ({ kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: JSON.stringify({
                                    token: 'invalid-test-login', scopes: [], identity: { id: 'sender', handle: 'sender', displayName: 'Sender', profileUrl: 'https://example.test/sender' },
                                }) } }),
                            },
                        } } as typeof context;
                        if (operation === 'publish') return social.actions[SOCIAL_ACTIONS.publishOnComputer].run(social.actions[SOCIAL_ACTIONS.publishOnComputer].inputSchema.parse(actionInput), fixtureContext);
                        const readQueue = async () => {
                            const page = await listScheduled({ cursor: 'cloud:' }, fixtureContext) as unknown as { items: HistoryRow[] };
                            return projectSocialQueue({ accounts: [connectedAccount, secondAccount].map(({ accountId, service }) => ({
                                    id: accountId, service, network: 'x', handle: accountId, displayName: accountId, reconnectRequired: false,
                                })), now: context.invokedAtMs, timeZone: 'UTC',
                                posts: page.items.map(post => ({ ...post, accountId: post.account.accountId,
                                    service: post.account.service, automationEnabled: post.automation?.enabled ?? false, machineName: '' })),
                            });
                        };
                        const checkQueue = surface === 'ui' && operation !== 'foreign page';
                        if (checkQueue) loadedQueue = await readQueue();
                        armed = true;
                        try {
                            if (editing) return await social.actions[SOCIAL_ACTIONS.scheduledUpdateOnComputer].run(
                                social.actions[SOCIAL_ACTIONS.scheduledUpdateOnComputer].inputSchema.parse(actionInput), fixtureContext);
                            const result = await social.actions[SOCIAL_ACTIONS.scheduledCancel].run(
                                social.actions[SOCIAL_ACTIONS.scheduledCancel].inputSchema.parse(actionInput), fixtureContext);
                            if (secondId) {
                                expect((await readQueue()).map(row => row.id)).toEqual([secondId]);
                                expect((await db.automation.findUniqueOrThrow({ where: { id: automation!.id } })).enabled).toBe(true);
                                await social.actions[SOCIAL_ACTIONS.scheduledCancel].run({ scheduledPostId: secondId }, fixtureContext);
                            }
                            return result;
                        } finally {
                            if (checkQueue) rereadQueue = await readQueue();
                        }
                    },
                });
            onTestFinished(() => runtime.dispose());
            const installation = installationKeyPairFixture();
            const surface = operation === 'agent' || operation === 'mcp' ? operation : operation === 'background' ? 'plugin' : 'ui';
            const envelope = { v: 1 as const, requestId: randomUUID(), target: { kind: 'machine' as const, machineId: 'account-host' },
                input: { action: { pluginId: social.manifest.id, localId }, input } };
            const bindingRoot = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'home-verified-root', binding: {
                    accountId: owner.id, custodianAccountId: owner.id, authentication: { kind: 'account', tokenEpoch: 1 },
                    serverIdentityId: 'home', machineId: envelope.target.machineId, installationId: 'installation',
                    actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: envelope.requestId, target: envelope.target,
                    accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                },
            });
            const projection = {
                accountId: owner.id, serverId: 'home', accountEncryptionMode: 'plain' as const,
                isCurrent, projectAccountRowCipher: createProjectAccountRowReaderV1({ mode: 'plain' }),
                readArtifact: async () => null,
            };
            Object.defineProperty(projection, requesterActionContext, {
                value: { authorization: bindingRoot, credentials, serverHttpBaseUrl, isCurrent },
            });
            const root = Object.defineProperty(bindingRoot, 'requesterAccountProjection', { value: projection });
            const authorization = await projectExternalActionRequesterHttpAuthorization({
                authorization: root, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl,
                target: envelope.target, installationId: 'installation', privateKey: installation.secretKey,
                rootAdmitted: true, resolvedTargetAdmitted: true,
            });
            if (!authorization) throw new Error('Expected installed requester transport');
            const approvalContext = {
                surface: surface === 'ui' ? 'plugin' : surface, authority: 'account_automation',
                runtimeAccountId: owner.id, serverId: 'home', serverIdentityId: 'home',
                actionRequestId: envelope.requestId, externalActionTarget: envelope.target,
                externalActionExecutionAuthorization: authorization,
                signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1, authorization }) =>
                    signExternalActionApprovalInputV1({ actionId, input, target, requesterConfirmation, sessionTargetsV1,
                        authorizationToken: authorization.token, privateKey: installation.secretKey }),
                ...(surface === 'ui' ? { mountedHostedUiAction: true, actionCaller: {
                    kind: 'plugin' as const, pluginId: operation === 'foreign page' ? 'example.other-plugin' : social.manifest.id,
                    occurrenceId, contributionLocalId: 'posts', originSurface: 'ui' as const,
                } } : {}),
            } satisfies ActionExecutorContext;
            let declineCode: 'approval_required' | 'approval_rejected' = 'approval_required';
            const historyNotice = () => db.accountChange.findFirst({
                where: { accountId: owner.id, entityId: buildPluginDomainAccountChangeEntityId({
                    pluginDomain: 'dataKv', pluginId: social.manifest.id, full: true,
                }) }, select: { cursor: true },
            });
            const beforeEdit = operation === 'edit projection error' ? await historyNotice() : null;
            const result = await (async () => {
                if (!heldAction) return executeContributedAction({
                    runtimeRegistry: runtime, actionId: `${social.manifest.id}/${localId}`, input,
                    actionsSettings: settings, context: { surface, invocationSurface: surface,
                        ...(computerAction ? { admittedPluginActionSurface: 'plugin' as const } : {}),
                    }, approvalContext,
                    requestCurrentIntent: async request => {
                        questions.push(request.actionId);
                        return { status: 'approved', fingerprint: request.fingerprint };
                    },
                });

                // Bind the App press before attaching Home's execution authorization.
                const person = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    runtimeAccountId: owner.id, serverId: 'home', serverIdentityId: 'home', externalActionTarget: envelope.target,
                    actionRequestId: envelope.requestId } satisfies ActionExecutorContext;
                const { presentUserConfirmation } = bindPresentUserActionConfirmationV1(ACTION_INVOKE_ACTION_ID_V1, envelope.input, person);
                expect(presentUserConfirmation).toBeDefined();
                const executor = createActionExecutor({
                    invokeContributedAction: createDaemonExternalActionContributedInvoker({
                        acquireRuntimeRegistryLease: async () => ({ registry: runtime, source: 'ephemeral',
                            durableRevision: -1, release: async () => {} }),
                    }),
                });
                const execution = executor.execute(ACTION_INVOKE_ACTION_ID_V1, envelope.input, {
                    ...approvalContext, surface: 'ui', actionsSettings: settings, presentUserConfirmation, signal: retirement.signal,
                });
                try {
                    const first = await Promise.race([waiting.promise.then(() => 'waiting' as const), execution]);
                    if (first === 'waiting') declineCode = 'approval_rejected';
                    expect(approvals.size, JSON.stringify({ first, questions, refusals })).toBe(1);
                    const [artifactId, stored] = [...approvals][0]!;
                    expect(stored).toMatchObject({ status: 'open', actionId: heldAction });
                    if (operation === 'approve cancel row' || operation === 'decline cancel row') {
                        expect(first).toBe('waiting');
                        expect(stored.approval?.flow).toBe('blocking');
                        const heldPost = await app.inject({ method: 'GET', url: rowPath, headers });
                        expect(heldPost.json()).toMatchObject({ revision: 2, value: { outcome: null, parts, scheduledAt } });
                        expect(await db.automation.findUniqueOrThrow({
                            where: { id: automation!.id }, include: { triggers: true },
                        })).toEqual(automation);
                    }
                    const decision = await daemonActions.execute(
                        APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision: approvalDecision }, { ...person, surface: 'rpc' },
                    );
                    expect(decision, JSON.stringify(decision)).toMatchObject({
                        ok: true,
                        result: { status: approvalDecision === 'approve' ? 'approved' : 'rejected' },
                    });
                    return { matched: true, result: await execution };
                } finally {
                    retirement.abort();
                    await execution;
                }
            })();

            if (operation === 'publish' && automation) {
                const path = `/v3/automations/${automation.id}/run-now`;
                expect.soft(runRequests).toEqual([{ path, ceiling: 'account_automation', idempotencyKey: expect.any(String) }]);
                expect.soft(result, JSON.stringify({ result, questions, refusals })).toMatchObject({ matched: true, result: { ok: true, result: { scheduledPostId, runId: expect.any(String) } } });
                const stranger = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
                const denied = await app.inject({ method: 'POST', url: path,
                    headers: {
                        authorization: `Bearer ${await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' })}`,
                        [AUTHORITY_CEILING_HEADER_V1]: 'account_automation',
                    },
                    payload: { scheduledSocialPostId: scheduledPostId } });
                expect(denied.statusCode, denied.body).toBe(404);
                expect(denied.json()).toEqual({ error: 'automation_not_found' });
                const runs = await db.automationRun.findMany({ where: { automationId: automation.id },
                    select: { state: true, cloudSiteId: true, cloudScheduledPostId: true, accountId: true } });
                expect(runs).toEqual([{ state: 'queued', cloudSiteId: siteId, cloudScheduledPostId: scheduledPostId, accountId: owner.id }]);
                return;
            }

            const stored = await app.inject({ method: 'GET', url: rowPath, headers });
            const evidence = JSON.stringify({ result, questions, refusals });
            const schedule = automation && await db.automation.findUniqueOrThrow({
                where: { id: automation.id }, include: { triggers: true },
            });
            if (heldAction) {
                expect.soft(questions, evidence).toEqual([heldAction]);
            }
            if (hasSchedule && operation !== 'failed edit') {
                expect.soft(loadedQueue?.map(row => row.id), evidence).toContain(scheduledPostId);
            }
            if (operation === 'approve cancel row') {
                expect.soft(result, evidence).toMatchObject({ matched: true, result: { ok: true, result: { cancelled: true } } });
                expect.soft(postWrites).toBe(1);
                expect.soft(stored.json()).toMatchObject({ revision: 3, value: { outcome: { status: 'cancelled' } } });
                expect.soft(schedule).toMatchObject({ enabled: false });
                expect(rereadQueue).toEqual([]);
            } else if (operation === 'decline cancel row' || operation === 'cancel row error' || operation === 'running') {
                if (operation === 'decline cancel row') {
                    expect.soft(postWrites).toBe(0);
                    expect.soft(schedule).toEqual(automation);
                }
                expect.soft(result, evidence).toMatchObject({ matched: true, result: { ok: false,
                    errorCode: operation === 'decline cancel row' ? declineCode
                        : operation === 'running' ? 'scheduled_post_active' : 'plugin_collection_conflict',
                    ...(operation === 'running' ? { error: 'Sending has already started. This post can’t be cancelled.' } : {}),
                } });
                if (operation !== 'decline cancel row') {
                    expect.soft(refusals.join(' ')).toContain(operation === 'running' ? 'scheduled_post_active' : 'plugin_collection_conflict');
                }
                expect.soft(stored.json()).toMatchObject({ revision: 2, value: { outcome: null } });
                expect.soft(schedule).toMatchObject({ enabled: true, triggers: [{ scheduledAt: new Date(scheduledAt) }] });
                expect(rereadQueue?.map(row => row.id)).toEqual([scheduledPostId]);
            } else if (operation === 'decline cancel schedule' || operation === 'cancel schedule error') {
                expect.soft(result, evidence).toMatchObject({ matched: true, result: { ok: true, result: { cancelled: true,
                    automationError: { code: operation === 'decline cancel schedule' ? declineCode : 'currentness_conflict' },
                } } });
                expect.soft(stored.json()).toMatchObject({ revision: 3, value: { outcome: { status: 'cancelled' } } });
                expect.soft(schedule).toMatchObject({ enabled: true, triggers: [{ scheduledAt: new Date(scheduledAt) }] });
                expect(rereadQueue).toEqual([]);
            } else if (operation === 'decline edit row' || operation === 'decline edit schedule' || operation === 'edit projection error') {
                const activated = operation === 'edit projection error';
                if (activated) expect.soft((await historyNotice())?.cursor ?? 0).toBeGreaterThan(beforeEdit?.cursor ?? 0);
                expect.soft(result, evidence).toMatchObject({ matched: true, result: activated
                    ? { ok: false, errorCode: 'plugin_collection_conflict' }
                    : { ok: false, errorCode: declineCode } });
                expect.soft(stored.json()).toMatchObject({ value: { parts, scheduledAt, outcome: null } });
                expect.soft(schedule).toMatchObject({ enabled: true, triggers: [{ scheduledAt: new Date(scheduledAt + (activated ? 60_000 : 0)) }] });
                expect(rereadQueue?.map(row => ({ parts: row.parts, scheduledAt: row.scheduledAt }))).toEqual([
                    { parts: [{ text: activated ? 'Edited' : 'Original' }], scheduledAt: scheduledAt + (activated ? 60_000 : 0) },
                ]);
            } else if (operation === 'decline remove') {
                expect(result, evidence).toMatchObject({ matched: true, result: { ok: false, errorCode: declineCode } });
                expect(stored.json()).toMatchObject({ revision: 1, value: { outcome: null, automationId: null } });
            } else if (operation === 'remove') {
                expect.soft(questions, JSON.stringify(result)).toEqual([]);
                expect(stored.statusCode, stored.body).toBe(404);
            } else if (operation === 'cancel' || operation === 'cancel group') {
                expect.soft(questions, JSON.stringify(result)).toEqual([]);
                expect(stored.json(), JSON.stringify({ result, refusals })).toMatchObject({ value: { outcome: { status: 'cancelled' } } });
                expect(await db.automation.findUnique({ where: { id: automation!.id }, select: { enabled: true } }))
                    .toEqual({ enabled: false });
                expect(rereadQueue).toEqual([]);
            } else if (operation === 'failed edit') {
                expect.soft(questions, JSON.stringify({ result, refusals })).toEqual([]);
                expect(stored.json()).toMatchObject({ value: { parts: [{ text: 'Edited' }], outcome: null, scheduledAt: scheduledAt + 60_000 } });
            } else {
                expect(questions.length, JSON.stringify(result)).toBeGreaterThan(0);
                if (operation === 'saved Ask') {
                    expect(questions).toContain(SOCIAL_SCHEDULED_POST_ACTION_V1.put);
                    expect.soft(await db.automation.findUnique({ where: { id: automation!.id }, select: { enabled: true } }))
                        .toEqual({ enabled: true });
                }
                expect(stored.json()).toMatchObject({ value: { outcome: null } });
            }
        } finally {
            harness.resetEnv();
            await app.close();
        }
    });
