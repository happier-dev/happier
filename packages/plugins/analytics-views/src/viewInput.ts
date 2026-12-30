import { DatabaseStatementAdmissionPricingV1ProtocolSchema } from '@happier-dev/plugin-sdk/database';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';

import { analyticsViewInputFields, AnalyticsViewTablePageV1Schema } from '@happier-dev/database-protocol/v1';
export { AnalyticsViewArtifactIdV1Schema } from '@happier-dev/database-protocol/v1';
export const AnalyticsViewWidgetCaptureInputV1Schema = defineProtocolObject({
    ...analyticsViewInputFields, page: AnalyticsViewTablePageV1Schema.optional(), pricing: DatabaseStatementAdmissionPricingV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export const AnalyticsViewWidgetInputV1Schema = defineProtocolObject(analyticsViewInputFields, { policy: 'closed' });
