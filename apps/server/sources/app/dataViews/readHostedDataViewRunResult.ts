import { HostedDataViewReadResultSuccessV1Schema, HostedDataViewSealedResultSuccessV1Schema, type HostedDataViewReadResultV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';

import { parseAutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';

import { workflowRunSqlIdentifier } from '@/app/workflows/workflowRunAttention';
import { db } from '@/storage/db';
import { prismaRuntime } from '@/storage/prisma';
import { readHostedDataViewDisplayedSnapshot } from './hostedDataViewReport';
import { openHostedDataViewRunProjection } from './hostedDataViewRunProjection';

const unavailable = { ok: false, code: 'data_view_result_unavailable' } as const;

type HostedDataViewRunResultRow = Readonly<{
    state: string;
    automationId: string;
    triggerId: string | null;
    cloudDataViewId: string | null;
    cloudDataViewRevision: number | bigint | null;
    dataViewResultCiphertext: ArrayBufferView | ArrayBuffer | string | null;
    dataViewResultRowCount: number | bigint | null;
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

/** Editing the source leaves completed results readable at the retained publication revision. */
export async function readHostedDataViewRunResult(input: Readonly<{
    actorAccountId: string;
    runId: string;
    includeReview?: boolean;
}>): Promise<HostedDataViewReadResultV1> {
    const id = workflowRunSqlIdentifier;
    const rows = await db.$queryRaw<readonly HostedDataViewRunResultRow[]>(prismaRuntime.sql`
        SELECT
            r.${id('state')} AS ${id('state')},
            r.${id('automationId')} AS ${id('automationId')},
            r.${id('triggerId')} AS ${id('triggerId')},
            r.${id('cloudDataViewId')} AS ${id('cloudDataViewId')},
            r.${id('cloudDataViewRevision')} AS ${id('cloudDataViewRevision')},
            r.${id('dataViewResultCiphertext')} AS ${id('dataViewResultCiphertext')},
            r.${id('dataViewResultRowCount')} AS ${id('dataViewResultRowCount')}
        FROM ${id('AutomationRun')} r
        WHERE r.${id('id')} = ${input.runId}
            AND r.${id('accountId')} = ${input.actorAccountId}
            AND r.${id('cloudJobKind')} = ${'data_view_run'}
        LIMIT 1`);
    const run = rows[0];
    if (!run) return { ok: false, code: 'data_view_result_not_found' };
    const { cloudDataViewId, cloudDataViewRevision, dataViewResultCiphertext, dataViewResultRowCount } = run;
    if (run.state !== 'succeeded' || cloudDataViewId === null || cloudDataViewRevision === null
        || dataViewResultCiphertext === null || dataViewResultRowCount === null) {
        return unavailable;
    }
    try {
        const stored = openHostedDataViewRunProjection(
            { accountId: input.actorAccountId, viewId: cloudDataViewId },
            decodeRawBytes(dataViewResultCiphertext), true,
        );
        if (!stored) return unavailable;
        const address = { ok: true, runId: input.runId, viewId: cloudDataViewId, viewRevision: Number(cloudDataViewRevision) };
        if ('sealedProjection' in stored) {
            const accountId = input.actorAccountId;
            const [definition, view] = input.includeReview ? await Promise.all([
                db.automation.findFirst({
                    where: { id: run.automationId, accountId },
                    select: { templateCiphertext: true },
                }),
                db.dataView.findFirst({ where: { id: cloudDataViewId, accountId }, select: { viewArtifactId: true } }),
            ]) : [null, null];
            const observation = definition && parseAutomationObservationOnlyDefinitionV1(definition.templateCiphertext);
            const review = view && observation && observation.brokerDelivery && observation.brokerDeliveryReview
                ? { artifactId: view.viewArtifactId, permission: observation.brokerDelivery.permission, sealedReview: observation.brokerDeliveryReview }
                : undefined;
            return HostedDataViewSealedResultSuccessV1Schema.safeParse({
                ...address, automationId: run.automationId, triggerId: run.triggerId, sealedProjection: stored.sealedProjection,
                ...(review ? { review } : {}),
            }).data ?? unavailable;
        }
        const reportSnapshot = stored.sourceKind === 'analytics_view' ? readHostedDataViewDisplayedSnapshot(
            { id: cloudDataViewId, revision: address.viewRevision }, stored.reportSnapshot,
        ) : null;
        return HostedDataViewReadResultSuccessV1Schema.safeParse({
            ...(reportSnapshot ? { reportSnapshot } : {}),
            sourceKind: stored.sourceKind, projection: stored.projection,
            ...(stored.sourceRevision === undefined ? {} : { sourceRevision: stored.sourceRevision }),
            ...address, rowCount: Number(dataViewResultRowCount),
        }).data ?? unavailable;
    } catch {
        return unavailable;
    }
}
