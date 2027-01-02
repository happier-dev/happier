import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { AgentInputContentPopoverConfig } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { createMachinePresetCollectionClient, hasOpenedManagedMachinePresetCreationV1, isOpenedManagedMachinePresetV1, type OpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { getStorage, useMachineDisplayNamesById } from '@/sync/domains/state/storage';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveManagedWakeAvailability } from '@/sync/domains/pending/managedWakeProjection';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin, type ManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { describeMachinePresenceLine } from '@/utils/sessions/machinePresenceLine';
import { useManagedMachineCreationPreference } from '@/components/settings/machines/managed/useManagedMachineAccountSettings';
import { useMachinePresets } from '@/components/settings/machines/managed/useMachinePresets';
import { presentPresetWriteFailure } from '@/components/settings/machines/presets/presentPresetWriteFailure';
import { CloudComputerMark, MANAGED_PROVISIONER_MARK_SIZE, ManagedPresetMark, ManagedPresetOfferLine, ManagedPresetPickerColumns, ManagedPresetPickerKind, ManagedPresetPickerLine } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import { describeManagedPresetOffer } from '@/components/settings/machines/managed/managedConfigurationPresentation';
import { classifyManagedProvisionerKind } from '@/components/settings/machines/managed/managedProvisionerKind';
import { describeManagedPresetUnopened } from '@/components/settings/machines/managed/managedNativeFailurePresentation';
import { presentManagedOneOffMachineFlow } from '@/components/settings/machines/managed/presentManagedOneOffMachineFlow';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useWorkProjectTeam, type WorkProject } from '@/hooks/projects/useWorkProjectTeam';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useDeviceType } from '@/utils/platform/responsive';
export type { ManagedMachineConfigurationContinuation } from './managedMachineSelection';
import { t } from '@/text';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { invalidateMachinePresets } from '@/sync/engine/machines/machinePresetsResource';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { cloudComputerSizeFacts, type CloudComputerFunding } from '@/components/settings/machines/managed/cloudComputerPresentation';
import type { CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { useCloudComputerOffer } from '@/components/settings/machines/managed/useCloudComputerOffer';
import { useRunningCloudComputers } from '@/components/settings/machines/managed/useRunningCloudComputers';
import { MachineSizeColumns, MachineSizeFact } from '@/components/machines/summary/MachineSummaryStrip';
import { MACHINE_PICKER_METRICS } from './MachineSelectionRowColumns';
import { buildCloudComputerOffers, buildCloudComputerReadRow, cloudComputerName } from './cloudComputerOffers';
import { buildManagedMachineSelectionOffers, managedOneOffEditContinuation, type ManagedMachineConfigurationContinuation, type ManagedMachineDestinationProjection, type ManagedMachineSelectionOffer, type ManagedMachineUse, type ManagedPresetChoice } from './managedMachineSelection';

/** What the "New machine" review needs: the same body whether it stands alone or a host presents it in place. */
export type WorkflowMachinePresetReview = Readonly<{
    name: string;
    funding?: CloudComputerFunding;
    onSaved: ManagedPresetChoice;
    renderEndEffect?: (field: Readonly<{
        value: NonNullable<OpenedManagedMachinePresetV1['workflowRunEndEffect']>;
        onChange: (effect: NonNullable<OpenedManagedMachinePresetV1['workflowRunEndEffect']>) => void;
        disabled: boolean;
        /** What this computer's provider can do then, the usual one first. */
        effects: readonly NonNullable<OpenedManagedMachinePresetV1['workflowRunEndEffect']>[];
        /** What a stopped one keeps and costs, from the provider's own billing. */
        stopMeans: string;
        /** `false`: it runs on a computer of the person, so nobody bills it. */
        costs: boolean;
    }>) => React.ReactNode;
}>;

/** Written by the Workflow authoring Where once its Run can honor the saved effect. */
export const WorkflowMachinePresetReviewContext = React.createContext<Pick<WorkflowMachinePresetReview, 'name' | 'renderEndEffect'> | undefined>(undefined);

export type ManagedMachineConfigurationRequest = Readonly<{
    serverId: string;
    preset: (OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) | null;
    initialConfiguration?: ManagedMachineConfigurationContinuation;
    /** The Account that opened it: the review closes once the Home is bound to another one. */
    accountId: string;
    onUse: ManagedMachineUse;
    workflowPreset?: WorkflowMachinePresetReview;
    startsSession: boolean;
    /** What the machine is created for: its archive choice names that end, and a schedule follows its preset. */
    creationScope?: ManagedMachineCreationScope;
    allowPrewarm?: boolean;
}>;

export type ManagedMachineCreationScope = 'session' | 'task' | 'schedule';
const ManagedMachineCreationScopeContext = React.createContext<ManagedMachineCreationScope>('session');

/** A composer that starts a Workflow's task or saves a schedule, not a Session, says so to the machine picker it hosts. */
export function withManagedMachineCreationScope<T extends AgentInputContentPopoverConfig | undefined>(popover: T, scope: ManagedMachineCreationScope): T {
    return popover && {
        ...popover,
        renderContent: args => (
            <ManagedMachineCreationScopeContext.Provider value={scope}>
                {typeof popover.renderContent === 'function' ? popover.renderContent(args) : popover.renderContent}
            </ManagedMachineCreationScopeContext.Provider>
        ),
    } satisfies AgentInputContentPopoverConfig as T;
}

/**
 * A host that already holds a sheet presents the review inside it (the handoff sheet) instead of stacking a
 * second dialog; without one the review is its own modal.
 */
export type PresentManagedMachineConfiguration = (request: ManagedMachineConfigurationRequest) => void;

type OffersProps = Readonly<{
    serverId: string;
    expectedAccountId?: string;
    poolPresetId?: string;
    currentUiContextForegroundOverlay?: boolean;
    initialConfiguration?: ManagedMachineConfigurationContinuation;
    selectedManagedMachine?: ManagedMachineSelectionDraft | null;
    onOffers: (serverId: string, offers: readonly ManagedMachineSelectionOffer[], projection: ManagedMachineDestinationProjection, poolOffer?: ManagedMachineSelectionOffer) => void;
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
    /** Offers only the saved presets this work can use, each under its own name, and nothing newly made. */
    acceptsPreset?: (preset: OpenedManagedMachinePresetV1) => boolean;
    /** The Project the work belongs to: its Team's cloud computer stands first. */
    project?: WorkProject | null;
    /** The composer holds a drafted prompt: the receipt creates the machine and starts the session with it. */
    startsSession?: () => boolean;
    allowPrewarm?: boolean;
}>;

type ManagedMachineConfigureOptions = Readonly<{ creationScope?: ManagedMachineCreationScope; poolId?: string; startsSession?: boolean; funding?: CloudComputerFunding }>;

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
    workflowName?: string;
    renderWorkflowEndEffect?: WorkflowMachinePresetReview['renderEndEffect'];
}>): (preset: (OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) | null,
    options?: ManagedMachineConfigureOptions) => void {
    const { binding, serverId, initialConfiguration, workflowName, renderWorkflowEndEffect } = input;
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
        const workflowPreset = choosesPreset && !preset && workflowName !== undefined && options?.poolId === undefined;
        if (choosesPreset && !workflowPreset) {
            if (preset) choosePreset(preset);
            return;
        }
        // The opener's binding belongs to the picker and dies with it; the review keeps its own (below),
        // for the same Account.
        // Whether a prompt is drafted is read once, as it opens: the review never subscribes to the composer's text.
        const poolId = options?.poolId;
        const request: ManagedMachineConfigurationRequest = {
            serverId, preset, initialConfiguration: workflowPreset ? undefined : initialConfiguration, accountId: binding.accountId,
            ...(workflowPreset ? { workflowPreset: { name: workflowName, onSaved: choosePreset,
                ...(options?.funding ? { funding: options.funding } : {}),
                ...(renderWorkflowEndEffect ? { renderEndEffect: renderWorkflowEndEffect } : {}),
            } } : {}),
            // The Pool chose this setup, so its creation says so and counts towards the Pool's own maximum.
            onUse: !poolId ? onUse : (draft, useOptions) => onUse(draft.selection.kind === 'preset' && draft.selection.id === preset?.id
                ? { ...draft, selection: { ...draft.selection, poolId } } as ManagedMachineSelectionDraft : draft, useOptions), startsSession: options?.startsSession ?? (startsSession() === true), allowPrewarm: input.allowPrewarm,
            creationScope: options?.creationScope ?? hostScope,
        };
        if (hostPresents) presentInHost(request);
        else presentManagedOneOffMachineFlow(request);
    }, [binding, serverId, initialConfiguration, onUse, choosesPreset, choosePreset, onConfigure, startsSession, input.allowPrewarm, hostPresents, presentInHost, hostScope, workflowName, renderWorkflowEndEffect]);
}

