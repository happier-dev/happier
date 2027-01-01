import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
    ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
    CALLER_MACHINE_DRIVE_REACH_PATH_V1,
    MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
    MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
} from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';

import { auth } from '@/app/auth/auth';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, getActivePrismaRuntime } from '@/storage/db';
import { observeSqliteRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readMachineDriveRefusalInTx } from '@/app/machines/machineDriveReach';
import { machinesRoutes } from './machinesRoutes';
import { registerMachineDriveReachRoutes } from './registerMachineDriveReachRoutes';

describe('registerMachineDriveReachRoutes (canonical Home-domain Actions)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machine-drive-reach-actions-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('serves all four canonical Home-domain Action paths, persists updates, and fails closed for machine sign-ins and missing machines', async () => {
        const account = await db.account.create({
            data: { publicKey: `drive-reach-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                active: true,
                metadata: '{}',
            },
        });
        const deviceToken = await auth.createToken(account.id, undefined, {
            signIn: 'new',
            kind: 'account',
            authority: 'present_user',
        });
        const terminalToken = await auth.createToken(account.id, undefined, {
            signIn: 'new',
            kind: 'terminal',
            authority: 'account_automation',
        });
        const terminalSignInId = (await auth.verifyToken(terminalToken))?.signIn?.id;
        expect(terminalSignInId).toBeTruthy();
        await db.machine.update({ where: { id: machine.id }, data: { signInId: terminalSignInId } });

        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerMachineDriveReachRoutes(app);

        try {
            const callAction = async (
                actionId:
                    | typeof ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1
                    | typeof ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1
                    | typeof MACHINE_DRIVE_REACH_GET_ACTION_ID_V1
                    | typeof MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
                input: unknown,
                token: string,
            ) => {
                const bound = bindHomeDomainActionHttpRequestV1(actionId, input);
                if (bound.method !== 'GET' && bound.method !== 'PUT') {
                    throw new Error(`Unexpected Drive Reach Action method: ${bound.method}`);
                }
                return app.inject({
                    method: bound.method,
                    url: bound.path,
                    headers: {
                        authorization: `Bearer ${token}`,
                        ...(bound.body !== undefined ? { 'content-type': 'application/json' } : {}),
                    },
                    ...(bound.body !== undefined ? { payload: JSON.stringify(bound.body) } : {}),
                });
            };

            // 1. Account default read + write via canonical Action paths
            const initialAccount = await callAction(ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, {}, deviceToken);
            expect(initialAccount.statusCode).toBe(200);
            expect(initialAccount.json()).toEqual({ rule: { kind: 'any' }, override: null });

            const setAccount = await callAction(
                ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
                { rule: { kind: 'own_machine' } },
                deviceToken,
            );
            expect(setAccount.statusCode).toBe(200);
            expect(setAccount.json()).toEqual({ rule: { kind: 'own_machine' }, override: { kind: 'own_machine' } });

            // 2. Per-Machine read + write + reset via canonical Action paths
            const initialMachine = await callAction(
                MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
                { machineId: machine.id },
                deviceToken,
            );
            expect(initialMachine.statusCode).toBe(200);
            expect(initialMachine.json()).toEqual({
                rule: { kind: 'own_machine' },
                override: null,
                accountDefault: { kind: 'own_machine' },
            });

            const setMachine = await callAction(
                MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
                { machineId: machine.id, rule: { kind: 'machines', machineIds: [machine.id] } },
                deviceToken,
            );
            expect(setMachine.statusCode).toBe(200);
            expect(setMachine.json()).toEqual({
                rule: { kind: 'machines', machineIds: [machine.id] },
                override: { kind: 'machines', machineIds: [machine.id] },
                accountDefault: { kind: 'own_machine' },
            });

            let standalonePolicyReads = 0;
            const stopObserving = observeSqliteRequests({ before: request => {
                if (request.model === 'Machine' && selectsField(request, 'driveReach')) standalonePolicyReads += 1;
            } });
            try {
                const callerReach = await app.inject({
                    method: 'GET', url: CALLER_MACHINE_DRIVE_REACH_PATH_V1,
                    headers: { authorization: `Bearer ${terminalToken}` },
                });
                expect(callerReach.statusCode).toBe(200);
                expect(callerReach.json()).toEqual({ rule: { kind: 'machines', machineIds: [machine.id] } });
                expect(standalonePolicyReads).toBe(0);
            } finally { stopObserving(); }

            // 3. Fail-closed: machine-bound sign-in cannot read or mutate drive reach
            for (const attempt of [
                await callAction(ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, {}, terminalToken),
                await callAction(ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, { rule: { kind: 'any' } }, terminalToken),
                await callAction(MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, { machineId: machine.id }, terminalToken),
                await callAction(MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, { machineId: machine.id, rule: { kind: 'any' } }, terminalToken),
            ]) {
                expect(attempt.statusCode).toBe(403);
                expect(attempt.json()).toEqual({ error: 'present_user_required' });
            }

            // 4. Missing machine returns typed 404 not_found
            const missingRead = await callAction(
                MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
                { machineId: 'missing-machine-id' },
                deviceToken,
            );
            expect(missingRead.statusCode).toBe(404);
            expect(missingRead.json()).toEqual({ error: 'not_found' });
        } finally {
            await app.close();
        }
    });

    it('lets a computer kept from 0.2 drive the Account\'s other computers unless the person set a limit', async () => {
        const account = await db.account.create({
            data: { publicKey: `drive-reach-kept-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const kept = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, active: true, metadata: '{}',
            installationKeyIsPredecessor: true, signInId: null,
        } });
        const other = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, active: true, metadata: '{}',
        } });
        const refusal = () => db.$transaction(tx => readMachineDriveRefusalInTx(tx, {
            callerMachineId: kept.id, targetMachineId: other.id,
        }));
        const refused = (kind: string) => ({ kind: 'denied', code: 'machine_reach_denied', details: { rule: { kind } } });

        expect(await refusal()).toBeNull();

        // 0.2's own "other computers off" arrives as the Account rule.
        await db.account.update({ where: { id: account.id }, data: { machineDriveReach: { kind: 'own_machine' } } });
        expect(await refusal()).toMatchObject(refused('own_machine'));

        await db.account.update({ where: { id: account.id }, data: { machineDriveReach: { kind: 'any' } } });
        await db.machine.update({ where: { id: kept.id }, data: { driveReach: { kind: 'own_machine' } } });
        expect(await refusal()).toMatchObject(refused('own_machine'));

        await db.machine.update({ where: { id: kept.id }, data: { driveReach: getActivePrismaRuntime().DbNull, accessClass: 'restricted' } });
        expect(await refusal()).toMatchObject(refused('own_machine'));
    });

    it('registers the drive reach routes through machinesRoutes(app)', async () => {
        const account = await db.account.create({
            data: { publicKey: `drive-reach-wired-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const deviceToken = await auth.createToken(account.id, undefined, {
            signIn: 'new',
            kind: 'account',
            authority: 'present_user',
        });

        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app);
        await app.ready();

        try {
            const bound = bindHomeDomainActionHttpRequestV1(ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, {});
            if (bound.method !== 'GET') {
                throw new Error(`Unexpected Account Drive Reach read method: ${bound.method}`);
            }
            const response = await app.inject({
                method: bound.method,
                url: bound.path,
                headers: { authorization: `Bearer ${deviceToken}` },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ rule: { kind: 'any' }, override: null });
        } finally {
            await app.close();
        }
    });
});
