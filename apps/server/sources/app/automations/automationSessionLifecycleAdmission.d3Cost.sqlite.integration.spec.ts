import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AutomationRunCauseSchema, AutomationTriggerIdSchema, SessionTurnFactsV1Schema, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol';
import { projectAutomationSessionLifecycleStructuralTrigger, type AutomationSessionLifecycleTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';

import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { admitSessionLifecycleAutomationRunsTx } from './automationSessionLifecycleAdmission';
import { encodeAutomationRunCause } from './automationRunCauseCodec';
import { encodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';
import { readAutomationSessionLifecycleCandidatesInTx } from './automationSessionLifecycleSubjects';

describe('D3 session lifecycle admission cost boundaries (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-d3-lock-chain-',
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' },
        });
    }, 120_000);

    afterEach(async () => {
        await db.automationRun.deleteMany();
        await db.sessionTurn.deleteMany();
        await db.automationTrigger.deleteMany();
        await db.automationAssignment.deleteMany();
        await db.automation.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness?.close();
        vi.unstubAllEnvs();
    });

    async function sourceFixture() {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}', active: true } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        return { account, machine, session, sourceSession: {
            id: session.id, accountId: account.id, projectKey: null, runtimeMachineTarget: null, launchProfileDigest: null,
        } };
    }

    function recipe() {
        const value = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: { t: 'plain', v: { workspace: { directory: '/tmp/d3-lock-chain' }, executionTarget: { kind: 'session' } } },
        });
        if (value.kind !== 'available') throw new Error('Recipe unavailable');
        return value.serialized;
    }

    async function trigger(params: Readonly<{
        accountId: string;
        machineId: string;
        sessionId: string;
        definition: AutomationSessionLifecycleTrigger;
        scoped: boolean;
    }>) {
        const automation = await db.automation.create({ data: {
            accountId: params.accountId, name: 'D3 cost trigger', enabled: true, targetType: null,
            templateVersion: 1, workflowDefinitionId: 'builtin:keep-going', templateCiphertext: recipe(),
            ...(params.scoped ? { scopeSessionId: params.sessionId } : {}),
            assignments: { create: { machineId: params.machineId, enabled: true, priority: 0 } },
        } });
        const id = AutomationTriggerIdSchema.parse(randomUUID());
        const lifecycle = encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(params.definition));
        const attached = await db.automationTrigger.create({ data: {
            id, automationId: automation.id, kind: 'sessionLifecycle', enabled: true, revision: 1,
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, automationId: automation.id, triggerId: id, triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                definition: params.definition,
            })),
            ...lifecycle,
        } });
        return { automation, attached };
    }

    async function inProgressTurn(params: Readonly<{ sessionId: string; turnId: string; originRunId?: string }>) {
        const now = BigInt(Date.now());
        await db.sessionTurn.create({ data: {
            sessionId: params.sessionId, turnId: params.turnId,
            initiator: params.originRunId === undefined ? 'user' : 'workflow',
            workDepth: params.originRunId === undefined ? 0 : 1,
            status: 'in_progress', startedAt: now, updatedAt: now,
            ...(params.originRunId === undefined ? {} : {
                workflowInvocationJson: JSON.stringify({ runId: params.originRunId, invocationRecordId: 'attention-step' }),
            }),
        } });
    }

    it('D3 N3 derives lock targets from decoded matches, preserves terminal expiry, and rejects a newer locked revision', async () => {
        const current = await sourceFixture();
        const serverId = await getOrCreateServerIdentityId();
        const turnId = randomUUID();
        await inProgressTurn({ sessionId: current.session.id, turnId });
        const scoped = (definition: AutomationSessionLifecycleTrigger) => trigger({
            accountId: current.account.id, machineId: current.machine.id, sessionId: current.session.id, scoped: true, definition,
        });
        const blocked = await scoped({
            kind: 'sessionLifecycle', subject: { kind: 'session', serverId, sessionId: current.session.id },
            events: ['userActionRequired'], policy: { kind: 'nextMatches', count: 1 },
            filter: { v: 1, all: [{ field: '/attentionKind', op: 'eq', value: 'blocked' }] },
        });
        const expiring = await scoped({
            kind: 'sessionLifecycle', subject: { kind: 'session', serverId, sessionId: current.session.id },
            events: ['parentTurnFailed'], policy: { kind: 'currentTurn', sourceTurnId: turnId },
        });
        const observeLockBoundary = async <T>(run: () => Promise<T>) => {
            let noOpUpdates = 0;
            let rereads = 0;
            const stop = observeSqliteRequests({ before(request) {
                if (request.model !== 'AutomationTrigger') return;
                const args = request.args as { data?: Record<string, unknown>; where?: { id?: unknown } };
                if (request.action === 'updateMany' && args.data?.revision !== undefined) noOpUpdates += 1;
                if (request.action === 'findMany' && args.where?.id !== undefined) rereads += 1;
            } });
            try { return { result: await run(), noOpUpdates, rereads }; }
            finally { stop(); }
        };
        const filtered = await observeLockBoundary(() => inTx(tx => admitSessionLifecycleAutomationRunsTx({
            tx, accountId: current.account.id, sourceSession: current.sourceSession, recipientAccountIds: [current.account.id], sourceLatestTurnId: turnId,
            occurrence: { v: 1, kind: 'sessionLifecycle', event: 'userActionRequired', sourceSessionId: current.session.id,
                sourceTurnId: turnId, requestId: randomUUID(), requestKind: 'permission', occurredAt: Date.now(), facts: { attentionKind: 'decision' } },
        })));
        expect(filtered.result).toEqual([]);
        expect.soft({ noOpUpdates: filtered.noOpUpdates, rereads: filtered.rereads }).toEqual({ noOpUpdates: 0, rereads: 0 });
        await expect(db.automationTrigger.findUniqueOrThrow({ where: { id: blocked.attached.id }, select: { remainingOccurrences: true } }))
            .resolves.toEqual({ remainingOccurrences: 1 });

        const terminal = await observeLockBoundary(() => inTx(tx => admitSessionLifecycleAutomationRunsTx({
            tx, accountId: current.account.id, sourceSession: current.sourceSession, recipientAccountIds: [current.account.id],
            sourceTurnFacts: { initiator: 'user', workDepth: 0 },
            occurrence: { v: 1, kind: 'sessionLifecycle', event: 'parentTurnCompleted', sourceSessionId: current.session.id,
                sourceTurnId: turnId, occurredAt: Date.now(), facts: {} },
        })));
        expect(terminal.result).toEqual([]);
        expect({ noOpUpdates: terminal.noOpUpdates, rereads: terminal.rereads }).toEqual({ noOpUpdates: 1, rereads: 1 });
        await expect(db.automationTrigger.findUniqueOrThrow({ where: { id: expiring.attached.id }, select: { remainingOccurrences: true } }))
            .resolves.toEqual({ remainingOccurrences: 0 });

        const listedDefinition: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle', subject: { kind: 'session', serverId, sessionId: current.session.id },
            events: ['userActionRequired'], policy: { kind: 'nextMatches', count: 1 },
        };
        const replacementDefinition: AutomationSessionLifecycleTrigger = { ...listedDefinition, events: ['parentTurnStarted'] };
        const revised = await scoped(listedDefinition);
        const admissions = await inTx(async tx => {
            const [prepared] = await readAutomationSessionLifecycleCandidatesInTx(tx, [current.sourceSession]);
            expect(prepared?.rows.map(row => row.id)).toContain(revised.attached.id);
            await tx.automationTrigger.update({ where: { id: revised.attached.id }, data: {
                revision: { increment: 1 },
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, automationId: revised.automation.id, triggerId: revised.attached.id,
                        triggerRevision: 2, triggerKind: 'sessionLifecycle' }, definition: replacementDefinition,
                })),
                ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(replacementDefinition)),
            } });
            return admitSessionLifecycleAutomationRunsTx({
                tx, accountId: current.account.id, sourceSession: current.sourceSession, recipientAccountIds: [current.account.id], sourceLatestTurnId: turnId,
                occurrence: { v: 1, kind: 'sessionLifecycle', event: 'userActionRequired', sourceSessionId: current.session.id,
                    sourceTurnId: turnId, requestId: randomUUID(), requestKind: 'permission', occurredAt: Date.now(), facts: { attentionKind: 'decision' } },
            });
        });
        expect.soft(admissions).toEqual([]);
        await expect.soft(db.automationRun.count({ where: { triggerId: revised.attached.id } })).resolves.toBe(0);
        await expect(db.automationTrigger.findUniqueOrThrow({ where: { id: revised.attached.id }, select: { revision: true, remainingOccurrences: true } }))
            .resolves.toEqual({ revision: 2, remainingOccurrences: 1 });
    });

    it('D3 N4 resolves one workflow cause graph for owner and transactional shared-recipient admission', async () => {
        const current = await sourceFixture();
        const recipient = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const recipientMachine = await db.machine.create({ data: { id: randomUUID(), accountId: recipient.id, metadata: '{}', active: true } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: current.session.id, accountId: recipient.id,
            createdByAccountId: current.account.id, accessLevel: 'view' } });
        const serverId = await getOrCreateServerIdentityId();
        const definition: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle', subject: { kind: 'session', serverId, sessionId: current.session.id },
            events: ['userActionRequired'], policy: { kind: 'everyMatch' },
        };
        const ownerTrigger = await trigger({ accountId: current.account.id, machineId: current.machine.id,
            sessionId: current.session.id, scoped: false, definition });
        const recipientTrigger = await trigger({ accountId: recipient.id, machineId: recipientMachine.id,
            sessionId: current.session.id, scoped: false, definition });
        const origin = await db.automationRun.create({ data: {
            accountId: current.account.id, automationId: ownerTrigger.automation.id, scheduledAt: new Date(), dueAt: new Date(), state: 'running',
            workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}',
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: Date.now() })),
        } });
        const turnId = randomUUID();
        await inProgressTurn({ sessionId: current.session.id, turnId, originRunId: origin.id });

        let causeGraphReads = 0;
        const stop = observeSqliteRequests({ after(request) {
            if (request.action === 'queryRaw' && request.rawSql?.includes('WITH RECURSIVE')) causeGraphReads += 1;
        } });
        try {
            const ownerAdmissions = await inTx(tx => admitSessionLifecycleAutomationRunsTx({
                tx, accountId: current.account.id, sourceSession: current.sourceSession, recipientAccountIds: [current.account.id], sourceLatestTurnId: turnId,
                occurrence: { v: 1, kind: 'sessionLifecycle', event: 'userActionRequired', sourceSessionId: current.session.id,
                    sourceTurnId: turnId, requestId: randomUUID(), requestKind: 'permission', occurredAt: Date.now(), facts: { attentionKind: 'decision' } },
            }));
            expect(ownerAdmissions).toHaveLength(1);
            await vi.waitFor(async () => {
                await expect(db.automationRun.count({ where: { triggerId: recipientTrigger.attached.id } })).resolves.toBe(1);
            });
            await inTx(async () => undefined);
        } finally { stop(); }
        expect(causeGraphReads).toBe(1);
        await expect(db.automationRun.count({ where: { triggerId: { in: [ownerTrigger.attached.id, recipientTrigger.attached.id] } } }))
            .resolves.toBe(2);
    });

    it('D3 N4 reads a workflow cause graph only for provider-limit demand', async () => {
        const serverId = await getOrCreateServerIdentityId();
        const noDemand = await sourceFixture();
        const noDemandDefinition: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle', subject: { kind: 'session', serverId, sessionId: noDemand.session.id },
            events: ['parentTurnFailed'], policy: { kind: 'everyMatch' },
        };
        const noDemandTrigger = await trigger({ accountId: noDemand.account.id, machineId: noDemand.machine.id,
            sessionId: noDemand.session.id, scoped: false, definition: noDemandDefinition });
        const noDemandOrigin = await db.automationRun.create({ data: {
            accountId: noDemand.account.id, automationId: noDemandTrigger.automation.id, scheduledAt: new Date(), dueAt: new Date(), state: 'running',
            workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}',
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: Date.now() })),
        } });

        const provider = await sourceFixture();
        const originDefinition: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle', subject: { kind: 'session', serverId, sessionId: provider.session.id },
            events: ['parentTurnFailed'], policy: { kind: 'everyMatch' },
        };
        const providerDefinition: AutomationSessionLifecycleTrigger = {
            ...originDefinition, events: ['usageLimitOrAuthFailed'],
        };
        const originTrigger = await trigger({ accountId: provider.account.id, machineId: provider.machine.id,
            sessionId: provider.session.id, scoped: false, definition: originDefinition });
        const providerTrigger = await trigger({ accountId: provider.account.id, machineId: provider.machine.id,
            sessionId: provider.session.id, scoped: false, definition: providerDefinition });
        const providerOrigin = await db.automationRun.create({ data: {
            accountId: provider.account.id, automationId: originTrigger.automation.id, scheduledAt: new Date(), dueAt: new Date(), state: 'running',
            workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}',
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: Date.now() })),
        } });
        const providerLimitedFailure = (sourceSessionId: string, originRunId: string) => ({
            providerLimited: true,
            sourceTurnFacts: SessionTurnFactsV1Schema.parse({ initiator: 'workflow', workDepth: 1,
                workflowInvocation: { runId: originRunId, invocationRecordId: 'provider-limit-step' } }),
            occurrence: { v: 1 as const, kind: 'sessionLifecycle' as const, event: 'parentTurnFailed' as const,
                sourceSessionId, sourceTurnId: randomUUID(), occurredAt: Date.now(), facts: {} },
        });

        let causeGraphReads = 0;
        const stop = observeSqliteRequests({ after(request) {
            if (request.action === 'queryRaw' && request.rawSql?.includes('WITH RECURSIVE')) causeGraphReads += 1;
        } });
        try {
            await expect(inTx(tx => admitSessionLifecycleAutomationRunsTx({ tx, accountId: noDemand.account.id,
                sourceSession: noDemand.sourceSession, recipientAccountIds: [noDemand.account.id],
                ...providerLimitedFailure(noDemand.session.id, noDemandOrigin.id),
            }))).resolves.toEqual([]);
            expect.soft(causeGraphReads).toBe(0);

            await expect(inTx(tx => admitSessionLifecycleAutomationRunsTx({ tx, accountId: provider.account.id,
                sourceSession: provider.sourceSession, recipientAccountIds: [provider.account.id],
                ...providerLimitedFailure(provider.session.id, providerOrigin.id),
            }))).resolves.toHaveLength(1);
            await inTx(async () => undefined);
        } finally { stop(); }
        expect(causeGraphReads).toBe(1);
        await expect(db.automationRun.count({ where: { triggerId: providerTrigger.attached.id } })).resolves.toBe(1);
    });
});
