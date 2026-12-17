import type { ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { ProviderConnectionId } from '@happier-dev/protocol/providers/ids';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { deserializeModelVisibilityRefV1 } from '@happier-dev/protocol/providers/selection/v1';


type Connection = ProviderConnectionsCatalogV1['connections'][number];
type Model = ProviderConnectionsCatalogV1['manualModelsByConnectionId'][ProviderConnectionId][number];
type SourceProjectionInput = Readonly<{
    connection: Connection | undefined;
    tombstone: ProviderConnectionsCatalogV1['connectionTombstones'][number] | undefined;
    accountGrants: readonly ProviderConnectionsCatalogV1['accountGrants'][number][];
    machineGrants: readonly ProviderConnectionsCatalogV1['machineGrants'][number][];
    secrets: ProviderConnectionsCatalogV1['secretBindingsByConnectionId'][ProviderConnectionId] | undefined;
    manualModels: readonly Model[] | undefined;
    hiddenModelKeys: readonly string[];
    pickerVisibility: boolean | undefined;
    experimentalConfirmations: readonly ProviderConnectionsCatalogV1['experimentalBindingConfirmations'][number][];
}>;
type ScopeReferences = Readonly<{
    connections: ReadonlyMap<string, Connection>;
    models: ReadonlyMap<string, ReadonlyMap<string, Model>>;
    sourceProjectionInputs: ReadonlyMap<string, SourceProjectionInput>;
}>;

function rowsByConnection<Row extends { connectionId: string }>(rows: readonly Row[]): ReadonlyMap<string, readonly Row[]> {
    const grouped = new Map<string, Row[]>();
    for (const row of rows) {
        const bucket = grouped.get(row.connectionId) ?? [];
        bucket.push(row);
        grouped.set(row.connectionId, bucket);
    }
    return grouped;
}

/** Exact presentation facts materialized by the Account catalog's existing publication owner. */
export class ProviderCatalogReferences {
    private readonly scopes = new Map<string, ScopeReferences>();

    connection(scopeKey: string, connectionId: string): Connection | null {
        return this.scopes.get(scopeKey)?.connections.get(connectionId) ?? null;
    }

    model(scopeKey: string, connectionId: string, modelId: string): Model | null {
        return this.scopes.get(scopeKey)?.models.get(connectionId)?.get(modelId) ?? null;
    }

    sourceProjectionInput(scopeKey: string, connectionId: string): SourceProjectionInput | null {
        return this.scopes.get(scopeKey)?.sourceProjectionInputs.get(connectionId) ?? null;
    }

    apply(scopeKey: string, catalog: ProviderConnectionsCatalogV1 | null): void {
        if (!catalog) { this.scopes.delete(scopeKey); return; }
        const connections = new Map<string, Connection>();
        for (const connection of catalog.connections) {
            connections.set(connection.id, connection);
        }
        const models = new Map<string, ReadonlyMap<string, Model>>();
        for (const [connectionId, rows] of Object.entries(catalog.manualModelsByConnectionId)) {
            const selected = new Map<string, Model>();
            for (const model of rows) {
                selected.set(model.id, model);
            }
            models.set(connectionId, selected);
        }
        const tombstones = new Map(catalog.connectionTombstones.map(row => [row.id, row]));
        const accountGrants = rowsByConnection(catalog.accountGrants);
        const machineGrants = rowsByConnection(catalog.machineGrants);
        const experimentalConfirmations = rowsByConnection(catalog.experimentalBindingConfirmations);
        const hiddenModelKeys = new Map<ProviderConnectionId, string[]>();
        for (const key of Object.keys(catalog.modelVisibilityByRef)) {
            const id = deserializeModelVisibilityRefV1(key).providerConnectionId;
            if (id === null) continue;
            const keys = hiddenModelKeys.get(id) ?? [];
            keys.push(key);
            hiddenModelKeys.set(id, keys);
        }
        const previous = this.scopes.get(scopeKey)?.sourceProjectionInputs;
        const sourceProjectionInputs = new Map<string, SourceProjectionInput>();
        for (const id of new Set([...catalog.connections.map(row => row.id), ...tombstones.keys()])) {
            const next: SourceProjectionInput = {
                connection: connections.get(id),
                tombstone: tombstones.get(id),
                accountGrants: accountGrants.get(id) ?? [],
                machineGrants: machineGrants.get(id) ?? [],
                secrets: catalog.secretBindingsByConnectionId[id],
                manualModels: catalog.manualModelsByConnectionId[id],
                hiddenModelKeys: hiddenModelKeys.get(id)?.sort() ?? [],
                pickerVisibility: catalog.modelPickerVisibilityByConnectionId?.[id],
                experimentalConfirmations: experimentalConfirmations.get(id) ?? [],
            };
            const old = previous?.get(id);
            sourceProjectionInputs.set(id, old && sameStrictJsonValue(old, next) ? old : next);
        }
        this.scopes.set(scopeKey, { connections, models, sourceProjectionInputs });
    }

    clear(): void { this.scopes.clear(); }
}
