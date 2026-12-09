import { HostedDataViewReadResultSuccessV1Schema, type HostedDataViewReadResultV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';

import { workflowRunSqlIdentifier } from '@/app/workflows/workflowRunAttention';
import { decryptString } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { prismaRuntime } from '@/storage/prisma';

const unavailable = { ok: false, code: 'data_view_result_unavailable' } as const;

type HostedDataViewRunResultRow = Readonly<{
    state: string;
    cloudDataViewId: string | null;
    cloudDataViewRevision: number | bigint | null;
    dataViewResultCiphertext: ArrayBufferView | ArrayBuffer | string | null;
    dataViewResultRowCount: number | bigint | null;
    viewSourceKind: string | null;
}>;

function decodeRawBytes(value: ArrayBufferView | ArrayBuffer | string): Uint8Array<ArrayBuffer> {
    if (ArrayBuffer.isView(value)) {
        const view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        const copy = new Uint8Array(view.byteLength);
        copy.set(view);
        return copy;
    }
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    return Uint8Array.from(Buffer.from(value, 'base64'));
}

/** A hosted projection is private to the Account that admitted the Run. */
export async function readHostedDataViewRunResult(input: Readonly<{
    actorAccountId: string;
    runId: string;
}>): Promise<HostedDataViewReadResultV1> {
    const id = workflowRunSqlIdentifier;
    const rows = await db.$queryRaw<readonly HostedDataViewRunResultRow[]>(prismaRuntime.sql`
        SELECT
            r.${id('state')} AS ${id('state')},
            r.${id('cloudDataViewId')} AS ${id('cloudDataViewId')},
            r.${id('cloudDataViewRevision')} AS ${id('cloudDataViewRevision')},
            r.${id('dataViewResultCiphertext')} AS ${id('dataViewResultCiphertext')},
            r.${id('dataViewResultRowCount')} AS ${id('dataViewResultRowCount')},
            v.${id('sourceKind')} AS ${id('viewSourceKind')}
        FROM ${id('AutomationRun')} r
        LEFT JOIN ${id('DataView')} v
            ON v.${id('id')} = r.${id('cloudDataViewId')}
            AND v.${id('accountId')} = r.${id('accountId')}
            AND v.${id('revision')} = r.${id('cloudDataViewRevision')}
            AND v.${id('invalidatedAt')} IS NULL
        WHERE r.${id('id')} = ${input.runId}
            AND r.${id('accountId')} = ${input.actorAccountId}
            AND r.${id('cloudJobKind')} = ${'data_view_run'}
        LIMIT 1`);
    const run = rows[0];
    if (!run) return { ok: false, code: 'data_view_result_not_found' };
    const { cloudDataViewId, cloudDataViewRevision, dataViewResultCiphertext, dataViewResultRowCount, viewSourceKind } = run;
    if (run.state !== 'succeeded' || cloudDataViewId === null || cloudDataViewRevision === null
        || dataViewResultCiphertext === null || dataViewResultRowCount === null || viewSourceKind === null) {
        return unavailable;
    }
    const result = {
        ok: true as const,
        viewId: cloudDataViewId,
        viewRevision: Number(cloudDataViewRevision),
        rowCount: Number(dataViewResultRowCount),
        sourceKind: viewSourceKind,
    };
    try {
        const projection: unknown = JSON.parse(decryptString(
            ['storage', 'dataViews', input.actorAccountId, result.viewId, 'result'],
            decodeRawBytes(dataViewResultCiphertext),
        ));
        return HostedDataViewReadResultSuccessV1Schema.safeParse({ ...result, runId: input.runId, projection }).data ?? unavailable;
    } catch {
        return unavailable;
    }
}
