import type { DataView } from '@prisma/client';
import { z } from 'zod/mini';

import { PrivateBrokerDataViewAnalyticsAddressV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { hostedAnalyticsPartitionAccountId } from '@/app/deployments/hostedAnalyticsPartitionReads';
import { admitHostedAnalyticsReadInTx } from '@/app/deployments/hostedAnalyticsReadAdmission';
import { decryptString } from '@/modules/encrypt';
import { inReadSnapshot } from '@/storage/inTx';
import { HostedAnalyticsViewSourceSchema } from './hostedAnalyticsViewDefinition';

const publishedAnalyticsAddress = z.object({
    input: z.object(PrivateBrokerDataViewAnalyticsAddressV1Schema.shape),
});

/** Resolve the published address, entitlement and event namespace against the current Deployment Environment. */
export async function readScheduledHostedAnalyticsAdmission(
    view: Pick<DataView, 'accountId' | 'id' | 'hostedSourceCiphertext'>,
    requesterAccountId: string,
    env: NodeJS.ProcessEnv,
    digest = false,
) {
    let source: unknown;
    try {
        source = JSON.parse(decryptString(
            ['storage', 'dataViews', view.accountId, view.id], new Uint8Array(view.hostedSourceCiphertext),
        ));
    } catch {
        return { ok: false as const, code: 'data_view_source_unavailable' };
    }
    const parsed = publishedAnalyticsAddress.safeParse(source);
    if (!parsed.success) return { ok: false as const, code: 'data_view_rearm_required' };
    const display = digest ? HostedAnalyticsViewSourceSchema.safeParse(source) : undefined;
    if (display && (!display.success || !display.data.measure || display.data.operation === 'retention')) {
        return { ok: false as const, code: 'data_view_rearm_required' };
    }
    const address = parsed.data.input;
    try {
        const admission = await inReadSnapshot(tx => admitHostedAnalyticsReadInTx(
            tx, requesterAccountId, address, { authenticationAuthority: 'account_automation' }, env,
        ));
        if (!admission.ok) return { ok: false as const, code: admission.code };
        const { owner, source } = admission.admission;
        return { ok: true as const, address,
            display: display?.success ? display.data : undefined,
            partitionAccountId: hostedAnalyticsPartitionAccountId(owner, source.createdByAccountId) };
    } catch {
        return { ok: false as const, code: 'analytics_store_unavailable' };
    }
}
