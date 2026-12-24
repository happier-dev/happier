import {
    admitHostedAnalyticsEventsBatchInTx,
    admitHostedAnalyticsEventsInTx,
    type HostedCapAdmissionResult,
} from '@/app/plans/accountPlanEntitlement';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { Tx } from '@/storage/inTx';
import { readHostedAnalyticsIngestConfiguration } from './hostedAnalyticsConfiguration';

function mapHostedAnalyticsInclusion(inclusion: HostedCapAdmissionResult) {
    if (inclusion.ok) return { ok: true as const };
    if (inclusion.error === 'plan_config_unavailable' || inclusion.error === 'account_not_found' || inclusion.error === 'team_not_found') {
        return { ok: false as const, error: inclusion.error };
    }
    // One event against an empty month is refused only when the plan includes none.
    return { ok: false as const, error: 'hosted_analytics_not_included' as const };
}

export function hostedAnalyticsInclusionOwnerKey(owner: ProjectSourceOwnerV1): string {
    return owner.kind === 'account' ? `account:${owner.accountId}` : `team:${owner.teamId}`;
}

/** Use the owner’s one-event allowance against an empty month for eligibility, without charging usage. */
export async function readHostedAnalyticsInclusionInTx(tx: Tx, owner: ProjectSourceOwnerV1, env: NodeJS.ProcessEnv) {
    return mapHostedAnalyticsInclusion(
        await admitHostedAnalyticsEventsInTx(tx, owner.kind === 'account' ? owner.accountId : owner, 0, 1, env),
    );
}

/** Batched eligibility lookup across distinct Account/Team owners for multi-owner inventory pages. */
export async function readHostedAnalyticsInclusionsInTx(
    tx: Tx,
    owners: readonly ProjectSourceOwnerV1[],
    env: NodeJS.ProcessEnv,
) {
    const uniqueOwners = [...new Map(owners.map((owner) => [hostedAnalyticsInclusionOwnerKey(owner), owner])).values()];
    const admitted = await admitHostedAnalyticsEventsBatchInTx(
        tx,
        uniqueOwners.map((owner) => (owner.kind === 'account' ? owner.accountId : owner)),
        0,
        1,
        env,
    );
    const inclusions = new Map<string, ReturnType<typeof mapHostedAnalyticsInclusion>>();
    for (const owner of uniqueOwners) {
        const key = hostedAnalyticsInclusionOwnerKey(owner);
        const result = admitted.get(key);
        if (result) inclusions.set(key, mapHostedAnalyticsInclusion(result));
    }
    return inclusions;
}

export async function admitHostedAnalyticsActivationInTx(tx: Tx, owner: ProjectSourceOwnerV1, env: NodeJS.ProcessEnv) {
    const inclusion = await readHostedAnalyticsInclusionInTx(tx, owner, env);
    if (!inclusion.ok) return { ok: false as const, error: inclusion.error };
    return readHostedAnalyticsIngestConfiguration(env).configured
        ? inclusion : { ok: false as const, error: 'hosted_analytics_not_configured' as const };
}
