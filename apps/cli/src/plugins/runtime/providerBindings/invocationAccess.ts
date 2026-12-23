import { AgentProviderRequirementsV1Schema, type AgentProviderRequirementsV1 } from '@happier-dev/protocol/providers/compatibility/v1';
import type { PluginHostAccessRequestV2 } from '@happier-dev/protocol';

/** Every environment name a Provider binding may own for this Agent. */
export function readProviderOwnedEnvironmentKeys(
    authIsolation: AgentProviderRequirementsV1['authIsolation'],
): readonly string[] {
    return [...authIsolation.ownedEnvKeys, ...(authIsolation.optionalOwnedEnvKeys ?? [])];
}

export function composeProviderBindingProcessAccess(params: Readonly<{
    requests: readonly PluginHostAccessRequestV2[];
    providerRequirements: unknown;
    environment?: Readonly<Record<string, string>>;
    providerBindingActive: boolean;
}>): readonly PluginHostAccessRequestV2[] {
    // Engines consume the selected runner's already prepared launch environment.
    // Their process access is composed from admitted environment by the invocation owner.
    if (!params.providerBindingActive || params.providerRequirements == null) return params.requests;

    const support = AgentProviderRequirementsV1Schema.parse(params.providerRequirements);
    const activeOwnedEnvKeys = support.authIsolation.ownedEnvKeys.filter((key) => (
        params.environment !== undefined
        && Object.prototype.hasOwnProperty.call(params.environment, key)
    ));
    if (activeOwnedEnvKeys.length === 0) return params.requests;

    let foundProcessAccess = false;
    const requests = params.requests.map((request) => {
        if (request.capability !== 'process') return request;
        foundProcessAccess = true;
        return Object.freeze({
            ...request,
            scope: Object.freeze({
                ...request.scope,
                envKeys: [
                    ...new Set([
                        ...(request.scope.envKeys ?? []),
                        ...activeOwnedEnvKeys,
                    ]),
                ],
            }),
        });
    });
    if (!foundProcessAccess) {
        throw new Error('An active Provider binding requires declared process access');
    }
    return Object.freeze(requests);
}
