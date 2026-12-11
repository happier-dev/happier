import type { DataView } from '@prisma/client';
import { z } from 'zod/mini';

import { PrivateBrokerDataViewAnalyticsAddressV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { admitHostedAnalyticsReadInTx } from '@/app/deployments/hostedAnalyticsReadAdmission';
import { decryptString } from '@/modules/encrypt';
import { inReadSnapshot } from '@/storage/inTx';

const publishedAnalyticsAddress = z.object({
    input: z.object(PrivateBrokerDataViewAnalyticsAddressV1Schema.shape),
});

/** Project only the published address for Home entitlement. The broker binds it to the signed definition. */
export async function readScheduledHostedAnalyticsAdmission(
    view: Pick<DataView, 'accountId' | 'id' | 'hostedSourceCiphertext'>,
    requesterAccountId: string,
    env: NodeJS.ProcessEnv,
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
    const address = parsed.data.input;
    try {
        const admission = await inReadSnapshot(tx => admitHostedAnalyticsReadInTx(
            tx, requesterAccountId, address, { authenticationAuthority: 'account_automation' }, env,
        ));
        return admission.ok ? { ok: true as const, address } : { ok: false as const, code: admission.code };
    } catch {
        return { ok: false as const, code: 'analytics_store_unavailable' };
    }
}
