import * as React from 'react';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { Pressable, View } from 'react-native';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useIsFocused } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isMachinePoolPresetMemberV1, type MachinePoolAudienceV1, type MachinePoolMemberEligibilityV1, type MachinePoolMemberInputV1, type MachinePoolMemberStateV1, type MachinePoolMemberV1, type MachinePoolPresetMemberInputV1, type MachinePoolRoutingV1, type MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { Text, TextInput } from '@/components/ui/text/Text';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import type { PageHeaderPrimaryAction } from '@/components/ui/layout/PageHeader';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import type { StatusPillVariant } from '@/components/ui/status/StatusPill';
import { SELECTION_LIST_MODAL_MAX_HEIGHT, SELECTION_LIST_MODAL_CARD_SCROLL, SelectionList, resolveSelectionListModalHeightBehavior, type SelectionListStep } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useMachineListForServer, useMachinePoolLoadLimitsSupported, useStorage } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerCredentialAccountScopeBinding, useServerCredentialAccountScopeDisplayBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { resolveMachinePickerPresence } from '@/sync/domains/machines/identity/resolveMachinePickerPresence';
import { createMachinePool, deleteMachinePool, getMachinePoolMemberEligibility, MachinePoolActionApprovalPendingError, updateMachinePool, type MachinePoolCreateOperation } from '@/sync/ops/machinePools';
import { useMachinePoolProjections, type MachinePoolProjection } from '@/sync/engine/machines/useMachinePoolProjections';
import { MachinePoolActionError } from '@/sync/api/machines/machinePoolActions';
import { randomUUID } from '@/platform/randomUUID';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { invalidateMachinePoolProjection } from '@/sync/engine/machines/machinePoolProjection';
import { describeMachinePoolAvailability, resolveMachinePoolMemberLabels } from '@/components/machines/pools/machinePoolRowPresentation';
import { createMachinePoolEditorTierState, machinePoolMemberId, machinePoolMemberInput, isMachinePoolHomeOffline, isMachinePoolRefreshFailed, moveMachinePoolEditorTier, normalizeMachinePoolEditorMembers, normalizeMachinePoolEditorTierState } from './machinePoolEditorModel';
import { useApprovalArtifact } from '@/components/approvals/useApprovalArtifact';
import { useMachinesSettingsGroups } from '../machinesSettingsViewModel';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { restoreFocusToBestTarget, useRetargetNavigationFocusReturnIntent } from '@/keyboard/focusReturn';
import {
    machinePoolSettingsRowTestId,
    resolveMachinePoolDeleteFocusTargetTestId,
} from '../sections/MachinePoolsSection';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { isApprovalRequestV2InFlightStatus } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { ManagedFieldRow } from '../managed/MachinePresetDetail';
import { useMachinePresets } from '../managed/useMachinePresets';
import { ManagedPresetMark, MANAGED_PROVISIONER_MARK_SIZE } from '../managed/useManagedProvisionerPresentation';
import { describeManagedPresetOffer, describeManagedPresetSize } from '../managed/managedConfigurationPresentation';
import { isLocalSandboxProvisioner } from '../managed/managedProvisionerKind';
import { hasOpenedManagedMachinePresetCreationV1, isOpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { MachinePoolPresetMemberSheet } from './MachinePoolPresetMemberSheet';
import { canKeepPoolPresetReady, describeKeepReadyCost, missingKeepReadyStarts, startKeepReadyComputers } from './machinePoolKeepReady';
import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { describeManagedCreationFailureCode } from '../managed/managedCreationPresentation';
import { formatCloudComputerHoursReset, readCloudComputerAsleepHours, type CloudComputerFunding } from '../managed/cloudComputerPresentation';
import { useCloudComputerOffer } from '../managed/useCloudComputerOffer';
import { readManagedMachineInventoryOnce, useManagedMachineInventory } from '../managed/useManagedMachineInventory';
import { useManagedMachineStartOffer } from '../managed/useManagedMachineStartOffer';

type Draft = Readonly<{ name: string; description: string; audience: MachinePoolAudienceV1; routing: MachinePoolRoutingV1; members: readonly MachinePoolMemberInputV1[]; tierCount: number;
    /** The limits as typed; empty means each machine's own limit. */
    maximumCpuBusyPercent: string; minimumFreeMemoryPercent: string }>;
type LoadLimit = 'maximumCpuBusyPercent' | 'minimumFreeMemoryPercent';
const LOAD_LIMITS: readonly LoadLimit[] = ['maximumCpuBusyPercent', 'minimumFreeMemoryPercent'];
/** `null` is each machine's own limit; `undefined` is not a whole percentage from 1 to 100. */
const readLoadLimit = (typed: string): number | null | undefined => {
    const text = typed.trim();
    if (!text) return null;
    const value = /^\d+$/.test(text) ? Number(text) : 0;
    return value >= 1 && value <= 100 ? value : undefined;
};
const draftFromView = (view: MachinePoolViewV1 | null): Draft => {
    const tierState = createMachinePoolEditorTierState(view?.pool.members.map(machinePoolMemberInput) ?? []);
    return { name: view?.pool.name ?? '', description: view?.pool.description ?? '', audience: view?.pool.audience ?? { kind: 'private' }, routing: view?.pool.routing ?? 'least_busy', ...tierState,
        maximumCpuBusyPercent: String(view?.pool.maximumCpuBusyPercent ?? ''), minimumFreeMemoryPercent: String(view?.pool.minimumFreeMemoryPercent ?? '') };
};
const single = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] ?? '' : value ?? '';
const NO_MACHINES: readonly Machine[] = [];
const MORE_TEAMS = '__more_teams__';
const tierLabel = (tier: number) => tier === 0 ? t('machinePools.primary') : t('machinePools.fallback', { number: tier });

type KeepReadyShortfall = Readonly<{
    refusal?: string;
    funding?: CloudComputerFunding;
    existing?: ManagedMachineV1;
}>;

function MachinePoolPresetItem({ shortfall, binding, generalOffer, subtitle, accessibilityLabel, ...item }: React.ComponentProps<typeof Item> & Readonly<{
    shortfall?: KeepReadyShortfall;
    binding: ServerCredentialAccountScopeBinding | null;
    generalOffer: CloudComputerOfferV1 | null;
}>) {
    const { refusal, existing, funding } = shortfall ?? {};
    const { blockedWake } = useManagedMachineStartOffer(binding, refusal ? null : existing ?? null, funding ?? null);
    const hoursUsedUp = existing
        ? blockedWake?.kind === 'hoursUsedUp'
        : readCloudComputerAsleepHours(funding ?? null, generalOffer) === 'usedUp';
    const reason = refusal ?? (blockedWake?.kind === 'acquisition_disabled'
        ? describeManagedAcquisitionRefusal(blockedWake.kind)
        : hoursUsedUp ? t('cloudComputers.noneUntil', { date: formatCloudComputerHoursReset(Date.now()) }) : null);
    return <Item {...item}
        subtitle={reason ? [subtitle, reason].join(' · ') : subtitle}
        accessibilityLabel={reason ? [accessibilityLabel, reason].join('. ') : accessibilityLabel}
    />;
}

function MachinePoolSelectionListModalContent(props: Readonly<{
    testID: string;
    listAccessibilityLabel: string;
    rootStep: SelectionListStep;
    onSelect(optionId: string): void;
    onClose(): void;
}>) {
    return <SelectionList
        testID={props.testID}
        rootStep={props.rootStep}
        selectedOptionId={null}
        listAccessibilityLabel={props.listAccessibilityLabel}
        maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
        heightBehavior={resolveSelectionListModalHeightBehavior()}
        keyboardHintsEnabled
        onRequestClose={props.onClose}
        onSelect={(optionId) => {
            props.onSelect(optionId);
            props.onClose();
        }}
    />;
}

