import { MachinePresetWireInputSchemasV1, MachinePresetWireOutputSchemasV1, machinePresetActionEndpointPathV1, type MachinePresetHttpActionIdV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1, ManagedMachinePresetAcquireRoutingInputV1Schema, ManagedMachinePresetAcquireRoutingResultV1Schema, ManagedMachinePresetRecipientCensusInputV1Schema, ManagedMachinePresetRecipientCensusResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { MACHINE_PRESET_OWED_RECIPIENT_CENSUS_PATH_V1, MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1,
    ManagedMachinePresetOwedRecipientCensusesV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { teamErrorHttpStatusV1 } from '@happier-dev/protocol/teams/errors';
import type { z } from "zod/mini";

import type { Fastify } from "../../../types";
import { readTeamOperationAuthenticationFromRequest, type TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import {
    createMachinePreset, getMachinePreset, listMachinePresets, updateMachinePreset,
    archiveMachinePreset, readMachinePresetRecipientCensus, readOwedMachinePresetRecipientCensuses, restoreMachinePreset,
} from "@/app/machines/managed/machinePresetService";

import { resolveMachinePresetAcquireRouting } from '@/app/machines/managed/machinePresetAcquireRouting';
import type { ManagedMachinePresetRevisionInputV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';

function register<Id extends MachinePresetHttpActionIdV1>(
    app: Fastify, id: Id,
    execute: (params: Readonly<{
        accountId: string; authentication: TeamOperationAuthenticationContext;
        presetPreparationAdmission?: ManagedMachinePresetRevisionInputV1;
        input: z.infer<(typeof MachinePresetWireInputSchemasV1)[Id]>;
    }>) => Promise<z.infer<(typeof MachinePresetWireOutputSchemasV1)[Id]>>,
): void {
    const output = MachinePresetWireOutputSchemasV1[id];
    app.post<{ Body: z.infer<(typeof MachinePresetWireInputSchemasV1)[Id]> }>(machinePresetActionEndpointPathV1(id), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: MachinePresetWireInputSchemasV1[id],
            response: { 200: output, 400: output, 403: output, 404: output, 409: output, 503: output },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ kind: "refused", code: "invalid_request" });
        // Fastify validated this body with the id-specific schema above; its generic Body inference widens indexed schemas to unknown.
        const input = request.body as z.infer<(typeof MachinePresetWireInputSchemasV1)[Id]>;
        const result = await execute({ accountId: request.userId, authentication: readTeamOperationAuthenticationFromRequest(request), input,
            presetPreparationAdmission: request.externalActionExecutionAuthorizationBinding?.presetPreparationAdmission });
        const status = result.kind === "conflict" ? 409
            : result.kind !== "refused" ? 200
            : result.code === "preset_not_found" ? 404
            : result.code === "team_authentication_required" || result.code === "team_authentication_unavailable"
                ? teamErrorHttpStatusV1(result.code)
                : result.code === "permission_denied" || result.code === 'team_seat_required' || result.code === 'terms_acceptance_required' ? 403 : 400;
        return await reply.code(status).send(result);
    });
}

/** One authenticated Machine registrar carries all preset Action transports. */
export function registerMachinePresetRoutes(app: Fastify): void {
    register(app, "machines.presets.list", listMachinePresets);
    register(app, "machines.presets.get", getMachinePreset);
    register(app, "machines.presets.create", createMachinePreset);
    register(app, "machines.presets.update", updateMachinePreset);
    register(app, "machines.presets.archive", archiveMachinePreset);
    register(app, "machines.presets.restore", restoreMachinePreset);
    app.post(MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: ManagedMachinePresetAcquireRoutingInputV1Schema,
            response: { 200: ManagedMachinePresetAcquireRoutingResultV1Schema, 400: ManagedMachinePresetAcquireRoutingResultV1Schema } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ kind: 'refused', code: 'invalid_request' });
        return await reply.send(await resolveMachinePresetAcquireRouting({ accountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request), input: request.body }));
    });
    app.get(MACHINE_PRESET_OWED_RECIPIENT_CENSUS_PATH_V1, {
        preHandler: app.authenticate,
        schema: { response: { 200: ManagedMachinePresetOwedRecipientCensusesV1Schema } },
    }, async (request, reply) => await reply.send(await readOwedMachinePresetRecipientCensuses({
        accountId: request.userId,
        authentication: readTeamOperationAuthenticationFromRequest(request),
    })));
    app.post(MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: ManagedMachinePresetRecipientCensusInputV1Schema,
            response: {
                200: ManagedMachinePresetRecipientCensusResultV1Schema,
                400: ManagedMachinePresetRecipientCensusResultV1Schema,
                403: ManagedMachinePresetRecipientCensusResultV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ kind: 'refused', code: 'invalid_request' });
        const result = await readMachinePresetRecipientCensus({
            accountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            input: request.body,
        });
        return await reply.code(result.kind === 'refused' && result.code === 'permission_denied' ? 403 : 200).send(result);
    });
}
