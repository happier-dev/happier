import { registerManagedAccountHostTests } from './managedMachineOrigination.account.composed.fixture';
import { expect, onTestFinished } from 'vitest';
import { ManagedAdmissionInputV1Schema, ManagedAdmissionOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';

async function openManagedAdmissionReplayHome({ homeId, accountId }: Readonly<{ homeId: string; accountId: string }>) {
    const { createLightSqliteHarness } = await import('../../../../../server/sources/testkit/lightSqliteHarness');
    const { createAuthenticatedTestApp } = await import('../../../../../server/sources/app/api/testkit/sqliteFastify');
    const { registerManagedMachineRoutes } = await import('../../../../../server/sources/app/machines/managed/managedRoutes');
    const { db } = await import('../../../../../server/sources/storage/db');
    const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-admission-replay-', initAuth: false, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
    onTestFinished(() => database.close());
    await db.account.create({ data: { id: accountId, encryptionMode: 'e2ee' } });
    const app = createAuthenticatedTestApp();
    onTestFinished(() => app.close());
    registerManagedMachineRoutes(app);
    await app.ready();
    let first: Readonly<{ requestId: string; managedId: string; ciphertext: string }> | undefined;
    return async (operand: unknown) => {
        const payload = ManagedAdmissionInputV1Schema.parse(operand);
        const { input, requestId } = payload;
        if (!('oneOffSetupContent' in input) || !input.oneOffSetupContent) throw new Error('Expected the App to seal setup');
        const ciphertext = input.oneOffSetupContent.c;
        const post = (body: typeof payload) => app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit',
            headers: { 'x-test-user-id': accountId }, payload: body });
        const admitted = await post(payload);
        expect(admitted.statusCode, admitted.body).toBe(200);
        const result = ManagedAdmissionOutputV1Schema.parse(admitted.json());
        if (first === undefined) {
            expect(result).toMatchObject({ replayed: false });
            first = { requestId, managedId: result.machine.id, ciphertext };
        } else {
            expect(requestId).toBe(first.requestId);
            expect(ciphertext).not.toBe(first.ciphertext);
            expect(result).toMatchObject({ replayed: true, machine: { id: first.managedId } });
            const { oneOffSetupContent, ...withoutSetup } = input;
            const changed = await post({ ...payload, input: withoutSetup });
            expect(changed.statusCode).toBe(409);
            expect(changed.json()).toMatchObject({ code: 'request_conflict' });
        }
        const rows = await db.managedMachine.findMany({ where: { custodianAccountId: accountId } });
        expect(rows).toEqual([expect.objectContaining({ id: first.managedId,
            admittedInput: expect.objectContaining({ computeInput: expect.objectContaining({
                oneOffSetupContent: { t: 'encrypted', c: first.ciphertext },
            }) }),
        })]);
        return Response.json(result);
    };
}

registerManagedAccountHostTests('native', openManagedAdmissionReplayHome);
