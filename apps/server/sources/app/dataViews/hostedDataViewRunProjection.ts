import { DatabaseStatementResultV1Schema, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';

import { BrokerDataViewSealedRunProjectionV1Schema } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import type { z } from 'zod/mini';

import { workflowRunSqlIdentifier } from '@/app/workflows/workflowRunAttention';
import { decryptString, encryptString } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { HostedDataViewStoredProjectionV1Schema, serializeHostedDataViewRunProjection, type HostedDataViewRunProjection } from './hostedDataViewEffect';

type ProjectionOwner = Readonly<{ accountId: string; viewId: string }>;

function projectionNamespace({ accountId, viewId }: ProjectionOwner): string[] {
    return ['storage', 'dataViews', accountId, viewId, 'result'];
}

export function sealHostedDataViewRunProjection(owner: ProjectionOwner, projection: HostedDataViewRunProjection) {
    return encryptString(projectionNamespace(owner), serializeHostedDataViewRunProjection(projection));
}

type SealedProjection = z.output<typeof BrokerDataViewSealedRunProjectionV1Schema>;

export function retainSealedHostedDataViewRunProjection(owner: ProjectionOwner, projection: SealedProjection) {
    return encryptString(projectionNamespace(owner), JSON.stringify({ sealedProjection: projection }));
}

export function openHostedDataViewRunProjection(owner: ProjectionOwner, ciphertext: Uint8Array<ArrayBuffer>): HostedDataViewRunProjection | null;
export function openHostedDataViewRunProjection(owner: ProjectionOwner, ciphertext: Uint8Array<ArrayBuffer>,
    includeSealed: true): HostedDataViewRunProjection | { sealedProjection: SealedProjection } | null;
export function openHostedDataViewRunProjection(owner: ProjectionOwner, ciphertext: Uint8Array<ArrayBuffer>, includeSealed?: true) {
    const projection: unknown = JSON.parse(decryptString(projectionNamespace(owner), ciphertext));
    if (includeSealed && typeof projection === 'object' && projection !== null && 'sealedProjection' in projection) {
        const sealed = BrokerDataViewSealedRunProjectionV1Schema.safeParse(projection.sealedProjection);
        return sealed.success ? { sealedProjection: sealed.data } : null;
    }
    const stored = HostedDataViewStoredProjectionV1Schema.safeParse(projection);
    if (stored.success) {
        const { v: _version, ...payload } = stored.data;
        return payload;
    }

    // Older workers sealed the bounded driver result or one of the four distinct analytics results directly.
    if (DatabaseStatementResultV1Schema.safeParse(projection).success) return { sourceKind: 'database_query', projection };
    const { trend, breakdown, retention, funnelRead } = TELEMETRY_ANALYTICS_SCHEMAS_V1;
    if (trend.result.safeParse(projection).success || breakdown.result.safeParse(projection).success
        || retention.result.safeParse(projection).success || funnelRead.hostedResult.safeParse(projection).success) {
        return { sourceKind: 'analytics_view', projection };
    }
    return null;
}

/** Lock the consented copy while settling a projection so withdrawal either erases it or wins first. */
export async function retainHostedDataViewResultInTx(tx: Tx, input: Readonly<{
    id: string;
    accountId: string;
    revision: number;
    runStartedAt: Date;
}>): Promise<boolean> {
    const { id, accountId, revision, runStartedAt } = input;
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    if (provider === 'sqlite') {
        return await tx.dataView.findFirst({ where: { id, accountId, revision,
            consentedAt: { lte: runStartedAt } }, select: { id: true } }) !== null;
    }
    const column = workflowRunSqlIdentifier;
    const rows = await tx.$queryRaw<readonly { id: string }[]>(prismaRuntime.sql`
        SELECT ${column('id')} FROM ${column('DataView')}
        WHERE ${column('id')} = ${id} AND ${column('accountId')} = ${accountId}
            AND ${column('revision')} = ${revision} AND ${column('consentedAt')} <= ${runStartedAt}
        FOR UPDATE`);
    return rows.length !== 0;
}
