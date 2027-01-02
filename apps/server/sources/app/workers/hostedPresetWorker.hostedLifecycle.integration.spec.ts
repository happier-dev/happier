import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { failAutomationRunWithoutContentInTx } from '@/app/automations/automationRunSucceeded';
import { admitHostedPresetSandbox, issueHostedPresetControllerJobCapabilityInTx } from '@/app/machines/managed/hostedPresetController';
import { randomBytes, randomUUID } from 'node:crypto';
import { WORKFLOW_RUN_MACHINE_HOURS_USED_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import type { ExpoPushMessage } from 'expo-server-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { Prisma } from '@prisma/client';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { AutomationRunAdmissionCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1, MANAGED_RETENTION_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import {
    HOSTED_SANDBOX_DELETE_AFTER_MS,
} from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { observeSqliteRequests, pauseSqliteRequest, selectsField } from '@/testkit/observeSqliteRequests';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { toAutomationRunV3DetailApiDto } from '@/app/automations/automationApiProjection';
import { decodeBase64 } from 'privacy-kit';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { getAutomationRun } from '@/app/automations/automationCrudService';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { admitManagedAcquire } from '@/app/machines/managed/managedAcquire';
import { cancelWorkflowRunTx, getWorkflowRun, resolveAutomationWorkflowAcceptedSnapshot, transitionWorkflowRun } from '@/app/workflows/workflowRunService';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema, MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { readManagedAdmissionState } from '@/app/machines/managed/managedMachineProjection';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { findAndClaimStoppedHostedPresetMachineInTx } from '@/app/machines/managed/hostedPresetController';
import { projectManagedMachine } from '@/app/machines/managed/managedMachineProjection';
import { admitManagedControl } from '@/app/machines/managed/managedMutations';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import { readAccountPlanEntitlementInTx, readAccountPlanLapseStateInTx } from '@/app/plans/accountPlanEntitlement';
import { reopenHomeComputerInTx } from '@/app/sandboxes/homeComputeProviders';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { enqueuePendingMessage } from '@/app/session/pending/pendingMessageService';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { setHomeSettings } from '@/app/home/settings/homeSettings';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createE2bWeb, homeGuestCliEnv } from './hostedE2bWeb.testkit';
import { createBoatWeb } from './hostedBoatWeb.testkit';
import { startHostedPresetWorker } from './hostedPresetWorker';

const sendPush = vi.hoisted(() => vi.fn(async (messages: ExpoPushMessage[]) => messages.map(() => ({ status: 'ok' }))));
vi.mock('expo-server-sdk', () => ({ Expo: class {
    static isExpoPushToken() { return true; }
    chunkPushNotifications(messages: ExpoPushMessage[]) { return [messages]; }
    async sendPushNotificationsAsync(messages: ExpoPushMessage[]) { return await sendPush(messages); }
} }));
const sentPushes = () => sendPush.mock.calls.flatMap(([messages]) => messages);

const homeId = `srv_${'d'.repeat(32)}`;
const homeProvider = { id: 'main', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, state: 'active' };
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;
let sweepStatements: string[] | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-preset-lifecycle-',
        onSqliteStatementAttempt: sql => sweepStatements?.push(sql),
        initAuth: true,
        initEncrypt: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: homeId,
            ...homeGuestCliEnv(),
            HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
            HAPPIER_COMPUTE_PROVIDERS: JSON.stringify([homeProvider]),
            HAPPIER_COMPUTE_PROVIDER_KEYS: JSON.stringify({ main: 'key' }),
            // Every hour in these tests is a recorded one.
            HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }),
        },
    });
}, 120_000);

afterEach(async () => {
    try {
        await harness?.close();
    } finally {
        sendPush.mockClear();
        restoreEnv(initialEnv);
    }
});

async function createHomePreset(input: Readonly<{
    accountId: string;
    presetId: string;
    effect?: 'stop' | 'delete';
    idleAfterMs?: number;
    withoutCloudRuns?: true;
}>) {
    const app = createAuthenticatedTestApp();
    machinesRoutes(app);
    await app.ready();
    try {
        const saved = await app.inject({
            method: 'POST',
            url: '/v1/machines/presets/create',
            headers: { 'x-test-user-id': input.accountId },
            payload: {
                homeId,
                id: input.presetId,
                owner: { kind: 'account', accountId: input.accountId },
                contentEncryptionMode: 'plain',
                retention: { kind: 'unused', afterMs: input.idleAfterMs ?? 60_000, effect: input.effect ?? 'stop' },
                wakeOnAcceptedMessage: true,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'Cloud computer',
                        ...(input.withoutCloudRuns ? {} : { funding: { kind: 'home', size: 'small' } }),
                    },
                },
                recipients: [],
            },
        });
        expect(saved.statusCode, saved.body).toBe(200);
    } finally {
        await app.close();
    }
}

async function admitRunForPreset(accountId: string, presetId: string, invocation: 'manual' | 'schedule' = 'manual', definition?: WorkflowDefinitionV1) {
    return admitLifecycleRun({ accountId, presetId, invocation, definition });
}

async function admitLifecycleRun({
    accountId, presetId, machineId, scopeSessionId, invocation, definition,
}: Readonly<{
    accountId: string;
    presetId?: string;
    machineId?: string;
    scopeSessionId?: string;
    invocation: 'manual' | 'schedule';
    definition?: WorkflowDefinitionV1;
}>) {
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        ...(scopeSessionId ? { reportOnly: true } : {}),
        workflow: {
            t: 'plain',
            v: {
                ...(scopeSessionId ? { scopeSessionId, reportOnly: true, onComplete: { kind: 'originating_session' } } : {}),
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' },
                inlineDefinition: definition ?? {
                    version: 1,
                    blocks: [{
                        kind: 'action',
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal', value: 'Run' } },
                    }],
                },
            },
        },
        ...(presetId ? { presetTarget: { homeId, presetId } } : {}),
    });
    if (recipe.kind !== 'available') throw new Error('Recipe serialization failed');
    const automation = await db.automation.create({
        data: {
            accountId,
            name: 'Credits Lifecycle Run',
            enabled: true,
            templateVersion: 1,
            templateCiphertext: recipe.serialized,
            ...(scopeSessionId ? { scopeSessionId } : {}),
            ...(machineId ? { assignments: { create: { machineId, enabled: true, priority: 0 } } } : {}),
        },
    });
    const now = new Date();
    const scheduledFor = now.getTime();
    const trigger = invocation === 'schedule' ? await db.automationTrigger.create({ data: {
        automationId: automation.id, kind: 'schedule', revision: 1, scheduleKind: 'interval', everyMs: 60_000,
    } }) : null;
    const cause = AutomationRunAdmissionCauseSchema.parse(trigger ? {
        kind: 'trigger', triggerKind: 'schedule', triggerId: trigger.id, triggerRevision: trigger.revision,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id, evidence: { v: 1, kind: 'schedule', scheduledFor } }),
        occurredAt: scheduledFor, evidence: { scheduledFor },
    } : { kind: 'manual', invokedAt: scheduledFor });
    const admitted = await inTx(tx => admitAutomationRunTx({
        tx,
        accountId,
        automationId: automation.id,
        cause,
        ...(trigger ? { schedule: { scheduleKind: 'interval', everyMs: trigger.everyMs, scheduleExpr: trigger.scheduleExpr } } : {}),
        ...(invocation === 'manual' ? { manualIdempotencyKey: randomUUID() } : {}),
        triggerEvidenceEnvelope: null,
        now,
    }));
    expect(admitted.kind).toBe('admitted');
    if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');
    return { automation, run: admitted.run };
}

