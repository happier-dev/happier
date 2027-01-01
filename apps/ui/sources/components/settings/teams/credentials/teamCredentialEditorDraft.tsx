import * as React from 'react';
import type { TeamCredentialBrokerPlacementV1, TeamCredentialDeliveryModeV1, TeamCredentialRouteV1, TeamCredentialRequestPolicyV1, TeamCredentialRequestProtocolKindV1, TeamCredentialResourceReplacementV1, TeamCredentialResourceSummaryV1, TeamCredentialSourceBindingV1, TeamCredentialSourceCandidateV1, TeamCredentialUsageCapabilitiesV1, TeamCredentialUsageLimitMetricV1, TeamCredentialUsageLimitPeriodV1, TeamCredentialUsageLimitSubjectKindV1, TeamCredentialUsageLimitV1 } from '@happier-dev/protocol/teams';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { useUnistyles } from 'react-native-unistyles';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Eyebrow } from '@/components/ui/text/Eyebrow';
import {
    buildMachinePoolRowPresentations,
    resolveMachinePoolEnabledMemberLabels,
} from '@/components/machines/pools/machinePoolRowPresentation';
import { Modal } from '@/modal';
import { invalidateMachinePoolProjection } from '@/sync/engine/machines/machinePoolProjection';
import { useMachinePoolProjections } from '@/sync/engine/machines/useMachinePoolProjections';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useMachineAdministrationTargetPickerRows } from '@/sync/domains/machines/administration/useTargetSelection';
import { useActiveServerAccountScope, useMachineListForServer } from '@/sync/store/hooks';
import { t } from '@/text';
import {
    brokerPoolChoiceLabel,
    deliveryModeLabel,
    teamCredentialBrokerPoolAvailabilityLabel,
} from './teamCredentialPresentation';
import {
    buildTeamCredentialBrokerMachineSelection,
    presentTeamCredentialBrokerMachineCandidate,
    teamCredentialBrokerMachineLabel,
    resolveTeamCredentialBrokerMachineCandidateAvailability,
} from './teamCredentialBrokerMachineSelection';

export type AudienceDraft = Readonly<{
    allMembers: readonly TeamCredentialRouteV1[] | null;
    groups: ReadonlyMap<string, readonly TeamCredentialRouteV1[]>;
    members: ReadonlyMap<string, readonly TeamCredentialRouteV1[]>;
}>;

export type TeamCredentialPolicyDraft = Readonly<{
    protocols: readonly TeamCredentialRequestProtocolKindV1[] | null;
    allowedModelIds: readonly string[] | null;
    reasoningEffort: TeamCredentialRequestPolicyV1['reasoningEffort'];
}>;

export type TeamCredentialLimitDraft = Readonly<{
    id?: string;
    subjectKind: TeamCredentialUsageLimitSubjectKindV1;
    subjectId: string;
    metric: TeamCredentialUsageLimitMetricV1;
    period: TeamCredentialUsageLimitPeriodV1;
    maximum: string;
    enabled: boolean;
}>;

/**
 * The complete mutable resource form. Presentation, loading and server-current
 * usage-window facts deliberately stay outside this value: they neither save
 * nor make a draft dirty.
 */
export type TeamCredentialResourceDraft = Readonly<{
    name: string;
    source: TeamCredentialSourceBindingV1 | null;
    deliveryPolicy: Readonly<{ preferredAllowedModes: readonly TeamCredentialRouteV1[] }>;
    brokerPlacement: import('@happier-dev/protocol/teams').TeamCredentialBrokerPlacementV1 | null;
    sessionUsePolicy: import('@happier-dev/protocol/teams').TeamCredentialSessionUsePolicyV1;
    quotaVisible: boolean;
    audience: AudienceDraft;
    requestPolicy: TeamCredentialPolicyDraft;
    limits: readonly TeamCredentialLimitDraft[];
    pendingLimit: TeamCredentialLimitDraft;
    /** People without encryption get a copy the server could read. */
    unencryptedRecipients: boolean;
}>;

export const EMPTY_TEAM_CREDENTIAL_POLICY_DRAFT: TeamCredentialPolicyDraft = Object.freeze({
    protocols: null,
    allowedModelIds: null,
    reasoningEffort: null,
});

export const EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT: TeamCredentialResourceDraft = Object.freeze({
    name: '',
    source: null,
    deliveryPolicy: Object.freeze({ preferredAllowedModes: Object.freeze(['brokered'] as const) }),
    brokerPlacement: null,
    sessionUsePolicy: 'personal_allowed',
    quotaVisible: true,
    audience: Object.freeze({ allMembers: null, groups: new Map(), members: new Map() }),
    requestPolicy: EMPTY_TEAM_CREDENTIAL_POLICY_DRAFT,
    limits: Object.freeze([]),
    pendingLimit: Object.freeze({
        subjectKind: 'resource',
        subjectId: '',
        metric: 'inference_requests',
        period: 'month',
        maximum: '',
        enabled: true,
    }),
    unencryptedRecipients: false,
});

