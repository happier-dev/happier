import * as React from 'react';
import type { EntityDropAdmissionV1 } from '@happier-dev/protocol/plugins/ui';
import { Modal } from '@/modal';
import { isConnectedAccountSignedOut } from '../account/connectedAccountCredentialStatusLabel';
import type { PopoverAnchor } from '@/components/ui/popover';
import { View, type LayoutChangeEvent } from 'react-native';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SurfaceAsOfLabel } from '@/components/ui/surfaces/SurfaceAsOfLabel';
import { resolveConnectedServiceSettingsErrorMessage } from '@/components/settings/connectedServices/connectedServiceSettingsErrors';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { EntityFlatReorderList, EntityFlatReorderRow, useEntityReorderAction, entityReorderPreview, entityReorderRefused, type EntityFlatReorderBinding } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import type { ConnectedAccountIdentityPresenter } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import type { UseQualifiedConnectedAccountGroupsResult } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountGroups';
import { formatResetCountdown } from '@/sync/domains/connectedServices/formatResetCountdown';
import { resolveQuotaMeterTone } from '@/sync/domains/connectedServices/resolveQuotaTone';
import { describePoolNextMove, getPoolStrategyPresentation, resolveRecoveryModeLabel } from '@/sync/domains/connectedServices/connectedServicePoolPolicy';
import {
    poolMemberSelector,
    poolMemberTarget,
    type QualifiedConnectedAccountPoolCredentialRef,
    type QualifiedConnectedAccountUiGroup,
    type QualifiedConnectedAccountUiGroupMember,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountUiSource';
import { ConnectedServiceAuthGroupStrategyV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { compareConnectedServicePoolMemberOrderV1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { resolveAnchoredListMoveV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';
import { resolveConnectedServiceQuotaMeterLabel } from '@happier-dev/protocol/connect/connectedServiceQuotaMeterLabel';
import { qualifiedConnectedAccountGroupMemberSelectorKeyV4, sameQualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import {
    presentQualifiedConnectedAccountTarget,
    type QualifiedConnectedAccountPresentationAccount,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { t, tLoose } from '@/text';
import type { AgentUiPoolSetting } from '@/agents/registry/registryUiBehavior';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatResetAtTime } from '@/utils/time/formatResetAtTime';
import {
    isConnectedServiceQuotaCreditMeter,
    resolveConnectedServiceQuotaMeterLimitIdentity,
} from '@happier-dev/protocol/connect/connectedServiceQuotaLimitSelection';
import type { ConnectedServiceAuthGroupPolicyPatchV2, ConnectedServiceAuthGroupPolicyV2, ConnectedServiceQuotaSnapshotV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { QualifiedConnectedAccountQuotaSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import { ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER } from '../account/accountBlockFormatters';
import { AgentDefaultMenuButton } from '../defaults/AgentDefaultMenuButton';
import { ConnectedServiceMark } from '../ConnectedServiceMark';
import type { AgentDefaultChoice } from '../defaults/agentDefaultChoices';
import { UsageMeterRow, UsageMeterStack } from '../usage/UsageMeterRow';
import { PoolMembersSelectField, type PoolMembershipCandidate } from './PoolMembersSelectField';
import { PoolMemberRow, type PoolMemberNote, type PoolMemberUsage } from './PoolMemberRow';
import { projectIndexMeters } from '../index/projectIndexMeters';
import { presentConnectedAccountAccessModeForAccount } from '../model/presentConnectedAccountAccessMode';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { PoolQuotaLimitsSelectField, type PoolQuotaLimitCandidate } from './PoolQuotaLimitsSelectField';
import { computePoolMembershipDiff } from './poolMembershipDiff';
import { projectPoolUsage, resolvePoolManualSwitchSuggestion } from './derivePoolUsage';
import type { usePoolGatewayChoices } from './usePoolGatewayChoices';
import { CredentialShareButton, useCredentialShareAction } from '@/components/sharing/credentials/CredentialShareSheet';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import type { TeamCredentialSourceHint } from '@/components/settings/teams/teamsRoutes';
import type { QualifiedPoolSharedCandidate } from './QualifiedPoolDraftView';
import { PoolGatewaySection, type PoolGatewaySectionProps } from './PoolGatewaySection';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

type GroupStrategy = ConnectedServiceAuthGroupPolicyV2['strategy'];
type GroupRecoveryMode = ConnectedServiceAuthGroupPolicyV2['recoveryMode'];
type SwitchOnKey = keyof ConnectedServiceAuthGroupPolicyV2['switchOn'];
type QuotaSnapshot = ConnectedServiceQuotaSnapshotV1 | QualifiedConnectedAccountQuotaSnapshotV4;

const SWITCH_ON_KEYS: ReadonlyArray<SwitchOnKey> = ['usageLimit', 'authExpired', 'accountChanged', 'refreshFailure'];
const RECOVERY_MODES: ReadonlyArray<GroupRecoveryMode> = ['switch_or_wait', 'switch_then_resume', 'wait_until_reset', 'off'];
const TEST_ID = 'connected-services-pool-detail';
const EMPTY_LABELS: Readonly<Record<string, string | undefined>> = Object.freeze({});
const EMPTY_USAGE: Readonly<Record<string, PoolMemberQuota>> = Object.freeze({});
/** Width at which the pool meter can carry the wide reset column (label, bar, value, "next in … · 14:20"). */
const LEFT_WIDE_MIN_WIDTH_PX = 520;

const identityPresenter: ConnectedAccountIdentityPresenter = (input) => ({
    label: input.label ?? null,
    email: input.email ?? null,
    accountId: input.accountId ?? null,
});

/** An account of this service, eligible for pool membership. */
export type QualifiedPoolDetailAccount = QualifiedConnectedAccountPresentationAccount & Readonly<{
    status?: unknown;
}> & Pick<QualifiedConnectedAccountProfileV4, 'accessMode'> & Partial<Pick<QualifiedConnectedAccountProfileV4, 'authenticationModeId'>>;

/** One member's usage as the batched quota owner holds it. */
export type PoolMemberQuota = Readonly<{
    snapshot: QuotaSnapshot | null;
    loading: boolean;
    /** The owner's last check for this member failed (a producer error or a failed read). */
    failed?: boolean;
}>;

/**
 * The mutation surface this view drives, satisfied by `useQualifiedConnectedAccountGroups` (the one
 * pool read/mutation owner). Every mutation returns the UPDATED group or `null`; sequential
 * mutations thread the returned group into the next call.
 */
export type QualifiedPoolDetailMutations = Pick<
    UseQualifiedConnectedAccountGroupsResult,
    'mutating' | 'patch' | 'patchMember' | 'addMember' | 'removeMember' | 'setActiveAccount' | 'delete'
>;

export type QualifiedPoolDetailViewProps = Readonly<{
    group: QualifiedConnectedAccountUiGroup;
    /** Every account of this service (members and non-members alike). */
    accounts: ReadonlyArray<QualifiedPoolDetailAccount>;
    accountLabels?: Readonly<Record<string, string | undefined>>;
    labelsByKey?: Readonly<Record<string, string | undefined>>;
    serviceLabel: string;
    legacyServiceId?: string | null;
    mutations: QualifiedPoolDetailMutations;
    /** `false` when the server or runtime cannot honor automatic fallback. */
    fallbackControlsEnabled?: boolean;
    poolSettings?: readonly AgentUiPoolSetting[];
    /** Agents (by title) whose live Sessions take the early switch only once the current turn ends. */
    turnEndSwitchAgents?: readonly string[];
    fallbackDisabledSubtitle?: string;
    /** Explicit server permission combined with the applied service descriptor. */
    autoQuotaResetEnabled?: boolean;
    /** Explicit server permission for model-entitlement auto-disable policy. */
    autoDisablePlanInvalidEnabled?: boolean;
    /** Explicit negotiated permission to author a per-pool quota-family policy. */
    quotaLimitSelectionEnabled?: boolean;
    /** Each member's usage, keyed by account id, from the batched quota owner. */
    memberQuotaByAccountId?: Readonly<Record<string, PoolMemberQuota>>;
    /** The one identity presenter (privacy); defaults to showing identities as given. */
    presentIdentity?: ConnectedAccountIdentityPresenter;
    /** ★: the agents that sign in through this service and whether this pool is their default. */
    agentDefaults?: Readonly<{ choices: readonly AgentDefaultChoice[]; setDefault: (agentId: string, makeDefault: boolean) => void | Promise<void>; disabledReason?: string }> | null;
    /** The existing Provider update Action, with each gateway's exact vendor slot and replacement target. */
    gatewayUsage?: ReturnType<typeof usePoolGatewayChoices> | null;
    /** Names the account or pool a gateway draws on today, for the replacement question. */
    presentGatewayTarget?: PoolGatewaySectionProps['presentTarget'];
    onOpenGateway?: PoolGatewaySectionProps['onOpenGateway'];
    onOpenAccount?: (account: QualifiedConnectedAccountRef) => void;
    onSignInAgain?: (account: QualifiedConnectedAccountRef) => void;
    sharedCandidates?: readonly QualifiedPoolSharedCandidate[];
    onOpenSharedAccount?: (teamCredential: QualifiedConnectedAccountPoolCredentialRef) => void;
    /** Latest failure reported by the mutation owner; a rejected change must not fail silently. */
    error?: string | null;
    /** Why the last read of this pool failed; the pool shown is then the last one loaded. */
    observationError?: string | null;
    /** Reads the pool again without repeating any change. */
    onRetryObservation?: () => Promise<void>;
    /** Where this pool is shared from: the Share action opens the one credential share sheet. */
    shareSource?: TeamCredentialSourceHint;
    /** Clears this pool's personal label (`connectedServices.labels.reset`), shown only while one is set. */
    onResetLabel?: () => void;
    /** Updates only this pool's personal label through the presentation Action owner. */
    onSetLabel?: (label: string) => Promise<boolean>;
    onConnectAccount?: (anchor?: PopoverAnchor) => void;
    settled?: React.ReactNode;
    sharedWithTeamsAdministration?: React.ReactNode;
    hasTeamShares?: boolean;
    /** Clock for countdowns; the live page passes nothing. */
    now?: number;
    /** Fixture frames (PLa) open these as the lab shows them. */
    initialAdvancedExpanded?: boolean;
    initialManageMembersOpen?: boolean;
}>;

function memberSelectionKey(member: QualifiedConnectedAccountUiGroupMember): string {
    return qualifiedConnectedAccountGroupMemberSelectorKeyV4(poolMemberSelector(member));
}

function memberMembershipKey(member: QualifiedConnectedAccountUiGroupMember): string {
    return 'ref' in member ? `owned:${member.ref.accountId}` : `team:${member.teamCredential.resourceId}`;
}

function sortMembersByPriority(
    members: ReadonlyArray<QualifiedConnectedAccountUiGroupMember>,
): ReadonlyArray<QualifiedConnectedAccountUiGroupMember> {
    return [...members].sort((left, right) => compareConnectedServicePoolMemberOrderV1(
        { accountId: memberSelectionKey(left), priority: left.priority },
        { accountId: memberSelectionKey(right), priority: right.priority },
    ));
}

function formatQuotaWindowDuration(durationMs: number): string {
    const totalMinutes = Math.max(1, Math.round(durationMs / 60_000));
    const days = Math.floor(totalMinutes / (24 * 60));
    const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
    const minutes = totalMinutes % 60;
    if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
    if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
    return `${minutes}m`;
}

/** The "Usage limits that count" choices, from what the members that are on report. */
export function buildPoolQuotaLimitCandidates(input: Readonly<{
    snapshots: ReadonlyArray<QuotaSnapshot>;
    selectedProviderLimitIds: readonly string[];
    enabledMemberCount: number;
}>): PoolQuotaLimitCandidate[] {
    const evidenceById = new Map<string, {
        labels: Set<string>;
        meterIds: Set<string>;
        windowDurationsByMeterId: Map<string, number | null>;
        modelIds: Set<string>;
        reportingMembers: Set<number>;
    }>();
    for (const [snapshotIndex, snapshot] of input.snapshots.entries()) {
        for (const meter of snapshot.meters) {
            // Credits are account-wide spend that every selection keeps, not a selectable allowance.
            if (isConnectedServiceQuotaCreditMeter(meter)) continue;
            const id = resolveConnectedServiceQuotaMeterLimitIdentity(meter);
            const evidence = evidenceById.get(id) ?? {
                labels: new Set<string>(),
                meterIds: new Set<string>(),
                windowDurationsByMeterId: new Map<string, number | null>(),
                modelIds: new Set<string>(),
                reportingMembers: new Set<number>(),
            };
            const label = resolveConnectedServiceQuotaMeterLabel(meter.meterId, meter.label)
                .replace(/\s+[·•]\s+(Primary|Secondary)$/i, '').trim();
            if (label) evidence.labels.add(label);
            evidence.meterIds.add(meter.meterId);
            const duration = meter.windowDurationMs ?? null;
            const existingDuration = evidence.windowDurationsByMeterId.get(meter.meterId);
            evidence.windowDurationsByMeterId.set(
                meter.meterId,
                existingDuration === undefined || existingDuration === duration ? duration : null,
            );
            const modelId = meter.modelId?.trim();
            if (modelId) evidence.modelIds.add(modelId);
            evidence.reportingMembers.add(snapshotIndex);
            evidenceById.set(id, evidence);
        }
    }
    const candidates: PoolQuotaLimitCandidate[] = Array.from(evidenceById, ([providerLimitId, evidence]) => {
        const labels = Array.from(evidence.labels).sort((left, right) => (
            right.length - left.length || left.localeCompare(right)
        ));
        const providerLabel = labels.find((label) => label.toLowerCase() !== 'unknown') ?? null;
        const opaque = providerLabel === null && labels.some((label) => label.toLowerCase() === 'unknown');
        const windowDurations = Array.from(evidence.windowDurationsByMeterId.values());
        const windowSummary = windowDurations.length > 0 && windowDurations.every((duration) => duration !== null)
            ? Array.from(new Set(windowDurations as number[]))
                .sort((left, right) => left - right)
                .map(formatQuotaWindowDuration)
                .join(' + ')
            : null;
        return {
            providerLimitId,
            title: opaque
                ? t('connectedServices.detail.groupDetail.quotaLimitProviderAllowanceTitle')
                : providerLabel ?? resolveConnectedServiceQuotaMeterLabel(providerLimitId),
            modelIds: Array.from(evidence.modelIds).sort(),
            windowCount: evidence.meterIds.size,
            windowSummary,
            reportingMemberCount: evidence.reportingMembers.size,
            enabledMemberCount: input.enabledMemberCount,
            ...(opaque ? { technicalId: providerLimitId } : {}),
        };
    });
    for (const providerLimitId of input.selectedProviderLimitIds) {
        if (evidenceById.has(providerLimitId)) continue;
        candidates.push({
            providerLimitId,
            title: resolveConnectedServiceQuotaMeterLabel(providerLimitId),
            modelIds: [],
            windowCount: 0,
            windowSummary: null,
            reportingMemberCount: 0,
            enabledMemberCount: input.enabledMemberCount,
            technicalId: providerLimitId,
            unavailable: true,
        });
    }
    return candidates.sort((left, right) => left.title.localeCompare(right.title));
}

function resolveSwitchOnLabel(key: SwitchOnKey): string {
    if (key === 'usageLimit') return t('connectedServices.pools.behavior.switchOn.usageLimit');
    if (key === 'authExpired') return t('connectedServices.pools.behavior.switchOn.authExpired');
    if (key === 'accountChanged') return t('connectedServices.pools.behavior.switchOn.accountChanged');
    return t('connectedServices.pools.behavior.switchOn.refreshFailure');
}

function isRecoveryMode(value: string): value is GroupRecoveryMode {
    return (RECOVERY_MODES as readonly string[]).includes(value);
}

/** An integer typed in place, kept inside its bounds; the saved value comes back when refused. */
function parseBoundedInteger(draft: string, min: number, max: number): number | null {
    const value = Number(draft.trim());
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) return null;
    return value;
}

/**
 * The pool page (lab `csvc` PL/PLa/PLS, round 3): who is in use and what happens when it runs out,
 * what is left across the pool, the members with their own meters (order, active member, on/off),
 * how it chooses (Behavior and Advanced, every policy field the pool owner has), who uses it, and
 * delete. Presentational: the group, accounts, members' usage and the one mutation owner arrive as
 * props, so the dev fixture renders the same view without touching a real account.
 */
export const QualifiedPoolDetailView = React.memo(function QualifiedPoolDetailView(
    props: QualifiedPoolDetailViewProps,
) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { accounts, group, mutations } = props;
    const now = props.now ?? Date.now();
    const present = props.presentIdentity ?? identityPresenter;
    const fallbackControlsEnabled = props.fallbackControlsEnabled ?? true;
    const fallbackDisabledSubtitle = fallbackControlsEnabled ? undefined : props.fallbackDisabledSubtitle;
    const memberQuota = props.memberQuotaByAccountId ?? EMPTY_USAGE;
    const accountLabels = props.accountLabels ?? EMPTY_LABELS;
    const labelsByKey = props.labelsByKey ?? EMPTY_LABELS;
    const [advancedExpanded, setAdvancedExpanded] = React.useState(props.initialAdvancedExpanded === true);
    const [membersMenuOpen, setMembersMenuOpen] = React.useState(props.initialManageMembersOpen === true);
    const [recoveryOpen, setRecoveryOpen] = React.useState(false);
    const [observationRetrying, setObservationRetrying] = React.useState(false);
    const [compact, setCompact] = React.useState(false);
    /** The pool meter shows the reset clock ("· 14:20") only where the row has room for it. */
    const [leftWide, setLeftWide] = React.useState(true);
    const onLeftLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        if (!Number.isFinite(width) || width <= 0) return;
        const next = width >= LEFT_WIDE_MIN_WIDTH_PX;
        setLeftWide((current) => (current === next ? current : next));
    }, []);
    const scope = useActiveServerAccountScope();
    const executeReorder = useEntityReorderAction(scope);

    const label = React.useMemo(() => presentQualifiedConnectedAccountTarget({
        target: { kind: 'group', service: group.ref.service, groupId: group.ref.groupId },
        accounts,
        groups: [group],
        labelsByKey,
        serviceTitle: props.serviceLabel,
    }).primaryLabel, [accounts, group, labelsByKey, props.serviceLabel]);

    /** One identity per account, shared by member rows, choices and the active summary. */
    const identityOf = React.useCallback((accountId: string) => {
        const presentation = presentQualifiedConnectedAccountTarget({
            target: { kind: 'account', account: { service: group.ref.service, accountId } },
            accounts,
            groups: [group],
            labelsByKey,
            accountLabelsByAccountId: accountLabels,
            serviceTitle: props.serviceLabel,
            presentIdentity: present,
        });
        const account = accounts.find((candidate) => candidate.ref.accountId === accountId);
        const { email } = present({ email: account?.providerIdentity?.email?.trim() || null });
        return { name: presentation.primaryLabel, email: email === presentation.primaryLabel ? null : email, accessMode: account?.accessMode };
    }, [accountLabels, accounts, group, labelsByKey, present, props.serviceLabel]);

    const sharedById = React.useMemo(() => new Map(props.sharedCandidates?.map(candidate => [candidate.teamCredential.resourceId, candidate])), [props.sharedCandidates]);
    const identityForMember = React.useCallback((member: QualifiedConnectedAccountUiGroupMember) => {
        if ('ref' in member) return identityOf(member.ref.accountId);
        const candidate = sharedById.get(member.teamCredential.resourceId);
        return {
            name: candidate?.title ?? t('teams.credentials.sharedWithYou'),
            email: candidate?.subtitle ?? null,
            accessMode: undefined,
        };
    }, [identityOf, sharedById]);
    const quotaForMember = React.useCallback((member: QualifiedConnectedAccountUiGroupMember) =>
        'ref' in member ? memberQuota[member.ref.accountId] : undefined, [memberQuota]);
    const sortedMembers = React.useMemo(() => sortMembersByPriority(group.members), [group.members]);
    const membersBySelection = React.useMemo(() => new Map(sortedMembers.map(member => [memberSelectionKey(member), member])), [sortedMembers]);
    const memberItems = React.useMemo(() => sortedMembers.map(member => ({ id: memberSelectionKey(member), title: identityForMember(member).name })), [identityForMember, sortedMembers]);
    const membershipIds = React.useMemo(() => sortedMembers.map(memberMembershipKey), [sortedMembers]);
    const activeMemberSelection = group.activeTeamCredentialMemberKey
        ? qualifiedConnectedAccountGroupMemberSelectorKeyV4({ memberKey: group.activeTeamCredentialMemberKey })
        : group.activeAccountId === null ? null : qualifiedConnectedAccountGroupMemberSelectorKeyV4({ connectedAccountId: group.activeAccountId });

    const { usage, freshness } = React.useMemo(() => {
        const accountById = new Map(accounts.map(account => [account.ref.accountId, account]));
        return projectPoolUsage({
            now,
            quotaLimitSelection: group.policy.quotaLimitSelection,
            members: group.members.map((member) => {
                const quota = quotaForMember(member);
                return {
                    accountId: memberSelectionKey(member),
                    enabled: member.enabled,
                    credentialStatus: 'ref' in member ? accountById.get(member.ref.accountId)?.status : undefined,
                    snapshot: quota?.snapshot ?? null,
                    failed: quota?.failed,
                };
            }),
        });
    }, [accounts, quotaForMember, group.members, group.policy.quotaLimitSelection, now]);

    const nextMemberSelection = React.useMemo(() => resolvePoolManualSwitchSuggestion({
        activeAccountId: activeMemberSelection,
        members: group.members.map((member) => ({ accountId: memberSelectionKey(member), enabled: member.enabled, priority: member.priority })),
        memberByAccountId: usage.memberByAccountId,
    }), [activeMemberSelection, group.members, usage]);

    const binding: EntityFlatReorderBinding = {
        scope, kind: 'pool-member', items: memberItems,
        getItem: (id) => {
            const member = membersBySelection.get(id);
            return scope && member ? {
                kind: 'pool-member', scope, pool: group.ref,
                member: 'ref' in member ? member.ref : { memberKey: member.memberKey },
            } : null;
        },
        getSourceId: (item) => {
            if (item.kind !== 'pool-member' || !sameQualifiedConnectedAccountGroupRef(item.pool, group.ref)) return null;
            const member = item.member;
            if ('memberKey' in member) return qualifiedConnectedAccountGroupMemberSelectorKeyV4(member);
            return member.service.pluginId === group.ref.service.pluginId && member.service.localId === group.ref.service.localId
                ? qualifiedConnectedAccountGroupMemberSelectorKeyV4({ connectedAccountId: member.accountId }) : null;
        },
        resolve: (selection, position): EntityDropAdmissionV1 => {
            if (!scope) return entityReorderRefused('reorder_scope_unavailable');
            if (mutations.mutating) return entityReorderRefused('reorder_unavailable');
            const ids = memberItems.map(item => item.id);
            const next = resolveAnchoredListMoveV1(ids, selection, position);
            const member = membersBySelection.get(selection);
            const anchor = position.anchorId === null ? null : membersBySelection.get(position.anchorId);
            if (!next || !member || anchor === undefined) return entityReorderRefused('reorder_member_gone');
            if (next.every((id, index) => id === ids[index])) return entityReorderRefused('same-position');
            const preview = entityReorderPreview(position, memberItems);
            if ('ref' in member && (anchor === null || 'ref' in anchor)) {
                return { status: 'allowed', effect: { actionId: 'connectedServices.pools.reorder', preview, input: { group: group.ref,
                    move: { accountId: member.ref.accountId, position: { anchorId: anchor?.ref.accountId ?? null, placement: position.placement } } } } };
            }
            return { status: 'allowed', effect: { actionId: 'connectedServices.pools.reorder', preview, input: { group: group.ref,
                move: { member: poolMemberSelector(member), position: { anchor: anchor ? poolMemberSelector(anchor) : null, placement: position.placement } } } } };
        },
        execute: async (effect) => {
            if (!scope) return { status: 'refused', reason: { code: 'reorder_scope_unavailable', message: t('entityDragDrop.reasons.gone') } };
            const outcome = await executeReorder(effect);
            return outcome.status === 'refused' ? {
                ...outcome,
                reason: { ...outcome.reason, message: resolveConnectedServiceSettingsErrorMessage({ code: outcome.reason.code }) },
            } : outcome;
        },
    };

    const patchPolicy = React.useCallback(async (policy: ConnectedServiceAuthGroupPolicyPatchV2) => {
        if (!fallbackControlsEnabled) return;
        await mutations.patch({ group, policy });
    }, [fallbackControlsEnabled, group, mutations]);

    const [nameDraftState, setNameDraft] = React.useState<Readonly<{ ref: QualifiedConnectedAccountUiGroup['ref']; value: string; kind: 'definition' | 'label' }> | null>(null);
    const nameDraft = nameDraftState && sameQualifiedConnectedAccountGroupRef(nameDraftState.ref, group.ref)
        ? nameDraftState.value
        : null;
    if (nameDraftState && nameDraft === null) setNameDraft(null);
    const rename = React.useCallback(() => {
        if (!mutations.mutating) setNameDraft({ ref: group.ref, value: group.displayName?.trim() ?? '', kind: 'definition' });
    }, [group.displayName, mutations.mutating]);
    const saveName = React.useCallback(async () => {
        if (nameDraft === null || mutations.mutating) return;
        const saved = nameDraftState?.kind === 'label'
            ? await props.onSetLabel?.(nameDraft.trim())
            : await mutations.patch({ group, displayName: nameDraft.trim() || null });
        if (saved) setNameDraft(null);
    }, [group, mutations, nameDraft, nameDraftState?.kind, props.onSetLabel]);

    const setMemberEnabled = React.useCallback((member: QualifiedConnectedAccountUiGroupMember, enabled: boolean) => {
        void mutations.patchMember({ group, ...poolMemberTarget(member), enabled });
    }, [group, mutations]);

    const setActiveMember = React.useCallback((member: QualifiedConnectedAccountUiGroupMember) => {
        // The caller owns the runtime-cooldown override prompt: `setActiveAccount` rethrows it so one
        // owner decides whether to retry.
        void mutations.setActiveAccount({ group, ...poolMemberTarget(member) });
    }, [group, mutations]);

    const membershipChoices = React.useMemo(() => {
        const choices = new Map<string, PoolMembershipCandidate>();
        for (const account of accounts) {
            const identity = identityOf(account.ref.accountId);
            const mode = presentConnectedAccountAccessModeForAccount(account, memberQuota[account.ref.accountId]?.snapshot?.planLabel);
            const id = `owned:${account.ref.accountId}`;
            const subtitle = [identity.email, mode, props.hasTeamShares && !membershipIds.includes(id)
                ? t('teams.credentials.share.addPoolAccountDescription') : null].filter(Boolean).join(' · ');
            choices.set(id, { accountId: id, title: identity.name, ...(subtitle ? { subtitle } : {}) });
        }
        for (const candidate of sharedById.values()) {
            if (!candidate.eligible) continue;
            const id = `team:${candidate.teamCredential.resourceId}`;
            choices.set(id, { accountId: id, title: candidate.title, subtitle: candidate.subtitle });
        }
        // A retained member stays visible and removable after losing its source.
        for (const member of sortedMembers) {
            const id = memberMembershipKey(member);
            if (choices.has(id)) continue;
            const identity = identityForMember(member);
            choices.set(id, { accountId: id, title: identity.name, subtitle: identity.email ?? undefined });
        }
        return choices;
    }, [accounts, identityForMember, identityOf, memberQuota, membershipIds, props.hasTeamShares, sharedById, sortedMembers]);
    const membershipCandidates = React.useMemo(() => [...membershipChoices.values()], [membershipChoices]);
    const accountsByMembership = React.useMemo(() => new Map(accounts.map(account => [`owned:${account.ref.accountId}`, account.ref])), [accounts]);
    const sharesByMembership = React.useMemo(() => new Map(
        [...sharedById.values()].filter(candidate => candidate.eligible).map(candidate => [`team:${candidate.teamCredential.resourceId}`, candidate.teamCredential]),
    ), [sharedById]);

    /** Apply a membership change: removals first, then adds, threading the returned group. */
    const commitMembership = React.useCallback(async (nextSelectedIds: ReadonlyArray<string>) => {
        const { toAdd, toRemove } = computePoolMembershipDiff(membershipIds, nextSelectedIds);
        if (toRemove.length > 0 && !await Modal.confirm(
            t('connectedServices.detail.groupActions.removeMemberConfirmTitle'),
            t('connectedServices.detail.groupActions.removeMembersConfirmBody', {
                count: toRemove.length, members: toRemove.map(id => membershipChoices.get(id)?.title ?? '').join('\n'),
            }), {
                confirmText: t('connectedServices.detail.groupActions.removeMember'),
                cancelText: t('common.cancel'), destructive: true,
            },
        )) return;
        let current = group;
        for (const id of toRemove) {
            const member = current.members.find(candidate => memberMembershipKey(candidate) === id);
            if (!member) continue;
            const next = await mutations.removeMember({ group: current, ...poolMemberTarget(member) }, { confirmed: true });
            if (!next) return;
            current = next;
        }
        for (const id of toAdd) {
            const account = accountsByMembership.get(id);
            const teamCredential = sharesByMembership.get(id);
            const source = account ? { account } : teamCredential ? { teamCredential } : null;
            if (!source) continue;
            const next = await mutations.addMember({ group: current, ...source });
            if (!next) return;
            current = next;
        }
    }, [accountsByMembership, sharesByMembership, group, membershipChoices, membershipIds, mutations]);

    const deletePool = React.useCallback(async () => {
        await mutations.delete(group);
    }, [group, mutations]);

    const enabledMembers = group.members.filter((member) => member.enabled);
    const enabledCount = enabledMembers.length;
    const memberCount = group.members.length;
    const activeMember = activeMemberSelection ? membersBySelection.get(activeMemberSelection) : undefined;
    const activeName = activeMember ? identityForMember(activeMember).name : null;
    const nextMember = nextMemberSelection ? membersBySelection.get(nextMemberSelection) : undefined;
    const nextName = nextMember ? identityForMember(nextMember).name : null;
    const agentDefaultTitles = (props.agentDefaults?.choices ?? []).filter((choice) => choice.isDefault).map((choice) => choice.title);

    // ── Now: who is in use, and what happens when it runs out ──
    const waiting = usage.firstBack !== null;
    const onlyOneOn = memberCount > 1 && enabledCount === 1;
    const firstOff = onlyOneOn
        ? sortedMembers.find((member) => !member.enabled && member.state.autoDisabledReason !== 'model_not_entitled') ?? null
        : null;
    let nowTitle: string;
    let nowDetail: string;
    let nowAction: Readonly<{ label: string; onPress: () => void; testID: string; email?: string }> | null = null;
    if (waiting && usage.firstBack) {
        nowTitle = t('connectedServicesPool.allWaitingTitle');
        const first = usage.firstBack;
        const firstMember = membersBySelection.get(first.accountId);
        const waits = group.policy.recoveryMode !== 'off';
        nowDetail = `${t('connectedServicesPool.allWaitingFirst', {
            name: firstMember ? identityForMember(firstMember).name : t('teams.credentials.title'),
            time: formatResetAtTime(first.atMs, now),
            countdown: formatResetCountdown(now, first.atMs, ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER) ?? '',
        })} ${waits ? t('connectedServicesPool.sessionsWait') : t('connectedServicesPool.sessionsStop')}`;
    } else if (!activeName) {
        nowTitle = t('connectedServicesPool.noActive');
        nowDetail = t('connectedServicesPool.noActiveDetail');
    } else {
        nowTitle = group.activeSince
            ? t('connectedServicesPool.usingSince', { name: activeName, time: formatAsOfTime(group.activeSince.atMs, now) })
            : t('connectedServicesPool.using', { name: activeName });
        if (onlyOneOn) {
            nowDetail = t('connectedServicesPool.onlyOneOn', { name: activeName });
            if (firstOff) {
                const offName = identityForMember(firstOff).name;
                nowAction = {
                    label: t('connectedServicesPool.turnOn', { name: offName }),
                    onPress: () => setMemberEnabled(firstOff, true),
                    testID: `${TEST_ID}:now:turn-on`,
                };
            }
        } else {
            nowDetail = describePoolNextMove(group.policy, activeName);
        }
        if (!nowAction && nextMember && nextName && fallbackControlsEnabled) {
            // Switch now = the pool's one active-member writer; it moves new turns, it does not claim
            // anything about sessions already running.
            const nextEmail = identityForMember(nextMember).email;
            nowAction = {
                ...(nextEmail ? { email: nextEmail } : {}),
                label: t('connectedServicesPool.switchTo', { name: nextName }),
                onPress: () => setActiveMember(nextMember),
                testID: `${TEST_ID}:now:switch`,
            };
        }
    }

    // ── Left across the pool ──
    const loadingEnabled = enabledMembers.some((member) => {
        const quota = quotaForMember(member);
        return quota?.loading === true && !quota.snapshot;
    });
    const { asOf: poolAsOf, notAnswering } = freshness;
    const roomLine = usage.room.total > 0
        ? [
            t('connectedServicesPool.roomCount', { count: usage.room.withRoom, total: usage.room.total }),
            ...(usage.room.unreported > 0 ? [t('connectedServicesPool.notReported', { count: usage.room.unreported })] : []),
        ].join(' · ')
        : null;

    const quotaLimitSelection = group.policy.quotaLimitSelection;
    const quotaLimitCandidates = React.useMemo(() => props.quotaLimitSelectionEnabled === true
        ? buildPoolQuotaLimitCandidates({
            snapshots: group.members
                .filter((member) => member.enabled)
                .map((member) => quotaForMember(member)?.snapshot ?? null)
                .filter((snapshot): snapshot is QuotaSnapshot => snapshot !== null),
            enabledMemberCount: group.members.filter((member) => member.enabled).length,
            selectedProviderLimitIds: quotaLimitSelection?.mode === 'selected' ? quotaLimitSelection.providerLimitIds : [],
        })
        : [], [group.members, quotaForMember, props.quotaLimitSelectionEnabled, quotaLimitSelection]);
    const quotaLoadingMemberCount = enabledMembers.filter((member) => quotaForMember(member)?.loading === true).length;

    // The pool's operations are one entity menu (the navigation fold lifts it into the phone's one
    // overflow). Wide pages keep Share and the hand switch as buttons beside it; a compact page has
    // room for neither, so they become rows of the same menu: Share, Rename, Switch, Delete.
    const share = useCredentialShareAction({ name: label, ...(props.shareSource ? { source: props.shareSource } : {}) });
    const moreActions: PageHeaderMenuAction[] = [
        ...(compact && share ? [{ id: 'share', title: t('secretsSettings.share'), testID: `${TEST_ID}:share`, onSelect: (intent?: { anchor?: PopoverAnchor }) => share(intent?.anchor) }] : []),
        { id: 'rename', title: t('connectedServicesPool.rename'), testID: `${TEST_ID}:menu:rename`, onSelect: () => { void rename(); } },
        ...(compact && nowAction ? [{ id: 'switch', title: nowAction.label, testID: nowAction.testID, onSelect: nowAction.onPress,
            // A menu row is narrow: the email that tells two same-named members apart reads under the verb.
            ...(nowAction.email ? { subtitle: nowAction.email } : {}) }] : []),
        ...(props.onSetLabel ? [{ id: 'editLabel', title: t('connectedServices.detail.actions.editLabel'), onSelect: () => setNameDraft({
            ref: group.ref, value: labelsByKey[connectedEntitySubjectKeyV1({ kind: 'group', service: group.ref.service, groupId: group.ref.groupId })] ?? label,
            kind: 'label',
        }) }] : []),
        ...(props.onResetLabel && labelsByKey[connectedEntitySubjectKeyV1({ kind: 'group', service: group.ref.service, groupId: group.ref.groupId })]
            ? [{ id: 'resetLabel', title: t('connectedServicesCollection.resetPoolLabel'), onSelect: () => props.onResetLabel?.() }] : []),
        { id: 'delete', title: t('connectedServices.pools.delete.title'), destructive: true, onSelect: () => { void deletePool(); } },
    ];

    const orderedMembers = sortedMembers;

    const manageMembers = (
        <PoolMembersSelectField
            testID={`${TEST_ID}:members-select`}
            candidates={membershipCandidates}
            selectedAccountIds={membershipIds}
            onCommit={(next) => { void commitMembership(next); }}
            disabled={mutations.mutating}
            open={membersMenuOpen}
            onOpenChange={setMembersMenuOpen}
            searchPlaceholder={t('connectedServicesPool.searchAccounts', { service: props.serviceLabel })}
            onConnectAccount={props.onConnectAccount}
            serviceLabel={props.serviceLabel}
            renderTrigger={({ toggle, disabled, open }) => memberCount === 0 ? (
                <SurfaceStateCard
                    testID={`${TEST_ID}:no-members`}
                    kind="empty"
                    size="details"
                    icon={<Icon name="stack" size={28} color={theme.colors.text.secondary} />}
                    title={t('connectedServicesPool.emptyTitle')}
                    reason={t('connectedServicesPool.emptyReason', { service: props.serviceLabel })}
                    action={{
                        label: t('connectedServicesPool.manageMembers'),
                        onPress: toggle,
                        disabled: mutations.mutating,
                        expanded: open,
                    }}
                />
            ) : (
                <RoundButton
                    testID={`${TEST_ID}:manage-members`}
                    size="small"
                    display={compact ? 'inverted' : 'secondary'}
                    title={t(compact ? 'connectedServicesPool.manage' : 'connectedServicesPool.manageMembers')}
                    leading={compact ? undefined : <Icon name="users" size={14} color={theme.colors.text.primary} />}
                    disabled={disabled}
                    onPress={() => toggle()}
                />
            )}
        />
    );

    return (
        <ItemList testID={TEST_ID} pageColumn="wide" onLayout={(event) => {
            const width = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
            if (width !== null) setCompact(width < PAGE_LIST_METRICS.rowStackBelowWidthPx);
        }}>
            <SettingsPageHeader
                testID={`${TEST_ID}:summary`}
                title={label}
                alwaysShowTitle
                leading={(
                    <PageHeaderMarkIcon name="stack" />
                )}
                titleAccessory={!compact ? (
                    <IconButton
                        testID={`${TEST_ID}:rename`}
                        accessibilityLabel={t('connectedServicesPool.rename')}
                        iconName="pencil-simple"
                        variant="plain"
                        iconSize={15}
                        onPress={() => { void rename(); }}
                    />
                ) : undefined}
                // A healthy pool is quiet (lab s2svc:pool): what happens when the active account runs out is
                // the page's purpose line, who is in use is its identity line, and the one hand switch is
                // the header's action. Only a pool that needs you speaks with its own card below.
                description={memberCount > 0 && !waiting ? nowDetail : t('connectedServicesPool.fallbackDescription')}
                details={<View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 }}>
                    <ConnectedServiceMark service={props.group.ref.service} legacyServiceId={props.legacyServiceId} size="inline" />
                    <Text style={styles.headerMeta}>{[
                        compact || memberCount === 0
                            ? props.serviceLabel
                            : t('connectedServicesPool.membersOn', { service: props.serviceLabel, on: enabledCount, total: memberCount }),
                        memberCount > 0 && !waiting ? nowTitle : null,
                    ].filter(Boolean).join(' · ')}</Text>
                </View>}
                // PageHeader folds these into the navigation overflow on a phone; the pool never withholds them.
                actions={(
                    <View style={styles.headerActions}>
                        {nowAction && !waiting && !compact ? (
                            <RoundButton
                                testID={nowAction.testID}
                                display="secondary"
                                title={nowAction.label}
                                onPress={nowAction.onPress}
                            />
                        ) : null}
                        {props.shareSource && !compact ? <CredentialShareButton testID={`${TEST_ID}:share`} name={label} source={props.shareSource} /> : null}
                        <PageHeaderMenu
                            testID={`${TEST_ID}:more-menu`}
                            triggerTestID={`${TEST_ID}:more`}
                            accessibilityLabel={t('connectedServicesPool.moreActions')}
                            actions={moreActions}
                        />
                    </View>
                )}
            />
            {props.settled}
            {nameDraft !== null ? (
                <ItemGroup>
                    <SectionContentRow>
                        <FieldItem label={t(nameDraftState?.kind === 'label' ? 'connectedServices.detail.actions.editLabel' : 'connectedServices.detail.groupDetail.nameTitle')}>
                            <FieldTextInput testID={`${TEST_ID}:name-field`} value={nameDraft} onChangeText={(value) => setNameDraft(previous => previous ? { ...previous, value } : null)} editable={!mutations.mutating} accessibilityLabel={t(nameDraftState?.kind === 'label' ? 'connectedServices.detail.actions.editLabel' : 'connectedServices.detail.groupDetail.nameTitle')} onSubmitEditing={() => { void saveName(); }} />
                        </FieldItem>
                    </SectionContentRow>
                    <SectionContentRow>
                        <View style={styles.headerActions}>
                            <RoundButton testID={`${TEST_ID}:name-cancel`} size="small" display="secondary" title={t('common.cancel')} disabled={mutations.mutating} onPress={() => setNameDraft(null)} />
                            <RoundButton testID={`${TEST_ID}:name-save`} size="small" title={t('common.save')} disabled={mutations.mutating} onPress={() => { void saveName(); }} />
                        </View>
                    </SectionContentRow>
                </ItemGroup>
            ) : null}
            {props.error ? (
                <AttentionBanner testID={`${TEST_ID}:error`} title={t('common.error')} description={props.error} />
            ) : null}
            {props.observationError ? (
                <AttentionBanner
                    testID={`${TEST_ID}:stale`}
                    title={t('homeWidgets.refreshFailed')}
                    description={`${props.observationError} ${t('connectedServicesPool.refreshStale')}`}
                    action={props.onRetryObservation ? {
                        testID: `${TEST_ID}:stale-retry`,
                        label: t('common.retry'),
                        loading: observationRetrying,
                        onPress: () => {
                            setObservationRetrying(true);
                            void props.onRetryObservation?.().finally(() => setObservationRetrying(false));
                        },
                    } : null}
                />
            ) : null}

            {memberCount > 0 && waiting ? (
                <ItemGroup>
                    <Item
                        testID={`${TEST_ID}:now`}
                        title={nowTitle}
                        subtitle={nowDetail}
                        subtitleLines={0}
                        leftElement={<Icon name="clock" size={18} color={theme.colors.state.warning.foreground} />}
                        rightElement={nowAction && !compact ? (
                            <RoundButton
                                testID={nowAction.testID}
                                size="small"
                                display="secondary"
                                title={nowAction.label}
                                onPress={nowAction.onPress}
                            />
                        ) : undefined}
                        rightElementOutsidePressable
                        showChevron={false}
                        accessoryLayout="adaptive"
                        mode="info"
                    />
                </ItemGroup>
            ) : null}

            {memberCount > 0 ? (
                <ItemGroup
                    title={t('connectedServicesPool.leftTitle')}
                    description={t('connectedServicesPool.leftDescription')}
                >
                    {usage.windows.length > 0 ? (
                        <SectionContentRow testID={`${TEST_ID}:left`}>
                            <View onLayout={onLeftLayout}>
                                <UsageMeterStack>
                                    {usage.windows.map((window) => (
                                        <UsageMeterRow
                                            key={window.key}
                                            testID={`${TEST_ID}:left:${window.meterId}`}
                                            label={window.label}
                                            remainingPct={window.remainingPct}
                                            resetsAt={window.resetsAt}
                                            tone={resolveQuotaMeterTone({ remainingPct: window.remainingPct, status: window.estimated ? 'estimated' : 'ok' })}
                                            size={leftWide ? 'wide' : 'default'}
                                            resetPrefix="next"
                                            estimated={window.estimated}
                                        />
                                    ))}
                                </UsageMeterStack>
                            </View>
                            {roomLine ? <Text testID={`${TEST_ID}:left:room`} style={styles.roomLine}>{roomLine}</Text> : null}
                        </SectionContentRow>
                    ) : loadingEnabled ? (
                        <SurfaceStateCard testID={`${TEST_ID}:left:loading`} size="line" kind="loading" title={t('common.loading')} />
                    ) : (
                        <SurfaceStateCard testID={`${TEST_ID}:left:none`} size="line" kind="empty" title={t('connectedServicesPool.nothingReported')} />
                    )}
                </ItemGroup>
            ) : null}

            <ItemGroup
                title={memberCount > 0 ? t('connectedServicesPool.membersTitle') : undefined}
                description={memberCount > 0 ? t(compact ? 'connectedServicesPool.membersCompactDescription' : 'connectedServicesPool.membersDescription') : undefined}
                action={memberCount > 0 ? <View style={styles.headerActions}>
                    {poolAsOf !== null && !notAnswering ? <SurfaceAsOfLabel at={poolAsOf} testID={`${TEST_ID}:members:as-of`} /> : null}
                    {manageMembers}
                </View> : undefined}
            >
                {notAnswering && poolAsOf !== null ? (
                    <SectionContentRow>
                        <SurfaceFreshnessLine
                            testID={`${TEST_ID}:members:stale`}
                            asOf={poolAsOf}
                            reason={t('connectedServicesPool.usageNotAnswering', { service: props.serviceLabel })}
                            tone="warning"
                        />
                    </SectionContentRow>
                ) : null}
                {memberCount === 0 ? manageMembers : null}
                {memberCount > 0 ? (
                    <EntityFlatReorderList binding={binding} testID={`${TEST_ID}:reorder`}>
                        {orderedMembers.map((member, index) => {
                            const selection = memberSelectionKey(member);
                            const rowId = 'ref' in member ? member.ref.accountId : `team:${member.memberKey}`;
                            const identity = identityForMember(member);
                            const quota = quotaForMember(member);
                            const snapshot = quota?.snapshot ?? null;
                            const memberState = usage.memberByAccountId[selection];
                            const isActive = selection === activeMemberSelection;
                            const onOpen = 'ref' in member
                                ? props.onOpenAccount && (() => props.onOpenAccount?.(member.ref))
                                : props.onOpenSharedAccount && (() => props.onOpenSharedAccount?.(member.teamCredential));
                            const mode = presentConnectedAccountAccessModeForAccount(identity, snapshot?.planLabel);
                            const autoOff = member.state.autoDisabledReason === 'model_not_entitled';
                            const note: PoolMemberNote | null = autoOff
                                ? { icon: 'info', text: t('connectedServicesPool.autoOffModel') }
                                : null;
                            const memberUsage: PoolMemberUsage = !member.enabled
                                ? { kind: 'off' }
                                : isConnectedAccountSignedOut(memberState?.credentialStatus)
                                    ? { kind: 'signedOut', account: 'ref' in member ? accounts.find(account => account.ref.accountId === member.ref.accountId) : undefined,
                                        onSignInAgain: 'ref' in member && props.onSignInAgain ? () => props.onSignInAgain?.(member.ref) : undefined }
                                : snapshot
                                    ? { kind: 'meters', meters: projectIndexMeters(memberState?.reportedMeters ?? [], now).slice(0, 2) }
                                    : quota?.loading ? { kind: 'loading' } : { kind: 'none' };
                            const actionId = (suffix: string) => `connected-services-pool:${group.ref.groupId}:member:${rowId}:action:${suffix}`;
                            const actions = (moveBy: (direction: -1 | 1) => void): ItemAction[] => [
                                {
                                    id: actionId('move-up'),
                                    title: t('connectedServices.pools.detail.moveUp'),
                                    icon: 'arrow-up',
                                    disabled: index === 0,
                                    onPress: index === 0 ? undefined : () => moveBy(-1),
                                },
                                {
                                    id: actionId('move-down'),
                                    title: t('connectedServices.pools.detail.moveDown'),
                                    icon: 'arrow-down',
                                    disabled: index === memberCount - 1,
                                    onPress: index === memberCount - 1 ? undefined : () => moveBy(1),
                                },
                                {
                                    id: actionId('remove'),
                                    title: t('connectedServices.detail.groupActions.removeMember'),
                                    icon: 'minus-circle',
                                    destructive: true,
                                    onPress: () => void commitMembership(membershipIds.filter((id) => id !== memberMembershipKey(member))),
                                },
                            ];
                            return (
                                <EntityFlatReorderRow key={selection} id={selection}>{({ renderHandle, moveBy }) => (
                                    <PoolMemberRow
                                        testID={`${TEST_ID}:member:${rowId}`}
                                        title={identity.name}
                                        identityLabel={[identity.email, mode].filter(Boolean).join(' · ') || null}
                                        active={isActive}
                                        enabled={member.enabled}
                                        note={note}
                                        usage={memberUsage}
                                        onMakeActive={!isActive && fallbackControlsEnabled ? () => setActiveMember(member) : null}
                                        onEnabledChange={(next) => setMemberEnabled(member, next)}
                                        onOpen={onOpen ?? null}
                                        actions={actions(moveBy)}
                                        reorderHandle={renderHandle(`${TEST_ID}:member:${rowId}:reorder-handle`)}
                                        showDivider={index < orderedMembers.length - 1}
                                    />
                                )}</EntityFlatReorderRow>
                            );
                        })}
                    </EntityFlatReorderList>
                ) : null}
            </ItemGroup>


            {memberCount > 0 ? <ItemGroup title={t('connectedServicesPool.behaviorTitle')}>
                {props.poolSettings?.filter((setting) => setting.pluginId === group.ref.service.pluginId
                    && setting.serviceLocalIds.includes(group.ref.service.localId)).map((setting) => {
                    const title = setting.title ?? tLoose(setting.titleKey);
                    const disabled = !fallbackControlsEnabled || mutations.mutating;
                    return <Item
                        key={`${setting.pluginId}:${setting.id}`}
                        testID={`${TEST_ID}:${setting.id}`}
                        title={title}
                        subtitle={setting.subtitle ?? tLoose(setting.subtitleKey)}
                        disabled={disabled}
                        rightElement={<Switch
                            testID={`${TEST_ID}:${setting.id}:toggle`}
                            value={group.policy[setting.policyKey] === true}
                            onValueChange={disabled ? undefined : (next) => { void patchPolicy({ [setting.policyKey]: next }); }}
                            disabled={disabled}
                            accessibilityLabel={title}
                            compact
                        />}
                        showChevron={false}
                    />;
                })}
                <SegmentedChoiceItem<GroupStrategy>
                    testID={`${TEST_ID}:strategy`}
                    testIDPrefix={`${TEST_ID}:strategy`}
                    title={t('connectedServicesPool.strategyTitle')}
                    subtitle={fallbackDisabledSubtitle}
                    disabled={!fallbackControlsEnabled}
                    value={group.policy.strategy}
                    onChange={(strategy) => { void patchPolicy({ strategy }); }}
                    options={ConnectedServiceAuthGroupStrategyV1Schema.options.map((id) => ({ id, ...getPoolStrategyPresentation(id) }))}
                />
                <Item
                    testID={`${TEST_ID}:auto-switch`}
                    title={t('connectedServicesPool.fallbackTitle')}
                    subtitle={fallbackDisabledSubtitle ?? t('connectedServicesPool.fallbackDescription')}
                    disabled={!fallbackControlsEnabled}
                    rightElement={(
                        <Switch
                            testID={`${TEST_ID}:auto-switch:toggle`}
                            value={group.policy.autoSwitch}
                            onValueChange={fallbackControlsEnabled ? (autoSwitch) => { void patchPolicy({ autoSwitch }); } : undefined}
                            disabled={!fallbackControlsEnabled}
                            accessibilityLabel={t('connectedServicesPool.fallbackTitle')}
                            compact
                        />
                    )}
                    showChevron={false}
                />
                <FieldValueItem
                    testID={`${TEST_ID}:soft-switch-threshold`}
                    fieldTestID={`${TEST_ID}:soft-switch-threshold:field`}
                    title={t('connectedServicesPool.switchEarlyTitle')}
                    subtitle={props.turnEndSwitchAgents?.length
                        ? `${t('connectedServicesPool.switchEarlyDescription')} ${t('connectedServicesPool.switchEarlyTurnEndNote', { agents: props.turnEndSwitchAgents.join(', ') })}`
                        : t('connectedServicesPool.switchEarlyDescription')}
                    disabled={!fallbackControlsEnabled}
                    kind="integer"
                    value={String(group.policy.softSwitchRemainingPercent)}
                    onCommit={(draft) => {
                        const value = parseBoundedInteger(draft, 0, 100);
                        if (value === null) return String(group.policy.softSwitchRemainingPercent);
                        void patchPolicy({ softSwitchRemainingPercent: value });
                    }}
                />
                {props.quotaLimitSelectionEnabled === true ? (
                    <PoolQuotaLimitsSelectField
                        testID={`${TEST_ID}:quota-limits`}
                        candidates={quotaLimitCandidates}
                        selection={quotaLimitSelection}
                        loadingMemberCount={quotaLoadingMemberCount}
                        onCommit={(next) => { void patchPolicy({ quotaLimitSelection: next }); }}
                        disabled={!fallbackControlsEnabled || mutations.mutating}
                    />
                ) : null}
                {props.autoQuotaResetEnabled === true ? (
                    <Item
                        testID={`${TEST_ID}:auto-quota-reset`}
                        title={t('connectedServicesPool.autoResetsTitle')}
                        subtitle={t('connectedServicesPool.autoResetsDescription')}
                        rightElement={(
                            <Switch
                                testID={`${TEST_ID}:auto-quota-reset:toggle`}
                                value={group.policy.autoUseQuotaResetsWhenExhausted === true}
                                onValueChange={(autoUseQuotaResetsWhenExhausted) => { void patchPolicy({ autoUseQuotaResetsWhenExhausted }); }}
                                accessibilityLabel={t('connectedServicesPool.autoResetsTitle')}
                                disabled={!fallbackControlsEnabled || mutations.mutating}
                                compact
                            />
                        )}
                        showChevron={false}
                    />
                ) : null}
                {props.autoDisablePlanInvalidEnabled === true ? (
                    <Item
                        testID={`${TEST_ID}:auto-disable-plan-invalid`}
                        title={t('connectedServicesPool.autoOffTitle')}
                        subtitle={t('connectedServicesPool.autoOffDescription')}
                        rightElement={(
                            <Switch
                                testID={`${TEST_ID}:auto-disable-plan-invalid:toggle`}
                                value={group.policy.autoDisablePlanInvalidAccounts === true}
                                onValueChange={(autoDisablePlanInvalidAccounts) => { void patchPolicy({ autoDisablePlanInvalidAccounts }); }}
                                accessibilityLabel={t('connectedServicesPool.autoOffTitle')}
                                disabled={!fallbackControlsEnabled || mutations.mutating}
                                compact
                            />
                        )}
                        showChevron={false}
                    />
                ) : null}
                <ExpandableItem
                    testID={`${TEST_ID}:advanced`}
                    expanded={advancedExpanded}
                    onExpandedChange={setAdvancedExpanded}
                    header={(state) => (
                        <Item
                            testID={`${TEST_ID}:advanced:header`}
                            {...state.headerProps}
                            title={t('connectedServicesPool.advancedTitle')}
                        />
                    )}
                >
                    <Item
                        testID={`${TEST_ID}:auto-restore-primary`}
                        title={t('connectedServicesPool.restoreFirstTitle')}
                        subtitle={t('connectedServicesPool.restoreFirstDescription')}
                        disabled={!fallbackControlsEnabled}
                        rightElement={(
                            <Switch
                                testID={`${TEST_ID}:auto-restore-primary:toggle`}
                                value={group.policy.autoRestorePrimaryWhenReset}
                                onValueChange={fallbackControlsEnabled ? (autoRestorePrimaryWhenReset) => { void patchPolicy({ autoRestorePrimaryWhenReset }); } : undefined}
                                disabled={!fallbackControlsEnabled}
                                accessibilityLabel={t('connectedServicesPool.restoreFirstTitle')}
                                compact
                            />
                        )}
                        showChevron={false}
                    />
                    <Item
                        testID={`${TEST_ID}:switch-on`}
                        title={t('connectedServicesPool.switchWhenTitle')}
                        subtitle={t('connectedServicesPool.switchWhenDescription')}
                        subtitleAccessory={(
                            <View style={styles.checks} accessibilityRole="none">
                                {SWITCH_ON_KEYS.map((key) => {
                                    const checked = group.policy.switchOn[key];
                                    return (
                                        <HappierPressable
                                            key={key}
                                            testID={`${TEST_ID}:switch-on:${key}`}
                                            accessibilityRole="checkbox"
                                            checked={checked}
                                            accessibilityLabel={resolveSwitchOnLabel(key)}
                                            disabled={!fallbackControlsEnabled}
                                            style={styles.check}
                                            onPress={() => { void patchPolicy({ switchOn: { [key]: !checked } }); }}
                                        >
                                            <Icon
                                                name={checked ? 'check-square' : 'square'}
                                                size={18}
                                                weight={checked ? 'fill' : 'regular'}
                                                color={checked ? theme.colors.text.primary : theme.colors.text.tertiary}
                                            />
                                            <Text style={styles.checkLabel}>{resolveSwitchOnLabel(key)}</Text>
                                        </HappierPressable>
                                    );
                                })}
                            </View>
                        )}
                        showChevron={false}
                        mode="info"
                    />
                    <FieldValueItem
                        testID={`${TEST_ID}:stale-probe-after`}
                        fieldTestID={`${TEST_ID}:stale-probe-after:field`}
                        title={t('connectedServicesPool.staleAfterTitle')}
                        subtitle={t('connectedServicesPool.staleAfterDescription')}
                        disabled={!fallbackControlsEnabled}
                        kind="integer"
                        value={String(Math.max(1, Math.round(group.policy.probeIfSnapshotOlderThanMs / 60_000)))}
                        onCommit={(draft) => {
                            const minutes = parseBoundedInteger(draft, 1, Number.MAX_SAFE_INTEGER);
                            if (minutes === null) return String(Math.max(1, Math.round(group.policy.probeIfSnapshotOlderThanMs / 60_000)));
                            void patchPolicy({ probeIfSnapshotOlderThanMs: minutes * 60_000 });
                        }}
                    />
                    <DropdownMenu
                        open={recoveryOpen}
                        onOpenChange={setRecoveryOpen}
                        items={RECOVERY_MODES.map((mode) => ({ id: mode, title: resolveRecoveryModeLabel(mode) }))}
                        selectedId={group.policy.recoveryMode}
                        onSelect={(mode) => {
                            if (isRecoveryMode(mode)) void patchPolicy({ recoveryMode: mode });
                        }}
                        itemTrigger={{
                            title: t('connectedServicesPool.recoveryTitle'),
                            subtitle: t('connectedServicesPool.recoveryDescription'),
                            showSelectedDetail: true,
                            showSelectedSubtitle: false,
                            itemProps: { testID: `${TEST_ID}:recovery-mode`, disabled: !fallbackControlsEnabled },
                        }}
                        rowKind="item"
                        variant="selectable"
                    />
                    <Item
                        testID={`${TEST_ID}:recovery-prompt`}
                        title={t('connectedServicesPool.recoveryPromptsTitle')}
                        subtitle={t('connectedServicesPool.recoveryPromptsDescription')}
                        showChevron={false}
                        mode="info"
                    />
                </ExpandableItem>
            </ItemGroup> : null}

            {props.agentDefaults ? (
                <ItemGroup title={t('connectedServicesPool.usedByTitle')}>
                    {/* One row owns "which agents sign in through this pool by default", and its menu changes it. */}
                    <Item
                        testID={`${TEST_ID}:used-by`}
                        title={agentDefaultTitles.length > 0 ? agentDefaultTitles.join(', ') : t('connectedServicesPool.usedByNone')}
                        subtitle={agentDefaultTitles.length > 0 ? t('connectedServicesPool.usedByDefault') : undefined}
                        rightElement={(
                            <AgentDefaultMenuButton
                                testID={`${TEST_ID}:default-for`}
                                choices={props.agentDefaults.choices}
                                onChange={props.agentDefaults.setDefault}
                                disabledReason={props.agentDefaults.disabledReason}
                            />
                        )}
                        rightElementOutsidePressable
                        showChevron={false}
                        mode="info"
                    />
                </ItemGroup>
            ) : null}

            {props.gatewayUsage ? (
                <PoolGatewaySection
                    testID={`${TEST_ID}:gateway`}
                    usage={props.gatewayUsage}
                    poolTitle={label}
                    serviceLabel={props.serviceLabel}
                    nativeAgentTitles={(props.agentDefaults?.choices ?? []).map((choice) => choice.title)}
                    presentTarget={props.presentGatewayTarget}
                    onOpenGateway={props.onOpenGateway}
                />
            ) : null}


            {props.sharedWithTeamsAdministration}

            {/* The irreversible action closes the page, its consequence said once. */}
            <ItemGroup surface="none">
                <View style={styles.exit}>
                    <RoundButton
                        testID={`${TEST_ID}:delete`}
                        size="small"
                        display="destructive"
                        title={t('connectedServices.pools.delete.title')}
                        onPress={() => void deletePool()}
                    />
                    <Text style={styles.exitNote}>
                        {agentDefaultTitles.length > 0
                            ? t('connectedServicesPool.deleteNote', { agents: agentDefaultTitles.join(', ') })
                            : t('connectedServicesPool.deleteNoteNoAgent')}
                    </Text>
                </View>
            </ItemGroup>
        </ItemList>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    headerMeta: { ...Typography.default(), ...happierPageTextMetrics('meta'), color: theme.colors.text.secondary },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    roomLine: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        marginTop: theme.space.s8,
    },
    checks: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s16,
        rowGap: theme.space.s8,
        marginTop: theme.space.s10,
    },
    check: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    checkLabel: {
        ...Typography.default(),
        fontSize: 14,
        color: theme.colors.text.primary,
    },
    exit: {
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    exitNote: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));
