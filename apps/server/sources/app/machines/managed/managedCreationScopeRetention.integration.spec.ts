import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { transitionWorkflowRun } from '@/app/workflows/workflowRunService';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { projectManagedMachine, readManagedAdmissionState } from './managedRows';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { transitionSessionArchiveStateInTx } from '@/app/session/archive/transitionSessionArchiveStateInTx';
import { deleteOwnedSession, deleteRetiredAccountSessionsInTx } from '@/app/session/delete/deleteOwnedSession';
import { bindManagedCreationScopeRetentionInTx, validateManagedCreationBirthInTx } from './managedCreationBirth';
import { cancelWorkflowRun } from '@/app/workflows/workflowRunService';
import tweetnacl from 'tweetnacl';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { defineProtocolObject } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import {
    MachineProvisionerBootstrapCarrierV1Schema,
    MachineProvisionerCheckResultProtocolV1Schema,
    MachineProvisionerObservationV1Schema,
    MachineProvisionerPowerResultV1Schema,
    defineMachineProvisionerSchemas,
} from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ManagedMetadataControlAdmissionOutputV1Schema, type ManagedCommittedIdleEvidenceV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { admitManagedPolicy, prepareManagedPolicy, reportManagedIntent, submitManagedIntent } from './managedMutations';
import { classifyLayout1SessionCreateThrow } from '@/app/session/create/createFreshBoundLayout1Session';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionArchiveRoutes } from '@/app/api/routes/session/registerSessionArchiveRoutes';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { registerSessionLeavingRoutes } from '@/app/api/routes/session/registerSessionLeavingRoutes';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';
import { registerManagedMachineRoutes } from './managedRoutes';
import { storeOpaquePresetLaunch } from './managedMachineProjection';