function teamCredentialLimitDraftFromRow(limit: TeamCredentialUsageLimitV1): TeamCredentialLimitDraft {
    const { id, subjectKind, subjectId, metric, period, maximum, enabled } = limit;
    return { id, subjectKind, subjectId, metric, period, maximum, enabled };
}

/**
 * Converts the Home's authorized administration projection into form state.
 * A masked field remains null and must be omitted by the capability-aware
 * update builder; this helper never reconstructs private source identity.
 */
export function teamCredentialResourceDraftFromSummary(
    resource: TeamCredentialResourceSummaryV1,
    /** The recipient projection opened under this resource's display-name binding. */
    displayName: string,
    limits: readonly TeamCredentialUsageLimitV1[] = [],
    unencryptedRecipients = false,
): TeamCredentialResourceDraft {
    return {
        name: displayName,
        source: resource.source,
        deliveryPolicy: resource.deliveryPolicy,
        brokerPlacement: resource.brokerPlacement,
        sessionUsePolicy: resource.sessionUsePolicy,
        quotaVisible: resource.quotaVisible ?? true,
        audience: {
            allMembers: resource.allMembersAllowedRoutes,
            groups: new Map(resource.groupGrants.map((grant) => [grant.teamGroupId, grant.allowedRoutes])),
            members: new Map(resource.memberGrants.map((grant) => [grant.teamMembershipId, grant.allowedRoutes])),
        },
        requestPolicy: teamCredentialPolicyDraftFromPolicy(resource.requestPolicy),
        limits: limits.map(teamCredentialLimitDraftFromRow),
        pendingLimit: EMPTY_TEAM_CREDENTIAL_LIMIT_DRAFT,
        unencryptedRecipients,
    };
}

function placementKey(placement: TeamCredentialResourceDraft['brokerPlacement']): string {
    if (placement === null) return '';
    return placement.kind === 'machine' ? `machine:${placement.machineId}` : `pool:${placement.poolId}`;
}

function orderedEntries<TValue>(values: ReadonlyMap<string, TValue>): readonly (readonly [string, TValue])[] {
    return [...values.entries()].sort(([left], [right]) => left.localeCompare(right));
}

function orderedStrings(values: readonly string[] | null): readonly string[] | null {
    return values === null ? null : [...values].sort((left, right) => left.localeCompare(right));
}

export function teamCredentialDraftSourceKey(source: TeamCredentialSourceBindingV1 | null): string | null {
    if (source === null) return null;
    if (source.kind === 'saved_secret') return JSON.stringify([source.v, source.kind, source.resourceId, source.resourceRevision]);
    if (source.kind === 'provider_connection') {
        return JSON.stringify([source.v, source.kind, source.connectionId, source.connectionSecurityFingerprint, source.credentialSlotId]);
    }
    if (source.kind === 'connected_account') {
        return JSON.stringify([
            source.v,
            source.kind,
            buildQualifiedPluginContributionKey(source.target.account.service),
            source.target.account.accountId,
            source.credentialIncarnation,
            source.providerPurpose ? [
                buildQualifiedPluginContributionKey(source.providerPurpose.consumer),
                source.providerPurpose.purpose,
            ] : null,
        ]);
    }
    return JSON.stringify([
        source.v,
        source.kind,
        buildQualifiedPluginContributionKey(source.target.service),
        source.target.groupId,
        source.poolIncarnation,
    ]);
}

function policyKey(policy: TeamCredentialPolicyDraft): unknown {
    return [
        orderedStrings(policy.protocols),
        orderedStrings(policy.allowedModelIds),
        policy.reasoningEffort === null ? null : [
            orderedStrings(policy.reasoningEffort.allowedValues),
            policy.reasoningEffort.defaultValue,
        ],
    ];
}

function limitKey(limit: TeamCredentialLimitDraft): string {
    return JSON.stringify([
        limit.id ?? null,
        limit.subjectKind,
        limit.subjectId,
        limit.metric,
        limit.period,
        limit.maximum,
        limit.enabled ?? true,
    ]);
}

function audienceKey(audience: AudienceDraft): string {
    return JSON.stringify([
        orderedStrings(audience.allMembers),
        orderedEntries(audience.groups).map(([id, routes]) => [id, orderedStrings(routes)]),
        orderedEntries(audience.members).map(([id, routes]) => [id, orderedStrings(routes)]),
    ]);
}

export function teamCredentialResourceDraftFingerprint(draft: TeamCredentialResourceDraft): string {
    return JSON.stringify([
        draft.name,
        teamCredentialDraftSourceKey(draft.source),
        draft.deliveryPolicy.preferredAllowedModes,
        placementKey(draft.brokerPlacement),
        draft.sessionUsePolicy,
        draft.quotaVisible,
        audienceKey(draft.audience),
        policyKey(draft.requestPolicy),
        [...draft.limits].map(limitKey).sort((left, right) => left.localeCompare(right)),
        limitKey(draft.pendingLimit),
        draft.unencryptedRecipients,
    ]);
}

