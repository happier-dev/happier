import * as React from 'react';
import { type ActionExecuteFailure, createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import {
    LEVELED_SETTINGS_V1, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID, USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY,
    projectStoredAccountUsageLimitRecoveryPreferenceV1, readLeveledSettingChoiceV1, resetStoredAccountLeveledSettingV1,
    type LeveledSettingChoicesV1, type LeveledSettingDescriptorV1, type LeveledSettingIdV1, type LeveledSettingValueV1,
} from '@happier-dev/protocol/teams/leveledSettingsV1';
import {
    buildManagedSessionDefaultsContext, projectManagedSessionDefaultsLayers, resolveLeveledSettingV1,
    resolveManagedSessionDefaultsTeamId, type LeveledSettingDecisionV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext,
    type ManagedSessionDefaultsV1,
} from '@happier-dev/protocol/teams/managedDefaults';

import { buildMemberDefaultsPatch, memberDefaultsAccess } from '@/components/settings/teams/defaults/memberDefaults';
import type { TeamSectionContext } from '@/components/settings/teams/teamSectionContext';
import { useHomeGovernanceSnapshot } from '@/hooks/home/useHomeGovernanceSnapshot';
import { useHomeSessionDefaultsSnapshot } from '@/hooks/home/useHomeSessionDefaultsSnapshot';
import { useProjectSessionDefaults, useProjectSessionDefaultsEditor } from '@/hooks/projects/useProjectSessionDefaults';
import { useTeamBinding } from '@/hooks/teams/useTeamBinding';
import { useTeamGroup } from '@/hooks/teams/useTeamGroups';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readRetainedAccountSettingsRaw, subscribeRawAccountSettingsKeys, subscribeRawAccountSettingsReadiness } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { setHomeSessionDefaults } from '@/sync/ops/home/homeGovernanceOperations';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { editTeamWorkSetting, setTeamPolicy } from '@/sync/ops/teams/teamOperations';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { HappyError } from '@/utils/errors/errors';

import { useLeveledSettingGroupNames } from './useLeveledSettingGroupNames';

export type LeveledSettingPlace =
    | Readonly<{ kind: 'me' }>
    | Readonly<{ kind: 'project'; scope: 'personal' | 'shared'; serverId: string;
        projectRef: NonNullable<ProjectSessionDefaultsContextSelectionV1['projectRef']>;
        sourceRef?: ProjectSessionDefaultsContextSelectionV1['sourceRef'] }>
    | Readonly<{ kind: 'team'; serverId: string; teamId: string }>
    | Readonly<{ kind: 'group'; serverId: string; teamId: string; groupId: string }>
    | Readonly<{ kind: 'home'; serverId: string }>;

type Names = Readonly<{ projectName?: string; teamName?: string; groupName?: string; organization?: string;
    /** What the person calls what a nearer choice was authored on. */
    presetName?: string; crewName?: string; roleName?: string; botName?: string }>;
type Own<Value> = Readonly<{ state: 'unset' } | { state: 'unreadable' } | { state: 'chosen'; value: Value }>;
type Candidate<Value> = Readonly<{ source: LeveledSettingDecisionV1<Value>['source']; names: Names }
    & ({ value: Value } | { unreadable: true })>;
export type LeveledSettingState<Value> = Readonly<{
    status: 'loading' | 'unavailable' | 'ready';
    own: Own<Value>;
    counts: LeveledSettingDecisionV1<Value>;
    next: LeveledSettingDecisionV1<Value>;
    candidates: readonly Candidate<Value>[];
    names: Names;
    canEdit: boolean;
    lock: LeveledSettingDecisionV1<Value>['lock'];
    /** The Team whose defaults count here, for asking somebody there about what it fixed. */
    team?: Readonly<{ scope: ServerAccountScope; teamId: string; settingId: string }> | null;
    /** Only where this place may bind its value: whether it does, and the way to change that. */
    binding: Readonly<{ fixed: boolean; setFixed: (fixed: boolean) => Promise<void> }> | null;
    saving: boolean;
    failure: ActionExecuteFailure | null;
    choose: (value: Value) => Promise<void>;
    reset: () => Promise<void>;
    retry: () => Promise<void>;
}>;