describe('creation scope retention at the real archive owner', () => {
    let harness: LightSqliteHarness;
    const homeId = 'srv_creation_scope_retention';
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-scope-retention-',
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } }); }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('admits bound local birth only on its controller and reserves the guest until that Session is archived', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(), metadata: '{}' } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId,
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: owner.id, acquisitionMode: 'resource-bound' },
            launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Local guest', choices: {} },
            resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const birth = { homeId, managedId: row.id, controller: { machineId: controller.id, installationId: controller.installationId! } };
        const admit = (accountId = owner.id, executionMachineId = controller.id) =>
            inTx(tx => validateManagedCreationBirthInTx(tx, { accountId, birth, executionMachineId }));
        expect(await admit()).not.toBe(false);
        expect(await admit(other.id)).toBe(false);
        expect(await admit(owner.id, 'another-machine')).toBe(false);
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}',
            encryptionMode: 'plain', managedCreationId: row.id } });
        await expect(admit()).rejects.toMatchObject({ name: 'ManagedCreationBusyError' });
        await db.session.update({ where: { id: session.id }, data: { archivedAt: new Date() } });
        expect(await admit()).not.toBe(false);
        const concurrent = await Promise.allSettled([1, 2].map(() => inTx(async tx => {
            const admitted = await validateManagedCreationBirthInTx(tx, { accountId: owner.id, birth, executionMachineId: controller.id });
            if (!admitted) throw new Error('Expected local admission');
            return tx.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}',
                encryptionMode: 'plain', managedCreationId: row.id } });
        })));
        expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        expect(concurrent.filter(result => result.status === 'rejected').map(result => result.reason))
            .toEqual([expect.objectContaining({ name: 'ManagedCreationBusyError' })]);
        const rejected = concurrent.find(result => result.status === 'rejected');
        if (rejected?.status !== 'rejected') throw new Error('Expected competing birth refusal');
        expect(classifyLayout1SessionCreateThrow(rejected.reason)).toEqual({ reason: 'session-managed-target-busy' });
        expect(await db.session.count({ where: { managedCreationId: row.id, archivedAt: null } })).toBe(1);
        await db.session.updateMany({ where: { managedCreationId: row.id }, data: { archivedAt: new Date() } });
        await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: { enrollmentAccountId: owner.id } } });
        expect(await admit()).toBe(false);
    });

    it.each([
        ['resource-bound', 'unarchive'],
        ['resource-bound', 'keep'],
        ['resource-bound', 'tag rejoin'],
        ['enrolled', 'unarchive'],
    ] as const)('restores a %s Session through %s only when its placement permits it', async (placement, entry) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(), metadata: '{}' } });
        const guest = placement === 'enrolled'
            ? await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } })
            : null;
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId,
            enrolledMachineId: guest?.id,
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: owner.id,
                ...(placement === 'resource-bound' ? { acquisitionMode: 'resource-bound' } : {}) },
            launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Kept guest', choices: {} },
            resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const app = createAuthenticatedTestApp();
        registerSessionCreateOrLoadRoute(app);
        registerSessionArchiveRoutes(app);
        registerSessionLeavingRoutes(app);
        const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
        const start = (tag: string) => app.inject({ method: 'POST', url: '/v1/sessions', headers,
            payload: { tag, metadataLayoutVersion: 1, encryptionMode: 'plain',
                sharedMetadata: { ciphertext: '{"v":1}' }, ownerMetadata: { t: 'plain', v: { v: 1 } },
                managedCreation: { homeId, managedId: row.id,
                    controller: { machineId: controller.id, installationId: controller.installationId } } } });
        const archive = async (id: string) => {
            const response = await app.inject({ method: 'POST', url: `/v2/sessions/${id}/archive`, headers });
            expect(response.statusCode, response.body).toBe(200);
        };
        try {
            const first = await start('first');
            expect(first.statusCode, first.body).toBe(200);
            const firstId = first.json().session.id;
            await archive(firstId);
            const second = await start('second');
            expect(second.statusCode, second.body).toBe(200);
            const secondId = second.json().session.id;
            const readSession = (id: string) => db.session.findUniqueOrThrow({ where: { id } });
            expect(await readSession(secondId)).toMatchObject({ archivedAt: null, managedCreationId: row.id });
            const before = await readSession(firstId);
            expect(before).toMatchObject({ archivedAt: expect.any(Date), managedCreationId: row.id });
            const restore = () => entry === 'tag rejoin' ? start('first')
                : app.inject({ method: 'POST', headers,
                    url: `/v2/sessions/${firstId}/${entry === 'keep' ? 'retention/keep' : 'unarchive'}` });
            if (placement === 'resource-bound') {
                const refused = await restore();
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toEqual({ error: SESSION_MANAGED_TARGET_BUSY_CODE });
                expect(await readSession(firstId)).toEqual(before);
                await archive(secondId);
            }
            const restored = await restore();
            expect(restored.statusCode, restored.body).toBe(200);
            expect(await readSession(firstId)).toMatchObject({ archivedAt: null, managedCreationId: row.id });
            if (placement === 'enrolled') expect(await readSession(secondId)).toMatchObject({ archivedAt: null });
        } finally {
            await app.close();
        }
    });

    it.each(['archive', 'delete'] as const)('releases a Can-use member\'s binding on Session %s', async end => {
        // Machine-policy and explicit Session-preset acquisitions keep the controller's Account as custodian
        // and record the member as the admitted requester; the member's Session is that guest's birth.
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(), metadata: '{}' } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId,
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: member.id, acquisitionMode: 'resource-bound' },
            launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Member guest', choices: {} },
            resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const birth = { homeId, managedId: row.id, controller: { machineId: controller.id, installationId: controller.installationId! } };
        const admit = (accountId: string, executionMachineId?: string) =>
            inTx(tx => validateManagedCreationBirthInTx(tx, { accountId, birth, ...(executionMachineId ? { executionMachineId } : {}) }));
        expect(await admit(member.id)).not.toBe(false);
        expect(await admit(member.id, controller.id)).not.toBe(false);
        expect(await admit(member.id, 'another-machine')).toBe(false);
        expect(await admit(owner.id)).toBe(false);
        expect(await admit(other.id)).toBe(false);
        const session = await db.session.create({ data: { accountId: member.id, tag: randomUUID(), metadata: '{}',
            encryptionMode: 'plain', managedCreationId: row.id } });
        await expect(admit(member.id)).rejects.toMatchObject({ name: 'ManagedCreationBusyError' });
        if (end === 'archive') {
            await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: session.id, wasArchived: false, archivedAt: new Date() }));
        } else {
            expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: member.id, sessionId: session.id })).toEqual({ ok: true });
        }
        expect(await admit(member.id)).toBe(false);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
            allocation: 'bound', creationState: 'active', archivedAt: null, resource: row.resource,
        });
    });

    it('binds only the admitted creator choice and cannot attach Delete to a Keep acquisition', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            installationId: randomUUID(), metadata: '{}' } });
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: creator.id, metadata: '{}' } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!, enrolledMachineId: guest.id,
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: creator.id },
            launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'bound', creationState: 'active', resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const birth = { homeId, managedId: row.id, controller: { machineId: controller.id, installationId: controller.installationId! } };
        const source = { kind: 'session' as const, sessionId: randomUUID() };
        await inTx(async tx => {
            const admitted = await validateManagedCreationBirthInTx(tx, { accountId: creator.id, birth, executionMachineId: guest.id });
            expect(admitted).not.toBe(false);
            if (!admitted) throw new Error('Expected admitted birth');
            await bindManagedCreationScopeRetentionInTx(tx, admitted, source);
        });
        expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))).not.toHaveProperty('creationScopeRetention');
        await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: {
            enrollmentAccountId: creator.id, creationScopeRetention: { effect: 'stop' },
        } } });
        await inTx(async tx => {
            expect(await validateManagedCreationBirthInTx(tx, { accountId: custodian.id, birth, executionMachineId: guest.id })).toBe(false);
            expect(await validateManagedCreationBirthInTx(tx, { accountId: creator.id, birth, executionMachineId: controller.id })).toBe(false);
            const admitted = await validateManagedCreationBirthInTx(tx, { accountId: creator.id, birth, executionMachineId: guest.id });
            if (!admitted) throw new Error('Expected admitted creator birth');
            await bindManagedCreationScopeRetentionInTx(tx, admitted, source);
        });
        expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).creationScopeRetention)
            .toEqual({ effect: 'stop', source });
    });

    it('selects the retained Delete effect through the actual workflow Run terminal entry', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: creator.id, metadata: '{}' } });
        const runId = randomUUID();
        const source = { kind: 'run' as const, source: { kind: 'workflow_run' as const, runId } };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
            enrolledMachineId: guest.id, admittedActionRequestId: randomUUID(),
            admittedInput: { enrollmentAccountId: creator.id, creationScopeRetention: { effect: 'delete', source } },
            launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'bound', creationState: 'active', desired: 'stop', retention: { kind: 'until-delete' },
            resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            wakeOnAcceptedMessage: false } });
        await db.automationRun.create({ data: { id: runId, accountId: creator.id, originKind: 'direct', causeKind: null,
            state: 'queued', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
            // Cancellation does not open private accepted program content.
            workflowAcceptedSnapshotEnvelope: 'unopened retained accepted program', managedCreationId: row.id,
            assignments: { create: { machineId: guest.id, priority: 0 } } } });
        expect(projectManagedMachine(row).retention).toEqual({ kind: 'until-delete' });
        const result = await cancelWorkflowRun({ accountId: creator.id, runId, expectedRevision: 0 });
        expect(result.run.state).toBe('cancelled');
        const ended = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
        expect(ended.finishedAt).not.toBeNull();
        expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))).toMatchObject({
            desired: 'stop', retention: { kind: 'unused', afterMs: 0, effect: 'delete' },
            creationScopeRetention: { effect: 'delete', source, endedAt: ended.finishedAt!.getTime() },
        });
        expect(await db.automation.count({ where: { accountId: creator.id } })).toBe(0);
    });

    it.each(['session', 'run'] as const)('leaves the Machine on Keep after the %s ends', async kind => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        const sourceId = randomUUID();
        const source = kind === 'session' ? { kind, sessionId: sourceId }
            : { kind, source: { kind: 'workflow_run', runId: sourceId } };
        const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Kept guest' } } });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: owner.id, name: 'Kept guest', launch } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id, enrolledMachineId: guest.id,
            presetId: preset.id, presetRevision: 1, launch, admittedActionRequestId: randomUUID(),
            admittedInput: { enrollmentAccountId: owner.id, creationScopeRetention: { effect: 'delete', source } },
            allocation: 'bound', creationState: 'active', desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        if (kind === 'session') {
            await db.session.create({ data: { id: sourceId, tag: sourceId, accountId: owner.id, managedCreationId: row.id,
                encryptionMode: 'plain', metadata: '{}' } });
        } else {
            await db.automationRun.create({ data: { id: sourceId, accountId: owner.id, managedCreationId: row.id, originKind: 'direct', causeKind: null,
                state: 'queued', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
                workflowAcceptedSnapshotEnvelope: 'unopened retained accepted program', assignments: { create: { machineId: guest.id, priority: 0 } } } });
        }
        expect(projectManagedMachine(row).creationScopeRetention).toEqual({ effect: 'delete', source });

        await withAuthenticatedTestApp(app => {
            registerManagedMachineRoutes(app);
            registerSessionArchiveRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
            const cleared = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', headers,
                payload: { action: 'machines.managed.retention.update', requestId: randomUUID(), input: { homeId, managedId: row.id,
                    expectedIntentRevision: row.intentRevision, creationScopeRetention: null } } });
            expect(cleared.statusCode, cleared.body).toBe(200);
            const { machine } = ManagedMetadataControlAdmissionOutputV1Schema.parse(cleared.json());
            expect(machine.intentRevision).toBe(row.intentRevision + 1);
            expect(machine.creationScopeRetention).toBeUndefined();

            if (kind === 'session') {
                const archived = await app.inject({ method: 'POST', url: `/v2/sessions/${sourceId}/archive`, headers });
                expect(archived.statusCode, archived.body).toBe(200);
                expect((await db.session.findUniqueOrThrow({ where: { id: sourceId } })).archivedAt).not.toBeNull();
            } else {
                const result = await cancelWorkflowRun({ accountId: owner.id, runId: sourceId, expectedRevision: 0 });
                expect(result.run.state).toBe('cancelled');
                expect((await db.automationRun.findUniqueOrThrow({ where: { id: sourceId } })).finishedAt).not.toBeNull();
            }
        });

        const settled = projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }));
        expect(settled).toMatchObject({ allocation: 'bound', desired: 'stop', retention: { kind: 'until-delete' } });
        expect(settled.creationScopeRetention).toBeUndefined();
        expect(settled.submittedNativeEffect).toBeUndefined();
    });

    it.each([0, 12345])('consumes only the admitted shared-controller birth into idle Delete after %s ms', async afterMs => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sourceId = randomUUID();
        const scope = { effect: 'delete', ...(afterMs ? { afterMs } : {}), source: { kind: 'session', sessionId: sourceId } };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: creator.id, creationScopeRetention: scope },
            launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const createSession = (id: string) => db.session.create({ data: { id, accountId: creator.id,
            managedCreationId: row.id, tag: id, metadata: '{}', agentState: null, encryptionMode: 'plain' } });
        const source = await createSession(sourceId);
        const unrelated = await createSession(randomUUID());
        const archivedAt = new Date();
        await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: unrelated.id, wasArchived: false, archivedAt }));
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).retention).toEqual({ kind: 'until-delete' });
        await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: source.id, wasArchived: false, archivedAt }));
        expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))).toMatchObject({
            retention: { kind: 'unused', effect: 'delete', afterMs }, desired: 'stop',
            creationScopeRetention: { ...scope, endedAt: archivedAt.getTime() },
        });
        expect(await db.automation.count({ where: { accountId: creator.id } })).toBe(0);
    });

    it.each([
        ['delete', 'direct'],
        ['stop', 'direct'],
        ['keep', 'direct'],
        ['delete', 'archived'],
        ['delete', 'account erasure'],
    ] as const)('ends an enrolled Session with %s on deletion (%s)', async (effect, deletion) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        const source = { kind: 'session' as const, sessionId: randomUUID() };
        const scope = effect === 'keep' ? undefined : { effect, source };
        const row = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: owner.id, enrolledMachineId: guest.id,
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: owner.id,
                ...(scope ? { creationScopeRetention: scope } : {}) },
            launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'bound', creationState: 'active', desired: 'start',
            resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        } });
        const createSession = (id: string) => db.session.create({ data: {
            id, accountId: owner.id, managedCreationId: row.id, tag: id, metadata: '{}', encryptionMode: 'plain',
        } });
        await createSession(source.sessionId);
        const other = await createSession(randomUUID());
        const readMachine = async () => projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }));
        const deleteSession = (sessionId: string) => deleteOwnedSession({ reason: 'user_request', ownerAccountId: owner.id, sessionId });

        expect(await deleteSession(other.id)).toEqual({ ok: true });
        expect((await readMachine()).intentRevision).toBe(row.intentRevision);
        const remaining = await createSession(randomUUID());
        const archivedAt = deletion === 'archived' ? new Date() : null;
        if (archivedAt) {
            await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: source.sessionId, wasArchived: false, archivedAt }));
        }
        if (deletion === 'account erasure') {
            await inTx(tx => deleteRetiredAccountSessionsInTx(tx, {
                accountId: owner.id, sessionIds: [source.sessionId], scopedLifecycleSessionIds: [],
            }));
        } else {
            expect(await deleteSession(source.sessionId)).toEqual({ ok: true });
        }
        expect(await db.session.findUnique({ where: { id: source.sessionId } })).toBeNull();
        expect(await db.session.findUnique({ where: { id: remaining.id }, select: { archivedAt: true } })).toEqual({ archivedAt: null });
        const ended = scope && deletion !== 'account erasure';
        const machine = await readMachine();
        expect(machine.intentRevision).toBe(row.intentRevision + (ended ? 1 : 0));
        expect(machine.retention).toEqual(ended ? { kind: 'unused', effect, afterMs: 0 } : { kind: 'until-delete' });
        expect(machine.creationScopeRetention).toEqual(ended ? { ...scope, endedAt: archivedAt?.getTime() ?? expect.any(Number) } : scope);
    });

    it.each(['stop', 'delete'] as const)('reopening cancels the source-ended %s policy and preserves submitted native settlement', async effect => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sourceId = randomUUID();
        const scope = { effect, source: { kind: 'session' as const, sessionId: sourceId } };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: creator.id,
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: creator.id, creationScopeRetention: scope },
            launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'bound', creationState: 'active', desired: 'start', intentRevision: 1,
            resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true } });
        await db.session.create({ data: { id: sourceId, accountId: creator.id, managedCreationId: row.id,
            tag: sourceId, metadata: '{}', encryptionMode: 'plain' } });
        const transition = (wasArchived: boolean, archivedAt: Date | null) => inTx(tx =>
            transitionSessionArchiveStateInTx({ tx, sessionId: sourceId, wasArchived, archivedAt }));
        await transition(false, new Date());
        const archived = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        expect(projectManagedMachine(archived).retention).toEqual({ kind: 'unused', afterMs: 0, effect });
        await transition(true, null);
        const reopened = projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }));
        expect(reopened).toMatchObject({ retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            creationScopeRetention: scope, intentRevision: archived.intentRevision + 1 });
        expect(reopened.creationScopeRetention).not.toHaveProperty('endedAt');

        await transition(false, new Date());
        const submittedFrom = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        const currentness = { homeId, managedId: row.id, expectedIntentRevision: submittedFrom.intentRevision,
            requestId: randomUUID() };
        const submitted = { ...currentness, intent: effect };
        await db.managedMachine.update({ where: { id: row.id }, data: { desired: effect,
            admittedInput: { ...readManagedAdmissionState(submittedFrom.admittedInput), submittedEffect: submitted } } });
        await transition(true, null);
        const pending = projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }));
        expect(pending.submittedNativeEffect).toEqual({ intentRevision: submitted.expectedIntentRevision,
            requestId: submitted.requestId, intent: effect });
        expect(pending.creationScopeRetention).not.toHaveProperty('endedAt');
        const observation = effect === 'delete'
            ? { availability: 'absent' as const, storage: 'lost' as const, observedAt: Date.now() }
            : { availability: 'present' as const, power: 'stopped' as const, storage: 'retained' as const, observedAt: Date.now() };
        const settled = await reportManagedIntent({ ...currentness, result: { kind: 'confirmed' }, observation });
        expect(settled.machine.submittedNativeEffect).toBeUndefined();
        expect(settled.machine.retention).toEqual({ kind: 'until-delete' });
        expect(settled.machine.allocation).toBe(effect === 'delete' ? 'confirmed-absent' : 'bound');
    });

    it.each(['retention policy', 'marked Workflow completion'] as const)('uses the controller and signed guest idle evidence for %s', async scenario => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controllerKeys = installationKeyPairFixture();
        const controller = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: custodian.id,
                active: true,
                installationId: randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey),
                metadata: '{}',
                pluginMaterializationRevision: BigInt(1),
            },
        });
        const controllerRef = { machineId: controller.id, installationId: controller.installationId! };
        const provider = { pluginId: 'acme.retention-dh', localId: 'vm' };
        const nativeSchema = defineProtocolObject({}, { policy: 'closed' });
        const roles = defineMachineProvisionerSchemas({ launch: nativeSchema, resource: nativeSchema });
        const roleActions = [
            { id: 'check', inputSchema: roles.checkInput.jsonSchema, resultSchema: MachineProvisionerCheckResultProtocolV1Schema.jsonSchema },
            { id: 'acquire', inputSchema: roles.acquireInput.jsonSchema, resultSchema: roles.acquireResult.jsonSchema },
            { id: 'bootstrap', inputSchema: roles.bootstrapInput.jsonSchema, resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema },
            { id: 'inspect', inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerObservationV1Schema.jsonSchema },
            { id: 'destroy', inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
            { id: 'power', inputSchema: roles.powerInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
        ];
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: provider.pluginId,
            version: '1.0.0',
            displayName: 'Retention D-h Fixture',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.js' },
            hostAccess: { required: [], optional: [] },
            contributes: {
                machineProvisioners: [{
                    id: provider.localId,
                    title: 'Fixture VM',
                    icon: 'machine',
                    resourceKind: 'vm',
                    schemaVersion: 1,
                    launchSchema: nativeSchema.jsonSchema,
                    resourceSchema: nativeSchema.jsonSchema,
                    platforms: ['linux'],
                    prerequisites: [],
                    browserReachable: false,
                    billing: { location: 'local', stoppedBilling: 'not-billed' },
                    retention: { supportedIntents: ['start', 'stop', 'delete'] },
                    actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' },
                }],
                actions: roleActions.map(action => ({
                    ...action,
                    title: action.id,
                    execution: { target: 'daemon' as const },
                    surfaces: ['plugin' as const],
                    scopes: ['machine' as const],
                    dangerLevel: 'safe' as const,
                })),
            },
        });
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({
            data: {
                accountId: custodian.id,
                pluginId: provider.pluginId,
                enabled: true,
                writableCollections: [],
                releaseLessDeclaration: declaration,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: custodian.id,
                serverIdentityId: homeId,
                machineId: controller.id,
                materializationId: controller.installationId!,
                pluginId: provider.pluginId,
                version: manifest.version,
                sourceClass: 'bundledFirstParty',
                portableRelease: false,
                archiveDigestSha256: declaration.manifestDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: 'trusted',
                observedAt: new Date(),
            },
        });

        const launch = { provider, schemaVersion: 1, name: 'D-h guest', choices: {} };
        const resource = { contributionRef: provider, schemaVersion: 1, value: {} };

        const makeGuest = async () => {
            const keys = installationKeyPairFixture();
            const machineId = randomUUID();
            const installationId = randomUUID();
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: custodian.id,
                    metadata: '{}',
                    installationId,
                    installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                },
            });
            return { keys, machineId, installationId };
        };

        const signIdleEvidence = (
            guest: { keys: tweetnacl.SignKeyPair; machineId: string; installationId: string },
            managedId: string,
            decision: { kind: 'idle'; since: number; confirmedAt: number },
            expectedRevision = 0,
        ): ManagedCommittedIdleEvidenceV1 => {
            const context = {
                actorAccountId: custodian.id,
                custodianAccountId: custodian.id,
                machineId: guest.machineId,
                installationId: guest.installationId,
                role: 'manage' as const,
                encryptionMode: 'plain' as const,
            };
            const managedTarget = { homeId, managedId, expectedRevision, controller: controllerRef };
            const method = `${guest.machineId}:${MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD}`;
            return {
                context,
                method,
                managedTarget,
                decision,
                proof: signMachineInstallationProof({
                    payload: {
                        version: 1,
                        machineId: guest.machineId,
                        installationId: guest.installationId,
                        accountId: custodian.id,
                        rpcAdmission: { context, method, managedTarget, managedIdleDecision: decision },
                    },
                    privateKey: guest.keys.secretKey,
                }),
            };
        };

        if (scenario === 'marked Workflow completion') {
            const guest = await makeGuest();
            const runId = randomUUID();
            const scope = { effect: 'delete' as const, source: { kind: 'run' as const,
                source: { kind: 'workflow_run' as const, runId } } };
            const row = await db.managedMachine.create({ data: {
                homeId, custodianAccountId: custodian.id, enrolledMachineId: guest.machineId,
                controllerMachineId: controller.id, controllerInstallationId: controllerRef.installationId,
                admittedActionRequestId: randomUUID(),
                admittedInput: { enrollmentAccountId: custodian.id, workflowRunId: runId, creationScopeRetention: scope },
                launch, resource, allocation: 'bound', creationState: 'active', desired: 'start',
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            } });
            const now = new Date();
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: {
                    version: 1, inputs: [],
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
                    blocks: [{ kind: 'step', id: 'step', document: { text: 'Work', references: [], attachments: [] },
                        input: [], result: { kind: 'text' } }],
                },
                context: {
                    source: { kind: 'inline' }, inputs: {}, machineId: guest.machineId, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId: guest.machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
                },
            });
            const run = await db.automationRun.create({ data: {
                id: runId, accountId: custodian.id, originKind: 'direct', causeKind: null, scheduledAt: now, dueAt: now,
                workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: custodian.id, runId }, acceptedSnapshot,
                })),
                claimedAt: now, startedAt: now, claimedByMachineId: guest.machineId, attempt: 1, state: 'running',
                managedCreationId: row.id, workflowCustodyState: 'pending', assignments: { create: { machineId: guest.machineId } },
            } });
            const account = await db.account.findUniqueOrThrow({ where: { id: custodian.id }, select: automationAccountCurrentnessSelect });
            const accountCurrentness = deriveAutomationAccountCurrentnessWitness(account);
            if (!accountCurrentness) throw new Error('Expected the current Workflow Account');
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: custodian.id, runId },
                checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: randomUUID(), nextSequence: '0',
                    frontier: { nextBlockOrdinal: 0, paused: false } },
            }));
            expect(projectManagedMachine(row).retention).toEqual({ kind: 'until-delete' });
            await expect(transitionWorkflowRun({
                accountId: custodian.id, runId, machineId: guest.machineId, parentAttempt: run.attempt,
                expectedRevision: run.revision, state: 'succeeded', custodyState: 'settled', checkpointEnvelope, accountCurrentness,
            })).resolves.toMatchObject({ state: 'succeeded' });
            const ended = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
            expect(projectManagedMachine(ended).creationScopeRetention).toEqual({ ...scope, endedAt: expect.any(Number) });
            const admitted = await admitManagedPolicy({ custodianAccountId: custodian.id, input: {
                homeId, managedId: row.id, expectedIntentRevision: ended.intentRevision, requestId: randomUUID(),
                controller: controllerRef, purpose: { kind: 'retention', evidence: signIdleEvidence(guest, row.id,
                    { kind: 'idle', since: 1_000, confirmedAt: 61_000 }, ended.intentRevision) },
            } });
            expect(admitted.machine).toMatchObject({ desired: 'delete', desiredWhen: 'now', allocation: 'bound' });
            const currentness = { homeId, managedId: row.id, controller: controllerRef, requestId: admitted.requestId,
                expectedIntentRevision: admitted.machine.intentRevision };
            await expect(submitManagedIntent(currentness)).resolves.toMatchObject({ submitted: true });
            await expect(reportManagedIntent({ ...currentness, result: { kind: 'confirmed' }, observation: {
                availability: 'absent', storage: 'lost', observedAt: Date.now(),
            } })).resolves.toMatchObject({ machine: { allocation: 'confirmed-absent' } });
            return;
        }

        // 1) Enrolled guests: unused (afterMs: 60_000, effect: 'stop') vs until-delete on the same controller.
        const unusedGuest = await makeGuest();
        const untilDeleteGuest = await makeGuest();
        const unusedRow = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: custodian.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId!,
                enrolledMachineId: unusedGuest.machineId,
                admittedActionRequestId: randomUUID(),
                admittedInput: {},
                launch,
                resource,
                allocation: 'bound',
                creationState: 'active',
                desired: 'start',
                retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' },
                wakeOnAcceptedMessage: false,
            },
        });
        const untilDeleteRow = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: custodian.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId!,
                enrolledMachineId: untilDeleteGuest.machineId,
                admittedActionRequestId: randomUUID(),
                admittedInput: {},
                launch,
                resource,
                allocation: 'bound',
                creationState: 'active',
                desired: 'start',
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false,
            },
        });

        // Under threshold (confirmedAt - since < afterMs): unused rejects with intent_changed.
        const tooSoonEvidence = signIdleEvidence(unusedGuest, unusedRow.id, { kind: 'idle', since: 1_000, confirmedAt: 30_000 });
        await expect(admitManagedPolicy({
            custodianAccountId: custodian.id,
            input: {
                homeId,
                managedId: unusedRow.id,
                expectedIntentRevision: 0,
                requestId: randomUUID(),
                controller: controllerRef,
                purpose: { kind: 'retention', evidence: tooSoonEvidence },
            },
        })).rejects.toMatchObject({ code: 'intent_changed' });

        // At/past threshold: unused previews stop via prepareManagedPolicy and commits via admitManagedPolicy.
        const dueEvidence = signIdleEvidence(unusedGuest, unusedRow.id, { kind: 'idle', since: 1_000, confirmedAt: 61_000 });
        const unusedInput = {
            homeId,
            managedId: unusedRow.id,
            expectedIntentRevision: 0,
            requestId: randomUUID(),
            controller: controllerRef,
            purpose: { kind: 'retention' as const, evidence: dueEvidence },
        };
        await expect(prepareManagedPolicy({ custodianAccountId: custodian.id, input: unusedInput }))
            .resolves.toMatchObject({ machine: { id: unusedRow.id, desired: 'stop', desiredWhen: 'now', intentRevision: 0 }, replayed: false });
        await expect(admitManagedPolicy({ custodianAccountId: custodian.id, input: unusedInput }))
            .resolves.toMatchObject({ machine: { id: unusedRow.id, desired: 'stop', desiredWhen: 'now', intentRevision: 1 }, replayed: false });

        // Identical valid signed idle evidence against until-delete is strictly refused (both prepare and admit) and mutates nothing.
        const untilDeleteEvidence = signIdleEvidence(untilDeleteGuest, untilDeleteRow.id, { kind: 'idle', since: 1_000, confirmedAt: 999_000 });
        const untilDeleteInput = {
            homeId,
            managedId: untilDeleteRow.id,
            expectedIntentRevision: 0,
            requestId: randomUUID(),
            controller: controllerRef,
            purpose: { kind: 'retention' as const, evidence: untilDeleteEvidence },
        };
        await expect(prepareManagedPolicy({ custodianAccountId: custodian.id, input: untilDeleteInput }))
            .rejects.toMatchObject({ code: 'permission_denied' });
        await expect(admitManagedPolicy({ custodianAccountId: custodian.id, input: untilDeleteInput }))
            .rejects.toMatchObject({ code: 'permission_denied' });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: untilDeleteRow.id } })).toMatchObject({
            desired: 'start',
            intentRevision: 0,
            retention: { kind: 'until-delete' },
            cleanup: null,
            archivedAt: null,
        });

        // The signed idle handoff uses the enrolled Machine and the revision published after deleting the Session.
        for (const effect of ['stop', 'delete'] as const) {
            const guest = await makeGuest();
            const sessionId = randomUUID();
            const row = await db.managedMachine.create({ data: {
                homeId, custodianAccountId: custodian.id, enrolledMachineId: guest.machineId,
                controllerMachineId: controller.id, controllerInstallationId: controllerRef.installationId,
                admittedActionRequestId: randomUUID(),
                admittedInput: { enrollmentAccountId: custodian.id, creationScopeRetention: { effect, source: { kind: 'session', sessionId } } },
                launch, resource, allocation: 'bound', creationState: 'active', desired: 'start',
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            } });
            await db.session.create({ data: { id: sessionId, accountId: custodian.id, tag: sessionId,
                metadata: '{}', encryptionMode: 'plain', managedCreationId: row.id } });
            expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: custodian.id, sessionId })).toEqual({ ok: true });
            expect(await db.session.findUnique({ where: { id: sessionId } })).toBeNull();
            const ended = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
            const decision = { kind: 'idle' as const, since: 1_000, confirmedAt: 61_000 };
            const input = {
                homeId, managedId: row.id, expectedIntentRevision: ended.intentRevision, requestId: randomUUID(),
                controller: controllerRef, purpose: { kind: 'retention' as const,
                    evidence: signIdleEvidence(guest, row.id, decision, ended.intentRevision) },
            };
            await expect(prepareManagedPolicy({ custodianAccountId: custodian.id, input })).resolves.toMatchObject({
                machine: { id: row.id, desired: effect, desiredWhen: 'now' },
            });
            await expect(admitManagedPolicy({ custodianAccountId: custodian.id, input })).resolves.toMatchObject({
                machine: { id: row.id, desired: effect, desiredWhen: 'now', intentRevision: ended.intentRevision + 1 },
                replayed: false,
            });
        }

        // 2) Unenrolled resource-bound rows: ended session with unused(afterMs: 0, delete) admits delete; until-delete refuses permission_denied.
        const scope = { effect: 'delete' as const, source: { kind: 'session' as const, sessionId: randomUUID() } };
        const unusedBoundRow = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: custodian.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId!,
                admittedActionRequestId: randomUUID(),
                admittedInput: { enrollmentAccountId: custodian.id, acquisitionMode: 'resource-bound', creationScopeRetention: scope },
                launch,
                resource,
                allocation: 'bound',
                creationState: 'active',
                desired: 'stop',
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false,
            },
        });
        const untilDeleteBoundRow = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: custodian.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId!,
                admittedActionRequestId: randomUUID(),
                admittedInput: { enrollmentAccountId: custodian.id, acquisitionMode: 'resource-bound' },
                launch,
                resource,
                allocation: 'bound',
                creationState: 'active',
                desired: 'start',
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false,
            },
        });

        await db.session.create({ data: { id: scope.source.sessionId, accountId: custodian.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', managedCreationId: unusedBoundRow.id } });
        expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: custodian.id,
            sessionId: scope.source.sessionId })).toEqual({ ok: true });
        const endedBoundRow = await db.managedMachine.findUniqueOrThrow({ where: { id: unusedBoundRow.id } });
        expect(projectManagedMachine(endedBoundRow).creationScopeRetention).toEqual({ ...scope, endedAt: expect.any(Number) });
        await expect(admitManagedPolicy({
            custodianAccountId: custodian.id,
            input: {
                homeId,
                managedId: unusedBoundRow.id,
                expectedIntentRevision: endedBoundRow.intentRevision,
                requestId: randomUUID(),
                controller: controllerRef,
                purpose: { kind: 'retention' },
            },
        })).resolves.toMatchObject({
            machine: { id: unusedBoundRow.id, desired: 'delete', desiredWhen: 'now', intentRevision: endedBoundRow.intentRevision + 1 },
            replayed: false,
        });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: unusedBoundRow.id } })).toMatchObject({
            desired: 'delete',
            cleanup: { disposition: 'pending', reason: 'delete_requested' },
        });

        const reopenedId = randomUUID();
        const reopenedRow = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            admittedActionRequestId: randomUUID(),
            admittedInput: { enrollmentAccountId: custodian.id, acquisitionMode: 'resource-bound',
                creationScopeRetention: { effect: 'delete', source: { kind: 'session', sessionId: reopenedId } } },
            launch, resource, allocation: 'bound', creationState: 'active', desired: 'start',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        await db.session.create({ data: { id: reopenedId, accountId: custodian.id, tag: reopenedId,
            metadata: '{}', encryptionMode: 'plain', managedCreationId: reopenedRow.id } });
        await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: reopenedId, wasArchived: false, archivedAt: new Date() }));
        const read = () => db.managedMachine.findUniqueOrThrow({ where: { id: reopenedRow.id } });
        await admitManagedPolicy({ custodianAccountId: custodian.id, input: { homeId, managedId: reopenedRow.id,
            expectedIntentRevision: (await read()).intentRevision, requestId: randomUUID(), controller: controllerRef, purpose: { kind: 'retention' } } });
        const resume = async () => admitManagedPolicy({ custodianAccountId: custodian.id, input: { homeId, managedId: reopenedRow.id,
            expectedIntentRevision: (await read()).intentRevision, requestId: randomUUID(), controller: controllerRef, purpose: { kind: 'creation-cleanup' } } });
        await expect(resume()).resolves.toMatchObject({ replayed: true });
        await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: reopenedId, wasArchived: true, archivedAt: null }));
        await expect(resume()).rejects.toMatchObject({ code: 'resource_mismatch' });

        const untilDeleteBoundInput = {
            homeId,
            managedId: untilDeleteBoundRow.id,
            expectedIntentRevision: 0,
            requestId: randomUUID(),
            controller: controllerRef,
            purpose: { kind: 'retention' as const },
        };
        await expect(prepareManagedPolicy({ custodianAccountId: custodian.id, input: untilDeleteBoundInput }))
            .rejects.toMatchObject({ code: 'permission_denied' });
        await expect(admitManagedPolicy({ custodianAccountId: custodian.id, input: untilDeleteBoundInput }))
            .rejects.toMatchObject({ code: 'permission_denied' });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: untilDeleteBoundRow.id } })).toMatchObject({
            desired: 'start',
            intentRevision: 0,
            retention: { kind: 'until-delete' },
            cleanup: null,
            archivedAt: null,
        });
    });
});