export function teamCredentialUsageLimitDeltaFromDraft(
    draft: readonly TeamCredentialLimitDraft[],
    baseline: readonly TeamCredentialLimitDraft[],
): TeamCredentialResourceReplacementV1['usageLimitDelta'] | 'invalid' {
    if (draft.some((limit) => !teamCredentialLimitMaximumValid(limit) || !teamCredentialLimitSubjectSelected(limit))) {
        return 'invalid';
    }
    const currentIds = new Set(draft.flatMap((limit) => limit.id ? [limit.id] : []));
    const baselineById = new Map(baseline.flatMap((limit) => limit.id ? [[limit.id, limit] as const] : []));
    return {
        upserts: draft.flatMap((limit) => {
            const normalized = { ...limit, maximum: limit.maximum.trim() };
            const previous = limit.id ? baselineById.get(limit.id) : undefined;
            return previous && limitKey(previous) === limitKey(limit) ? [] : [normalized];
        }),
        deleteIds: baseline.flatMap((limit) => limit.id && !currentIds.has(limit.id) ? [limit.id] : []),
    };
}

const DISCLOSURE_ROUTES = ['direct', 'vendor-native'] as const;

function directAudienceKeys(audience: AudienceDraft, route: typeof DISCLOSURE_ROUTES[number]): string[] {
    if (audience.allMembers?.includes(route)) return ['everyone'];
    return [
        ...[...audience.groups].filter(([, routes]) => routes.includes(route)).map(([id]) => `group:${id}`),
        ...[...audience.members].filter(([, routes]) => routes.includes(route)).map(([id]) => `member:${id}`),
    ];
}

export function needsTeamCredentialDisclosureConfirmation(
    draft: TeamCredentialResourceDraft,
    baseline: TeamCredentialResourceDraft,
): boolean {
    if (draft.source === null) return false;
    return DISCLOSURE_ROUTES.some(route => {
        if (!draft.deliveryPolicy.preferredAllowedModes.includes(route)) return false;
        if (!baseline.deliveryPolicy.preferredAllowedModes.includes(route)
            || teamCredentialDraftSourceKey(draft.source) !== teamCredentialDraftSourceKey(baseline.source)) return true;
        const previous = directAudienceKeys(baseline.audience, route);
        return !previous.includes('everyone') && directAudienceKeys(draft.audience, route).some(key => !previous.includes(key));
    });
}

export function teamCredentialDisclosureRecipients(
    draft: TeamCredentialResourceDraft,
    nameOf: (key: string) => string | undefined,
): string[] {
    const keys = new Set(DISCLOSURE_ROUTES.flatMap(route => draft.deliveryPolicy.preferredAllowedModes.includes(route)
        ? directAudienceKeys(draft.audience, route) : []));
    if (keys.has('everyone')) return [t('teams.credentials.audience.everyone')];
    return [...keys].map(key => nameOf(key) ?? t('teams.credentials.limits.unknownSubject'));
}

/**
 * Choosing the `brokered_only` ceiling in the create or edit draft.
 *
 * Applies the protocol's one narrowing rule (child 01 §7.1 rule 5) — the same
 * rule the Home applies to a PATCH and to a full replacement: `both` keeps its
 * broker half, a direct-only grant ends, and no grant gains broker use it did
 * not already carry. Broker grants authored afterwards are ordinary edits.
 */
export function narrowTeamCredentialResourceDraftToBrokeredOnly(
    draft: TeamCredentialResourceDraft,
): TeamCredentialResourceDraft {
    const narrow = (routes: readonly TeamCredentialRouteV1[] | null): readonly TeamCredentialRouteV1[] | null =>
        routes?.includes('brokered') ? ['brokered'] : null;
    const narrowGrants = (grants: AudienceDraft['groups']) => new Map(
        [...grants].flatMap(([id, routes]) => {
            const narrowed = narrow(routes);
            return narrowed === null ? [] : [[id, narrowed] as const];
        }),
    );
    return {
        ...draft,
        deliveryPolicy: { preferredAllowedModes: ['brokered'] },
        audience: {
            allMembers: narrow(draft.audience.allMembers),
            groups: narrowGrants(draft.audience.groups),
            members: narrowGrants(draft.audience.members),
        },
    };
}

/** A source change may narrow a draft. Returning to the saved source restores its saved delivery and access. */
export function selectTeamCredentialDraftSource(
    draft: TeamCredentialResourceDraft,
    candidate: Pick<TeamCredentialSourceCandidateV1, 'source' | 'directExportSupport'>,
    baseline?: TeamCredentialResourceDraft,
): TeamCredentialResourceDraft {
    const sourceKey = teamCredentialDraftSourceKey(candidate.source);
    if (sourceKey === teamCredentialDraftSourceKey(draft.source)) return draft;

    const next = { ...draft, source: candidate.source };
    if (baseline && sourceKey === teamCredentialDraftSourceKey(baseline.source)) {
        return { ...next, deliveryPolicy: baseline.deliveryPolicy, audience: baseline.audience };
    }
    return candidate.directExportSupport === 'unsupported' && draft.deliveryPolicy.preferredAllowedModes.includes('direct')
        ? narrowTeamCredentialResourceDraftToBrokeredOnly(next)
        : next;
}

