import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { sealAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { AUTOMATION_SETTINGS_CHANGE_ENTITY_ID } from '@happier-dev/protocol/changes';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { createAutomationRunRetentionRule } from '@/app/retention/rules/automationRunRetentionRule';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { listWorkflowRuns } from '@/app/workflows/workflowRunService';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { inTx } from '@/storage/inTx';
import type { SqlTelemetryAccumulator } from '@/utils/sqlTelemetry';
import { runWithWebLatencySqlTelemetry } from '@/utils/webLatencyTrace';
import { claimAutomationRun } from './automationClaimService';
import { fetchAutomationAccountCurrentnessWitnessTx } from './automationAccountCurrentness';
import { migrateAutomationAccountEncryptionInTx, readAutomationAccountEncryptionMigrationInventoryInTx } from './automationCrudService';
import { failAutomationRun, startAutomationRun, succeedAutomationRun } from './automationRunService';
import { expect, vi } from 'vitest';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';

import { listScheduledComposerItems } from './automationCrudService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { scheduledComposerOccurrenceKey } from './automationRunQueueService';


export async function assertScheduledComposerOccurrence(first: 'press' | 'clock' | 'late-clock'): Promise<void> {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({ data: {
        accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', botPausedAt: BigInt(Date.now()),
    } });
    const automationId = randomUUID();
    const triggerId = randomUUID();
    const scheduledAt = Date.now() + 60_000;
    const machineId = randomUUID();
    await db.machine.create({ data: {
        id: machineId, accountId, installationId: randomUUID(), active: first !== 'clock',
        presenceTransitions: first === 'late-clock' ? JSON.stringify({
            firstConnectedAt: scheduledAt + 1,
            transitions: { v: 1, revision: 1, online: { revision: 1, occurredAt: scheduledAt + 1 }, offline: null },
        }) : null,
        metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const purpose = 'composer-message';
    const payload = {
        automationId, purpose, scopeSessionId: sessionId, name: 'Scheduled item', enabled: true,
        executionRecipe: {
            v: 1, templateVersion: 1, triggerEvidence: null, target: { kind: 'composerMessage' },
            template: { t: 'plain', v: { v: 1, prompt: '', composer: { kind: 'message', sessionId, text: 'send this', meta: {} } } },
        },
        assignments: [{ machineId, enabled: true, priority: 1 }],
        triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true,
            schedule: { kind: 'once', scheduledAt } } }],
    };
    await withAuthenticatedTestApp(automationRoutes, async app => {
        const headers = { 'x-test-user-id': accountId,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        const path = '/v3/automations';
        const list = (suffix = '') => app.inject({ method: 'GET', url: path + suffix, headers });
        const save = () => app.inject({ method: 'POST', url: path, headers, payload });
        const saved = await save();
        expect(saved.statusCode, saved.body).toBe(200);
        const replay = await save();
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toMatchObject({ id: automationId, triggers: [{ id: triggerId }] });
        const purposeQuery = '?purpose=' + purpose + '&scopeSessionId=' + sessionId;
        expect((await list(purposeQuery)).json()).toMatchObject({
            automations: [{ id: automationId, triggers: [{ id: triggerId }], lastRun: null }],
        });
        for (const suffix of ['', '?scope=account_saved', '?scope=account_inline', '?scopeSessionId=' + sessionId]) {
            expect((await list(suffix)).json()).toMatchObject({ automations: [] });
        }

        const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        const press = () => app.inject({ method: 'POST', url: path + '/' + automationId + '/run-now', headers,
            payload: { scheduledOccurrence: { triggerId, triggerRevision: trigger.revision, scheduledFor: scheduledAt } } });
        const clock = () => runAutomationScheduleWorkerPass({ now: new Date(scheduledAt + (first === 'late-clock' ? 3_600_000 : 0)) });
        if (first !== 'press') await clock();
        const pressed = await press();
        expect(pressed.statusCode, pressed.body).toBe(200);
        if (first === 'press') await clock();
        let runs = await db.automationRun.findMany({ where: { automationId } });
        if (first !== 'press') {
            expect(runs).toMatchObject([{ state: 'queued' }]);
            expect(await db.automationRunAssignment.findMany({ where: { runId: runs[0]!.id } }))
                .toMatchObject([{ machineId }]);
        }
        if (first === 'press') {
            expect(runs).toMatchObject([{ state: 'queued' }]);
            const claim = await claimAutomationRun({ accountId, machineId, scope: 'workflow', leaseDurationMs: 60_000 });
            expect(claim.run).toMatchObject({ id: runs[0]!.id, recipeKind: 'composer-v1' });
            if (!claim.run || !claim.accountCurrentness) throw new Error('Expected the saved occurrence to be claimable');
            const auth = { accountId, machineId, runId: claim.run.id, attempt: claim.run.attempt, accountCurrentness: claim.accountCurrentness };
            const start = await startAutomationRun(auth);
            expect(start?.run.state).toBe('running');
            if (!start) throw new Error('Expected to start the claimed occurrence');
            const failed = await failAutomationRun({ ...auth, accountCurrentness: start.accountCurrentness, errorCode: 'session_input_archived' });
            expect(failed?.state).toBe('failed');
            runs = await db.automationRun.findMany({ where: { automationId } });
        }
        expect(runs).toHaveLength(1);
        const [run] = runs;
        expect(run).toMatchObject({ causeScheduledFor: new Date(scheduledAt), workflowCustodyState: null });
        expect(pressed.json()).toMatchObject({ run: { id: run!.id } });
        expect((await list(purposeQuery)).json()).toMatchObject({
            automations: [{ id: automationId, lastRun: { id: run!.id, state: run!.state, reasonCode: run!.errorCode } }],
        });
        expect(await listWorkflowRuns({ accountId, pageByteLimit: 64_000 })).toMatchObject({ runs: [] });
        expect(await listWorkflowRuns({ accountId, attention: 'required', pageByteLimit: 64_000 })).toMatchObject({ runs: [] });
        for (const suffix of ['/runs', '/runs?attention=required']) {
            expect((await list(suffix)).json()).toMatchObject({ runs: [] });
        }
        const row = () => db.automation.findUniqueOrThrow({ where: { id: automationId } });
        if (first !== 'press') {
            expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: accountId, sessionId })).toMatchObject({ ok: true });
            expect((await row()).deletedAt).toBeInstanceOf(Date);
            return;
        }
        const retried = () => app.inject({ method: 'POST', url: path + '/' + automationId + '/run-now', headers,
            payload: { scheduledOccurrence: { triggerId, triggerRevision: trigger.revision, scheduledFor: scheduledAt,
                retryOfRunId: run!.id } } });
        const beforeRetry = Date.now();
        const retry = await retried();
        expect(retry.statusCode, retry.body).toBe(200);
        const retryRun = await db.automationRun.findUniqueOrThrow({ where: { id: retry.json().run.id } });
        expect(retryRun.id).not.toBe(run!.id);
        expect(retryRun.causeScheduledFor?.getTime()).toBeGreaterThanOrEqual(beforeRetry);
        expect(retryRun.causeScheduledFor?.getTime()).toBeLessThanOrEqual(Date.now());
        expect((await retried()).json()).toMatchObject({ run: { id: retryRun.id } });

        const claimRetry = await claimAutomationRun({ accountId, machineId, scope: 'workflow', leaseDurationMs: 60_000 });
        expect(claimRetry.run?.id).toBe(retryRun.id);
        if (!claimRetry.run || !claimRetry.accountCurrentness) throw new Error('Expected to claim the retry');
        const retryAuth = { accountId, machineId, runId: retryRun.id, attempt: claimRetry.run.attempt,
            accountCurrentness: claimRetry.accountCurrentness };
        const startedRetry = await startAutomationRun(retryAuth);
        if (!startedRetry) throw new Error('Expected to start the retry');
        await failAutomationRun({ ...retryAuth, accountCurrentness: startedRetry.accountCurrentness, errorCode: 'session_input_archived' });
        const retryAgain = await app.inject({ method: 'POST', url: path + '/' + automationId + '/run-now', headers,
            payload: { scheduledOccurrence: { triggerId, triggerRevision: trigger.revision, scheduledFor: scheduledAt,
                retryOfRunId: retryRun.id } } });
        expect(retryAgain.statusCode, retryAgain.body).toBe(200);
        expect(retryAgain.json().run.id).not.toBe(retryRun.id);

        const updatedAt = scheduledAt + 60_000;
        const retryTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        const patched = await app.inject({ method: 'PATCH', url: path + '/' + automationId + '/triggers', headers,
            payload: { triggerId, expectedRevision: retryTrigger.revision, enabled: true,
                trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: updatedAt } } } });
        expect(patched.statusCode, patched.body).toBe(200);
        const rearmed = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        expect(rearmed.nextRunAt?.getTime()).toBe(updatedAt);
        expect.soft((await list(purposeQuery)).json()).toMatchObject({
            automations: [{ id: automationId, lastRun: null }],
        });
        const second = await app.inject({ method: 'POST', url: path + '/' + automationId + '/run-now', headers,
            payload: { scheduledOccurrence: { triggerId, triggerRevision: rearmed.revision, scheduledFor: updatedAt } } });
        expect(second.statusCode, second.body).toBe(200);
        const secondRunId: string = second.json().run.id;
        expect(secondRunId).not.toBe(run!.id);
        expect((await list(purposeQuery)).json()).toMatchObject({
            automations: [{ id: automationId, lastRun: { id: secondRunId } }],
        });
        const successItem = { ...payload, automationId: randomUUID(), triggers: [{
            triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: updatedAt + 1 } },
        }] };
        const cancelled = await app.inject({ method: 'DELETE', url: path + '/' + automationId, headers });
        expect(cancelled.statusCode, cancelled.body).toBe(200);
        expect((await row()).deletedAt).toBeInstanceOf(Date);
        expect(await db.automationRun.findUnique({ where: { id: secondRunId } })).toMatchObject({ state: 'cancelled' });
        expect((await list(purposeQuery)).json()).toMatchObject({ automations: [] });

        const cancelledItem = { ...successItem, automationId: randomUUID(), triggers: [{
            ...successItem.triggers[0]!, triggerId: randomUUID(),
        }] };
        const createdToCancel = await app.inject({ method: 'POST', url: path, headers, payload: cancelledItem });
        expect(createdToCancel.statusCode, createdToCancel.body).toBe(200);
        const cancellationTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: cancelledItem.triggers[0]!.triggerId } });
        const pressedToCancel = await app.inject({ method: 'POST', url: path + '/' + cancelledItem.automationId + '/run-now',
            headers, payload: { scheduledOccurrence: { triggerId: cancellationTrigger.id, triggerRevision: cancellationTrigger.revision,
                scheduledFor: updatedAt + 1 } } });
        expect(pressedToCancel.statusCode, pressedToCancel.body).toBe(200);
        const cancelledUnchanged = await app.inject({ method: 'DELETE', url: path + '/' + cancelledItem.automationId, headers });
        expect(cancelledUnchanged.statusCode, cancelledUnchanged.body).toBe(200);
        expect(await db.automationRun.findUnique({ where: { id: pressedToCancel.json().run.id } }))
            .toMatchObject({ state: 'cancelled' });

        const createdSuccess = await app.inject({ method: 'POST', url: path, headers, payload: successItem });
        expect(createdSuccess.statusCode, createdSuccess.body).toBe(200);
        const successTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: successItem.triggers[0]!.triggerId } });
        const pressedSuccess = await app.inject({ method: 'POST', url: path + '/' + successItem.automationId + '/run-now', headers,
            payload: { scheduledOccurrence: { triggerId: successTrigger.id, triggerRevision: successTrigger.revision, scheduledFor: updatedAt + 1 } } });
        expect(pressedSuccess.statusCode, pressedSuccess.body).toBe(200);
        const claim = await claimAutomationRun({ accountId, machineId, scope: 'workflow', leaseDurationMs: 60_000 });
        if (!claim.run || !claim.accountCurrentness) throw new Error('Expected to claim the second saved item');
        expect(claim.run.id).toBe(pressedSuccess.json().run.id);
        const auth = { accountId, machineId, runId: claim.run.id, attempt: claim.run.attempt, accountCurrentness: claim.accountCurrentness };
        const start = await startAutomationRun(auth);
        if (!start) throw new Error('Expected to start the second saved item');
        const success = await succeedAutomationRun({ ...auth, accountCurrentness: start.accountCurrentness });
        expect(success).toMatchObject({ state: 'succeeded' });
        expect(await db.automation.findUnique({ where: { id: successItem.automationId } })).toMatchObject({ deletedAt: expect.any(Date) });
        vi.setSystemTime(new Date(updatedAt + 2));
        try {
            const replaySave = (body: typeof successItem, owner = accountId) => app.inject({
                method: 'POST', url: path, headers: { ...headers, 'x-test-user-id': owner }, payload: body,
            });
            const completedReplay = await replaySave(successItem);
            expect(completedReplay.statusCode, completedReplay.body).toBe(200);
            expect(completedReplay.json()).toMatchObject({ id: successItem.automationId });
            const cancelledReplay = await replaySave(cancelledItem);
            expect.soft(cancelledReplay.statusCode, cancelledReplay.body).toBe(409);
            expect.soft(cancelledReplay.json()).toMatchObject({ error: 'automation_create_conflict' });

            const alternateMachineId = randomUUID();
            await db.machine.create({ data: {
                id: alternateMachineId, accountId, installationId: randomUUID(), active: true,
                metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            } });
            const differentComputerReplay = await replaySave({
                ...successItem, assignments: [{ ...successItem.assignments[0]!, machineId: alternateMachineId }],
            });
            expect.soft(differentComputerReplay.statusCode, differentComputerReplay.body).toBe(409);
            expect.soft(differentComputerReplay.json()).toMatchObject({ error: 'automation_create_conflict' });
            const addedComputerReplay = await replaySave({
                ...successItem, assignments: [...successItem.assignments, { ...successItem.assignments[0]!, machineId: alternateMachineId }],
            });
            expect.soft(addedComputerReplay.statusCode, addedComputerReplay.body).toBe(409);
            expect.soft(addedComputerReplay.json()).toMatchObject({ error: 'automation_create_conflict' });

            const successTemplate = successItem.executionRecipe.template.v;
            const mismatchedReplay = await replaySave({ ...successItem, executionRecipe: { ...successItem.executionRecipe,
                template: { t: 'plain', v: { ...successTemplate, composer: { ...successTemplate.composer, text: 'Different content' } } },
            } });
            expect(mismatchedReplay.statusCode, mismatchedReplay.body).toBe(409);
            const other = await db.account.create({ data: { encryptionMode: 'plain' } });
            expect((await replaySave(successItem, other.id)).statusCode).toBe(409);
            expect(await db.automationRun.count({ where: { automationId: successItem.automationId } })).toBe(1);
            expect(await db.automation.findUnique({ where: { id: successItem.automationId } }))
                .toMatchObject({ deletedAt: expect.any(Date) });
            expect((await list(purposeQuery)).json()).toMatchObject({ automations: [] });
        } finally {
            vi.useRealTimers();
        }
    });
}