/** What a person chose for themselves about a setting a plugin or an Agent declares: its own record holds that, not the Account's settings. */
export type OwnDeclaredSettingChoice = Readonly<{ status: 'loading' | 'unavailable' } | { status: 'ready'; choices: LeveledSettingChoicesV1 }>;

/** A setting this app doesn't bring itself. `member` is left out where a page shows only what stands there. */
export type DeclaredLeveledSettingRef<Value> = Readonly<{ id: string; descriptor: LeveledSettingDescriptorV1<Value>; member?: OwnDeclaredSettingChoice }>;

/** What is weighed for a declared setting: everything else, and what the person chose in the plugin's own record. */
export function withOwnDeclaredSettingChoice(context: ManagedSessionDefaultsContext, member: OwnDeclaredSettingChoice | undefined): ManagedSessionDefaultsContext {
    if (member?.status === 'ready') return { ...context, memberDefaults: { ...context.memberDefaults, settings: { ...context.memberDefaults?.settings, ...member.choices } } };
    return member?.status === 'unavailable'
        ? { ...context, readFailures: { ...context.readFailures, member: makeFailure('target_unavailable') } } : context;
}

const UNOBSERVED = Symbol('unobserved account settings');
const UNSET = Symbol('unset account choice');
const ME_TEAM = resolveManagedSessionDefaultsTeamId({});
const NO_GROUP_IDS: readonly string[] = Object.freeze([]);
const NO_GROUP_NAMES: ReadonlyMap<string, string | null> = new Map();
function makeFailure(errorCode: string) {
    return { ok: false as const, errorCode, error: errorCode };
}

function readFailure(error: unknown): ActionExecuteFailure {
    return parseActionExecuteFailure(error) ?? (error instanceof HappyError
        ? parseActionExecuteFailure(error.cause) ?? { ...makeFailure(error.code ?? 'action_failed'),
            requestId: error.requestId, details: error.details, effectAttempted: error.effectAttempted, failureCause: error.failureCause }
        : makeFailure('action_failed'));
}

const EMPTY: ManagedSessionDefaultsV1 = Object.freeze({});

function resetChoice<Defaults extends ManagedSessionDefaultsV1>(defaults: Defaults, id: string): Defaults {
    const { [id]: _previous, ...otherSettings } = defaults.settings ?? {};
    // The writer preserves an omitted map for older clients. An empty map clears the last choice.
    return { ...defaults, settings: otherSettings };
}

function domainFailure(failure: HomeDomainFailure<string>): Error & ActionExecuteFailure {
    const { code, kind, requestId, effectAttempted, failureCause, details } = failure;
    const errorCode = code ?? kind;
    return createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, requestId, effectAttempted, failureCause, details });
}

function settingRef(setting: LeveledSettingIdV1 | DeclaredLeveledSettingRef<unknown>): DeclaredLeveledSettingRef<unknown> {
    return typeof setting === 'string' ? { id: setting, descriptor: LEVELED_SETTINGS_V1[setting] } : setting;
}

/** Everything somebody chose where this counts, nearest first, with what ships last. */
export function leveledSettingCandidates<Id extends LeveledSettingIdV1>(context: ManagedSessionDefaultsContext, setting: Id, names: Names,
    nearer?: readonly LeveledSettingNearerLayerV1[], groupNames?: ReadonlyMap<string, string | null>): readonly Candidate<LeveledSettingValueV1<Id>>[];
export function leveledSettingCandidates<Value>(context: ManagedSessionDefaultsContext, setting: DeclaredLeveledSettingRef<Value>, names: Names,
    nearer?: readonly LeveledSettingNearerLayerV1[], groupNames?: ReadonlyMap<string, string | null>): readonly Candidate<Value>[];
