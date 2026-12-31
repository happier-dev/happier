import type { Tx } from '@/storage/inTx';
import type { DeploymentAuthentication } from './deploymentAdmission';
import { loadDeploymentEnvironmentForReadInTx } from './deploymentEnvironmentService';
import { readHostedAnalyticsInclusionInTx } from './hostedAnalyticsAdmission';

type AnalyticsReadRefusal = Readonly<{
    ok: false;
    status: number;
    code: string;
}>;

/**
 * Resolve the exact Environment and check its owner's hosted analytics eligibility in the same snapshot.
 * `takesOut`: exporting or erasing events that are already stored stays possible after the plan has lapsed.
 */
export async function admitHostedAnalyticsReadInTx(
    tx: Tx,
    actorAccountId: string,
    address: Readonly<{ serverId: string; environmentId: string }>,
    authentication: DeploymentAuthentication,
    env: NodeJS.ProcessEnv,
    takesOut = false,
) {
    const refuse = (status: number, code: string): AnalyticsReadRefusal => ({ ok: false, status, code });
    const loaded = await loadDeploymentEnvironmentForReadInTx(
        tx, actorAccountId, address.serverId, address.environmentId, authentication,
    );
    if (!loaded.ok) return refuse(loaded.error === 'deployment_access_denied' || loaded.error === 'team_authentication_required' ? 403 : 404, loaded.error);
    if (loaded.row.deletedAt !== null) return refuse(404, 'deployment_unavailable');
    if (takesOut) return loaded;
    const inclusion = await readHostedAnalyticsInclusionInTx(tx, loaded.admission.owner, env);
    if (inclusion.ok) return loaded;
    return refuse(inclusion.error === 'hosted_analytics_not_included' ? 403 : 503, inclusion.error);
}
