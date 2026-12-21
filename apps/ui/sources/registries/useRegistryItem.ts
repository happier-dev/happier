import type { RegistryKindV1, RegistryAppMappingV1 } from '@happier-dev/protocol/registries';
import { useRegistryActionRead } from './useRegistryActionRead';
import { useRegistryItemSourceSelection } from './useRegistrySourceRevision';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export function useRegistryItem(input: { kind: RegistryKindV1; sourceId: string; itemId: string; version?: string; creatorProfile?: true; appMappingCorrection?: RegistryAppMappingV1 }, enabled = true, options?: Readonly<{ installMachineId?: string | null; scope?: ServerAccountScope }>) {
    const sourceIds = [input.sourceId];
    const selection = useRegistryItemSourceSelection(input.kind, enabled, sourceIds, options?.scope);
    const read = useRegistryActionRead('registries.items.read', input, value => value, selection.revision,
        enabled && Boolean(input.sourceId), {
            sourceIds, resolving: selection.resolving, installMachineId: options?.installMachineId, scope: options?.scope,
        });
    return { item: read.value?.item ?? null, loading: read.loading, stale: read.stale, error: read.error, status: read.status, refresh: read.refresh };
}
