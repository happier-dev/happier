import { BrokerPermissionRefV1Schema, BrokerPressV1Schema, BrokerSealedSecretV1Schema } from '../broker/brokerJobV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginCollectionContractRefV1Schema } from '../plugins/data/collectionContractRefV1.js';
import { PluginIdSchema } from '../plugins/pluginId.js';
import { z } from '../zodRuntimePolicy.js';

const id = z.string().check(z.minLength(1));
const positiveInt = z.number().check(z.int(), z.positive());

// Automations store these pins. Their own file keeps the report snapshot, and with it the transcript schemas, out of their import graph.
export const BrokerDataViewDeliveryInputV1Schema = lazyZodSchema(() => z.strictObject({
    sealedOperand: BrokerSealedSecretV1Schema,
}));

export const BrokerDataViewDeliveryPinV1Schema = lazyZodSchema(() => z.strictObject({
    brokerId: BrokerPressV1Schema.shape.brokerId,
    permission: BrokerPermissionRefV1Schema,
    input: BrokerDataViewDeliveryInputV1Schema,
}));
export type BrokerDataViewDeliveryPinV1 = z.output<typeof BrokerDataViewDeliveryPinV1Schema>;

export const HostedDataViewDeliveryBindingV1Schema = z.strictObject({
  connectionId: id,
  connectionRevision: positiveInt,
  destinationDigest: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  credentialResourceId: id,
  credentialRevision: positiveInt,
});
export const HostedDataViewDeliveryBindingV1ProtocolSchema = projectZodProtocolSchema(HostedDataViewDeliveryBindingV1Schema);
export type HostedDataViewDeliveryBindingV1 = z.infer<typeof HostedDataViewDeliveryBindingV1Schema>;

export const HostedDataViewDeliverySelectionV1Schema = z.strictObject({
  binding: HostedDataViewDeliveryBindingV1Schema,
  connectionContract: PluginCollectionContractRefV1Schema,
  providerPluginId: asProtocolZod(PluginIdSchema),
});
export type HostedDataViewDeliverySelectionV1 = z.infer<typeof HostedDataViewDeliverySelectionV1Schema>;
