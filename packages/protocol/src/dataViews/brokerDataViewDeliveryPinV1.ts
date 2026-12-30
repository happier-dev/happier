import { BrokerPressV1Schema, BrokerSealedSecretV1Schema } from '../broker/brokerJobV1.js';
import { BrokerPermissionRefV1Schema } from '../broker/brokerPermissionV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

// Automations store this pin. Its own file keeps the report snapshot, and with it the transcript schemas, out of their import graph.
export const BrokerDataViewDeliveryInputV1Schema = lazyZodSchema(() => z.strictObject({
    sealedOperand: BrokerSealedSecretV1Schema,
}));

export const BrokerDataViewDeliveryPinV1Schema = lazyZodSchema(() => z.strictObject({
    brokerId: BrokerPressV1Schema.shape.brokerId,
    permission: BrokerPermissionRefV1Schema,
    input: BrokerDataViewDeliveryInputV1Schema,
}));
export type BrokerDataViewDeliveryPinV1 = z.output<typeof BrokerDataViewDeliveryPinV1Schema>;