/** Route-owned draft fields shared by Create and Edit. */
export function useTeamCredentialResourceDraft(input: Readonly<{
    targetKey: string;
    initial?: TeamCredentialResourceDraft;
}>) {
    const initial = input.initial ?? EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT;
    const [draft, setDraftState] = React.useState<TeamCredentialResourceDraft>(initial);
    const [baseline, setBaseline] = React.useState<TeamCredentialResourceDraft>(initial);
    const targetRef = React.useRef(input.targetKey);

    React.useEffect(() => {
        if (targetRef.current === input.targetKey) return;
        targetRef.current = input.targetKey;
        setDraftState(initial);
        setBaseline(initial);
    }, [initial, input.targetKey]);

    const setDraft = React.useCallback((next: React.SetStateAction<TeamCredentialResourceDraft>) => {
        setDraftState(next);
    }, []);
    const reset = React.useCallback((next: TeamCredentialResourceDraft) => {
        setDraftState(next);
        setBaseline(next);
    }, []);
    const appendLoadedLimits = (rows: readonly TeamCredentialUsageLimitV1[]) => {
        // A removed row is still known to the baseline.
        const knownIds = new Set(baseline.limits.map(limit => limit.id));
        const added = rows.filter(row => !knownIds.has(row.id)).map(teamCredentialLimitDraftFromRow);
        if (added.length === 0) return;
        const append = (current: TeamCredentialResourceDraft) => ({ ...current, limits: [...current.limits, ...added] });
        setDraftState(append);
        setBaseline(append);
    };
    /** Follows a name opened later. A name someone is typing stays. */
    const takeOpenedName = (name: string) => {
        if (draft.name !== baseline.name) return;
        const take = (current: TeamCredentialResourceDraft) => ({ ...current, name });
        setDraftState(take);
        setBaseline(take);
    };
    return {
        draft,
        baseline,
        setDraft,
        reset,
        appendLoadedLimits,
        takeOpenedName,
        isDirty: teamCredentialResourceDraftFingerprint(draft) !== teamCredentialResourceDraftFingerprint(baseline),
        hasAudienceChanges: () => audienceKey(draft.audience) !== audienceKey(baseline.audience),
    } as const;
}

export function confirmTeamCredentialDisclosure(
    recipients: readonly string[],
    readableCopyRecipients: readonly string[] = [],
): Promise<boolean> {
    const disclosure = recipients.length > 0
        ? t('teams.credentials.audience.directRecipients', { names: recipients.join(', ') })
        : t('teams.credentials.audience.directRecipientsUnset');
    const readableCopies = readableCopyRecipients.length > 0
        ? t('teams.credentials.share.copiesBody', { names: readableCopyRecipients.join(', '), count: readableCopyRecipients.length })
        : null;
    return Modal.confirm(
        t('teams.credentials.audience.directTitle'),
        readableCopies === null ? disclosure : [disclosure, readableCopies].join('\n\n'),
        {
            confirmText: t(readableCopies === null ? 'teams.credentials.audience.directConfirm' : 'teams.credentials.share.copiesAllow'),
            cancelText: t('common.cancel'),
            destructive: true,
        },
    );
}

type TeamCredentialBrokerPresentation = TeamCredentialResourceSummaryV1['brokerPresentation'];

const NO_MACHINES: readonly never[] = Object.freeze([]);
const NO_POOL_DISPLAY_NAMES: Readonly<Record<string, string | null>> = Object.freeze({});

/** The draft broker location, named for a review or summary line. */
export function teamCredentialBrokerPlacementDraftLabel(input: Readonly<{
    serverId: string;
    placement: TeamCredentialBrokerPlacementV1 | null;
    brokerPresentation: TeamCredentialBrokerPresentation;
    pickerRows: Parameters<typeof presentTeamCredentialBrokerMachineCandidate>[0]['pickerRows'];
    poolDisplayNames?: Readonly<Record<string, string | null>>;
}>): string {
    const { placement } = input;
    if (placement === null) return t('teams.credentials.detail.brokerNone');
    if (placement.kind === 'machine_pool') {
        const pool = input.brokerPresentation.eligiblePools.find((candidate) => candidate.poolId === placement.poolId)
            ?? input.brokerPresentation.selectedPool;
        return brokerPoolChoiceLabel({
            displayName: pool?.poolId === placement.poolId
                ? input.poolDisplayNames?.[placement.poolId] ?? null
                : null,
        });
    }
    return teamCredentialBrokerMachineLabel({
        serverId: input.serverId, machineId: placement.machineId, pickerRows: input.pickerRows,
        unnamedTitle: t('teams.credentials.detail.brokerUnnamedMachine'),
    }) ?? t('teams.credentials.detail.brokerUnnamedMachine');
}

