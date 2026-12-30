import { brokerBase64UrlSchemaV1 } from '../broker/brokerEntryV1.js';
import { BrokerPermissionRefV1Schema } from '../broker/brokerPermissionReferenceV1.js';
import { DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { WorkflowCheckReadingV1Schema } from '../workflows/workflowReadingV1.js';
import { z } from '../zodRuntimePolicy.js';

export const BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1 = 'data-view-delivery-scheduled-reading';

export const BrokerDataViewDeliveryReadingAnswerV1Schema = lazyZodSchema(() => z.strictObject({
    reading: WorkflowCheckReadingV1Schema,
}));

const sealedReadingFields = () => ({
    permissionId: BrokerPermissionRefV1Schema.shape.permissionId,
    sealedAnswer: z.string().check(brokerBase64UrlSchemaV1),
});
export const BrokerDataViewManualSealedReadingV1Schema = lazyZodSchema(() => z.strictObject({
    ...sealedReadingFields(),
    kind: z.literal('manual'),
    operationId: z.uuid(),
}));
export const BrokerDataViewSealedReadingV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    BrokerDataViewManualSealedReadingV1Schema,
    z.strictObject({
        ...sealedReadingFields(),
        kind: z.literal('scheduled'),
        plannedAt: DeploymentTimestampV1Schema,
    }),
]));
export type BrokerDataViewSealedReadingV1 = z.output<typeof BrokerDataViewSealedReadingV1Schema>;
