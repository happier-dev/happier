import { ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    AlwaysOnServerEnrollmentSetFailureV1Schema, AlwaysOnServerEnrollmentSetInputV1Schema, AlwaysOnServerEnrollmentSetResultV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import type { Fastify } from '../../types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '../../utils/requirePresentUser';
import { readManagedWakeTargetBindingInTx } from '@/app/machines/managed/managedWakeBinding';
import { setManagedServerEnrollmentInTx } from '@/app/plans/accountPlanEntitlement';
import { readPrivateRepairBrokerEnrollment } from '@/app/machines/privateRepairBrokerHome';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inTx } from '@/storage/inTx';
import { z } from 'zod/mini';
import { acceptHostedTermsOptInInTx, HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';

export function registerAlwaysOnServerEnrollmentRoutes(app: Fastify): void {
    app.post(homeDomainActionPathForMethod(ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: AlwaysOnServerEnrollmentSetInputV1Schema,
            response: {
                200: AlwaysOnServerEnrollmentSetResultV1Schema,
                403: z.union([PresentUserRequiredResponseSchema, AlwaysOnServerEnrollmentSetFailureV1Schema]),
                404: AlwaysOnServerEnrollmentSetFailureV1Schema, 409: AlwaysOnServerEnrollmentSetFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const { machineId, enabled, termsAcceptance, requestRepairAccess } = request.body;
        const accountId = request.userId;
        const result = await inTx(async tx => {
            const failure = await setManagedServerEnrollmentInTx(tx, accountId, { machineIds: [machineId], enabled });
            if (failure?.error === 'deployment_access_denied') return { ok: false as const, error: 'machine_unavailable' as const };
            if (failure) return failure;
            if (enabled) await acceptHostedTermsOptInInTx(tx, {
                accountId, context: 'always_on', acceptance: termsAcceptance, env: process.env,
            });
            const power = await readManagedWakeTargetBindingInTx(tx, { machineId, actorAccountId: accountId });
            return { ok: true as const, machineId, enabled, canControlPower: power?.canControlPower === true };
        }).catch((error: unknown) => {
            if (error instanceof HostedTermsOptInRequiredError) {
                return { ok: false as const, error: 'terms_acceptance_required' as const };
            }
            throw error;
        });
        if (!result.ok) return reply.code(result.error === 'machine_unavailable' ? 404
            : result.error === 'terms_acceptance_required' ? 403 : 409).send(result);
        if (!enabled || requestRepairAccess !== true) return reply.send(result);

        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        try {
            const enrollment = await readPrivateRepairBrokerEnrollment({ homeId: await getOrCreateServerIdentityId(),
                accountId, machineId }, controller.signal);
            return reply.send('kind' in enrollment && enrollment.kind === 'pending_activation'
                ? { ...result, repairPublicKey: enrollment.enrollment.repairPublicKey } : result);
        } finally {
            reply.raw.off('close', abort);
        }
    });
}