function useManagedMachineSelectionBinding(serverId: string | null, expectedAccountId?: string) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const differentAccount = binding !== null && expectedAccountId !== undefined && binding.accountId !== expectedAccountId;
    const { settings } = useManagedMachineCreationPreference(differentAccount ? null : binding, resolution);
    const creationEnabled = differentAccount ? false : settings;
    return { binding: creationEnabled === true && binding?.isCurrent() ? binding : null, creationEnabled };
}

/** Mounted only by an open creation-capable picker; Account opt-out precedes every preset read. */
export function ManagedMachineSelectionOffers(props: OffersProps) {
    const { binding, creationEnabled } = useManagedMachineSelectionBinding(props.serverId, props.expectedAccountId);
    React.useEffect(() => {
        if (creationEnabled !== true) props.onOffers(props.serverId, [], {
            state: creationEnabled === false ? 'unavailable' : 'pending', rowCount: 0 });
    }, [creationEnabled, props.serverId, props.onOffers]);
    if (!binding) return null;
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
        // A shared preset this Account can't open yet keeps its place, unavailable, with the reason on its row.
        describeUnopened: preset => describeManagedPresetUnopened(preset.reason),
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

function useCloudComputerPresetChoice(input: Pick<OffersProps, 'serverId' | 'onChoosePreset' | 'onUse' | 'onConfigure'> & Readonly<{
    binding: ServerCredentialAccountScopeBinding | null;
    homeId: string | null | undefined;
    offer: CloudComputerOffer | null;
    requestApproval: NonNullable<Parameters<typeof useMachinePresets>[1]>;
    configureFreshPreset?: (funding: CloudComputerFunding) => void;
}>) {
    const { serverId, binding, homeId, offer } = input;
    const making = React.useRef(false);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const make = async (binding: ServerCredentialAccountScopeBinding, funding: CloudComputerFunding): Promise<OpenedManagedMachinePresetV1 | null> => {
        const source = offer?.sources.find(candidate => candidate.team?.id === funding.teamId);
        if (!homeId || !source) return null;
        // The preset outlives today's list of sources, so a Team's always carries its name.
        const result = await createMachinePresetCollectionClient(binding.scope, homeId).saveDraft({ id: randomUUID(),
            owner: { kind: 'account', accountId: binding.accountId }, draft: { name: cloudComputerName(source), funding } },
            { onApprovalPending: approval => input.requestApproval(approval, serverId) });
        invalidateMachinePresets(serverId);
        if (result.kind === 'approval_pending') return null;
        if (result.kind === 'succeeded' && result.value.kind === 'saved') return result.value.preset;
        if (mounted.current && binding.isCurrent()) await presentPresetWriteFailure(result);
        return null;
    };
    const choose = useEventCallback(async (funding: CloudComputerFunding, existing: OpenedManagedMachinePresetV1 | null, poolId?: string) => {
        if (making.current || !binding?.isCurrent()) return;
        if (!existing && poolId === undefined && input.configureFreshPreset) {
            input.configureFreshPreset(funding);
            return;
        }
        making.current = true;
        try {
            // Creating the first encrypted Preset requires a key too. Leave the actual rental proof to Start.
            if (offer?.encrypted && !existing) {
                const [{ captureActionAccountTransport }, { hasActiveTerminalRecoveryKey }] = await Promise.all([
                    import('@/sync/ops/actions/actionAccountContext'),
                    import('@/auth/terminal/resolveProvisioningMaterial'),
                ]);
                const account = await captureActionAccountTransport(binding.scope);
                try {
                    if (!mounted.current || !binding.isCurrent()) return;
                    if (!hasActiveTerminalRecoveryKey(account.credentials)) {
                        Modal.alert(t('common.error'), t('machineSignIn.needsRecoveryKeyDevice'));
                        return;
                    }
                } finally {
                    account.dispose();
                }
            }
            const preset = existing ?? await make(binding, funding);
            // The picker was closed, or the Account changed, while the preset was made: nothing is chosen any more.
            if (!preset || !mounted.current || !binding.isCurrent()) return;
            input.onConfigure?.();
            if (input.onChoosePreset) { input.onChoosePreset(preset); return; }
            const plainBrokerOffer = funding.teamId !== undefined && offer?.providers?.some(({ signedTerms, sizes }) =>
                signedTerms?.entry.settings.rentalTeamId === funding.teamId && sizes?.includes(funding.size));
            input.onUse?.(createManagedMachineSelectionDraft({ deferredAuthorPreset: true,
                selection: { kind: 'preset', homeId: preset.homeId, id: preset.id, revision: preset.revision, ...(poolId ? { poolId } : {}) },
                presetContentOverride: { content: preset.recipientProjection.content },
                presetOrigin: { ...managedMachinePresetOrigin(preset, true, plainBrokerOffer), name: preset.name } }));
        } catch {
            if (mounted.current) Modal.alert(t('common.error'), t('cloudComputers.makeFailed'));
        } finally { making.current = false; }
    });
    return React.useCallback((funding: CloudComputerFunding, preset: OpenedManagedMachinePresetV1 | null, poolId?: string) => {
        fireAndForget(choose(funding, preset, poolId), { tag: 'ManagedMachineSelectionOffers.cloudComputer' });
    }, [choose]);
}

const NO_PRESET_HOMES: readonly string[] = Object.freeze([]);

/** The same Home offer and preset choice as the picker, for a plain personal schedule. */
export function usePersonalPlainCloudComputerOffer(serverId: string | null, onChoosePreset: ManagedPresetChoice) {
    const { binding } = useManagedMachineSelectionBinding(serverId);
    const { offer } = useCloudComputerOffer(binding);
    const currentServerId = binding?.scope.serverId ?? '';
    const homeId = binding ? getServerProfileById(currentServerId)?.serverIdentityId : null;
    const plainOffer = offer?.encrypted === false ? offer : null;
    const serverIds = React.useMemo(() => plainOffer && homeId ? [currentServerId] : NO_PRESET_HOMES,
        [plainOffer, homeId, currentServerId]);
    const approval = useActionApprovalContinuation({
        serverId: currentServerId, scopeKey: JSON.stringify([currentServerId, binding?.accountId, binding?.revision]),
        onExecuted: () => invalidateMachinePresets(currentServerId),
    });
    const presets = useMachinePresets(serverIds, approval.requestApproval);
    const choose = useCloudComputerPresetChoice({ serverId: currentServerId, binding, homeId, offer: plainOffer,
        onChoosePreset, requestApproval: approval.requestApproval });
    const availablePresets = presets.presetsByServerId[currentServerId];
    const select = React.useMemo(() => {
        if (!binding?.isCurrent() || !homeId || !plainOffer || !availablePresets) return null;
        return buildCloudComputerOffers({
            homeId, accountId: binding.accountId, offer: plainOffer, presets: availablePresets, personalOnly: true,
            homeName: resolveHomeDisplayLabel(getServerProfileById(currentServerId), currentServerId),
            projectTeamId: null, nowMs: Date.now(), onChoose: choose,
        }).find(row => !row.disabled && row.onSelect)?.onSelect ?? null;
    }, [binding, homeId, plainOffer, availablePresets, currentServerId, choose]);
    return { plain: plainOffer !== null, select };
}

/**
 * The cloud computers this Home provides, as offers of the same picker. Choosing one is the whole choice: the Account's
 * preset for that source of hours is made the first time and used again after that, and the start is its ordinary one.
 */
function useCloudComputerSelectionOffers(input: OffersProps & Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    homeId: string | null | undefined;
    presets: readonly ManagedMachinePresetListEntryV1[] | undefined;
    requestApproval: NonNullable<Parameters<typeof useMachinePresets>[1]>;
    configureFreshPreset?: (funding: CloudComputerFunding) => void;
}>) {
    const { binding, homeId, presets, serverId } = input;
    const phone = useDeviceType() === 'phone';
    const { offer, loading: offerLoading, failed, retry, readPending, readFailed } = useCloudComputerOffer(binding);
    const choosesPreset = input.onChoosePreset !== undefined;
    const separatesFreshPreset = input.configureFreshPreset !== undefined || input.acceptsPreset !== undefined;
    const running = useRunningCloudComputers(!separatesFreshPreset && offer?.sources.length ? serverId : null, binding.accountId);
    const router = useRouter();
    const runningNames = useMachineDisplayNamesById(running.map(computer => computer.enrolledMachineId), { serverId });
    const openRunning = useEventCallback((managedId: string) => {
        input.onConfigure?.();
        router.push(`/settings/machines/managed/${encodeURIComponent(managedId)}?serverId=${encodeURIComponent(serverId)}` as never);
    });
    // One source needs no order; with several the entries wait for the Project's Team instead of moving under the pointer.
    const project = useWorkProjectTeam(input.project, binding.scope, (offer?.sources.length ?? 0) > 1);
    const loading = offerLoading || project.loading;
    const choosePreset = useCloudComputerPresetChoice({ ...input, offer });
    const read = loading ? 'pending' as const : failed ? 'failed' as const : null;
    const offers = React.useMemo(() => !homeId ? NO_CLOUD_OFFERS : read ? [buildCloudComputerReadRow(homeId, read, retry)] : buildCloudComputerOffers({ homeId, offer: choosesPreset && offer?.encrypted ? null : offer, separatesFreshPreset, compact: phone, presets: presets ?? [],
        homeName: resolveHomeDisplayLabel(getServerProfileById(serverId), serverId), accountId: binding.accountId,
        projectTeamId: project.teamId, running, runningNames, onOpenRunning: openRunning, nowMs: Date.now(),
        partsFor: size => ({
            mark: <CloudComputerMark size={MANAGED_PROVISIONER_MARK_SIZE.rail} />,
            columns: phone ? <MachineSizeFact size={cloudComputerSizeFacts(size)} />
                : <MachineSizeColumns size={cloudComputerSizeFacts(size)} metrics={MACHINE_PICKER_METRICS} />,
        }),
        onChoose: choosePreset,
    }), [homeId, offer, presets, serverId, binding, project.teamId, read, retry, phone, choosePreset, running, runningNames, openRunning, choosesPreset, separatesFreshPreset]);
    const poolPresetId = input.poolPresetId;
    const poolOffer = React.useMemo(() => {
        if (!homeId || !poolPresetId || readPending || readFailed) return undefined;
        return buildCloudComputerOffers({
            homeId, poolPresetId, offer, presets: presets ?? [], accountId: binding.accountId,
            homeName: resolveHomeDisplayLabel(getServerProfileById(serverId), serverId),
            projectTeamId: null, nowMs: Date.now(), onChoose: choosePreset,
        }).find(row => row.presetId === poolPresetId);
    }, [homeId, poolPresetId, offer, presets, binding.accountId, serverId, readPending, readFailed, choosePreset]);
    return { offers, loading: loading || (poolPresetId !== undefined && readPending), poolOffer };
}

