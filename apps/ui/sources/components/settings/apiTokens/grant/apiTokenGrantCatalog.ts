import { ACTION_ID_FAMILIES_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DECISION_ACTION_IDS, TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS } from '@happier-dev/protocol/actions/decisionAuthority';
import { listActionSpecsForSurface, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { memoizeActionSpecValue } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';
import { isNativeAutomaticModelSelectionInputV1 } from '@happier-dev/protocol/providers/model-selection';
import type {
    DaemonProviderModelProjectionGroupV1,
    DaemonProviderModelProjectionRowV1,
} from '@happier-dev/protocol/rpc';

import { buildActionPickerCatalog, type ActionPickerCatalog } from '@/components/settings/actions/picker/actionPickerCatalog';
import { providerModelConnectionTitle } from '@/providers/models/providerModelConnectionTitle';

import { apiTokenGrantModelKey } from './apiTokenGrantDraft';

/** Decisions are the Approve switch, and discovery always passes: neither is chosen as an Action. */
const NOT_CHOSEN_AS_ACTIONS: ReadonlySet<string> = new Set<string>([
    ...DECISION_ACTION_IDS,
    ...ACTION_ID_FAMILIES_V1.discovery,
]);

const CONVERSATIONAL_INPUT_ACTION_IDS: ReadonlySet<string> = new Set<string>(TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS);

function isGrantableSpec(spec: ActionSpec): boolean {
    if (NOT_CHOSEN_AS_ACTIONS.has(spec.id)) return false;
    return spec.requiredAuthority === 'account_automation'
        || CONVERSATIONAL_INPUT_ACTION_IDS.has(spec.id);
}

/**
 * The Actions a token can be granted, for the shared picker: what the External API & SDK surface exposes (the spec's
 * own `surfaces.api`) that automation may run. Static for a build, so every reader shares one catalog.
 */
export const readApiTokenGrantActionCatalog = memoizeActionSpecValue(
    (): ActionPickerCatalog => buildActionPickerCatalog(listActionSpecsForSurface('api').filter(isGrantableSpec)),
);

export type ApiTokenGrantModelOption = Readonly<{
    key: string;
    ref: ProviderBoundModelRef;
    name: string;
    description: string | null;
}>;

/** An Agent's own catalog model (the native, connection-less ref). */
export type ApiTokenGrantNativeModel = Readonly<{ id: string; name: string; description?: string | null }>;

/** One connection of the provider-model projection, reduced to the facts a grant choice reads. */
export type ApiTokenGrantProviderModelGroup = Pick<
    DaemonProviderModelProjectionGroupV1,
    'connectionId' | 'providerName' | 'connectionName' | 'connectionRole' | 'connectionDisplayNameMode'
> & Readonly<{
    rows: readonly Readonly<{
        ref: DaemonProviderModelProjectionRowV1['ref'];
        descriptor: Pick<DaemonProviderModelProjectionRowV1['descriptor'], 'id' | 'name' | 'description'>;
    }>[];
}>;

/**
 * The models a grant can allow for one Agent, in the model manager's order: the Agent's native
 * catalog models, then every provider-connected model the provider-model projection reports, each
 * with the projection's full provider-bound ref. A granted ref neither offers is kept last, named
 * by its model id, so it can still be seen and removed.
 */
export function buildApiTokenGrantModelOptions(input: Readonly<{
    agentTargetKey: string;
    nativeModels: readonly ApiTokenGrantNativeModel[];
    providerGroups: readonly ApiTokenGrantProviderModelGroup[];
    granted: readonly ProviderBoundModelRef[] | null;
}>): readonly ApiTokenGrantModelOption[] {
    const options: ApiTokenGrantModelOption[] = [];
    const seen = new Set<string>();
    const add = (ref: ProviderBoundModelRef, name: string, description: string | null) => {
        if (ref.agentTargetKey !== input.agentTargetKey) return;
        const key = apiTokenGrantModelKey(ref);
        if (seen.has(key)) return;
        seen.add(key);
        options.push({ key, ref, name, description });
    };
    for (const model of input.nativeModels) {
        const ref = { agentTargetKey: input.agentTargetKey, providerConnectionId: null, modelId: model.id } as const;
        if (!isNativeAutomaticModelSelectionInputV1(ref)) add(ref, model.name || model.id, model.description ?? null);
    }
    for (const group of input.providerGroups) {
        const connection = providerModelConnectionTitle(group);
        for (const row of group.rows) {
            if ('providerConnectionId' in row.ref) add(row.ref, row.descriptor.name || row.ref.modelId, connection);
        }
    }
    for (const ref of input.granted ?? []) add(ref, ref.modelId, null);
    return options;
}
