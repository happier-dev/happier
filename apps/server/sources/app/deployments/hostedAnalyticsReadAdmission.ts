import { admitHostedAnalyticsEventsInTx } from '@/app/plans/accountPlanEntitlement';
import type { Tx } from '@/storage/inTx';
import type { DeploymentAuthentication } from './deploymentAdmission';
import { loadDeploymentEnvironmentForReadInTx } from './deploymentEnvironmentService';

type AnalyticsReadRefusal = Readonly<{
    ok: false;
    status: number;
    code: string;
    detail?: Readonly<Record<string, unknown>>;
}>;

/** Resolve the exact Environment and check its owner's hosted analytics eligibility in the same snapshot. */
export async function admitHostedAnalyticsReadInTx(
    tx: Tx,
    actorAccountId: string,
    address: Readonly<{ serverId: string; environmentId: string }>,
    authentication: DeploymentAuthentication,
    env: NodeJS.ProcessEnv,
) {
    const refuse = (status: number, code: string, detail?: AnalyticsReadRefusal['detail']): AnalyticsReadRefusal =>
        ({ ok: false, status, code, detail });
    const loaded = await loadDeploymentEnvironmentForReadInTx(
        tx, actorAccountId, address.serverId, address.environmentId, authentication,
    );
    if (!loaded.ok) return refuse(loaded.error === 'deployment_access_denied' ? 403 : 404, loaded.error);
    if (loaded.row.deletedAt !== null) return refuse(404, 'deployment_unavailable');
    // Test the Account or Team pool for one event against an empty month.
    const { owner } = loaded.admission;
    const included = await admitHostedAnalyticsEventsInTx(
        tx, owner.kind === 'account' ? owner.accountId : owner, 0, 1, env, new Date(),
    );
    if (included.ok) return loaded;
    if (included.error === 'hosted_analytics_events_limit' && included.limit === 0) {
        return refuse(403, 'hosted_analytics_not_included');
    }
    return refuse(included.error === 'hosted_analytics_events_limit' ? 429 : 503, included.error,
        { limit: included.limit, current: included.current });
}