export function leveledSettingCandidates(context: ManagedSessionDefaultsContext, setting: LeveledSettingIdV1 | DeclaredLeveledSettingRef<unknown>, names: Names,
    nearer: readonly LeveledSettingNearerLayerV1[] = [], groupNames: ReadonlyMap<string, string | null> = NO_GROUP_NAMES): readonly Candidate<unknown>[] {
    const { id, descriptor } = settingRef(setting);
    const candidates = projectManagedSessionDefaultsLayers({ ...context, agentTargetKey: '',
        nearerChoices: Object.fromEntries(nearer.map(({ source, settings }) => [source, { settings }])) }).layers.flatMap<Candidate<unknown>>(layer => {
        if (layer.source === 'explicit') return [];
        const groupName = layer.groupId === undefined ? undefined : groupNames.get(layer.groupId);
        const candidateNames = groupName == null ? names : { ...names, groupName };
        const choice = readLeveledSettingChoiceV1(layer.defaults?.settings, id, descriptor, layer.source === 'member');
        if (layer.readFailure || choice?.ok === false) return [{ source: layer.source, names: candidateNames, unreadable: true }];
        return choice?.ok ? [{ source: layer.source, names: candidateNames, value: choice.value }] : [];
    });
    const shipped = resolveLeveledSettingV1({ id, descriptor });
    if (shipped.status === 'available' && shipped.value !== undefined) candidates.push({ source: shipped.source, value: shipped.value, names });
    return candidates;
}

/** A Team or Home may ask somebody else first; the page opens that request. */
type ApprovalPending = TeamSectionContext['requestApproval'];

export function useLeveledSetting<Id extends LeveledSettingIdV1>(setting: Id, place: LeveledSettingPlace | null,
    onApprovalPending?: ApprovalPending): LeveledSettingState<LeveledSettingValueV1<Id>>;
export function useLeveledSetting<Value>(setting: DeclaredLeveledSettingRef<Value>, place: Exclude<LeveledSettingPlace, { kind: 'me' }>,
    onApprovalPending?: ApprovalPending): LeveledSettingState<Value>;
