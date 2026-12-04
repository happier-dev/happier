import * as React from 'react';
import {
    ALWAYS_ON_OFFER_UNAVAILABLE,
    LookedAfterByField,
    ManagedServerBillingBlock,
    resolveAlwaysOnOffer,
    resolveManagedServerBilling,
    type AlwaysOnOffer,
    type LookedAfterByChoice,
} from '@happier-dev/plugin-ui/components';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    isMachineLookedAfterByHome,
    setMachineLookedAfterByHome,
    type AlwaysOnLookAfterOutcome,
} from '@/sync/ops/plans/alwaysOnLookAfter';
import { getPreferredLanguage, t } from '@/text';

const selectAccountPlan = (entry: AccountPlanEntry) => entry.data;

/** The Home's Always-On offer, read once from its plan (the one owner every Always-On surface reads). */
export function useAlwaysOnOffer(homeName: string): AlwaysOnOffer {
    const plan = useAccountPlan(selectAccountPlan);
    return React.useMemo(() => resolveAlwaysOnOffer({ plan, homeName, locale: getPreferredLanguage() }), [plan, homeName]);
}

/** The Home's name as the Home chooser says it, for the offer when the Home publishes none. */
export function readHomeName(serverId: string): string {
    return resolveHomeDisplayLabel(getServerProfileById(serverId), serverId);
}

/** This Home's offer when it is the active Home (the plan read is the active Home's); unavailable for any other. */
export function useActiveHomeAlwaysOnOffer(serverId: string | null): AlwaysOnOffer {
    const activeOffer = useAlwaysOnOffer(serverId ? readHomeName(serverId) : '');
    return serverId !== null && areServerProfileIdentifiersEquivalent(getActiveServerSnapshot().serverId, serverId)
        ? activeOffer : ALWAYS_ON_OFFER_UNAVAILABLE;
}

export type AlwaysOnLookAfterMachine = Readonly<{ id: string; name: string; online: boolean }>;

export type AlwaysOnLookAfter = Readonly<{
    /** The "Looked after by" field; null when this Home offers no Always-On. */
    field: React.ReactElement | null;
    /** What choosing the Home costs (plan or one more server), below the field; null when it costs nothing. */
    billing: React.ReactElement | null;
    /** The last press's typed outcome, said in place; null when there is nothing to say. */
    notice: React.ReactElement | null;
    /** The choice differs from what the Home does now, so a press would change it. */
    changed: boolean;
    /** The press names the charge it makes ("Add server (+$4/mo)"); null when it charges nothing. */
    chargeTitle: (withDeploy: boolean) => string | null;
    /** Applies the choice: true when it holds (or nothing needed doing), false when the press stopped. */
    apply: (scope: ServerAccountScope) => Promise<boolean>;
}>;

/** The Home's own refusals for a check it cannot run (as opposed to no room or no plan). */
const MONITOR_HOME_UNSUPPORTED_CODES: ReadonlySet<string> = new Set([
    'observation_monitor_requires_machine', 'machine_monitor_requires_separate_source', 'monitor_interval_too_short',
    'heartbeat_endpoint_unavailable', 'bundled_monitor_unavailable',
]);