export async function assertScheduledComposerSelectionAndMigration(): Promise<void> {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId, installationId: randomUUID(),
        metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const composer = { kind: 'sessionStart', destination: 'newSession', input: {
        executionTarget: { serverId: 'server-1', machineId },
        directory: { kind: 'path', path: '/workspace/project' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        initialInput: { text: 'Start work' },
    } } as const;
    const recipe = (templateVersion: number, template: { t: 'plain'; v: { v: 1; prompt: string; composer: typeof composer } } | { t: 'encrypted'; c: string }) => ({
        v: 1, templateVersion, triggerEvidence: null, target: { kind: 'composerSessionStart' }, template,
    });
    const plainTemplate = { t: 'plain', v: { v: 1, prompt: '', composer } } as const;
    await withAuthenticatedTestApp(automationRoutes, async app => {
        const headers = { 'x-test-user-id': accountId,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        const purpose = 'composer-session-start';
        const scheduledAt = Date.now() + 60_000;
        const ids: string[] = [];
        for (let i = 19; i >= 0; i--) {
            const automationId = randomUUID();
            const saved = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                automationId, purpose, name: 'Scheduled item', enabled: true, executionRecipe: recipe(1, plainTemplate),
                assignments: [{ machineId, enabled: true }],
                triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'once', scheduledAt: scheduledAt + i } } }],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            ids.unshift(automationId);
        }
        const counts = [];
        for (const limit of [2, 20]) {
            const telemetry: SqlTelemetryAccumulator = { sqlCount: 0, ormCount: 0, txCount: 0, shapes: new Map() };
            const listed = await runWithWebLatencySqlTelemetry(telemetry, () => listScheduledComposerItems({ accountId, purpose, limit }));
            counts.push(telemetry.sqlCount);
            expect(listed.items.map(item => item.definition.id)).toEqual(ids.slice(0, limit));
            if (limit === 2) {
                const next = await listScheduledComposerItems({ accountId, purpose, limit, cursor: listed.nextCursor! });
                expect(next.items.map(item => item.definition.id)).toEqual(ids.slice(2, 4));
            }
        }
        expect(counts[0]).toBeGreaterThan(0);
        expect(counts[1]).toBe(counts[0]);
        const inventory = await inTx(tx => readAutomationAccountEncryptionMigrationInventoryInTx({ tx, accountId }));
        expect(inventory.templates.map(row => row.automationId).sort()).toEqual([...ids].sort());
        const convert = (expectedTemplateVersion: number, toMode: 'plain' | 'e2ee', template: Parameters<typeof recipe>[1]) => inTx(tx =>
            migrateAutomationAccountEncryptionInTx({ tx, accountId, toMode, directive: {
                action: 'migrate', runs: [], templates: ids.map(automationId => ({ automationId, expectedTemplateVersion,
                    templateCiphertext: JSON.stringify(recipe(expectedTemplateVersion + 1, template)), triggerDefinitionEnvelopes: [] })),
            } }));
        await expect(convert(1, 'e2ee', { t: 'encrypted', c: 'account-key-composer-template' })).resolves.toEqual({ status: 'applied' });
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        expect((await listScheduledComposerItems({ accountId, purpose, limit: 20 })).items.map(item => item.definition.id)).toEqual(ids);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownSession = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const otherSession = await db.session.create({ data: { accountId: other.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const detail = 'private-attachment.txt';
        const failed = await Promise.all(ids.map(async (automationId, i) => {
            const trigger = await db.automationTrigger.findFirstOrThrow({ where: { automationId } });
            const id = randomUUID();
            const errorMessage = JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: 'e2ee', correspondence: { automationId, runId: id }, detail,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                material: { type: 'legacy', secret: new Uint8Array(32).fill(17) },
                randomBytes: size => Buffer.alloc(size, i),
            }));
            return db.automationRun.create({ data: {
                id, automationId, accountId, triggerId: trigger.id, causeTriggerRevision: trigger.revision,
                causeTriggerKind: 'schedule', causeOccurredAt: new Date(scheduledAt), causeScheduledFor: new Date(scheduledAt),
                occurrenceKey: scheduledComposerOccurrenceKey({ automationId, triggerId: trigger.id, triggerRevision: trigger.revision, scheduledFor: scheduledAt }),
                state: 'failed', scheduledAt: new Date(scheduledAt), dueAt: new Date(scheduledAt),
                errorCode: 'scheduled_attachment_unavailable', errorMessage,
                producedSessionId: i === 0 ? ownSession.id : i === 1 ? otherSession.id : null,
            } });
        }));
        const failedCounts = [];
        for (const limit of [2, 20]) {
            const telemetry: SqlTelemetryAccumulator = { sqlCount: 0, ormCount: 0, txCount: 0, shapes: new Map() };
            const page = await runWithWebLatencySqlTelemetry(telemetry, () => listScheduledComposerItems({ accountId, purpose, limit }));
            expect(page.items.map(row => row.lastRun?.id)).toEqual(failed.slice(0, limit).map(run => run.id));
            failedCounts.push(telemetry.sqlCount);
        }
        expect(failedCounts[0]).toBeGreaterThan(0);
        expect(failedCounts[1]).toBe(failedCounts[0]);
        const listing = await app.inject({ method: 'GET', url: '/v3/automations?purpose=' + purpose + '&limit=20', headers });
        expect(listing.statusCode, listing.body).toBe(200);
        expect(listing.body).not.toContain(detail);
        expect(listing.body).not.toContain(otherSession.id);
        expect(listing.json().automations.map((item: { lastRun: unknown }) => item.lastRun)).toMatchObject(failed.map((run, i) => ({
            id: run.id, state: 'failed', errorDetailEnvelope: run.errorMessage,
            producedSessionId: i === 0 ? ownSession.id : null,
        })));
        await db.automationRun.deleteMany({ where: { id: { in: failed.map(run => run.id) } } });
        await expect(convert(2, 'plain', plainTemplate)).resolves.toEqual({ status: 'applied' });
        const restored = await listScheduledComposerItems({ accountId, purpose, limit: 20 });
        expect(restored.items.map(item => item.definition.id)).toEqual(ids);
        for (const { definition } of restored.items) {
            expect(JSON.parse(definition.templateCiphertext)).toMatchObject({ template: plainTemplate });
        }
    });
}


