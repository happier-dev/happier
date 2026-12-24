import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { hasOpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { getStorage, useMachineDisplayNamesById } from '@/sync/domains/state/storage';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveManagedWakeAvailability } from '@/sync/domains/pending/managedWakeProjection';
import type { ManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { describeMachinePresenceLine } from '@/utils/sessions/machinePresenceLine';
import { useManagedMachineCreationPreference } from '@/components/settings/machines/managed/useManagedMachineAccountSettings';
import { useMachinePresets } from '@/components/settings/machines/managed/useMachinePresets';
import { MANAGED_PROVISIONER_MARK_SIZE, ManagedPresetMark, ManagedPresetOfferLine, ManagedPresetPickerColumns, ManagedPresetPickerKind, ManagedPresetPickerLine } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import { describeManagedPresetOffer } from '@/components/settings/machines/managed/managedConfigurationPresentation';
import { classifyManagedProvisionerKind } from '@/components/settings/machines/managed/managedProvisionerKind';
import { describeManagedPresetKeyPending } from '@/components/settings/machines/managed/managedNativeFailurePresentation';
import { presentManagedOneOffMachineFlow } from '@/components/settings/machines/managed/presentManagedOneOffMachineFlow';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useDeviceType } from '@/utils/platform/responsive';
export type { ManagedMachineConfigurationContinuation } from './managedMachineSelection';
import { t } from '@/text';
import { buildManagedMachineSelectionOffers, type ManagedMachineConfigurationContinuation, type ManagedMachineDestinationProjection, type ManagedMachineSelectionOffer, type ManagedMachineUse, type ManagedPresetChoice } from './managedMachineSelection';

/** What the "New machine" review needs: the same body whether it stands alone or a host presents it in place. */
export type ManagedMachineConfigurationRequest = Readonly<{
    serverId: string;
    preset: (OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) | null;
    initialConfiguration?: ManagedMachineConfigurationContinuation;
    /** The Account that opened it: the review closes once the Home is bound to another one. */
    accountId: string;
    onUse: ManagedMachineUse;
    startsSession: boolean;
    /** What the machine is created for: a Session, or a Workflow's task (its archive choice names that end). */
    creationScope?: 'session' | 'task';
    allowPrewarm?: boolean;
}>;

/** A composer that starts a Workflow's task, not a Session, says so to the machine picker it hosts. */
export const ManagedMachineCreationScopeContext = React.createContext<'session' | 'task'>('session');

/**
 * A host that already holds a sheet presents the review inside it (the handoff sheet) instead of stacking a
 * second dialog; without one the review is its own modal.
 */
export type PresentManagedMachineConfiguration = (request: ManagedMachineConfigurationRequest) => void;

type OffersProps = Readonly<{
    serverId: string;
    currentUiContextForegroundOverlay?: boolean;
    initialConfiguration?: ManagedMachineConfigurationContinuation;
    onOffers: (serverId: string, offers: readonly ManagedMachineSelectionOffer[], projection: ManagedMachineDestinationProjection) => void;
    /** The presets read failed (with its Retry) or holds again: the picker says so in one row inside Presets. */
    onFailure?: (failure: Readonly<{ onRetry: () => void }> | null) => void;
    onUse?: ManagedMachineUse;
    onChoosePreset?: ManagedPresetChoice;
    presentConfiguration?: PresentManagedMachineConfiguration;
    /**
     * Called as the configurator opens. A popover host closes itself here: the configurator is its
     * own modal and outlives the picker that opened it (lab m-pick: the configurator stands alone).
     */
    onConfigure?: () => void;
    /** The composer holds a drafted prompt: the receipt creates the machine and starts the session with it. */
    startsSession?: () => boolean;
    allowPrewarm?: boolean;
}>;

type ManagedMachineConfigureOptions = Readonly<{ creationScope?: 'session' | 'task'; poolId?: string }>;

