import { admitHostedAnalyticsEventsInTx } from '@/app/plans/accountPlanEntitlement';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { Tx } from '@/storage/inTx';
import { readHostedAnalyticsIngestConfiguration } from './hostedAnalyticsConfiguration';

/** Use the owner’s one-event allowance against an empty month for eligibility, without charging usage. */
export async function readHostedAnalyticsInclusionInTx(tx: Tx, owner: ProjectSourceOwnerV1, env: NodeJS.ProcessEnv) {
    const inclusion = await admitHostedAnalyticsEventsInTx(tx, owner.kind === 'account' ? owner.accountId : owner, 0, 1, env);
    if (inclusion.ok) return { ok: true as const };
    if (inclusion.error === 'hosted_analytics_events_limit' && inclusion.limit === 0) {
        return { ok: false as const, error: 'hosted_analytics_not_included' as const };
    }
    return inclusion;
}

export async function admitHostedAnalyticsActivationInTx(tx: Tx, owner: ProjectSourceOwnerV1, env: NodeJS.ProcessEnv) {
    const inclusion = await readHostedAnalyticsInclusionInTx(tx, owner, env);
    if (!inclusion.ok) return { ok: false as const, error: inclusion.error };
    return readHostedAnalyticsIngestConfiguration(env).configured
        ? inclusion : { ok: false as const, error: 'hosted_analytics_not_configured' as const };
}
