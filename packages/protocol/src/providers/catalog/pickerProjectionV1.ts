import { serializeModelVisibilityRefV1 } from '../selection/v1.js';
import { resolveProviderModelPickerVisibility } from './modelPickerVisibility.js';

import type {
  ProviderConnectionCatalog,
  ProviderConnectionCatalogRow,
  ProviderPickerCatalogProjection,
  ProviderPickerCatalogRow,
  ProviderPickerHiddenSource,
} from './pickerTypesV1.js';

function compareText(left: string, right: string): number {
  const leftFolded = left.toLowerCase();
  const rightFolded = right.toLowerCase();
  if (leftFolded !== rightFolded) return leftFolded < rightFolded ? -1 : 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareProviderPickerCatalogSources(
  left: Pick<ProviderConnectionCatalog, 'providerName' | 'connectionName' | 'connectionId'>,
  right: Pick<ProviderConnectionCatalog, 'providerName' | 'connectionName' | 'connectionId'>,
): number {
  return compareText(left.providerName, right.providerName)
    || compareText(left.connectionName, right.connectionName)
    || compareText(left.connectionId, right.connectionId);
}

function sameRef(
  left: ProviderConnectionCatalogRow['ref'],
  right: Readonly<{ agentTargetKey: string; providerConnectionId: string | null; modelId: string }> | undefined,
): boolean {
  return right !== undefined
    && left.agentTargetKey === right.agentTargetKey
    && left.providerConnectionId === right.providerConnectionId
    && left.modelId === right.modelId;
}

function resolveHiddenScope(
  row: ProviderConnectionCatalogRow,
  visibility: Readonly<Record<string, 'hidden'>>,
): 'agent' | 'allAgents' | null {
  const agentKey = serializeModelVisibilityRefV1({
    scope: 'agent',
    agentTargetKey: row.ref.agentTargetKey,
    providerConnectionId: row.ref.providerConnectionId,
    modelId: row.ref.modelId,
  });
  const allAgentsKey = serializeModelVisibilityRefV1({
    scope: 'allAgents',
    providerConnectionId: row.ref.providerConnectionId,
    modelId: row.ref.modelId,
  });
  if (Object.prototype.hasOwnProperty.call(visibility, allAgentsKey)) return 'allAgents';
  if (Object.prototype.hasOwnProperty.call(visibility, agentKey)) return 'agent';
  return null;
}

export function projectProviderCatalogForPicker(input: Readonly<{
  catalogs: readonly ProviderConnectionCatalog[];
  modelVisibilityByRef: Readonly<Record<string, 'hidden'>>;
  modelPickerVisibilityByConnectionId?: Readonly<Record<string, boolean>>;
  sourceConnectionId?: string;
  defaultSelection?: import('../selection/v1.js').ProviderBoundModelRef;
  favoriteSelections?: readonly import('../selection/v1.js').ProviderBoundModelRef[];
  currentSelection?: Readonly<{
    agentTargetKey: string;
    providerConnectionId: string | null;
    modelId: string;
  }>;
  mode?: 'picker' | 'management';
  /** Account declarations are manageable without asserting machine authorization. */
  observationScope?: 'machine' | 'account';
  /** Carry the scoped view when the picker already obtained the catalog on opening. */
  includeBrowsableRows?: boolean;
}>): ProviderPickerCatalogProjection {
  const catalogs = [...input.catalogs].sort(compareProviderPickerCatalogSources);
  const hiddenSources: ProviderPickerHiddenSource[] = [];
  const groups = catalogs.flatMap((catalog) => {
      if (input.sourceConnectionId && input.sourceConnectionId !== catalog.connectionId) return [];
      const sourceShown = resolveProviderModelPickerVisibility({ connectionId: catalog.connectionId,
        kind: catalog.sourceKind, modelPickerVisibilityByConnectionId: input.modelPickerVisibilityByConnectionId }).shown;
      const rows: ProviderPickerCatalogRow[] = [];
      const folded = !sourceShown && input.mode !== 'management' && !input.sourceConnectionId;
      const browsableRows: ProviderPickerCatalogRow[] | undefined = input.includeBrowsableRows && folded
        ? [] : undefined;
      const exception = (row: ProviderConnectionCatalogRow) => sameRef(row.ref, input.currentSelection)
        || sameRef(row.ref, input.defaultSelection) || (input.favoriteSelections?.some(ref => sameRef(row.ref, ref)) ?? false);
      const candidates = [...catalog.rows, ...catalog.staleRows.filter(exception)];
      let withheld = 0;
      const withheldUpstreamModels = new Map<string, NonNullable<ProviderPickerHiddenSource['upstreamModels']>[number]>();
      for (const row of candidates) {
        const current = sameRef(row.ref, input.currentSelection);
        const selectionRecovery = row.presentation.catalog?.selectionRecovery === true;
        if (selectionRecovery && !current) continue;
        const hiddenScope = resolveHiddenScope(row, input.modelVisibilityByRef);
        const hidden = hiddenScope !== null;
        const retained = exception(row);
        const compatible = row.presentation.compatibility !== null
          && row.presentation.compatibility.result.status !== 'incompatible';
        const sourceAllowed = input.observationScope === 'account' || catalog.authorization.authorized;
        // An explicit picker request can explain a shown model that cannot run.
        // Folded sources and execution catalog readers keep their existing membership.
        const explainIncompatibility = input.mode === 'picker' && !folded
          && row.presentation.compatibility?.result.status === 'incompatible';
        if ((!sourceAllowed || (!compatible && !explainIncompatibility)) && !retained) continue;
        if (hidden && !current && input.mode !== 'management') continue;
        const rowWithheld = folded && !retained;
        if (!rowWithheld || browsableRows) {
          const projectedRow: ProviderPickerCatalogRow = {
            ...row,
            visibility: hidden
              ? current && input.mode !== 'management'
                ? 'hidden_current_selection'
                : hiddenScope === 'allAgents'
                  ? 'hidden_all_agents'
                  : 'hidden_agent'
              : 'visible',
          };
          if (!selectionRecovery) browsableRows?.push(projectedRow);
          if (!rowWithheld) rows.push(projectedRow);
        }
        if (rowWithheld) {
          withheld += 1;
          const upstreamRef = row.descriptor.upstreamRef;
          if (catalog.authorization.authorized && upstreamRef) {
            const key = JSON.stringify([upstreamRef.vendor, upstreamRef.vendorModelId]);
            const existing = withheldUpstreamModels.get(key);
            if (!existing || existing.endpointHealth === 'unauthorized') {
              withheldUpstreamModels.set(key, { upstreamRef, endpointHealth: row.presentation.endpointHealth?.status ?? 'not_checked' });
            }
          }
        }
      }
      // Source visibility is independent of exception rows retained for current/default/favorite models.
      if (folded && (withheld > 0 || rows.length > 0)) {
        hiddenSources.push({ connectionId: catalog.connectionId, providerName: catalog.providerName,
          connectionName: catalog.connectionName, modelCount: withheld,
          ...(browsableRows ? { browsableRows } : {}),
          ...(withheldUpstreamModels.size > 0 ? { upstreamModels: [...withheldUpstreamModels.values()] } : {}),
        });
      }
      // Exact Machine reads need the connection outcome even with no selectable rows.
      if (rows.length === 0 && !(input.sourceConnectionId === catalog.connectionId
          && input.observationScope !== 'account')) return [];
      return [{
        connectionId: catalog.connectionId,
        providerName: catalog.providerName,
        connectionName: catalog.connectionName,
        authorization: catalog.authorization,
        rows,
      }];
    });
  return { groups, hiddenSources };
}