const NO_CLOUD_OFFERS: readonly ManagedMachineSelectionOffer[] = Object.freeze([]);

function CurrentManagedMachineSelectionOffers(props: OffersProps & Readonly<{ binding: ServerCredentialAccountScopeBinding }>) {
    const { binding } = props;
    const serverIds = React.useMemo(() => [props.serverId], [props.serverId]);
    const scopeKey = JSON.stringify([props.serverId, binding?.accountId, binding?.revision]);
    const approval = useActionApprovalContinuation({ serverId: props.serverId, scopeKey, onExecuted: () => {} });
    const presets = useMachinePresets(serverIds, approval.requestApproval);
    const state = presets.statesByServerId[props.serverId];
    const homeId = getServerProfileById(props.serverId)?.serverIdentityId;
    const initialConfiguration = React.useMemo(() => props.initialConfiguration ?? (
        props.selectedManagedMachine?.selection.homeId === homeId
            ? managedOneOffEditContinuation(props.selectedManagedMachine, props.serverId)
            : undefined
    ), [homeId, props.initialConfiguration, props.selectedManagedMachine, props.serverId]);
    const router = useRouter();
    const openApproval = () => router.push(buildApprovalHref(approval.approvalId!, props.serverId) as never);
    useCurrentUiContextLocalCommands(approval.approvalId ? [{
        key: 'approval.open', title: t('approvals.details'), invoke: openApproval,
    }] : [], { foregroundOverlay: props.currentUiContextForegroundOverlay, contextKey: scopeKey });
    const onUse: ManagedMachineUse | undefined = props.expectedAccountId === undefined
        ? props.onUse : (draft, options) => props.onUse?.(draft, options, props.serverId);
    const workflowReview = React.useContext(WorkflowMachinePresetReviewContext);
    const configure = useManagedMachineConfigurator({ serverId: props.serverId, binding,
        initialConfiguration, onUse, onChoosePreset: props.onChoosePreset, onConfigure: props.onConfigure, startsSession: props.startsSession, allowPrewarm: props.allowPrewarm,
        presentConfiguration: props.presentConfiguration, workflowName: workflowReview?.name, renderWorkflowEndEffect: workflowReview?.renderEndEffect });
    const held = presets.presetsByServerId[props.serverId];
    const { acceptsPreset } = props;
    const listed = React.useMemo(() => acceptsPreset ? held?.filter(preset => isOpenedManagedMachinePresetV1(preset) && acceptsPreset(preset)) : held,
        [held, acceptsPreset]);
    const allOffers = useManagedMachineSelectionOffers({ homeId, binding, serverId: props.serverId, presets: listed, configure });
    const choosesPreset = props.onChoosePreset !== undefined;
    const workflowAuthoring = choosesPreset && workflowReview !== undefined;
    const cloud = useCloudComputerSelectionOffers({ ...props, onUse, homeId, presets: listed,
        requestApproval: approval.requestApproval,
        ...(workflowAuthoring ? { configureFreshPreset: funding => configure(null, { funding }) } : {}) });
    const offers = React.useMemo(() => {
        const all = [...cloud.offers, ...(choosesPreset && !workflowAuthoring ? allOffers.filter(offer => offer.kind === 'preset') : allOffers)];
        if (!acceptsPreset) return all;
        const awaitsCloudRead = listed?.some(preset => isOpenedManagedMachinePresetV1(preset) && preset.funding?.kind === 'home') === true;
        return all.filter(offer => offer.read ? awaitsCloudRead : offer.presetId !== undefined);
    }, [allOffers, choosesPreset, workflowAuthoring, cloud.offers, acceptsPreset, listed]);
    React.useEffect(() => { props.onOffers(props.serverId, offers, {
        state: !binding?.isCurrent() || cloud.loading || state?.loading !== false || !!state?.error ? 'pending' : 'available', rowCount: offers.length,
    }, cloud.poolOffer); }, [offers, binding, cloud.loading, cloud.poolOffer, state?.loading, state?.error, props.serverId, props.onOffers]);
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
