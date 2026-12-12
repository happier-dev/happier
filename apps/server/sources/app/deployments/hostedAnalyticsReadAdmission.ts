import type { Tx } from '@/storage/inTx';
import type { DeploymentAuthentication } from './deploymentAdmission';
import { loadDeploymentEnvironmentForReadInTx } from './deploymentEnvironmentService';
import { readHostedAnalyticsInclusionInTx } from './hostedAnalyticsAdmission';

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
    const inclusion = await readHostedAnalyticsInclusionInTx(tx, loaded.admission.owner, env);
    if (inclusion.ok) return loaded;
    if (inclusion.error === 'hosted_analytics_not_included') return refuse(403, inclusion.error);
    if (inclusion.error === 'hosted_analytics_events_limit') {
        return refuse(429, inclusion.error, { limit: inclusion.limit, current: inclusion.current });
    }
    return refuse(503, inclusion.error);
}
