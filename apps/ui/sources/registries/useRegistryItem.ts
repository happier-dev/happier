import type { REGISTRY_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { useRegistryActionRead } from './useRegistryActionRead';
import { useRegistryItemSourceSelection } from './useRegistrySourceRevision';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type RegistryItemReadInput = ReturnType<(typeof REGISTRY_ACTION_INPUT_SCHEMAS_V1)['registries.items.read']['parse']>;

export function useRegistryItem(input: RegistryItemReadInput, enabled = true, options?: Readonly<{ installMachineId?: string | null; scope?: ServerAccountScope }>) {
    const sourceIds = [input.sourceId];
    const selection = useRegistryItemSourceSelection(input.kind, enabled, sourceIds, options?.scope);
    const read = useRegistryActionRead('registries.items.read', input, value => value, selection.revision,
        enabled && Boolean(input.sourceId), {
            sourceIds, resolving: selection.resolving, installMachineId: options?.installMachineId, scope: options?.scope,
        });
    return { item: read.value?.item ?? null, loading: read.loading, stale: read.stale, error: read.error, status: read.status, refresh: read.refresh };
}
