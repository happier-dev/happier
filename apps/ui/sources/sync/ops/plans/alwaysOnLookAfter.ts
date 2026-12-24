import {
    ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1,
    ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1,
    BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
    BILLING_PLAN_CHANGE_ACTION_ID_V1,
    HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
    buildHealthCheckMonitorPlacementInputV1,
    HomeMonitorPlacementSetResultV1Schema,
} from '@happier-dev/protocol/automations/automationApiV3';
import type { HealthCheckDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { AlwaysOnAddOnSetResultV1Schema, AlwaysOnServerEnrollmentSetResultV1Schema, type AlwaysOnAddOnV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { resolveCloudCheckUsage, resolveManagedServerBilling, type AlwaysOnOffer } from '@happier-dev/plugin-ui/components';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { listWorkflowTriggerSets, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { HealthCheckMonitorPlacementEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { getAccountPlanEntry, refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { canPurchasePlanHere, supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { isTeamActionApprovalPendingError, runTeamAction, type HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { HAPPIER_CLOUD_TERMS_VERSION, type HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { getPreferredLanguage, t, tLoose } from '@/text';

/**
 * What one Always-On change ("Looked after by", or where a check runs) did. `checkout` means a purchase page opened:
 * the Home takes it on once that purchase lands and the person asks again (only the Home's signed webhook raises
 * capacity). `checkoutUnavailable` means this app cannot sell it here (the phone apps never open an outside purchase
 * page, App Store 3.1.1(a)); `capacityPending` means the added server is bought but the Home has not counted it yet.
 * `needsMachine` means a check that opened on the Home has no Machine trigger here to go back to;
 * `homeUnsupported` means the check is not one the Home can run.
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
    | Readonly<{ kind: 'refused'; code: string | null }>;

const DONE: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'done' });
const CHECKOUT: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'checkout' });
const APPROVAL_PENDING: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'approvalPending' });
const CHECKOUT_UNAVAILABLE: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'checkoutUnavailable' });
const CAPACITY_PENDING: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'capacityPending' });
const NEEDS_MACHINE: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'needsMachine' });
const HOME_UNSUPPORTED: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'homeUnsupported' });

function refused(failure: Pick<HomeDomainFailure<string>, 'code'> | null): AlwaysOnLookAfterOutcome {
    return { kind: 'refused', code: failure?.code ?? null };
}

/** Whether this Home already looks after the Machine, from the plan's own enrollment list. */
export function isMachineLookedAfterByHome(offer: AlwaysOnOffer, machineId: string): boolean {
    return offer.kind !== 'unavailable' && (offer.enrolledMachines ?? []).some(entry => entry.machineId === machineId);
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

/** Open checkout or ask separately to change an existing subscription in place. */
async function openAlwaysOnPlanCheckout(scope: ServerAccountScope, offer: AlwaysOnOffer): Promise<AlwaysOnLookAfterOutcome> {
    const active = captureActiveServerAccountScopeLifetime();
    if (!active || !areServerAccountScopesEqual(active.scope, scope)) return refused({ code: 'action_account_scope_changed' });
    const definition = alwaysOnPlanDefinition(offer);
    if (!definition) return refused(null);
    const execute = scopedHomeActionExecutor(scope);
    const context = { surface: 'ui' } as const;
    const checkout = await execute.confirmed(BILLING_CHECKOUT_OPEN_ACTION_ID_V1, { offerId: definition.id, interval: 'month' }, context);
    if (checkout.ok) return CHECKOUT;
    if (checkout.errorCode === 'checkout_unavailable') return CHECKOUT_UNAVAILABLE;
    if (checkout.errorCode !== 'polar_subscription_active' || !supportsHostedCheckout()) return refused({ code: checkout.errorCode });

    const price = definition.prices.find(candidate => candidate.interval === 'month');
    if (!price || !active.isCurrent()) return refused({ code: checkout.errorCode });
    const amount = formatMinorAmount(price.amountMinor, price.currency, getPreferredLanguage(), { exact: true });
    const confirmed = await Modal.confirm(t('planSurface.upgradeToPlan', { plan: definition.name }),
        `${t('alwaysOnLookAfter.planSwitchCharge')} ${t('planSurface.thenEveryMonth', { price: amount })}`);
    if (!confirmed) return { kind: 'cancelled' };
    if (!active.isCurrent()) return refused({ code: 'action_account_scope_changed' });

    const change = await execute.confirmed(BILLING_PLAN_CHANGE_ACTION_ID_V1, { offerId: definition.id }, context);
    return change.ok ? { kind: 'planChangePending' } : refused({ code: change.errorCode });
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
            tLoose('settingsAccount.nativePassword.cloudAlwaysOnTermsConsent'))) return refused(added.failure);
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
        void refreshAccountPlan();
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
            if (!accepted) return refused(set.failure);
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
        // The subscription grew, but the Home raises capacity only once its signed webhook lands: a press, not a limit.
        return addedServer && set.failure.code === 'managed_server_limit' ? CAPACITY_PENDING : refused(set.failure);
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) return APPROVAL_PENDING;
        throw error;
    } finally {
        void refreshAccountPlan();
    }
}

/** A check that starts on the Home: `create` saves what its failure starts, once the Home has room for one more. */
export type NewHomeHealthCheck = Readonly<{
    placement: 'new';
    automationId: string;
    triggerId: string;
    check: HealthCheckDefinitionV1;
    create: () => Promise<unknown>;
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
async function keepCloudComputerStart(automationId: string, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const [set] = await listWorkflowTriggerSets({ automationId }, { accountLifetime });
    if (!set?.enabled || set.project?.sessionPlacement?.kind !== 'preset') return;
    await updateWorkflowTrigger({ automationId, expectedRevision: set.revision, patch: { enabled: true, project: set.project } }, { accountLifetime });
}

/**
 * Where one check runs ("Check from"): a Machine, or Always-On on the Home. A Home that sells Always-On to an
 * Account without it opens that plan's checkout first. Otherwise the placement Action moves the check: to the Home
 * from its saved Machine check, back to its retained Machine trigger, when one exists. The Home
 * decides everything else (limits, observation-only Automations, intervals) and says so with a typed refusal.
 */
export async function setHealthCheckMonitorPlacement(params: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    offer: AlwaysOnOffer;
    seed: HealthCheckMonitorPlacementEditSeed | NewHomeHealthCheck | EditedHomeHealthCheck;
    placement: 'home' | 'machine';
}>): Promise<AlwaysOnLookAfterOutcome> {
    const { lifetime, offer, seed, placement } = params;
    const { scope } = lifetime;
    if (offer.kind === 'unavailable') return refused(null);
    if (seed.placement === placement) return DONE;
    const target = { automationId: seed.automationId, triggerId: seed.triggerId };
    let input: ReturnType<typeof buildHealthCheckMonitorPlacementInputV1>;
    if (seed.placement !== 'home') {
        if (offer.kind === 'hosted' && offer.status === 'available') return await openAlwaysOnPlanCheckout(scope, offer);
        input = buildHealthCheckMonitorPlacementInputV1({ ...target, placement: 'home', check: seed.check,
            expectedRevision: seed.placement === 'new' ? null : seed.expectedRevision });
        if (!input) return HOME_UNSUPPORTED;
    } else {
        if (!seed.machineTrigger) return NEEDS_MACHINE;
        input = buildHealthCheckMonitorPlacementInputV1({ ...target, placement: 'machine', trigger: seed.machineTrigger,
            expectedRevision: seed.expectedRevision });
        if (!input) return refused(null);
    }
    try {
        // Every cloud check in use: one more pack first, as the press named it.
        if (input.placement === 'server' && seed.placement !== 'edited' && resolveCloudCheckUsage(offer)?.full) {
            const added = await buyServerMonitorPack({ scope, offer });
            if (added.kind !== 'done') return added;
        }
        if (seed.placement === 'new') await seed.create();
        const placed = await runTeamAction({ scope, actionId: HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1, approval: 'surface_confirmed',
            input, outputSchema: HomeMonitorPlacementSetResultV1Schema });
        if (placed.kind !== 'succeeded') return refused(placed.failure);
        if (seed.placement !== 'new') await keepCloudComputerStart(seed.automationId, lifetime);
        return DONE;
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) return APPROVAL_PENDING;
        throw error;
    } finally {
        void refreshAccountPlan();
    }
}
