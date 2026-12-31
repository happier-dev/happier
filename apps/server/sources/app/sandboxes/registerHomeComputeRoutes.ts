import { HomeComputeAccessSetInputV1Schema, HomeComputeGetInputV1Schema, HomeComputeMachinesListInputV1Schema, HomeComputeMachinesListResultV1Schema,
    HomeComputeMachineStopInputV1Schema, HomeComputeMachineStopResultV1Schema, HomeComputeProviderConnectInputV1Schema, HomeComputeProviderKeyReplaceInputV1Schema,
    HomeComputeProviderRemoveInputV1Schema, HomeComputeProvidersSetInputV1Schema, HomeComputeReadV1Schema, HomeGovernanceErrorV1Schema,
    homeGovernanceErrorHttpStatusV1, HomeGovernanceErrorCodeV1Schema, TeamComputeGetInputV1Schema, TeamComputeProvidersSetInputV1Schema,
    TeamComputeProviderConnectInputV1Schema, TeamComputeProviderKeyReplaceInputV1Schema, TeamComputeProviderRemoveInputV1Schema, TeamComputeReadV1Schema, TeamComputeErrorV1Schema,
    TeamComputeMachinesListInputV1Schema, TeamComputeMachinesListResultV1Schema, TeamComputeMachineStopInputV1Schema,
    TeamComputeMachineDeleteInputV1Schema } from '@happier-dev/protocol/home/governance';
