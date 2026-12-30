import {
    ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1,
    ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1,
    BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
    BILLING_PLAN_CHANGE_ACTION_ID_V1,
    HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
    buildHealthCheckMonitorPlacementInputV1,
    type HealthCheckMonitorPlacementInputV1,
    type HomeMonitorPlacementSetInputV1,
    HomeMonitorPlacementSetResultV1Schema,
} from '@happier-dev/protocol/automations/automationApiV3';
import type { HealthCheckSubjectV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import type { HealthCheckDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { AlwaysOnAddOnSetResultV1Schema, AlwaysOnServerEnrollmentSetResultV1Schema, BillingCheckoutOpenResultV1Schema, billingPlanChangeSourceV1, resolveAccountPlanStandingV1, type AlwaysOnAddOnV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { resolveCloudCheckUsage, resolveManagedServerBilling, type AlwaysOnOffer } from '@happier-dev/plugin-ui/components';

import { showPlanUpgradeSheet } from '@/components/plans/offer/PlanUpgradeSheet';
import { billedByLabel, buildPlanLadder, HOSTED_CHECKOUT_SELLER, planCheckoutReviewFailure } from '@/components/plans/planSurfaceCopy';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { listWorkflowTriggerSets, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getAccountPlanEntry, refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { canPurchasePlanHere, readNativePlanPrice, supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { readNativePurchaseStore } from '@/sync/engine/purchases/syncPurchases';
import { fetchAccountPlanSwitchEstimate } from '@/sync/api/account/apiAccountPlan';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { isTeamActionApprovalPendingError, runTeamAction, type HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { HAPPIER_CLOUD_TERMS_VERSION, type HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { tLoose } from '@/text';

/**
 * What one Always-On change ("Looked after by", or where a check runs) did. `checkout` means there is a checkout
 * or store redemption to finish. `checkoutUnavailable` means this app cannot sell it here.
 * `capacityPending` means the purchase completed and the Home still needs to count the capacity.
 * `needsMachine` means no computer is left here to take a check back from the Home;
 * `homeUnsupported` means the check is not one the Home can run; `runsInBoth` means a move added the check at its new
 * place and could not take it out of the old one: the same move again finishes it.
 */
export type AlwaysOnLookAfterOutcome =
    | Readonly<{ kind: 'done'; offlineAlertUnsaved?: true }>
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'checkout' }>
    | Readonly<{ kind: 'checkoutUnavailable' }>
    | Readonly<{ kind: 'planChangePending' }>
    | Readonly<{ kind: 'capacityPending' }>
    | Readonly<{ kind: 'approvalPending' }>
    | Readonly<{ kind: 'needsMachine' }>
    | Readonly<{ kind: 'homeUnsupported' }>
    | Readonly<{ kind: 'runsInBoth'; error: unknown }>
    | Readonly<{ kind: 'refused'; code: string | null }>;

const DONE: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'done' });
const CHECKOUT: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'checkout' });
const APPROVAL_PENDING: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'approvalPending' });
const CHECKOUT_UNAVAILABLE: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'checkoutUnavailable' });
const CAPACITY_PENDING: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'capacityPending' });
const HOME_UNSUPPORTED: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'homeUnsupported' });

function refused(failure: Pick<HomeDomainFailure<string>, 'code'> | null): AlwaysOnLookAfterOutcome {
    return { kind: 'refused', code: failure?.code ?? null };
}

/** Whether this Home already looks after the Machine, from the plan's own enrollment list. */
export function isMachineLookedAfterByHome(offer: AlwaysOnOffer, machineId: string): boolean {
    return offer.kind !== 'unavailable' && (offer.enrolledMachines ?? []).some(entry => entry.machineId === machineId);
}

export function resolveNewHomeCheckBilling(offer: AlwaysOnOffer, subject?: HealthCheckSubjectV1): 'none' | 'plan' | 'addOn' {
    if (offer.kind !== 'hosted') return 'none';
    if (offer.status === 'available' && offer.serverMonitorCapacity === 0) return 'plan';
    if (subject?.kind === 'machineService' && isMachineLookedAfterByHome(offer, subject.machineId)) return 'none';
    if (!resolveCloudCheckUsage(offer)?.full) return 'none';
    return offer.status === 'available' ? 'plan' : 'addOn';
}

function alwaysOnPlanDefinition(offer: AlwaysOnOffer) {
    return offer.kind === 'hosted' && offer.planId !== null
        ? getAccountPlanEntry().data?.offers?.plans.find(entry => entry.id === offer.planId) : undefined;
}

