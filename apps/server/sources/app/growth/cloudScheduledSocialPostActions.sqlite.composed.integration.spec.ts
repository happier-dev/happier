import { randomUUID } from 'node:crypto';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';

import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { computeExternalActionRequestEnvelopeDigestV1, HAPPIER_CLOUD_PLANS_CONFIG_V1, WorkflowDefinitionV1Schema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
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
import { scheduledPosts } from '../../../../../packages/plugins/social/src/postRecords';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createHostedGrowthStore } from './growthStore';
import { registerCloudScheduledSocialPostRoutes } from './cloudScheduledSocialPostRoutes';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import { SOCIAL_SCHEDULED_POST_BODY_PATH_V1 } from '@happier-dev/protocol/growth/socialScheduledPostActionsV1';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-social-action-', initAuth: true, initEncrypt: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it.each(['publish', 'cancel', 'remove', 'failed edit', 'saved Ask', 'foreign page', 'agent', 'mcp', 'background'] as const)(
    'takes the Cloud Social %s through the Actions and Home routes', async operation => {
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) });
        const owner = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain', plan: 'pro', planSource: 'manual' } });
        const siteId = randomUUID();
        const scheduledPostId = randomUUID();
        const scheduledAt = Date.now() + 60_000;
        await createHostedGrowthStore(owner.id).createPlacement(siteId, { kind: 'cloud' });
        const workflowContext = { display: { name: 'Cloud Social post', description: null }, workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
            inlineDefinition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'action', id: 'notice',
                actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Social post' } } }] }) };
        const hasSchedule = operation === 'publish' || operation === 'cancel' || operation === 'saved Ask' || operation === 'failed edit';
        const automation = hasSchedule ? await db.automation.create({ data: {
            accountId: owner.id, name: 'Automation', enabled: true, templateVersion: 1,
            templateCiphertext: JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
                v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: workflowContext },
            })),
            cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(scheduledAt), nextRunAt: new Date(scheduledAt) } },
        } }) : null;
        const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        enableErrorHandlers(app);
        registerCloudScheduledSocialPostRoutes(app);
        registerAutomationV3Routes(app);
        registerAccountEncryptionRoutes(app);
        const runRequests: { path: string; ceiling: unknown; idempotencyKey: unknown }[] = [];
        app.addHook('onRequest', async request => {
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
            const connectedAccount = { service: { pluginId: social.manifest.id, localId: 'x' }, accountId: 'sender' };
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
                if (operation === 'failed edit') {
                    const stored = await createHostedGrowthStore(owner.id).readScheduledSocialPost(scheduledPostId);
                    if (!stored) throw new Error('Expected the Cloud post');
                    await createHostedGrowthStore(owner.id).putScheduledSocialPost(
                        { ...stored.value, outcome: { status: 'failed', code: 'media_file_missing' } }, stored.revision);
                }
            }

            const settings = normalizeActionsSettingsV1({
                v: 1,
                actions: operation === 'saved Ask'
                    ? { [SOCIAL_SCHEDULED_POST_ACTION_V1.put]: { approvalRequiredSurfaces: ['plugin'] } } : {},
                ...(operation === 'publish' ? { approvalWaivedSurfaces: { [WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID]: ['plugin'] } } : {}),
            });
            const questions: string[] = [];
            const unexpected = async (): Promise<never> => { throw new Error('Unexpected Workflow operation'); };
            const definitions = createWorkflowDefinitionActions({
                artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected },
                encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unexpected,
            });
            const credentials = { token, encryption: null };
            const triggers = createCliWorkflowTriggerActions({ credentials, serverHttpBaseUrl, resolveWorkflow: unexpected });
            const executor = createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                actionAutomations: createEmptyActionAutomationPort(owner.id),
                readActionsSettings: () => settings,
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
                    questions.push(request.actionId);
                    return { artifactId: randomUUID() };
                },
            });
            const owners = createProductionPluginInvocationServiceOwners({
                actionExecutor: executor, invokeContributedAction: unexpected,
            });
            const localPosts = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id }).collection;
            const localId = operation === 'publish' ? SOCIAL_ACTIONS.publish
                : operation === 'failed edit' ? SOCIAL_ACTIONS.scheduledUpdate : SOCIAL_ACTIONS.scheduledCancel;
            const declaration = social.manifest.contributes.actions.find(action => action.id === localId);
            if (!declaration) throw new Error('Expected the Social Action declaration');
            const input = { scheduledPostId, ...(operation === 'publish' ? { parts }
                : operation === 'failed edit' ? { parts: [{ text: 'Edited' }], scheduledAt: scheduledAt + 60_000 } : {}) };
            const occurrenceId = createPluginRuntimeOccurrenceId(social.manifest.id);
            const runtime = createExternalActionRuntime('global', social.manifest.id, undefined, undefined, undefined,
                undefined, owners, 'writesRemote', undefined, {
                    localId, occurrenceId, surfaces: ['ui', 'agent', 'mcp', 'plugin'],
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
                        if (operation === 'publish') return social.actions[SOCIAL_ACTIONS.publish].run(social.actions[SOCIAL_ACTIONS.publish].inputSchema.parse(actionInput), fixtureContext);
                        if (operation === 'failed edit') return social.actions[SOCIAL_ACTIONS.scheduledUpdate].run(social.actions[SOCIAL_ACTIONS.scheduledUpdate].inputSchema.parse(actionInput), fixtureContext);
                        return social.actions[SOCIAL_ACTIONS.scheduledCancel].run(social.actions[SOCIAL_ACTIONS.scheduledCancel].inputSchema.parse(actionInput), fixtureContext);
                    },
                });
            onTestFinished(() => runtime.dispose());
            const installation = tweetnacl.sign.keyPair();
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
            const isCurrent = async () => true;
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
            const result = await executeContributedAction({
                runtimeRegistry: runtime, actionId: `${social.manifest.id}/${localId}`, input,
                actionsSettings: settings, context: { surface, invocationSurface: surface },
                approvalContext: {
                    surface: surface === 'ui' ? 'plugin' : surface, authority: 'account_automation',
                    runtimeAccountId: owner.id, serverId: 'home', serverIdentityId: 'home',
                    actionRequestId: envelope.requestId, externalActionTarget: envelope.target,
                    externalActionExecutionAuthorization: authorization,
                    signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1, authorization }) =>
                        signExternalActionApprovalInputV1({ actionId, input, target, requesterConfirmation, sessionTargetsV1,
                            authorizationToken: authorization.token, privateKey: installation.secretKey }),
                    ...(surface === 'ui' ? { mountedHostedUiAction: true, actionCaller: {
                        kind: 'plugin', pluginId: operation === 'foreign page' ? 'example.other-plugin' : social.manifest.id,
                        occurrenceId, contributionLocalId: 'posts', originSurface: 'ui',
                    } } : {}),
                },
                requestCurrentIntent: async request => {
                    questions.push(request.actionId);
                    return { status: 'approved', fingerprint: request.fingerprint };
                },
            });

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
            if (operation === 'remove') {
                expect.soft(questions, JSON.stringify(result)).toEqual([]);
                expect(stored.statusCode, stored.body).toBe(404);
            } else if (operation === 'cancel') {
                expect.soft(questions, JSON.stringify(result)).toEqual([]);
                expect(stored.json(), JSON.stringify({ result, refusals })).toMatchObject({ value: { outcome: { status: 'cancelled' } } });
                expect(await db.automation.findUnique({ where: { id: automation!.id }, select: { enabled: true } }))
                    .toEqual({ enabled: false });
            } else if (operation === 'failed edit') {
                expect.soft(questions, JSON.stringify({ result, refusals })).toEqual([]);
                expect(stored.json()).toMatchObject({ value: { parts: [{ text: 'Edited' }], outcome: null, scheduledAt: scheduledAt + 60_000 } });
            } else {
                expect(questions.length, JSON.stringify(result)).toBeGreaterThan(0);
                if (operation === 'saved Ask') expect(questions).toContain(SOCIAL_SCHEDULED_POST_ACTION_V1.put);
                expect(stored.json()).toMatchObject({ value: { outcome: null } });
            }
        } finally {
            harness.resetEnv();
            await app.close();
        }
    });