export async function assertScheduledMessageMutation(
    change: 'time' | 'text' | 'delete',
    first: 'mutation' | 'claim',
): Promise<void> {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId, installationId: randomUUID(),
        metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const automationId = randomUUID();
    const triggerId = randomUUID();
    const scheduledAt = Date.now() + 60_000;
    const recipe = (templateVersion: number, text: string, time = scheduledAt) => ({
        v: 1, templateVersion, triggerEvidence: null, target: { kind: 'composerMessage' },
        template: { t: 'plain', v: { v: 1, prompt: '', composer: { kind: 'message', sessionId, text,
            meta: { scheduledSend: { scheduledAt: time, timezone: 'UTC' } } } } },
    });
    await withAuthenticatedTestApp(automationRoutes, async app => {
        const headers = { 'x-test-user-id': accountId,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        const path = '/v3/automations/' + automationId;
        const triggerInput = (time: number) => ({ kind: 'schedule', schedule: { kind: 'once', scheduledAt: time } });
        const saved = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
            automationId, purpose: 'composer-message', scopeSessionId: sessionId,
            name: 'Scheduled item', enabled: true, executionRecipe: recipe(1, 'original'),
            assignments: [{ machineId, enabled: true }], triggers: [{ triggerId, trigger: { ...triggerInput(scheduledAt), enabled: true } }],
        } });
        expect(saved.statusCode, saved.body).toBe(200);
        const beforeTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        const pressed = await app.inject({ method: 'POST', url: path + '/run-now', headers, payload: {
            scheduledOccurrence: { triggerId, triggerRevision: beforeTrigger.revision, scheduledFor: scheduledAt },
        } });
        expect(pressed.statusCode, pressed.body).toBe(200);
        const runId: string = pressed.json().run.id;
        const claim = () => claimAutomationRun({ accountId, machineId, scope: 'workflow', leaseDurationMs: 60_000 });
        const definition = () => db.automation.findUniqueOrThrow({ where: { id: automationId } });
        const trigger = () => db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        const before = await definition();
        const spent = await trigger();
        const run = () => db.automationRun.findUniqueOrThrow({ where: { id: runId } });
        const newTime = scheduledAt + 60_000;
        const mutate = () => change === 'delete'
            ? app.inject({ method: 'DELETE', url: path, headers })
            : change === 'time'
                ? app.inject({ method: 'PUT', url: path, headers, payload: {
                    expectedTemplateVersion: before.templateVersion, name: before.name, description: before.description,
                    enabled: true, assignments: [{ machineId, enabled: true }],
                    executionRecipe: recipe(before.templateVersion + 1, 'original', newTime),
                    triggers: [{ kind: 'existing', triggerId, expectedRevision: spent.revision, enabled: true, trigger: triggerInput(newTime) }],
                    removedTriggers: [],
                } })
                : app.inject({ method: 'PATCH', url: path, headers, payload: {
                    expectedTemplateVersion: before.templateVersion, executionRecipe: recipe(before.templateVersion + 1, 'edited'),
                } });
        if (first === 'claim') {
            expect((await claim()).run?.id).toBe(runId);
            const claimedDefinition = await definition();
            const claimedTrigger = await trigger();
            const claimedRun = await run();
            expect(claimedRun.state).toBe('claimed');
            const refused = await mutate();
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toMatchObject({ error: 'scheduled_message_claimed' });
            expect(await definition()).toEqual(claimedDefinition);
            expect(await trigger()).toEqual(claimedTrigger);
            expect(await run()).toEqual(claimedRun);
            return;
        }

        const changed = await mutate();
        expect(changed.statusCode, changed.body).toBe(200);
        expect(await db.automationRun.findUnique({ where: { id: runId } })).toMatchObject({ state: 'cancelled' });
        if (change === 'time') {
            expect(await trigger()).toMatchObject({ nextRunAt: new Date(newTime), scheduledAt: new Date(newTime) });
            expect(JSON.parse((await definition()).templateCiphertext)).toEqual(recipe(before.templateVersion + 1, 'original', newTime));
        } else if (change === 'text') {
            expect(JSON.parse((await definition()).templateCiphertext)).toEqual(recipe(before.templateVersion + 1, 'edited'));
            expect(await trigger()).toMatchObject({ nextRunAt: new Date(scheduledAt), scheduledAt: new Date(scheduledAt) });
        } else {
            expect((await definition()).deletedAt).toBeInstanceOf(Date);
        }
        expect((await claim()).run).toBeNull();
    });
}


