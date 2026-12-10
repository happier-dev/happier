import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

import { AnalyticsViewParametersV1Schema, AnalyticsViewRangeV1Schema } from './viewContract.js';

export const AnalyticsViewArtifactIdV1Schema = defineProtocolString({ minLength: 1 });
export const analyticsViewInputFields = {
    artifactId: AnalyticsViewArtifactIdV1Schema,
    parameters: AnalyticsViewParametersV1Schema.optional(),
    range: AnalyticsViewRangeV1Schema.optional(),
};
export const AnalyticsViewWidgetInputV1Schema = defineProtocolObject(analyticsViewInputFields, { policy: 'closed' });