/** What an Always-On change's typed outcome says in place; null when there is nothing to say. */
export function alwaysOnOutcomeLine(outcome: AlwaysOnLookAfterOutcome, home: string): string | null {
    if (outcome.kind === 'done') return null;
    if (outcome.kind === 'checkout') return t('alwaysOnLookAfter.checkoutOpened', { home });
    if (outcome.kind === 'approvalPending') return t('alwaysOnLookAfter.approvalPending');
    if (outcome.kind === 'checkoutUnavailable') return t('planSurface.checkoutUnavailable');
    if (outcome.kind === 'capacityPending') return t('alwaysOnLookAfter.capacityUpdating', { home });
    if (outcome.kind === 'needsMachine') return t('alwaysOnLookAfter.monitorNeedsMachine', { home });
    if (outcome.kind === 'homeUnsupported' || (outcome.code !== null && MONITOR_HOME_UNSUPPORTED_CODES.has(outcome.code))) {
        return t('alwaysOnLookAfter.monitorHomeUnsupported', { home });
    }
    if (outcome.code === 'server_monitor_limit') return t('alwaysOnLookAfter.monitorLimit', { home });
    if (outcome.code === 'managed_server_limit') return t('alwaysOnLookAfter.refusedLimit', { home });
    if (outcome.code === 'machine_unavailable') return t('alwaysOnLookAfter.refusedMachine', { home });
    if (outcome.code === 'plan_config_unavailable' || outcome.code === 'always_on_unavailable' || outcome.code === 'provider_unavailable') {
        return t('alwaysOnLookAfter.refusedUnavailable', { home });
    }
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
    disabled?: boolean;
    testID: string;
}>): AlwaysOnLookAfter {
    const { testID } = params;
    // The plan read is the active Home's; another Home's Machine has no offer here rather than this Home's.
    const offer = useActiveHomeAlwaysOnOffer(params.serverId);
    const machine = offer.kind === 'unavailable' ? null : params.machine;
    const machineId = machine?.id ?? null;
    const enrolled = machineId !== null && isMachineLookedAfterByHome(offer, machineId);
    const [choice, setChoice] = React.useState<Readonly<{ machineId: string; home: boolean }> | null>(null);
    const [outcome, setOutcome] = React.useState<Readonly<{ machineId: string; line: string }> | null>(null);
    const byHome = choice && choice.machineId === machineId ? choice.home : enrolled;
    const changed = machineId !== null && byHome !== enrolled;
    const billing = changed && byHome
        ? resolveManagedServerBilling({ offer, activeManagedServers: offer.kind === 'hosted' ? offer.activeManagedServers ?? 0 : 0 })
        : null;
    const home = offer.kind === 'unavailable' ? '' : offer.homeName;
    const canControlPower = offer.kind === 'unavailable' ? false
        : (offer.enrolledMachines ?? []).find(entry => entry.machineId === machineId)?.canControlPower ?? false;

    const onChange = React.useCallback((next: LookedAfterByChoice) => {
        if (machineId === null) return;
        setOutcome(null);
        setChoice({ machineId, home: next.kind === 'home' });
    }, [machineId]);

    const apply = React.useCallback(async (scope: ServerAccountScope) => {
        if (machineId === null || !changed) return true;
        const result: AlwaysOnLookAfterOutcome = await setMachineLookedAfterByHome({ scope, offer, machineId, enabled: byHome })
            .catch(() => ({ kind: 'refused', code: null }));
        const line = alwaysOnOutcomeLine(result, home);
        setOutcome(line ? { machineId, line } : null);
        return result.kind === 'done';
    }, [machineId, changed, offer, byHome, home]);

    const chargeTitle = React.useCallback((withDeploy: boolean) => {
        if (!billing || billing.kind === 'none') return null;
        if (billing.kind === 'requiresAlwaysOn') {
            const price = billing.price?.amount;
            if (withDeploy) return price ? t('alwaysOnLookAfter.startAndDeploy', { price }) : t('alwaysOnLookAfter.startAndDeployNoPrice');
            return price ? t('alwaysOnLookAfter.start', { price }) : t('alwaysOnLookAfter.startNoPrice');
        }
        const price = billing.addOnPrice?.amount;
        if (withDeploy) return price ? t('alwaysOnLookAfter.addServerAndDeploy', { price }) : t('alwaysOnLookAfter.addServerAndDeployNoPrice');
        return price ? t('alwaysOnLookAfter.addServer', { price }) : t('alwaysOnLookAfter.addServerNoPrice');
    }, [billing]);

    const value: LookedAfterByChoice = byHome || machineId === null ? { kind: 'home' } : { kind: 'machine', machineId };
    const machines = React.useMemo(() => machine ? [machine] : [], [machine]);
    const field = offer.kind === 'unavailable' || machine === null ? null : (
        <CorePluginUiPresentationScope>
            <LookedAfterByField testID={`${testID}.lookedAfterBy`} offer={offer} machines={machines} canControlPower={canControlPower}
                alreadyLookedAfterByHome={enrolled} value={value} onChange={onChange} disabled={params.disabled === true} />
        </CorePluginUiPresentationScope>
    );
    const billingBlock = billing && billing.kind !== 'none' && offer.kind === 'hosted' ? (
        <CorePluginUiPresentationScope>
            <ManagedServerBillingBlock offer={offer} locale={getPreferredLanguage()} testID={`${testID}.billing`} />
        </CorePluginUiPresentationScope>
    ) : null;
    const notice = outcome && outcome.machineId === machineId
        ? <SurfaceStateCard testID={`${testID}.lookedAfterBy.notice`} kind="unavailable" size="line" title={outcome.line} />
        : null;
    return { field, billing: billingBlock, notice, changed, chargeTitle, apply };
}