/**
 * Whether the purchase an Always-On change needs can be made in this app, by the purchase owner's rule: the plan where
 * its checkout opens (the store on a phone when the Home lists one), an add-on only where a hosted checkout opens. The
 * surfaces show a priced press only where this holds (App Store 3.1.1(a)).
 */
export function canBuyAlwaysOnHere(offer: AlwaysOnOffer, purchase: 'plan' | 'addOn'): boolean {
    if (purchase === 'addOn') return supportsHostedCheckout();
    const definition = alwaysOnPlanDefinition(offer);
    return definition !== undefined && canPurchasePlanHere(definition, 'month');
}

/** Open hosted checkout or bring a billed switch or store purchase into Plan review. */
async function openAlwaysOnPlanCheckout(scope: ServerAccountScope, offer: AlwaysOnOffer): Promise<AlwaysOnLookAfterOutcome> {
    const active = captureActiveServerAccountScopeLifetime();
    if (!active || !areServerAccountScopesEqual(active.scope, scope)) return refused({ code: 'action_account_scope_changed' });
    const definition = alwaysOnPlanDefinition(offer);
    if (!definition) return refused(null);
    const execute = scopedHomeActionExecutor(scope);
    const context = { surface: 'ui' } as const;
    const hosted = supportsHostedCheckout();
    const checkoutInput = { offerId: definition.id, interval: 'month' } as const;
    if (hosted) {
        const checkout = await execute.confirmed(BILLING_CHECKOUT_OPEN_ACTION_ID_V1, checkoutInput, context);
        if (checkout.ok) return CHECKOUT;
        if (checkout.errorCode === 'checkout_unavailable') return CHECKOUT_UNAVAILABLE;
        if (checkout.errorCode !== 'polar_subscription_active') return refused({ code: checkout.errorCode });
    } else if (!canPurchasePlanHere(definition, 'month')) {
        return CHECKOUT_UNAVAILABLE;
    }

    if (!active.isCurrent()) return refused({ code: 'action_account_scope_changed' });
    const data = getAccountPlanEntry().data;
    if (!data?.offers) return refused(null);
    const standing = resolveAccountPlanStandingV1(data.plan);
    const currentPlan = standing.state === 'current' ? standing.plan : null;
    const payer = hosted ? data.personalSubscriptions?.find(plan => plan.source === 'polar')
        ?? (currentPlan?.source === 'polar' ? currentPlan : null) : null;
    const reviewedSource = payer ? billingPlanChangeSourceV1({ ...payer, planId: payer.id }) : undefined;
    const ladder = buildPlanLadder({
        baseLimits: data.offers.baseLimits, plans: data.offers.plans,
        currentPlanId: (hosted ? payer?.id : currentPlan?.id) ?? null, canChangeSubscription: hosted,
    });
    const target = ladder.find(column => column.id === definition.id);
    if (!target?.price) return refused(null);

    let modalId: string | undefined;
    let retirement: ReturnType<typeof active.onRetire> | undefined;
    try {
        return await new Promise<AlwaysOnLookAfterOutcome>(resolve => {
            const cancel = () => resolve({ kind: 'cancelled' });
            modalId = showPlanUpgradeSheet({
                intent: hosted ? 'change' : 'purchase',
                current: ladder.find(column => column.current) ?? null,
                target: { ...target, yearlyPrice: null },
                interval: 'month',
                billedInterval: payer?.interval ?? 'month',
                ending: payer?.renews === false,
                billedBy: hosted ? HOSTED_CHECKOUT_SELLER : billedByLabel(readNativePurchaseStore() === 'play_store' ? 'play' : 'app_store'),
                ...(reviewedSource ? {
                    reviewedChange: { scope: active, subscriptionId: reviewedSource.subscriptionId },
                } : {}),
                ...(hosted ? {
                    requireSwitchEstimate: true,
                    estimateScope: active,
                    loadSwitchEstimate: (period, signal) => fetchAccountPlanSwitchEstimate(definition.id, period, signal),
                } : {
                    loadStorePrice: (period, signal) => readNativePlanPrice(definition.id, period, active, signal),
                }),
                onConfirm: async (_period, expectedStorePrice, renewalShown) => {
                    if (!active.isCurrent()) return 'unavailable';
                    if (hosted && !reviewedSource) {
                        cancel();
                        return 'plan_changed';
                    }
                    const result = hosted
                        ? await execute.confirmed(BILLING_PLAN_CHANGE_ACTION_ID_V1, {
                            offerId: definition.id, ...(renewalShown ? { renewalShown } : {}), reviewedSource,
                            ...(payer?.id === definition.id && payer.interval === 'year' ? { intervalChange: 'reviewed' } : {}),
                        }, context)
                        : await execute.confirmed(BILLING_CHECKOUT_OPEN_ACTION_ID_V1, { ...checkoutInput, expectedStorePrice }, context);
                    if (!result.ok) {
                        if (result.errorCode === 'plan_ending' || result.errorCode === 'plan_changed') cancel();
                        return planCheckoutReviewFailure(result.errorCode, result.details);
                    }
                    if (hosted) {
                        resolve({ kind: 'planChangePending' });
                    } else {
                        const opened = BillingCheckoutOpenResultV1Schema.parse(result.result);
                        resolve(opened.storePurchaseCompleted ? CAPACITY_PENDING : CHECKOUT);
                    }
                    return hosted ? 'changed' : 'opened';
                },
            }, { onDismissRequest: cancel, onHostUnmount: cancel });
            retirement = active.onRetire(() => {
                resolve(refused({ code: 'action_account_scope_changed' }));
                if (modalId) Modal.hide(modalId);
            });
        });
    } finally {
        retirement?.dispose();
    }
}

