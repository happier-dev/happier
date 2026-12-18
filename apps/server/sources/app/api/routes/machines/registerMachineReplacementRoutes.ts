import { requireNonMachinePresentUserSignIn, PresentUserRequiredResponseSchema } from "@/app/api/utils/requirePresentUser";
import { decodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';
import { applyMachineReplacement, clearMachineReplacement, MachineReplacementWriteConflictError } from "@/app/machines/applyMachineReplacement";
import { readRestoredMachineRunLifecycleCandidateAutomationIds } from '@/app/automations/automationRunLifecycleAdmission';
import { resolveAutomationPresetPoolSelections } from '@/app/automations/automationPresetPoolSelection';
import {
    enforceCurrentAccountStoredContentCompatibilityForHttpRequest,
    readAccountStoredContentCompatibilityForHttpRequest,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { MACHINE_SERIALIZATION_ROW_SELECT, serializeMachineRow } from "@/app/machines/machineSerialization";
import { withManagedWakeAvailabilityInTx } from '@/app/machines/managed/managedWakeAvailability';
import { hasExactMachineReadiness } from "@/app/machines/machineSocketReadiness";
import { validateMachineReplacement } from "@/app/machines/validateMachineReplacement";
import { recheckMachineStoredContentMutationAdmissionInTx } from '@/app/machines/machineMutations';
import { inTx } from "@/storage/inTx";
import { isPlainMachineDataKeyMarker } from '@happier-dev/protocol/machines/machineStoredContent';
import { z } from "zod/mini";
import type { Fastify } from "../../types";

const MACHINE_REPLACEMENT_PRECHECK_SELECT = {
    id: true,
    accountId: true,
    kind: true,
    active: true,
    revokedAt: true,
    contentPublicKeyFingerprint: true,
    replacedByMachineId: true,
    dataEncryptionKey: true,
} as const;

const MachineReplacementSuccessResponseSchema = z.object({
    machine: z.unknown(),
});
const MachineReplacementInvalidParamsResponseSchema = z.object({
    error: z.literal("invalid-params"),
    reason: z.string(),
});
const MachineReplacementNotFoundResponseSchema = z.object({
    error: z.literal("machine_not_found"),
});
const MachineReplacementNotReadyResponseSchema = z.object({
    error: z.literal("machine_not_ready"),
    reason: z.literal("replacement_machine_not_connected"),
});
const POST_MACHINE_REPLACEMENT_RESPONSE_SCHEMA = {
    200: MachineReplacementSuccessResponseSchema,
    400: MachineReplacementInvalidParamsResponseSchema,
    403: PresentUserRequiredResponseSchema,
    404: z.union([MachineReplacementNotFoundResponseSchema, MachineReplacementInvalidParamsResponseSchema]),
    409: z.union([MachineReplacementNotReadyResponseSchema, MachineReplacementInvalidParamsResponseSchema]),
};
const DELETE_MACHINE_REPLACEMENT_RESPONSE_SCHEMA = {
    200: MachineReplacementSuccessResponseSchema,
    403: PresentUserRequiredResponseSchema,
    404: MachineReplacementNotFoundResponseSchema,
};

export function registerMachineReplacementRoutes(app: Fastify): void {
    app.post('/v1/machines/:oldMachineId/replacement', {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: {
            response: POST_MACHINE_REPLACEMENT_RESPONSE_SCHEMA,
            params: z.object({
                oldMachineId: z.string(),
            }),
            body: z.object({
                replacementMachineId: z.string(),
                confirmActiveOldMachine: z.optional(z.boolean()),
            }),
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { oldMachineId } = request.params;
        const { replacementMachineId, confirmActiveOldMachine } = request.body;
        const supportsCurrentStoredContentProtocol =
            readAccountStoredContentCompatibilityForHttpRequest(request)
                .supportsCurrentProtocol;

        if (!(await hasExactMachineReadiness(userId, replacementMachineId, app.machineDaemonPresence))) {
            return reply.code(409).send({ error: "machine_not_ready", reason: "replacement_machine_not_connected" });
        }

        const result = await inTx(async (tx) => {
            const machineIds = oldMachineId === replacementMachineId
                ? [oldMachineId]
                : [oldMachineId, replacementMachineId];
            const machines = await tx.machine.findMany({
                where: { accountId: userId, id: { in: machineIds } },
                select: MACHINE_REPLACEMENT_PRECHECK_SELECT,
            });
            const oldMachine = machines.find(machine => machine.id === oldMachineId) ?? null;
            const replacementMachine = machines.find(machine => machine.id === replacementMachineId) ?? null;
            if (
                isPlainMachineDataKeyMarker(oldMachine?.dataEncryptionKey)
                && !supportsCurrentStoredContentProtocol
            ) {
                return { kind: "upgrade_required" as const };
            }

            const validation = validateMachineReplacement({
                accountId: userId,
                oldMachine,
                replacementMachine,
                replacementMachineId,
                source: "manual",
                confirmActiveOldMachine,
            });
            if (!validation.ok) {
                return { kind: "error" as const, validation };
            }
            recheckMachineStoredContentMutationAdmissionInTx(tx, {
                accountId: userId, machineId: oldMachineId, supportsCurrentStoredContentProtocol,
            });

            await applyMachineReplacement({
                tx,
                accountId: userId,
                oldMachineId,
                replacementMachineId,
                reason: "manual_repair",
                source: "manual",
                actorUserId: userId,
                confirmActiveOldMachine,
            });

            const updatedOldMachine = await tx.machine.findFirst({
                where: { accountId: userId, id: oldMachineId },
                select: MACHINE_SERIALIZATION_ROW_SELECT,
            }).then(decodeMachineStoredContent);

            return { kind: "ok" as const, machine: updatedOldMachine
                ? (await withManagedWakeAvailabilityInTx(tx, [updatedOldMachine]))[0] : null };
        }).catch(error => {
            if (error instanceof MachineReplacementWriteConflictError) return { kind: 'error' as const,
                validation: { ok: false as const, statusCode: error.statusCode, reason: error.reason } };
            throw error;
        });

        if (result.kind === "error") {
            return reply.code(result.validation.statusCode).send({ error: "invalid-params", reason: result.validation.reason });
        }
        if (result.kind === "upgrade_required") {
            await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(request, reply);
            return;
        }
        if (!result.machine) {
            return reply.code(404).send({ error: "machine_not_found" });
        }

        return reply.send({
            machine: serializeMachineRow(result.machine, {
                recipientAccountStoredContentProtocolVersion:
                    readAccountStoredContentCompatibilityForHttpRequest(request)
                        .declaration?.protocolVersion,
            }),
        });
    });

    app.delete('/v1/machines/:oldMachineId/replacement', {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: {
            response: DELETE_MACHINE_REPLACEMENT_RESPONSE_SCHEMA,
            params: z.object({
                oldMachineId: z.string(),
            }),
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { oldMachineId } = request.params;
        const supportsCurrentStoredContentProtocol =
            readAccountStoredContentCompatibilityForHttpRequest(request)
                .supportsCurrentProtocol;

        const candidateIds = await readRestoredMachineRunLifecycleCandidateAutomationIds({ accountId: userId,
            machineId: oldMachineId });
        const presetPoolSelections = await resolveAutomationPresetPoolSelections({ accountId: userId,
            requests: candidateIds.map(automationId => ({ automationId,
                requestKey: `machine-restored:${oldMachineId}:${automationId}` })),
            io: app.machineDaemonPresence });

        const result = await inTx(async (tx) => {
            const machine = await tx.machine.findFirst({
                where: { accountId: userId, id: oldMachineId },
                select: { dataEncryptionKey: true },
            });
            if (!machine) {
                return { kind: "not_found" as const };
            }
            if (
                isPlainMachineDataKeyMarker(machine.dataEncryptionKey)
                && !supportsCurrentStoredContentProtocol
            ) {
                return { kind: "upgrade_required" as const };
            }

            await clearMachineReplacement({ tx, accountId: userId, oldMachineId, presetPoolSelections });

            const updatedMachine = await tx.machine.findFirst({
                where: { accountId: userId, id: oldMachineId },
                select: MACHINE_SERIALIZATION_ROW_SELECT,
            }).then(decodeMachineStoredContent);

            return { kind: "ok" as const, machine: updatedMachine
                ? (await withManagedWakeAvailabilityInTx(tx, [updatedMachine]))[0] : null };
        });

        if (result.kind === "upgrade_required") {
            await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(request, reply);
            return;
        }
        if (result.kind === "not_found" || !result.machine) {
            return reply.code(404).send({ error: "machine_not_found" });
        }

        return reply.send({
            machine: serializeMachineRow(result.machine, {
                recipientAccountStoredContentProtocolVersion:
                    readAccountStoredContentCompatibilityForHttpRequest(request)
                        .declaration?.protocolVersion,
            }),
        });
    });
}
