import * as React from 'react';
import {
    ALWAYS_ON_OFFER_UNAVAILABLE,
    HomeTokenInformation,
    LookedAfterByChoiceRows,
    LookedAfterByField,
    ManagedServerBillingBlock,
    resolveAlwaysOnOffer,
    resolveManagedServerBilling,
    type AlwaysOnOffer,
    type LookedAfterByChoice,
    type LookedAfterByMachine,
} from '@happier-dev/plugin-ui/components';

import {
    PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1, PLUGIN_WEBHOOK_HEARTBEAT_ENROLL_FAILURE_PHASE_V1,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { formatPlanCheckoutActionError } from '@/components/plans/planSurfaceCopy';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { resolveHomeDisplayLabel, resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import type { MachinePowerProvider } from '@/components/settings/machines/managed/machinePowerProvider';
import {
    canBuyAlwaysOnHere,
    isMachineLookedAfterByHome,
    setMachineLookedAfterByHome,
    type AlwaysOnLookAfterOutcome,
} from '@/sync/ops/plans/alwaysOnLookAfter';
import { t, usePreferredLanguage } from '@/text';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';

const selectAccountPlan = (entry: AccountPlanEntry) => entry.data;
const selectHomeHasNoPlans = (entry: AccountPlanEntry) => entry.status === 'unavailable';

/**
 * A Home's Always-On offer, read once from that Home's own plan (the one owner every Always-On surface reads). While
 * the plan is loading or unreadable the offer is unavailable, so no Home name, price or token block is shown for it.
 * A Home that answers it has no plans at all, as a freshly installed one does, runs Always-On itself.
 */
export function useAlwaysOnOffer(serverId: string, options?: Readonly<{ enabled?: boolean; homeName?: string }>): AlwaysOnOffer {
    const enabled = options?.enabled !== false;
    const plan = useAccountPlan(selectAccountPlan, { enabled, serverId });
    const homeHasNoPlans = useAccountPlan(selectHomeHasNoPlans, { enabled, serverId });
    const homeName = options?.homeName ?? readHomeName(serverId);
    usePreferredLanguage(enabled);
    const locale = getAppFormattingLocale();
    return React.useMemo(
        () => {
            if (!enabled) return ALWAYS_ON_OFFER_UNAVAILABLE;
            return homeHasNoPlans ? { kind: 'selfHosted', homeName }
                : resolveAlwaysOnOffer({ plan, homeName, locale });
        },
        [enabled, plan, homeHasNoPlans, homeName, locale],
    );
}

/** The Home's name as the Home chooser says it, for the offer when the Home publishes none. */
export function readHomeName(serverId: string): string {
    return resolveHomeDisplayLabel(getServerProfileById(serverId), serverId);
}

/** The same name inside a sentence: an unnamed Home reads "this Home". */
export function readHomeSentenceName(serverId: string): string {
    return resolveHomeSentenceLabel(getServerProfileById(serverId), serverId);
}

/** This Home's offer when it is the active Home (the plan read is the active Home's); unavailable for any other. */
export function useActiveHomeAlwaysOnOffer(serverId: string | null, options?: Readonly<{ enabled?: boolean; homeName?: string }>): AlwaysOnOffer {
    const isActiveHome = serverId !== null && areServerProfileIdentifiersEquivalent(getActiveServerSnapshot().serverId, serverId);
    const enabled = isActiveHome && options?.enabled !== false;
    const activeOffer = useAlwaysOnOffer(serverId ?? '', { enabled, homeName: options?.homeName });
    return enabled ? activeOffer : ALWAYS_ON_OFFER_UNAVAILABLE;
}

export type AlwaysOnLookAfterMachine = Readonly<{
    id: string;
    name: string;
    online: boolean;
    /** The provider its managed record names; null for a Machine Happier did not create (watch-only). */
    provider?: MachinePowerProvider | null;
}>;

export type AlwaysOnLookAfter = Readonly<{
    /** The caretaker choice (a field in a flow, choice rows on the Machine page); null when this Home offers no Always-On. */
    field: React.ReactElement | null;
    /** Who looks after the Machine now (before any change); null when this Home offers no Always-On. */
    current: Readonly<{ kind: 'home' | 'machine'; name: string }> | null;
    /** How the Home keeps the provider's token, while the Home is the chosen caretaker of a provider's Machine. */
    token: React.ReactElement | null;
    /** What choosing the Home costs (plan or one more server), below the field; null when it costs nothing. */
    billing: React.ReactElement | null;
    /** The last press's typed outcome, or what a purchase this app cannot make needs; null when there is nothing to say. */
    notice: React.ReactElement | null;
    selectedCaretakerMachineId: string | undefined;
    /** The choice differs from what the Home does now, so a press would change it. */
    changed: boolean;
    /** The change needs a purchase this app cannot make here (App Store 3.1.1(a)): no press applies it. */
    waitsForPurchase: boolean;
    /** The press names the charge it makes ("Add server (+$4/mo)"); null when it charges nothing. */
    chargeTitle: (withDeploy: boolean) => string | null;
    /** Applies the choice: true when it holds (or nothing needed doing), false when the press stopped. */
    apply: (scope: ServerAccountScope) => Promise<boolean>;
    /** Back to what the Home does now. */
    reset: () => void;
}>;

/** The Home's own refusals for a check it cannot run (as opposed to no room or no plan). */
const MONITOR_HOME_UNSUPPORTED_CODES: ReadonlySet<string> = new Set([
    'monitor_interval_too_short', 'heartbeat_endpoint_unavailable',
]);

/** What an Always-On change's typed outcome says in place; null when there is nothing to say. */
export function alwaysOnOutcomeLine(outcome: AlwaysOnLookAfterOutcome, home: string): string | null {
    if (outcome.kind === 'done' && outcome.offlineAlertUnsaved) {
        return `${t('machineVitals.alerts.offline.title')}: ${t('machineVitals.alerts.saveFailed')}`;
    }
    if (outcome.kind === 'done' || outcome.kind === 'cancelled') return null;
    if (outcome.kind === 'checkout') return t('alwaysOnLookAfter.checkoutOpened', { home });
    if (outcome.kind === 'planChangePending') return t('alwaysOnLookAfter.addOnChangePending');
    if (outcome.kind === 'approvalPending') return t('alwaysOnLookAfter.approvalPending');
    if (outcome.kind === 'checkoutUnavailable') return t('planSurface.checkoutUnavailable');
    if (outcome.kind === 'capacityPending') return t('alwaysOnLookAfter.capacityUpdating', { home });
    if (outcome.kind === 'needsMachine') return t('alwaysOnLookAfter.monitorNeedsMachine', { home });
    if (outcome.kind === 'runsInBoth') {
        return `${t('alwaysOnLookAfter.monitorRunsInBoth')} ${resolveWorkflowProblemPresentation(outcome.error).message}`;
    }
    if (outcome.kind === 'homeUnsupported' || (outcome.code !== null && MONITOR_HOME_UNSUPPORTED_CODES.has(outcome.code))) {
        return t('alwaysOnLookAfter.monitorHomeUnsupported', { home });
    }
    if (outcome.code === PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1.error) {
        return resolveActionExecutionErrorMessage({
            code: outcome.code, failureCause: { phase: PLUGIN_WEBHOOK_HEARTBEAT_ENROLL_FAILURE_PHASE_V1 },
        }, t('common.requestFailed'), { closedCodesOnly: true });
    }
    if (outcome.code === 'add_on_change_pending') return t('alwaysOnLookAfter.addOnChangePending');
    if (outcome.code === 'monitor_address_not_public') return t('alwaysOnLookAfter.monitorAddressNotPublic', { home });
    if (outcome.code === 'server_monitor_limit') return t('alwaysOnLookAfter.monitorLimit', { home });
    if (outcome.code === 'managed_server_limit') return t('alwaysOnLookAfter.refusedLimit', { home });
    if (outcome.code === 'machine_unavailable') return t('alwaysOnLookAfter.refusedMachine', { home });
    if (outcome.code === 'plan_config_unavailable' || outcome.code === 'always_on_unavailable' || outcome.code === 'provider_unavailable') {
        return t('alwaysOnLookAfter.refusedUnavailable', { home });
    }
    if (outcome.code === 'payment_failed' || outcome.code === 'plan_change_unconfirmed') return formatPlanCheckoutActionError(outcome.code);
    return t('common.requestFailed');
}

/**
 * One Machine's "Looked after by" choice: the field (that Machine, or the Home), what the Home costs when it is
 * chosen, the press title that names that charge, and the sequence that applies it. Deploy's Setup and the Machine
 * page both read it, so the count, the price and the Actions are decided in one place. The field opens on what the
 * Home's plan says it looks after now (`enrolledMachines`), so a Machine already counted is never counted again.
 */
export function useAlwaysOnLookAfter(params: Readonly<{
    serverId: string | null;
    machine: AlwaysOnLookAfterMachine | null;
    /** Optional list of the person's own machines that can look after `machine` (defaults to `[machine]`). */
    caretakerMachines?: readonly LookedAfterByMachine[];
    disabled?: boolean;
    /** The field shows its caretaker at full ink and does not open (a saved draft's Setup under its ask, R4-2). */
    readOnly?: boolean;
    enabled?: boolean;
    testID: string;
    /** `rows` on a page about the Machine (lab f-f5); a field in a flow (Deploy's Setup, f-d1). */
    presentation?: 'field' | 'rows';
}>): AlwaysOnLookAfter {
    const { testID } = params;
    // The plan read is the active Home's; another Home's Machine has no offer here rather than this Home's.
    const offer = useActiveHomeAlwaysOnOffer(params.serverId, { enabled: params.enabled });
    const machine = offer.kind === 'unavailable' ? null : params.machine;
    const machineId = machine?.id ?? null;
    const enrolled = machineId !== null && isMachineLookedAfterByHome(offer, machineId);
    const [choice, setChoice] = React.useState<Readonly<{ machineId: string; home: boolean; caretakerMachineId?: string }> | null>(null);
    const [outcome, setOutcome] = React.useState<Readonly<{ machineId: string; line: string }> | null>(null);
    const byHome = choice && choice.machineId === machineId ? choice.home : enrolled;
    const changed = machineId !== null && byHome !== enrolled;
    const accountMode = useAccountEncryptionMode({ enabled: machineId !== null && byHome });
    const billing = changed && byHome
        ? resolveManagedServerBilling({ offer, activeManagedServers: offer.kind === 'hosted' ? offer.activeManagedServers ?? 0 : 0 })
        : null;
    const home = offer.kind === 'unavailable' ? '' : offer.homeName;
    // Once enrolled, the Home's own answer; before that, what the Machine's provider record allows.
    const provider = machine?.provider ?? null;
    const enrollment = offer.kind === 'unavailable' ? undefined
        : (offer.enrolledMachines ?? []).find(entry => entry.machineId === machineId);
    const canControlPower = offer.kind !== 'unavailable'
        && (enrollment ? enrollment.canControlPower : provider?.canControlPower === true);
    const purchase = billing?.kind === 'requiresAlwaysOn' ? 'plan' : billing?.kind === 'extraServer' ? 'addOn' : null;
    const waitsForPurchase = purchase !== null && !canBuyAlwaysOnHere(offer, purchase);

    const onChange = React.useCallback((next: LookedAfterByChoice) => {
        if (machineId === null) return;
        setOutcome(null);
        setChoice({
            machineId,
            home: next.kind === 'home',
            ...(next.kind === 'machine' ? { caretakerMachineId: next.machineId } : {}),
        });
    }, [machineId]);

    const reset = React.useCallback(() => {
        setOutcome(null);
        setChoice(null);
    }, []);

    const apply = React.useCallback(async (scope: ServerAccountScope) => {
        if (machineId === null || !changed) return true;
        if (waitsForPurchase) return false;
        const result: AlwaysOnLookAfterOutcome = await setMachineLookedAfterByHome({ scope, offer, machineId, enabled: byHome })
            .catch(() => ({ kind: 'refused', code: null }));
        const line = alwaysOnOutcomeLine(result, home);
        setOutcome(line ? { machineId, line } : null);
        return result.kind === 'done';
    }, [machineId, changed, waitsForPurchase, offer, byHome, home]);

    const chargeTitle = React.useCallback((withDeploy: boolean) => {
        if (!billing || billing.kind === 'none' || waitsForPurchase) return null;
        if (billing.kind === 'requiresAlwaysOn') {
            const price = billing.price?.amount;
            if (withDeploy) return price ? t('alwaysOnLookAfter.startAndDeploy', { price }) : t('alwaysOnLookAfter.startAndDeployNoPrice');
            return price ? t('alwaysOnLookAfter.start', { price }) : t('alwaysOnLookAfter.startNoPrice');
        }
        const price = billing.addOnPrice?.amount;
        if (withDeploy) return price ? t('alwaysOnLookAfter.addServerAndDeploy', { price }) : t('alwaysOnLookAfter.addServerAndDeployNoPrice');
        return price ? t('alwaysOnLookAfter.addServer', { price }) : t('alwaysOnLookAfter.addServerNoPrice');
    }, [billing, waitsForPurchase]);

    const selectedCaretakerMachineId = !byHome && choice?.machineId === machineId ? choice?.caretakerMachineId : undefined;
    const machines = React.useMemo<readonly LookedAfterByMachine[]>(
        () => {
            if (params.caretakerMachines && params.caretakerMachines.length > 0) return params.caretakerMachines.filter(
                candidate => candidate.online || candidate.id === machineId || candidate.id === selectedCaretakerMachineId,
            );
            return machine ? [{ id: machine.id, name: machine.name, online: machine.online }] : [];
        },
        [machine, machineId, params.caretakerMachines, selectedCaretakerMachineId],
    );
    const chosenCaretakerMachineId =
        (choice && choice.machineId === machineId && choice.caretakerMachineId
            && machines.some((candidate) => candidate.id === choice.caretakerMachineId)
            ? choice.caretakerMachineId
            : machines[0]?.id ?? machineId);
    const value: LookedAfterByChoice =
        byHome || chosenCaretakerMachineId === null
            ? { kind: 'home' }
            : { kind: 'machine', machineId: chosenCaretakerMachineId };
    const token = offer.kind === 'unavailable' || machine === null || !byHome || !provider ? null : (
        <CorePluginUiPresentationScope>
            <HomeTokenInformation testID={`${testID}.token`} offer={offer} providerName={provider.name} purpose="server"
                machineName={machine.name} canControlPower={canControlPower}
                sessionsEndToEndEncrypted={accountMode === 'e2ee'} />
        </CorePluginUiPresentationScope>
    );
    // A purchase this app cannot make shows no price: the notice says what the Home needs instead.
    const billingBlock = billing && billing.kind !== 'none' && offer.kind === 'hosted' && !waitsForPurchase ? (
        <CorePluginUiPresentationScope>
            <ManagedServerBillingBlock offer={offer} locale={getAppFormattingLocale()} testID={`${testID}.billing`} />
        </CorePluginUiPresentationScope>
    ) : null;
    const field = offer.kind === 'unavailable' || machine === null ? null : params.presentation === 'rows' ? (
        <CorePluginUiPresentationScope>
            <LookedAfterByChoiceRows testID={`${testID}.lookedAfterBy`} offer={offer} machines={machines} canControlPower={canControlPower}
                alreadyLookedAfterByHome={enrolled} value={value} onChange={onChange} disabled={params.disabled === true}
                accessibilityLabel={t('alwaysOnLookAfter.whoLooksAfterIt')}
                homeDetail={token || billingBlock ? <>{token}{billingBlock}</> : null} />
        </CorePluginUiPresentationScope>
    ) : (
        <CorePluginUiPresentationScope>
            <LookedAfterByField testID={`${testID}.lookedAfterBy`} offer={offer} machines={machines} canControlPower={canControlPower}
                alreadyLookedAfterByHome={enrolled} value={value} onChange={onChange} disabled={params.disabled === true}
                readOnly={params.readOnly === true} />
        </CorePluginUiPresentationScope>
    );
    // What a purchase this app cannot make needs, said plainly in place of a press (App Store 3.1.1(a)).
    const line = outcome && outcome.machineId === machineId ? outcome.line
        : waitsForPurchase ? t(purchase === 'plan' ? 'alwaysOnLookAfter.needsAlwaysOn' : 'alwaysOnLookAfter.needsServerRoom', { home })
            : null;
    const notice = line
        ? <SurfaceStateCard testID={`${testID}.lookedAfterBy.notice`} kind="unavailable" size="line" title={line} />
        : null;
    const current = offer.kind === 'unavailable' || machine === null ? null
        : enrolled ? { kind: 'home' as const, name: home } : { kind: 'machine' as const, name: machine.name };
    return { field, current, token: params.presentation === 'rows' ? null : token,
        billing: params.presentation === 'rows' ? null : billingBlock, notice,
        changed, waitsForPurchase, chargeTitle, apply, reset, selectedCaretakerMachineId };
}
