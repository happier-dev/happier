import { BrokerDataViewPrivateAlertResultV1Schema } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { z } from 'zod';

export const HostedDataViewInboxNoticeSchema = z.strictObject({
    kind: z.enum(['deliver', 'deliverRecovery', 'missingUpdates']),
    time: z.number().check(z.int(), z.nonnegative()),
    facts: BrokerDataViewPrivateAlertResultV1Schema.shape.facts,
    metricCurve: BrokerDataViewPrivateAlertResultV1Schema.shape.metricCurve,
});
export type HostedDataViewInboxNotice = z.infer<typeof HostedDataViewInboxNoticeSchema>;