/**
 * Opens the "New machine" configurator for a preset or a one-off. The modal owns its own lifetime:
 * it closes on use, on its own close button, or when the Account binding retires, never because the
 * picker that opened it went away, so the host can close first and the configurator then stands alone.
 */
export function useManagedMachineConfigurator(input: Readonly<{
    serverId: string;
    binding: ServerCredentialAccountScopeBinding | null;
    initialConfiguration?: ManagedMachineConfigurationContinuation;
    onUse?: ManagedMachineUse;
    onChoosePreset?: ManagedPresetChoice;
    onConfigure?: () => void;
    startsSession?: () => boolean;
    allowPrewarm?: boolean;
    presentConfiguration?: PresentManagedMachineConfiguration;
}>): (preset: (OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) | null,
    options?: ManagedMachineConfigureOptions) => void {
    const { binding, serverId, initialConfiguration } = input;
    const hostScope = React.useContext(ManagedMachineCreationScopeContext);
    // Host handlers are per render; only the Account binding and target identify the configurator.
    const onUse = useEventCallback((...use: Parameters<ManagedMachineUse>) => input.onUse?.(...use));
    const choosesPreset = input.onChoosePreset !== undefined;
    const choosePreset = useEventCallback((...choice: Parameters<ManagedPresetChoice>) => input.onChoosePreset?.(...choice));
    const onConfigure = useEventCallback(() => input.onConfigure?.());
    const startsSession = useEventCallback(() => input.startsSession?.());
    const hostPresents = input.presentConfiguration !== undefined;
    const presentInHost = useEventCallback((request: ManagedMachineConfigurationRequest) => input.presentConfiguration?.(request));
    return React.useCallback((preset: (OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) | null,
        options?: ManagedMachineConfigureOptions) => {
        if (!binding?.isCurrent() || preset && !hasOpenedManagedMachinePresetCreationV1(preset)) return;
        onConfigure();
        if (choosesPreset) {
            if (preset) choosePreset(preset);
            return;
        }
        // The opener's binding belongs to the picker and dies with it; the review keeps its own (below),
        // for the same Account.
        // Whether a prompt is drafted is read once, as it opens: the review never subscribes to the composer's text.
        const poolId = options?.poolId;
        const request: ManagedMachineConfigurationRequest = {
            serverId, preset, initialConfiguration, accountId: binding.accountId,
            // The Pool chose this setup, so its creation says so and counts towards the Pool's own maximum.
            onUse: !poolId ? onUse : (draft, useOptions) => onUse(draft.selection.kind === 'preset' && draft.selection.id === preset?.id
                ? { ...draft, selection: { ...draft.selection, poolId } } as ManagedMachineSelectionDraft : draft, useOptions), startsSession: startsSession() === true, allowPrewarm: input.allowPrewarm,
            creationScope: options?.creationScope ?? hostScope,
        };
        if (hostPresents) presentInHost(request);
        else presentManagedOneOffMachineFlow(request);
    }, [binding, serverId, initialConfiguration, onUse, choosesPreset, choosePreset, onConfigure, startsSession, input.allowPrewarm, hostPresents, presentInHost, hostScope]);
}

/** Mounted only by an open creation-capable picker; Account opt-out precedes every preset read. */
export function ManagedMachineSelectionOffers(props: OffersProps) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(props.serverId);
    const { settings: creationEnabled } = useManagedMachineCreationPreference(binding, resolution);
    React.useEffect(() => {
        if (creationEnabled !== true) props.onOffers(props.serverId, [], {
            state: creationEnabled === false ? 'unavailable' : 'pending', rowCount: 0 });
    }, [creationEnabled, props.serverId, props.onOffers]);
    if (!binding?.isCurrent() || creationEnabled !== true) return null;
    return <CurrentManagedMachineSelectionOffers {...props} binding={binding} key={JSON.stringify([props.serverId, binding.accountId, binding.revision])} />;
}