/**
 * The one "where does this credential broker from" editor.
 *
 * Create, edit and source administration all ask the same question of the same
 * Home projection, so they ask it with the same rows, the same radio semantics,
 * the same availability detail and the same repair behaviour. Eligibility and
 * availability stay the Home's answer; this section only renders it and reports
 * the chosen placement back to whichever draft owns it.
 *
 * A Pool that the live catalog cannot list is still offered as a disabled row
 * when it is the saved or the drafted placement — a configuration nobody can
 * see is a configuration nobody can repair — and a chosen Pool can be cleared
 * wherever the caller can do without a broker, which the Machine selector's own
 * clear row cannot do.
 */
export const TeamCredentialBrokerPlacementSection = React.memo(function TeamCredentialBrokerPlacementSection(props: Readonly<{
    scope: ServerAccountScope;
    testIDPrefix: string;
    brokerPresentation: TeamCredentialBrokerPresentation;
    /** The placement the Home has stored, which may name a Pool the catalog no longer lists. */
    savedPlacement: TeamCredentialBrokerPlacementV1 | null;
    placement: TeamCredentialBrokerPlacementV1 | null;
    disabled: boolean;
    onChange: (placement: TeamCredentialBrokerPlacementV1 | null) => void;
    /** Names the credential the choice is for when the editor sits among several (a pool's Shared with Teams). */
    title?: string;
    /** Recipient-safe Pool labels are opened by the mounted owner, never by this draft module. */
    poolDisplayNames?: Readonly<Record<string, string | null>>;
    /**
     * `field`: the Machine as a labelled field that opens its chooser, for a choice made inside another row
     * (a Team's row in the Share sheet). A page's own section otherwise.
     */
    presentation?: 'section' | 'field';
    /** The caller always needs a broker, so its choice can be changed but never cleared. */
    required?: boolean;
}>) {
    const {
        brokerPresentation,
        disabled,
        onChange,
        placement,
        poolDisplayNames = NO_POOL_DISPLAY_NAMES,
        savedPlacement,
        scope,
        testIDPrefix,
    } = props;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const activeScope = useActiveServerAccountScope();
    const homeMachines = useMachineListForServer(scope.serverId);
    const pickerRows = useMachineAdministrationTargetPickerRows();
    const machines = React.useMemo(() => (
        activeScope?.serverId === scope.serverId && activeScope.accountId === scope.accountId
            ? homeMachines ?? NO_MACHINES
            : NO_MACHINES
    ), [activeScope, homeMachines, scope.accountId, scope.serverId]);
    // A resource whose Home offers no Pool for this source has no Pool decision
    // to make, so its custodian's unrelated personal Pool catalog is never
    // hydrated to render an empty group.
    const offersPools = brokerPresentation.eligiblePools.length > 0
        || savedPlacement?.kind === 'machine_pool'
        || placement?.kind === 'machine_pool';
    const poolScopes = React.useMemo(
        () => offersPools ? [{ serverId: scope.serverId, machines }] : [],
        [machines, offersPools, scope.serverId],
    );
    const poolProjection = useMachinePoolProjections(poolScopes)[0];
    const eligiblePoolById = new Map(brokerPresentation.eligiblePools.map((pool) => [pool.poolId, pool]));
    const projectedPools = poolProjection?.accountId === scope.accountId ? poolProjection.pools : [];
    const poolRows = buildMachinePoolRowPresentations(
        projectedPools.filter((candidate) => eligiblePoolById.has(candidate.pool.id)),
        (candidate) => resolveMachinePoolEnabledMemberLabels(candidate, machines).join(', '),
        (candidate) => poolDisplayNames[candidate.pool.id]?.trim() || t('teams.credentials.detail.brokerChosen'),
    );
    const draftPoolPlacement = placement?.kind === 'machine_pool' ? placement : null;
    const savedPoolPlacement = savedPlacement?.kind === 'machine_pool' ? savedPlacement : null;
    const livePoolIds = new Set(poolRows.map((row) => row.view.pool.id));
    /**
     * The Pools this group must still offer even though the live catalog cannot.
     *
     * The saved placement earns a repair row so a configuration the catalog lost
     * stays explainable. The unsaved draft earns one for a different reason: a
     * refresh that drops the Pool somebody just picked would otherwise leave the
     * group with no checked choice at all, hiding their own selection from them.
     */
    const unavailablePoolIds = [savedPoolPlacement?.poolId, draftPoolPlacement?.poolId]
        .filter((poolId, index, ids): poolId is string => poolId !== undefined
            && !livePoolIds.has(poolId)
            && ids.indexOf(poolId) === index);
    /** The Home's own safe presentation of a Pool, whichever projection carries it. */
    const homePoolPresentation = (poolId: string) => eligiblePoolById.get(poolId)
        ?? (brokerPresentation.selectedPool?.poolId === poolId ? brokerPresentation.selectedPool : null);
    const poolProjectionPending = poolProjection?.featureStatus === 'loading'
        || (poolProjection?.featureStatus === 'enabled' && poolProjection.status === 'loading');
    const poolProjectionFailed = poolProjection?.featureStatus === 'error'
        || poolProjection?.status === 'error';
    const poolFeatureUnavailable = poolProjection?.featureStatus === 'disabled';
    const poolChoicesVisible = poolRows.length > 0
        || unavailablePoolIds.length > 0
        || poolProjectionPending
        || poolProjectionFailed;
    const machineSelection = buildTeamCredentialBrokerMachineSelection({
        serverId: scope.serverId,
        eligibleTargets: brokerPresentation.eligibleTargets,
        selectedMachineId: placement?.kind === 'machine' ? placement.machineId : null,
        pickerRows,
        onSelectMachineId: (machineId) => onChange({ kind: 'machine', machineId }),
        onClear: () => onChange(null),
    });

    const machineLabel = props.title ?? t('teams.credentials.detail.brokerLabel');
    const field = props.presentation === 'field';
    const poolSemantics = poolChoicesVisible ? t('machinePools.connectionSemantics') : undefined;
    const machineSelector = (
            <MachineAdministrationTargetSelector
                selection={machineSelection.selection}
                testIDPrefix={testIDPrefix}
                {...(field ? { presentation: 'field' as const, chipLabel: machineLabel } : {})}
                groupTitle={machineLabel}
                unselectedTitle={t('teams.credentials.detail.brokerNone')}
                // With a Pool chosen, the location is that Pool: the Machine line names it rather than asking again.
                chosenTitle={draftPoolPlacement === null ? undefined : teamCredentialBrokerPlacementDraftLabel({
                    serverId: scope.serverId, placement: draftPoolPlacement, brokerPresentation, pickerRows, poolDisplayNames,
                })}
                missingTargetTitle={t('teams.credentials.detail.brokerUnnamedMachine')}
                missingTargetSubtitle={null}
                disabled={disabled}
                resolveCandidateAvailability={(candidate) => resolveTeamCredentialBrokerMachineCandidateAvailability({
                    candidate,
                    availabilityByMachineId: machineSelection.availabilityByMachineId,
                    updateRequiredDetail: t('teams.unavailable.updateRequired'),
                    offlineDetail: t('status.offline'),
                    unavailableDetail: t('common.unavailable'),
                    onlineDetail: t('status.online'),
                })}
                resolveCandidatePresentation={(candidate) => presentTeamCredentialBrokerMachineCandidate({
                    candidate,
                    pickerRows: machineSelection.selection.pickerRows,
                    unnamedTitle: t('teams.credentials.detail.brokerUnnamedMachine'),
                })}
            />
    );

    const poolGroup = poolChoicesVisible || draftPoolPlacement !== null ? (
            <ItemGroup
                {...(field ? { header: 'none' as const } : {
                    title: t('machinePools.myTitle'),
                    description: poolSemantics,
                })}
                accessibilityRole="radiogroup"
                accessibilityLabel={t('machinePools.myTitle')}
                // The Machine above is the other choice, so a lone Pool still shows whether it is the chosen one.
                selectableItemCountOverride={Math.max(2, poolRows.length)}
            >
                {poolProjectionPending || poolProjectionFailed ? (
                    <Item
                        testID={poolProjectionFailed
                            ? `${testIDPrefix}:machine_pool:error`
                            : `${testIDPrefix}:machine_pool:loading`}
                        title={poolProjectionFailed ? t('machinePools.refreshFailed') : t('common.loading')}
                        loading={poolProjectionPending}
                        disabled
                        showChevron={false}
                    />
                ) : null}
                {poolProjectionFailed ? (
                    <Item
                        testID={`${testIDPrefix}:machine_pool:retry`}
                        title={t('common.retry')}
                        accessibilityLabel={`${t('common.retry')}: ${t('machinePools.myTitle')}`}
                        disabled={disabled}
                        onPress={() => {
                            void invalidateMachinePoolProjection(scope.serverId, { forceFeatures: true }).catch(() => {});
                        }}
                        showChevron={false}
                    />
                ) : null}
                {unavailablePoolIds.map((poolId) => {
                    const sourcePresentation = homePoolPresentation(poolId);
                    const title = poolDisplayNames[poolId]?.trim()
                        || t('teams.credentials.detail.brokerChosen');
                    const availability = poolFeatureUnavailable
                        ? t('machinePools.featureUnavailable')
                        : sourcePresentation ? teamCredentialBrokerPoolAvailabilityLabel(
                            sourcePresentation.availability,
                            sourcePresentation.availableMachineCount,
                        ) : t('machinePools.notVerified');
                    return (
                        <Item
                            key={poolId}
                            testID={`${testIDPrefix}:machine_pool:${poolId}`}
                            title={title}
                            detail={availability}
                            accessibilityLabel={`${title}. ${availability}. ${poolId}`}
                            accessibilityRole="radio"
                            webRole="radio"
                            selected={draftPoolPlacement?.poolId === poolId}
                            disabled
                            showChevron={false}
                        />
                    );
                })}
                {poolRows.map((row) => {
                    const sourcePresentation = eligiblePoolById.get(row.view.pool.id)!;
                    const availability = teamCredentialBrokerPoolAvailabilityLabel(
                        sourcePresentation.availability,
                        sourcePresentation.availableMachineCount,
                    );
                    const identity = row.identityDetail ? `${row.memberPreview} · ${row.identityDetail}` : row.memberPreview;
                    return (
                        <Item
                            key={row.view.pool.id}
                            testID={`${testIDPrefix}:machine_pool:${row.view.pool.id}`}
                            title={row.displayName}
                            subtitle={identity || undefined}
                            detail={availability}
                            accessibilityLabel={`${row.accessibilityName}. ${availability}`}
                            accessibilityRole="radio"
                            webRole="radio"
                            selected={draftPoolPlacement?.poolId === row.view.pool.id}
                            disabled={disabled || poolProjection?.featureStatus !== 'enabled'}
                            onPress={() => onChange({ kind: 'machine_pool', poolId: row.view.pool.id })}
                            showChevron={false}
                        />
                    );
                })}
                {/* The Machine selector's own clear row only appears for a Machine
                    target, so without this a chosen Pool would be a one-way door. */}
                {draftPoolPlacement !== null && !props.required ? (
                    <Item
                        testID={`${testIDPrefix}:clear`}
                        title={t('settingsPlugins.targetSelection.clear')}
                        disabled={disabled}
                        onPress={() => onChange(null)}
                        showChevron={false}
                    />
                ) : null}
            </ItemGroup>
    ) : null;

    return (
        <>
            {field ? <HappierField label={machineLabel} theme={pluginTheme}>{machineSelector}</HappierField> : machineSelector}
            {/* A section with nothing to choose, load or clear is not shown. */}
            {field && poolGroup ? (
                <HappierField label={t('machinePools.myTitle')} hint={poolSemantics} theme={pluginTheme}>
                    <ListPresentationProvider value="grouped" pageInsets="contained">{poolGroup}</ListPresentationProvider>
                </HappierField>
            ) : poolGroup}
        </>
    );
});

