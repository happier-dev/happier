import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import type { ConnectedAccountPurposeOperationSelection, PrepareConnectedAccountOperationSelection } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { readScmRequesterCredentials, runWithAdmittedScmRequesterCredentials } from './accountScope';
import { resolveProviderPurposeAuthorization } from './hostingProviders/runtimeServices';
import type { ScmBackendRegistry } from './registry';
import { resolveDefaultScmBackendRegistry } from './scmBackendCatalog';

type RepositoryAccountSelection = Readonly<{
    providerId: string;
    account: QualifiedConnectedAccountRef;
    operationId: string | undefined;
    signal: AbortSignal | undefined;
}>;

type RepositoryAccountSelectionRuntime = Parameters<typeof resolveProviderPurposeAuthorization>[0] & Readonly<{
    resolveConnectedAccountPurposeBindingOwner?: () => Readonly<{
        prepareOperationSelection?: PrepareConnectedAccountOperationSelection;
    }> | null;
}>;

/** Bind the already selected Account through the credential owner of an open SCM runtime. */
export async function withRepositoryAccountSelectionFromRuntime<T>(
    input: RepositoryAccountSelection,
    runtime: RepositoryAccountSelectionRuntime,
    run: (owner: ConnectedAccountPurposeOperationSelection['owner']) => Promise<T>,
): Promise<T | null> {
    const { signal, operationId } = input;
    if (!signal || !operationId) return null;
    const authorization = resolveProviderPurposeAuthorization(runtime, input.providerId);
    const requester = readScmRequesterCredentials();
    const hostOwner = requester ? undefined : runtime.resolveConnectedAccountPurposeBindingOwner?.();
    const prepareSelection = requester ? requester.prepareOperationSelection : hostOwner?.prepareOperationSelection?.bind(hostOwner);
    if (!authorization || !prepareSelection) return null;
    const selection = await prepareSelection({ ...authorization, account: input.account, operationId, signal })
        .catch(() => { signal.throwIfAborted(); return null; });
    if (!selection) return null;
    try {
        return requester ? await runWithAdmittedScmRequesterCredentials(selection.owner, () => run(selection.owner))
            : await run(selection.owner);
    } finally { selection.dispose(); }
}

export async function withRepositoryAccountSelection<T>(
    input: RepositoryAccountSelection,
    run: (registry: ScmBackendRegistry) => Promise<T>,
): Promise<T | null> {
    const { signal, operationId } = input;
    if (!signal || !operationId) return null;
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ signal });
    try {
        return await withRepositoryAccountSelectionFromRuntime(input, lease.registry, async owner => {
            const registry = await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: {
                ...lease.registry, resolveConnectedAccountPurposeBindingOwner: () => owner,
            } });
            return await run(registry);
        });
    } finally { await lease.release(); }
}
