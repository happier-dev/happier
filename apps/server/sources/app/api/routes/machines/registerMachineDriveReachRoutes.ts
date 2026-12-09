import { z } from 'zod/mini';
import {
    ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
    ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
    CALLER_MACHINE_DRIVE_REACH_PATH_V1,
    MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
    MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
    MachineDriveReachReadV1Schema,
    MachineDriveReachMachineReadV1Schema,
    MachineDriveReachAccountWriteV1Schema,
    MachineDriveReachWriteV1Schema,
    MachineReachV1Schema,
} from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { auth } from '@/app/auth/auth';
import { PresentUserRequiredResponseSchema, requireNonMachinePresentUserSignIn } from '@/app/api/utils/requirePresentUser';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { machineDriveReachFields, readEffectiveMachineDriveReachInTx, resolveMachineDriveReach, resolveStoredMachineDriveReach } from '@/app/machines/machineDriveReach';
import { getActivePrismaRuntime } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import type { Fastify } from '../../types';

const missing = z.strictObject({ error: z.literal('not_found') });
const responses = { 200: MachineDriveReachReadV1Schema, 403: PresentUserRequiredResponseSchema, 404: missing };
const machineResponses = { ...responses, 200: MachineDriveReachMachineReadV1Schema };
const params = z.strictObject({ machineId: z.string().check(z.minLength(1)) });
const ownership = { revokedAt: null, replacedByMachineId: null } as const;

export function registerMachineDriveReachRoutes(app: Fastify): void {
    const appSignIn = [app.authenticate, requireNonMachinePresentUserSignIn];
    app.get(CALLER_MACHINE_DRIVE_REACH_PATH_V1, {
        preHandler: app.authenticate,
        schema: { response: { 200: z.strictObject({ rule: MachineReachV1Schema }) } },
    }, async request => ({
        rule: await inReadSnapshot(async tx => (await readEffectiveMachineDriveReachInTx(tx, request.authMachineId ?? null)).rule),
    }));

    app.get(homeDomainActionPathForMethod(MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, 'GET'), {
        preHandler: appSignIn,
        schema: { params, response: machineResponses },
    }, async (request, reply) => {
        const row = await inReadSnapshot(tx => tx.machine.findFirst({
            where: { id: request.params.machineId, accountId: request.userId, ...ownership },
            select: machineDriveReachFields,
        }));
        if (!row) return reply.code(404).send({ error: 'not_found' });
        return reply.send({
            rule: resolveMachineDriveReach(row),
            accountDefault: resolveMachineDriveReach({ ...row, driveReach: null }),
            override: row.driveReach == null ? null : resolveStoredMachineDriveReach(row.driveReach, null),
        });
    });

    app.put(homeDomainActionPathForMethod(MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, 'PUT'), {
        preHandler: appSignIn,
        schema: { params, body: MachineDriveReachWriteV1Schema, response: machineResponses },
    }, async (request, reply) => {
        const { userId: accountId, authSignInId: signInId, authTokenEpoch: tokenEpoch } = request;
        const rule = request.body.rule;
        const result = await inTx(async tx => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'exclusive');
            const credential = await auth.isSignedCredentialCurrent(tx, { accountId, signInId, tokenEpoch });
            if (credential?.signIn?.machineId !== null) return { error: 'present_user_required' } as const;
            const update = await tx.machine.updateMany({
                where: { id: request.params.machineId, accountId, ...ownership },
                data: { driveReach: rule ?? getActivePrismaRuntime().DbNull },
            });
            if (update.count === 0) return { error: 'not_found' } as const;
            const row = await tx.machine.findUniqueOrThrow({
                where: { accountId_id: { accountId, id: request.params.machineId } },
                select: machineDriveReachFields,
            });
            const accountDefault = resolveMachineDriveReach({ ...row, driveReach: null });
            return { rule: resolveMachineDriveReach(row), override: rule, accountDefault };
        });
        if ('error' in result) return result.error === 'present_user_required'
            ? reply.code(403).send({ error: result.error }) : reply.code(404).send({ error: result.error });
        return reply.send(result);
    });

    app.get(homeDomainActionPathForMethod(ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, 'GET'), {
        preHandler: appSignIn,
        schema: { response: responses },
    }, async (request, reply) => {
        const account = await inReadSnapshot(tx => tx.account.findUniqueOrThrow({
            where: { id: request.userId }, select: { machineDriveReach: true },
        }));
        const rule = resolveStoredMachineDriveReach(account.machineDriveReach, null);
        return reply.send({ rule, override: account.machineDriveReach == null ? null : rule });
    });

    app.put(homeDomainActionPathForMethod(ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, 'PUT'), {
        preHandler: appSignIn,
        schema: {
            body: MachineDriveReachAccountWriteV1Schema,
            response: responses,
        },
    }, async (request, reply) => {
        const { userId: accountId, authSignInId: signInId, authTokenEpoch: tokenEpoch } = request;
        const rule = request.body.rule ?? { kind: 'any' as const };
        const result = await inTx(async tx => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'exclusive');
            const credential = await auth.isSignedCredentialCurrent(tx, { accountId, signInId, tokenEpoch });
            if (credential?.signIn?.machineId !== null) return null;
            if (request.body.ifUnset) {
                const account = await tx.account.findUniqueOrThrow({
                    where: { id: accountId }, select: { machineDriveReach: true },
                });
                if (account.machineDriveReach != null) return resolveStoredMachineDriveReach(account.machineDriveReach, null);
            }
            await tx.account.update({ where: { id: accountId }, data: { machineDriveReach: rule } });
            return rule;
        });
        if (!result) return reply.code(403).send({ error: 'present_user_required' });
        return reply.send({ rule: result, override: result });
    });
}
