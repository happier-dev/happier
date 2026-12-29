import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { MachineRepairInputV1Schema,
    MachineRepairRefusalV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { z } from 'zod';

import { executeManagedRepairAction } from '@/app/machines/managed/managedRepairActions';
import type { Fastify } from '../../types';
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';

export function registerManagedRepairActions(app: Fastify): void {
    for (const actionId of Object.values(MACHINE_REPAIR_ACTION_IDS_V1)) {
        app.post(homeDomainActionPathForMethod(actionId, 'POST'), {
            preHandler: app.authenticate,
            config: { allowAdmittedRemoteMcpAction: true },
            schema: {
                body: MachineRepairInputV1Schema,
                response: { 200: z.unknown(), 403: MachineRepairRefusalV1Schema,
                    404: MachineRepairRefusalV1Schema, 409: MachineRepairRefusalV1Schema },
            },
        }, async (request, reply) => {
            const result = await executeManagedRepairAction(actionId, {
                ...request.body, actorAccountId: request.userId, signal: request.signal,
            });
            if (result.ok) return reply.code(200).send(getActionSpec(actionId).outputSchema!.parse(result.value));
            const status = result.error === 'machine_access_denied' ? 403
                : result.error === 'machine_unavailable' ? 404 : 409;
            return reply.code(status).send(result);
        });
    }
}
