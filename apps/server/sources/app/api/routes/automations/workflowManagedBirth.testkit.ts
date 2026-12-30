import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionApi';
import { projectTriageEntryAutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { registerWorkflowRunStorageRoutes } from './registerWorkflowRunStorageRoutes';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';

export async function exerciseRefusedDedicatedWorkflowBirth() {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const controller = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id, installationId: randomUUID(), metadata: '{}' } });
    const guest = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
    const homeId = await getOrCreateServerIdentityId();
    const runId = randomUUID();
    const source = { kind: 'run', source: { kind: 'workflow_run', runId } };
    const managed = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
        controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
        admittedActionRequestId: randomUUID(), admittedInput: { workflowRunId: runId, enrollmentAccountId: account.id,
            creationScopeRetention: { effect: 'delete', source } }, launch: {}, retention: {}, wakeOnAcceptedMessage: false,
        allocation: 'bound', enrolledMachineId: guest.id } });
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } },
        ] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: guest.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: guest.id, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId }, acceptedSnapshot }));
    await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app, {
        verifyPublisher: async () => ({ machineId: guest.id, installationId: guest.installationId!,
            requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) }),
    }), async app => {
        const post = (actor: string, refusedRunId = runId, managedCreation: Record<string, unknown> = { homeId, managedId: managed.id }) =>
            app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage', headers: { 'x-test-user-id': actor },
                payload: { operation: 'admit', publisherMachineId: guest.id, runId: refusedRunId, origin: { kind: 'direct' }, machineId: guest.id,
                    accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, acceptedEnvelope, managedCreation } });
        const read = () => db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
        expect((await post(custodian.id)).statusCode).toBe(403);
        expect((await post(account.id, randomUUID())).statusCode).toBe(403);
        expect((await read()).intentRevision).toEqual(managed.intentRevision);
        const refused = await post(account.id);
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toEqual({ error: 'run_access_denied' });
        const ended = await read();
        expect(ended.admittedInput).toMatchObject({ creationScopeRetention: { effect: 'delete', source, endedAt: expect.any(Number) } });
        expect((await post(account.id)).json()).toEqual({ error: 'run_access_denied' });
        expect((await read()).intentRevision).toEqual(ended.intentRevision);
        const retry = await post(account.id, runId, { homeId, managedId: managed.id,
            controller: { machineId: controller.id, installationId: controller.installationId! } });
        expect(retry.statusCode, retry.body).toBe(403);
        expect(await db.automationRun.count({ where: { id: runId } })).toBe(0);
    });
    await db.managedMachine.delete({ where: { id: managed.id } });
    await db.machine.deleteMany({ where: { id: { in: [controller.id, guest.id] } } });
    await db.account.deleteMany({ where: { id: { in: [account.id, custodian.id] } } });
}

