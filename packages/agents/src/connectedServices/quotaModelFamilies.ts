import type { AgentCore, ConnectedServiceId } from '../types.js';
import { AGENTS_CORE } from '../manifest.js';

type QuotaModelFamilyDeclaration = Readonly<{ id: string; modelIdPrefixes: ReadonlyArray<string> }>;

const NO_FAMILIES: ReadonlyArray<QuotaModelFamilyDeclaration> = Object.freeze([]);

/** The families declared by the agent that reads the service's account usage. */
function readDeclaredFamilies(serviceId: string): ReadonlyArray<QuotaModelFamilyDeclaration> {
    for (const agentCore of Object.values(AGENTS_CORE) as AgentCore[]) {
        const declared = agentCore.connectedServices?.accountUsageReads?.find((entry) => entry.serviceId === serviceId);
        if (declared) return declared.modelFamilies ?? NO_FAMILIES;
    }
    return NO_FAMILIES;
}

/** Family ids a service's quota meters may name in `modelFamilies`. */
export function listConnectedServiceQuotaModelFamilyIds(serviceId: ConnectedServiceId | string): readonly string[] {
    return readDeclaredFamilies(serviceId).map((family) => family.id);
}

/**
 * The single owner of which usage-window family a model belongs to; null when the service
 * declares no families or the model matches none (then every family's windows apply).
 */
export function resolveConnectedServiceQuotaModelFamily(
    serviceId: ConnectedServiceId | string,
    modelId: string | null | undefined,
): string | null {
    const model = modelId?.trim().toLowerCase();
    if (!model) return null;
    return readDeclaredFamilies(serviceId)
        .find((family) => family.modelIdPrefixes.some((prefix) => model.startsWith(prefix)))?.id ?? null;
}
