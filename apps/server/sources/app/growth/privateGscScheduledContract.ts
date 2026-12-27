import { z } from 'zod/mini';

import { hostedGscSyncSnapshotSchema } from '@happier-dev/plugins-seo/hosted';

import { AutomationTriggerRevisionSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';

export const PRIVATE_BROKER_GSC_RUN_PATH = '/v1/private/growth/search-console/run';
export const privateGscScheduledScope = {
    homeId: DeploymentIdentifierV1Schema, accountId: DeploymentIdentifierV1Schema,
    resourceId: DeploymentIdentifierV1Schema, resourceRevision: DeploymentRevisionV1Schema,
    siteId: DeploymentIdentifierV1Schema,
    automationId: DeploymentIdentifierV1Schema, triggerId: DeploymentIdentifierV1Schema,
    triggerRevision: AutomationTriggerRevisionSchema,
    connectedAccountId: DeploymentIdentifierV1Schema, property: z.string().check(z.minLength(1)),
};
export const PrivateGscScheduledRunSchema = z.strictObject({
    ...privateGscScheduledScope,
    scheduledFor: DeploymentTimestampV1Schema, leaseExpiresAt: DeploymentTimestampV1Schema,
    latestFinalDate: z.optional(z.iso.date()),
    deployDays: z.optional(z.array(z.iso.date())),
    coveredDeployPageStarts: z.optional(z.array(z.iso.date())),
});
export const PrivateGscSyncResultSchema = z.strictObject({
    ok: z.literal(true),
    snapshot: z.pipe(z.unknown(), z.transform((value, context) => {
        const parsed = hostedGscSyncSnapshotSchema.safeParse(value);
        if (parsed.success) return parsed.data;
        context.issues.push({ code: 'custom', message: 'Invalid Search Console snapshot', input: context.value });
        return z.NEVER;
    })),
});
