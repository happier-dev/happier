import { z } from 'zod/mini';
import { DatabaseStatementResultV1Schema, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';

import { decryptString, encryptString } from '@/modules/encrypt';

const StoredProjectionV1Schema = z.strictObject({
    v: z.literal(1),
    sourceKind: z.enum(['database_query', 'analytics_view']),
    projection: z.unknown(),
    reportSnapshot: z.optional(z.unknown()),
});

type ProjectionOwner = Readonly<{ accountId: string; viewId: string }>;
type RunProjection = Pick<z.output<typeof StoredProjectionV1Schema>, 'sourceKind' | 'projection' | 'reportSnapshot'>;

function projectionNamespace({ accountId, viewId }: ProjectionOwner): string[] {
    return ['storage', 'dataViews', accountId, viewId, 'result'];
}

export function sealHostedDataViewRunProjection(owner: ProjectionOwner, projection: RunProjection) {
    return encryptString(projectionNamespace(owner), JSON.stringify({ v: 1, ...projection }));
}

export function openHostedDataViewRunProjection(owner: ProjectionOwner, ciphertext: Uint8Array<ArrayBuffer>): RunProjection | null {
    const projection: unknown = JSON.parse(decryptString(projectionNamespace(owner), ciphertext));
    const stored = StoredProjectionV1Schema.safeParse(projection);
    if (stored.success) {
        const { v: _version, ...payload } = stored.data;
        return payload;
    }

    // Older workers sealed the bounded driver result or one of the four distinct analytics results directly.
    if (DatabaseStatementResultV1Schema.safeParse(projection).success) return { sourceKind: 'database_query', projection };
    const { trend, breakdown, retention, funnel } = TELEMETRY_ANALYTICS_SCHEMAS_V1;
    if (trend.result.safeParse(projection).success || breakdown.result.safeParse(projection).success
        || retention.result.safeParse(projection).success || funnel.result.safeParse(projection).success) {
        return { sourceKind: 'analytics_view', projection };
    }
    return null;
}
