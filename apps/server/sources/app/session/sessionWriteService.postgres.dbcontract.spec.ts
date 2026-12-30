import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { projectAutomationSessionLifecycleStructuralTrigger, type AutomationSessionLifecycleTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { decodeBase64 } from 'privacy-kit';

import { createAutomation, updateAutomation } from '@/app/automations/automationCrudService';
import { automationRunCauseSelect } from '@/app/automations/automationPersistenceSelect';
import { decodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { encodeAutomationSessionLifecycleConfiguration } from '@/app/automations/automationSessionLifecycleConfigurationCodec';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';

import { createPresentUserSessionAccessAuthentication } from './access/sessionAccessAuthentication.testkit';
import { applySessionTurnMutation, createSessionMessage, updateSessionMetadata } from './sessionWriteService';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Session writes on PostgreSQL', () => {
    const homeId = `srv_${randomUUID().replaceAll('-', '')}`;
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run against the lane-owned disposable PostgreSQL database');
        }
        // The Session under test is plain, which a Home allows by choice.
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { vi.unstubAllEnvs(); await db.$disconnect(); });

    it('keeps the not-found refusal if the admitted Session disappears before the publisher fence', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            active: true, encryptionMode: 'plain', metadata: '{}' } });
        const transaction = db.$transaction;
        let deleted = false;
        // The peer deletes after the real admission read, right before the statement that locks the Session.
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
            const callback = args[0];
            if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
            return Reflect.apply(target, receiver, [async (tx: Tx) => callback(new Proxy(tx, {
                get(inner, property, innerReceiver) {
                    if (property !== '$queryRawUnsafe') return Reflect.get(inner, property, innerReceiver);
                    return async (query: string, ...values: unknown[]) => {
                        if (!deleted && query.includes('FROM "Session"') && query.includes('FOR NO KEY UPDATE')) {
                            deleted = true;
                            await db.session.delete({ where: { id: session.id } });
                        }
                        return inner.$queryRawUnsafe(query, ...values);
                    };
                },
            })), ...args.slice(1)]);
        } });
        try {
            expect(await updateSessionMetadata({ actorUserId: account.id, sessionId: session.id,
                authentication: createPresentUserSessionAccessAuthentication(), expectedVersion: session.metadataVersion,
                metadataCiphertext: '{"path":"/repo"}', publisherAuthority: { accountId: account.id,
                    sessionId: session.id, machineId: randomUUID(), committedFence: session.lastActiveAt },
            })).toEqual({ ok: false, error: 'session-not-found' });
            expect(deleted).toBe(true);
        } finally {
            db.$transaction = transaction;
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('never dates a turn end before activity the Session already stores', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const endedAt = Date.now() - 4_000;
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), active: true,
            encryptionMode: 'plain', metadata: '{}' } });
        const turn = { v: 1 as const, sessionId: session.id, turnId: randomUUID() };
        const mutate = (mutation: Parameters<typeof applySessionTurnMutation>[0]['mutation']) => applySessionTurnMutation({
            actorUserId: account.id, authentication: createPresentUserSessionAccessAuthentication(), mutation });
        expect(await mutate({ ...turn, action: 'begin', mutationId: randomUUID(), observedAt: endedAt - 10_000 }))
            .toMatchObject({ ok: true, latestTurnStatusObservedAt: endedAt - 10_000 });
        const written = await createSessionMessage({
            inputAdmission: 'transcriptOnly', actorUserId: account.id, sessionId: session.id, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Late answer' } } },
        });
        expect(written).toMatchObject({ ok: true, didWrite: true });
        if (!written.ok) throw new Error('Expected to commit the final output');
        expect(await mutate({ ...turn, action: 'complete', mutationId: randomUUID(), observedAt: endedAt }))
            .toMatchObject({ ok: true, latestTurnStatus: 'completed', latestTurnStatusObservedAt: written.message.createdAt.getTime() });
    });

    it('completes an Automation-triggering turn on a Machine owned by another Account', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: custodian.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'turn-host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: 'account', accountId: owner.id }, level: 'view',
        }))).toMatchObject({ kind: 'saved' });
        const binding = { accountId: owner.id, machineId: machine.id, sessionId: session.id };
        await db.accessKey.create({ data: { ...binding, data: 'opaque' } });
        const presence = createSessionPublisherPresence();
        expect(await presence.registerPublisher({ socket: {}, binding,
            completeActivitySnapshot: { state: 'active', activeCount: 1 },
        })).toMatchObject({ status: 'registered' });

        const automationMachine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, metadata: '{}',
        } });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/tmp', prompt: 'Review completed turn' });
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Turn review', enabled: true, templateVersion: 1,
            templateCiphertext: JSON.stringify(recipe),
            assignments: { create: { enabled: true, machineId: automationMachine.id } },
        } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const definition = {
            kind: 'sessionLifecycle', subject: { kind: 'session', serverId: homeId, sessionId: session.id },
            events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' },
        } satisfies AutomationSessionLifecycleTrigger;
        await db.automationTrigger.create({ data: {
            id: triggerId, automationId: automation.id, kind: definition.kind, enabled: true, revision: 1,
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 1, triggerKind: definition.kind },
                definition,
            })),
            ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(definition)),
        } });

        const turn = { v: 1 as const, sessionId: session.id, turnId: randomUUID() };
        const mutate = (mutation: Parameters<typeof applySessionTurnMutation>[0]['mutation']) => applySessionTurnMutation({
            actorUserId: owner.id, authentication: createPresentUserSessionAccessAuthentication(), mutation,
        });
        expect(await mutate({ ...turn, action: 'begin', mutationId: randomUUID(), observedAt: Date.now(),
            initiator: 'user', workDepth: 2 })).toMatchObject({ ok: true, latestTurnStatus: 'in_progress' });

        await expect.soft(mutate({ ...turn, action: 'complete', mutationId: randomUUID(), observedAt: Date.now() }))
            .resolves.toMatchObject({ ok: true, latestTurnStatus: 'completed' });
        expect.soft(await db.sessionTurn.findUniqueOrThrow({
            where: { sessionId_turnId: { sessionId: session.id, turnId: turn.turnId } }, select: { status: true },
        })).toEqual({ status: 'completed' });
        const runs = await db.automationRun.findMany({ where: { triggerId }, select: automationRunCauseSelect });
        expect(runs.map(decodeAutomationRunCause)).toMatchObject([{
            kind: 'trigger', triggerId, evidence: {
                event: 'parentTurnCompleted', sourceSessionId: session.id, sourceTurnId: turn.turnId,
            },
        }]);
    });

    it('replaces a queued scoped Run after the Automation moves to another Machine', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const formerCustodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const createMachine = (accountId: string) => db.machine.create({ data: {
            id: randomUUID(), accountId, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'turn-host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const formerMachine = await createMachine(formerCustodian.id);
        const currentMachine = await createMachine(owner.id);
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: formerCustodian.id, machineId: formerMachine.id,
            principal: { kind: 'account', accountId: owner.id }, level: 'view',
        }))).toMatchObject({ kind: 'saved' });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const automation = await createAutomation({ accountId: owner.id, input: {
            automationId: randomUUID(),
            name: 'Keep the latest review',
            scopeSessionId: session.id,
            enabled: true,
            executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/tmp', prompt: 'Review completed turn' }),
            assignments: [{ machineId: formerMachine.id }],
            triggers: [{ triggerId, trigger: { kind: 'sessionLifecycle', enabled: true,
                subject: { kind: 'session', serverId: homeId, sessionId: session.id },
                events: ['parentTurnCompleted'], policy: { kind: 'nextMatches', count: 2 },
            } }],
        } });
        const completeTurn = async () => {
            const turn = { v: 1 as const, sessionId: session.id, turnId: randomUUID() };
            const mutate = (mutation: Parameters<typeof applySessionTurnMutation>[0]['mutation']) => applySessionTurnMutation({
                actorUserId: owner.id, authentication: createPresentUserSessionAccessAuthentication(), mutation,
            });
            expect(await mutate({ ...turn, action: 'begin', mutationId: randomUUID(), observedAt: Date.now(),
                initiator: 'user', workDepth: 2 })).toMatchObject({ ok: true, latestTurnStatus: 'in_progress' });
            return mutate({ ...turn, action: 'complete', mutationId: randomUUID(), observedAt: Date.now() });
        };
        expect(await completeTurn()).toMatchObject({ ok: true, latestTurnStatus: 'completed' });
        const previous = await db.automationRun.findFirstOrThrow({
            where: { triggerId }, select: { id: true, state: true, assignments: { select: { machineId: true } } },
        });
        expect(previous).toMatchObject({ state: 'queued', assignments: [{ machineId: formerMachine.id }] });
        expect(await updateAutomation({ accountId: owner.id, automationId: automation.id,
            input: { assignments: [{ machineId: currentMachine.id }] },
        })).toMatchObject({ enabled: true, assignments: [{ machineId: currentMachine.id }] });

        await expect.soft(completeTurn()).resolves.toMatchObject({ ok: true, latestTurnStatus: 'completed' });
        expect.soft(await db.automationRun.findUniqueOrThrow({
            where: { id: previous.id }, select: { state: true, errorCode: true },
        })).toEqual({ state: 'skipped', errorCode: 'superseded_by_newer_occurrence' });
        expect(await db.automationRun.findMany({ where: { triggerId, state: 'queued' },
            select: { assignments: { select: { machineId: true } } },
        })).toEqual([{ assignments: [{ machineId: currentMachine.id }] }]);
    });
});
