import type { FastifyInstance } from 'fastify';
import { PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { z } from 'zod/mini';

import { readPrivateDeploymentBrokerOrigin, submitPrivateBrokerRequestWithStatus } from './submitPrivateBrokerOperation';

export const BROKER_OPERATOR_APPS_PATH = '/v1/broker/operator-apps';
const appFacts = z.strictObject({
    operatorApps: z.array(z.custom<PluginContributionIdentityV1>(value => PluginContributionIdentityV1Schema.safeParse(value).success)),
});

export function registerPrivateBrokerOperatorAppFacts(app: FastifyInstance, operatorApps: readonly PluginContributionIdentityV1[]) {
    app.post(BROKER_OPERATOR_APPS_PATH, async () => ({ operatorApps }));
}

async function readPrivateBrokerOperatorAppFacts(env: NodeJS.ProcessEnv, signal: AbortSignal) {
    const { status, body } = await submitPrivateBrokerRequestWithStatus(
        BROKER_OPERATOR_APPS_PATH, {}, appFacts, signal, env,
    );
    if (status === 200 && 'operatorApps' in body) return body.operatorApps.map(({ pluginId }) => pluginId);
}

export function createPrivateBrokerOperatorAppFacts(env: NodeJS.ProcessEnv, signal: AbortSignal) {
    if (!readPrivateDeploymentBrokerOrigin(env)) return () => undefined;
    let facts: string[] | undefined;
    let pending: Promise<void> | undefined;
    const read = () => {
        if (facts === undefined && !pending && !signal.aborted) {
            pending = readPrivateBrokerOperatorAppFacts(env, signal)
                .then(value => { facts = value; }, () => undefined)
                .finally(() => { pending = undefined; });
        }
        return facts;
    };
    read();
    return read;
}