function memberStatusPresentation(state: MachinePoolMemberStateV1): Readonly<{
    label: string;
    variant: StatusPillVariant;
}> {
    if (state === 'connected') return { label: t('status.online'), variant: 'success' };
    if (state === 'offline') return { label: t('status.offline'), variant: 'warning' };
    if (state === 'revoked') return { label: t('machinePools.memberRevoked'), variant: 'danger' };
    if (state === 'replaced') return { label: t('machinePools.memberReplaced'), variant: 'danger' };
    if (state === 'temporary') return { label: t('machinePools.memberTemporary'), variant: 'danger' };
    return { label: t('machinePools.unavailable'), variant: 'neutral' };
}

type MachinePoolEditorScreenProps = Readonly<{ serverId: string; poolId?: string | null }>;
type MachinePoolEditorContentProps = MachinePoolEditorScreenProps & Readonly<{
    machines: readonly Machine[];
    machineListStatus: 'idle' | 'loading' | 'signedOut' | 'error';
    poolProjection: MachinePoolProjection | null;
}>;

/**
 * Account identity belongs to the canonical Pool projection. Keying the stateful aggregate editor
 * here withdraws every private draft/ref/approval lifetime as soon as that owner publishes an
 * unbound or replacement Account, without teaching Settings how credentials are observed.
 */
export function useMachinePoolEditorServerStatus(serverId: string): 'idle' | 'loading' | 'signedOut' | 'error' {
    const machineListStatusScope = React.useMemo(
        () => ({ machineListStatusByServerId: serverId ? [serverId] : [] }),
        [serverId],
    );
    return useStorage(
        React.useCallback(
            (state) => state.machineListStatusByServerId?.[serverId] ?? 'idle',
            [serverId],
        ),
        machineListStatusScope,
    );
}

export function MachinePoolEditorScreen(props: MachinePoolEditorScreenProps) {
    const serverMachines = useMachineListForServer(props.serverId);
    const machines = serverMachines ?? NO_MACHINES;
    const machineListStatus = useMachinePoolEditorServerStatus(props.serverId);
    const poolScopes = React.useMemo(
        () => props.serverId ? [{ serverId: props.serverId, machines }] : [],
        [machines, props.serverId],
    );
    const poolProjection = useMachinePoolProjections(poolScopes)[0] ?? null;
    // Keep the draft across refreshes of its Home, Account and pool identity.
    const { displayBinding } = useServerCredentialAccountScopeDisplayBinding(props.serverId);
    return <MachinePoolEditorContent
        key={JSON.stringify([props.serverId, displayBinding?.scope.accountId, props.poolId || null])}
        {...props}
        machines={machines}
        machineListStatus={machineListStatus}
        poolProjection={poolProjection}
    />;
}

