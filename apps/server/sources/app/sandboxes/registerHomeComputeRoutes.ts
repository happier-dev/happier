import { HomeComputeAccessSetInputV1Schema, HomeComputeGetInputV1Schema, HomeComputeMachinesListInputV1Schema, HomeComputeMachinesListResultV1Schema,
    HomeComputeMachineStopInputV1Schema, HomeComputeMachineStopResultV1Schema, HomeComputeProviderConnectInputV1Schema, HomeComputeProviderKeyReplaceInputV1Schema,
    HomeComputeProviderRemoveInputV1Schema, HomeComputeProvidersSetInputV1Schema, HomeComputeReadV1Schema, HomeGovernanceErrorV1Schema,
    homeGovernanceErrorHttpStatusV1, type HomeGovernanceActionIdV1, type HomeGovernanceErrorCodeV1 } from '@happier-dev/protocol/home/governance';
import type { z } from 'zod/mini';

import type { Fastify } from '@/app/api/types';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { readRequestHomeEnvAndSettingsRevision } from '@/app/home/settings/requestHomeEnv';

import { connectHomeComputeProvider, listHomeComputeMachines, readHomeCompute, removeHomeComputeProvider, replaceHomeComputeProviderKey,
    setHomeComputeAccess, setHomeComputeProviders, stopHomeComputeMachine, type HomeComputeSettingsRead } from './homeComputeAdministration';

const errors = { 400: HomeGovernanceErrorV1Schema, 403: HomeGovernanceErrorV1Schema, 404: HomeGovernanceErrorV1Schema,
    409: HomeGovernanceErrorV1Schema, 503: HomeGovernanceErrorV1Schema };

/** The operator's compute providers: which ones, in what order, for whom, and what is on. */
export function registerHomeComputeRoutes(app: Fastify): void {
    const config = { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'account.settings') };
    const route = <Input extends z.ZodMiniType, Output extends z.ZodMiniType>(id: HomeGovernanceActionIdV1, body: Input, result: Output,
        run: (input: z.infer<Input>, caller: Readonly<{ actorAccountId: string; now: Date; signal: AbortSignal; fetch: typeof fetch;
            readSettings: () => Promise<HomeComputeSettingsRead> }>) =>
            Promise<Readonly<{ ok: true; result: z.infer<Output> }> | Readonly<{ ok: false; error: HomeGovernanceErrorCodeV1 }>>) => {
        const schema: { body: z.ZodMiniType; response: Record<number, z.ZodMiniType> } = { body, response: { 200: result, ...errors } };
        app.post(homeDomainActionPathForMethod(id, 'POST'), {
            preHandler: [app.authenticate], attachValidation: true, schema, config,
        }, async (request, reply) => {
            if (request.validationError) return reply.code(400).send({ error: 'invalid_home_input' } as never);
            const outcome = await run(request.body as z.infer<Input>, { actorAccountId: request.userId, now: new Date(), signal: new AbortController().signal,
                fetch: globalThis.fetch, readSettings: () => readRequestHomeEnvAndSettingsRevision(request) });
            return outcome.ok ? reply.send(outcome.result as never)
                : reply.code(homeGovernanceErrorHttpStatusV1(outcome.error)).send({ error: outcome.error } as never);
        });
    };
    route('home.compute.get', HomeComputeGetInputV1Schema, HomeComputeReadV1Schema,
        async (_input, { readSettings, ...caller }) => readHomeCompute({ ...caller, ...await readSettings() }));
    route('home.compute.providers.set', HomeComputeProvidersSetInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, ...caller }) => setHomeComputeProviders({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.providers.connect', HomeComputeProviderConnectInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, ...caller }) => connectHomeComputeProvider({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.providers.key.replace', HomeComputeProviderKeyReplaceInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, ...caller }) => replaceHomeComputeProviderKey({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.providers.remove', HomeComputeProviderRemoveInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, ...caller }) => removeHomeComputeProvider({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.access.set', HomeComputeAccessSetInputV1Schema, HomeComputeReadV1Schema,
        async (input, { readSettings, ...caller }) => setHomeComputeAccess({ ...caller, ...await readSettings(), ...input }));
    route('home.compute.machines.list', HomeComputeMachinesListInputV1Schema, HomeComputeMachinesListResultV1Schema,
        async (input, { actorAccountId }) => listHomeComputeMachines({ ...input, actorAccountId }));
    route('home.compute.machines.stop', HomeComputeMachineStopInputV1Schema, HomeComputeMachineStopResultV1Schema,
        async (input, { actorAccountId }) => stopHomeComputeMachine({ ...input, actorAccountId }));
}
