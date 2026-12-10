import {
    ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1,
    CloudMachineDefaultAccessV1Schema,
    MachineAccessClassV1Schema,
} from '@happier-dev/protocol/machines/machineAccessV1';
import { auth } from '@/app/auth/auth';
import { PresentUserRequiredResponseSchema, requireNonMachinePresentUserSignIn } from '@/app/api/utils/requirePresentUser';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import type { Fastify } from '../../types';

export function registerCloudMachineDefaultAccessRoutes(app: Fastify): void {
    const preHandler = [app.authenticate, requireNonMachinePresentUserSignIn];
    const response = { 200: CloudMachineDefaultAccessV1Schema, 403: PresentUserRequiredResponseSchema };

    app.get(ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1, {
        preHandler,
        schema: { response },
    }, async (request, reply) => {
        const account = await db.account.findUniqueOrThrow({
            where: { id: request.userId },
            select: { cloudMachineDefaultAccess: true },
        });
        return reply.send({ cloudMachineDefaultAccess: MachineAccessClassV1Schema.parse(account.cloudMachineDefaultAccess) });
    });

    app.put(ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1, {
        preHandler,
        schema: { body: CloudMachineDefaultAccessV1Schema, response },
    }, async (request, reply) => {
        const { userId: accountId, authSignInId: signInId, authTokenEpoch: tokenEpoch } = request;
        const { cloudMachineDefaultAccess } = request.body;
        const updated = await inTx(async tx => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'exclusive');
            const credential = await auth.isSignedCredentialCurrent(tx, { accountId, signInId, tokenEpoch });
            if (credential?.signIn?.machineId !== null) return false;
            await tx.account.update({ where: { id: accountId }, data: { cloudMachineDefaultAccess }, select: { id: true } });
            return true;
        });
        if (!updated) return reply.code(403).send({ error: 'present_user_required' });
        return reply.send({ cloudMachineDefaultAccess });
    });
}