export function withAudienceEntry(current: AudienceDraft['groups'], id: string, routes: readonly TeamCredentialRouteV1[] | null) { const next = new Map(current); if (routes === null) next.delete(id); else next.set(id, routes); return next; }
export function offeredDeliveryModes(resource: Readonly<{
    deliveryPolicy: TeamCredentialResourceDraft['deliveryPolicy'];
    directExportSupport?: 'supported' | 'mixed' | 'unsupported';
    directExportFailure?: TeamCredentialResourceSummaryV1['directExportFailure'];
}>): readonly TeamCredentialDeliveryModeV1[] {
    const brokered = resource.deliveryPolicy.preferredAllowedModes.includes('brokered');
    const direct = resource.deliveryPolicy.preferredAllowedModes.includes('direct')
        && resource.directExportSupport !== 'unsupported'
        && resource.directExportFailure === undefined;
    return brokered && direct ? ['brokered', 'direct', 'both'] : direct ? ['direct'] : brokered ? ['brokered'] : [];
}
/** Presentation adapter for the existing broker/direct controls; `both` never means native. */
export function teamCredentialAudienceRoutesForMode(mode: TeamCredentialDeliveryModeV1, current: readonly TeamCredentialRouteV1[] | null): readonly TeamCredentialRouteV1[] {
    const routes: TeamCredentialRouteV1[] = mode === 'both' ? ['brokered', 'direct'] : [mode];
    const retained = current?.filter(route => route === 'vendor-native' || routes.includes(route)) ?? [];
    return [...retained, ...routes.filter(route => !retained.includes(route))];
}
export const TeamCredentialDeliveryModeChooser = React.memo(function TeamCredentialDeliveryModeChooser(props: Readonly<{ principalKey: string; principalName: string; modes: readonly TeamCredentialDeliveryModeV1[]; current: readonly TeamCredentialRouteV1[] | null; disabled: boolean; onChoose: (routes: readonly TeamCredentialRouteV1[] | null) => void }>) { return <>{props.modes.map(mode => <Item key={mode} testID={`team-credential-audience-mode:${props.principalKey}:${mode}`} title={deliveryModeLabel(mode)} accessibilityLabel={`${props.principalName}, ${deliveryModeLabel(mode)}`} selected={props.current !== null && props.current.includes('brokered') === (mode !== 'direct') && props.current.includes('direct') === (mode !== 'brokered')} disabled={props.disabled} onPress={() => props.onChoose(teamCredentialAudienceRoutesForMode(mode, props.current))} showChevron={false} />)}{props.current === null ? null : <Item testID={`team-credential-audience-mode:${props.principalKey}:remove`} title={t('teams.credentials.audience.remove')} accessibilityLabel={`${props.principalName}, ${t('teams.credentials.audience.remove')}`} destructive disabled={props.disabled} onPress={() => props.onChoose(null)} showChevron={false} />}</>; });