/** Real HTTP admission and exact lookup, shared by disposable SQLite and PostgreSQL. */
export async function exerciseManagedWorkflowBirth(options: Readonly<{
    measureLookup?: (read: () => Promise<void>) => Promise<void>;
}> = {}) {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const controller = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
    const guest = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
    const homeId = await getOrCreateServerIdentityId();
    const managed = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
        controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
        admittedActionRequestId: randomUUID(), admittedInput: {}, launch: {}, retention: {}, wakeOnAcceptedMessage: false,
        allocation: 'bound', enrolledMachineId: guest.id } });
    const managedCreation = { homeId, managedId: managed.id,
        controller: { machineId: controller.id, installationId: controller.installationId! } };
    const runId = randomUUID();
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } },
        ] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: guest.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: guest.id, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId }, acceptedSnapshot }));
    const body = { operation: 'admit', publisherMachineId: guest.id, runId, origin: { kind: 'direct' }, machineId: guest.id,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, acceptedEnvelope, managedCreation };
    await withAuthenticatedTestApp(app => {
        registerManagedMachineRoutes(app);
        registerWorkflowRunStorageRoutes(app, {
        // Signed publisher verification is the credential boundary; all admission/storage logic is real.
        verifyPublisher: async () => ({ machineId: guest.id, installationId: guest.installationId!,
            requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) }),
        });
    }, async app => {
        const headers = { 'x-test-user-id': account.id };
        const post = (payload: Record<string, unknown>, actor = account.id) => app.inject({ method: 'POST',
            url: '/v3/automations/runs/workflow-storage', headers: { ...headers, 'x-test-user-id': actor }, payload });
        const created = await post(body);
        expect(created.statusCode, created.body).toBe(200);
        expect(created.json()).toMatchObject({ kind: 'created', run: { id: runId } });
        expect((await post(body)).json()).toMatchObject({ kind: 'existing', run: { id: runId } });
        const changed = await post({ ...body, managedCreation: { ...managedCreation, managedId: randomUUID() } });
        expect(changed.statusCode).toBe(409);
        const unauthorized = await post({ ...body, runId: randomUUID() }, outsider.id);
        expect(unauthorized.statusCode).toBe(403);
        expect(await db.automationRun.count({ where: { accountId: outsider.id } })).toBe(0);
        const forgedSubjectRunId = randomUUID();
        const forgedSubject = await post({ ...body, runId: forgedSubjectRunId,
            subjectIndex: { subjectKind: 'plugin', subjectKey: 's'.repeat(43) } });
        expect(forgedSubject.statusCode).toBe(403);
        expect(forgedSubject.json()).toEqual({ error: 'run_access_denied' });
        expect(await db.automationRun.count({ where: { id: forgedSubjectRunId } })).toBe(0);
        const ordinaryRunId = randomUUID();
        const ordinary = await post({ ...body, managedCreation: undefined, runId: ordinaryRunId,
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId: ordinaryRunId }, acceptedSnapshot })) });
        expect(ordinary.statusCode, ordinary.body).toBe(200);
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: ordinaryRunId } })).managedCreationId).toBeNull();
        const entry = { source: { pluginId: 'happier.scm.forge.github', localId: 'github-forge' },
            kindId: 'pull-request', collisionScope: 'github:42', entryId: '12' };
        const subjectIndex = projectTriageEntryAutomationSubjectV1(homeId, entry);
        const siblingIndex = projectTriageEntryAutomationSubjectV1(homeId, { ...entry, collisionScope: 'github:43' });
        const admitSubject = async (index: typeof subjectIndex) => {
            const id = randomUUID();
            await admitWorkflowRun({ accountId: account.id, runId: id, origin: { kind: 'direct' }, machineId: guest.id,
                subjectIndex: index, accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
                acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId: id }, acceptedSnapshot })) });
            return id;
        };
        const subjectRunId = await admitSubject(subjectIndex);
        const siblingRunId = await admitSubject(siblingIndex);
        const listSubject = (index: typeof subjectIndex, actor = account.id) => post({ operation: 'list', request: {},
            subjectIndex: index, includeSubjectActiveWaits: true, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }, actor);
        for (const [index, actor, runIds] of [[subjectIndex, account.id, [subjectRunId]], [siblingIndex, account.id, [siblingRunId]],
            [subjectIndex, outsider.id, []]] as const) {
            const page = await listSubject(index, actor);
            expect(page.statusCode, page.body).toBe(200);
            expect(page.json<{ runs: Array<{ id: string }> }>().runs.map(run => run.id)).toEqual(runIds);
        }
        const foreignHome = await post({ ...body, runId: randomUUID(), managedCreation: { ...managedCreation, homeId: randomUUID() } });
        expect(foreignHome.statusCode).toBe(403);
        await db.managedMachine.update({ where: { id: managed.id }, data: { enrolledMachineId: controller.id } });
        expect((await post({ ...body, runId: randomUUID() })).statusCode).toBe(403);
        await db.managedMachine.update({ where: { id: managed.id }, data: { enrolledMachineId: guest.id } });
        await db.managedMachine.update({ where: { id: managed.id }, data: { controllerInstallationId: randomUUID() } });
        expect((await post(body)).json()).toMatchObject({ kind: 'existing', run: { id: runId } });
        const refused = await post({ ...body, runId: randomUUID() });
        expect(refused.statusCode).toBe(403);
        await db.session.createMany({ data: Array.from({ length: 1_000 }, () => ({
            accountId: account.id, tag: randomUUID(), metadata: 'unrelated private Session',
        })) });
        await db.automationRun.createMany({ data: Array.from({ length: 1_000 }, () => ({
            accountId: account.id, linkedAccountId: account.id, originKind: 'direct', causeKind: null, state: 'succeeded', scheduledAt: new Date(), dueAt: new Date(),
            workflowAcceptedSnapshotEnvelope: 'unrelated private Run', workflowCustodyState: 'settled',
        })) });
        // A Session born on the same Machine never overrides the workflow birth.
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            metadata: 'private birth Session', managedCreationId: managed.id } });
        const lookup = (actor = account.id, home = homeId) => app.inject({ method: 'POST',
            url: '/v1/machines/managed/actions/birth.get', headers: { 'x-test-user-id': actor },
            payload: { homeId: home, managedId: managed.id } });
        const checkLookup = async () => {
            const found = await lookup();
            expect(found.statusCode, found.body).toBe(200);
            expect(found.json()).toEqual({ source: { kind: 'run', source: { kind: 'workflow_run', runId } } });
        };
        if (options.measureLookup) await options.measureLookup(checkLookup);
        else await checkLookup();
        expect((await lookup(outsider.id)).json()).toEqual({ source: null });
        expect((await lookup(account.id, randomUUID())).json()).toEqual({ source: null });
        const privateField = await app.inject({ method: 'POST', url: '/v1/machines/managed/actions/birth.get',
            headers, payload: { homeId, managedId: managed.id, title: 'private' } });
        expect(privateField.statusCode).toBe(400);
        // A historical null relationship is never backfilled by admission retry.
        await db.automationRun.update({ where: { id: runId }, data: { managedCreationId: null } });
        expect((await lookup()).json()).toEqual({ source: { kind: 'session', sessionId: session.id } });
        expect((await post(body)).statusCode).toBe(409);
        await db.automationRun.update({ where: { id: runId }, data: { managedCreationId: managed.id } });
        await db.managedMachine.update({ where: { id: managed.id }, data: { controllerInstallationId: managedCreation.controller.installationId } });
        const duplicateRunId = randomUUID();
        const duplicate = await post({ ...body, runId: duplicateRunId,
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId: duplicateRunId }, acceptedSnapshot })) });
        expect(duplicate.statusCode, duplicate.body).toBe(200);
        expect((await lookup()).json()).toEqual({ source: { kind: 'session', sessionId: session.id } });
    });
    await db.automationRun.deleteMany({ where: { accountId: account.id } });
    await db.session.deleteMany({ where: { accountId: account.id } });
    await db.managedMachine.delete({ where: { id: managed.id } });
    await db.machine.deleteMany({ where: { accountId: account.id } });
    await db.account.deleteMany({ where: { id: { in: [account.id, outsider.id] } } });
}
