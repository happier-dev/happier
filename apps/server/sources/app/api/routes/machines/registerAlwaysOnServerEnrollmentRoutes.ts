import { ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    AlwaysOnServerEnrollmentSetFailureV1Schema, AlwaysOnServerEnrollmentSetInputV1Schema, AlwaysOnServerEnrollmentSetResultV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { readManagedWakeTargetBindingInTx } from '@/app/machines/managed/managedWakeBinding';
import { setManagedServerEnrollmentInTx } from '@/app/plans/accountPlanEntitlement';
import { inTx } from '@/storage/inTx';

export function registerAlwaysOnServerEnrollmentRoutes(app: Fastify): void {
    app.post(homeDomainActionPathForMethod(ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: AlwaysOnServerEnrollmentSetInputV1Schema,
            response: {
                200: AlwaysOnServerEnrollmentSetResultV1Schema, 403: PresentUserRequiredResponseSchema,
                404: AlwaysOnServerEnrollmentSetFailureV1Schema, 409: AlwaysOnServerEnrollmentSetFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const { machineId, enabled } = request.body;
        const accountId = request.userId;
        const result = await inTx(async tx => {
            const failure = await setManagedServerEnrollmentInTx(tx, accountId, { machineIds: [machineId], enabled });
            if (failure?.error === 'deployment_access_denied') return { ok: false as const, error: 'machine_unavailable' as const };
            if (failure) return failure;
            const power = await readManagedWakeTargetBindingInTx(tx, { machineId, actorAccountId: accountId });
            return { ok: true as const, machineId, enabled, canControlPower: power?.controllerRole === 'manage' };
        });
        return reply.code(result.ok ? 200 : result.error === 'machine_unavailable' ? 404 : 409).send(result);
    });
}
