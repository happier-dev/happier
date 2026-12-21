import { DatabaseStatementAdmissionPricingV1ProtocolSchema } from '@happier-dev/plugin-sdk/database';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';

import { analyticsViewInputFields } from '@happier-dev/database-protocol/v1';
export { AnalyticsViewArtifactIdV1Schema } from '@happier-dev/database-protocol/v1';
export const AnalyticsViewWidgetCaptureInputV1Schema = defineProtocolObject({
    ...analyticsViewInputFields, pricing: DatabaseStatementAdmissionPricingV1ProtocolSchema.optional(),
    retainSourceCost: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });
export const AnalyticsViewWidgetInputV1Schema = defineProtocolObject(analyticsViewInputFields, { policy: 'closed' });
