import { z } from 'zod/mini';

import { BrokerPressV1Schema, BrokerScopedAddressV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerPermissionRefV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';

const ScopedRead = z.extend(BrokerScopedAddressV1Schema, {
    ...BrokerPermissionRefV1Schema.shape,
    entryDigest: BrokerPressV1Schema.shape.inputDigest,
    actionId: BrokerPressV1Schema.shape.actionId,
});

/** A server-to-Broker read authorized by an exact standing Home or Team permission. */
export const PrivateBrokerStandingReadSchema = z.strictObject({
    scopedRead: ScopedRead,
    input: StrictJsonValueSchema,
});

export type PrivateBrokerStandingRead = z.output<typeof PrivateBrokerStandingReadSchema>;
