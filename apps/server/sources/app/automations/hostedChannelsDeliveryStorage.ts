import { randomBytes } from 'node:crypto';

import type { PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { CHANNEL_DELIVERIES_COLLECTION } from '@happier-dev/plugins-channels';
import { CHANNEL_STATE_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import {
    decodePluginCollectionLogicalRowV1,
    preparePluginCollectionLogicalMutationRequestV1,
    type PluginCollectionLogicalValueV1,
} from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import type { PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';

import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import {
    createPluginCollectionContractValidators,
    mutatePluginCollectionInTx,
    readEnabledCollectionWriterRefInTx,
} from '@/app/plugins/data/collections/mutation';
import { getPluginCollectionInTx, resolveCurrentContract } from '@/app/plugins/data/collections/uiQuery';
import type { ResolvedTransactionResult, Tx } from '@/storage/inTx';

type DeliveryCollection = Pick<PluginAccountCollectionForDefinition<typeof CHANNEL_DELIVERIES_COLLECTION>, 'get' | 'put' | 'batch'>;
type CurrentDeliveryScope = Readonly<{
    connectionId: string;
    connectionRevision: number;
    rowId: string;
    resourceDataKey?: Uint8Array;
}>;

function storageUnavailable() {
    return new PluginError({ code: 'offline_delivery_storage_unavailable' });
}

async function prepareCollection(tx: Tx, accountId: string, ref: PluginCollectionContractRefV1) {
    const current = await resolveCurrentContract({
        accountId, request: { pluginId: ref.pluginId, collectionId: ref.collectionId, readerContext: ref },
    }, tx);
    const validate = createPluginCollectionContractValidators(current.contract).logicalRowValidator();
    return {
        ...current,
        isValidLogicalValue: (value: PluginCollectionLogicalValueV1): value is PluginCollectionLogicalValueV1 =>
            isValidPluginJsonSchemaValue(validate, value),
    };
}

export async function readHostedChannelsLogicalRowInTx(tx: Tx, input: Readonly<{
    accountId: string;
    ref: PluginCollectionContractRefV1;
    rowId: string;
    resourceDataKey?: Uint8Array;
}>) {
    const { accountId, ref, rowId, resourceDataKey } = input;
    const collection = await prepareCollection(tx, accountId, ref);
    const { row, absenceEpoch } = await getPluginCollectionInTx(tx, {
        accountId, request: { pluginId: ref.pluginId, collectionId: ref.collectionId, readerContext: ref, rowId },
    });
    if (!row) return { row: null, absenceEpoch };
    const decoded = decodePluginCollectionLogicalRowV1({
        contract: collection.contract, row, encryptionMode: collection.account.encryptionMode, material: null,
        ...(resourceDataKey ? { resourceDataKey, ownerAccountId: accountId } : {}),
        parseStoredLogicalValue: value => collection.isValidLogicalValue(value) ? value : null,
    });
    if (decoded.status === 'failed') throw storageUnavailable();
    return { row: { rowId: decoded.rowId, revision: decoded.revision, value: decoded.value }, absenceEpoch };
}

/** Adapt one currently admitted custody row to the existing Channels delivery store. */
export function createHostedChannelsDeliveryCollection(input: Readonly<{
    accountId: string;
    collectionId: string;
    useCurrentScope<T>(
        operation: (tx: Tx, scope: CurrentDeliveryScope) => Promise<T>,
        signal?: AbortSignal,
    ): Promise<ResolvedTransactionResult<T>>;
}>): DeliveryCollection {
    const contractRef = async (tx: Tx) => {
        const ref = await readEnabledCollectionWriterRefInTx({
            tx, accountId: input.accountId, pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, collectionId: input.collectionId,
        });
        if (!ref) throw storageUnavailable();
        return ref;
    };
    const batch: DeliveryCollection['batch'] = (operations, options) => input.useCurrentScope(async (tx, scope) => {
        const ref = await contractRef(tx);
        const collection = await prepareCollection(tx, input.accountId, ref);
        const writes = operations.filter(operation => operation.kind === 'put');
        const [write] = writes;
        if (writes.length !== 1 || !write || write.value[collection.contract.rowIdField] !== scope.rowId
            || operations.some(operation => operation.kind !== 'put' && (operation.kind !== 'assert'
                || operation.collectionId !== CHANNEL_STATE_COLLECTION_ID || operation.rowId !== scope.connectionId
                || operation.expectedRevision !== scope.connectionRevision))) throw storageUnavailable();

        const absence = write.expectedRevision === 'absent'
            ? await getPluginCollectionInTx(tx, {
                accountId: input.accountId, request: { pluginId: ref.pluginId, collectionId: ref.collectionId,
                    readerContext: ref, rowId: scope.rowId },
            })
            : null;
        const prepared = preparePluginCollectionLogicalMutationRequestV1({
            contract: collection.contract,
            operations,
            isValidLogicalValue: collection.isValidLogicalValue,
            encryptionMode: collection.account.encryptionMode,
            material: null, writePolicy: null, randomBytes,
            ...(scope.resourceDataKey ? { resourceKeys: { ownerAccountId: input.accountId, keys: new Map([[scope.rowId, scope.resourceDataKey]]) } } : {}),
            absenceEpoch: absence?.absenceEpoch,
        });
        if (prepared.status === 'failed') throw storageUnavailable();
        return mutatePluginCollectionInTx({
            tx, accountId: input.accountId, request: prepared.request, authentication: undefined,
            deployment: readPluginsFeatureEnv(process.env).collectionLimits,
            firstWriteResourceDataKey: write.expectedRevision === 'absent' ? scope.resourceDataKey : undefined,
        });
    }, options?.signal);

    return {
        batch,
        get: (rowId, options) => input.useCurrentScope(async (tx, scope) => {
            if (rowId !== scope.rowId) throw storageUnavailable();
            return (await readHostedChannelsLogicalRowInTx(tx, {
                accountId: input.accountId, ref: await contractRef(tx), rowId, resourceDataKey: scope.resourceDataKey,
            })).row;
        }, options?.signal),
        async put(value, options) {
            const result = await batch([{ kind: 'put', value, expectedRevision: options.expectedRevision }], options);
            if (result.status === 'conflict') throw new PluginError({ code: 'plugin_collection_conflict' });
            const [saved] = result.results;
            if (!saved || saved.deleted) throw storageUnavailable();
            return { rowId: saved.rowId, revision: saved.revision, value };
        },
    };
}
