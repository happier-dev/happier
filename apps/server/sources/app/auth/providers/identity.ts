import type { Context } from "@/context";
import { findIdentityProviderById } from "./identityProviders/registry";
import type { IdentityConnection } from "./identityProviders/types";

export async function connectExternalIdentity(params: IdentityConnection & {
    providerId: string;
    existingIdentityId?: string;
}): Promise<void> {
    const { providerId, existingIdentityId, ...connection } = params;
    const provider = findIdentityProviderById(process.env, providerId.toString().trim().toLowerCase());
    if (!provider) throw new Error("unsupported-provider");
    if (existingIdentityId) {
        return await provider.reauthorize?.({ ...connection, existingIdentityId });
    }
    return await provider.connect(connection);
}

export async function disconnectExternalIdentity(params: { providerId: string; ctx: Context }): Promise<void> {
    const providerId = params.providerId.toString().trim().toLowerCase();
    const provider = findIdentityProviderById(process.env, providerId);
    if (!provider) throw new Error("unsupported-provider");
    return await provider.disconnect({ ctx: params.ctx });
}
