import * as React from 'react';
import { Platform } from 'react-native';
import {
    admitMachineMaintenanceJobV1,
    MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
    MachineMaintenanceGetResultV1Schema,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { MACHINE_REPAIR_BROKER_REBOOT_ACTION_ID_V1, MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MachineRepairBrokerRebootResultV1Schema, MachineRepairBrokerWithdrawActionResultV1Schema,
    type MachineRepairBrokerPublicEnrollmentV1 } from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { REPAIR_ACCESS_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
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

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { MachineSetupReviewInPlace } from '@/components/machines/setup/MachineSetupReviewInPlace';
import { MachineSetupRunProgress } from '@/components/machines/setup/MachineSetupRunRegion';
import { useMachineSetup } from '@/components/machines/setup/useMachineSetup';
import { useAppShellPluginUiDeclarationProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useRemoteHostCatalogSnapshot } from '@/sync/store/settings/remoteHostCatalogSnapshot';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { MachineSetupApplyResultV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupOperationV1';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { resolveHomeDisplayLabel, resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { refreshAccountPlan, useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { readMachineRepairBrokerEnrollment } from '@/sync/api/machines/privateRepairBroker';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { Modal } from '@/modal';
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
import { getPreferredLanguage, t } from '@/text';

const selectAccountPlan = (entry: AccountPlanEntry) => entry.data;

/**
 * A Home's Always-On offer, read once from that Home's own plan (the one owner every Always-On surface reads). While
 * the plan is loading or unreadable the offer is unavailable, so no Home name, price or token block is shown for it.
 */
export function useAlwaysOnOffer(serverId: string, options?: Readonly<{ enabled?: boolean; homeName?: string }>): AlwaysOnOffer {
    const enabled = options?.enabled !== false;
    const plan = useAccountPlan(selectAccountPlan, { enabled, serverId });
    const homeName = options?.homeName ?? readHomeName(serverId);
    return React.useMemo(
        () => (enabled ? resolveAlwaysOnOffer({ plan, homeName, locale: getPreferredLanguage() }) : ALWAYS_ON_OFFER_UNAVAILABLE),
        [enabled, plan, homeName],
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
    /** The Machine's existing reviewed Setup path for its dedicated repair access. */
    repairSetup: React.ReactElement | null;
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
    'observation_monitor_requires_machine', 'machine_monitor_requires_separate_source', 'monitor_interval_too_short',
    'heartbeat_endpoint_unavailable', 'bundled_monitor_unavailable',
]);

/** What an Always-On change's typed outcome says in place; null when there is nothing to say. */
export function alwaysOnOutcomeLine(outcome: AlwaysOnLookAfterOutcome, home: string): string | null {
    if (outcome.kind === 'done' || outcome.kind === 'cancelled') return null;
    if (outcome.kind === 'checkout') return t('alwaysOnLookAfter.checkoutOpened', { home });
    if (outcome.kind === 'planChangePending') return t('alwaysOnLookAfter.addOnChangePending');
    if (outcome.kind === 'approvalPending') return t('alwaysOnLookAfter.approvalPending');
    if (outcome.kind === 'checkoutUnavailable') return t('planSurface.checkoutUnavailable');
    if (outcome.kind === 'capacityPending') return t('alwaysOnLookAfter.capacityUpdating', { home });
    if (outcome.kind === 'needsMachine') return t('alwaysOnLookAfter.monitorNeedsMachine', { home });
    if (outcome.kind === 'homeUnsupported' || (outcome.code !== null && MONITOR_HOME_UNSUPPORTED_CODES.has(outcome.code))) {
        return t('alwaysOnLookAfter.monitorHomeUnsupported', { home });
    }
    if (outcome.code === 'add_on_change_pending') return t('alwaysOnLookAfter.addOnChangePending');
    if (outcome.code === 'server_monitor_limit') return t('alwaysOnLookAfter.monitorLimit', { home });
    if (outcome.code === 'managed_server_limit') return t('alwaysOnLookAfter.refusedLimit', { home });
    if (outcome.code === 'machine_unavailable') return t('alwaysOnLookAfter.refusedMachine', { home });
    if (outcome.code === 'broker_signer_unavailable' || outcome.code === 'recipient_key_unavailable') {
        return t('alwaysOnLookAfter.repairSignerUnavailable');
    }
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
    scope?: ServerAccountScope | null;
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
    const repairScope = machineId !== null && offer.kind !== 'unavailable'
        && offer.repairAccessSupported === true ? params.scope : null;
    const remoteHosts = useRemoteHostCatalogSnapshot(repairScope);
    const linkedRemoteHost = remoteHosts?.catalog.status === 'ready'
        && remoteHosts.data?.some(host => host.linkedMachineId === machineId) === true;
    const enrolled = machineId !== null && isMachineLookedAfterByHome(offer, machineId);
    const [choice, setChoice] = React.useState<Readonly<{ machineId: string; home: boolean; caretakerMachineId?: string }> | null>(null);
    const [outcome, setOutcome] = React.useState<Readonly<{ machineId: string; line: string }> | null>(null);
    const [repair, setRepair] = React.useState<Readonly<{ machineId: string; publicKey: string }> | null>(null);
    const [repairReadyFor, setRepairReadyFor] = React.useState<string | null>(null);
    const [brokerRepair, setBrokerRepair] = React.useState<Readonly<ServerAccountScope & { machineId: string } & (
        | { status: 'active'; enrollment: MachineRepairBrokerPublicEnrollmentV1 }
        | { status: 'cleanup_pending' }
    )> | null>(null);
    const repairRequest = React.useRef<AbortController | null>(null);
    const [rebooting, setRebooting] = React.useState(false);
    const repairServerId = linkedRemoteHost ? repairScope?.serverId : undefined;
    const repairAccountId = linkedRemoteHost ? repairScope?.accountId : undefined;
    React.useEffect(() => {
        setRebooting(false);
        return () => {
            repairRequest.current?.abort();
            repairRequest.current = null;
        };
    }, [machineId, repairAccountId, repairServerId]);
    React.useEffect(() => {
        if (!repairServerId || !repairAccountId || !machineId) return;
        const controller = new AbortController();
        void readMachineRepairBrokerEnrollment({ serverId: repairServerId, accountId: repairAccountId }, machineId, controller.signal)
            .then(result => {
                if (controller.signal.aborted || !result.ok) return;
                const target = { serverId: repairServerId, accountId: repairAccountId, machineId };
                const current = result.value;
                setBrokerRepair(current.kind === 'active' ? { ...target, status: 'active', enrollment: current.enrollment }
                    : current.kind === 'withdrawn' && current.remoteCleanup.kind === 'pending'
                        ? { ...target, status: 'cleanup_pending' } : null);
            });
        return () => controller.abort();
    }, [machineId, repairAccountId, repairReadyFor, repairServerId]);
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
    const repairStatus = brokerRepair?.machineId === machineId
        && brokerRepair.serverId === repairServerId && brokerRepair.accountId === repairAccountId ? brokerRepair.status : null;
    const repairIsReady = repairStatus === 'active';
    const repairEnrollment = repairIsReady && brokerRepair?.status === 'active' ? brokerRepair.enrollment : null;
    const canControlPower = offer.kind !== 'unavailable'
        && (enrollment ? enrollment.canControlPower : provider?.canControlPower === true);
    const purchase = billing?.kind === 'requiresAlwaysOn' ? 'plan' : billing?.kind === 'extraServer' ? 'addOn' : null;
    const waitsForPurchase = purchase !== null && !canBuyAlwaysOnHere(offer, purchase);

    const onChange = React.useCallback((next: LookedAfterByChoice) => {
        if (machineId === null) return;
        setOutcome(null);
        setRepairReadyFor(null);
        if (next.kind === 'machine') setRepair(null);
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

    const onRepairReady = React.useCallback((readyMachineId: string) => {
        setRepairReadyFor(readyMachineId);
        setRepair(current => current?.machineId === readyMachineId ? null : current);
        setChoice(current => current?.machineId === readyMachineId ? null : current);
        void refreshAccountPlan();
    }, []);

    const apply = React.useCallback(async (scope: ServerAccountScope) => {
        if (byHome && repair?.machineId === machineId) return false;
        if (enrolled && byHome && linkedRemoteHost && !repairIsReady && repairReadyFor !== machineId) return false;
        if (byHome && repairReadyFor === machineId) return true;
        if (machineId === null || !changed) return true;
        if (waitsForPurchase) return false;
        const result: AlwaysOnLookAfterOutcome = await setMachineLookedAfterByHome({ scope, offer, machineId, enabled: byHome, requestRepairAccess: byHome && linkedRemoteHost })
            .catch(() => ({ kind: 'refused', code: null }));
        const line = alwaysOnOutcomeLine(result, home);
        setOutcome(line ? { machineId, line } : null);
        if (result.kind === 'done' && byHome && result.repairPublicKey) {
            setRepair({ machineId, publicKey: result.repairPublicKey });
            return false;
        }
        if (result.kind === 'done' && !byHome) {
            setRepair(null);
            setRepairReadyFor(null);
            setBrokerRepair(result.repairCleanupPending ? { ...scope, machineId, status: 'cleanup_pending' } : null);
        }
        return result.kind === 'done';
    }, [machineId, changed, waitsForPurchase, offer, byHome, home, repair, repairIsReady, repairReadyFor, linkedRemoteHost, enrolled]);

    const resumeRepair = React.useCallback(async () => {
        if (!params.scope || !machineId || repair?.machineId === machineId) return;
        const result = await setMachineLookedAfterByHome({ scope: params.scope, offer, machineId, enabled: true, requestRepairAccess: true })
            .catch((): AlwaysOnLookAfterOutcome => ({ kind: 'refused', code: null }));
        const line = alwaysOnOutcomeLine(result, home);
        setOutcome(line ? { machineId, line } : null);
        if (result.kind === 'done') {
            if (result.repairPublicKey) setRepair({ machineId, publicKey: result.repairPublicKey });
            else setOutcome({ machineId, line: t('alwaysOnLookAfter.repairSetupFailed') });
        }
    }, [params.scope, machineId, repair, offer, home]);

    const retryRepairCleanup = React.useCallback(async () => {
        if (!params.scope || !machineId) return;
        const answer = await scopedHomeActionExecutor(params.scope)(MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1,
            { machineId, retryCleanup: true }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } })
            .catch(() => ({ ok: false as const, error: 'request_failed', errorCode: undefined }));
        if (!answer.ok) {
            const line = alwaysOnOutcomeLine({ kind: 'refused', code: answer.errorCode ?? answer.error }, home);
            setOutcome(line ? { machineId, line } : null);
            return;
        }
        const outcome = MachineRepairBrokerWithdrawActionResultV1Schema.parse(answer.result);
        if (outcome.kind === 'not_enrolled' || (outcome.kind === 'withdrawn' && outcome.remoteCleanup.kind === 'removed')) {
            setOutcome(null);
            setBrokerRepair(current => current?.machineId === machineId
                && current.serverId === params.scope?.serverId && current.accountId === params.scope?.accountId ? null : current);
        }
    }, [params.scope, machineId, home]);

    const requestRepairReboot = React.useCallback(async () => {
        const scope = params.scope;
        if (!scope || !machine || !repairEnrollment || repairRequest.current || Platform.OS === 'web') return;
        const controller = new AbortController();
        const signal = controller.signal;
        repairRequest.current = controller;
        setRebooting(true);
        const show = (line: string) => {
            if (!signal.aborted) setOutcome({ machineId: machine.id, line });
        };
        const failureLine = (code: string) => code === 'broker_operation_outcome_uncertain'
            ? t('automations.detail.runMeta.dispatchState.outcomeUnknown')
            : presentActionFailureOutcome({ errorCode: code, error: code }).reason ?? code;
        try {
            const result = await scopedHomeActionExecutor(scope)(
                MACHINE_MAINTENANCE_GET_ACTION_ID_V1, { machineId: machine.id },
                { surface: 'ui', authority: 'present_user', signal },
            );
            if (signal.aborted) return;
            if (!result.ok) return show(failureLine(result.errorCode ?? result.error));
            const parsed = MachineMaintenanceGetResultV1Schema.safeParse(result.result);
            if (!parsed.success) return show(t('common.requestFailed'));
            const policy = parsed.data.policy;
            const admission = admitMachineMaintenanceJobV1({ policy, job: 'reboot', atMs: Date.now() });
            if (!admission.admitted || !policy?.window) return show(t('alwaysOnLookAfter.repairRebootWindowUnavailable'));
            const { startTime, endTime, timeZone } = policy.window.schedule;
            const occurrenceStartDate = admission.occurrenceStartDate;
            const confirmed = await Modal.confirm(t('alwaysOnLookAfter.repairReboot'),
                t('alwaysOnLookAfter.repairRebootConfirm', { machine: machine.name, occurrenceStartDate, startTime, endTime, timeZone }),
                { confirmText: t('alwaysOnLookAfter.repairReboot'), destructive: true });
            if (!confirmed || signal.aborted) return;
            const answer = await scopedHomeActionExecutor(scope).confirmed(MACHINE_REPAIR_BROKER_REBOOT_ACTION_ID_V1, {
                machineId: machine.id, installationId: repairEnrollment.installationId, occurrenceStartDate, policy,
            }, { surface: 'ui', authority: 'present_user', signal, actionCaller: { kind: 'host' } });
            if (!answer.ok) {
                const code = answer.errorCode ?? answer.error;
                return show(code === 'broker_signer_unavailable' ? t('alwaysOnLookAfter.repairSignerUnavailable')
                    : failureLine(code));
            }
            const outcome = MachineRepairBrokerRebootResultV1Schema.parse(answer.result);
            if (outcome.ok) return show(t('alwaysOnLookAfter.repairRebootRequested'));
            if (outcome.error === 'maintenance_not_admitted') return show(failureLine(outcome.reason));
            if (outcome.error === 'daemon_reboot_refused') return show(failureLine(outcome.refusal.kind));
            return show(failureLine(outcome.error));
        } catch {
            show(t('common.requestFailed'));
        } finally {
            if (repairRequest.current === controller) repairRequest.current = null;
            if (!signal.aborted) setRebooting(false);
        }
    }, [machine, params.scope, repairEnrollment]);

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

    const machines = React.useMemo<readonly LookedAfterByMachine[]>(
        () => {
            if (params.caretakerMachines && params.caretakerMachines.length > 0) return params.caretakerMachines;
            return machine ? [{ id: machine.id, name: machine.name, online: machine.online }] : [];
        },
        [machine, params.caretakerMachines],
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
            <ManagedServerBillingBlock offer={offer} locale={getPreferredLanguage()} testID={`${testID}.billing`} />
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
    const repairForMachine = repair?.machineId === machineId ? repair : null;
    const repairSetup = repairStatus === 'cleanup_pending' ? (
        <AttentionBanner testID={`${testID}.repairCleanupPending`} placement="inline" tone="warning"
            title={t('alwaysOnLookAfter.repairCleanupPending')}
            action={{ label: t('common.retry'), onPress: () => void retryRepairCleanup(),
                testID: `${testID}.repairCleanupPending.retry` }} />
    ) : repairForMachine && params.serverId && machine ? (
        <RepairAccessSetup serverId={params.serverId} machine={machine} publicKey={repairForMachine.publicKey}
            onReady={onRepairReady} />
    ) : enrolled && linkedRemoteHost && !repairIsReady && repairReadyFor !== machineId && params.scope ? (
        <AttentionBanner testID={`${testID}.repairSetup`} placement="inline" tone="neutral"
            title={t('alwaysOnLookAfter.repairSetupNeeded')}
            description={t('alwaysOnLookAfter.repairSetupDescription')}
            action={{ label: t('alwaysOnLookAfter.reviewRepairAccess'), onPress: () => void resumeRepair(),
                testID: `${testID}.repairSetup.review` }} />
    ) : enrolled && linkedRemoteHost && repairEnrollment && Platform.OS !== 'web' ? (
        <AttentionBanner testID={`${testID}.repairSetup.ready`} placement="inline" tone="neutral"
            title={t('alwaysOnLookAfter.repairSetupReady')}
            action={{ label: t('alwaysOnLookAfter.repairReboot'), onPress: () => void requestRepairReboot(),
                disabled: rebooting, testID: `${testID}.repairSetup.reboot` }} />
    ) : enrolled && linkedRemoteHost && (repairIsReady || repairReadyFor === machineId) ? (
        <SurfaceStateCard testID={`${testID}.repairSetup.ready`} kind="success" size="line"
            title={t('alwaysOnLookAfter.repairSetupReady')} />
    ) : null;
    const current = offer.kind === 'unavailable' || machine === null ? null
        : enrolled ? { kind: 'home' as const, name: home } : { kind: 'machine' as const, name: machine.name };
    return { field, current, token: params.presentation === 'rows' ? null : token,
        billing: params.presentation === 'rows' ? null : billingBlock, notice, repairSetup,
        changed, waitsForPurchase, chargeTitle, apply, reset };
}

function RepairAccessSetup(props: Readonly<{
    serverId: string;
    machine: AlwaysOnLookAfterMachine;
    publicKey: string;
    onReady: (machineId: string) => void;
}>) {
    const setup = useMachineSetup({ serverId: props.serverId, machineId: props.machine.id,
        active: true, online: props.machine.online, canCheck: true });
    const projection = useAppShellPluginUiDeclarationProjection();
    const localize = usePluginLocalizedTextResolver({ projection });
    const preparedKey = React.useRef<string | null>(null);
    const [preparing, setPreparing] = React.useState(false);
    const { prepare } = setup;
    const review = React.useCallback(() => {
        setPreparing(true);
        void prepare({ kind: 'sources', sources: [{ kind: 'direct', setup: { items: [{ kind: 'setupRecipe',
            selection: { ref: REPAIR_ACCESS_RECIPE_REF_V1, inputs: { publicKey: props.publicKey } },
        }] } }] }).finally(() => setPreparing(false));
    }, [prepare, props.publicKey]);
    React.useEffect(() => {
        if (!setup.readyToPrepare || preparedKey.current === props.publicKey) return;
        preparedKey.current = props.publicKey;
        review();
    }, [props.publicKey, review, setup.readyToPrepare]);
    const applied = MachineSetupApplyResultV1Schema.safeParse(setup.operation?.snapshot.result);
    const ready = setup.operation?.snapshot.state === 'succeeded' && applied.success
        && applied.data.repairSetups?.some(entry => entry.machineId === props.machine.id && entry.status === 'active');
    React.useEffect(() => { if (ready) props.onReady(props.machine.id); }, [ready, props.onReady, props.machine.id]);
    if (setup.review) return <MachineSetupReviewInPlace setup={setup} machineId={props.machine.id} machineName={props.machine.name} />;
    if (setup.operationId && setup.reviewedSteps) return <MachineSetupRunProgress serverId={props.serverId}
        machineId={props.machine.id} machineName={props.machine.name} setup={setup} localize={localize} onRetry={review} />;
    if (setup.failure) return <AttentionBanner testID="machine-repair-setup.failure" placement="inline" tone="warning"
        title={t('alwaysOnLookAfter.repairSetupFailed')}
        description={presentActionFailureOutcome(setup.failure.failure ?? {
            errorCode: setup.failure.code, error: setup.failure.code,
        }).reason ?? t('common.requestFailed')}
        action={{ label: t('common.retry'), onPress: review, testID: 'machine-repair-setup.retry' }} />;
    return preparing || setup.pending === 'review'
        ? <SurfaceStateCard testID="machine-repair-setup.preparing" kind="loading" size="line"
            title={t('alwaysOnLookAfter.repairSetupPreparing')} />
        : <AttentionBanner testID="machine-repair-setup.review" placement="inline" tone="neutral"
            title={t('alwaysOnLookAfter.repairSetupNeeded')}
            description={t('alwaysOnLookAfter.repairSetupDescription')}
            action={{ label: t('alwaysOnLookAfter.reviewRepairAccess'), onPress: review,
                testID: 'machine-repair-setup.reviewAgain' }} />;
}