/**
 * The one purchase step for every Always-On add-on (a managed server, a cloud-check pack). The Home records the
 * person's first Always-On Terms opt-in inside this Action, before it buys anything: it refuses with
 * `terms_acceptance_required` until then, the person confirms, and the same Action runs again carrying that
 * confirmation. Declining buys nothing.
 */
async function addAlwaysOnUnit(scope: ServerAccountScope, addOn: AlwaysOnAddOnV1,
    units: number): Promise<AlwaysOnLookAfterOutcome> {
    const setUnits = (termsAcceptance?: HostedTermsAcceptance) => runTeamAction({ scope, actionId: ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1,
        approval: 'surface_confirmed', input: { addOn, units, ...(termsAcceptance ? { termsAcceptance } : {}) },
        outputSchema: AlwaysOnAddOnSetResultV1Schema });
    let added = await setUnits();
    if (added.kind === 'failed' && added.failure.code === 'terms_acceptance_required') {
        if (!await requestHostedTermsAcceptance(undefined,
            tLoose('settingsAccount.nativePassword.cloudAlwaysOnTermsConsent'))) return { kind: 'cancelled' };
        added = await setUnits({ version: HAPPIER_CLOUD_TERMS_VERSION });
    }
    if (added.kind === 'failed') return refused(added.failure);
    if (added.value.kind === 'updated') return DONE;
    if (!supportsHostedCheckout()) return CHECKOUT_UNAVAILABLE;
    return await openExternalUrl(added.value.url) ? CHECKOUT : refused(null);
}

/** The confirmed purchase step for one additional monthly cloud-check pack. */
export async function buyServerMonitorPack(params: Readonly<{
    scope: ServerAccountScope;
    offer: AlwaysOnOffer;
}>): Promise<AlwaysOnLookAfterOutcome> {
    const { scope, offer } = params;
    if (offer.kind !== 'hosted' || offer.status !== 'active' || !offer.checkPack) return refused(null);
    try {
        return await addAlwaysOnUnit(scope, 'serverMonitors', offer.serverMonitorAddOnUnits + 1);
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) return APPROVAL_PENDING;
        throw error;
    } finally {
        void refreshAccountPlan({ serverId: scope.serverId });
    }
}