describe('hostedPresetWorker Decision 1D funded Cloud sandbox lifecycle', () => {
    it.each([
        'before the renewal starts it', 'while the renewal starts it', 'while the renewal starts it, and its own wake is refused',
    ] as const)('keeps power and hold together when a Run claims a stopped computer %s', async claimed => {
        process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([{
            ...homeProvider, provider: { pluginId: 'happier.machine.boat', localId: 'boat' },
        }]);
        process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify({ main: 'key-of-main' });
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `race:${account.id}`, accountId: account.id, kind: 'purchased', credits: 10_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const { run: initial } = await admitRunForPreset(account.id, presetId);
        let ahead = 0;
        const now = () => Date.now() + ahead;
        const web = createBoatWeb(homeId, now);
        const lease = (id: string) => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: id } });
        const row = () => db.managedMachine.findFirstOrThrow({ where: { presetId } });
        const setup = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, now: () => new Date(now()) });
        try {
            await setup.settled();
            const managed = await row();
            expect(await lease(managed.id)).toMatchObject({ status: 'running' });
            await db.automationRun.update({ where: { id: initial.id }, data: {
                state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date(),
            } });
            await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                action: MANAGED_POWER_SET_ACTION_ID_V1, requestId: randomUUID(),
                input: { homeId, managedId: managed.id, expectedRevision: managed.intentRevision, intent: 'stop', when: 'now' },
            } });
            await setup.settled();
            expect(await lease(managed.id)).toMatchObject({ status: 'hibernated' });
        } finally { await setup.stop(); }
        const managed = await row();
        ahead = 11 * 24 * 60 * 60_000;
        const { run: waiting } = await admitRunForPreset(account.id, presetId);
        const renewalFirst = claimed !== 'before the renewal starts it';
        const page = pauseSqliteRequest(request => request.model === 'HostedSandboxLease' && request.action === 'findMany'
            && selectsField(request, 'hibernatedAt'), 'after');
        const renewalStart = Promise.withResolvers<void>();
        const answerRenewal = Promise.withResolvers<void>();
        let resumes = 0;
        const reservation = Promise.withResolvers<void>();
        const resumeJob = Promise.withResolvers<void>();
        const transaction = db.$transaction;
        let jobTransactions = 0;
        db.$transaction = (async (...args: Parameters<typeof transaction>) => {
            // Hold the Run before it opens the real reservation transaction, so the sweep still sees the stopped lease.
            if (new Error().stack?.includes('processJob') && ++jobTransactions === 2) {
                reservation.resolve();
                await resumeJob.promise;
            }
            return await transaction(...args);
        }) as typeof transaction;
        const callsBefore = web.calls.length;
        const worker = startHostedPresetWorker({ redisEnabled: false, now: () => new Date(now()), onError: vi.fn(), fetch: async (url, init) => {
            if (String(url).endsWith('/resume')) {
                resumes++;
                if (renewalFirst && resumes === 1) {
                    renewalStart.resolve();
                    await answerRenewal.promise;
                } else if (claimed.endsWith('refused')) return Response.json({ ok: false, code: 'unauthorized' }, { status: 401 });
            }
            return await web.request(url, init);
        } });
        try {
            await Promise.all([page.reached, reservation.promise]);
            expect(await lease(managed.id)).toMatchObject({ status: 'hibernated' });
            if (renewalFirst) {
                page.release();
                await renewalStart.promise;
                resumeJob.resolve();
                await vi.waitFor(async () => {
                    expect(await row()).toMatchObject({ admittedActionRequestId: waiting.id, desired: 'start' });
                }, { timeout: 15_000 });
                answerRenewal.resolve();
                await worker.settled();
                const states = () => [...web.sandboxes.values()].map(({ state }) => state);
                if (claimed.endsWith('refused')) {
                    expect(states()).toEqual(['archived']);
                    expect(await lease(managed.id)).toMatchObject({ status: 'hibernated' });
                    return;
                }
                expect(states()).toEqual(['ready']);
                expect(await lease(managed.id)).toMatchObject({ status: 'running' });
                expect(web.calls.slice(callsBefore).flatMap(call => /(resume|stop)$/.exec(call)?.[1] ?? [])).toEqual(['resume', 'stop', 'resume']);
                return;
            }
            resumeJob.resolve();
            await vi.waitFor(async () => {
                expect(await row()).toMatchObject({ admittedActionRequestId: waiting.id, desired: 'start' });
                expect(await lease(managed.id), web.calls.slice(-12).join('\n')).toMatchObject({ status: 'running' });
            }, { timeout: 15_000 });
            page.release();
            await worker.settled();
            expect(await row()).toMatchObject({ admittedActionRequestId: waiting.id, desired: 'start' });
            expect(await lease(managed.id)).toMatchObject({ status: 'running' });
            expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['ready']);
        } finally {
            resumeJob.resolve();
            answerRenewal.resolve();
            page.restore();
            db.$transaction = transaction;
            await worker.stop();
        }
    }, 60_000);

    it('wakes Home Compute viewers once when the provider settles Start, Stop and Delete', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        const operator = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        const admin = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'admin' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'member' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${custodian.id}`, accountId: custodian.id, kind: 'purchased', credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: custodian.id, presetId });
        const { run } = await admitRunForPreset(custodian.id, presetId);
        const accountIds = [custodian.id, operator.id, admin.id, member.id];
        const positions = () => db.account.findMany({
            where: { id: { in: accountIds } }, select: { id: true, seq: true },
        });
        let previous = await positions();
        const checkSettlement = async (operation: string, managedId: string) => {
            const rows = await vi.waitFor(async () => {
                const changes = await db.accountChange.findMany({
                    where: { OR: previous.map(({ id, seq }) => ({ accountId: id, cursor: { gt: seq } })) },
                    select: { accountId: true, entityId: true, kind: true, hint: true },
                });
                const wakes = changes.filter(row => row.entityId === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1);
                expect(wakes.map(({ accountId, kind, hint }) => ({ accountId, kind, hint })), operation).toEqual([{
                    accountId: operator.id, kind: 'account',
                    hint: { homeGovernance: { v: 1, facet: 'compute', sessionVisibilityChangedAtCursor: null } },
                }]);
                return changes;
            });
            expect(rows.filter(row => row.accountId === custodian.id && row.kind === 'account' && row.entityId === managedId))
                .toEqual([expect.objectContaining({ hint: { managedMachinePolicy: true } })]);
            previous = await positions();
        };
        let clockMs = Date.now();
        const web = createE2bWeb(homeId);
        const onError = vi.fn();
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => clockMs);
        const worker = startHostedPresetWorker({ redisEnabled: false, now: () => new Date(clockMs), fetch: web.request, onError });
        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const lease = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            expect(await lease()).toMatchObject({ status: 'running' });
            await checkSettlement('Start', managed.id);

            clockMs += 600_000;
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date(clockMs) } });
            for (const [operation, desired, status] of [['Stop', 'stop', 'hibernated'], ['Delete', 'delete', 'settled']] as const) {
                const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                const target = { homeId, managedId: managed.id, when: 'now' as const, expectedRevision: intentRevision };
                await admitManagedControl({
                    actorAccountId: custodian.id, custodianAccountId: custodian.id,
                    input: desired === 'stop'
                        ? { action: MANAGED_POWER_SET_ACTION_ID_V1, requestId: randomUUID(), input: { ...target, intent: desired } }
                        : { action: MANAGED_DELETE_ACTION_ID_V1, requestId: randomUUID(), input: { ...target, intent: desired, reviewedDependencies: true } },
                });
                clockMs += 1;
                worker.wake();
                await worker.settled();
                expect(await lease()).toMatchObject({ status });
                await checkSettlement(operation, managed.id);
            }
            expect(web.sandboxes.size).toBe(0);
            expect(onError).not.toHaveBeenCalled();
        } finally {
            clock.mockRestore();
            await worker.stop();
        }
    });

    it.each(['saved preset', 'moved date', 'multi-step report', 'preset without cloud runs'] as const)('resolves a stopped funded Machine for a %s and refuses unbilled reuse', async source => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        // Ten minutes of a small computer, and nothing after that.
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-1:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 84,
        }));

        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
        const provisionSpy = vi.fn(async ({ managed }: { managed: { id: string } }) => ({
            nativeResource: { sandboxId: `sbx-${managed.id}` },
            installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
        }));
        const wakeStoppedSpy = vi.fn(async () => undefined);
        const stopSpy = vi.fn(async () => undefined);
        const onError = vi.fn();

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: provisionSpy,
            wakeStoppedMachine: wakeStoppedSpy,
            stopHostedMachine: stopSpy,
            onError,
        });

        try {
            await worker.settled();
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });

            // Stop after 10 minutes -> debits all 84 credits.
            clockMs += 10 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();
            expect(stopSpy).toHaveBeenCalledTimes(1);

            // Insufficient credits must refuse reuse cleanly (never wake unbilled).
            const { run: deniedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(wakeStoppedSpy).not.toHaveBeenCalled();
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: deniedRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'insufficient_credits' });

            // Top up credits -> reuse the SAME Stopped Machine with a billed lease and reset deleteAt.
            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                key: `grant-2:${account.id}`,
                accountId: account.id,
                kind: 'purchased',
                credits: 2_000,
                createdAt: new Date(clockMs),
            }));
            let resumeRunId: string;
            if (source === 'saved preset') {
                const { run } = await admitRunForPreset(account.id, presetId);
                resumeRunId = run.id;
                worker.wake();
            } else {
                const { id: machineId } = await db.machine.create({ data: {
                    id: randomUUID(), accountId: account.id, installationId: randomUUID(),
                    metadata: encodePlainMachineStoredContent({ host: 'Shop', platform: 'linux', happyCliVersion: '0.3.0',
                        homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                    dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                } });
                const destinationPresetId = source === 'preset without cloud runs' ? randomUUID() : presetId;
                if (source === 'preset without cloud runs') {
                    await createHomePreset({ accountId: account.id, presetId: destinationPresetId, withoutCloudRuns: true });
                }
                const scopeSessionId = source === 'preset without cloud runs' ? undefined : (await db.session.create({ data: {
                    accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                } })).id;
                const definition: WorkflowDefinitionV1 = {
                    version: 1,
                    inputs: [],
                    defaults: { conversation: { kind: 'fresh' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                    blocks: [{
                        kind: 'step', id: 'report', name: 'Write the report', input: [],
                        document: { text: 'Write notes.md', references: [], attachments: [] },
                        result: { kind: 'text' }, reportFile: { name: 'notes.md', mimeType: 'text/markdown' },
                    }, ...(source === 'multi-step report' ? [{
                        kind: 'wait' as const, id: 'later', document: { text: 'Check the report', references: [], attachments: [] },
                        result: { kind: 'text' as const },
                    }] : [])],
                };
                const { run, automation } = await admitLifecycleRun({
                    accountId: account.id, machineId, scopeSessionId, invocation: 'schedule', definition,
                });
                resumeRunId = run.id;
                const app = createAuthenticatedTestApp();
                registerAutomationV3Routes(app);
                registerWorkflowRunStorageRoutes(app);
                await app.ready();
                try {
                    const headers = { 'x-test-user-id': account.id };
                    const history = () => app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers,
                        payload: { operation: 'list', request: { runId: run.id }, pageByteLimit: 64_000 } });
                    const before = await history();
                    expect(before.statusCode, before.body).toBe(200);
                    expect(before.json().runs[0]).toMatchObject({ id: run.id, machineId, state: 'queued' });
                    expect(before.json().runs[0].automationScopeSessionId ?? null).toBe(scopeSessionId ?? null);
                    const move = () => app.inject({ method: 'POST', url: `/v3/automations/runs/${run.id}/move`, headers,
                        payload: { expectedRevision: before.json().runs[0].revision, presetTarget: { homeId, presetId: destinationPresetId } } });
                    const moved = await move();
                    if (source === 'multi-step report' || source === 'preset without cloud runs') {
                        expect(moved.statusCode, moved.body).toBe(422);
                        const reason = source === 'multi-step report' ? 'permission_denied' : 'cloud_runs_required';
                        expect(moved.json()).toMatchObject({ error: 'target_unavailable', details: { reason } });
                        await worker.settled();
                        expect(wakeStoppedSpy).not.toHaveBeenCalled();
                        expect((await history()).json().runs[0]).toMatchObject({ id: run.id, machineId,
                            revision: before.json().runs[0].revision });
                        return;
                    }
                    expect(moved.statusCode, moved.body).toBe(200);
                    expect(moved.json().run).toMatchObject({ id: run.id, dueAt: run.dueAt.getTime() });
                    // The move's committed wake must reach the running worker without an explicit sweep.
                    await worker.settled();
                    expect(wakeStoppedSpy).toHaveBeenCalledTimes(1);
                    const replay = await move();
                    expect(replay.statusCode, replay.body).toBe(200);
                    const reopened = await history();
                    expect(reopened.statusCode, reopened.body).toBe(200);
                    expect(reopened.json().runs[0]).toMatchObject({
                        id: run.id, origin: before.json().runs[0].origin, automationScopeSessionId: scopeSessionId,
                    });
                    const persisted = await db.automationRun.findMany({ where: { automationId: automation.id }, include: { assignments: true } });
                    expect(persisted).toMatchObject([{ id: run.id, occurrenceKey: run.occurrenceKey, dueAt: run.dueAt,
                        executionInputEnvelope: run.executionInputEnvelope,
                        admittedPresetPlacement: { kind: 'hosted', homeId, presetId, schedulePeriodMs: 60_000, reportOnly: true },
                    }]);
                    expect(persisted[0]?.assignments).not.toContainEqual(expect.objectContaining({ machineId }));
                    expect(await db.automationAssignment.findMany({ where: { automationId: automation.id } }))
                        .toMatchObject([{ machineId, enabled: true }]);
                } finally {
                    await app.close();
                }
            }
            await worker.settled();

            expect(wakeStoppedSpy).toHaveBeenCalledTimes(1);
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const resumedStopped = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(resumedStopped.admittedActionRequestId).toBe(resumeRunId);
            expect(projectManagedMachine(resumedStopped).hostedLifecycle).toEqual({
                state: 'running',
                deleteAt: null,
            });
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'running' });
        } finally {
            await worker.stop();
        }
    });

    it('fails the accepted message when the funded Start cannot finish', async () => {
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
        let clockMs = Date.now();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'purchased', credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const { run } = await admitRunForPreset(account.id, presetId);
        const onError = vi.fn();
        const web = createE2bWeb(homeId);
        let refuseConnect = false;
        const connect = vi.fn(() => { throw new TypeError('provider connection lost'); });
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            fetch: async (url, init) => {
                if (refuseConnect && String(url).endsWith('/connect')) connect();
                return await web.request(url, init);
            },
            onError,
        });
        try {
            await vi.waitFor(async () => {
                expect((await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, include: { assignments: true } })).assignments)
                    .toHaveLength(1);
            }, { timeout: 20_000 });
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const machineId = managed.enrolledMachineId!;
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            clockMs += 10 * 60_000;
            await db.managedMachine.update({ where: { id: managed.id }, data: { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } } });
            worker.wake();
            await worker.settled();
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }),
                onError.mock.calls.map(([error]) => String(error)).join('\n'))
                .toMatchObject({ status: 'hibernated' });

            await db.machine.update({ where: { id: machineId }, data: { active: false, lastActiveAt: new Date(),
                operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } } } });
            const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}',
                encryptionMode: 'plain', active: false } });
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: account.id, sessionId: session.id,
                machineId, data: 'fixture-session-key' }))).toMatchObject({ ok: true });
            refuseConnect = true;
            // The wish was saved before the worker received the accepted-work hint.
            const starting = await db.managedMachine.update({ where: { id: managed.id },
                data: { desired: 'start', desiredWhen: 'now', intentRevision: { increment: 1 } } });
            expect(starting.observation).toMatchObject({ power: 'stopped' });
            const sent = await enqueuePendingMessage({ actorUserId: account.id, authentication: createPresentUserSessionAccessAuthentication(),
                sessionId: session.id, localId: randomUUID(), targetMachineId: machineId, requestedAction: { v: 1, kind: 'send_now' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Start and send' } } } });
            expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
            await worker.settled();

            expect(connect).toHaveBeenCalled();
            expect.soft(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ pendingActivationStatus: 'failed' });
            expect.soft(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).toMatchObject({
                desired: 'stop', intentRevision: starting.intentRevision + 1, observation: { power: 'stopped' },
            });
        } finally {
            await worker.stop();
        }
    });

    it('stops immediately on plan lapse, blocks new compute while lapsed, retains 30 days, and restores same Machine on renewal', async () => {
        let clockMs = Date.now();
        const account = await db.account.create({
            data: {
                encryptionMode: 'plain',
                plan: 'pro',
                planSource: 'polar',
                planEndsAt: new Date(clockMs + 10 * 24 * 60 * 60 * 1000),
                planRenews: true,
            },
        });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            // Bought time, which outlasts the month: the renewal is 20 days later.
            kind: 'purchased',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: initialRun } = await admitRunForPreset(account.id, presetId);

        const provisionSpy = vi.fn(async ({ managed }: { managed: { id: string } }) => ({
            nativeResource: { sandboxId: `sbx-${managed.id}` },
            installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
        }));
        const stopSpy = vi.fn(async () => undefined);
        const wakeSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(clockMs), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: provisionSpy,
            stopHostedMachine: stopSpy,
            wakeStoppedMachine: wakeSpy,
            destroyHostedMachine: destroySpy,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            await db.automationRun.update({ where: { id: initialRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            // Payment failure / plan lapse at T + 20m.
            clockMs += 20 * 60_000;
            const lapsedAt = clockMs;
            await db.account.update({
                where: { id: account.id },
                data: { planEndsAt: new Date(lapsedAt), planRenews: false, planVoiceBillingBlocked: true },
            });

            worker.wake();
            await worker.settled();

            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toEqual({
                    state: 'stopped',
                    stoppedAt: lapsedAt,
                    deleteAt: lapsedAt + HOSTED_SANDBOX_DELETE_AFTER_MS,
                    lapsedAt,
                });

            // New compute while lapsed is blocked with plan_lapsed (0 allocations, 0 starts).
            const { run: blockedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: blockedRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'plan_lapsed' });
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            expect(wakeSpy).not.toHaveBeenCalled();

            // Renewal at lapsedAt + 20d starts the SAME retained Machine.
            clockMs = lapsedAt + 20 * 24 * 60 * 60 * 1000;
            await db.account.update({
                where: { id: account.id },
                data: {
                    planEndsAt: new Date(clockMs + 30 * 24 * 60 * 60 * 1000),
                    planRenews: true,
                    planVoiceBillingBlocked: false,
                },
            });
            const { run: renewedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(wakeSpy).toHaveBeenCalledWith(expect.objectContaining({
                managedId: managed.id,
                enrolledMachineId: managed.enrolledMachineId,
            }));
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toEqual({
                    state: 'running',
                    deleteAt: null,
                });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).admittedActionRequestId)
                .toBe(renewedRun.id);
        } finally {
            await worker.stop();
        }
    });

    it('spaces stop attempts when the key used to create a computer is missing', async () => {
        let clockMs = Date.now();
        const now = () => new Date(clockMs);
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const { run } = await admitRunForPreset(account.id, presetId);
        const web = createE2bWeb(homeId);
        const onError = vi.fn<(error: unknown) => void>();
        const worker = startHostedPresetWorker({ redisEnabled: false, now, fetch: web.request, onError });
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => clockMs);
        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const lease = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            expect(await lease()).toMatchObject({ status: 'running' });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: now() } });
            await db.managedMachine.update({ where: { id: managed.id }, data: { desired: 'stop', desiredWhen: 'now' } });
            delete process.env.HAPPIER_COMPUTE_PROVIDER_KEYS;
            const attempts = () => onError.mock.calls.filter(([error]) =>
                error instanceof Error && 'code' in error && error.code === 'credential_unavailable').length;
            clockMs += 600_000;
            worker.wake();
            await worker.settled();
            expect(attempts()).toBe(1);
            for (let minute = 0; minute < 32; minute++) {
                clockMs += 60_000;
                worker.wake();
                await worker.settled();
            }
            expect(attempts()).toBe(7);
            expect(await lease()).toMatchObject({ status: 'running' });

            process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify({ main: 'key' });
            clockMs += 60 * 60_000;
            worker.wake();
            await worker.settled();
            expect(await lease()).toMatchObject({ status: 'hibernated' });
        } finally {
            clock.mockRestore();
            await worker.stop();
        }
    }, 90_000);

    it('refuses encrypted Home funding and leaves BYO qualification to the preset opener', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const { currentRecipient } = await createRotatedE2eeAccount({ existingAccountId: account.id });
        const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
            ownerAccountId: account.id, accountIds: [], teamIds: [], groupIds: [], envelopes: [],
        }));
        const sealed = await sealManagedMachinePresetContentV1({
            homeId, presetId, mode: 'e2ee', randomBytes, recipientCensus: census.recipients,
            actor: { accountId: account.id, readXWingPublicKey: async () => currentRecipient.publicKey },
            content: { v: 1, name: 'Private computer', launch: {
                provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
                schemaVersion: 1, name: 'Private computer', choices: {},
            } },
        });
        const preset = await db.managedMachinePreset.update({ where: { id: presetId }, data: {
            launch: { contentEncryptionMode: 'e2ee', ...sealed, workflowRunEndEffect: 'stop' },
        } });
        const press = (homeFunded: boolean) => {
            const runId = randomUUID();
            const requestId = deriveWorkflowReplacementId(['workflow.run.computer', runId, JSON.stringify(['preset', homeId, presetId])]);
            return admitManagedAcquire({
                requesterAccountId: account.id, custodianAccountId: account.id, requestEnvelopeDigest: requestId,
                ...(homeFunded ? { homeCreation: {} } : {}),
                input: { requestId, continuationPresent: false, input: { workflowRunId: runId,
                    ...(homeFunded ? { homeFunding: { kind: 'home', size: 'small' } } : {}),
                    selection: { kind: 'preset', homeId, id: presetId, revision: preset.revision } } },
            });
        };
        await expect(press(true)).rejects.toMatchObject({ code: 'acquisition_disabled' });
        expect(await db.managedMachine.count({ where: { presetId } })).toBe(0);
        expect(await press(false)).toMatchObject({
            machine: { allocation: 'unsubmitted', creationScopeRetention: { effect: 'stop' } },
        });
        expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
    });

    it('refuses a marked Stop Run when its provider declares no Stop', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { contentEncryptionMode: 'plain', recipients: [], workflowRunEndEffect: 'stop',
                content: { t: 'plain', v: { v: 1, name: 'Railway computer',
                    hostedProviderSecretRef: { resourceId: randomUUID(), resourceRevision: 1 }, launch: {
                    provider: { pluginId: 'happier.machine.railway', localId: 'railway' },
                    schemaVersion: 1, name: 'Railway computer', choices: {},
                } } } },
        } });
        const { run } = await admitRunForPreset(account.id, presetId);
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, requesterAccountId: account.id, requestId: run.id, presetId, workflowRun: true,
        }));
        await expect(admitHostedPresetSandbox({ job })).rejects.toMatchObject({ code: 'native_intent_unsupported' });
        expect(await db.managedMachine.count({ where: { presetId } })).toBe(0);
        expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
    });

    it('preserves ordinary and Pool acquisition for a marked preset', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const preset = await db.managedMachinePreset.findFirstOrThrow({ where: { id: presetId } });
        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { ...preset.launch as Record<string, Prisma.InputJsonValue>, workflowRunEndEffect: 'delete' },
        } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000,
        }));
        const pool = await db.machinePool.create({ data: { id: randomUUID(), accountId: account.id, name: 'Ready pool' } });
        await db.machinePoolPresetMember.create({ data: {
            poolId: pool.id, presetId, priorityTier: 0, sessionsPerMachine: 1, maximumMachines: 2, keepReadyMachines: 1,
        } });
        const identity = { requesterAccountId: account.id, custodianAccountId: account.id };
        const selection = { kind: 'preset', homeId, id: presetId, revision: preset.revision } as const;

        const sessionRequest = randomUUID();
        const ordinary = await admitManagedAcquire({
            ...identity, requestEnvelopeDigest: sessionRequest, homeCreation: { required: true },
            input: { requestId: sessionRequest, continuationPresent: false, input: { selection } },
        });
        const readyRequest = randomUUID();
        const ready = await admitManagedAcquire({
            ...identity, requestEnvelopeDigest: readyRequest, homeCreation: { required: true, keepReady: true },
            input: { requestId: readyRequest, continuationPresent: false,
                input: { keepReady: true, selection: { ...selection, poolId: pool.id } } },
        });
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, requesterAccountId: account.id, requestId: randomUUID(), presetId, poolId: pool.id, workflowRun: true,
        }));
        const fromPool = await admitHostedPresetSandbox({ job });
        for (const [result, poolId] of [[ordinary, null], [ready, pool.id], [fromPool, pool.id]] as const) {
            const row = await db.managedMachine.findUniqueOrThrow({ where: { id: result.machine.id } });
            expect(row.machinePoolId).toBe(poolId);
            const admitted = readManagedAdmissionState(row.admittedInput);
            expect(admitted.workflowRunId).toBeUndefined();
            expect(admitted.creationScopeRetention).toBeUndefined();
        }
    });

    it('admits one funded computer for each direct press and resumes the same press after a preset edit', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const preset = await db.managedMachinePreset.findFirstOrThrow({ where: { id: presetId } });
        const launch = preset.launch as Record<string, Prisma.InputJsonValue>;
        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { ...launch, workflowRunEndEffect: 'delete' },
        } });
        const press = () => {
            const runId = randomUUID();
            const requestId = deriveWorkflowReplacementId(['workflow.run.computer', runId, JSON.stringify(['preset', homeId, presetId])]);
            return () => admitManagedAcquire({
                requesterAccountId: account.id, custodianAccountId: account.id, requestEnvelopeDigest: requestId,
                homeCreation: { agentStart: { workflowRun: {
                    runId, metadata: { title: 'Run from here' },
                    source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
                        kind: 'step', id: 'step', document: { text: 'Read the project', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    }] } },
                } } },
                input: { requestId, continuationPresent: false, input: { workflowRunId: runId, reuse: true,
                    selection: { kind: 'preset', homeId, id: presetId, revision: preset.revision } } },
            });
        };
        const firstPress = press();
        const first = await firstPress();
        const second = await press()();
        expect(first.machine.id).not.toBe(second.machine.id);
        const web = createE2bWeb(homeId);
        const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request });
        try {
            await worker.settled();
            expect(web.state.created).toBe(2);
            const ids = [first.machine.id, second.machine.id];
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: { in: ids } } })).toBe(2);
            await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
                launch: { ...launch, workflowRunEndEffect: 'keep' }, revision: { increment: 1 },
            } });
            expect(await firstPress()).toMatchObject({
                replayed: true, machine: { id: first.machine.id, creationScopeRetention: { effect: 'delete' } },
            });
            worker.wake();
            await worker.settled();
            expect(web.state.created).toBe(2);
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: { in: ids } } })).toBe(2);
        } finally {
            await worker.stop();
        }
    });

    it.each(['manual', 'schedule'] as const)('admits a distinct funded computer for each marked %s Run and replays its original effect', async invocation => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const preset = await db.managedMachinePreset.findFirstOrThrow({ where: { id: presetId } });
        const launch = preset.launch as Record<string, Prisma.InputJsonValue>;
        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { ...launch, workflowRunEndEffect: 'delete' },
        } });
        const first = await admitRunForPreset(account.id, presetId, invocation);
        const second = await admitRunForPreset(account.id, presetId, invocation);
        const web = createE2bWeb(homeId);
        const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request });
        try {
            await worker.settled();
            const births = await db.managedMachine.findMany({ where: { presetId } });
            expect(births.map(row => row.admittedActionRequestId).sort()).toEqual([first.run.id, second.run.id].sort());
            for (const row of births) {
                expect(row.machinePoolId).toBeNull();
                expect(readManagedAdmissionState(row.admittedInput).creationScopeRetention).toEqual({
                    effect: 'delete', source: { kind: 'run', source: { kind: 'workflow_run', runId: row.admittedActionRequestId } },
                });
            }
            expect(web.sandboxes.size).toBe(2);
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: { in: births.map(row => row.id) } } })).toBe(2);
        } finally {
            await worker.stop();
        }

        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { ...launch, workflowRunEndEffect: 'keep' }, revision: { increment: 1 },
        } });
        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, requesterAccountId: account.id, requestId: first.run.id, presetId, workflowRun: true,
        }));
        expect((await admitHostedPresetSandbox({ job })).replayed).toBe(true);
        const restarted = startHostedPresetWorker({ redisEnabled: false, fetch: web.request });
        try {
            await restarted.settled();
            const births = await db.managedMachine.findMany({ where: { presetId } });
            expect(births).toHaveLength(2);
            expect(web.sandboxes.size).toBe(2);
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: { in: births.map(row => row.id) } } })).toBe(2);
            const firstBirth = births.find(row => row.admittedActionRequestId === first.run.id)!;
            expect(readManagedAdmissionState(firstBirth.admittedInput).creationScopeRetention?.effect).toBe('delete');
        } finally {
            await restarted.stop();
        }
    });

    it.each(['concurrent computers', 'daily spending'] as const)(
        'refuses another Run’s fresh computer at the Home %s limit before a hold or order',
        async limit => {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000,
            }));
            const presetId = randomUUID();
            await createHomePreset({ accountId: account.id, presetId });
            const preset = await db.managedMachinePreset.findFirstOrThrow({ where: { id: presetId } });
            await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
                launch: { ...preset.launch as Record<string, Prisma.InputJsonValue>, workflowRunEndEffect: 'delete' },
            } });
            process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([{
                ...homeProvider, standardHourUsd: 1, ...(limit === 'concurrent computers' ? { machinesAtOnce: 1 } : {}),
            }]);
            if (limit === 'daily spending') process.env.HAPPIER_COMPUTE_DAILY_SPEND_USD = '0.01';
            const first = await admitRunForPreset(account.id, presetId, 'schedule');
            const web = createE2bWeb(homeId);
            const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request });
            try {
                await worker.settled();
                expect(web.state.created).toBe(1);

                const refused = await admitRunForPreset(account.id, presetId, 'schedule');
                worker.wake();
                await worker.settled();
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: refused.run.id } }))
                    .toMatchObject({ state: 'failed', errorCode: 'spend_limit_reached', managedCreationId: null });
                expect(await db.managedMachine.findMany({ where: { presetId }, select: { admittedActionRequestId: true } }))
                    .toEqual([{ admittedActionRequestId: first.run.id }]);
                expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(1);
                expect(web.state.created).toBe(1);
            } finally {
                await worker.stop();
            }
        },
    );

    it.each(['restart', 'cancel', 'cancel after failed Start'] as const)('settles an accepted Run order after losing its response (%s)', async outcome => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const preset = await db.managedMachinePreset.findFirstOrThrow({ where: { id: presetId } });
        const launch = preset.launch as Record<string, Prisma.InputJsonValue>;
        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { ...launch, workflowRunEndEffect: 'delete' },
        } });
        const { run } = await admitRunForPreset(account.id, presetId);
        const web = createE2bWeb(homeId);
        const recoveryEntered = Promise.withResolvers<void>();
        const releaseRecovery = Promise.withResolvers<void>();
        const lost: typeof fetch = async (url, init) => {
            const { origin, pathname } = new URL(String(url));
            if (origin === 'https://api.e2b.app' && pathname === '/v2/sandboxes' && web.state.created) {
                recoveryEntered.resolve();
                await releaseRecovery.promise;
                return new Response(null, { status: 502 });
            }
            return web.request(url, init);
        };
        web.state.losesCreate = true;
        const worker = startHostedPresetWorker({ redisEnabled: false, fetch: lost });
        try {
            expect(await Promise.race([
                recoveryEntered.promise.then(() => 'recovering'),
                worker.settled().then(() => 'idle'),
            ])).toBe('recovering');
            expect(web.state.created).toBe(1);
            const row = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            expect(row).toMatchObject({ admittedActionRequestId: run.id, allocation: 'may-exist' });
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: row.id } })).toBe(1);
            if (outcome === 'cancel after failed Start') {
                const failure = await inTx(tx => failAutomationRunWithoutContentInTx({
                    tx, accountId: account.id, runId: run.id, previousState: 'queued',
                    where: { claimedByMachineId: null }, errorCode: 'provider_unavailable',
                    settleWorkflowCustody: true, now: new Date(),
                }));
                expect(failure.changed).toBe(true);
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))
                    .toMatchObject({ creationState: 'active', allocation: 'may-exist' });
            }
            if (outcome !== 'restart') {
                const current = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                if (outcome === 'cancel after failed Start') {
                    const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
                    const app = createAuthenticatedTestApp();
                    machinesRoutes(app);
                    registerWorkflowRunStorageRoutes(app);
                    try {
                        const post = (accountId: string, url: string, payload: Record<string, unknown>) => app.inject({
                            method: 'POST', url, headers: { 'x-test-user-id': accountId }, payload,
                        });
                        const path = managedMachineActionEndpointPathV1('machines.managed.get');
                        const lookup = { homeId, creationRequestId: run.id };
                        const visible = await post(account.id, path, lookup);
                        expect(visible.statusCode, visible.body).toBe(200);
                        expect(visible.json()).toMatchObject({
                            machine: {
                                id: row.id, creationRequestId: run.id, creationState: 'active', allocation: 'may-exist',
                                creationScopeRetention: { effect: 'delete', source: { kind: 'run', source: { kind: 'workflow_run', runId: run.id } } },
                            },
                            presetContent: { content: { t: 'plain', v: { name: 'Cloud computer' } } },
                        });
                        expect((await post(stranger.id, path, lookup)).statusCode).toBe(404);
                        const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: row.id } });
                        expect(lease).toMatchObject({ endedAt: null });
                        expect(lease.reservedCredits).toBeGreaterThan(0);

                        const cancel = { operation: 'cancel', runId: run.id, expectedRevision: current.revision };
                        const refused = await post(stranger.id, WORKFLOW_RUN_STORAGE_HTTP_PATH, cancel);
                        expect(refused.statusCode, refused.body).toBe(404);
                        const cancelled = await post(account.id, WORKFLOW_RUN_STORAGE_HTTP_PATH, cancel);
                        expect(cancelled.statusCode, cancelled.body).toBe(200);
                        expect(cancelled.json()).toMatchObject({ intent: 'cancelled', run: { id: run.id, state: 'failed' } });
                    } finally {
                        await app.close();
                    }
                } else {
                    await inTx(tx => cancelWorkflowRunTx(tx, {
                        accountId: account.id, runId: run.id, expectedRevision: current.revision, accountEncryptionMode: 'plain',
                    }));
                }
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))
                    .toMatchObject({ creationState: 'canceled', allocation: 'may-exist' });
                if (outcome === 'cancel after failed Start') {
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } }))
                        .toMatchObject({ state: 'failed', errorCode: 'provider_unavailable' });
                }
            }
        } finally {
            const stopped = worker.stop();
            releaseRecovery.resolve();
            await stopped;
        }
        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { ...launch, workflowRunEndEffect: 'keep' }, revision: { increment: 1 },
        } });
        const restarted = startHostedPresetWorker({ redisEnabled: false, fetch: web.request });
        try {
            await restarted.settled();
            expect(web.state.created).toBe(1);
            const row = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            expect(row).toMatchObject({ admittedActionRequestId: run.id,
                allocation: outcome === 'restart' ? 'bound' : 'confirmed-absent' });
            expect(web.sandboxes.size).toBe(outcome === 'restart' ? 1 : 0);
            expect(readManagedAdmissionState(row.admittedInput).creationScopeRetention?.effect).toBe('delete');
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: row.id } })).toBe(1);
        } finally {
            await restarted.stop();
        }
    });

    it.each([
        { effect: 'stop', refuse: false }, { effect: 'keep', refuse: false }, { effect: 'delete', refuse: false },
        { effect: 'stop', refuse: true }, { effect: 'delete', refuse: true },
    ] as const)('settles Run-owned $effect when its Workflow Run ends (provider initially refuses: $refuse)', async ({ effect, refuse }) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const preset = await db.managedMachinePreset.findFirstOrThrow({ where: { id: presetId } });
        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { ...preset.launch as Record<string, Prisma.InputJsonValue>, workflowRunEndEffect: effect },
            retentionOverride: { kind: 'until-delete' },
        } });
        const { run } = await admitRunForPreset(account.id, presetId);
        const web = createE2bWeb(homeId);
        let confirmsEffect = !refuse;
        let effectAttempts = 0;
        const fetchWithRefusal: typeof fetch = async (url, init) => {
            const { origin, pathname } = new URL(String(url));
            if (origin === 'https://api.e2b.app' && (init?.method === 'DELETE' || pathname.endsWith('/pause'))) {
                effectAttempts += 1;
                if (!confirmsEffect) return new Response(null, { status: 502 });
            }
            return web.request(url, init);
        };
        const worker = startHostedPresetWorker({
            serverRole: 'all', redisEnabled: false, fetch: fetchWithRefusal, fallbackPollMs: 500,
        });
        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            expect(web.sandboxes.size).toBe(1);
            const current = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
            expect(current.managedCreationId).toBe(managed.id);
            await inTx(tx => cancelWorkflowRunTx(tx, {
                accountId: account.id, runId: run.id, expectedRevision: current.revision, accountEncryptionMode: 'plain',
            }));
            await db.machine.update({ where: { id: managed.enrolledMachineId! }, data: {
                active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: new Date(),
            } });
            const ended = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(projectManagedMachine(ended).retention).toEqual(
                effect === 'keep' ? { kind: 'until-delete' } : { kind: 'unused', afterMs: 0, effect });
            worker.wake();
            await worker.settled();
            if (refuse) {
                expect(effectAttempts).toBeGreaterThan(0);
                const unconfirmed = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                expect(unconfirmed).toMatchObject({ allocation: 'bound', archivedAt: null, observation: { power: 'running' } });
                expect(projectManagedMachine(unconfirmed).allocation).toBe('bound');
                expect(web.sandboxes.size).toBe(1);
                expect(web.state.created).toBe(1);
                const refusedAttempts = effectAttempts;
                confirmsEffect = true;
                await vi.waitFor(async () => {
                    expect(effectAttempts).toBeGreaterThan(refusedAttempts);
                    const retried = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                    expect(retried).toMatchObject(effect === 'delete' ? { allocation: 'confirmed-absent' }
                        : { allocation: 'bound', observation: { power: 'stopped' } });
                }, { timeout: 10_000 });
            }
            expect(web.state.created).toBe(1);
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: managed.id } })).toBe(1);
            expect(web.sandboxes.size).toBe(effect === 'delete' ? 0 : 1);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } }))
                .toMatchObject(effect === 'delete' ? { allocation: 'confirmed-absent' }
                    : { allocation: 'bound', observation: { power: effect === 'stop' ? 'stopped' : 'running' } });
        } finally {
            await worker.stop();
        }
    });

    it.each(['delete', 'stop', 'keep'] as const)('applies %s after a scheduled script fails on its Home-paid computer', async effect => {
        process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([{
            ...homeProvider, provider: { pluginId: 'happier.machine.boat', localId: 'boat' },
        }]);
        process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify({ main: 'key-of-main' });
        const account = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true, ...automationAccountCurrentnessSelect } });
        const accountCurrentness = deriveAutomationAccountCurrentnessWitness(account);
        if (!accountCurrentness) throw new Error('Expected the current Workflow Account');
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const preset = await db.managedMachinePreset.findFirstOrThrow({ where: { id: presetId } });
        await db.managedMachinePreset.updateMany({ where: { id: presetId }, data: {
            launch: { ...preset.launch as Record<string, Prisma.InputJsonValue>, workflowRunEndEffect: effect },
            retentionOverride: { kind: 'until-delete' },
        } });
        const definition = { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'action', id: 'script', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
            input: { command: { kind: 'literal', value: 'exit 3' } },
        }] } satisfies WorkflowDefinitionV1;
        const { automation, run } = await admitRunForPreset(account.id, presetId, 'schedule', definition);
        const web = createBoatWeb(homeId);
        const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request });
        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const machineId = managed.enrolledMachineId!;
            const [sandboxId, sandbox] = [...web.sandboxes.entries()][0]!;
            expect(sandbox.state).toBe('ready');
            await db.machine.update({ where: { id: machineId }, data: {
                active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: new Date(),
            } });
            const claimed = (await claimAutomationRun({ accountId: account.id, machineId, scope: 'workflow', leaseDurationMs: 30_000 })).run;
            expect(claimed?.id).toBe(run.id);
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition,
                context: {
                    source: { kind: 'automation', automationId: automation.id }, inputs: {}, machineId, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                    authorization: { principal: { kind: 'host' } },
                },
                effects: {
                    readActionContract: async actionId => freezeWorkflowActionContractV1(
                        actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId))),
                    ),
                },
            });
            const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId: run.id }, acceptedSnapshot,
            }));
            const { run: accepted } = await resolveAutomationWorkflowAcceptedSnapshot({
                accountId: account.id, runId: run.id, automationId: automation.id, machineId,
                expectedAttempt: claimed!.attempt, expectedRevision: claimed!.revision,
                definitionEnvelope: claimed!.executionInputEnvelope!, acceptedEnvelope, accountCurrentness,
            });
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: account.id, runId: run.id },
                checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: randomUUID(), nextSequence: '0',
                    frontier: { nextBlockOrdinal: 0, paused: false } },
            }));
            const failed = { state: 'interrupted', errorCode: 'command_failed' } as const;
            await expect(transitionWorkflowRun({
                ...failed, accountId: account.id, runId: run.id, machineId, parentAttempt: claimed!.attempt,
                expectedRevision: accepted.revision, checkpointEnvelope, accountCurrentness,
            })).resolves.toMatchObject(failed);

            const ended = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            const scope = projectManagedMachine(ended).creationScopeRetention;
            if (effect === 'keep') expect(scope).toBeUndefined();
            else expect(scope).toMatchObject({ effect, endedAt: expect.any(Number) });
            await vi.waitFor(async () => {
                const current = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                expect(current).toMatchObject(effect === 'delete' ? { allocation: 'confirmed-absent' }
                    : { allocation: 'bound', observation: { power: effect === 'stop' ? 'stopped' : 'running' } });
                expect(web.sandboxes.get(sandboxId)?.state).toBe(effect === 'delete' ? undefined : effect === 'stop' ? 'archived' : 'ready');
            }, { timeout: 10_000 });
            await expect(getWorkflowRun({ accountId: account.id, runId: run.id })).resolves.toMatchObject({
                checkpointEnvelope, run: { ...failed, state: effect === 'delete' ? 'failed' : 'interrupted' },
            });
            if (effect === 'delete') {
                const occurrence = await getAutomationRun({ accountId: account.id, automationId: automation.id, runId: run.id });
                expect(occurrence).not.toBeNull();
                expect(toAutomationRunV3DetailApiDto(occurrence!, 'plain').events).toContainEqual(expect.objectContaining({
                    type: 'run_failed', errorCode: failed.errorCode, reason: 'permanent_target_loss',
                }));
            }
        } finally {
            await worker.stop();
        }
    });

    it('destroys immediately on explicit Delete even when stopped well before deleteAt', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(clockMs), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            destroyHostedMachine: destroySpy,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();
            expect(destroySpy).not.toHaveBeenCalled();

            // Explicit Delete destroys immediately even though deleteAt is 30 days away.
            await db.managedMachine.update({
                where: { id: managed.id },
                data: { desired: 'delete', desiredWhen: 'now', intentRevision: { increment: 1 } },
            });
            worker.wake();
            await worker.settled();

            expect(destroySpy).toHaveBeenCalledTimes(1);
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).archivedAt).not.toBeNull();
        } finally {
            await worker.stop();
        }
    });

    it('honors an ordinary funded computer’s chosen Stop at time while it is busy', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `stop-time:${account.id}`, accountId: account.id, kind: 'purchased', credits: 10_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);
        let clockMs = Date.now();
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => clockMs);
        const stop = vi.fn(async () => undefined);
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            }),
            stopHostedMachine: stop,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            const initial = await readHold();
            const chosen = clockMs + 30_000;
            expect(chosen).toBeLessThan(initial.expiresAt.getTime());
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date(clockMs) } });
            await db.machine.update({ where: { id: managed.enrolledMachineId! }, data: {
                active: true, lastActiveAt: new Date(clockMs), managedActivityKind: 'busy',
            } });
            await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                action: MANAGED_RETENTION_UPDATE_ACTION_ID_V1, requestId: randomUUID(),
                input: { homeId, managedId: managed.id, expectedIntentRevision: managed.intentRevision,
                    retention: { kind: 'deadline', at: chosen, effect: 'stop' }, wakeOnAcceptedMessage: false },
            } });
            clockMs = chosen - 1;
            worker.wake();
            await worker.settled();
            expect(stop).not.toHaveBeenCalled();
            expect(await readHold()).toMatchObject({ status: 'running', expiresAt: initial.expiresAt });
            clockMs = chosen + 1;
            worker.wake();
            await worker.settled();
            expect(stop).toHaveBeenCalledTimes(1);
            expect(await readHold()).toMatchObject({ status: 'hibernated', expiresAt: initial.expiresAt });
        } finally {
            await worker.stop();
            clock.mockRestore();
        }
    });

    it.each(['stopped', 'absent'] as const)('handles exhausted hours when a direct Workflow Run computer is confirmed %s', async availability => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `direct-held-hours:${account.id}`, accountId: account.id, kind: 'included', credits: 500,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const definition = { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'action', id: 'script', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
            input: { command: { kind: 'literal', value: 'exit 0' } },
        }] } satisfies WorkflowDefinitionV1;
        const { run } = await admitRunForPreset(account.id, presetId, 'schedule', definition);
        let now = Date.now();
        const wallClock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        const web = createE2bWeb(homeId);
        const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, now: () => new Date(now) });
        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const machineId = managed.enrolledMachineId!;
            await expect(db.machine.findUniqueOrThrow({ where: { id: machineId } })).resolves.toMatchObject({
                accessClass: 'full',
            });
            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            const hold = await readHold();
            expect(hold.status).toBe('running');
            expect(hold.providerResourceId).toBeTruthy();
            now = hold.expiresAt.getTime() - 1;
            await db.machine.update({ where: { id: machineId }, data: {
                active: true, lastActiveAt: new Date(now), managedActivityKind: 'busy',
            } });
            const claimed = await claimAutomationRun({ accountId: account.id, machineId, scope: 'workflow', leaseDurationMs: 120_000 });
            expect(claimed.run?.id).toBe(run.id);
            if (availability === 'absent') expect(web.sandboxes.delete(hold.providerResourceId!)).toBe(true);
            now += 1_001;
            worker.wake();
            await worker.settled();
            const ended = await readHold();
            expect(ended).toMatchObject({ status: availability === 'absent' ? 'settled' : 'hibernated', endedAt: new Date(now) });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).toMatchObject({
                allocation: availability === 'absent' ? 'confirmed-absent' : 'bound',
            });
            const updatedRun = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
            if (availability === 'absent') {
                expect(updatedRun.errorCode).toBe(WORKFLOW_RUN_MACHINE_HOURS_USED_V1);
            } else {
                expect(updatedRun).toMatchObject({ errorCode: null, finishedAt: null, claimedByMachineId: machineId });
            }
            const entries = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } });
            worker.wake();
            await worker.settled();
            expect(await readHold()).toEqual(ended);
            expect(await db.sandboxCreditEntry.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } })).toEqual(entries);
        } finally {
            await worker.stop();
            wallClock.mockRestore();
        }
    });

    it('stops (never deletes) when running lease becomes unusable/exhausted, retains for 30 days, and restores same Machine ID on top-up', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        // Exactly 1h hold (500 credits); after 1h expires, 0 credits remain until top-up.
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-initial:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 500,
        }));

        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
        const provisionSpy = vi.fn(async ({ managed }: { managed: { id: string } }) => ({
            nativeResource: { sandboxId: `sbx-${managed.id}` },
            installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
        }));
        const stopSpy = vi.fn(async () => undefined);
        const wakeSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async () => true);

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: provisionSpy,
            stopHostedMachine: stopSpy,
            wakeStoppedMachine: wakeSpy,
            destroyHostedMachine: destroySpy,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy', managedActivityIdleSince: null },
            });

            // Exhaust the 1h lease while busy -> MUST stop (NEVER delete).
            clockMs += 60 * 60_000 + 1_000;
            const expiredAt = clockMs;
            worker.wake();
            await worker.settled();

            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();

            const afterExpiry = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(afterExpiry.archivedAt).toBeNull();
            expect(afterExpiry.allocation).toBe('bound');
            expect(projectManagedMachine(afterExpiry).hostedLifecycle).toEqual({
                state: 'stopped',
                stoppedAt: expiredAt,
                deleteAt: expiredAt + HOSTED_SANDBOX_DELETE_AFTER_MS,
            });
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'hibernated', endedAt: new Date(expiredAt) });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: firstRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'insufficient_credits' });

            // New Run while credits are exhausted refuses cleanly (0 starts, 0 allocations).
            const { run: exhaustedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: exhaustedRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'insufficient_credits' });
            expect(wakeSpy).not.toHaveBeenCalled();
            expect(provisionSpy).toHaveBeenCalledTimes(1);

            // Top up credits before +30d -> starts the EXACT same Machine ID and resets deleteAt.
            clockMs = expiredAt + 10 * 24 * 60 * 60 * 1000;
            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                key: `grant-topup:${account.id}`,
                accountId: account.id,
                kind: 'purchased',
                credits: 2_000,
                createdAt: new Date(clockMs),
            }));
            const { run: restoredRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(wakeSpy).toHaveBeenCalledWith(expect.objectContaining({
                managedId: managed.id,
                enrolledMachineId: managed.enrolledMachineId,
            }));
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const restoredRow = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(restoredRow.id).toBe(managed.id);
            expect(restoredRow.enrolledMachineId).toBe(managed.enrolledMachineId);
            expect(restoredRow.admittedActionRequestId).toBe(restoredRun.id);
            expect(projectManagedMachine(restoredRow).hostedLifecycle).toEqual({
                state: 'running',
                deleteAt: null,
            });
        } finally {
            await worker.stop();
        }
    });

    it('F2: readAccountPlanLapseStateInTx shares canonical Team-winner precedence with readAccountPlanEntitlementInTx', async () => {
        const now = new Date('2026-12-09T12:00:00Z');
        const cloudEnv: NodeJS.ProcessEnv = { ...process.env, HAPPIER_PLANS__CONFIG: 'cloud' };
        const table = resolveLimitTable(cloudEnv, now);
        const account = await db.account.create({
            data: {
                encryptionMode: 'plain',
                plan: 'pro',
                planSource: 'polar',
                planEndsAt: new Date('2026-12-01T00:00:00Z'), // personal plan expired
                planRenews: false,
            },
        });
        // Without a team, personal expired plan is lapsed (matches readAccountPlanEntitlementInTx).
        const [lapsedPersonal, personalEnt] = await inTx(tx => Promise.all([
            readAccountPlanLapseStateInTx(tx, account.id, cloudEnv, now),
            readAccountPlanEntitlementInTx(tx, account.id, table, now),
        ]));
        expect(personalEnt?.team).toBeNull();
        expect(personalEnt?.resolved.graceEndsAt).not.toBeNull();
        expect(lapsedPersonal).toMatchObject({ lapsed: true, reason: 'plan_expired' });

        // Active paid Team covers the account -> NOT lapsed (matches readAccountPlanEntitlementInTx).
        const team = await db.team.create({
            data: {
                name: 'Paid Team',
                paidSeats: 5,
                planEndsAt: new Date('2027-01-01T00:00:00Z'),
                planVoiceBillingBlocked: false,
            },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: account.id, role: 'member', status: 'active' },
        });
        const [coveredByTeam, teamEnt] = await inTx(tx => Promise.all([
            readAccountPlanLapseStateInTx(tx, account.id, cloudEnv, now),
            readAccountPlanEntitlementInTx(tx, account.id, table, now),
        ]));
        expect(teamEnt?.team?.id).toBe(team.id);
        expect(teamEnt?.resolved.graceEndsAt).toBeNull();
        expect(coveredByTeam).toMatchObject({ lapsed: false });

        // When Team billing becomes blocked, account is lapsed with billing_blocked.
        await db.team.update({ where: { id: team.id }, data: { planVoiceBillingBlocked: true } });
        const teamBlocked = await inTx(tx => readAccountPlanLapseStateInTx(tx, account.id, cloudEnv, now));
        expect(teamBlocked).toMatchObject({ lapsed: true, reason: 'billing_blocked' });
    });

    it('F4: abort arriving during wake still begins the billed lease once provider wake succeeds', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-f4:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
        let enteredWake!: () => void;
        let finishWake!: () => void;
        const wakeEntered = new Promise<void>(resolve => { enteredWake = resolve; });
        const wakeGate = new Promise<void>(resolve => { finishWake = resolve; });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            wakeStoppedMachine: async () => {
                enteredWake();
                await wakeGate;
            },
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();

            // Trigger wake, abort worker while wake is in-flight, then let provider wake resolve.
            await admitRunForPreset(account.id, presetId);
            worker.wake();
            await wakeEntered;
            const stopping = worker.stop();
            finishWake();
            await stopping;

            // Lease MUST have transitioned to 'running' (never left running unbilled!).
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'running' });
        } finally {
            finishWake();
            await worker.stop();
        }
    });

    it('F5: counts every start of the same Machine toward the monthly limit of its provider', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-f5:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 10_000,
        }));

        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: run1 } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
        // A small computer costs $0.50 an hour here: 20 minutes are $0.167, twice that is over the $0.30 of the month.
        process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([{ ...homeProvider, standardHourUsd: 1, monthlySpendUsd: 0.3 }]);
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            wakeStoppedMachine: async () => undefined,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const idleSince = new Date(Date.now() - 120_000);

            // Segment 1: 20 minutes awake -> stop & settle (~167 mc debited).
            clockMs += 20 * 60_000;
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run1.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();

            // Segment 2: $0.167 of $0.30 used, so it starts again; run 20m -> stop & settle.
            const { run: run2 } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'running' });

            clockMs += 20 * 60_000;
            // Quiet time counts from the last start, so that one is long ago too.
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince,
                observation: { availability: 'present', power: 'running', observedAt: idleSince.getTime() } } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run2.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();

            // Segment 3: $0.334 used, over the limit -> refused.
            const { run: run3 } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run3.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'spend_limit_reached' });
        } finally {
            await worker.stop();
        }
    });

    it('keeps the operator spend refusal on the Run whose computer cannot renew', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:renewal:${account.id}`, accountId: account.id, kind: 'included', credits: 10_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const { run } = await admitRunForPreset(account.id, presetId);
        let now = Date.now();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(now),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            onError: vi.fn(),
        });
        try {
            await worker.settled();
            const lease = await db.hostedSandboxLease.findFirstOrThrow({ where: { accountId: account.id } });
            const { enrolledMachineId: machineId } = await db.managedMachine.findUniqueOrThrow({ where: { id: lease.managedMachineId } });
            await db.machine.update({ where: { id: machineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy' } });
            process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([{ ...homeProvider, standardHourUsd: 1, monthlySpendUsd: 0 }]);
            now = lease.expiresAt.getTime() + 1;
            emitHostedPresetWake({ kind: 'machine', machineId: machineId! });
            await worker.settled();
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } }))
                .toMatchObject({ status: 'hibernated' });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'spend_limit_reached' });
        } finally {
            await worker.stop();
        }
    }, 60_000);

    it('W21B-5: Team expired past grace still reports lapsed: true when Account has no active personal plan', async () => {
        const now = new Date('2026-12-09T12:00:00Z');
        const cloudEnv: NodeJS.ProcessEnv = { ...process.env, HAPPIER_PLANS__CONFIG: 'cloud' };
        const account = await db.account.create({
            data: { encryptionMode: 'plain', plan: null, planEndsAt: null, planRenews: false },
        });
        // Team expired 120 days ago (past 90-day grace window!).
        const pastGraceEndedAt = new Date(now.getTime() - 120 * 24 * 60 * 60 * 1000);
        const team = await db.team.create({
            data: {
                name: 'Past-Grace Team',
                paidSeats: 3,
                planEndsAt: pastGraceEndedAt,
                planVoiceBillingBlocked: false,
            },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: account.id, role: 'member', status: 'active' },
        });
        const lapse = await inTx(tx => readAccountPlanLapseStateInTx(tx, account.id, cloudEnv, now));
        expect(lapse).toMatchObject({ lapsed: true, reason: 'plan_expired', lapsedAt: pastGraceEndedAt });
    });

    it('W21B-8: best-effort stops woken VM if beginHostedSandboxLeaseInTx fails after wake succeeds', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w21b8:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: run1 } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
        const stopSpy = vi.fn(async () => undefined);
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            }),
            stopHostedMachine: stopSpy,
            wakeStoppedMachine: async ({ managedId }) => {
                // Corrupt lease fenceToken mid-wake so beginHostedSandboxLeaseInTx throws lease_unavailable.
                await db.hostedSandboxLease.update({
                    where: { managedMachineId: managedId },
                    data: { fenceToken: 'rotated-concurrently' },
                });
            },
            onError: vi.fn(),
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run1.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();
            expect(stopSpy).toHaveBeenCalledTimes(1);

            const { run: run2 } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            // W21B-8: best-effort stop MUST have been called after beginHostedSandboxLeaseInTx failed!
            expect(stopSpy).toHaveBeenCalledTimes(2);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run2.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).desired).toBe('stop');
        } finally {
            await worker.stop();
        }
    });

    it('retains computers after a plan lapses and warns the custodian and Team managers before deletion', async () => {
        let clockMs = Date.now();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w21c25:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        const onError = vi.fn();
        const stopSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async () => true);

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            }),
            stopHostedMachine: stopSpy,
            destroyHostedMachine: destroySpy,
            onError,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });

            // W21C-5: Join a Team whose planEndsAt expired 120 days ago -> MUST NOT delete immediately; MUST stop and grant full 30d retention from now!
            const pastGraceTeam = await db.team.create({
                data: {
                    name: 'Old Lapsed Team',
                    paidSeats: 3,
                    planEndsAt: new Date(clockMs - 120 * 24 * 60 * 60 * 1000),
                    planVoiceBillingBlocked: false,
                },
            });
            await db.teamMembership.create({
                data: { teamId: pastGraceTeam.id, accountId: account.id, role: 'member', status: 'active' },
            });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            const lapseObservedAt = clockMs;
            worker.wake();
            await worker.settled();

            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
            const afterLapse = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(afterLapse.archivedAt).toBeNull();
            expect(projectManagedMachine(afterLapse).hostedLifecycle).toMatchObject({
                state: 'stopped',
                deleteAt: lapseObservedAt + HOSTED_SANDBOX_DELETE_AFTER_MS,
            });

            const deletionAt = lapseObservedAt + HOSTED_SANDBOX_DELETE_AFTER_MS;
            const noticeKind = deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 });
            const notices = (accountId = account.id) => db.artifact.findMany({ where: { accountId, kind: noticeKind } });
            const readNoticeSource = (notice: Awaited<ReturnType<typeof notices>>[number]) => AccountNoticeArtifactHeaderV1Schema.parse(
                decodePlainArtifactStoredContent(openArtifactStoredContentBytes({
                    accountId: notice.accountId!, artifactId: notice.id, field: 'header',
                    mode: 'plain', content: notice.header, dataEncryptionKey: notice.dataEncryptionKey,
                })!),
            ).source;
            async function sweep() {
                worker.wake();
                await worker.settled();
            }

            // W21C-2: Advance past +7d (to +10d) -> still retained cleanly with ZERO errors (no 5s retry storm!).
            clockMs = lapseObservedAt + 10 * 24 * 60 * 60 * 1000;
            worker.wake();
            await worker.settled();
            expect(destroySpy).not.toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
            expect(await notices()).toHaveLength(0);

            const warningAt = deletionAt - 2 * 24 * 60 * 60 * 1000;
            clockMs = warningAt;
            await sweep();
            await vi.waitFor(async () => expect(await notices()).toHaveLength(1));
            const [artifact] = await notices();
            const source = { kind: 'host', topic: 'managed_computer', cause: 'stopped_files_delete',
                target: { kind: 'managed_machine', id: managed.id }, deleteAt: deletionAt };
            expect(readNoticeSource(artifact!)).toEqual(source);
            const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
            const member = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.createMany({ data: [
                { teamId: pastGraceTeam.id, accountId: manager.id, role: 'owner', status: 'active' },
                { teamId: pastGraceTeam.id, accountId: member.id, role: 'member', status: 'active' },
            ] });
            const custodianToken = `ExponentPushToken[${randomUUID()}]`;
            await db.accountPushToken.createMany({
                data: [
                    { accountId: account.id, token: custodianToken },
                    { accountId: manager.id, token: `ExponentPushToken[${randomUUID()}]` },
                    { accountId: member.id, token: `ExponentPushToken[${randomUUID()}]` },
                ],
            });
            const stopped = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            async function addStoppedComputer() {
                const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
                const clone = await db.managedMachine.create({ data: {
                    homeId, custodianAccountId: account.id, presetId, presetRevision: 1,
                    admittedActionRequestId: randomUUID(), admittedInput: stopped.admittedInput as Prisma.InputJsonValue,
                    launch: stopped.launch as Prisma.InputJsonValue, retention: stopped.retention as Prisma.InputJsonValue,
                    observation: stopped.observation as Prisma.InputJsonValue, allocation: 'bound', creationState: 'active',
                    enrolledMachineId: machine.id, desired: 'stop', desiredWhen: 'now', wakeOnAcceptedMessage: true,
                } });
                await db.hostedSandboxLease.create({ data: {
                    accountId: account.id, managedMachineId: clone.id, teamId: pastGraceTeam.id,
                    provider: lease.provider, resourceTier: lease.resourceTier, status: lease.status,
                    hibernatedAt: lease.hibernatedAt, expiresAt: lease.expiresAt, fenceToken: randomUUID(),
                    reservedCredits: 0, includedReservedCredits: 0,
                } });
                return clone.id;
            }
            const teamComputerId = await addStoppedComputer();
            const teamSource = { ...source, target: { kind: 'managed_machine', id: teamComputerId } };
            await sweep();
            await vi.waitFor(async () => {
                const [custodianNotices, managerNotices, memberNotices] = await Promise.all([
                    notices(), notices(manager.id), notices(member.id),
                ]);
                expect({
                    custodian: custodianNotices.map(readNoticeSource),
                    manager: managerNotices.map(readNoticeSource),
                    member: memberNotices.map(readNoticeSource),
                    pushes: sentPushes().filter(message => message.body).map(({ to, data }) => ({ to, data })),
                }).toEqual({
                    custodian: expect.arrayContaining([source, teamSource]),
                    manager: [{ ...teamSource, teamId: pastGraceTeam.id }],
                    member: [],
                    pushes: [{ to: custodianToken, data: { accountId: account.id, managedId: teamComputerId, homeServerIdentityId: homeId } }],
                });
            });

            async function countSettledSweep() {
                const statements: string[] = [];
                sweepStatements = statements;
                let queries = 0;
                let batchRead = false;
                const stopObserving = observeSqliteRequests({
                    before: () => { queries += 1; },
                    after: ({ model, action }) => {
                        if (model === 'SimpleCache' && action === 'findMany') batchRead = true;
                    },
                });
                try {
                    await sweep();
                    await vi.waitFor(() => expect(batchRead).toBe(true));
                    return { queries, statements: statements.length };
                } finally {
                    sweepStatements = undefined;
                    stopObserving();
                }
            }

            const two = await countSettledSweep();
            expect(sentPushes().filter(message => message.body)).toHaveLength(1);
            await db.accountPushToken.deleteMany({ where: { accountId: account.id } });
            for (let i = 0; i < 18; i++) await addStoppedComputer();
            await sweep();
            await vi.waitFor(async () => expect(await notices(manager.id)).toHaveLength(19), { timeout: 10_000 });
            const twenty = await countSettledSweep();
            expect(two.statements).toBeGreaterThan(0);
            expect(twenty, `SQLite sweep Q(2)=${JSON.stringify(two)}, Q(20)=${JSON.stringify(twenty)}`).toEqual(two);
            console.info(`Stopped-files notice sweep: Q(2)=${JSON.stringify(two)}, Q(20)=${JSON.stringify(twenty)}`);
            expect(await notices()).toHaveLength(20);
            expect(await notices(manager.id)).toHaveLength(19);
            expect(await notices(member.id)).toHaveLength(0);
            expect(sentPushes().filter(message => message.body)).toHaveLength(1);
            expect(destroySpy).not.toHaveBeenCalled();
        } finally {
            await worker.stop();
        }
    });

    it('P1-2: a stop at the real provider keeps lapsedAt and deleteAt', async () => {
        let clockMs = Date.now();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-p1-2:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const { run } = await admitRunForPreset(account.id, presetId);

        const web = createE2bWeb(homeId);
        const onError = vi.fn();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            fetch: web.request,
            now: () => new Date(clockMs),
            onError,
        });

        try {
            await vi.waitFor(async () => {
                expect((await db.hostedSandboxLease.findFirst({ where: { accountId: account.id } }))?.status,
                    onError.mock.calls.map(([error]) => error?.stack).join('\n')).toBe('running');
            }, { timeout: 20_000 });
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });

            const teamExpiredAt = new Date(clockMs - 120 * 24 * 60 * 60 * 1000);
            const pastGraceTeam = await db.team.create({
                data: { name: 'Native Stop Lapsed Team', paidSeats: 3, planEndsAt: teamExpiredAt, planVoiceBillingBlocked: false },
            });
            await db.teamMembership.create({
                data: { teamId: pastGraceTeam.id, accountId: account.id, role: 'member', status: 'active' },
            });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            clockMs += 60_000;
            const lapseObservedAt = clockMs;
            worker.wake();
            await worker.settled();

            expect(onError).not.toHaveBeenCalled();
            expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
            const afterNativeStop = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(afterNativeStop.desired).toBe('stop');
            expect(projectManagedMachine(afterNativeStop).hostedLifecycle).toMatchObject({
                state: 'stopped',
                lapsedAt: teamExpiredAt.getTime(),
                deleteAt: lapseObservedAt + HOSTED_SANDBOX_DELETE_AFTER_MS,
            });
        } finally {
            await worker.stop();
        }
    });

    it.each(['the Home went down before it started the computer', 'the sweep looks at the computer meanwhile'])('charges a Run\'s start of a stopped computer once when %s', async trouble => {
        let ahead = 0;
        const now = () => new Date(Date.now() + ahead);
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: `grant:${account.id}`, accountId: account.id, kind: 'purchased', credits: 5_000 }));
        const presetId = randomUUID();
        await createHomePreset({ accountId: account.id, presetId });
        const web = createE2bWeb(homeId);
        let onConnect: (() => Promise<void>) | undefined;
        const onError = vi.fn();
        const open = () => startHostedPresetWorker({ redisEnabled: false, now, onError, fetch: async (url, init) => {
            if (String(url).endsWith('/connect')) await onConnect?.();
            return await web.request(url, init);
        } });
        const said = () => onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n');
        const lease = () => db.hostedSandboxLease.findFirstOrThrow({ where: { accountId: account.id } });
        const machine = () => db.managedMachine.findFirstOrThrow({ where: { presetId } });
        const debits = async () => (await db.sandboxCreditEntry.findMany({ where: { accountId: account.id, kind: 'adjustment' } })).map(({ credits }) => credits);
        const finish = async (runId: string) => {
            await vi.waitFor(async () => {
                expect((await db.automationRun.findUniqueOrThrow({ where: { id: runId }, include: { assignments: true } })).assignments, said()).toHaveLength(1);
            }, { timeout: 20_000 });
            await worker.settled();
            expect(await lease(), said()).toMatchObject({ status: 'running' });
            expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['running']);
            await db.automationRun.update({ where: { id: runId }, data: { state: 'succeeded', finishedAt: new Date() } });
            ahead += 10 * 60_000;
            await db.managedMachine.update({ where: { id: (await machine()).id }, data: { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } } });
            worker.wake();
            await worker.settled();
            expect(await lease(), said()).toMatchObject({ status: 'hibernated' });
        };
        let worker = open();
        try {
            const first = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await finish(first.run.id);
            expect(await debits()).toHaveLength(1);

            const { id: managedId, enrolledMachineId } = await machine();
            if (trouble.startsWith('the Home')) {
                await worker.stop();
                const { run } = await admitRunForPreset(account.id, presetId);
                // What the Home had committed for this Run when it went down.
                await inTx(async tx => {
                    const held = await reopenHomeComputerInTx(tx, { accountId: account.id, managedMachineId: managedId, now: now() });
                    expect(await findAndClaimStoppedHostedPresetMachineInTx(tx, { homeId, requesterAccountId: account.id, presetId, runId: run.id, managedId,
                        fundedLease: { leaseId: held.id, fenceToken: held.fenceToken } })).toMatchObject({ managedId });
                });
                worker = open();
                await finish(run.id);
            } else {
                let connects = 0;
                onConnect = async () => {
                    if (connects++ > 0) return;
                    emitHostedPresetWake({ kind: 'machine', machineId: enrolledMachineId! });
                    await new Promise(resolve => setTimeout(resolve, 500));
                };
                const { run } = await admitRunForPreset(account.id, presetId);
                worker.wake();
                await finish(run.id);
            }
            const [once, again, ...more] = await debits();
            expect(more).toEqual([]);
            for (const credits of [once!, again!]) { expect(credits).toBeLessThanOrEqual(-83); expect(credits).toBeGreaterThan(-100); }
            expect((await db.managedMachine.findMany({ where: { presetId } }))).toHaveLength(1);
        } finally {
            await worker.stop();
        }
    }, 90_000);

    it.each(['stop fails', 'Home shuts down', 'wake refused', 'stop confirmed', 'Delete pressed', 'key rejected'] as const)(
        'settles a reused computer’s wake hold only when the computer is known stopped (%s)', async failure => {
            // The provider's delete answer has the time of the wall clock, so the Home's clock never runs ahead of it.
            let clockMs = Date.now() - (failure === 'Delete pressed' ? 62_000 : 0);
            const now = () => new Date(clockMs);
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                key: `grant:${account.id}`, accountId: account.id, kind: 'purchased', credits: 5_000,
            }));
            const presetId = randomUUID();
            await createHomePreset({ accountId: account.id, presetId });
            const { run: firstRun } = await admitRunForPreset(account.id, presetId);
            const web = createE2bWeb(homeId);
            const onError = vi.fn();
            const wakeReached = Promise.withResolvers<void>();
            const respondToWake = Promise.withResolvers<void>();
            let loseWake = false;
            let refuseWake = false;
            let failStop = false;
            let keyRejected = false;
            const pauseWake = failure === 'Home shuts down' || failure === 'Delete pressed' || failure === 'key rejected';
            const open = () => startHostedPresetWorker({ redisEnabled: false, now, onError, fetch: async (url, init) => {
                const { origin, pathname: path } = new URL(String(url));
                if (keyRejected && origin === 'https://api.e2b.app') return new Response(null, { status: 401 });
                if (refuseWake && ((init?.method === 'GET' && /^\/sandboxes\/sandbox-\d+$/.test(path)) || path.endsWith('/connect'))) {
                    return new Response(null, { status: 401 });
                }
                if (path.endsWith('/connect') && loseWake) {
                    await web.request(url, init);
                    if (pauseWake) {
                        wakeReached.resolve();
                        await respondToWake.promise;
                    }
                    throw new TypeError('wake response lost');
                }
                if (path.endsWith('/pause') && failStop) return new Response(null, { status: 500 });
                return await web.request(url, init);
            } });
            let worker = open();
            try {
                await worker.settled();
                const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
                const readLease = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
                const readMachine = () => db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                const debits = () => db.sandboxCreditEntry.findMany({ where: { accountId: account.id, kind: 'adjustment' }, select: { credits: true } });
                expect(await readLease()).toMatchObject({ status: 'running' });
                await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: now() } });
                clockMs += failure === 'Delete pressed' ? 1000 : 600_000;
                await db.managedMachine.update({ where: { id: managed.id }, data: { desired: 'stop', desiredWhen: 'now' } });
                worker.wake();
                await worker.settled();
                const before = await readLease();
                const beforeWakeDebits = await debits();
                expect(beforeWakeDebits).toHaveLength(1);
                const readRun = (id: string) => db.automationRun.findUniqueOrThrow({ where: { id }, select: { state: true, errorCode: true } });
                if (failure === 'Delete pressed' || failure === 'key rejected') {
                    expect(before.status).toBe('hibernated');
                    loseWake = true;
                    failStop = true;
                    const { run } = await admitRunForPreset(account.id, presetId);
                    worker.wake();
                    await wakeReached.promise;
                    if (failure === 'Delete pressed') {
                        const starting = await readMachine();
                        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                            action: MANAGED_DELETE_ACTION_ID_V1, requestId: randomUUID(), input: { homeId, managedId: managed.id,
                                intent: 'delete', when: 'now', expectedRevision: starting.intentRevision, reviewedDependencies: true },
                        } });
                    } else keyRejected = true;
                    respondToWake.resolve();
                    await worker.settled();
                    loseWake = false;
                    if (failure === 'Delete pressed') {
                        expect(await readMachine()).toMatchObject({ desired: 'delete' });
                        failStop = false;
                        clockMs += 61_000;
                        await vi.waitFor(async () => {
                            emitHostedPresetWake({ kind: 'machine', machineId: managed.enrolledMachineId! });
                            await worker.settled();
                            expect(web.sandboxes.size).toBe(0);
                            expect(await readLease()).toMatchObject({ id: before.id, status: 'settled' });
                            expect(await readRun(run.id)).toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
                        }, { timeout: 20_000 });
                    } else {
                        const { run: otherRun } = await admitRunForPreset(account.id, presetId);
                        worker.wake();
                        await vi.waitFor(async () => {
                            for (const id of [run.id, otherRun.id]) {
                                expect(await readRun(id)).toMatchObject({ state: 'failed', errorCode: 'provider_unavailable' });
                            }
                        }, { timeout: 20_000 });
                        expect(await readLease()).toMatchObject({ id: before.id, status: 'reserved' });
                        expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['running']);
                        keyRejected = false;
                        failStop = false;
                        await vi.waitFor(async () => {
                            emitHostedPresetWake({ kind: 'machine', machineId: managed.enrolledMachineId! });
                            await worker.settled();
                            expect(await readLease()).toMatchObject({ id: before.id, status: 'hibernated' });
                            expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
                        }, { timeout: 20_000 });
                    }
                    expect(await debits()).toEqual(beforeWakeDebits);
                    return;
                }
                expect(before).toMatchObject({ status: 'hibernated', accountId: account.id, teamId: null, settledCredits: 84 });
                expect(await debits()).toEqual([{ credits: -84 }]);

                loseWake = failure !== 'wake refused';
                refuseWake = failure === 'wake refused';
                const retained = failure === 'stop fails' || failure === 'Home shuts down';
                failStop = retained;
                const { run } = await admitRunForPreset(account.id, presetId);
                worker.wake();
                if (failure === 'Home shuts down') {
                    await wakeReached.promise;
                    const stopped = worker.stop();
                    respondToWake.resolve();
                    await stopped;
                } else await worker.settled();

                const held = await readLease();
                expect(held).toMatchObject({ id: before.id, status: retained ? 'reserved' : 'hibernated',
                    accountId: before.accountId, teamId: before.teamId, settledCredits: before.settledCredits, startedAt: null });
                expect(held.fenceToken).not.toBe(before.fenceToken);
                expect(await readMachine()).toMatchObject({ desired: 'stop', desiredWhen: 'now' });
                expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual([retained ? 'running' : 'paused']);
                expect(await debits()).toEqual([{ credits: -84 }]);
                if (!retained) return;

                if (failure === 'stop fails') {
                    refuseWake = true;
                    const awaitingStop = await readMachine();
                    await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                        action: MANAGED_POWER_SET_ACTION_ID_V1, requestId: randomUUID(), input: { homeId, managedId: managed.id,
                            intent: 'start', when: 'now', expectedRevision: awaitingStop.intentRevision },
                    } });
                    await worker.settled();
                    expect(await readMachine()).toMatchObject({ desired: 'stop', desiredWhen: 'now' });
                    expect(await readLease()).toMatchObject({ status: 'reserved', fenceToken: held.fenceToken });
                    refuseWake = false;
                }

                const { run: otherRun } = await admitRunForPreset(account.id, presetId);
                // A restart finds this same hold even past its reservation deadline.
                await worker.stop();
                clockMs = held.expiresAt.getTime() + 1;
                worker = open();
                await worker.settled();
                expect(await readLease()).toMatchObject({ status: 'reserved', fenceToken: held.fenceToken });
                const waitingRuns = await db.automationRun.findMany({ where: { id: { in: [run.id, otherRun.id] } }, select: { state: true } });
                expect(waitingRuns).toEqual([{ state: 'queued' }, { state: 'queued' }]);
                expect(web.state.created).toBe(1);

                failStop = false;
                emitHostedPresetWake({ kind: 'machine', machineId: managed.enrolledMachineId! });
                await worker.settled();
                expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
                expect(await readLease()).toMatchObject({ id: held.id, fenceToken: held.fenceToken, accountId: held.accountId,
                    teamId: held.teamId, status: 'hibernated', settledCredits: 84 });
                expect(await debits()).toEqual([{ credits: -84 }]);
                expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(1);

                loseWake = false;
                emitHostedPresetWake({ kind: 'run', runId: run.id });
                await worker.settled();
                const retry = await readLease();
                expect(retry).toMatchObject({ id: held.id, accountId: held.accountId, teamId: held.teamId, status: 'running' });
                expect(retry.fenceToken).not.toBe(held.fenceToken);
                expect(await readMachine()).toMatchObject({ admittedActionRequestId: run.id });
                expect(web.state.created).toBe(1);
                expect(await debits()).toEqual([{ credits: -84 }]);
            } finally {
                respondToWake.resolve();
                await worker.stop();
            }
        }, 90_000,
    );

    describe('a quiet computer whose Happier is older than the Home\'s', () => {
        const oldFolder = `/root/.happier/cli-dev/versions/local-${'b'.repeat(64)}`, homeFolder = `/root/.happier/cli-dev/versions/local-${'a'.repeat(64)}`;

        /** A running computer of the Home, two minutes quiet, whose daemon reports this Happier. */
        async function createQuietComputer(options: Readonly<{ version?: string; folder?: string; env?: Record<string, string>;
            idleAfterMs?: number;
            answer?: (url: string, init: RequestInit | undefined, next: () => Promise<Response>) => Promise<Response> }> = {}) {
            for (const [key, value] of Object.entries(options.env ?? {})) process.env[key] = value;
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 5_000 }));
            const presetId = randomUUID();
            await createHomePreset({ accountId: account.id, presetId, idleAfterMs: options.idleAfterMs });
            const { run } = await admitRunForPreset(account.id, presetId);
            const web = createE2bWeb(homeId);
            const onError = vi.fn();
            let made = false;
            const worker = startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, onError, fetch: async (url, init) => {
                const next = () => web.request(url, init);
                return made && options.answer ? await options.answer(String(url), init, next) : await next();
            } });
            const said = () => onError.mock.calls.map(([error]) => error?.stack).join('\n');
            await vi.waitFor(async () => {
                expect((await db.hostedSandboxLease.findFirst({ where: { accountId: account.id } }))?.status, said()).toBe('running');
            }, { timeout: 20_000 });
            await worker.settled();
            expect(said()).toBe('');
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const machineId = managed.enrolledMachineId!, idleSince = new Date(Date.now() - 120_000);
            const sandbox = [...web.sandboxes.values()][0]!;
            const report = async (folder: string, activity: Readonly<{ managedActivityKind: string; managedActivityIdleSince: Date | null }>) => {
                await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date(), ...activity,
                    metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux', arch: 'x64', happyCliVersion: options.version ?? '0.3.0',
                        homeDir: '/root', happyHomeDir: '/root/.happier', happyLibDir: folder }) } });
                emitHostedPresetWake({ kind: 'machine', machineId });
            };
            // The new daemon connects and is idle from then on.
            sandbox.guest.daemon.restart = () => report(homeFolder, { managedActivityKind: 'idle', managedActivityIdleSince: new Date() });
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince,
                observation: { ...managed.observation as object, observedAt: idleSince.getTime() } } });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            sandbox.guest.commands.length = 0;
            made = true;
            return { account, managed, machineId, sandbox, web, worker, said, report,
                lease: () => db.hostedSandboxLease.findFirstOrThrow({ where: { accountId: account.id } }),
                restarts: () => sandbox.guest.commands.filter(command => /\bdaemon\b.*\brestart\b/s.test(command)),
                becomeQuiet: async () => {
                    await report(options.folder ?? oldFolder, { managedActivityKind: 'idle', managedActivityIdleSince: idleSince });
                    worker.wake();
                } };
        }
        const isPackage = (url: string) => new URL(url).pathname.startsWith('/v1/runtime/guest-cli/payloads/');

        it.each(['idle', 'busy'] as const)('at the E2B run limit, the Home restarts only a busy computer (%s)', async activity => {
            let nativeEndAt: number | undefined;
            const computer = await createQuietComputer({ idleAfterMs: 3_600_000, folder: homeFolder, answer: async (url, init, next) => {
                const response = await next();
                if (nativeEndAt === undefined || !new URL(url).pathname.match(/^\/sandboxes\/sandbox-1$/u)
                    || init?.method && init.method !== 'GET' || !response.ok) return response;
                return Response.json(Object.assign({}, await response.json(), { endAt: new Date(nativeEndAt).toISOString() }));
            } });
            try {
                // Row 12: E2B's one-hour limit is measured from creation, while the
                // one-hour idle policy starts only after the Workflow has answered.
                const createdAt = computer.managed.createdAt.getTime();
                nativeEndAt = createdAt + 3_600_000;
                const quietSince = new Date(createdAt + 1_431_632);
                vi.setSystemTime(new Date(nativeEndAt - 300_000 + 651));
                computer.web.calls.length = 0;
                await computer.report(homeFolder, {
                    managedActivityKind: activity, managedActivityIdleSince: activity === 'idle' ? quietSince : null,
                });
                await computer.worker.settled();
                expect(computer.said()).toBe('');
                expect(computer.web.calls).toContain('POST /sandboxes/sandbox-1/timeout');
                const power = () => computer.web.calls.filter(call => /\/(?:pause|connect)$/u.test(call));
                if (activity === 'busy') {
                    expect(power()).toEqual(['POST /sandboxes/sandbox-1/pause', 'POST /v2/sandboxes/sandbox-1/connect']);
                    return;
                }
                expect(power()).toEqual([]);

                // The provider may pause earlier than the person's idle deadline.
                computer.sandbox.state = 'paused';
                vi.setSystemTime(new Date(nativeEndAt + 1));
                emitHostedPresetWake({ kind: 'lifecycle' });
                await computer.worker.settled();
                expect(computer.sandbox.state).toBe('paused');
                expect(power()).toEqual([]);
            } finally {
                await computer.worker.stop();
                vi.useRealTimers();
            }
        }, 60_000);

        it('gets the Home\'s Happier before it is stopped, on the included hours it already held', async () => {
            const reachUrl = 'https://reach.example.test';
            const payloadOrigins: string[] = [];
            const computer = await createQuietComputer({ answer: async (url, _init, next) => {
                if (isPackage(url)) payloadOrigins.push(new URL(url).origin);
                return await next();
            } });
            try {
                const owner = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
                delete process.env.HAPPIER_PUBLIC_SERVER_URL;
                expect(await setHomeSettings({ actorAccountId: owner.id, write: {
                    expectedRevision: 0, values: { HAPPIER_PUBLIC_SERVER_URL: reachUrl },
                } })).toMatchObject({ status: 'applied' });
                const { expiresAt } = await computer.lease();
                await computer.becomeQuiet();
                await vi.waitFor(() => expect(computer.sandbox.state, computer.said()).toBe('paused'), { timeout: 20_000 });
                await computer.worker.settled();
                expect(computer.said()).toBe('');
                expect(payloadOrigins).toEqual([reachUrl]);
                expect(computer.restarts()).toHaveLength(1);
                expect(computer.restarts()[0]).not.toContain('service');
                expect(await computer.lease()).toMatchObject({ status: 'hibernated', expiresAt });
            } finally { await computer.worker.stop(); }
        }, 60_000);

        it.each([
            ['runs the Home\'s Happier already', { folder: homeFolder }],
            ['has a newer one than the Home', { version: '99.0.0' }],
            ['has one that a person put there', { folder: '/srv/happier/apps/cli' }],
        ])('is only stopped when it %s', async (_name, options) => {
            const computer = await createQuietComputer(options);
            try {
                await computer.becomeQuiet();
                await vi.waitFor(() => expect(computer.sandbox.state, computer.said()).toBe('paused'), { timeout: 20_000 });
                expect(computer.sandbox.guest.commands).toEqual([]);
                expect(computer.said()).toBe('');
            } finally { await computer.worker.stop(); }
        }, 60_000);

        it('is only stopped when its hours are nearly used up', async () => {
            const computer = await createQuietComputer();
            try {
                await db.hostedSandboxLease.updateMany({ data: { expiresAt: new Date(Date.now() + 60_000) } });
                const { expiresAt } = await computer.lease();
                await computer.becomeQuiet();
                await vi.waitFor(() => expect(computer.sandbox.state, computer.said()).toBe('paused'), { timeout: 20_000 });
                expect(computer.sandbox.guest.commands).toEqual([]);
                expect(await computer.lease()).toMatchObject({ status: 'hibernated', expiresAt });
            } finally { await computer.worker.stop(); }
        }, 60_000);

        it.each(['fails', 'hangs'])('is stopped all the same when the install %s, and the package is not tried again at the next stop', async trouble => {
            let copies = 0;
            const computer = await createQuietComputer({ env: { HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS: '3000' }, answer: async (url, init, next) => {
                if (!isPackage(url)) return await next();
                copies += 1;
                if (trouble === 'fails') return new Response(null, { status: 500 });
                return await new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
            } });
            try {
                await computer.becomeQuiet();
                await vi.waitFor(() => expect(computer.sandbox.state).toBe('paused'), { timeout: 20_000 });
                await computer.worker.settled();
                expect(computer.restarts()).toEqual([]);
                expect(copies).toBe(1);
                // Somebody starts it, and it gets quiet once more.
                await db.managedMachine.update({ where: { id: computer.managed.id }, data: { desired: 'start', desiredWhen: 'now', intentRevision: { increment: 1 } } });
                computer.worker.wake();
                await vi.waitFor(() => expect(computer.sandbox.state).toBe('running'), { timeout: 20_000 });
                await computer.worker.settled();
                const { observation } = await db.managedMachine.findUniqueOrThrow({ where: { id: computer.managed.id } });
                await db.managedMachine.update({ where: { id: computer.managed.id }, data: { observation: { ...observation as object, observedAt: Date.now() - 120_000 } } });
                await computer.becomeQuiet();
                await vi.waitFor(() => expect(computer.sandbox.state).toBe('paused'), { timeout: 20_000 });
                expect(copies).toBe(1);
            } finally { await computer.worker.stop(); }
        }, 90_000);

        it('lets the daemon restart finish after a slow install, and still stops when the new daemon never says that it is idle', async () => {
            const computer = await createQuietComputer({ env: { HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS: '3000' }, answer: async (url, init, next) => {
                if (isPackage(url)) await new Promise(resolve => setTimeout(resolve, 2_000));
                const response = await next();
                init?.signal?.throwIfAborted();
                return response;
            } });
            try {
                let finished = false;
                computer.sandbox.guest.daemon.restart = async () => {
                    await new Promise(resolve => setTimeout(resolve, 2_000));
                    finished = true;
                };
                await computer.becomeQuiet();
                await vi.waitFor(async () => {
                    // It is connected all the time.
                    await db.machine.update({ where: { id: computer.machineId }, data: { active: true, lastActiveAt: new Date() } });
                    expect(computer.sandbox.state, computer.said()).toBe('paused');
                }, { timeout: 20_000, interval: 500 });
                expect(finished).toBe(true);
                expect(computer.said()).toBe('');
            } finally { await computer.worker.stop(); }
        }, 60_000);

        it('is not looked at without pause when the new daemon never knows whether it is idle', async () => {
            const computer = await createQuietComputer({ env: { HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS: '3000' } });
            let sweeps = 0;
            const stopObserving = observeSqliteRequests({ before: ({ model, action }) => { if (model === 'ManagedMachine' && action === 'findMany') sweeps += 1; } });
            try {
                computer.sandbox.guest.daemon.restart = () => computer.report(homeFolder, { managedActivityKind: 'unknown', managedActivityIdleSince: null });
                await computer.becomeQuiet();
                await vi.waitFor(() => expect(computer.restarts(), computer.said()).toHaveLength(1), { timeout: 20_000 });
                // Past the time in which the new daemon had to answer.
                await new Promise(resolve => setTimeout(resolve, 7_000));
                sweeps = 0;
                await new Promise(resolve => setTimeout(resolve, 2_000));
                expect(sweeps).toBeLessThan(5);
                expect(computer.sandbox.state).toBe('running');
                expect(computer.said()).toBe('');
            } finally {
                stopObserving();
                await computer.worker.stop();
            }
        }, 60_000);

        it('stays on for a message that arrives while its daemon restarts', async () => {
            const computer = await createQuietComputer();
            try {
                const { account, machineId, sandbox } = computer;
                const answer = sandbox.guest.daemon.restart!;
                sandbox.guest.daemon.restart = async () => {
                    const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}' } });
                    await db.accessKey.create({ data: { accountId: account.id, machineId, sessionId: session.id, data: '' } });
                    await db.sessionPendingMessage.create({ data: { sessionId: session.id, localId: 'hello', authorAccountId: account.id, messageRole: 'user', position: 1,
                        requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Hello' } } } } });
                    await answer();
                };
                await computer.becomeQuiet();
                await vi.waitFor(() => expect(computer.restarts(), computer.said()).toHaveLength(1), { timeout: 20_000 });
                await computer.worker.settled();
                expect(computer.said()).toBe('');
                expect(sandbox.state).toBe('running');
                await computer.report(homeFolder, { managedActivityKind: 'busy', managedActivityIdleSince: null });
                await computer.worker.settled();
                expect(computer.said()).toBe('');
                expect(sandbox.state).toBe('running');
            } finally { await computer.worker.stop(); }
        }, 60_000);

        it.each(['starts', 'starts and ends'])('keeps its daemon and stays on when work %s while Happier is copied', async work => {
            const computer = await createQuietComputer({ answer: async (url, _init, next) => {
                if (isPackage(url)) {
                    await computer.report(oldFolder, { managedActivityKind: 'busy', managedActivityIdleSince: null });
                    if (work === 'starts and ends') await computer.report(oldFolder, { managedActivityKind: 'idle', managedActivityIdleSince: new Date() });
                }
                return await next();
            } });
            try {
                await computer.becomeQuiet();
                await vi.waitFor(() => expect(computer.sandbox.guest.commands).toContain('installation-public-key'), { timeout: 20_000 });
                await computer.worker.settled();
                expect(computer.restarts()).toEqual([]);
                expect(computer.sandbox.state).toBe('running');
                expect(computer.said()).toBe('');
            } finally { await computer.worker.stop(); }
        }, 60_000);
    });
});
