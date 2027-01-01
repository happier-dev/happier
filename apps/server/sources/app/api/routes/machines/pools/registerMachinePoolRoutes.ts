import { MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1, MachinePoolWorkflowPlacementInputV1Schema, MachinePoolWorkflowPlacementResultV1Schema, MachinePoolCreateInputV1Schema, MachinePoolErrorV1Schema, MachinePoolGetInputV1Schema, MachinePoolListInputV1Schema, MachinePoolListOutputV1Schema, MachinePoolResolveInputV1Schema, MachinePoolResolveResultV1Schema, MachinePoolUpdateInputV1Schema, type MachinePoolResolveResultV1 } from '@happier-dev/protocol/machines/pools/v1';
import { MACHINE_POOL_COMPUTE_REFUSALS_HTTP_PROJECTION_V1, MACHINE_POOL_LOAD_LIMITS_HTTP_PROJECTION_V1, MachinePoolWireInputSchemasV1, MachinePoolWireOutputSchemasV1, machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { z } from "zod/mini";

import { createServerFeatureGatePreHandler } from "@/app/features/catalog/serverFeatureGate";
import type { MachineDaemonPresenceSocketServer } from "@/app/machines/machineDaemonPresence";
import {
    createMachinePool,
    deleteMachinePool,
    getMachinePool,
    listMachinePools,
    prepareMachinePoolDelete,
    placeWorkflowPoolSessions,
    resolveMachinePool,
    updateMachinePool,
} from "@/app/machines/pools/machinePoolService";
import type { Fastify } from "../../../types";
import { getMachinePoolMemberEligibility } from '@/app/machines/pools/machinePoolMemberAdmission';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { resolveManagedPresetPool } from '@/app/machines/managed/machinePresetPool';
import { DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES, resolveWorkflowAutomationWorkerPublisher,
    type AutomationWorkerPublisherDependencies } from '../../automations/automationWorkerPublisher';
import { isComputePolicyRefusal } from '@/app/sandboxes/homeComputeProviders';

function statusForError(code: string): 400 | 403 | 404 | 409 {
    if (code === 'team_seat_required') return 403;
    if (code === "pool_not_found") return 404;
    if (code === "pool_changed") return 409;
    return 400;
}

function projectPoolResolveReply(value: MachinePoolResolveResultV1, accept: string | undefined): MachinePoolResolveResultV1 {
    if (accept !== MACHINE_POOL_COMPUTE_REFUSALS_HTTP_PROJECTION_V1 && value.kind === 'unavailable'
        && value.code && isComputePolicyRefusal(value.code)) {
        return { ...value, code: 'acquisition_disabled' };
    }
    return value;
}

export function registerMachinePoolRoutes(
    app: Fastify,
    deps: Readonly<{ io: MachineDaemonPresenceSocketServer; publisher?: AutomationWorkerPublisherDependencies }>,
): void {
    const preHandler = [app.authenticate, createServerFeatureGatePreHandler("machines.pools")];
    const config = { allowAdmittedRemoteMcpAction: true as const };
    const errors = {
        400: MachinePoolErrorV1Schema,
        403: z.union([MachinePoolErrorV1Schema, z.strictObject({ error: z.string() })]),
        404: z.union([MachinePoolErrorV1Schema, z.strictObject({ error: z.literal("not_found") })]),
        409: MachinePoolErrorV1Schema,
    };

    app.post(machinePoolActionEndpointPathV1("machines.pools.list"), {
        preHandler,
        config,
        attachValidation: true,
        schema: { body: MachinePoolListInputV1Schema, response: { 200: MachinePoolListOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ code: "invalid_request", message: "Invalid Machine Pool request." });
        const { memberMachineIds, projection, sharedWithTeamId } = request.body;
        const eligibility = memberMachineIds === undefined ? undefined
            : getMachinePoolMemberEligibility({ accountId: request.userId, machineIds: memberMachineIds });
        if (projection === 'eligibility') {
            return await reply.send({ pools: [], memberEligibility: [...(await eligibility ?? [])] });
        }
        const [listed, memberEligibility] = await Promise.all([
            listMachinePools({ accountId: request.userId,
                includeLoadLimits: request.headers.accept === MACHINE_POOL_LOAD_LIMITS_HTTP_PROJECTION_V1,
                io: deps.io, authentication: readTeamOperationAuthenticationFromRequest(request),
                ...(sharedWithTeamId ? { sharedWithTeamId } : {}) }),
            eligibility,
        ]);
        if (listed.teamUnavailable === 'team_seat_required') return await reply.code(403).send({ code: 'team_seat_required' });
        return await reply.send({ ...listed, ...(memberEligibility === undefined ? {} : { memberEligibility: [...memberEligibility] }) });
    });

    app.post(machinePoolActionEndpointPathV1("machines.pools.get"), {
        preHandler,
        config,
        attachValidation: true,
        schema: { body: MachinePoolGetInputV1Schema, response: { 200: MachinePoolWireOutputSchemasV1["machines.pools.get"], ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ code: "invalid_request", message: "Invalid Machine Pool request." });
        const result = await getMachinePool({ accountId: request.userId,
            includeLoadLimits: request.headers.accept === MACHINE_POOL_LOAD_LIMITS_HTTP_PROJECTION_V1,
            poolId: request.body.poolId, io: deps.io, authentication: readTeamOperationAuthenticationFromRequest(request) });
        return result.ok ? await reply.send(result.value) : await reply.code(statusForError(result.error.code)).send(result.error);
    });

    app.post(machinePoolActionEndpointPathV1("machines.pools.create"), {
        preHandler,
        config,
        attachValidation: true,
        schema: { body: MachinePoolCreateInputV1Schema, response: { 200: MachinePoolWireOutputSchemasV1["machines.pools.create"], ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ code: "invalid_request", message: "Invalid Machine Pool request." });
        const result = await createMachinePool({ accountId: request.userId,
            includeLoadLimits: request.headers.accept === MACHINE_POOL_LOAD_LIMITS_HTTP_PROJECTION_V1,
            input: request.body, io: deps.io, authentication: readTeamOperationAuthenticationFromRequest(request) });
        return result.ok ? await reply.send(result.value) : await reply.code(statusForError(result.error.code)).send(result.error);
    });

    app.post(machinePoolActionEndpointPathV1("machines.pools.update"), {
        preHandler,
        config,
        attachValidation: true,
        schema: { body: MachinePoolUpdateInputV1Schema, response: { 200: MachinePoolWireOutputSchemasV1["machines.pools.update"], ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ code: "invalid_request", message: "Invalid Machine Pool request." });
        const result = await updateMachinePool({ accountId: request.userId,
            includeLoadLimits: request.headers.accept === MACHINE_POOL_LOAD_LIMITS_HTTP_PROJECTION_V1,
            input: request.body, io: deps.io, authentication: readTeamOperationAuthenticationFromRequest(request) });
        return result.ok ? await reply.send(result.value) : await reply.code(statusForError(result.error.code)).send(result.error);
    });

    app.post(machinePoolActionEndpointPathV1("machines.pools.delete"), {
        preHandler,
        config,
        attachValidation: true,
        schema: { body: MachinePoolWireInputSchemasV1["machines.pools.delete"], response: { 200: MachinePoolWireOutputSchemasV1["machines.pools.delete"], ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ code: "invalid_request", message: "Invalid Machine Pool request." });
        const result = "prepareDelete" in request.body
            ? await prepareMachinePoolDelete({ accountId: request.userId, poolId: request.body.poolId })
            : await deleteMachinePool({ accountId: request.userId, input: request.body, io: deps.io });
        return result.ok ? await reply.send(result.value) : await reply.code(statusForError(result.error.code)).send(result.error);
    });

    const shutdown = new AbortController();
    app.addHook('preClose', async () => { shutdown.abort(); });
    app.post(MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1, {
        preHandler, attachValidation: true,
        schema: { body: MachinePoolWorkflowPlacementInputV1Schema, response: { 200: MachinePoolWorkflowPlacementResultV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ code: 'invalid_request', message: 'Invalid Machine Pool request.' });
        const { runId, publisherMachineId } = request.body;
        const publisher = await resolveWorkflowAutomationWorkerPublisher({
            request, path: MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1, runId,
            dependencies: deps.publisher ?? DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
            accountId: request.userId, machineId: publisherMachineId,
        });
        if (!publisher) return await reply.code(403).send({ error: 'permission_denied' });
        const left = new AbortController();
        const leave = () => { if (!reply.raw.writableFinished) left.abort(); };
        reply.raw.once('close', leave);
        try {
            const result = await placeWorkflowPoolSessions({ accountId: request.userId, input: request.body, io: deps.io, request,
                signal: AbortSignal.any([left.signal, shutdown.signal]),
                authentication: readTeamOperationAuthenticationFromRequest(request) });
            if (left.signal.aborted) return reply;
            if (shutdown.signal.aborted) return await reply.send({ kind: 'server_shutdown' });
            return result.ok ? await reply.send(result.value) : await reply.code(statusForError(result.error.code)).send(result.error);
        } finally {
            reply.raw.off('close', leave);
        }
    });

    app.post(machinePoolActionEndpointPathV1("machines.pools.resolve"), {
        preHandler,
        config,
        attachValidation: true,
        schema: { body: MachinePoolResolveInputV1Schema, response: { 200: MachinePoolResolveResultV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ code: "invalid_request", message: "Invalid Machine Pool request." });
        if (request.body.purpose === 'managed-preset') {
            const { repository, ...input } = request.body;
            const result = await resolveManagedPresetPool({ accountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request), input, io: deps.io,
                ...(repository ? { repositoryLookup: { repository, forwardRpcForUser: app.forwardRpcForUser } } : {}) });
            return await reply.send(projectPoolResolveReply(result.value, request.headers.accept));
        }
        const result = await resolveMachinePool({ accountId: request.userId, input: request.body, io: deps.io, request,
            authentication: readTeamOperationAuthenticationFromRequest(request) });
        return result.ok ? await reply.send(projectPoolResolveReply(result.value, request.headers.accept))
            : await reply.code(statusForError(result.error.code)).send(result.error);
    });
}
