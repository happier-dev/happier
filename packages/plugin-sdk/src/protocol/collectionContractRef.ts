import { PluginCollectionContractRefV1ProtocolSchema } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
export { PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingActionIdsV1';
import type { ProtocolComposableSchema } from './protocolFacade.js';

/** An exact Account Collection declaration reference. */
export type ProtocolCollectionContractRefV1 = Readonly<{
    pluginId: string;
    collectionId: string;
    schemaVersion: number;
    contractDigest: string;
}>;

export const ProtocolCollectionContractRefV1Schema: ProtocolComposableSchema<ProtocolCollectionContractRefV1> =
    PluginCollectionContractRefV1ProtocolSchema;
