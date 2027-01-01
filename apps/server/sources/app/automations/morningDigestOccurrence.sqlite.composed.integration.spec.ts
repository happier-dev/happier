import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { ActionIdSchema, ActionSessionAddressV1Schema, createActionExecutor, createWorkflowAccountRunActionOwner, getActionSpec } from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { prepareMorningDigestScheduleV1, readMorningDigestV1 } from '@happier-dev/protocol/workflows';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { registerSessionTurnMutationRoute } from '@/app/api/routes/session/registerSessionTurnMutationRoute';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { eventRouter, type ClientConnection, type UpdatePayload } from '@/app/events/eventRouter';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createWorkflowOriginContextInputPort } from '../../../../cli/src/agent/runtime/session/contextOnly/workflowOriginInput';
import { stampTurnFacts } from '../../../../cli/src/agent/runtime/session/turn/stampTurnFacts';
import { createUsageObservationPublisher } from '../../../../cli/src/usage/createUsageObservationPublisher';
import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    createSessionOwnerMetadataV1,
    projectSessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { UpdateSchema } from '../../../../cli/src/api/types';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createAutomationClaimClient } from '../../../../cli/src/daemon/automation/automationClaimClient';
import { executeClaimedRun } from '../../../../cli/src/daemon/automation/automationRunExecutor';
import { invalidateActiveAutomationRun } from '../../../../cli/src/daemon/automation/automationRunInvalidation';
import { resolveAutomationPollingConfig } from '../../../../cli/src/daemon/automation/automationScheduler';
import { createProductionWorkflowRunCoordinator } from '../../../../cli/src/daemon/workflows/production';
import { buildWorkflowActionContext } from '../../../../cli/src/daemon/workflows/workflowActionContext';
import { createWorkflowRunStorageClient } from '../../../../cli/src/daemon/workflows/workflowRunStorageClient';
import { signPluginInstallationPublisherHeader } from '../../../../cli/src/plugins/installations/publisherProof';
import { createCliAwarenessActionDeps } from '../../../../cli/src/session/actions/cliActionDeps/awareness';
import { createUnavailableActionTransportDeps } from '../../../../cli/src/testkit/actionTransportDeps';
import { installAxiosFastifyAdapter } from '../../../../cli/src/testkit/http/axiosAdapter';
import { createAutomation } from './automationCrudService';
import { admitAutomationRunTx } from './automationRunAdmissionService';
import { decodeAutomationRunCause } from './automationRunCauseCodec';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { cancelAutomationRun } from './automationRunService';
import appAuthoredBotSessionReport from './morningDigestBotSession.app-authored.fixture.json';

const origin = 'http://morning-digest-home.test';
let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'morning-digest-occurrence-', initAuth: true,
        env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: 'srv_bot_limit_fixture' } });
}, 120_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await harness?.close(); });