export const TEAM_CREDENTIAL_REQUEST_PROTOCOL_KINDS: readonly TeamCredentialRequestProtocolKindV1[] = ['openai_responses', 'openai_chat_completions', 'anthropic_messages'];
export function teamCredentialRequestProtocolKindFromProviderProtocol(
    protocol: string,
): TeamCredentialRequestProtocolKindV1 | null {
    switch (protocol) {
        case 'openai-responses': return 'openai_responses';
        case 'openai-chat': return 'openai_chat_completions';
        case 'anthropic': return 'anthropic_messages';
        default: return null;
    }
}
export function teamCredentialPolicyDraftFromPolicy(policy: TeamCredentialRequestPolicyV1 | null): TeamCredentialPolicyDraft { return policy === null ? EMPTY_TEAM_CREDENTIAL_POLICY_DRAFT : { protocols: policy.allowedProtocolKinds, allowedModelIds: policy.allowedModelIds, reasoningEffort: policy.reasoningEffort }; }
export function teamCredentialPolicyFromDraft(draft: TeamCredentialPolicyDraft): TeamCredentialRequestPolicyV1 | null { const protocols = draft.protocols?.length ? [...draft.protocols] : null; const models = draft.allowedModelIds?.length ? [...draft.allowedModelIds] : null; if (protocols === null && models === null && draft.reasoningEffort === null) return null; return { allowedProtocolKinds: protocols, allowedModelIds: models, reasoningEffort: draft.reasoningEffort }; }

