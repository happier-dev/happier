import { z } from 'zod/mini';
import { decodeEncryptedDataKeyEnvelopeV1Base64 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readMachineInstallationDataKeyInTx, setMachineInstallationDataKeyInTx } from '@/app/machines/machineInstallationDataKey';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { PresentUserRequiredResponseSchema, requireOwnSignIn } from '@/app/api/utils/requirePresentUser';
import type { Fastify } from '../../types';

const params = z.strictObject({ id: z.string().check(z.minLength(1)) });

/** The Machine data key sealed to the Machine's own installation, for the custodian Account only. */
export function registerMachineInstallationDataKeyRoutes(app: Fastify): void {
    app.get('/v1/machines/:id/installation-data-key', {
        preHandler: app.authenticate,
        schema: {
            params,
            response: {
                200: z.strictObject({ installationDataEncryptionKey: z.nullable(z.string()) }),
                404: z.strictObject({ error: z.literal('machine-not-found') }),
            },
        },
    }, async (request, reply) => {
        const read = await readMachineInstallationDataKeyInTx(db, { accountId: request.userId, machineId: request.params.id });
        if (!read.ok) return reply.code(404).send({ error: 'machine-not-found' });
        const key = read.installationDataEncryptionKey;
        return reply.send({ installationDataEncryptionKey: key ? encodeBase64(key) : null });
    });

    app.put('/v1/machines/:id/installation-data-key', {
        preHandler: [app.authenticate, requireOwnSignIn],
        schema: {
            params,
            body: z.strictObject({ installationDataEncryptionKey: z.string() }),
            response: {
                200: z.strictObject({ success: z.literal(true) }),
                400: z.strictObject({ error: z.literal('invalid-envelope') }),
                403: PresentUserRequiredResponseSchema,
                404: z.strictObject({ error: z.literal('machine-not-found') }),
                409: z.strictObject({ error: z.enum(['installation-data-key-already-set', 'machine-recipient-unavailable']) }),
            },
        },
    }, async (request, reply) => {
        const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(request.body.installationDataEncryptionKey);
        if (!envelope) return reply.code(400).send({ error: 'invalid-envelope' });
        const set = await inTx(tx => setMachineInstallationDataKeyInTx(tx, {
            accountId: request.userId, machineId: request.params.id, installationDataEncryptionKey: envelope,
        }));
        if (set.ok) return reply.send({ success: true });
        if (set.reason === 'not-found') return reply.code(404).send({ error: 'machine-not-found' });
        return reply.code(409).send({ error: set.reason === 'already-set' ? 'installation-data-key-already-set' : 'machine-recipient-unavailable' });
    });
}