import { TEAM_COMPUTE_START_PERMISSIONS_PATH_V1, TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1,
    TeamComputeStartPermissionPrepareInputV1Schema, TeamComputeStartPermissionPreparationV1Schema,
    TeamComputeStartPermissionsInputV1Schema, TeamComputeStartPermissionsResultV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { TEAM_COMPUTE_ACTION_IDS_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { TeamErrorCodeV1Schema, teamErrorHttpStatusV1 } from '@happier-dev/protocol/teams';
import type { HomeDomainActionIdV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { z } from 'zod/mini';

import type { Fastify } from '@/app/api/types';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { isNonMachinePresentUserSignIn, isVerifiedPresentPersonRequest, PRESENT_USER_REQUIRED_ERROR,
    PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { readTeamOperationAuthenticationFromRequest, type TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { readRequestHomeEnvAndSettingsRevision } from '@/app/home/settings/requestHomeEnv';

import { connectHomeComputeProvider, controlComputeMachine, listHomeComputeMachines, readHomeCompute, removeHomeComputeProvider, replaceHomeComputeProviderKey,
    setHomeComputeAccess, setHomeComputeProviders, prepareTeamComputeStartPermissions, enrollTeamComputeStartPermissions,
    type ComputeAdministrationBrokerRefusal, type ComputeAdministrationRefusal,
    type HomeComputeSettingsRead } from './homeComputeAdministration';

const errors = { 400: HomeGovernanceErrorV1Schema, 403: HomeGovernanceErrorV1Schema, 404: HomeGovernanceErrorV1Schema,
    409: HomeGovernanceErrorV1Schema, 503: HomeGovernanceErrorV1Schema };

function computeRoute(app: Fastify, scope: 'home' | 'team') {
    const config = { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'account.settings') };
    const refusalSchema = z.union([scope === 'team' ? TeamComputeErrorV1Schema : HomeGovernanceErrorV1Schema, ActionExecuteFailureSchema]);
    const responses = Object.fromEntries(Object.keys(errors).map(status => [status, refusalSchema]));
    return <Input extends z.ZodMiniType, Output extends z.ZodMiniType>(id: HomeDomainActionIdV1
        | typeof TEAM_COMPUTE_START_PERMISSIONS_PATH_V1 | typeof TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1, body: Input, result: Output,
        run: (input: z.infer<Input>, caller: Readonly<{ actorAccountId: string; now: Date; signal: AbortSignal; fetch: typeof fetch;
            readSettings: () => Promise<HomeComputeSettingsRead>; authentication: () => Promise<TeamOperationAuthenticationContext> }>) =>
            Promise<Readonly<{ ok: true; result: z.infer<Output> }> | Readonly<{ ok: false; error: ComputeAdministrationRefusal }> | ComputeAdministrationBrokerRefusal>,
        requiresPresentPerson?: (input: z.infer<Input>) => boolean) => {
        const schema: { body: z.ZodMiniType; response: Record<number, z.ZodMiniType> } = { body, response: {
            200: result, ...responses,
            403: requiresPresentPerson ? z.union([refusalSchema, PresentUserRequiredResponseSchema]) : refusalSchema,
        } };
        const path = id === TEAM_COMPUTE_START_PERMISSIONS_PATH_V1 || id === TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1
            ? id : homeDomainActionPathForMethod(id, 'POST');
        app.post(path, {
            preHandler: [app.authenticate], attachValidation: true, schema, config,
        }, async (request, reply) => {
            if (request.validationError) return reply.code(400).send({ error: scope === 'team' ? 'invalid_team_input' : 'invalid_home_input' } as never);
            const input = request.body as z.infer<Input>;
            if (requiresPresentPerson?.(input) && !(isNonMachinePresentUserSignIn(request) && isVerifiedPresentPersonRequest(request))) {
                return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR } as never);
            }
            const readSettings = () => readRequestHomeEnvAndSettingsRevision(request);
            const outcome = await run(input, { actorAccountId: request.userId, now: new Date(), signal: createRequestAbortSignal(reply),
                fetch: globalThis.fetch, readSettings, authentication: async () => readTeamOperationAuthenticationFromRequest(request, (await readSettings()).env) });
            if (outcome.ok) return reply.send(outcome.result as never);
            if ('brokerFailure' in outcome) return reply.code(outcome.status).send(outcome.brokerFailure as never);
            const homeCode = HomeGovernanceErrorCodeV1Schema.safeParse(outcome.error);
            const status = homeCode.success ? homeGovernanceErrorHttpStatusV1(homeCode.data) : teamErrorHttpStatusV1(TeamErrorCodeV1Schema.parse(outcome.error));
            return reply.code(status).send({ error: outcome.error } as never);
        });
    };
}

export function registerTeamComputeRoutes(app: Fastify): void {
    const route = computeRoute(app, 'team');
    const withTeam = async <T extends { teamId: string }>(input: T, caller: {
        actorAccountId: string; now: Date; signal: AbortSignal; fetch: typeof fetch; readSettings: () => Promise<HomeComputeSettingsRead>;
        authentication: () => Promise<TeamOperationAuthenticationContext>;
    }) => ({ ...await caller.readSettings(), ...caller, ...input, authentication: await caller.authentication() });
    route(TEAM_COMPUTE_ACTION_IDS_V1.get, TeamComputeGetInputV1Schema, TeamComputeReadV1Schema,
        async (input, caller) => readHomeCompute(await withTeam(input, caller)));
    route(TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1, TeamComputeStartPermissionPrepareInputV1Schema, TeamComputeStartPermissionPreparationV1Schema,
        async (input, caller) => prepareTeamComputeStartPermissions(await withTeam(input, caller)));
    route(TEAM_COMPUTE_START_PERMISSIONS_PATH_V1, TeamComputeStartPermissionsInputV1Schema, TeamComputeStartPermissionsResultV1Schema,
        async (input, caller) => enrollTeamComputeStartPermissions(await withTeam(input, caller)));
    route(TEAM_COMPUTE_ACTION_IDS_V1.set, TeamComputeProvidersSetInputV1Schema, TeamComputeReadV1Schema,
        async (input, caller) => setHomeComputeProviders(await withTeam(input, caller)));
    route(TEAM_COMPUTE_ACTION_IDS_V1.connect, TeamComputeProviderConnectInputV1Schema, TeamComputeReadV1Schema,
        async (input, caller) => connectHomeComputeProvider(await withTeam(input, caller)));
    route(TEAM_COMPUTE_ACTION_IDS_V1.replaceKey, TeamComputeProviderKeyReplaceInputV1Schema, TeamComputeReadV1Schema,
        async (input, caller) => replaceHomeComputeProviderKey(await withTeam(input, caller)));
    route(TEAM_COMPUTE_ACTION_IDS_V1.remove, TeamComputeProviderRemoveInputV1Schema, TeamComputeReadV1Schema,
        async (input, caller) => removeHomeComputeProvider(await withTeam(input, caller)),
        input => input.removeWithoutBrokerWithdrawal === true);
    route(TEAM_COMPUTE_ACTION_IDS_V1.listMachines, TeamComputeMachinesListInputV1Schema, TeamComputeMachinesListResultV1Schema,
        async (input, caller) => listHomeComputeMachines(await withTeam(input, caller)));
    route(TEAM_COMPUTE_ACTION_IDS_V1.stopMachine, TeamComputeMachineStopInputV1Schema, HomeComputeMachineStopResultV1Schema,
        async (input, caller) => controlComputeMachine({ ...await withTeam(input, caller), intent: 'stop' }));
    route(TEAM_COMPUTE_ACTION_IDS_V1.deleteMachine, TeamComputeMachineDeleteInputV1Schema, HomeComputeMachineStopResultV1Schema,
        async (input, caller) => controlComputeMachine({ ...await withTeam(input, caller), intent: 'delete' }));
}

export function registerHomeComputeRoutes(app: Fastify): void {
    const route = computeRoute(app, 'home');
    route('home.compute.get', HomeComputeGetInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, authentication: _authentication, ...caller }) => readHomeCompute({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.providers.set', HomeComputeProvidersSetInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, authentication: _authentication, ...caller }) => setHomeComputeProviders({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.providers.connect', HomeComputeProviderConnectInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, authentication: _authentication, ...caller }) => connectHomeComputeProvider({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.providers.key.replace', HomeComputeProviderKeyReplaceInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, authentication: _authentication, ...caller }) => replaceHomeComputeProviderKey({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.providers.remove', HomeComputeProviderRemoveInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, authentication: _authentication, ...caller }) => removeHomeComputeProvider({ ...caller, ...await readSettings(), ...input }),
        input => input.removeWithoutBrokerWithdrawal === true);
    route('home.compute.access.set', HomeComputeAccessSetInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, authentication: _authentication, ...caller }) => setHomeComputeAccess({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.machines.list', HomeComputeMachinesListInputV1Schema, HomeComputeMachinesListResultV1Schema,
        async (input, { actorAccountId }) => listHomeComputeMachines({ ...input, actorAccountId }));
    route('home.compute.machines.stop', HomeComputeMachineStopInputV1Schema, HomeComputeMachineStopResultV1Schema,
        async (input, { actorAccountId }) => controlComputeMachine({ ...input, actorAccountId, intent: 'stop' }));
}