function scheduledStartRecipe(machineId: string) {
    return {
        v: 1, templateVersion: 1, triggerEvidence: null, target: { kind: 'composerSessionStart' },
        template: { t: 'plain', v: { v: 1, prompt: '', composer: { kind: 'sessionStart', destination: 'newSession', input: {
            executionTarget: { serverId: 'server-1', machineId },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            initialInput: { text: 'Start work' },
        } } } },
    };
}

export async function assertScheduledComposerAfterHomeRestart(first: 'press' | 'clock'): Promise<void> {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({ data: {
        accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
    } });
    const machineId = randomUUID();
    await db.machine.create({ data: {
        id: machineId, accountId, installationId: randomUUID(), active: true,
        metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const dueWhileHomeWasDown = Math.floor(performance.timeOrigin) - 60_000;
    const afterRestart = Math.ceil(performance.timeOrigin) + 60_000;
    const nextDue = afterRestart + 60_000;

    await withAuthenticatedTestApp(automationRoutes, async app => {
        const headers = { 'x-test-user-id': accountId,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        const path = '/v3/automations';
        const save = async (scheduledAt: number, definition: Record<string, unknown>) => {
            const automationId = randomUUID();
            const triggerId = randomUUID();
            const saved = await app.inject({ method: 'POST', url: path, headers, payload: {
                automationId, name: 'Scheduled item', enabled: true, ...definition,
                assignments: [{ machineId, enabled: true }],
                triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } } }],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            const { revision } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
            return { automationId, scheduledOccurrence: {
                triggerId, triggerRevision: revision, scheduledFor: scheduledAt,
            } };
        };
        const press = async (item: Awaited<ReturnType<typeof save>>, retryOfRunId?: string) => {
            const pressed = await app.inject({ method: 'POST', url: path + '/' + item.automationId + '/run-now', headers,
                payload: { scheduledOccurrence: { ...item.scheduledOccurrence, retryOfRunId } } });
            expect(pressed.statusCode, pressed.body).toBe(200);
            return pressed.json().run;
        };
        const list = async (purposeQuery: string) => {
            const response = await app.inject({ method: 'GET', url: path + '?purpose=' + purposeQuery, headers });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        try {
            vi.setSystemTime(new Date(dueWhileHomeWasDown - 60_000));
            const startDefinition = { purpose: 'composer-session-start', executionRecipe: scheduledStartRecipe(machineId) };
            const oldStart = await save(dueWhileHomeWasDown, startDefinition);
            const nextStart = await save(nextDue, startDefinition);
            const message = await save(dueWhileHomeWasDown, {
                purpose: 'composer-message', scopeSessionId: sessionId,
                executionRecipe: {
                    v: 1, templateVersion: 1, triggerEvidence: null, target: { kind: 'composerMessage' },
                    template: { t: 'plain', v: { v: 1, prompt: '', composer: { kind: 'message', sessionId, text: 'send this', meta: {} } } },
                },
            });
            vi.setSystemTime(new Date(afterRestart));
            const clock = () => runAutomationScheduleWorkerPass({ now: new Date() });
            const messageList = () => list('composer-message&scopeSessionId=' + sessionId);
            if (first === 'clock') {
                await clock();
                expect(await messageList()).toMatchObject({
                    automations: [{ id: message.automationId, lastRun: { state: 'queued' } }],
                });
            }
            const originalStart = await press(oldStart);
            const originalMessage = await press(message);
            if (first === 'press') await clock();

            expect(originalStart).toMatchObject({ state: 'missed' });
            expect(await list('composer-session-start')).toMatchObject({
                automations: expect.arrayContaining([expect.objectContaining({
                    id: oldStart.automationId,
                    lastRun: expect.objectContaining({
                        id: originalStart.id, state: 'missed', reasonCode: 'machine_presence_at_due_unavailable',
                    }),
                })]),
            });
            expect(originalMessage).toMatchObject({ state: 'queued' });
            expect(await press(message)).toMatchObject({ id: originalMessage.id, state: 'queued' });
            expect(await messageList()).toMatchObject({
                automations: [{ id: message.automationId, lastRun: { id: originalMessage.id, state: 'queued' } }],
            });

            const claim = () => claimAutomationRun({ accountId, machineId, scope: 'workflow', leaseDurationMs: 60_000 });
            const claimedMessage = await claim();
            expect(claimedMessage.run?.id).toBe(originalMessage.id);
            if (!claimedMessage.run || !claimedMessage.accountCurrentness) throw new Error('Expected to claim the late message');
            const auth = { accountId, machineId, runId: claimedMessage.run.id, attempt: claimedMessage.run.attempt,
                accountCurrentness: claimedMessage.accountCurrentness };
            const started = await startAutomationRun(auth);
            if (!started) throw new Error('Expected to start the late message');
            expect(await succeedAutomationRun({ ...auth, accountCurrentness: started.accountCurrentness }))
                .toMatchObject({ state: 'succeeded' });

            const retry = await press(oldStart, originalStart.id);
            expect(retry).toMatchObject({ state: 'queued' });
            expect(retry.id).not.toBe(originalStart.id);
            const claimedRetry = await claim();
            expect(claimedRetry.run).toMatchObject({ id: retry.id, attempt: 1 });
            expect(claimedRetry.run).not.toHaveProperty('composerBirthRecoveryOnly');

            vi.setSystemTime(new Date(nextDue));
            await clock();
            expect(await list('composer-session-start')).toMatchObject({
                automations: expect.arrayContaining([expect.objectContaining({
                    id: nextStart.automationId, lastRun: expect.objectContaining({ state: 'queued' }),
                })]),
            });
        } finally {
            vi.useRealTimers();
        }
    });
}

export async function assertScheduledStartAfterLeaseExpiry(
    presence: 'offline-at-due' | 'reconnected' | 'unchanged',
): Promise<void> {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const presentAtDue = presence !== 'offline-at-due';
    const machineId = randomUUID();
    const installationId = randomUUID();
    const scheduledAt = Date.now() + 60_000;
    const began = { revision: 1, occurredAt: scheduledAt - 60_000 };
    await db.machine.create({ data: { id: machineId, accountId, installationId, active: presentAtDue,
        presenceTransitions: JSON.stringify({ firstConnectedAt: began.occurredAt, transitions: {
            v: 1, revision: presentAtDue ? 1 : 2, online: began,
            offline: presentAtDue ? null : { revision: 2, occurredAt: scheduledAt - 1000 },
        } }),
        metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const automationId = randomUUID();
    const triggerId = randomUUID();
    await withAuthenticatedTestApp(app => registerAutomationV3Routes(app, {
        verifyPublisher: async ({ expectedMachineId }) => expectedMachineId === machineId
            ? { machineId, installationId, requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) }
            : null,
    }), async app => {
        const headers = { 'x-test-user-id': accountId,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        const path = '/v3/automations/' + automationId;
        const saved = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
            automationId, purpose: 'composer-session-start', name: 'Scheduled item', enabled: true,
            executionRecipe: scheduledStartRecipe(machineId),
            assignments: [{ machineId, enabled: true }],
            triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } } }],
        } });
        expect(saved.statusCode, saved.body).toBe(200);
        const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        const reconnectedAt = scheduledAt + 2 * 60 * 60_000;
        try {
            vi.setSystemTime(new Date(scheduledAt));
            await runAutomationScheduleWorkerPass({ now: new Date(scheduledAt) });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId } });
            expect(run.state).toBe(presentAtDue ? 'queued' : 'missed');
            const workerPost = (suffix: string, payload: Record<string, unknown>) => app.inject({
                method: 'POST', url: '/v3/automations/runs/' + suffix, headers, payload: { machineId, ...payload },
            });
            const claim = async () => {
                const response = await workerPost('claim', { scope: 'workflow', leaseDurationMs: 60_000 });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().run;
            };
            if (presentAtDue) {
                const first = await claim();
                expect(first).toMatchObject({ id: run.id, attempt: 1 });
                expect(first).not.toHaveProperty('composerBirthRecoveryOnly');
            } else {
                const rescheduledAt = reconnectedAt + 60_000;
                const changed = await app.inject({ method: 'PATCH', url: path + '/triggers', headers, payload: {
                    triggerId, expectedRevision: trigger.revision, enabled: true,
                    trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: rescheduledAt } },
                } });
                expect(changed.statusCode, changed.body).toBe(200);
                const open = await app.inject({ method: 'GET', url: '/v3/automations?purpose=composer-session-start', headers });
                expect.soft(open.json()).toMatchObject({ automations: [{ id: automationId, lastRun: null }] });
                const rearmed = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
                const press = await app.inject({ method: 'POST', url: path + '/run-now', headers, payload: {
                    scheduledOccurrence: { triggerId, triggerRevision: rearmed.revision, scheduledFor: rescheduledAt },
                } });
                expect(press.statusCode, press.body).toBe(200);
                expect(await db.automationRun.count({ where: { triggerId, causeTriggerRevision: rearmed.revision } })).toBe(1);
                return;
            }
            vi.setSystemTime(new Date(reconnectedAt));
            if (presence === 'reconnected') {
                await db.machine.update({ where: { id: machineId }, data: { active: true,
                    presenceTransitions: JSON.stringify({ firstConnectedAt: began.occurredAt, transitions: {
                        v: 1, revision: 3, online: { revision: 3, occurredAt: reconnectedAt },
                        offline: { revision: 2, occurredAt: scheduledAt + 1000 },
                    } }) } });
            }
            const reclaimed = await claim();
            expect.soft(reclaimed).toMatchObject({ id: run.id, attempt: 2, composerBirthRecoveryOnly: true });

            const accountCurrentness = await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, accountId));
            const started = await workerPost(run.id + '/start', { attempt: reclaimed.attempt, accountCurrentness });
            expect(started.statusCode, started.body).toBe(200);
            const failed = await workerPost(run.id + '/fail', {
                attempt: reclaimed.attempt, accountCurrentness: started.json().accountCurrentness, errorCode: 'schedule_time_passed',
            });
            expect(failed.statusCode, failed.body).toBe(200);
            const open = await app.inject({ method: 'GET', url: '/v3/automations?purpose=composer-session-start', headers });
            expect(open.json()).toMatchObject({ automations: [{
                id: automationId, lastRun: { id: run.id, state: 'failed', reasonCode: 'schedule_time_passed' },
            }] });

            const retry = await app.inject({ method: 'POST', url: path + '/run-now', headers, payload: {
                scheduledOccurrence: { triggerId, triggerRevision: trigger.revision, scheduledFor: scheduledAt, retryOfRunId: run.id },
            } });
            expect(retry.statusCode, retry.body).toBe(200);
            const next = await db.automationRun.findUniqueOrThrow({ where: { id: retry.json().run.id } });
            expect(next.id).not.toBe(run.id);
            expect(next.causeScheduledFor?.getTime()).toBe(reconnectedAt);
            const retryClaim = await claim();
            expect(retryClaim?.id).toBe(next.id);
            vi.setSystemTime(new Date(reconnectedAt + 120_000));
            await db.machine.update({ where: { id: machineId }, data: {
                presenceTransitions: JSON.stringify({ firstConnectedAt: began.occurredAt, transitions: {
                    v: 1, revision: 5, online: { revision: 5, occurredAt: Date.now() },
                    offline: { revision: 4, occurredAt: reconnectedAt + 1000 },
                } }),
            } });
            const retryReclaim = await claim();
            expect(retryReclaim).toMatchObject({ id: next.id, attempt: 2 });
            expect(retryReclaim).not.toHaveProperty('composerBirthRecoveryOnly');
        } finally {
            vi.useRealTimers();
        }
    });
}

