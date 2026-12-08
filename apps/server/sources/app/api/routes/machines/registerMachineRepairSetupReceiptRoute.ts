import { MachineRepairSetupReceiptV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { z } from 'zod/mini';

import { activateRepairCredentialInTx } from '@/app/machines/repairCredential';
import { inTx } from '@/storage/inTx';
import type { Fastify } from '../../types';

export function registerMachineRepairSetupReceiptRoute(app: Fastify): void {
    app.post('/v1/machines/:id/repair/setup-receipt', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ id: z.string().check(z.minLength(1)) }),
            body: MachineRepairSetupReceiptV1Schema,
            response: { 200: z.strictObject({ ok: z.literal(true) }),
                403: z.strictObject({ ok: z.literal(false), error: z.literal('repair_setup_refused') }) },
        },
    }, async (request, reply) => {
        if (request.params.id !== request.body.machineId) return reply.code(403).send({ ok: false, error: 'repair_setup_refused' });
        const result = await inTx(tx => activateRepairCredentialInTx(tx, request.userId, request.body));
        return result === 'activated' ? reply.send({ ok: true }) : reply.code(403).send({ ok: false, error: 'repair_setup_refused' });
    });
}