/**
 * Reconcile only against a positively loaded canonical model catalog.
 * `null` means support is unknown and therefore preserves every field. This is
 * the shared create/edit policy rule: a source transition may propose dropping
 * known-invalid model constraints, but the UI must confirm before committing
 * the returned draft.
 */
export function reconcileTeamCredentialPolicyDraftForModelCatalog(
    draft: TeamCredentialPolicyDraft,
    supportedModelIds: readonly string[] | null,
): Readonly<{ draft: TeamCredentialPolicyDraft; invalidatedModelIds: readonly string[] }> {
    if (supportedModelIds === null || draft.allowedModelIds === null) {
        return { draft, invalidatedModelIds: [] };
    }
    const supported = new Set(supportedModelIds);
    const invalidatedModelIds = draft.allowedModelIds.filter((modelId) => !supported.has(modelId));
    if (invalidatedModelIds.length === 0) return { draft, invalidatedModelIds };
    const allowedModelIds = draft.allowedModelIds.filter((modelId) => supported.has(modelId));
    return {
        draft: { ...draft, allowedModelIds: allowedModelIds.length > 0 ? allowedModelIds : null },
        invalidatedModelIds,
    };
}

export const TEAM_CREDENTIAL_LIMIT_SUBJECT_KINDS: readonly TeamCredentialUsageLimitSubjectKindV1[] = ['resource', 'each_member', 'team_group', 'team_member'];
export function availableTeamCredentialLimitMetrics(capabilities: TeamCredentialUsageCapabilitiesV1 | undefined): readonly TeamCredentialUsageLimitMetricV1[] {
    if (!capabilities || capabilities.limitCoverage === 'unavailable') return [];
    return [
        ...(capabilities.inferenceRequests === 'available' ? ['inference_requests' as const] : []),
        ...(capabilities.totalTokens === 'available' ? ['total_tokens' as const] : []),
        ...(capabilities.costUsd === 'available' ? ['cost_usd' as const] : []),
    ];
}
export type TeamCredentialLimitEditor = Readonly<{ kind: 'add' } | { kind: 'edit'; index: number }>;

export function stageTeamCredentialLimit(
    draft: TeamCredentialResourceDraft,
    editor: TeamCredentialLimitEditor | null,
    capabilities: TeamCredentialUsageCapabilitiesV1 | undefined,
): readonly TeamCredentialLimitDraft[] | null {
    if (editor === null) return draft.limits;
    const pending = draft.pendingLimit;
    if (!availableTeamCredentialLimitMetrics(capabilities).includes(pending.metric)
        || !teamCredentialLimitMaximumValid(pending)
        || !teamCredentialLimitSubjectSelected(pending)) return null;

    const next = {
        ...pending,
        subjectId: pending.subjectKind === 'team_group' || pending.subjectKind === 'team_member' ? pending.subjectId : '',
    };
    return editor.kind === 'add'
        ? [...draft.limits, next]
        : draft.limits.map((limit, index) => index === editor.index ? next : limit);
}

export const TEAM_CREDENTIAL_LIMIT_PERIODS: readonly TeamCredentialUsageLimitPeriodV1[] = ['day', 'week', 'month'];
export const EMPTY_TEAM_CREDENTIAL_LIMIT_DRAFT: TeamCredentialLimitDraft = Object.freeze({ subjectKind: 'resource', subjectId: '', metric: 'inference_requests', period: 'month', maximum: '', enabled: true });
export function teamCredentialLimitMaximumValid(draft: TeamCredentialLimitDraft) { const value = draft.maximum.trim(); return draft.metric === 'cost_usd' ? /^(?:0|[1-9]\d*)(?:\.\d{1,8})?$/u.test(value) && Number(value) > 0 : /^[1-9]\d*$/u.test(value); }
export function teamCredentialLimitSubjectSelected(draft: TeamCredentialLimitDraft) { return draft.subjectKind === 'resource' || draft.subjectKind === 'each_member' || draft.subjectId.trim() !== ''; }