function MachinePoolEditorContent(props: MachinePoolEditorContentProps) {
    const router = useRouter(); const navigation = useNavigation(); const { theme } = useUnistyles();
    const isFocused = useIsFocused();
    const { machines, machineListStatus, poolProjection } = props;
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const presenceNowMs = useMachinePresenceNowMs(machines);
    const reachabilityRevision = useMachineReachabilityRevision(binding?.scope != null, binding?.scope ?? undefined);
    const isNew = !props.poolId;
    const lifetimeCurrentRef = React.useRef(true);
    React.useLayoutEffect(() => {
        lifetimeCurrentRef.current = true;
        return () => { lifetimeCurrentRef.current = false; };
    }, []);
    // The projection owner is the only place that decides feature enablement and
    // whether a list is hydrated. Preserve a null loading marker for an enabled
    // Home whose first list has not arrived, while a settled disabled feature is
    // represented by an empty list so an old route cannot remain editable.
    const pools = poolProjection === null
        ? null
        : poolProjection.featureStatus === 'disabled'
            ? []
            : poolProjection.featureEnabled
                ? (poolProjection.ready || poolProjection.pools.length > 0 ? poolProjection.pools : null)
                : (poolProjection.pools.length > 0 ? poolProjection.pools : null);
    const existing = pools?.find((item) => item.pool.id === props.poolId) ?? null;
    const createOperation = React.useRef<MachinePoolCreateOperation>({ poolId: isNew ? randomUUID() : '' });
    const [draft, setDraft] = React.useState<Draft>(() => draftFromView(existing));
    // The saved values the draft is compared with: Save waits for a change, Create for a name.
    const [baseline, setBaseline] = React.useState<Draft>(() => draftFromView(existing));
    const teams = useTeamsDirectory({ serverIds: [props.serverId], enabled: poolProjection?.featureEnabled === true });
    const selectedTeamId = draft.audience.kind === 'team' ? draft.audience.teamId : '';
    const audienceChoices = [
        { id: '', title: t('machinePresets.ownerPersonal') },
        ...teams.rows.filter(row => row.team.capabilities.manageSettings || row.team.id === selectedTeamId)
            .map(row => ({ id: row.team.id, title: row.team.name })),
        ...(selectedTeamId && !teams.rows.some(row => row.team.id === selectedTeamId)
            ? [{ id: selectedTeamId, title: t('machinePools.teamAudience') }] : []),
        ...(teams.hasMore ? [{ id: MORE_TEAMS, title: t('machinePresets.moreTeams') }] : []),
    ];
    // A new pool's draft row in the Machines collection shows its name as it is typed.
    const { publish: publishMachinePoolDraftTitle } = useCollectionDraftTitle();
    React.useEffect(() => {
        if (!isNew) return;
        publishMachinePoolDraftTitle(draft.name);
    }, [draft.name, isNew, publishMachinePoolDraftTitle]);
    React.useEffect(() => () => {
        if (isNew) publishMachinePoolDraftTitle('');
    }, [isNew, publishMachinePoolDraftTitle]);
    const [saving, setSaving] = React.useState(false);
    const dirty = !sameStrictJsonValue(draft, baseline);
    const loadLimitsSupported = useMachinePoolLoadLimitsSupported(props.serverId);
    const loadLimitsInvalid = loadLimitsSupported && LOAD_LIMITS.some(limit => readLoadLimit(draft[limit]) === undefined);
    const leave = React.useCallback(() => safeRouterBack({ router, navigation, fallbackHref: '/settings/machines' }), [router, navigation]);
    const captureDecisionCurrentness = React.useCallback(() => () => lifetimeCurrentRef.current, []);
    const { requestLeave, allowSavedNavigation } = useUnsavedDraftNavigationGuard({
        navigation,
        focused: isFocused,
        isDirty: dirty,
        onLeave: leave,
        captureDecisionCurrentness,
        tag: 'MachinePoolEditorScreen.beforeRemove',
    });
    const [error, setError] = React.useState<string | Readonly<{ code: 'pool_not_found' }> | null>(null);
    const [loadingEligibility, setLoadingEligibility] = React.useState(false);
    const [approvalId, setApprovalId] = React.useState<string | null>(null);
    const {
        artifact: approvalArtifact,
        isLoading: approvalArtifactLoading,
        error: approvalArtifactError,
    } = useApprovalArtifact({ artifactId: approvalId, serverId: props.serverId });
    const approvalStatus = approvalArtifact?.header?.approvalStatus;
    const approvalPending = approvalId !== null && (
        approvalArtifactLoading || isApprovalRequestV2InFlightStatus(approvalStatus)
    );
    const retargetNavigationFocusReturn = useRetargetNavigationFocusReturnIntent();
    const pendingDeleteFocusTargetRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (approvalId && approvalStatus === 'executed' && isFocused) {
            const nextFocusTarget = pendingDeleteFocusTargetRef.current;
            if (nextFocusTarget && props.poolId) {
                retargetNavigationFocusReturn(
                    machinePoolSettingsRowTestId(props.serverId, props.poolId),
                    nextFocusTarget,
                );
            }
            allowSavedNavigation();
            router.dismissTo('/settings/machines');
        }
    }, [allowSavedNavigation, approvalId, approvalStatus, isFocused, props.poolId, props.serverId, retargetNavigationFocusReturn, router]);
    const [invalidMemberIds, setInvalidMemberIds] = React.useState<ReadonlySet<string>>(() => new Set());
    const [conflict, setConflict] = React.useState<MachinePoolViewV1 | null | undefined>(undefined);
    const memberPickerModalIdRef = React.useRef<string | null>(null);
    const loadedRevisionRef = React.useRef(existing?.pool.revision ?? null);
    const nameInputRef = React.useRef<React.ComponentRef<typeof TextInput>>(null);
    const memberRowRefsByMachineIdRef = React.useRef(
        new Map<string, React.RefObject<React.ComponentRef<typeof Pressable> | null>>(),
    );
    const getMemberRowRef = React.useCallback((machineId: string) => {
        const existingRef = memberRowRefsByMachineIdRef.current.get(machineId);
        if (existingRef) return existingRef;
        const createdRef: React.RefObject<React.ComponentRef<typeof Pressable> | null> = { current: null };
        memberRowRefsByMachineIdRef.current.set(machineId, createdRef);
        return createdRef;
    }, []);
    React.useEffect(() => {
        if (existing && loadedRevisionRef.current === null) { loadedRevisionRef.current = existing.pool.revision; setDraft(draftFromView(existing)); setBaseline(draftFromView(existing)); }
    }, [existing]);
    const homeOffline = isMachinePoolHomeOffline(machineListStatus)
        || isMachinePoolHomeOffline(poolProjection?.status ?? 'loading');
    // A Pool-list failure is not an offline Home and leaves CAS-protected editing reachable. A
    // feature-discovery failure still fails write authority closed, while retaining readable rows
    // and using the same canonical refresh owner.
    const refreshFailed = !homeOffline
        && (poolProjection?.featureStatus === 'error'
            || isMachinePoolRefreshFailed(poolProjection?.status ?? 'loading'));
    const [retrying, setRetrying] = React.useState(false);
    const retryRefresh = React.useCallback(async () => {
        if (retrying) return;
        setRetrying(true);
        try {
            await invalidateMachinePoolProjection(props.serverId, { forceFeatures: true });
        } catch {
            // The projection owner records the failed status; the row above already says so.
        } finally {
            if (lifetimeCurrentRef.current) setRetrying(false);
        }
    }, [props.serverId, retrying]);
    const featurePending = poolProjection === null || poolProjection.featureStatus === 'loading';
    const waitingForExisting = !isNew && pools === null && !featurePending && !refreshFailed;
    const existingMissing = (error !== null && typeof error !== 'string') || (!isNew && pools !== null && !existing);
    const featureUnavailable = poolProjection?.ready === true && !poolProjection.featureEnabled;
    // A direct route must never turn an unknown, malformed, or disabled feature decision into
    // write authority. The shared projection is the decision owner; the editor only consumes its
    // positive enabled result.
    const waitingForFeature = (featurePending || (isNew && pools === null)) && !homeOffline && !refreshFailed;
    const formDisabled = saving
        || loadingEligibility
        || approvalPending
        || homeOffline
        || !poolProjection?.featureEnabled
        || waitingForExisting
        || existingMissing
        || existing?.access?.canManage === false;
    const availableMachines = React.useMemo(() => {
        const memberIds = new Set(draft.members.map(machinePoolMemberId));
        // A machine this pool started comes and goes with its preset, so it isn't offered as one of your own.
        const started = new Set(existing?.pool.members.flatMap(member => isMachinePoolPresetMemberV1(member)
            ? member.machines.map(machine => machine.machineId) : []));
        return machines.filter(machine => !memberIds.has(machine.id) && !started.has(machine.id));
    }, [draft.members, existing, machines]);
    const presetServerIds = React.useMemo(() => poolProjection?.featureEnabled ? [props.serverId] : [], [poolProjection?.featureEnabled, props.serverId]);
    const presetRead = useMachinePresets(presetServerIds);
    const presets = React.useMemo(() => new Map((presetRead.presetsByServerId[props.serverId] ?? []).flatMap(preset =>
        isOpenedManagedMachinePresetV1(preset) && preset.archivedAt === undefined
            && (hasOpenedManagedMachinePresetCreationV1(preset) || preset.funding?.kind === 'home')
            ? [[preset.id, preset] as const] : [])), [presetRead.presetsByServerId, props.serverId]);
    const availablePresets = React.useMemo(() => {
        const memberIds = new Set(draft.members.map(machinePoolMemberId));
        return [...presets.values()].filter(preset => !memberIds.has(preset.id));
    }, [draft.members, presets]);
    const [memberEligibility, setMemberEligibility] = React.useState<readonly MachinePoolMemberEligibilityV1[]>([]);
    // Saved members carry the state the server reports, which names a member this Home no longer lists.
    const orderedMembers = React.useMemo(() => {
        const savedById = new Map(existing?.pool.members.map((saved) => [machinePoolMemberId(saved), saved] as const));
        const startedBy = (saved: MachinePoolMemberV1 | undefined) => saved && isMachinePoolPresetMemberV1(saved) ? saved.machines : [];
        const labels = resolveMachinePoolMemberLabels(draft.members.flatMap((member) => {
            const saved = savedById.get(machinePoolMemberId(member));
            if (isMachinePoolPresetMemberV1(member)) return [...startedBy(saved)];
            return [{ machineId: member.machineId, state: saved && !isMachinePoolPresetMemberV1(saved) ? saved.state : undefined }];
        }), machines);
        return draft.members
            .map((member) => {
                const id = machinePoolMemberId(member);
                const saved = savedById.get(id);
                const started = startedBy(saved);
                const readyCount = started.filter(machine => machine.state === 'connected').length;
                const keepReadyTarget = isMachinePoolPresetMemberV1(member) && member.enabled ? member.keepReadyMachines ?? 0 : 0;
                return {
                    member, id,
                    label: isMachinePoolPresetMemberV1(member)
                        ? presets.get(id)?.name ?? t('machinePools.presetMember') : labels.get(id) ?? id,
                    savedState: saved && !isMachinePoolPresetMemberV1(saved) ? saved.state : undefined,
                    started: started.map((machine) => ({ ...machine, label: labels.get(machine.machineId) ?? machine.machineId })),
                    readyCount, keepReadyTarget,
                };
            })
            // The machines you own are used before machines started from a preset, so they are listed first.
            .sort((a, b) => a.member.priorityTier - b.member.priorityTier
                || Number(isMachinePoolPresetMemberV1(a.member)) - Number(isMachinePoolPresetMemberV1(b.member))
                || a.label.localeCompare(b.label)
                || a.id.localeCompare(b.id));
    }, [draft.members, existing, machines, presets]);
    const shortKeepReadyRows = React.useMemo(() => orderedMembers.filter(({ id, readyCount, keepReadyTarget }) =>
        readyCount < keepReadyTarget && !invalidMemberIds.has(id)), [invalidMemberIds, orderedMembers]);
    const readManagedShortfalls = shortKeepReadyRows.some(({ started }) => started.some(machine => machine.state === 'offline'));
    const { machinesByEnrolledMachineIdByServerId } = useManagedMachineInventory(readManagedShortfalls ? presetServerIds : []);
    const managedByEnrolledId = machinesByEnrolledMachineIdByServerId[props.serverId];
    const shortfalls = new Map(shortKeepReadyRows.map(({ id, started }) => {
        const stopped = started.flatMap(machine => {
            const managed = machine.state === 'offline' ? managedByEnrolledId?.[machine.machineId] : undefined;
            return managed ? [managed] : [];
        });
        const refusal = stopped.map(machine => {
            const code = machine.startRefusal ?? machine.homeCreation?.errorCode;
            return code ? describeManagedAcquisitionRefusal(code) ?? describeManagedCreationFailureCode({ code }) : undefined;
        }).find(Boolean);
        const funding = presets.get(id)?.funding;
        const existing = stopped.find(machine => machine.allocation === 'bound');
        return [id, { refusal, funding: funding?.kind === 'home' ? funding : undefined, existing }] as const;
    }));
    const { offer: generalOffer } = useCloudComputerOffer(binding, {
        enabled: [...shortfalls.values()].some(({ refusal, funding, existing }) => !refusal && funding && !existing),
    });
    React.useEffect(() => {
        const firstInvalid = orderedMembers.find(({ id }) => invalidMemberIds.has(id));
        if (!firstInvalid) return;
        restoreFocusToBestTarget(getMemberRowRef(firstInvalid.id));
    }, [getMemberRowRef, invalidMemberIds, orderedMembers]);
    const openPresetSheetRef = React.useRef<(member: MachinePoolPresetMemberInputV1) => void>(() => {});
    const buildMemberPickerStep = React.useCallback((eligibility: readonly MachinePoolMemberEligibilityV1[]): SelectionListStep => {
        const eligibilityById = new Map(eligibility.map(decision => [decision.machineId, decision]));
        const labels = resolveMachinePoolMemberLabels(availableMachines.map(machine => ({ machineId: machine.id })), machines);
        return {
            id: 'machine-pool-members',
            inputPlaceholder: t('settingsMachines.searchPlaceholder'),
            emptyStateLabel: t('machinePools.noMachines'),
            sections: [...(availableMachines.length === 0 ? [] : [{
                kind: 'static' as const,
                id: 'machines',
                ...(availablePresets.length > 0 ? { title: t('machinePools.machinesSection') } : {}),
                options: availableMachines.map((machine) => {
                    const label = labels.get(machine.id) ?? machine.id;
                    const presence = resolveMachinePickerPresence(machine, presenceNowMs, binding?.isCurrent() ? binding.scope : null);
                    const status = presence.status === 'online' ? t('status.online') : presence.status === 'offline' ? t('status.offline') : t('common.unknown');
                    const decision = eligibilityById.get(machine.id);
                    const subtitle = decision?.eligible === true ? status
                        : decision?.eligible === false
                            ? decision.reason === 'not_owned_or_missing' ? t('machinePools.memberNotOwned') : memberStatusPresentation(decision.reason).label
                            : t('machinePools.unavailable');
                    return {
                        id: machine.id,
                        testID: `settings.machinePools.editor.memberPicker.${machine.id}`,
                        label,
                        subtitle,
                        accessibilityLabel: `${label}. ${subtitle}`,
                        disabled: decision?.eligible !== true,
                    };
                }),
            }]), ...(availablePresets.length === 0 ? [] : [{
                kind: 'static' as const,
                id: 'presets',
                title: t('machinePresets.short'),
                options: availablePresets.map((preset) => ({
                    id: preset.id,
                    testID: `settings.machinePools.editor.memberPicker.${preset.id}`,
                    label: preset.name,
                    subtitle: describeManagedPresetOffer(preset),
                    icon: <ManagedPresetMark serverId={props.serverId} accountScope={binding?.scope} preset={preset} size={MANAGED_PROVISIONER_MARK_SIZE.rail} />,
                })),
            }])],
        };
    }, [availableMachines, availablePresets, machines, binding, presenceNowMs, props.serverId, reachabilityRevision]);
    const memberPickerStep = React.useMemo(() => buildMemberPickerStep(memberEligibility), [buildMemberPickerStep, memberEligibility]);
    const closeMemberPicker = React.useCallback(() => {
        if (!memberPickerModalIdRef.current) return;
        Modal.hide(memberPickerModalIdRef.current);
        memberPickerModalIdRef.current = null;
    }, []);
    const eligibilityCacheRef = React.useRef<Readonly<{ key: string; eligibility: readonly MachinePoolMemberEligibilityV1[] }> | null>(null);
    const openMemberPicker = React.useCallback(async (priorityTier: number) => {
        if (formDisabled || availableMachines.length + availablePresets.length === 0) return;
        closeMemberPicker();
        const machineIds = availableMachines.map(machine => machine.id);
        const cacheKey = `${props.serverId}\u0000${machineIds.join('\u0000')}`;
        const showModal = (eligibility: readonly MachinePoolMemberEligibilityV1[]) => {
            setMemberEligibility(eligibility);
            memberPickerModalIdRef.current = Modal.show({
                component: MachinePoolSelectionListModalContent,
                props: {
                    testID: 'settings.machinePools.editor.memberPicker',
                    listAccessibilityLabel: t('machinePools.addMachines'),
                    rootStep: buildMemberPickerStep(eligibility),
                    onSelect: (id: string) => {
                        const preset = presets.get(id);
                        const member: MachinePoolMemberInputV1 = preset ? {
                            presetId: id, priorityTier, enabled: true, maximumMachines: 1,
                            // About one Session per core, when the preset says its size.
                            sessionsPerMachine: preset.launch !== undefined && isLocalSandboxProvisioner(preset.launch.provider) ? 1
                                : Math.max(1, Math.floor(describeManagedPresetSize(preset)?.cpuCores ?? 2)),
                        } : { machineId: id, priorityTier, enabled: true };
                        setDraft((current) => current.members.some((item) => machinePoolMemberId(item) === id) ? current : ({
                            ...current,
                            ...normalizeMachinePoolEditorTierState([...current.members, member], current.tierCount),
                        }));
                        // How many it may start is the one thing to decide about a preset, so its limits follow at once.
                        if (isMachinePoolPresetMemberV1(member)) openPresetSheetRef.current(member);
                    },
                },
                chrome: {
                    kind: 'card',
                    title: t('machinePools.addMachines'),
                    testID: 'settings.machinePools.editor.memberPicker.modal',
                    ...SELECTION_LIST_MODAL_CARD_SCROLL,
                },
                closeOnBackdrop: true,
            });
        };
        if (machineIds.length === 0) { showModal([]); return; }
        if (eligibilityCacheRef.current?.key === cacheKey) {
            setError(null);
            showModal(eligibilityCacheRef.current.eligibility);
            return;
        }
        setLoadingEligibility(true);
        setError(null);
        try {
            const eligibility = await getMachinePoolMemberEligibility(props.serverId, machineIds);
            if (!lifetimeCurrentRef.current) return;
            eligibilityCacheRef.current = { key: cacheKey, eligibility };
            showModal(eligibility);
        } catch {
            if (lifetimeCurrentRef.current) setError(t('machinePools.refreshFailed'));
        } finally {
            if (lifetimeCurrentRef.current) setLoadingEligibility(false);
        }
    }, [availableMachines, availablePresets, buildMemberPickerStep, closeMemberPicker, formDisabled, presets, props.serverId]);
    React.useEffect(() => {
        if (memberPickerModalIdRef.current) Modal.update(memberPickerModalIdRef.current, { rootStep: memberPickerStep });
    }, [memberPickerStep]);
    React.useEffect(() => closeMemberPicker, [closeMemberPicker]);
    const updateMember = React.useCallback((id: string, change: (member: MachinePoolMemberInputV1) => MachinePoolMemberInputV1) =>
        setDraft((current) => ({ ...current, members: current.members.map((member) => machinePoolMemberId(member) === id ? change(member) : member) })), []);
    /**
     * Moving the last member out of an intermediate tier renumbers the remaining tiers right away,
     * so the visible structure is always the one Save will persist.
     */
    const moveMember = React.useCallback((id: string, priorityTier: number) => setDraft((current) => ({
        ...current,
        ...normalizeMachinePoolEditorTierState(
            current.members.map((member) => machinePoolMemberId(member) === id ? { ...member, priorityTier } : member),
            current.tierCount,
        ),
    })), []);
    const removeMember = React.useCallback((id: string) => setDraft((current) => ({
        ...current,
        ...normalizeMachinePoolEditorTierState(current.members.filter((item) => machinePoolMemberId(item) !== id), current.tierCount),
    })), []);
    const memberActionsModalIdRef = React.useRef<string | null>(null);
    const closeMemberActions = React.useCallback(() => {
        if (!memberActionsModalIdRef.current) return;
        Modal.hide(memberActionsModalIdRef.current);
        memberActionsModalIdRef.current = null;
    }, []);
    React.useEffect(() => closeMemberActions, [closeMemberActions]);
    /**
     * Tier placement and removal share one labeled action list per member instead of stacking a
     * control row under every machine. Tiers are named destinations, so nothing implies an order
     * inside a tier, and every option carries the machine it acts on.
     */
    const openMemberActions = React.useCallback((member: MachinePoolMemberInputV1, machineLabel: string) => {
        if (formDisabled) return;
        if (isMachinePoolPresetMemberV1(member)) { openPresetSheetRef.current(member); return; }
        closeMemberActions();
        const otherTiers = Array.from({ length: draft.tierCount }, (_, tier) => tier)
            .filter((tier) => tier !== member.priorityTier);
        const rootStep: SelectionListStep = {
            id: 'machine-pool-member-actions',
            sections: [
                ...(otherTiers.length > 0 ? [{
                    kind: 'static' as const,
                    id: 'tiers',
                    title: t('machinePools.moveTo'),
                    options: otherTiers.map((tier) => ({
                        id: `tier:${tier}`,
                        testID: `settings.machinePools.editor.member.${member.machineId}.tier.${tier}`,
                        label: tierLabel(tier),
                        accessibilityLabel: `${t('machinePools.moveTo')} ${tierLabel(tier)}. ${machineLabel}`,
                    })),
                }] : []),
                {
                    kind: 'static' as const,
                    id: 'membership',
                    options: [{
                        id: member.enabled ? 'pause' : 'resume',
                        testID: `settings.machinePools.editor.member.${member.machineId}.${member.enabled ? 'pause' : 'resume'}`,
                        label: member.enabled ? t('machinePools.pauseMember') : t('machinePools.resumeMember'),
                        accessibilityLabel: `${member.enabled ? t('machinePools.pauseMember') : t('machinePools.resumeMember')}. ${machineLabel}`,
                    }, {
                        id: 'remove',
                        testID: `settings.machinePools.editor.member.${member.machineId}.remove`,
                        label: t('machinePools.removeMember'),
                        accessibilityLabel: `${t('machinePools.removeMember')}. ${machineLabel}`,
                    }],
                },
            ],
        };
        memberActionsModalIdRef.current = Modal.show({
            component: MachinePoolSelectionListModalContent,
            props: {
                testID: `settings.machinePools.editor.memberActions.${member.machineId}`,
                listAccessibilityLabel: machineLabel,
                rootStep,
                onSelect: (optionId: string) => {
                    if (optionId === 'pause' || optionId === 'resume') {
                        updateMember(member.machineId, (item) => ({ ...item, enabled: optionId === 'resume' }));
                        return;
                    }
                    if (optionId === 'remove') {
                        removeMember(member.machineId);
                        return;
                    }
                    const tier = Number.parseInt(optionId.slice('tier:'.length), 10);
                    if (Number.isInteger(tier)) moveMember(member.machineId, tier);
                },
            },
            chrome: {
                kind: 'card',
                title: machineLabel,
                testID: 'settings.machinePools.editor.memberActions.modal',
                ...SELECTION_LIST_MODAL_CARD_SCROLL,
            },
            closeOnBackdrop: true,
        });
    }, [closeMemberActions, draft.tierCount, formDisabled, moveMember, removeMember, updateMember]);
    const openPresetSheet = (member: MachinePoolPresetMemberInputV1) => {
        closeMemberActions();
        const preset = presets.get(member.presetId);
        const label = preset?.name ?? t('machinePools.presetMember');
        memberActionsModalIdRef.current = Modal.show({
            component: MachinePoolPresetMemberSheet,
            props: {
                member,
                oneSession: preset?.launch !== undefined && isLocalSandboxProvisioner(preset.launch.provider),
                ...(preset && canKeepPoolPresetReady(preset) ? { keepReadyCost: (count: number) => describeKeepReadyCost(preset, count) } : {}),
                tiers: Array.from({ length: draft.tierCount }, (_, tier) => ({ tier, label: tierLabel(tier) }))
                    .filter(({ tier }) => tier !== member.priorityTier),
                onChange: (next: MachinePoolPresetMemberInputV1) => updateMember(member.presetId, (item) => ({ ...next, priorityTier: item.priorityTier })),
                onMove: (tier: number) => moveMember(member.presetId, tier),
                onRemove: () => removeMember(member.presetId),
            },
            chrome: {
                kind: 'card',
                title: label,
                testID: 'settings.machinePools.editor.presetSheet.modal',
                ...SELECTION_LIST_MODAL_CARD_SCROLL,
            },
            closeOnBackdrop: true,
        });
    };
    openPresetSheetRef.current = openPresetSheet;
    const save = React.useCallback(async () => {
        if (formDisabled || loadLimitsInvalid) return;
        if (!draft.name.trim()) {
            setError(t('machinePools.nameRequired'));
            restoreFocusToBestTarget(nameInputRef);
            return;
        }
        const members = normalizeMachinePoolEditorMembers(draft.members);
        // Only a limit the person changed is sent; the Home keeps the others.
        const loadLimits: Partial<Record<LoadLimit, number | null>> = {};
        for (const limit of LOAD_LIMITS) {
            if (loadLimitsSupported && draft[limit] !== baseline[limit]) loadLimits[limit] = readLoadLimit(draft[limit]);
        }
        // A save replaces any earlier proposal, including a delete whose approval was rejected.
        // Its post-delete focus target must not survive into this pool's own approval return.
        pendingDeleteFocusTargetRef.current = null;
        setSaving(true); setError(null); setApprovalId(null); setInvalidMemberIds(new Set()); setConflict(undefined);
        try {
            if (isNew) await createMachinePool(props.serverId, { name: draft.name, description: draft.description || null, audience: draft.audience, routing: draft.routing, ...loadLimits, members }, createOperation.current);
            else await updateMachinePool(props.serverId, { poolId: props.poolId!, expectedRevision: loadedRevisionRef.current ?? existing?.pool.revision ?? 0, name: draft.name, description: draft.description || null, audience: draft.audience, routing: draft.routing, ...loadLimits, members });
            if (binding?.isCurrent()) {
                // The Pool is saved. Join its inventory read so a quick Save can still use the current managed revision.
                const homeId = getServerProfileById(binding.serverId)?.serverIdentityId;
                const readManaged = homeId ? () => readManagedMachineInventoryOnce(binding, homeId) : undefined;
                void missingKeepReadyStarts(members, existing?.pool.members ?? [], presets, machines, readManaged).then(starts => {
                    return starts.length > 0 && binding.isCurrent()
                        ? startKeepReadyComputers(props.poolId ?? createOperation.current.poolId, starts, binding)
                        : null;
                }).catch(() => 'action_failed').then(code => {
                    if (code) Modal.alert(t('machinePools.keepReadyStartFailed'),
                        describeManagedAcquisitionRefusal(code) ?? describeManagedCreationFailureCode({ code }));
                });
            }
            if (!lifetimeCurrentRef.current) return;
            allowSavedNavigation();
            leave();
        } catch (cause) {
            if (!lifetimeCurrentRef.current) return;
            if (cause instanceof MachinePoolActionApprovalPendingError) setApprovalId(cause.artifactId);
            else if (cause instanceof MachinePoolActionError && cause.detail?.code === 'pool_changed') setConflict(cause.currentView ?? null);
            else if (cause instanceof MachinePoolActionError && cause.detail?.code === 'member_machine_not_eligible') {
                setInvalidMemberIds(new Set(cause.detail.machineIds));
                setError(t('machinePools.memberNotEligible'));
            } else if (cause instanceof MachinePoolActionError && cause.detail?.code === 'member_preset_not_eligible') {
                setInvalidMemberIds(new Set(cause.detail.presetIds));
                setError(t('machinePools.presetNotEligible'));
            } else if (cause instanceof MachinePoolActionError && cause.detail?.code === 'pool_not_found') setError(cause.detail);
            else setError(t('machinePools.saveFailed'));
        } finally { if (lifetimeCurrentRef.current) setSaving(false); }
    }, [allowSavedNavigation, baseline, binding, draft, existing, formDisabled, isNew, leave, loadLimitsInvalid, loadLimitsSupported, machines, presets, props.poolId, props.serverId]);
    const remove = React.useCallback(async () => {
        if (!existing || formDisabled) return;
        pendingDeleteFocusTargetRef.current = null;
        setSaving(true); setError(null); setApprovalId(null);
        const nextFocusTarget = resolveMachinePoolDeleteFocusTargetTestId(
            props.serverId,
            pools ?? [],
            existing.pool.id,
        );
        try {
            await deleteMachinePool(props.serverId, { poolId: existing.pool.id, expectedRevision: loadedRevisionRef.current ?? existing.pool.revision });
            if (!lifetimeCurrentRef.current) return;
            retargetNavigationFocusReturn(
                machinePoolSettingsRowTestId(props.serverId, existing.pool.id),
                nextFocusTarget,
            );
            allowSavedNavigation();
            leave();
        } catch (cause) {
            if (!lifetimeCurrentRef.current) return;
            if (cause instanceof MachinePoolActionApprovalPendingError) {
                pendingDeleteFocusTargetRef.current = nextFocusTarget;
                setApprovalId(cause.artifactId);
            }
            else if (cause instanceof MachinePoolActionError && cause.detail?.code === 'pool_changed') setConflict(cause.currentView ?? null);
            else if (cause instanceof MachinePoolActionError && cause.detail?.code === 'pool_not_found') setError(cause.detail);
            else setError(t('machinePools.deleteFailed'));
        }
        finally { if (lifetimeCurrentRef.current) setSaving(false); }
    }, [allowSavedNavigation, existing, formDisabled, leave, pools, props.serverId, retargetNavigationFocusReturn]);
    const reloadConflict = React.useCallback(async () => {
        if (!conflict) return;
        const confirmed = await Modal.confirm(t('machinePools.reloadTitle'), t('machinePools.reloadBody'), { cancelText: t('common.cancel'), confirmText: t('machinePools.reload') });
        if (!confirmed || !lifetimeCurrentRef.current) return; loadedRevisionRef.current = conflict.pool.revision; setDraft(draftFromView(conflict)); setBaseline(draftFromView(conflict)); setConflict(undefined);
    }, [conflict]);

    const waitingForRows = waitingForFeature || waitingForExisting;
    // Nothing to add is its own state only while the form is otherwise usable; a disabled form keeps
    // its disabled Add row, and the banner above says why.
    const nothingToAdd = !formDisabled && availableMachines.length + availablePresets.length === 0;
    const homeProfile = getServerProfileById(props.serverId);
    const homeName = homeProfile ? resolveHomeDisplayLabel(homeProfile, props.serverId) : null;
    const pageTitle = draft.name.trim() || (isNew ? t('machinePools.newPoolTitle') : existing?.pool.name ?? t('machinePools.title'));
    // Create waits for a name; Save waits for a change. Both wait for the form to be writable.
    const primaryDisabled = formDisabled || loadLimitsInvalid || !draft.name.trim() || (!isNew && !dirty);
    const primaryAction: PageHeaderPrimaryAction = {
        testID: 'settings.machinePools.editor.save',
        title: isNew ? t('machinePools.create') : t('machinePools.save'),
        disabled: primaryDisabled,
        loading: saving,
        onPress: () => { void save(); },
    };
    // A Team member reads a shared pool: what it is for and who shares it, never a form it cannot save.
    const readOnly = existing?.access?.canManage === false;
    const savedAudience = existing?.pool.audience;
    const savedTeamName = savedAudience?.kind === 'team'
        ? teams.rows.find(row => row.team.id === savedAudience.teamId)?.team.name ?? t('machinePools.teamAudience') : null;
    const pageDescription = readOnly
        ? existing?.pool.description || (savedTeamName ? t('machinePools.sharedPurpose', { team: savedTeamName }) : t('machinePools.benefit'))
        : t('machinePools.benefit');
    const pageMeta = [
        ...(homeName ? [{ key: 'home', text: homeName, icon: 'house' as const }] : []),
        ...(savedTeamName ? [{ key: 'team', text: savedTeamName, icon: 'users' as const }] : []),
        ...(existing ? [{
            key: 'availability',
            text: homeOffline || refreshFailed
                ? t('machinePools.unavailable')
                : describeMachinePoolAvailability(existing.availability, existing.pool.members),
        }] : []),
    ];
    const cancelAction: PageHeaderPrimaryAction | null = isNew
        ? { testID: 'settings.machinePools.editor.cancel', title: t('common.cancel'), onPress: requestLeave }
        : null;
    const openApproval = approvalId ? () => {
        const completion = `&completionHref=${encodeURIComponent('/settings/machines')}`;
        const deleteFocusTarget = pendingDeleteFocusTargetRef.current;
        const focus = deleteFocusTarget && props.poolId
            ? `&completionFocusFrom=${encodeURIComponent(machinePoolSettingsRowTestId(props.serverId, props.poolId))}&completionFocusTo=${encodeURIComponent(deleteFocusTarget)}`
            : '';
        router.push(`/inbox/approvals/${encodeURIComponent(approvalId)}?serverId=${encodeURIComponent(props.serverId)}${completion}${focus}`);
    } : undefined;
    useCurrentUiContextLocalCommands(openApproval
        ? [{ key: 'settings.machinePools.editor.approval', title: t('approvals.details'), invoke: openApproval }]
        : []);
    return <>
        <ItemList keyboardShouldPersistTaps="handled">
            <SettingsPageHeader
                testID="settings.machinePools.editor.header"
                alwaysShowTitle={!isNew || draft.name.trim().length > 0}
                title={pageTitle}
                description={pageDescription}
                // A pool has no mark of its own; its facts are the Home it belongs to and the Team it is shared with.
                meta={pageMeta.length ? pageMeta : undefined}
                // One primary (with Cancel while new): in the page on wide layouts, in the native header
                // on phones. The page header owns that placement.
                primaryAction={readOnly || existingMissing ? undefined : primaryAction}
                cancelAction={cancelAction ?? undefined}
                menu={!isNew && !featureUnavailable && !existingMissing && existing?.access?.canManage !== false ? (
                    <PageHeaderMenu
                        testID="settings.machinePools.editor.menu"
                        actions={[{
                            id: 'delete',
                            testID: 'settings.machinePools.editor.delete',
                            title: t('machinePools.delete'),
                            destructive: true,
                            disabled: formDisabled,
                            onSelect: () => { void remove(); },
                        }]}
                    />
                ) : undefined}
            />
            {homeOffline ? <AttentionBanner testID="settings.machinePools.editor.offline" title={t('machinePools.homeOffline')} /> : null}
            {refreshFailed ? <AttentionBanner
                testID="settings.machinePools.editor.refreshFailed"
                title={t('machinePools.refreshFailed')}
                action={{
                    testID: 'settings.machinePools.editor.retry',
                    label: t('common.retry'),
                    disabled: retrying,
                    onPress: () => { void retryRefresh(); },
                }}
            /> : null}
            {featureUnavailable ? <AttentionBanner
                testID="settings.machinePools.editor.featureUnavailable"
                title={t('machinePools.featureUnavailable')}
                tone="neutral"
                action={{
                    testID: 'settings.machinePools.editor.featureUnavailable.back',
                    label: t('common.back'),
                    onPress: requestLeave,
                }}
            /> : null}
            {existingMissing ? <AttentionBanner testID="settings.machinePools.editor.missing" title={t('machinePools.poolNotFound')}
                action={{ label: t('common.back'), onPress: requestLeave }} /> : null}
            {conflict !== undefined ? <AttentionBanner
                testID="settings.machinePools.editor.conflict"
                title={t('machinePools.conflictTitle')}
                description={conflict ? t('machinePools.conflictBody') : t('machinePools.conflictNoReload')}
                action={conflict ? {
                    testID: 'settings.machinePools.editor.reload',
                    label: t('machinePools.reload'),
                    onPress: () => { void reloadConflict(); },
                } : null}
            /> : null}
            {typeof error === 'string' ? <AttentionBanner testID="settings.machinePools.editor.error" title={error} /> : null}
            {approvalId ? <ItemGroup><Item
                testID="settings.machinePools.editor.approval"
                title={t('approvals.title')}
                subtitle={approvalArtifactError ? t('approvals.loadError') : approvalPending ? t('approvals.status.open') : t('approvals.details')}
                onPress={openApproval}
            /></ItemGroup> : null}
            {readOnly ? <>
                <ItemGroup title={t('machinePresets.audience')}>
                    <ManagedFieldRow testID="settings.machinePools.editor.audience" row={{ title: savedTeamName ?? t('machinePresets.ownerPersonal'),
                        subtitle: t('machinePresets.canUse'), leading: <Icon name="users" color={theme.colors.text.secondary} /> }} />
                </ItemGroup>
                {existing?.access?.canViewMembers === false ? <ItemGroup title={t('machinePools.machinesSection')}>
                    <Item testID="settings.machinePools.editor.membersPrivate" title={t('machinePools.membersPrivate')}
                        subtitle={t('machinePools.membersPrivateHelp', { pool: existing.pool.name })} subtitleLines={0}
                        mode="info" showChevron={false} />
                </ItemGroup> : null}
            </> : <>
            <ItemGroup title={t('machinePools.basics')} description={t('machinePools.privacy')}>
                <Item
                    title={t('machinePools.name')}
                    showChevron={false}
                    accessoryLayout="adaptive"
                    rightElement={<FieldTextInput
                        ref={nameInputRef}
                        testID="settings.machinePools.editor.name"
                        accessibilityLabel={t('machinePools.name')}
                        value={draft.name}
                        onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
                        autoCapitalize="sentences"
                        editable={!formDisabled}
                    />}
                />
                <Item
                    title={t('machinePools.descriptionTitle')}
                    titleQualifier={t('common.optional')}
                    showChevron={false}
                    accessoryLayout="stacked"
                    rightElement={<FieldTextInput
                        testID="settings.machinePools.editor.description"
                        accessibilityLabel={t('machinePools.description')}
                        value={draft.description}
                        onChangeText={(description) => setDraft((current) => ({ ...current, description }))}
                        autoCapitalize="sentences"
                        editable={!formDisabled}
                        multiline
                    />}
                />
            </ItemGroup>
            <ItemGroup title={t('machinePresets.audience')} description={t('machinePools.teamSharingNotice')}>
                <ManagedFieldRow testID="settings.machinePools.editor.audience" row={{
                    title: t('machinePresets.canUse'),
                    choices: audienceChoices,
                    value: selectedTeamId,
                    disabled: formDisabled,
                    onChange: id => {
                        if (id === MORE_TEAMS) teams.loadMore();
                        else setDraft(current => ({ ...current, audience: id ? { kind: 'team', teamId: id } : { kind: 'private' } }));
                    },
                }} />
            </ItemGroup>
            {existing?.access?.canViewMembers !== false ? <><ItemGroup
                title={t('machinePools.machinesSection')}
                description={t('machinePools.placementChangeNotice')}
                action={<SectionActionButton
                    testID="settings.machinePools.editor.addFallback"
                    title={t('machinePools.addFallback')}
                    icon="plus"
                    onPress={() => setDraft((current) => ({ ...current, tierCount: current.tierCount + 1 }))}
                    disabled={formDisabled}
                />}
            >
                <SegmentedChoiceItem<MachinePoolRoutingV1>
                    testID="settings.machinePools.editor.routing"
                    testIDPrefix="settings.machinePools.editor.routing"
                    title={t('machinePools.routing')}
                    options={[
                        { id: 'least_busy', label: t('machinePools.routingLeastBusy'), description: t('machinePools.routingLeastBusyHelp') },
                        { id: 'fill_first', label: t('machinePools.routingFillFirst'), description: t('machinePools.routingFillFirstHelp') },
                    ]}
                    value={draft.routing}
                    onChange={(routing) => setDraft((current) => ({ ...current, routing }))}
                    disabled={formDisabled}
                />
            </ItemGroup>
            {Array.from({ length: draft.tierCount }, (_, tier) => <ItemGroup
                key={tier}
                title={tierLabel(tier)}
                description={tier === 0 ? t('machinePools.tierPrimaryDescription') : t('machinePools.tierFallbackDescription')}
                action={tier > 0 || tier + 1 < draft.tierCount ? <View style={styles.tierActions}>
                    {tier > 0 ? <SectionActionButton testID={`settings.machinePools.editor.tier.${tier}.earlier`} title={t('machinePools.moveTierEarlier')} icon="arrow-up" accessibilityLabel={`${t('machinePools.moveTierEarlier')}. ${tierLabel(tier)}`} onPress={() => setDraft((current) => ({ ...current, ...normalizeMachinePoolEditorTierState(moveMachinePoolEditorTier(current.members, tier, tier - 1), current.tierCount) }))} disabled={formDisabled} /> : null}
                    {tier + 1 < draft.tierCount ? <SectionActionButton testID={`settings.machinePools.editor.tier.${tier}.later`} title={t('machinePools.moveTierLater')} icon="arrow-down" accessibilityLabel={`${t('machinePools.moveTierLater')}. ${tierLabel(tier)}`} onPress={() => setDraft((current) => ({ ...current, ...normalizeMachinePoolEditorTierState(moveMachinePoolEditorTier(current.members, tier, tier + 1), current.tierCount) }))} disabled={formDisabled} /> : null}
                </View> : undefined}
            >
                {orderedMembers
                    .filter(({ member }) => member.priorityTier === tier)
                    .map(({ member, id, label, savedState, started, readyCount, keepReadyTarget }) => {
                        const ineligible = invalidMemberIds.has(id);
                        if (isMachinePoolPresetMemberV1(member)) {
                            const preset = presets.get(id);
                            const ready = keepReadyTarget > 0
                                ? t('machinePools.keepReady') + ' ' + formatWithCachedNumberFormatter(readyCount)
                                    + '/' + formatWithCachedNumberFormatter(keepReadyTarget)
                                : null;
                            const summary = [
                                t('machinePools.presetMemberSummary', { started: started.length, maximum: member.maximumMachines, sessions: member.sessionsPerMachine }),
                                ready,
                                member.enabled ? null : t('machinePools.pausedState'),
                            ].filter(Boolean).join(' · ');
                            return <React.Fragment key={id}>
                                <MachinePoolPresetItem
                                    shortfall={shortfalls.get(id)}
                                    binding={binding}
                                    generalOffer={generalOffer}
                                    testID={`settings.machinePools.editor.member.${id}`}
                                    pressableRef={getMemberRowRef(id)}
                                    title={label}
                                    titleQualifier={t('machinePools.presetTag')}
                                    subtitle={ineligible ? t('machinePools.presetNotEligibleDetail') : summary}
                                    icon={preset ? <ManagedPresetMark serverId={props.serverId} accountScope={binding?.scope} preset={preset} size={18} />
                                        : <Icon name="desktop" size={18} color={theme.colors.text.secondary} />}
                                    accessibilityLabel={[label, t('machinePools.presetTag'), tierLabel(tier), ineligible ? t('machinePools.presetNotEligibleDetail') : summary].join('. ')}
                                    treeHasChildren={started.length > 0}
                                    rightElementOutsidePressable
                                    rightElement={<IconButton
                                        testID={`settings.machinePools.editor.member.${id}.menu`}
                                        iconName="dots-three"
                                        accessibilityLabel={`${t('machinePools.memberMenu')}. ${label}`}
                                        variant="plain"
                                        disabled={formDisabled}
                                        onPress={() => openMemberActions(member, label)}
                                    />}
                                    showChevron={false}
                                    disabled={formDisabled}
                                    onPress={() => openMemberActions(member, label)}
                                />
                                {started.map((machine, index) => <Item
                                    key={machine.machineId}
                                    testID={`settings.machinePools.editor.started.${machine.machineId}`}
                                    title={machine.label}
                                    subtitle={memberStatusPresentation(machine.state).label}
                                    icon={<Icon name="desktop" size={18} color={theme.colors.text.secondary} />}
                                    treeGuide={{ continues: [], last: index === started.length - 1 }}
                                    mode="info"
                                    showChevron={false}
                                />)}
                            </React.Fragment>;
                        }
                        const machine = machines.find((item) => item.id === member.machineId);
                        const presence = !savedState && machine ? resolveMachinePickerPresence(machine, presenceNowMs, binding?.isCurrent() ? binding.scope : null) : null;
                        const memberStatus = savedState
                            ? memberStatusPresentation(savedState)
                            : memberStatusPresentation(presence?.status === 'online' ? 'connected' : presence?.status === 'offline' ? 'offline' : 'unknown');
                        const statusLine = [
                            memberStatus.label,
                            member.enabled ? null : t('machinePools.pausedState'),
                        ].filter(Boolean).join(' · ');
                        return <Item
                            key={member.machineId}
                            testID={`settings.machinePools.editor.member.${member.machineId}`}
                            pressableRef={getMemberRowRef(member.machineId)}
                            title={label}
                            subtitle={ineligible ? t('machinePools.memberNotEligibleDetail') : statusLine}
                            subtitleLeading={<View
                                testID={`settings.machinePools.editor.member.${member.machineId}.status`}
                                accessibilityLabel={memberStatus.label}
                                style={[styles.presenceDot, memberStatus.variant === 'success' ? styles.presenceOnline : styles.presenceOther]}
                            />}
                            icon={<Icon name="desktop" size={18} color={theme.colors.text.secondary} />}
                            accessibilityLabel={[label, tierLabel(tier), memberStatus.label, member.enabled ? null : t('machinePools.pausedState'), ineligible ? t('machinePools.memberNotEligibleDetail') : null].filter(Boolean).join('. ')}
                            rightElementOutsidePressable
                            rightElement={<IconButton
                                testID={`settings.machinePools.editor.member.${member.machineId}.menu`}
                                iconName="dots-three"
                                accessibilityLabel={`${t('machinePools.memberMenu')}. ${label}`}
                                variant="plain"
                                disabled={formDisabled}
                                onPress={() => openMemberActions(member, label)}
                            />}
                            showChevron={false}
                            disabled={formDisabled}
                            onPress={() => openMemberActions(member, label)}
                        />;
                    })}
                {waitingForRows ? (
                    // While the pool or its feature decision loads, the tier's rows hold their place.
                    tier === 0 ? <Item testID="settings.machinePools.editor.loading" title={t('common.loading')} loading showChevron={false} mode="info" /> : null
                ) : nothingToAdd ? (
                    // One line says why nothing can be added, in place of a dead "Add machines" row.
                    // "No persistent machines" would be untrue when eligible machines are already members.
                    tier + 1 === draft.tierCount ? <EmptyState
                        layout="line"
                        testID={machines.length === 0 ? 'settings.machinePools.editor.noMachines' : 'settings.machinePools.editor.allMachinesAdded'}
                        title={machines.length === 0 ? t('machinePools.noMachines') : t('machinePools.allMachinesAdded')}
                    /> : null
                ) : <ItemAddRow
                    testID={tier === 0 ? 'settings.machinePools.editor.addMachines' : `settings.machinePools.editor.addMachines.tier.${tier}`}
                    title={t('machinePools.addMachines')}
                    subtitle={loadingEligibility ? t('common.loading') : undefined}
                    onPress={() => openMemberPicker(tier)}
                    disabled={formDisabled}
                />}
            </ItemGroup>)}
            {loadLimitsSupported ? <ItemGroup title={t('machinePools.avoidBusy')} description={t('machinePools.avoidBusyHelp')}>
                {LOAD_LIMITS.map((limit) => {
                    const title = limit === 'maximumCpuBusyPercent' ? t('machinePools.cpuUseAbove') : t('machinePools.freeMemoryBelow');
                    return <Item
                        key={limit}
                        title={title}
                        showChevron={false}
                        accessoryLayout="adaptive"
                        rightElement={<FieldTextInput
                            testID={`settings.machinePools.editor.${limit}`}
                            accessibilityLabel={`${title} (%)`}
                            value={draft[limit]}
                            onChangeText={(value) => setDraft((current) => ({ ...current, [limit]: value }))}
                            placeholder={t('machinePools.busyLimitOwn')}
                            error={readLoadLimit(draft[limit]) === undefined ? t('machinePools.busyLimitInvalid') : null}
                            keyboardType="number-pad"
                            inputMode="numeric"
                            textAlign="right"
                            selectTextOnFocus
                            editable={!formDisabled}
                            trailing={draft[limit] ? <Text variant="body" style={styles.unit}>%</Text> : undefined}
                        />}
                    />;
                })}
            </ItemGroup> : null}</> : null}
            </>}
        </ItemList>
    </>;
}