/** The picker's one-tap offers, built from presets and the machine names their controllers show. */
export function useManagedMachineSelectionOffers(input: Readonly<{
    homeId: string | null | undefined;
    binding: ServerCredentialAccountScopeBinding | null;
    serverId: string;
    presets: readonly ManagedMachinePresetListEntryV1[] | undefined;
    configure: (preset: (OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) | null, options?: Readonly<{ poolId?: string }>) => void;
}>): readonly ManagedMachineSelectionOffer[] {
    const { homeId, binding, serverId, presets, configure } = input;
    const phone = useDeviceType() === 'phone';
    const controllerIds = React.useMemo(() => presets?.flatMap(preset => preset.controller ? [preset.controller.machineId] : []) ?? [], [presets]);
    const names = useMachineDisplayNamesById(controllerIds, { serverId });
    const store = getStorage();
    const readControllers = React.useCallback(() => {
        const state = store.getState();
        return controllerIds.map(id => resolveServerScopedMachine(state, serverId, id));
    }, [store, serverId, controllerIds]);
    const readUnavailable = React.useCallback((nowMs: number) => {
        const controllers = new Map(readControllers().flatMap(controller => controller ? [[controller.id, controller] as const] : []));
        const unavailable: Record<string, 'controller' | 'members'> = {};
        const scope = binding?.isCurrent() ? binding.scope : null;
        for (const preset of presets ?? []) {
            // Pools choose their controller at configuration; Account-side creation has no assigned controller.
            if (!preset.controller) continue;
            const controller = controllers.get(preset.controller.machineId);
            // A Team member can't see the owner's controller; the server's acquire admission decides its readiness,
            // once a Preset is open to members at all.
            if (!controller && preset.teamAcquireDelegated) continue;
            if (!controller && preset.owner.kind === 'team') { unavailable[preset.id] = 'members'; continue; }
            const availability = resolveManagedWakeAvailability(preset.controller, controller
                ? { ...controller, online: describeMachinePresenceLine(controller, nowMs, undefined, scope).online } : undefined);
            if (availability.kind === 'unavailable') unavailable[preset.id] = 'controller';
        }
        return unavailable;
    }, [binding, presets, readControllers]);
    const presenceTargets = React.useMemo(() => [{ serverId, machineIds: controllerIds }], [serverId, controllerIds]);
    const unavailable = useMachinePresenceSnapshot(readControllers, readUnavailable, presenceTargets, shallow);
    const closedToMembers = Object.values(unavailable).includes('members');
    const teamServerIds = React.useMemo(() => closedToMembers ? [serverId] : [], [closedToMembers, serverId]);
    const teams = useTeamsDirectory({ serverIds: teamServerIds, enabled: closedToMembers });
    const teamNames = React.useMemo(() => new Map(teams.rows.map(({ team }) => [team.id, team.name])), [teams.rows]);
    return React.useMemo(() => homeId && binding?.isCurrent() ? buildManagedMachineSelectionOffers({
        homeId, presets: presets ?? [],
        oneOffTitle: t('managedMachines.picker.oneOff'), oneOffSubtitle: t('managedMachines.picker.oneOffHelp'),
        describeOffer: preset => describeManagedPresetOffer(preset),
        // A shared preset whose key hasn't reached this Account keeps its place, unavailable, with the reason on its row.
        describeUnopened: preset => describeManagedPresetKeyPending(preset.reason),
        describeUnavailable: preset => !unavailable[preset.id] ? undefined
            : unavailable[preset.id] === 'members' && preset.owner.kind === 'team'
                ? t('machinePresets.purposeTeamOff', { team: teamNames.get(preset.owner.teamId) ?? t('common.loading') })
            : preset.controller && names[preset.controller.machineId]
                ? t('managedMachines.controller.required', { controller: names[preset.controller.machineId]! })
                : t('managedMachines.controller.requiredUnnamed'),
        markFor: preset => <ManagedPresetMark serverId={serverId} accountScope={binding.scope} preset={preset} size={MANAGED_PROVISIONER_MARK_SIZE.rail} />,
        // A local machine runs on the machine that manages it; a pool-backed preset names none (the pool picks one).
        lineFor: (preset, extra) => <ManagedPresetOfferLine serverId={serverId} accountScope={binding.scope} preset={preset} extra={extra} />,
        pickerPartsFor: preset => ({
            kindTag: <ManagedPresetPickerKind serverId={serverId} accountScope={binding.scope} preset={preset} />,
            columnsLine: <ManagedPresetPickerLine serverId={serverId} accountScope={binding.scope} preset={preset} />,
            columns: <ManagedPresetPickerColumns serverId={serverId} accountScope={binding.scope} preset={preset} phone={phone} />,
            provisionerKind: classifyManagedProvisionerKind(preset.launch.provider),
        }),
        onConfigure: configure,
    }) : [], [homeId, binding, presets, serverId, names, unavailable, teamNames, configure, phone]);
}