export function useLeveledSetting(setting: LeveledSettingIdV1 | DeclaredLeveledSettingRef<unknown>, place: LeveledSettingPlace | null,
    onApprovalPending?: ApprovalPending): LeveledSettingState<unknown> {
    type Value = unknown;
    const { id, descriptor, member } = settingRef(setting);
    const declared = typeof setting !== 'string';
    const me = place?.kind === 'me';
    const project = place?.kind === 'project' ? place : null;
    const teamPlace = place?.kind === 'team' || place?.kind === 'group' ? place : null;
    const groupId = teamPlace?.kind === 'group' ? teamPlace.groupId : null;
    const home = place?.kind === 'home';
    const meScope = useActiveServerAccountScope(undefined, me);
    const homeScope = useServerCredentialAccountScopeResolution(home ? place.serverId : null);
    const projectRead = useProjectSessionDefaults({ projectRef: project?.projectRef, sourceRef: project?.sourceRef, demanded: project !== null });
    const projectEditor = useProjectSessionDefaultsEditor({ read: projectRead, scope: project?.scope === 'shared' ? 'project' : 'personal-project' });
    const teamBinding = useTeamBinding(teamPlace?.serverId ?? (me ? meScope?.serverId ?? '' : ''), teamPlace?.teamId ?? ME_TEAM ?? '');
    const team = teamBinding.kind === 'bound' && teamBinding.state.kind === 'ready' ? teamBinding.state : null;
    const group = useTeamGroup({ scope: team?.scope ?? null, address: team?.address ?? null, groupId: groupId ?? '', enabled: groupId !== null });
    const scope = me ? meScope : home ? homeScope.kind === 'bound' ? homeScope.scope : null
        : project ? projectRead.scope : teamBinding.kind === 'bound' ? teamBinding.scope : null;
    const governance = useHomeGovernanceSnapshot(home ? scope : null);
    const homeDefaults = useHomeSessionDefaultsSnapshot(me && ME_TEAM === null ? scope : null);

    const subscribeAccount = React.useCallback((listener: () => void) => {
        if (!scope || declared) return () => {};
        const keys = id === USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID
            ? [id, USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY] : [id];
        const unsubscribeKey = subscribeRawAccountSettingsKeys(scope, keys, listener);
        const unsubscribeReadiness = subscribeRawAccountSettingsReadiness(scope, listener);
        return () => { unsubscribeKey(); unsubscribeReadiness(); };
    }, [scope, id, declared]);
    const readAccountChoice = React.useCallback((): unknown => {
        const raw = scope && !declared ? readRetainedAccountSettingsRaw(scope) : undefined;
        if (raw === undefined) return UNOBSERVED;
        if (id === USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID) {
            const choice = projectStoredAccountUsageLimitRecoveryPreferenceV1(raw);
            return choice === undefined ? UNSET : choice;
        }
        return Object.hasOwn(raw, id) ? raw[id] : UNSET;
    }, [scope, id, declared]);
    const accountChoice = React.useSyncExternalStore(subscribeAccount, readAccountChoice, readAccountChoice);

    const admitted = projectRead.data?.context;
    const stored = accountChoice === UNOBSERVED || accountChoice === UNSET ? null : StrictJsonValueSchema.safeParse(accountChoice);
    const memberDefaults = declared ? { settings: {} }
        : accountChoice === UNOBSERVED ? admitted?.memberDefaults
        : { settings: accountChoice === UNSET ? {} : { [id]: stored?.success ? stored.data : null } };
    const policy = getOrganizationPolicySessionDefaults(readOrganizationPolicy());
    const capturedContext = withOwnDeclaredSettingChoice(buildManagedSessionDefaultsContext({
        context: admitted,
        ...(team ? { primaryTeamId: team.team.id, team: team.team } : {}),
        ...(home ? { home: governance?.data?.policy.sessionDefaults } : {}),
        ...(me && ME_TEAM === null ? { home: homeDefaults?.data?.homeDefaults } : {}),
        memberDefaults, policy,
    }), member);
    const homeFailure = me && !homeDefaults?.data ? homeDefaults?.error : null;
    const context = homeFailure ? { ...capturedContext, readFailures: { ...capturedContext.readFailures,
        home: makeFailure('code' in homeFailure && typeof homeFailure.code === 'string' ? homeFailure.code : homeFailure.kind),
    } } : capturedContext;
    const effectiveGroupIds = context.groupIds?.length ? context.groupIds : NO_GROUP_IDS;
    // The Group editor can inspect a Group outside the viewer's effective memberships.
    const namedGroupIds = React.useMemo(() => groupId === null ? effectiveGroupIds
        : effectiveGroupIds.includes(groupId) ? [groupId] : NO_GROUP_IDS, [effectiveGroupIds, groupId]);
    const groupNames = useLeveledSettingGroupNames(scope, context, [id], namedGroupIds);
    const groupName = groupId === null ? null : groupNames.get(groupId);
    const names: Names = {
        projectName: projectRead.data?.source?.name,
        teamName: projectRead.data?.teamName ?? team?.team.name,
        organization: context.policyDefaults?.organization,
    };
    const teamRepair = team?.team.policy.managedDefaultsStatus === 'repair_required';
    const groupLayer = groupId ? context.teamDefaults?.groups[groupId] : undefined;
    const placeSource = me ? 'member' : project ? project.scope === 'shared' ? 'project' : 'personal-project'
        : home ? 'home' : groupId ? 'group' : 'team';
    const ownDefaults = (me ? context.memberDefaults : project ? projectEditor.defaults
        : home ? context.homeDefaults : groupId ? groupLayer : context.teamDefaults?.team) ?? EMPTY;
    const teamFixed = placeSource === 'team' && Object.hasOwn(context.teamDefaults?.team.fixedSettings ?? {}, id);
    const choice = readLeveledSettingChoiceV1(teamFixed ? context.teamDefaults?.team.fixedSettings : ownDefaults.settings,
        id, descriptor, me);
    const unreadable = ((placeSource === 'team' || placeSource === 'group') && teamRepair)
        || placeSource !== 'group' && Boolean(context.readFailures?.[placeSource]);
    const own: Own<Value> = unreadable || choice?.ok === false ? { state: 'unreadable' }
        : choice?.ok ? { state: 'chosen', value: choice.value } : { state: 'unset' };
    const nextDefaults = resetChoice(ownDefaults, id);
    const admittedContext = groupId ? { ...context, groupIds: [groupId] } : context;
    const counts = resolveLeveledSettingV1({ ...admittedContext, id, descriptor });
    const nextContext: ManagedSessionDefaultsContext = me ? { ...admittedContext, memberDefaults: nextDefaults }
        : project ? project.scope === 'shared' ? { ...admittedContext, projectDefaults: nextDefaults }
            : { ...admittedContext, personalProjectDefaults: nextDefaults }
        : home ? { ...admittedContext, homeDefaults: nextDefaults }
        : { ...admittedContext, teamDefaults: {
            team: groupId ? admittedContext.teamDefaults?.team ?? EMPTY : nextDefaults,
            groups: groupId ? { ...admittedContext.teamDefaults?.groups, [groupId]: nextDefaults } : admittedContext.teamDefaults?.groups ?? {},
        } };
    const next = resolveLeveledSettingV1({ ...nextContext, id, descriptor });

    let status: LeveledSettingState<Value>['status'] = 'loading';
    if (!place) status = 'unavailable';
    else if (project) status = projectRead.data ? member?.status === 'loading' ? 'loading' : 'ready'
        : projectRead.status === 'error' || projectRead.status === 'unavailable' ? 'unavailable' : 'loading';
    else if (home) status = governance?.data ? 'ready' : governance?.error
        || (homeScope.kind !== 'resolving' && homeScope.kind !== 'bound') ? 'unavailable' : 'loading';
    else if (teamPlace || (me && ME_TEAM !== null)) status = team && (!groupId || group.status === 'ready' && group.group) ? 'ready'
        : groupId !== null && group.status !== 'loading' || teamBinding.kind === 'bound' && teamBinding.state.kind === 'unavailable'
            || teamBinding.kind !== 'bound' && teamBinding.kind !== 'resolving' ? 'unavailable' : 'loading';
    else if (accountChoice !== UNOBSERVED && (homeDefaults?.data || homeFailure)) status = 'ready';

    const homePolicy = governance?.data?.policy;
    const editTeam = async (edit: Parameters<typeof editTeamWorkSetting>[0]['edit']) => {
        if (!scope || !team) return;
        const result = await editTeamWorkSetting({ scope, address: team.address, settingId: id, edit });
        if (result.kind === 'failed') throw domainFailure(result.failure);
    };
    // The Team's own page changes what the Team fixed; everywhere below it that is settled.
    const locked = counts.lock !== null && !(teamFixed && counts.source === 'team');
    const write = !scope || status !== 'ready' || locked ? null
        : me ? async (value: Value | undefined) => {
            const { sync } = await import('@/sync/sync');
            const written = await sync.mutateAccountSettingsOnce({
                expectedSettingsScope: scope,
                expectedSettingsVersion: null,
                rebaseOnConflict: true,
                mutate(raw) {
                    const settings = value === undefined ? resetStoredAccountLeveledSettingV1(raw, id) : { ...raw, [id]: value };
                    return { settings, value: undefined };
                },
            });
            if (written.status === 'conflict' || written.status === 'outcomeUnknown') {
                throw createActionExecuteFailureError(makeFailure(written.status === 'conflict'
                    ? 'account_settings_mutation_conflict' : 'account_settings_mutation_outcome_unknown'));
            }
        } : project && projectEditor.access.editable && !unreadable ? async (value: Value | undefined) => {
            const defaults = projectEditor.defaults;
            await projectEditor.save(value === undefined ? resetChoice(defaults, id)
                : { ...defaults, settings: { ...defaults.settings, [id]: StrictJsonValueSchema.parse(value) } });
        } : home && homePolicy && governance?.data?.capabilities.manageTeamCreationPolicy && !governance.stale
            ? async (value: Value | undefined) => {
                const sessionDefaults = value === undefined ? nextDefaults
                    : { ...ownDefaults, settings: { ...ownDefaults.settings, [id]: StrictJsonValueSchema.parse(value) } };
                const result = await setHomeSessionDefaults({ scope, expectedRevision: homePolicy.revision,
                    sessionDefaults: Object.keys(sessionDefaults).length > 0 ? sessionDefaults : null });
                if (result.kind === 'failed') throw domainFailure(result.failure);
                if (result.kind === 'approval_pending') onApprovalPending?.(result.artifactId);
            } : teamPlace && team?.mutationsAvailable && !teamRepair && (!groupId || group.isCurrent) && memberDefaultsAccess(teamPlace, team.team.capabilities, group.group?.capabilities).editable
                ? async (value: Value | undefined) => {
                    if (!groupId) return editTeam(value === undefined ? { kind: 'take_out' }
                        : { kind: 'choose', value: StrictJsonValueSchema.parse(value) });
                    const defaults = value === undefined ? nextDefaults
                        : { ...ownDefaults, settings: { ...ownDefaults.settings, [id]: StrictJsonValueSchema.parse(value) } };
                    const result = await setTeamPolicy({ scope, address: team.address, ...buildMemberDefaultsPatch(teamPlace, defaults) });
                    if (result.kind === 'failed') throw domainFailure(result.failure);
                } : null;

    const intentKey = JSON.stringify([id, scope?.serverId, scope?.accountId, place?.kind, project?.projectRef.projectKey,
        project?.sourceRef?.sourceId, project?.scope, teamPlace?.teamId, groupId]);
    type Save = Readonly<{ key: string; intent: { value: Value | undefined } | { fixed: boolean }; failure: ActionExecuteFailure | null }>;
    const pending = React.useRef<string | null>(null);
    const [savingKey, setSavingKey] = React.useState<string | null>(null);
    const [refusal, setRefusal] = React.useState<Save | null>(null);
    // A press while the last one is still saving (a stepper, a switch): the newest one is saved right after it.
    const waiting = React.useRef<Omit<Save, 'failure'> | null>(null);
    const save = async (intent: Save['intent']) => {
        if (!write) return;
        if (pending.current) {
            waiting.current = { key: intentKey, intent };
            return;
        }
        if ('fixed' in intent ? own.state !== 'chosen' || intent.fixed === teamFixed
            : intent.value === undefined ? own.state === 'unset' : own.state === 'chosen' && sameStrictJsonValue(own.value, intent.value)) return;
        pending.current = intentKey;
        setSavingKey(intentKey);
        setRefusal(null);
        try {
            if ('fixed' in intent) {
                await editTeam(intent.fixed && own.state === 'chosen' ? { kind: 'fix', value: StrictJsonValueSchema.parse(own.value) } : { kind: 'free' });
                return;
            }
            if (intent.value !== undefined && !descriptor.read(intent.value)?.ok) {
                throw createActionExecuteFailureError(makeFailure('invalid_parameters'));
            }
            await write(intent.value);
        } catch (error) {
            if (isTeamActionApprovalPendingError(error)) onApprovalPending?.(error.registration);
            else {
                const newest = waiting.current?.key === intentKey ? waiting.current.intent : intent;
                waiting.current = null;
                setRefusal({ key: intentKey, intent: newest, failure: readFailure(error) });
            }
        } finally {
            pending.current = null;
            setSavingKey(null);
        }
    };
    React.useEffect(() => {
        const next = waiting.current;
        if (savingKey !== null || !next) return;
        waiting.current = null;
        if (next.key === intentKey) void save(next.intent);
    }, [savingKey]);
    return {
        status, own, counts, next, candidates: leveledSettingCandidates(admittedContext, { id, descriptor }, names, [], groupNames),
        names: groupName == null ? names : { ...names, groupName }, lock: counts.lock,
        team: scope && admittedContext.primaryTeamId ? { scope, teamId: admittedContext.primaryTeamId, settingId: id } : null,
        canEdit: write !== null, saving: savingKey === intentKey, failure: refusal?.key === intentKey ? refusal.failure : null,
        binding: placeSource === 'team' && own.state === 'chosen' ? { fixed: teamFixed, setFixed: fixed => save({ fixed }) } : null,
        choose: value => save({ value: id === USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID && value === 'inherit' ? undefined : value }),
        reset: () => save({ value: undefined }), retry: async () => { if (refusal?.key === intentKey) await save(refusal.intent); },
    };
}
