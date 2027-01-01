import type { REGISTRY_ACTION_INPUT_SCHEMAS_V1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useRegistryActionRead } from './useRegistryActionRead';
import { useRegistryItemSourceSelection } from './useRegistrySourceRevision';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type RegistryItemReadInput = ReturnType<(typeof REGISTRY_ACTION_INPUT_SCHEMAS_V1)['registries.items.read']['parse']>;

type RegistryItemReadOutput = ReturnType<(typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1)['registries.items.read']['parse']>;

export function useRegistryItem(input: RegistryItemReadInput, enabled = true, options?: Readonly<{ installMachineId?: string | null; scope?: ServerAccountScope }>) {
    const sourceIds = [input.sourceId];
    const selection = useRegistryItemSourceSelection(input.kind, enabled, sourceIds, options?.scope);
    const read = useRegistryActionRead('registries.items.read', input, (value, previous: RegistryItemReadOutput | null) => {
        if (!value.item || !previous?.item) return value;
        const payload = previous.item.payload;
        if (payload === value.item.payload || !sameStrictJsonValue(payload, value.item.payload)) return value;
        return { ...value, item: { ...value.item, payload } };
    }, selection.revision,
        enabled && Boolean(input.sourceId), {
            sourceIds, resolving: selection.resolving, installMachineId: options?.installMachineId, scope: options?.scope,
        });
    return { item: read.value?.item ?? null, loading: read.loading, stale: read.stale, error: read.error, status: read.status, refresh: read.refresh };
}
