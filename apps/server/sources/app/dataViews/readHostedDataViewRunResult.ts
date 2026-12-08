import { HostedDataViewReadResultSuccessV1Schema, type HostedDataViewReadResultV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';

import { decryptString } from '@/modules/encrypt';
import { inReadSnapshot } from '@/storage/inTx';

const unavailable = { ok: false, code: 'data_view_result_unavailable' } as const;

/** A hosted projection is private to the Account that admitted the Run. */
export async function readHostedDataViewRunResult(input: Readonly<{
    actorAccountId: string;
    runId: string;
}>): Promise<HostedDataViewReadResultV1> {
    const snapshot = await inReadSnapshot(async tx => {
        const run = await tx.automationRun.findFirst({
            where: { id: input.runId, accountId: input.actorAccountId, cloudJobKind: 'data_view_run' },
            select: { state: true, cloudDataViewId: true, cloudDataViewRevision: true,
                dataViewResultCiphertext: true, dataViewResultRowCount: true },
        });
        if (!run) return { ok: false, code: 'data_view_result_not_found' } as const;
        const { cloudDataViewId, cloudDataViewRevision, dataViewResultCiphertext, dataViewResultRowCount } = run;
        if (run.state !== 'succeeded' || cloudDataViewId === null || cloudDataViewRevision === null
            || dataViewResultCiphertext === null || dataViewResultRowCount === null) return unavailable;
        const view = await tx.dataView.findFirst({
            where: { id: cloudDataViewId, accountId: input.actorAccountId, revision: cloudDataViewRevision, invalidatedAt: null },
            select: { sourceKind: true },
        });
        if (!view) return unavailable;
        return { ok: true, viewId: cloudDataViewId, viewRevision: cloudDataViewRevision,
            rowCount: dataViewResultRowCount, sourceKind: view.sourceKind, ciphertext: dataViewResultCiphertext } as const;
    });
    if (!snapshot.ok) return snapshot;
    const { ciphertext, ...result } = snapshot;
    try {
        const projection: unknown = JSON.parse(decryptString(
            ['storage', 'dataViews', input.actorAccountId, result.viewId, 'result'], ciphertext,
        ));
        return HostedDataViewReadResultSuccessV1Schema.safeParse({ ...result, runId: input.runId, projection }).data ?? unavailable;
    } catch {
        return unavailable;
    }
}
