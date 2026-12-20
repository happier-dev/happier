import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { readScmRequesterCredentials, runWithAdmittedScmRequesterCredentials } from './accountScope';
import { resolveProviderPurposeAuthorization } from './hostingProviders/runtimeServices';
import type { ScmBackendRegistry } from './registry';
import { resolveDefaultScmBackendRegistry } from './scmBackendCatalog';

/** Bind the already selected Account to the existing repository credential owner for this operation. */
export async function withRepositoryAccountSelection<T>(input: Readonly<{
    providerId: string;
    account: QualifiedConnectedAccountRef;
    operationId: string | undefined;
    signal: AbortSignal | undefined;
}>, run: (registry: ScmBackendRegistry) => Promise<T>): Promise<T | null> {
    const { signal, operationId } = input;
    if (!signal || !operationId) return null;
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ signal });
    try {
        const authorization = resolveProviderPurposeAuthorization(lease.registry, input.providerId);
        const requester = readScmRequesterCredentials();
        const hostOwner = requester ? undefined : lease.registry.resolveConnectedAccountPurposeBindingOwner?.();
        const prepareSelection = requester ? requester.prepareOperationSelection : hostOwner?.prepareOperationSelection?.bind(hostOwner);
        if (!authorization || !prepareSelection) return null;
        const selection = await prepareSelection({ ...authorization, account: input.account, operationId, signal })
            .catch(() => { signal.throwIfAborted(); return null; });
        if (!selection) return null;
        try {
            const registry = await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: {
                ...lease.registry, resolveConnectedAccountPurposeBindingOwner: () => selection.owner,
            } });
            return requester ? await runWithAdmittedScmRequesterCredentials(selection.owner, () => run(registry))
                : await run(registry);
        } finally { selection.dispose(); }
    } finally { await lease.release(); }
}
