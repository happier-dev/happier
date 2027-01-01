import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { ActionIdSchema, ActionSessionAddressV1Schema, createActionExecutor, createWorkflowAccountRunActionOwner, getActionSpec } from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { prepareMorningDigestScheduleV1, readMorningDigestV1 } from '@happier-dev/protocol/workflows';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { recordWorkflowPaidWorkUsageInTx } from '@/app/usage/usageWriteService';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { eventRouter, type ClientConnection, type UpdatePayload } from '@/app/events/eventRouter';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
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

const origin = 'http://morning-digest-home.test';
let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'morning-digest-occurrence-', initAuth: true,
        env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await harness?.close(); });

it.each([
    { title: 'reopens the first two-lead Morning brief and skips unreadable history for a later occurrence', scoped: false, lateDelivery: null },
    { title: 'pauses only the spending-limited report scheduled inside a Session', scoped: true, lateDelivery: null },
    { title: 'finishes a one-time report on its first claim after delayed delivery of its queued event', scoped: false, lateDelivery: 'queued' },
    { title: 'stops a one-time report when Home cancels its first claim', scoped: false, lateDelivery: 'cancelled' },
] as const)('$title', async ({ scoped, lateDelivery }) => {
    const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const identity = { version: 1 as const, installationId: randomUUID(), createdAt: Date.now(),
        publicKey: encodeBase64(keys.secretKey.slice(32), 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') };
    const { id: machineId } = await db.machine.create({ data: { id: randomUUID(), accountId, active: true, metadata: '{}',
        installationId: identity.installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
    const directory = process.cwd();
    const { id: sessionId } = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain',
        metadata: JSON.stringify({ t: 'plain', v: { path: directory, host: 'worker', machineId } }) } });
    const { id: otherSessionId } = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain',
        metadata: JSON.stringify({ t: 'plain', v: { path: directory, host: 'worker', machineId } }) } });
    const serverId = await getOrCreateServerIdentityId();
    const everyMs = 30 * 60_000;
    vi.setSystemTime(scoped ? new Date('2026-12-15T12:00:00Z') : new Date(Date.now() - 3 * everyMs));
    const schedule = prepareMorningDigestScheduleV1({ project: { machineId, directory },
        leads: [{ serverId, sessionId }, { serverId, sessionId: otherSessionId }],
        trigger: { kind: 'schedule', enabled: true, schedule: lateDelivery
            ? { kind: 'once', scheduledAt: Date.now() + 60_000 }
            : { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } } });
    if (schedule.target?.kind !== 'inline') throw new Error('Expected the Morning brief starter');
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const siblingId = AutomationTriggerIdSchema.parse(randomUUID());
    const automation = await createAutomation({ accountId, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Morning digest', enabled: true, assignments: [{ machineId }],
        ...(scoped ? { scopeSessionId: sessionId } : {}),
        triggers: [{ triggerId, trigger: schedule.trigger }, ...(scoped ? [{
            triggerId: siblingId, trigger: { kind: 'schedule', enabled: true, schedule: {
                kind: 'interval', everyMs: 3 * everyMs, scheduleExpr: null, timezone: null,
            } },
        }] : [])],
        executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: {
            inlineDefinition: schedule.target.definition, workspace: { directory }, executionTarget: { kind: 'session' },
            inputs: schedule.inputs,
            ...(scoped ? { spendingLimits: { [triggerId]: { basis: 'money_billed', unit: 'cost_usd', amount: '1',
                response: 'pause', period: { kind: 'month', timeZoneOffsetMinutes: 0 } } } } : {}),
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
        registerSessionListingRoutes(app);
        registerAccountEncryptionRoutes(app);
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
                    await expect(db.automationRun.findUniqueOrThrow({ where: { id: claim.run.id },
                        select: { state: true, errorCode: true } })).resolves.toEqual(outcome);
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
                await execute(claimed);

                if (scoped) {
                    expect(await inTx(tx => recordWorkflowPaidWorkUsageInTx(tx, {
                        accountId, workflowRunId: claimed.run.id, sessionId, machineId,
                        observation: { id: randomUUID(), observedAt: dueAt.getTime(), reportedCostUsd: 2 },
                    }))).toMatchObject({ ok: true });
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
                    await execute(await scheduleAndClaim(triggerId), { state: 'skipped', errorCode: 'work_spending_limit_reached' });
                    await expect(db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } }))
                        .resolves.toMatchObject({ nextRunAt: new Date('2027-01-01T00:00:00Z') });
                    await execute(await scheduleAndClaim(siblingId));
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