export async function assertExactWorkerAssignmentDeletion(): Promise<void> {
    async function createOwner() {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: {
            accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
        } });
        const installationId = randomUUID();
        const { id: machineId } = await db.machine.create({ data: {
            id: randomUUID(), accountId, installationId, active: true,
            metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        } });
        const headers = { 'x-test-user-id': accountId,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        return { accountId, machineId, installationId, sessionId, headers };
    }
    const owner = await createOwner();
    const other = await createOwner();
    await withAuthenticatedTestApp(app => registerAutomationV3Routes(app, {
        verifyPublisher: async ({ accountId, expectedMachineId }) =>
            accountId === owner.accountId && expectedMachineId === owner.machineId
                ? { machineId: owner.machineId, installationId: owner.installationId,
                    requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) }
                : null,
    }), async app => {
        const path = '/v3/automations';
        async function createAndCancel(account: Awaited<ReturnType<typeof createOwner>>) {
            const automationId = randomUUID();
            const saved = await app.inject({ method: 'POST', url: path, headers: account.headers, payload: {
                automationId, purpose: 'composer-message', scopeSessionId: account.sessionId, name: 'Scheduled item', enabled: true,
                executionRecipe: {
                    v: 1, templateVersion: 1, triggerEvidence: null, target: { kind: 'composerMessage' },
                    template: { t: 'plain', v: { v: 1, prompt: '', composer: { kind: 'message',
                        sessionId: account.sessionId, text: 'send this', meta: {} } } },
                },
                assignments: [{ machineId: account.machineId, enabled: true, priority: 1 }],
                triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } }],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            const cancelled = await app.inject({ method: 'DELETE', url: path + '/' + automationId, headers: account.headers });
            expect(cancelled.statusCode, cancelled.body).toBe(200);
            return automationId;
        }
        const ownId = await createAndCancel(owner);
        const foreignId = await createAndCancel(other);
        const exact = (automationId: string, reader = owner) => app.inject({
            method: 'GET', url: path + '/worker/assignments',
            query: { automationId, machineId: owner.machineId }, headers: reader.headers,
        });
        async function read(automationId: string) {
            const response = await exact(automationId);
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        }
        expect((await exact(ownId, other)).statusCode).toBe(401);
        const unknownId = randomUUID();
        expect(await read(unknownId)).toEqual({ assignments: [] });
        expect(await read(foreignId)).toEqual({ assignments: [] });
        const settings = await app.inject({ method: 'PUT', url: path + '/settings', headers: owner.headers,
            payload: { runRetention: 'keepForever' } });
        expect(settings.statusCode, settings.body).toBe(200);
        expect(await db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId: owner.accountId, kind: 'automation', entityId: AUTOMATION_SETTINGS_CHANGE_ENTITY_ID,
        } } })).not.toBeNull();
        expect(await read(AUTOMATION_SETTINGS_CHANGE_ENTITY_ID)).toEqual({ assignments: [] });

        expect(await db.automation.findUnique({ where: { id: ownId } })).toMatchObject({ deletedAt: expect.any(Date) });
        const beforeRetention = await read(ownId);
        await createAutomationRunRetentionRule().run({
            policy: readRetentionPolicyFromEnv({}), batchSize: 100, maxDeletesPerRulePerRun: 100, dryRun: false, now: new Date(),
        });
        expect(await db.automation.findMany({ where: { id: { in: [ownId, foreignId] } } })).toEqual([]);
        expect(await read(foreignId)).toEqual({ assignments: [] });
        expect([beforeRetention, await read(ownId)]).toEqual([
            { assignments: [], deleted: true },
            { assignments: [], deleted: true },
        ]);
    });
}
