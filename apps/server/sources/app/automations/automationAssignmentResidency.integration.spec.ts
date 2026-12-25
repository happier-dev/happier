import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { buildMachineAutomationAssignmentResidencyChangeEntityIdV1 } from '@happier-dev/protocol/changes';

import { deleteAutomationTrigger, migrateAutomationAccountEncryptionInTx, setAutomationEnabled } from './automationCrudService';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { acquireAccountEncryptionTransitionCoordinatorFenceInTx } from '@/app/encryption/accountEncryptionTransitionCoordinator';
import { setAccountStatusInTx } from '@/app/home/governance/accountLifecycle';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { removeTeamMemberForActorInTx } from '@/app/teams/memberships/memberAdministration';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';

async function createAccountWithMachine(machineId: string): Promise<{ accountId: string }> {
    const { id } = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.machine.create({ data: { id: machineId, accountId: id, metadata: '{}' } });
    return { accountId: id };
}

async function publishInstalledTestMachine(machineId: string): Promise<void> {
    await db.machine.update({ where: { id: machineId }, data: {
        installationId: randomUUID(),
        metadata: encodePlainMachineStoredContent({ host: 'test', platform: 'linux', happyCliVersion: '0.3.0',
            homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
}

function createAutomationWithAssignments(params: { accountId: string; machineIds: string[]; name: string }) {
    return db.automation.create({ data: {
        accountId: params.accountId,
        name: params.name,
        enabled: true,
        targetType: 'new_session',
        templateCiphertext: 'opaque',
        assignments: { create: params.machineIds.map(machineId => ({ machineId, enabled: true, priority: 0 })) },
    }, select: { id: true } });
}

describe('Machine Automation residency', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-assignment-residency-' });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it('projects an active source on its exact watcher installation without disclosing its definition', async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId);
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
        if (!installationId) throw new Error('Expected installed watcher');
        const executorId = randomUUID();
        const { accountId: requesterAccountId } = await createAccountWithMachine(executorId);
        const principal = { kind: 'account', accountId: requesterAccountId } as const;
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: accountId, machineId, principal, level: 'view' }));
        const automation = await createAutomationWithAssignments({
            accountId: requesterAccountId, machineIds: [executorId], name: 'Private source definition',
        });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
        const eventRef = { pluginId: 'happier.scm.github', localId: 'repository-pushed' };
        const definitionEnvelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 0,
                triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
            definition: { v: 1, sourceInstanceId: 'private-repository', sourceConfig: {}, displayLabel: 'Private repository',
                filter: null, maximumObservationAgeMs: null, defaultApprovalProfileId: null },
        }));
        await db.automationTrigger.create({ data: {
            id: triggerId, automationId: automation.id, kind: 'pluginEvent', enabled: true,
            eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId,
            sourceContractVersion: 1, observationTransport: 'checkpointedPull', watcherMachineId: machineId,
            watcherMachineInstallationId: installationId, watcherPluginId: eventRef.pluginId,
            watcherMaterializationId: 'retained-observer', definitionEnvelope,
        } });
        await withAuthenticatedTestApp(
            app => registerAutomationV3Routes(app, {
                verifyPublisher: async request => request.accountId === accountId ? {
                    machineId, installationId: (await db.machine.findUniqueOrThrow({ where: { id: machineId } })).installationId!,
                    requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000),
                } : null,
            }),
            async app => {
                const read = () => app.inject({ method: 'GET', url: '/v3/automations/worker/assignments',
                    query: { machineId, includeAdditionalAssignmentResidency: 'true' }, headers: { 'x-test-user-id': accountId } });
                const resident = await read();
                expect(resident.statusCode).toBe(200);
                expect.soft(resident.json()).toMatchObject({ assignments: [], hasAdditionalAssignmentResidency: true });
                expect(resident.body).not.toContain('private-repository');
                expect(resident.body).not.toContain(automation.id);
                await db.machine.update({ where: { id: machineId }, data: { installationId: randomUUID() } });
                const replaced = await read();
                expect(replaced.statusCode).toBe(200);
                expect(replaced.json()).toMatchObject({ assignments: [], hasAdditionalAssignmentResidency: false });
                await db.machine.update({ where: { id: machineId }, data: { installationId } });
                const before = (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } })).seq;
                await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: accountId, machineId, principal }));
                expect(await db.automation.findUnique({ where: { id: automation.id }, select: { enabled: true } }))
                    .toEqual({ enabled: true });
                expect((await read()).json()).toMatchObject({ assignments: [], hasAdditionalAssignmentResidency: false });
                expect(await db.accountChange.findFirst({ where: { accountId, kind: 'account', cursor: { gt: before },
                    entityId: buildMachineAutomationAssignmentResidencyChangeEntityIdV1(machineId) }, select: { hint: true } }))
                    .toEqual({ hint: null });
            },
        );
    });

    it.each(['direct grant', 'Team membership', 'Account status'] as const)(
        'refreshes residency of a separately owned schedule after a change to %s', async withdrawal => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId);
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
        if (!installationId) throw new Error('Expected installed worker');
        const requesterMachineId = randomUUID();
        const { accountId: requesterAccountId } = await createAccountWithMachine(requesterMachineId);
        const principal = { kind: 'account', accountId: requesterAccountId } as const;
        const grantAccount = () => inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: accountId, machineId, principal, level: 'view' }));
        const team = withdrawal === 'Team membership' ? await db.team.create({ data: {
            name: 'Schedule access', memberships: { create: [
                { accountId, role: 'owner' }, { accountId: requesterAccountId, role: 'member' },
            ] },
        } }) : null;
        if (team) {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: accountId,
                machineId, principal: { kind: 'team', teamId: team.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        } else {
            expect(await grantAccount()).toMatchObject({ kind: 'saved' });
        }
        const homeOwner = withdrawal === 'Account status'
            ? await db.account.create({ data: { homeRole: 'owner', encryptionMode: 'plain' } }) : null;
        const automation = await createAutomationWithAssignments({
            accountId: requesterAccountId, machineIds: [requesterMachineId], name: 'Private Team schedule',
        });
        // The persisted assignment is the authorization fixture. The real worker
        // read and owner withdrawal must carry no foreign definition or account.
        await db.automationAssignment.create({ data: { automationId: automation.id, machineId, enabled: true, priority: 0 } });
        await db.automationTrigger.create({ data: { automationId: automation.id, kind: 'schedule',
            enabled: true, scheduleKind: 'interval', everyMs: 60_000, nextRunAt: new Date(Date.now() + 60_000) } });
        await withAuthenticatedTestApp(
            app => registerAutomationV3Routes(app, {
                verifyPublisher: async request => request.accountId === accountId ? {
                    machineId, installationId, requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000),
                } : null,
            }),
            async app => {
                const read = () => app.inject({ method: 'GET', url: '/v3/automations/worker/assignments',
                    query: { machineId, includeAssignmentResidency: 'true', includeAdditionalAssignmentResidency: 'true' },
                    headers: { 'x-test-user-id': accountId } });
                const resident = await read();
                expect(resident.statusCode).toBe(200);
                expect.soft(resident.json()).toMatchObject({ assignments: [], hasAdditionalAssignmentResidency: true });
                expect(resident.body).not.toContain(automation.id);
                expect(resident.body).not.toContain(requesterAccountId);
                const cursor = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } })).seq;
                const changeId = buildMachineAutomationAssignmentResidencyChangeEntityIdV1(machineId);
                const wakeAfter = (before: number) => db.accountChange.findFirst({ where: { accountId, kind: 'account',
                    cursor: { gt: before }, entityId: changeId }, select: { hint: true } });
                const before = await cursor();
                if (team) {
                    const membership = await db.teamMembership.findFirstOrThrow({ where: { teamId: team.id, accountId: requesterAccountId } });
                    expect(await inTx(tx => removeTeamMemberForActorInTx(tx, {
                        teamId: team.id, actorAccountId: requesterAccountId, membershipId: membership.id,
                        authentication: { authenticationAuthority: 'present_user' },
                    }))).toMatchObject({ ok: true });
                } else if (homeOwner) {
                    expect(await inTx(tx => setAccountStatusInTx(tx, { actorAccountId: homeOwner.id,
                        targetAccountId: requesterAccountId, status: 'suspended', authority: 'home_administration' })))
                        .toEqual({ status: 'applied' });
                } else {
                    await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: accountId, machineId, principal }));
                }
                expect(await db.automation.findUnique({ where: { id: automation.id }, select: { enabled: true } }))
                    .toEqual({ enabled: true });
                expect.soft((await read()).json()).toMatchObject({ assignments: [], hasAdditionalAssignmentResidency: false });
                expect(await wakeAfter(before)).toEqual({ hint: null });

                if (team) return;
                const beforeReturn = await cursor();
                if (homeOwner) {
                    expect(await inTx(tx => setAccountStatusInTx(tx, { actorAccountId: homeOwner.id,
                        targetAccountId: requesterAccountId, status: 'active', authority: 'home_administration' })))
                        .toEqual({ status: 'applied' });
                } else {
                    expect(await grantAccount()).toMatchObject({ kind: 'saved' });
                }
                expect(await wakeAfter(beforeReturn)).toEqual({ hint: null });
                expect((await read()).json()).toMatchObject({ assignments: [], hasAdditionalAssignmentResidency: true });
            },
        );
    });

    it.each(['pause', 'removed trigger', 'encryption change'] as const)(
        "tells somebody else's watching computer when a source ends by %s", async ending => {
        const watcherMachineId = randomUUID();
        const { accountId } = await createAccountWithMachine(watcherMachineId);
        const executorId = randomUUID();
        const { accountId: requesterAccountId } = await createAccountWithMachine(executorId);
        const automation = await createAutomationWithAssignments({
            accountId: requesterAccountId, machineIds: [executorId], name: 'After each deploy',
        });
        await db.automation.update({ where: { id: automation.id }, data: { templateCiphertext: JSON.stringify({
            kind: 'happier_automation_template_plain_v1', payload: { directory: '/tmp/watched-source' },
        }) } });
        const { id: triggerId } = await db.automationTrigger.create({ data: { automationId: automation.id, kind: 'pluginEvent', enabled: true,
            eventPluginId: 'happier.scm.github', eventLocalId: 'repository-pushed', sourceSelectorId: 'watched-source',
            sourceContractVersion: 1, definitionEnvelope: 'opaque', observationTransport: 'checkpointedPull', watcherMachineId,
            watcherMachineInstallationId: `${watcherMachineId}-installation`, watcherPluginId: 'happier.scm.github',
            watcherMaterializationId: 'retained-observer' } });

        if (ending === 'pause') {
            await setAutomationEnabled({ accountId: requesterAccountId, automationId: automation.id, enabled: false });
        } else if (ending === 'removed trigger') {
            await deleteAutomationTrigger({ accountId: requesterAccountId, automationId: automation.id, triggerId, expectedRevision: 0 });
        } else {
            await inTx(async tx => {
                await acquireAccountEncryptionTransitionCoordinatorFenceInTx(tx, requesterAccountId);
                return migrateAutomationAccountEncryptionInTx({
                    tx, accountId: requesterAccountId, toMode: 'e2ee', directive: { action: 'clear' },
                });
            });
        }

        expect(await db.accountChange.findFirst({ where: { accountId, kind: 'account',
            entityId: buildMachineAutomationAssignmentResidencyChangeEntityIdV1(watcherMachineId) }, select: { hint: true } }))
            .toEqual({ hint: null });
    });

    it("withdraws residency from a foreign Machine when an encryption change clears the Automations", async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId);
        const { accountId: requesterAccountId } = await createAccountWithMachine(randomUUID());
        const automation = await createAutomationWithAssignments({
            accountId: requesterAccountId, machineIds: [machineId], name: 'Cleared schedule',
        });
        await db.automationTrigger.create({ data: { automationId: automation.id, kind: 'schedule',
            enabled: true, scheduleKind: 'interval', everyMs: 60_000, nextRunAt: new Date(Date.now() + 60_000) } });

        // Every encryption change admits its complete audience first.
        expect(await inTx(async tx => {
            await acquireAccountEncryptionTransitionCoordinatorFenceInTx(tx, requesterAccountId);
            return migrateAutomationAccountEncryptionInTx({
                tx, accountId: requesterAccountId, toMode: 'e2ee', directive: { action: 'clear' },
            });
        })).toEqual({ status: 'applied' });

        expect(await db.accountChange.findFirst({ where: { accountId, kind: 'account',
            entityId: buildMachineAutomationAssignmentResidencyChangeEntityIdV1(machineId) }, select: { hint: true } }))
            .toEqual({ hint: null });
    });

    it("withdraws erased Automation residency from retained foreign Machines", async () => {
        const accountId = randomUUID();
        const foreignAccountId = randomUUID();
        const watcherMachineId = randomUUID();
        const scheduleMachineId = randomUUID();
        await db.account.createMany({ data: [accountId, foreignAccountId].map(id => ({
            id, encryptionMode: 'plain',
        })) });
        await db.machine.createMany({ data: [watcherMachineId, scheduleMachineId].map(id => ({
            id, accountId: foreignAccountId, installationId: `${id}-installation`, metadata: '{}',
        })) });
        const definition = await db.automation.create({ data: {
            accountId, name: "Private Automation", templateCiphertext: "opaque", enabled: true,
            assignments: { create: { machineId: scheduleMachineId, enabled: true, priority: 0 } },
            triggers: { create: [
                { kind: 'schedule', enabled: true, scheduleKind: 'interval', everyMs: 60_000 },
                { kind: 'pluginEvent', enabled: true, observationTransport: 'socket',
                    eventPluginId: 'happier.scm.github', eventLocalId: 'repository-pushed',
                    sourceSelectorId: 'private-source-selector', sourceContractVersion: 1, definitionEnvelope: 'opaque',
                    watcherMachineId, watcherMachineInstallationId: `${watcherMachineId}-installation`,
                    watcherPluginId: 'happier.scm.github', watcherMaterializationId: 'retained-observer' },
            ] },
        }, select: { id: true } });

        await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        await expect(db.automation.findUnique({ where: { id: definition.id } })).resolves.toBeNull();
        await expect(db.machine.count({ where: { accountId: foreignAccountId } })).resolves.toBe(2);
        const entityIds = [watcherMachineId, scheduleMachineId].map(buildMachineAutomationAssignmentResidencyChangeEntityIdV1);
        const changes = await db.accountChange.findMany({
            where: { accountId: foreignAccountId, kind: 'account', entityId: { in: entityIds } },
            select: { entityId: true, hint: true }, orderBy: { entityId: 'asc' },
        });
        expect(changes).toEqual(entityIds.sort().map(entityId => ({ entityId, hint: null })));
    });
});