function MachinePoolRouteUnavailable() {
    const router = useRouter();
    const navigation = useNavigation();
    return <ItemList>
        <SettingsPageHeader description={t('machinePools.benefit')} />
        <ItemGroup>
            <Item
                testID="settings.machinePools.routeUnavailable"
                title={t('common.unavailable')}
                mode="info"
            />
            <Item
                testID="settings.machinePools.routeUnavailable.back"
                title={t('common.back')}
                onPress={() => safeRouterBack({ router, navigation, fallbackHref: '/settings/machines' })}
            />
        </ItemGroup>
    </ItemList>;
}

/**
 * The searchable Settings catalog can open creation without a Home parameter. Pool administration
 * is Home-local, so this presents the incumbent Machines Settings Home set and records the exact
 * choice in the route before mounting the editor. It never falls back to whichever Home is focused
 * after the choice.
 */
function MachinePoolHomeChooserScreen() {
    const router = useRouter();
    const { visibleMachineGroups } = useMachinesSettingsGroups();
    const projections = useMachinePoolProjections(visibleMachineGroups);

    return <ItemList>
        <SettingsPageHeader title={t('machinePools.newPoolTitle')} description={t('machinePools.benefit')} />
        <ItemGroup title={t('homeGovernance.chooseHome')}>
            {visibleMachineGroups.map((group, index) => {
                const projection = projections[index];
                const signedOut = isMachinePoolHomeOffline(group.status)
                    || isMachinePoolHomeOffline(projection?.status ?? 'loading');
                const featureUnavailable = projection?.featureStatus === 'disabled';
                const featurePending = !projection || projection.featureStatus === 'loading';
                const featureError = projection?.featureStatus === 'error';
                const refreshFailed = featureError
                    || isMachinePoolRefreshFailed(projection?.status ?? 'loading');
                const subtitle = signedOut
                    ? t('machinePools.homeOffline')
                    : refreshFailed
                        ? t('machinePools.refreshFailed')
                        : featureUnavailable
                            ? t('machinePools.featureUnavailable')
                            : featurePending
                                ? t('common.loading')
                                : undefined;
                return <Item
                    key={group.serverId}
                    testID={`settings.machinePools.home.${group.serverId}`}
                    title={group.serverName}
                    subtitle={subtitle}
                    accessibilityLabel={featureError
                        ? `${group.serverName}. ${t('machinePools.refreshFailed')}. ${t('common.retry')}`
                        : undefined}
                    loading={featurePending && !refreshFailed}
                    disabled={signedOut || featureUnavailable || featurePending}
                    onPress={() => {
                        if (featureError) {
                            void invalidateMachinePoolProjection(group.serverId, { forceFeatures: true }).catch(() => {});
                            return;
                        }
                        router.setParams({ serverId: group.serverId });
                    }}
                />;
            })}
            {visibleMachineGroups.length === 0 ? <Item
                testID="settings.machinePools.home.empty"
                title={t('common.unavailable')}
                mode="info"
            /> : null}
        </ItemGroup>
    </ItemList>;
}

function ExactMachinePoolEditorRoute(props: Readonly<{ serverId: string; poolId: string | null }>) {
    useServerProfilesGeneration();
    if (!getServerProfileById(props.serverId)) return <MachinePoolRouteUnavailable />;
    return <MachinePoolEditorScreen serverId={props.serverId} poolId={props.poolId} />;
}

export function MachinePoolEditorRoute(props: Readonly<{ params: { serverId?: string | string[]; poolId?: string | string[] } }>) {
    const serverId = single(props.params.serverId).trim();
    if (!serverId) return <MachinePoolHomeChooserScreen />;
    return <ExactMachinePoolEditorRoute serverId={serverId} poolId={single(props.params.poolId).trim() || null} />;
}

const styles = StyleSheet.create((theme) => ({
    unit: { color: theme.colors.text.secondary },
    tierActions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s4 },
    presenceDot: { width: 6, height: 6, borderRadius: 3 },
    presenceOnline: { backgroundColor: theme.colors.status.connected },
    presenceOther: { backgroundColor: theme.colors.text.tertiary },
}));