/**
 * The one sequence behind every "Looked after by" control: the person's press is the confirmation, so each Action
 * runs through the shared front door as surface-confirmed. A Home selling Always-On to an Account without it opens
 * that plan's checkout (the purchase owner Plans & Supporter uses); an Account at its managed-server limit buys one more first; then the Machine is enrolled
 * (or left), and its offline alert turned on (or off) with it. The plan is re-read after any change, so every surface shows the Home's new counts.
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
            if (billing.kind === 'requiresAlwaysOn') return await openAlwaysOnPlanCheckout(scope, offer);
            if (billing.kind === 'extraServer' && offer.kind === 'hosted') {
                const added = await addAlwaysOnUnit(scope, 'managedServers', offer.managedServerAddOnUnits + 1);
                if (added.kind !== 'done') return added;
                addedServer = true;
            }
        }
        let set = await runTeamAction({ scope, actionId: ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, approval: 'surface_confirmed',
            input: { machineId, enabled }, outputSchema: AlwaysOnServerEnrollmentSetResultV1Schema });
        if (enabled && set.kind === 'failed' && set.failure.code === 'terms_acceptance_required') {
            const accepted = await requestHostedTermsAcceptance(undefined,
                tLoose('settingsAccount.nativePassword.cloudAlwaysOnTermsConsent'));
            if (!accepted) return { kind: 'cancelled' };
            set = await runTeamAction({ scope, actionId: ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, approval: 'surface_confirmed',
                input: { machineId, enabled, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } },
                outputSchema: AlwaysOnServerEnrollmentSetResultV1Schema });
        }
        if (set.kind === 'succeeded') {
            // Looking after a server includes its existing offline alert: the one check and notice the Machine page also switches.
            const alert = await scopedHomeActionExecutor(scope).confirmed('settings.set',
                { anchor: 'notifications.machineOffline', key: machineId, value: enabled }, { surface: 'ui' });
            // The enrollment holds either way; an unsaved alert is said beside it and its own switch retries it.
            return alert.ok ? DONE : { kind: 'done', offlineAlertUnsaved: true };
        }
        // Older Homes may still wait for the webhook before making confirmed capacity available.
        return addedServer && set.failure.code === 'managed_server_limit' ? CAPACITY_PENDING : refused(set.failure);
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) return APPROVAL_PENDING;
        throw error;
    } finally {
        void refreshAccountPlan();
    }
}

/** A check the Home does not run yet. `create` saves what its failure starts, once the Home has room for one more. */
export type NewHomeHealthCheck = Readonly<Pick<HealthCheckMonitorPlacementInputV1, 'sourceSelectorId' | 'previousStatus' | 'startsNothing' | 'subject' | 'movedFrom'> & {
    placement: 'new';
    automationId: string;
    triggerId: string;
    check: HealthCheckDefinitionV1;
    create?: () => Promise<unknown>;
}>;

/** The Home's own check with other settings; it keeps its place and what its failure starts. */
export type EditedHomeHealthCheck = Readonly<{
    placement: 'edited';
    automationId: string;
    triggerId: string;
    expectedRevision: number;
    check: HealthCheckDefinitionV1;
}>;

/** A saved check on a cloud computer needs the permission to start it again: saving another check ends it. */
export async function keepCloudComputerStart(automationId: string, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const [set] = await listWorkflowTriggerSets({ automationId }, { accountLifetime });
    if (!set?.enabled || set.project?.sessionPlacement?.kind !== 'preset') return;
    await updateWorkflowTrigger({ automationId, expectedRevision: set.revision, patch: { enabled: true, project: set.project } }, { accountLifetime });
}

export function writeHomeMonitorPlacement(scope: ServerAccountScope, input: HomeMonitorPlacementSetInputV1) {
    return runTeamAction({ scope, actionId: HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1, approval: 'surface_confirmed',
        input, outputSchema: HomeMonitorPlacementSetResultV1Schema });
}

/**
 * Put one check on the Home, or save the Home's own check with other settings. A Home that sells Always-On to an Account
 * without it opens that plan's checkout first. The Home decides everything else (limits, intervals) and says so with a
 * typed refusal.
 */
export async function setHealthCheckMonitorPlacement(params: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    offer: AlwaysOnOffer;
    seed: NewHomeHealthCheck | EditedHomeHealthCheck;
}>): Promise<AlwaysOnLookAfterOutcome> {
    const { lifetime, offer, seed } = params;
    const { scope } = lifetime;
    if (offer.kind === 'unavailable') return refused(null);
    const { automationId, triggerId, check } = seed;
    const input = buildHealthCheckMonitorPlacementInputV1({ automationId, triggerId, check,
        ...(seed.placement === 'edited' ? { expectedRevision: seed.expectedRevision, preserveEnabled: true } : { expectedRevision: null,
            ...(seed.sourceSelectorId !== undefined && { sourceSelectorId: seed.sourceSelectorId }),
            ...(seed.movedFrom && { movedFrom: seed.movedFrom }),
            ...(seed.previousStatus && { previousStatus: seed.previousStatus }),
            ...(seed.startsNothing && { startsNothing: seed.startsNothing }),
            ...(seed.subject && { subject: seed.subject }) }) });
    if (!input) return HOME_UNSUPPORTED;
    const billing = seed.placement === 'new' ? resolveNewHomeCheckBilling(offer, seed.subject) : 'none';
    if (billing === 'plan') return await openAlwaysOnPlanCheckout(scope, offer);
    try {
        if (billing === 'addOn') {
            const added = await buyServerMonitorPack({ scope, offer });
            if (added.kind !== 'done') return added;
        }
        if (seed.placement === 'new') await seed.create?.();
        const placed = await writeHomeMonitorPlacement(scope, input);
        if (placed.kind !== 'succeeded') return refused(placed.failure);
        if (seed.placement === 'edited') await keepCloudComputerStart(seed.automationId, lifetime);
        return DONE;
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) return APPROVAL_PENDING;
        throw error;
    } finally {
        void refreshAccountPlan({ serverId: scope.serverId });
    }
}
