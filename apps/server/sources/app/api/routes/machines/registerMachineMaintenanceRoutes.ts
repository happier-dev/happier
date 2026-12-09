import type { Server } from 'socket.io';
import {
    MachineRebootInputV1Schema,
    MachineRebootResultV1Schema,
} from '@happier-dev/protocol';
import {
    MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
    MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
    MachineMaintenanceFailureV1Schema,
    MachineMaintenanceGetInputV1Schema,
    MachineMaintenanceGetResultV1Schema,
    MachineMaintenanceSetInputV1Schema,
    MachineMaintenanceSetResultV1Schema,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { z } from 'zod/mini';

import {
    readMachineMaintenancePolicyInTx,
    setMachineMaintenancePolicyInTx,
} from '@/app/machines/machineMaintenancePolicy';
import {
    dispatchManagedServerRepairReboot,
    type ManagedServerRepairDispatchInput,
    type ManagedServerRepairDispatchResult,
} from '@/app/machines/managedServerRepairDispatch';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import type { Fastify } from '../../types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '../../utils/requirePresentUser';

const RepairRebootSuccessResponseSchema = z.union([
    z.strictObject({
        ok: z.literal(true),
        path: z.literal('daemon_reboot'),
        occurrenceStartDate: z.string(),
    }),
    z.strictObject({
        ok: z.literal(true),
        path: z.literal('ssh_repair'),
        occurrenceStartDate: z.string(),
        cleanupFailure: z.optional(z.literal('repair_key_cleanup_failed')),
    }),
]);

const RepairRebootConflictResponseSchema = z.union([
    z.strictObject({
        ok: z.literal(false),
        error: z.enum(['repair_credential_not_ready', 'daemon_reboot_unsupported']),
    }),
    z.strictObject({
        ok: z.literal(false),
        error: z.literal('daemon_reboot_refused'),
        refusal: MachineRebootResultV1Schema,
    }).check(z.refine(body => body.refusal.kind !== 'accepted')),
    z.strictObject({
        ok: z.literal(false),
        error: z.literal('power_control_unavailable'),
        canControlPower: z.literal(false),
    }),
    z.strictObject({
        ok: z.literal(false),
        error: z.literal('maintenance_not_admitted'),
        admission: z.object({
            admitted: z.literal(false),
            mode: z.enum(['off', 'ask', 'automatic']),
            reason: z.enum([
                'policy_off',
                'approval_required',
                'window_not_configured',
                'outside_window',
                'occurrence_already_consumed',
            ]),
            occurrenceStartDate: z.optional(z.string()),
            window: z.optional(z.record(z.string(), z.unknown())),
        }),
    }),
]);

const RepairRebootUpstreamFailureResponseSchema = z.union([
    z.strictObject({
        ok: z.literal(false),
        error: z.literal('daemon_reboot_failed'),
        cause: z.string(),
    }),
    z.strictObject({
        ok: z.literal(false),
        error: z.enum(['ssh_host_key_changed', 'repair_ssh_failed']),
        cleanupFailure: z.optional(z.literal('repair_key_cleanup_failed')),
    }),
]);

function repairRebootHttpStatus(result: ManagedServerRepairDispatchResult): 200 | 403 | 404 | 409 | 502 | 503 {
    if (result.ok) return 200;
    if (result.error === 'machine_unavailable') return 404;
    if (result.error === 'repair_not_enrolled') return 403;
    if (
        result.error === 'maintenance_not_admitted'
        || result.error === 'power_control_unavailable'
        || result.error === 'repair_credential_not_ready'
        || result.error === 'daemon_reboot_unsupported'
        || result.error === 'daemon_reboot_refused'
    ) {
        return 409;
    }
    if (result.error === 'daemon_presence_unknown') {
        return 503;
    }
    return 502;
}

export function registerMachineMaintenanceRoutes(
    app: Fastify,
    options?: Readonly<{
        runRepairSshReboot?: ManagedServerRepairDispatchInput['runRepairSshReboot'];
    }>,
): void {
    app.post(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_GET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate],
        schema: {
            body: MachineMaintenanceGetInputV1Schema,
            response: {
                200: MachineMaintenanceGetResultV1Schema,
                403: MachineMaintenanceFailureV1Schema,
                404: MachineMaintenanceFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const result = await inReadSnapshot(tx => readMachineMaintenancePolicyInTx(tx, {
            actorAccountId: request.userId,
            machineId: request.body.machineId,
        }));
        return reply.code(result.ok ? 200 : result.error === 'machine_unavailable' ? 404 : 403).send(result);
    });

    app.post(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_SET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: MachineMaintenanceSetInputV1Schema,
            response: {
                200: MachineMaintenanceSetResultV1Schema,
                403: z.union([PresentUserRequiredResponseSchema, MachineMaintenanceFailureV1Schema]),
                404: MachineMaintenanceFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const { machineId, window, grants } = request.body;
        const result = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
            actorAccountId: request.userId,
            machineId,
            window,
            grants,
        }));
        return reply.code(result.ok ? 200 : result.error === 'machine_unavailable' ? 404 : 403).send(result);
    });

    app.post('/v1/machines/:id/repair/reboot', {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.strictObject({ id: z.string().check(z.minLength(1)) }),
            body: z.optional(z.strictObject({
                requirePowerControl: z.optional(z.boolean()),
            })),
            response: {
                200: RepairRebootSuccessResponseSchema,
                403: z.union([
                    PresentUserRequiredResponseSchema,
                    z.strictObject({ ok: z.literal(false), error: z.literal('repair_not_enrolled') }),
                ]),
                404: z.strictObject({ ok: z.literal(false), error: z.literal('machine_unavailable') }),
                409: RepairRebootConflictResponseSchema,
                502: RepairRebootUpstreamFailureResponseSchema,
                503: z.strictObject({ ok: z.literal(false), error: z.literal('daemon_presence_unknown') }),
            },
        },
    }, async (request, reply) => {
        const result = await dispatchManagedServerRepairReboot({
            accountId: request.userId,
            machineId: request.params.id,
            ...(request.body?.requirePowerControl !== undefined
                ? { requirePowerControl: request.body.requirePowerControl }
                : {}),
            io: app.machineDaemonPresence as Server | undefined,
            dispatchLiveDaemonReboot: async ({ accountId, machineId, installationId }) => {
                if (!app.forwardRpcForUser) {
                    return { ok: false, error: 'rpc_forwarder_unavailable' };
                }
                const expectedInstallationId = installationId?.trim();
                if (!expectedInstallationId) {
                    return { ok: false, error: 'installation_identity_unavailable' };
                }
                const serverId = await getOrCreateServerIdentityId(process.env);
                const parsedInput = MachineRebootInputV1Schema.safeParse({
                    serverId,
                    machineId,
                    expectedInstallationId,
                });
                if (!parsedInput.success) {
                    return { ok: false, error: 'invalid_reboot_input' };
                }
                const forwarded = await app.forwardRpcForUser({
                    userId: accountId,
                    method: `${machineId}:${RPC_METHODS.MACHINES_REBOOT}`,
                    params: parsedInput.data,
                });
                if (!forwarded.ok) {
                    return { ok: false, error: forwarded.errorCode ?? forwarded.error };
                }
                const parsedResult = MachineRebootResultV1Schema.safeParse(forwarded.result);
                if (!parsedResult.success) {
                    return { ok: false, error: 'invalid_reboot_result' };
                }
                if (parsedResult.data.kind === 'accepted') {
                    return { ok: true };
                }
                return { ok: false, refusal: parsedResult.data };
            },
            ...(options?.runRepairSshReboot ? { runRepairSshReboot: options.runRepairSshReboot } : {}),
        });
        return reply.code(repairRebootHttpStatus(result)).send(result);
    });
}