function CurrentManagedMachineSelectionOffers(props: OffersProps & Readonly<{ binding: ServerCredentialAccountScopeBinding }>) {
    const { binding } = props;
    const serverIds = React.useMemo(() => [props.serverId], [props.serverId]);
    const scopeKey = JSON.stringify([props.serverId, binding?.accountId, binding?.revision]);
    const approval = useActionApprovalContinuation({ serverId: props.serverId, scopeKey, onExecuted: () => {} });
    const presets = useMachinePresets(serverIds, approval.requestApproval);
    const state = presets.statesByServerId[props.serverId];
    const homeId = getServerProfileById(props.serverId)?.serverIdentityId;
    const router = useRouter();
    const openApproval = () => router.push(buildApprovalHref(approval.approvalId!, props.serverId) as never);
    useCurrentUiContextLocalCommands(approval.approvalId ? [{
        key: 'approval.open', title: t('approvals.details'), invoke: openApproval,
    }] : [], { foregroundOverlay: props.currentUiContextForegroundOverlay, contextKey: scopeKey });
    const configure = useManagedMachineConfigurator({ serverId: props.serverId, binding,
        initialConfiguration: props.initialConfiguration, onUse: props.onUse, onChoosePreset: props.onChoosePreset, onConfigure: props.onConfigure, startsSession: props.startsSession, allowPrewarm: props.allowPrewarm,
        presentConfiguration: props.presentConfiguration });
    const allOffers = useManagedMachineSelectionOffers({ homeId, binding, serverId: props.serverId,
        presets: presets.presetsByServerId[props.serverId], configure });
    const choosesPreset = props.onChoosePreset !== undefined;
    const offers = React.useMemo(() => choosesPreset ? allOffers.filter(offer => offer.kind === 'preset') : allOffers, [allOffers, choosesPreset]);
    React.useEffect(() => { props.onOffers(props.serverId, offers, {
        state: !binding?.isCurrent() || state?.loading !== false || !!state?.error ? 'pending' : 'available', rowCount: offers.length,
    }); }, [offers, binding, state?.loading, state?.error, props.serverId, props.onOffers]);
    const onFailure = props.onFailure;
    const failed = Boolean(state?.error);
    // One stable Retry, so a re-render with the same failure publishes nothing new.
    const retry = useEventCallback(() => { presets.refresh(); });
    React.useEffect(() => {
        if (!onFailure) return;
        onFailure(failed ? { onRetry: retry } : null);
        return () => onFailure(null);
    }, [failed, onFailure, retry]);
    return <>
        {approval.approvalId ? <AttentionBanner testID="managed-machine-selection-approval" title={t('approvals.title')} description={t('approvals.status.open')}
            action={{ label: t('approvals.details'), onPress: openApproval }} /> : null}

    </>;
}
