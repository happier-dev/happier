import { listActionSpecsForSurface } from '@happier-dev/protocol/actions/actionSpecs';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';
import { isNativeAutomaticModelSelectionInputV1 } from '@happier-dev/protocol/providers/model-selection';
import type {
    DaemonProviderModelProjectionGroupV1,
    DaemonProviderModelProjectionRowV1,
} from '@happier-dev/protocol/rpc';

import type { ActionSettingsContributedAction } from '@/components/settings/actions/buildActionSettingsEntries';
import type { ApprovalProfileSelectedActions } from '@/components/settings/actions/approvalProfileWrites';
import { resolveSelectedActionIds } from '@/components/settings/actions/picker/actionPickerSelection';
import { isActionWithheldFromApiTokensV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildActionPickerCatalog, buildActionPickerPluginCategories, type ActionPickerCatalog } from '@/components/settings/actions/picker/actionPickerCatalog';
import { providerModelConnectionTitle } from '@/providers/models/providerModelConnectionTitle';
import { memoizeForLanguage } from '@/text/memoizeForLanguage';

import type { ApiTokenGrantAudience } from './apiTokenGrantComputerReach';
import { apiTokenGrantModelKey, readApiTokenGrantSelection } from './apiTokenGrantDraft';

const grantCatalog = {
    api: memoizeForLanguage(() => buildApiTokenGrantActionCatalog([], new Map(), 'api')),
    mcp: memoizeForLanguage(() => buildApiTokenGrantActionCatalog([], new Map(), 'mcp')),
};

/** The shared picker reads the declared Actions for the credential's audience. */
export function readApiTokenGrantActionCatalog(audience: ApiTokenGrantAudience = 'api'): ActionPickerCatalog {
    return grantCatalog[audience]();
}

export function buildApiTokenGrantActionCatalog(
    contributed: readonly ActionSettingsContributedAction[],
    pluginTitles: ReadonlyMap<string, string>,
    audience: ApiTokenGrantAudience,
): ActionPickerCatalog {
    return buildActionPickerCatalog(listActionSpecsForSurface(audience).filter((spec) => !isActionWithheldFromApiTokensV1(spec.id)),
        buildActionPickerPluginCategories(contributed.filter((action) => action.surfaces.includes(audience)), pluginTitles));
}

/**
 * A key's own selection as a profile can hold it: exact Actions, a whole group as the ones it has today, and every row the
 * key stores for them, so the profile is never wider than the key.
 */
export function readApiTokenGrantSelectedActions(grant: ApiTokenGrantV1, catalog: ActionPickerCatalog): ApprovalProfileSelectedActions {
    const selection = readApiTokenGrantSelection(grant);
    const selected = resolveSelectedActionIds(selection, catalog);
    const ids = [...selected];
    const rows = Object.fromEntries(Object.entries(grant.actionPolicy ?? {}).filter(([id]) => selected.has(id)));
    return { ids, askFirst: ids.filter((id) => selection.modes?.[id] === 'ask_first'), wholeGroups: selection.families.length > 0, rows };
}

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
