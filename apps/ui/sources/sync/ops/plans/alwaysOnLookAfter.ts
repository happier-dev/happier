import {
    ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1,
    ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { AlwaysOnAddOnSetResultV1Schema, AlwaysOnServerEnrollmentSetResultV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { resolveManagedServerBilling, type AlwaysOnOffer } from '@happier-dev/plugin-ui/components';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getAccountPlanEntry, refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { openPlanCheckout, supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { isTeamActionApprovalPendingError, runTeamAction, type HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

/**
 * What one "Looked after by" change did. `checkout` means a purchase page opened: the Home looks after the Machine
 * once that purchase lands and the person asks again (only the Home's signed webhook raises capacity).
 * `checkoutUnavailable` means this app cannot sell it here (the phone apps never open an outside purchase page,
 * App Store 3.1.1(a)); `capacityPending` means the added server is bought but the Home has not counted it yet.
 */
export type AlwaysOnLookAfterOutcome =
    | Readonly<{ kind: 'done' }>
    | Readonly<{ kind: 'checkout' }>
    | Readonly<{ kind: 'checkoutUnavailable' }>
    | Readonly<{ kind: 'capacityPending' }>
    | Readonly<{ kind: 'approvalPending' }>
    | Readonly<{ kind: 'refused'; code: string | null }>;

const DONE: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'done' });
const CHECKOUT: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'checkout' });
const APPROVAL_PENDING: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'approvalPending' });
const CHECKOUT_UNAVAILABLE: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'checkoutUnavailable' });
const CAPACITY_PENDING: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'capacityPending' });

function refused(failure: HomeDomainFailure | null): AlwaysOnLookAfterOutcome {
    return { kind: 'refused', code: failure?.code ?? null };
}

/** Whether this Home already looks after the Machine, from the plan's own enrollment list. */
export function isMachineLookedAfterByHome(offer: AlwaysOnOffer, machineId: string): boolean {
    return offer.kind !== 'unavailable' && (offer.enrolledMachines ?? []).some(entry => entry.machineId === machineId);
}

/**
 * The one sequence behind every "Looked after by" control: the person's press is the confirmation, so each Action
 * runs through the shared front door as surface-confirmed. A Home selling Always-On to an Account without it opens
 * that plan's checkout (the purchase owner Plans & Supporter uses); an Account at its managed-server limit buys one more first; then the Machine is enrolled
 * (or left). The plan is re-read after any change, so every surface shows the Home's new counts.
 */
export async function setMachineLookedAfterByHome(params: Readonly<{
    scope: ServerAccountScope;
    offer: AlwaysOnOffer;
    machineId: string;
    enabled: boolean;
}>): Promise<AlwaysOnLookAfterOutcome> {
    const { scope, offer, machineId, enabled } = params;
    if (offer.kind === 'unavailable') return refused(null);
    let addedServer = false;
    try {
        if (enabled && !isMachineLookedAfterByHome(offer, machineId)) {
            const billing = resolveManagedServerBilling({ offer, activeManagedServers: offer.kind === 'hosted' ? offer.activeManagedServers ?? 0 : 0 });
            if (billing.kind === 'requiresAlwaysOn') {
                // The plan's own checkout, through the purchase owner Plans & Supporter uses.
                const definition = offer.kind === 'hosted' && offer.planId !== null
                    ? getAccountPlanEntry().data?.offers?.plans.find(entry => entry.id === offer.planId) : undefined;
                if (!definition) return refused(null);
                const opened = await openPlanCheckout({ plan: definition, interval: 'month', accountId: scope.accountId });
                return opened === 'opened' ? CHECKOUT : opened === 'unavailable' ? CHECKOUT_UNAVAILABLE : refused(null);
            }
            if (billing.kind === 'extraServer' && offer.kind === 'hosted') {
                const added = await runTeamAction({ scope, actionId: ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1, approval: 'surface_confirmed',
                    input: { addOn: 'managedServers', units: offer.managedServerAddOnUnits + 1 },
                    outputSchema: AlwaysOnAddOnSetResultV1Schema });
                if (added.kind === 'failed') return refused(added.failure);
                if (added.value.kind === 'checkout') {
                    // The purchase owner's platform rule: only web and desktop open a hosted checkout.
                    if (!supportsHostedCheckout()) return CHECKOUT_UNAVAILABLE;
                    return await openExternalUrl(added.value.url) ? CHECKOUT : refused(null);
                }
                addedServer = true;
            }
        }
        const set = await runTeamAction({ scope, actionId: ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, approval: 'surface_confirmed',
            input: { machineId, enabled }, outputSchema: AlwaysOnServerEnrollmentSetResultV1Schema });
        if (set.kind === 'succeeded') return DONE;
        // The subscription grew, but the Home raises capacity only once its signed webhook lands: a press, not a limit.
        return addedServer && set.failure.code === 'managed_server_limit' ? CAPACITY_PENDING : refused(set.failure);
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) return APPROVAL_PENDING;
        throw error;
    } finally {
        void refreshAccountPlan();
    }
}