it.each([
    { title: 'reopens the first two-lead Morning brief and skips unreadable history for a later occurrence', scoped: false, lateDelivery: null },
    { title: 'pauses and resumes only the App-limited report in a shared Bot Session', scoped: true, lateDelivery: null },
    { title: 'finishes a one-time report on its first claim after delayed delivery of its queued event', scoped: false, lateDelivery: 'queued' },
    { title: 'stops a one-time report when Home cancels its first claim', scoped: false, lateDelivery: 'cancelled' },
] as const)('$title', async ({ scoped, lateDelivery }) => {
    const { id: accountId } = await db.account.create({ data: { ...(scoped ? { id: 'account-a' } : {}), publicKey: randomUUID(), encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const identity = { version: 1 as const, installationId: randomUUID(), createdAt: Date.now(),
        publicKey: encodeBase64(keys.secretKey.slice(32), 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') };
    const { id: machineId } = await db.machine.create({ data: { id: scoped ? 'm1' : randomUUID(), accountId, active: true, metadata: '{}',
        installationId: identity.installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
    const directory = scoped ? '/repo' : process.cwd();
    const metadata = { path: directory, host: 'worker', machineId };
    const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
    if (!ownerMetadata.ok) throw new Error(JSON.stringify(ownerMetadata));
    const sessionMetadata = scoped ? {
        metadataLayoutVersion: 1,
        metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
        ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata)),
    } : { metadata: JSON.stringify({ t: 'plain', v: metadata }) };
    const { id: sessionId } = await db.session.create({ data: { ...(scoped ? { id: 'bot-limit-session', active: true } : {}), accountId, tag: randomUUID(), encryptionMode: 'plain',
        ...sessionMetadata } });
    const { id: otherSessionId } = await db.session.create({ data: { ...(scoped ? { id: 'bot-limit-second-lead' } : {}), accountId, tag: randomUUID(), encryptionMode: 'plain',
        ...sessionMetadata } });
    const serverId = await getOrCreateServerIdentityId();
    const everyMs = scoped ? 3_600_000 : 30 * 60_000;
    vi.setSystemTime(scoped ? new Date('2026-12-15T12:00:00Z') : new Date(Date.now() - 3 * everyMs));
    const schedule = prepareMorningDigestScheduleV1({ project: { machineId, directory },
        leads: [{ serverId, sessionId }, { serverId, sessionId: otherSessionId }],
        trigger: { kind: 'schedule', enabled: true, schedule: lateDelivery
            ? { kind: 'once', scheduledAt: Date.now() + 60_000 }
            : { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } } });
    if (schedule.target?.kind !== 'inline') throw new Error('Expected the Morning brief starter');
    // Keep the App's saved limit and target, with an ordinary paid step in the Bot Session.
    const savedReport = appAuthoredBotSessionReport;
    const appDefinition = AutomationStoredWorkflowDefinitionV2Schema.parse({
        ...savedReport,
        inputs: {},
        inlineDefinition: {
            version: 1,
            inputs: [],
            blocks: [{
                id: 'paid-turn', kind: 'step', execution: { conversation: { kind: 'origin_session' } },
                document: { text: 'Summarize your current work.', references: [], attachments: [] },
                input: [], result: { kind: 'text' },
            }],
        },
    });
    const triggerId = AutomationTriggerIdSchema.parse(scoped ? Object.keys(appDefinition.spendingLimits ?? {})[0] : randomUUID());
    const siblingId = AutomationTriggerIdSchema.parse(randomUUID());
    const automation = await createAutomation({ accountId, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Morning digest', enabled: true, assignments: [{ machineId }],
        ...(scoped ? { scopeSessionId: sessionId } : {}),
        triggers: [{ triggerId, trigger: schedule.trigger }, ...(scoped ? [{
            triggerId: siblingId, trigger: { kind: 'schedule', enabled: true, schedule: {
                kind: 'cron', everyMs: null, scheduleExpr: '30 13,15 * * *', timezone: 'UTC',
            } },
        }] : [])],
        executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: scoped ? appDefinition : {
            inlineDefinition: schedule.target.definition, workspace: { directory }, executionTarget: { kind: 'session' },
            inputs: schedule.inputs,
        } } },
    }) });
    const where = { accountId, automationId: automation.id };
    expect(await db.automationRun.count({ where })).toBe(0);
    const { nextRunAt: dueAt } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { nextRunAt: true } });
    if (!dueAt) throw new Error('Expected the schedule to be due');
    vi.setSystemTime(dueAt);
    const updates: UpdatePayload[] = [];
    const daemon: ClientConnection = {
        connectionType: 'machine-scoped', userId: accountId, machineId,
        socket: { emit(event: string, payload: UpdatePayload) { if (event === 'update') updates.push(payload); } } as unknown as Socket,
    };
    const observeHome = async <T>(operation: () => Promise<T>): Promise<T> => {
        eventRouter.addConnection(accountId, daemon);
        try {
            return await operation();
        } finally {
            eventRouter.removeConnection(accountId, daemon);
        }
    };
    const runSchedule = () => runAutomationScheduleWorkerPass({ now: dueAt });
    await expect(lateDelivery ? observeHome(runSchedule) : runSchedule()).resolves.toMatchObject({ progressed: true, failed: false });
    const scheduledRuns = await db.automationRun.findMany({ where });
    expect(scheduledRuns).toHaveLength(1);
    const run = scheduledRuns[0]!;
    const cause = decodeAutomationRunCause(run);
    expect(cause).toMatchObject({ kind: 'trigger', triggerId, triggerKind: 'schedule',
        evidence: { scheduledFor: dueAt.getTime() } });

    const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const credentials = { token, encryption: null };
    await withAuthenticatedTestApp(app => {
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        registerSessionMessageRoutes(app);
        registerSessionListingRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerAccountUsageRoutes(app);
        registerSessionTurnMutationRoute(app);
    }, async app => {
        const restore = installAxiosFastifyAdapter({ app, origin });
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const createPublisherHeader = (request: Omit<Parameters<typeof signPluginInstallationPublisherHeader>[0], 'identity' | 'machineId'>) =>
                    signPluginInstallationPublisherHeader({ ...request, identity, machineId });
                const claimClient = createAutomationClaimClient({ token, createPublisherHeader });
                const storage = createWorkflowRunStorageClient({ token, serverHttpBaseUrl: origin, machineId, createPublisherHeader });
                const polling = resolveAutomationPollingConfig({});
                const claimRun = () => claimClient.claimRun({ machineId, leaseDurationMs: polling.leaseDurationMs, scope: 'workflow' });
                const claimed = await claimRun();
                if (claimed.run === null) throw new Error('Expected the scheduled Run to be claimed');
                if (scoped) expect(claimed.automation).toMatchObject({ scopeSessionId: sessionId });
                expect(claimed.run).toMatchObject({
                    id: run.id,
                    workflowAdmission: { createdAt: run.createdAt.getTime(),
                        ...(lateDelivery ? {} : { schedulePeriodMs: everyMs }) },
                });
                const encryption = { kind: 'available' as const, witness: claimed.accountCurrentness };
                const workflowContext = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' } as const;
                const readActionContract = async (id: string) =>
                    freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id))));
                const unexpected = async (): Promise<never> => { throw new Error("The Morning brief reads the step's exact Sessions, each checked by the Home for this Account"); };
                const actions = createActionExecutor({ ...createUnavailableActionTransportDeps(),
                    ...createCliAwarenessActionDeps({ credentials, token, serverId }, {
                        isSameActionHomeId: id => id === serverId,
                        resolveServerRequestHeaders: () => ({ authorization: `Bearer ${token}` }),
                        readServerFeaturesSnapshot: async () => undefined,
                    }),
                });
                const controller = new AbortController();
                const deliverHomeTransition = (state: 'queued' | 'cancelled') => {
                    const update = updates.find(({ body }) => body.t === 'automation-run-state-changed'
                        && body.runId === claimed.run.id && body.currentState === state);
                    expect(update?.body).toMatchObject({ previousState: state === 'queued' ? null : 'claimed' });
                    invalidateActiveAutomationRun({
                        update: UpdateSchema.parse(update), machineId,
                        active: { runId: claimed.run.id, attempt: claimed.run.attempt, controller },
                    });
                };
                const headers = { authorization: `Bearer ${token}` };
                const inputPort = createWorkflowOriginContextInputPort({
                    accountId, machineId, originSessionId: sessionId, storage,
                    resolveEncryption: async () => encryption,
                    readDispatchFact: async () => 'not_dispatched', onDispatchedInput: () => {},
                    onError: error => { throw error; },
                });
                const publisher = createUsageObservationPublisher({ token, apiServerUrl: origin, emitUsageEvent: () => null });
                let sessionFailure: unknown;
                let providerCost: { amount: number; exact: boolean } | undefined;
                const mutateTurn = async (targetSession: string, turnId: string, fields: Record<string, unknown>) => {
                    const response = await app.inject({ method: 'POST', url: `/v1/sessions/${targetSession}/turns/mutations`,
                        headers, payload: { v: 1, sessionId: targetSession, turnId,
                            mutationId: randomUUID(), observedAt: Date.now(), ...fields } });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ success: true, applied: true });
                };
                let delivered = false;
                const coordinate = createProductionWorkflowRunCoordinator({
                    token, accountId, machineId, storage, resolveAccountEncryption: async signal => {
                        if (lateDelivery && !delivered) {
                            delivered = true;
                            // Deliver the Home's original queued edge while the claimed executor is
                            // opening the Account. A real Stop for the same claim can arrive here too.
                            deliverHomeTransition('queued');
                            if (lateDelivery === 'cancelled') {
                                await expect(observeHome(() => cancelAutomationRun({ accountId, runId: run.id })))
                                    .resolves.toMatchObject({ state: 'cancelled' });
                                deliverHomeTransition('cancelled');
                            }
                            signal?.throwIfAborted();
                        }
                        return encryption;
                    },
                    isAcceptedAuthorizationCurrent: async () => true, resolveControllerContext: async () => workflowContext,
                    resolveMaterializationHost: async ({ workDepth }) => ({
                        effects: {
                            resolveTargetAvailability: async () => true,
                            readActionContract,
                            resolveSessionTarget: async value => {
                                const selected = ActionSessionAddressV1Schema.safeParse(value);
                                if (!selected.success || selected.data.serverId !== serverId) return null;
                                const session = await db.session.findFirst({ where: { accountId, id: selected.data.sessionId }, select: { id: true } });
                                return session ? { address: selected.data, machineId } : null;
                            },
                        },
                        admitLeaf: async () => ({ ok: true, stamped: { workDepth } }),
                    }),
                    workspaceScm: { realizeWorktree: unexpected, inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
                    prepareAcceptedWorkspaceTarget: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
                        machineId, directory: projectTarget.directory!, checkoutRootPath: projectTarget.directory!,
                    } } }),
                    execution: { credentials, serverId, serverIdentityId: serverId, machineAdmissionTransport: unexpected,
                        ...(scoped ? { sessionInput: {
                            enqueue: unexpected,
                            async observe(request) {
                                // Stand in for the live Session's provider execution. Origin input comes from Home.
                                try {
                                    const input = await inputPort.take(request.signal ?? controller.signal);
                                    if (input?.kind !== 'workflow_step') throw new Error('Expected the offered paid step');
                                    expect(input.localInputId).toBe(request.localId);
                                    expect(request.sessionId).toBe(sessionId);
                                    const turnId = randomUUID();
                                    await mutateTurn(request.sessionId, turnId, { action: 'begin', agentId: 'claude',
                                        ...stampTurnFacts({ sessionWorkDepth: 0, workflowInvocation: input.workflowInvocation,
                                            workflowWorkDepth: input.workDepth }) });
                                    input.acknowledgeAccepted();
                                    await request.onInputMaterialized?.(Date.now());
                                    if (providerCost) {
                                        const { amount, exact } = providerCost;
                                        await expect(publisher.publish({ sessionId: request.sessionId, machineId, turnId, externalKey: turnId,
                                            observation: { provider: 'claude', source: 'runtime', scope: 'turn_delta', key: turnId,
                                                modelId: 'claude-haiku-4-5', contextUsedTokens: null, contextWindowTokens: null,
                                                tokens: { input: 2, output: 1, total: 3, reasoning: null, cacheRead: 0, cacheWrite: 0 },
                                                cost: { reportedUsd: amount, estimatedUsd: null, currency: 'USD',
                                                    costSource: exact ? 'provider_reported' : 'provider_reported_api_equivalent' },
                                            },
                                        })).resolves.toEqual({ status: 'sent', transport: 'http' });
                                        await expect(db.usageEvent.findFirst({ where: { accountId, turnId },
                                            select: { workflowRunId: true, totalTokens: true } })).resolves.toEqual({
                                            workflowRunId: input.workflowInvocation.runId, totalTokens: 3,
                                        });
                                    }
                                    await mutateTurn(request.sessionId, turnId, { action: 'complete' });
                                    return { ok: true, sessionId: request.sessionId, localId: request.localId,
                                        result: { kind: 'final_text', text: 'Work summarized.' } };
                                } catch (error) { sessionFailure = error; throw error; }
                            },
                        } } : {}),
                        resolveExistingSessionConversation: scoped ? async ({ sessionId: selectedId }) => selectedId === sessionId
                            ? { sessionId: selectedId, machineId, directory } : null : unexpected,
                        detachedRun: { actionExecutor: { execute: unexpected }, buildActionContext: () => workflowContext },
                        action: { executor: actions, buildContext: async execution => ({
                            ...buildWorkflowActionContext(execution), serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
                        }), observeRun: unexpected },
                    },
                });
                const execute = async (claim: Parameters<typeof executeClaimedRun>[0]['claimed'],
                    outcome: Readonly<{ state: string; errorCode: string | null }> = { state: 'succeeded', errorCode: null }) => {
                    await executeClaimedRun({ machineId, claimClient, claimed: claim, heartbeatMs: 5_000, leaseDurationMs: 30_000,
                        resolveAutomationAccountEncryption: async () => encryption, coordinateWorkflowRun: coordinate });
                    if (sessionFailure) throw sessionFailure;
                    const settled = await db.automationRun.findUniqueOrThrow({ where: { id: claim.run.id },
                        select: { state: true, errorCode: true } });
                    const details = settled.errorCode && settled.errorCode !== outcome.errorCode
                        ? await db.workflowRunInvocation.findMany({ where: { runId: claim.run.id, lifecycle: { in: ['failed', 'needs_attention'] } },
                            select: { contentEnvelope: true } })
                        : [];
                    expect(settled, JSON.stringify(details)).toEqual(outcome);
                };
                if (lateDelivery) {
                    const stopped = lateDelivery === 'cancelled';
                    expect(claimed.run.attempt).toBe(1);
                    const result = await executeClaimedRun({ machineId, claimClient, claimed, ...polling,
                        signal: controller.signal, resolveAutomationAccountEncryption: async () => encryption,
                        coordinateWorkflowRun: coordinate });
                    expect(delivered).toBe(true);
                    expect.soft(controller.signal.aborted).toBe(stopped);
                    expect.soft(result.custodySettled).toBe(!stopped);
                    await expect.soft(db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                        select: { state: true, attempt: true } })).resolves.toEqual({
                        state: stopped ? 'cancelled' : 'succeeded', attempt: 1,
                    });
                    const afterFirstLease = new Date(claimed.run.leaseExpiresAt + 1);
                    vi.setSystemTime(afterFirstLease);
                    await runAutomationScheduleWorkerPass({ now: afterFirstLease });
                    await expect(claimRun()).resolves.toMatchObject({ run: null });
                    expect(await db.automationRun.count({ where })).toBe(1);
                    return;
                }
                if (scoped) providerCost = { amount: 9, exact: false };
                await execute(claimed);

                if (scoped) {
                    const url = `/v3/automations/${automation.id}`;
                    const readBilledUsage = async (selected: string) => {
                        const response = await app.inject({ method: 'GET', headers,
                            url: `${url}/triggers/${selected}/spending-usage?basis=money_billed&timeZoneOffsetMinutes=120` });
                        expect(response.statusCode, response.body).toBe(200);
                        return response.json();
                    };
                    await expect(readBilledUsage(triggerId)).resolves.toEqual({ amount: null, bound: 'unknown' });
                    const scheduleAndClaim = async (selected: string) => {
                        const { nextRunAt } = await db.automationTrigger.findUniqueOrThrow({ where: { id: selected } });
                        if (!nextRunAt) throw new Error('Expected the next schedule');
                        vi.setSystemTime(nextRunAt);
                        expect(await runAutomationScheduleWorkerPass({ now: nextRunAt })).toMatchObject({ progressed: true, failed: false });
                        const next = await claimClient.claimRun({ machineId, leaseDurationMs: 30_000, scope: 'workflow' });
                        if (next.run === null) throw new Error('Expected a scheduled claim');
                        expect(next.automation).toMatchObject({ scopeSessionId: sessionId });
                        expect(next.run.cause).toMatchObject({ kind: 'trigger', triggerKind: 'schedule', triggerId: selected });
                        return next;
                    };
                    const sibling = await scheduleAndClaim(siblingId);
                    providerCost = { amount: 11, exact: true };
                    await execute(sibling);
                    const selected = await scheduleAndClaim(triggerId);
                    providerCost = { amount: 7, exact: true };
                    await execute(selected);
                    providerCost = undefined;

                    const limitReached = { state: 'skipped', errorCode: 'work_spending_limit_reached' };
                    await execute(await scheduleAndClaim(triggerId), limitReached);
                    const monthEnd = Date.parse('2026-12-31T22:00:00Z');
                    const paused = await app.inject({ method: 'GET', url, headers });
                    expect(paused.statusCode, paused.body).toBe(200);
                    const triggers = AutomationDefinitionDetailSchema.parse(paused.json()).triggers;
                    const pausedTrigger = triggers.find(trigger => trigger.id === triggerId)!;
                    expect(pausedTrigger).toMatchObject({ pausedUntil: monthEnd, pauseSource: 'spending_limit', nextRunAt: monthEnd });
                    expect(triggers.find(trigger => trigger.id === siblingId)).not.toHaveProperty('pausedUntil');
                    await execute(await scheduleAndClaim(siblingId));

                    await expect(readBilledUsage(triggerId)).resolves.toEqual({ amount: { units: '7', scale: 0 }, bound: 'at_least' });
                    await expect(readBilledUsage(siblingId)).resolves.toEqual({ amount: { units: '11', scale: 0 }, bound: 'at_least' });

                    const beforeResume = AutomationDefinitionDetailSchema.parse((await app.inject({ method: 'GET', url, headers })).json()).triggers;
                    const resumed = await app.inject({ method: 'PATCH', url: `${url}/triggers`, headers,
                        payload: { triggerId, expectedRevision: pausedTrigger.revision, pausedUntil: null } });
                    expect(resumed.statusCode, resumed.body).toBe(200);
                    const resumedTrigger = AutomationDefinitionDetailSchema.parse(resumed.json()).triggers.find(trigger => trigger.id === triggerId);
                    if (resumedTrigger?.kind !== 'schedule' || resumedTrigger.nextRunAt == null) throw new Error('Expected a resumed schedule');
                    expect(resumedTrigger).not.toHaveProperty('pausedUntil');
                    expect(AutomationDefinitionDetailSchema.parse(resumed.json()).triggers.find(trigger => trigger.id === siblingId)?.revision)
                        .toBe(beforeResume.find(trigger => trigger.id === siblingId)?.revision);
                    expect(resumedTrigger.nextRunAt).toBeLessThan(monthEnd);
                    await execute(await scheduleAndClaim(triggerId), limitReached);

                    const latest = await app.inject({ method: 'GET', url, headers });
                    expect(latest.statusCode, latest.body).toBe(200);
                    const beforeEdit = AutomationDefinitionDetailSchema.parse(latest.json());
                    const savedLimit = appDefinition.spendingLimits?.[triggerId];
                    if (!savedLimit) throw new Error('Expected the App-authored limit');
                    const edited = await app.inject({ method: 'PUT', url, headers, payload: {
                        expectedTemplateVersion: beforeEdit.templateVersion, name: beforeEdit.name,
                        description: beforeEdit.description, enabled: beforeEdit.enabled,
                        executionRecipe: { v: 2, templateVersion: beforeEdit.templateVersion + 1, triggerEvidence: null,
                            workflow: { t: 'plain', v: { ...appDefinition,
                                spendingLimits: { [triggerId]: { ...savedLimit, amount: '8' } } } } },
                        assignments: beforeEdit.assignments.map(({ machineId, enabled, priority }) => ({ machineId, enabled, priority })),
                        triggers: beforeEdit.triggers.map(item => ({ kind: 'existing', triggerId: item.id, expectedRevision: item.revision,
                            ...(item.id === triggerId ? { clearSpendingLimitPause: true } : {}) })),
                        removedTriggers: [],
                    } });
                    expect(edited.statusCode, edited.body).toBe(200);
                    const editedTrigger = AutomationDefinitionDetailSchema.parse(edited.json()).triggers.find(trigger => trigger.id === triggerId);
                    expect(editedTrigger).toBeDefined();
                    expect(editedTrigger).not.toHaveProperty('pausedUntil');
                    await execute(await scheduleAndClaim(triggerId));
                    return;
                }

                // Replay the scheduler's retained occurrence through the same admission owner after execution.
                const replay = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: automation.id, now: dueAt, cause }));
                expect(replay).toMatchObject({ kind: 'rejoined', run: { id: run.id } });
                expect(await db.automationRun.count({ where })).toBe(1);

                const reader = createWorkflowAccountRunActionOwner({ storage, resolveAccountId: async () => accountId,
                    definitions: { get: unexpected }, resolveEncryption: async () => encryption, normalizeAbsolutePath: path => path,
                    randomBytes, prepareWorkspace: unexpected, resolveMaterializationContext: unexpected,
                });
                const context = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default' } as const;
                const openBrief = async (runId: string) => {
                    const opened = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(await reader.execute({
                        actionId: 'workflow.run.get', input: { runId }, context,
                    }));
                    expect(opened.run).toMatchObject({ id: runId, state: 'succeeded' });
                    const history = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await reader.execute({
                        actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context,
                    }));
                    return { createdAt: Date.parse(opened.run.createdAt), brief: readMorningDigestV1(opened, history.invocationDetails ?? []) };
                };
                const first = await openBrief(run.id);
                expect(first.brief).toMatchObject({
                    runId: run.id, since: first.createdAt - everyMs,
                    leads: [
                        { source: { sessionId }, state: { sessionId } },
                        { source: { sessionId: otherSessionId }, state: { sessionId: otherSessionId } },
                    ],
                });

                const executeNextOccurrence = async () => {
                    const { nextRunAt } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { nextRunAt: true } });
                    if (!nextRunAt) throw new Error('Expected another occurrence');
                    const later = new Date(nextRunAt.getTime() + 10_000);
                    vi.setSystemTime(later);
                    await expect(runAutomationScheduleWorkerPass({ now: later })).resolves.toMatchObject({ progressed: true, failed: false });
                    const next = await claimClient.claimRun({ machineId, leaseDurationMs: 30_000, scope: 'workflow' });
                    if (next.run === null) throw new Error('Expected the next scheduled Run to be claimed');
                    await execute(next);
                    return next.run.id;
                };
                const secondRunId = await executeNextOccurrence();
                expect(await db.automationRun.count({ where })).toBe(2);
                const second = await openBrief(secondRunId);
                expect(second.createdAt - everyMs).not.toBe(first.createdAt);
                expect(second.brief?.since).toBe(first.createdAt);
                expect(await openBrief(run.id)).toEqual(first);

                // Keep the completed occurrence in membership history while its accepted content is unavailable.
                await db.automationRun.update({ where: { id: secondRunId }, data: { workflowAcceptedSnapshotEnvelope: null } });
                await expect(openBrief(secondRunId)).rejects.toMatchObject({ code: 'content_unavailable' });

                const third = await openBrief(await executeNextOccurrence());
                expect(await db.automationRun.count({ where })).toBe(3);
                expect(third.brief?.since).toBe(first.createdAt);
            });
        } finally {
            restore();
        }
    }, { authentication: 'real' });
});
