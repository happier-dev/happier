import { BACKUP_VAULT_CHECKOUT_RETURN_PARAM, CUSTOMER_REFERRAL_LINK_PARAM } from '@happier-dev/protocol/plans/accountPlanV1';

import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { Redirect, useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { PlanSupporterScreen } from '@/components/settings/plans/PlanSupporterScreen';
import { usePlanSurfaceVisibility } from '@/components/settings/plans/usePlanSurfaceVisibility';

export function WorkspaceRouteBody() {
    const { offer, supporterCode, github, [BACKUP_VAULT_CHECKOUT_RETURN_PARAM]: vaultCheckoutId,
        [CUSTOMER_REFERRAL_LINK_PARAM]: friendReferral } = useLocalSearchParams<{
        offer?: string;
        supporterCode?: string;
        github?: string;
        [CUSTOMER_REFERRAL_LINK_PARAM]?: string;
        [BACKUP_VAULT_CHECKOUT_RETURN_PARAM]?: string;
    }>();
    const visibility = usePlanSurfaceVisibility();
    if (!visibility.visible) return visibility.resolved ? <Redirect href={SETTINGS_ROUTES.general} /> : null;
    return (
        <PlanSupporterScreen
            plans={visibility.plans}
            supporter={visibility.supporter}
            showSupporterOffer={visibility.supporter && offer === 'supporter'}
            prefilledSupporterCode={visibility.supporter && typeof supporterCode === 'string' ? supporterCode : null}
            githubCompletion={visibility.supporter && typeof github === 'string' ? github : undefined}
            vaultCheckoutId={vaultCheckoutId}
            friendReferral={typeof friendReferral === 'string' ? friendReferral : undefined}
        />
    );
}

export default function RouteEntry() {
    return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
