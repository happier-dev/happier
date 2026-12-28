import * as React from 'react';
import type { PrincipalRefV1} from '@happier-dev/protocol/teams/principal';
import type { SessionAccessCreationDecisionV1, SessionAccessCreationRefusalV1, SessionAccessPrincipalSummaryV1} from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
// The workspace's router: a hosted pane (the Session's Share) navigates through its destination owner.
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import type { SessionInitialAccessDraftV1 } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';

import type { SessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { buildNewSessionDraftContinueRoute } from '@/components/sessions/drafts/newSessionDraftNavigation';
import { useNewSessionHostNavigation, useNewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import { presentTeamSignInRequired } from '@/components/teams/entry/teamSignInRequirement';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { useTeamGroupNameProjectionDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { getTempData, storeTempData } from '@/utils/sessions/tempDataStore';

import { useSessionAccessTeamNames } from './useSessionAccessTeamNames';
import { presentSessionAccessFailure, presentSessionAccessReason } from './presentSessionAccessFailure';
import { projectSessionAccessChipSummary } from './projectSessionAccessChipSummary';
import { projectSessionAccessPrincipal } from './projectSessionAccessEditorSnapshot';
import { projectSessionAccessContextChange } from './projectSessionAccessContextChange';
import { sessionAccessGrantMutation } from './sessionAccessGrantMutation';
import { projectSessionAccessDelegationControl, sessionAccessSubjectKey } from './projectSessionAccessEditorSnapshot';
import { SessionAccessApiError, resolveSessionAccessCreationDecision, resolveSessionAccessPrincipals } from '@/sync/api/session/sessionAccessApi';
import { useSessionAccessDirectory, type SessionAccessDirectoryTeamContext } from './useSessionAccessDirectory';
import { createSessionAccessQuery } from './sessionAccessQuery';
import type {
    SessionAccessEditorActions,
    SessionAccessCandidateRowModel,
    SessionAccessEditorController,
    SessionAccessGrantRowModel,
    SessionAccessLevel,
    SessionAccessPrincipalPresentation,
    SessionAccessUiError,
    SessionAccessUiReason,
} from './sessionAccessEditorTypes';

const ACCESS_LEVEL_OPTIONS: readonly SessionAccessLevel[] = ['view', 'edit', 'admin'];

type TeamCreationObservation = SessionAccessCreationDecisionV1 | SessionAccessCreationRefusalV1 | SessionAccessUiError | null;

function presentCreationReadFailure(error: unknown): SessionAccessUiError {
    const issue = presentSessionAccessFailure(error);
    return {
        ...issue,
        message: issue.code === 'session_access_request_failed' || issue.code === 'session_access_failed'
            ? t('session.access.contextPolicyUnavailable') : issue.message,
        retryable: issue.retryable && (!(error instanceof SessionAccessApiError) || error.status === undefined || error.status >= 500),
    };
}

function unavailableTeam(): SessionAccessUiError {
    return { code: 'session_access_subject_not_found', message: t('teams.errors.notFound'), retryable: false };
}

type TeamSignInIntent = Readonly<{
    kind: 'newSessionTeamSignIn';
    draftId: string;
    draftScope: ServerAccountScope;
    scope: ServerAccountScope;
    teamId: string;
}>;

function principalKindLabel(subject: PrincipalRefV1): string {
    return subject.kind === 'account' ? t('session.access.account')
        : subject.kind === 'team' ? t('session.access.team') : t('session.access.group');
}

function fallbackPrincipal(subject: PrincipalRefV1): SessionAccessPrincipalPresentation {
    const identifier = subject.kind === 'account' ? subject.accountId : subject.kind === 'team' ? subject.teamId : `${subject.teamId}/${subject.groupId}`;
    const label = `${principalKindLabel(subject)} · ${identifier}`;
    return { ref: subject, key: sessionAccessSubjectKey(subject), displayName: label, accessibilityLabel: label };
}

function projectCreationDecisionPolicy(decision: SessionAccessCreationDecisionV1): SessionAccessDirectoryTeamContext {
    return {
        teamId: decision.teamId,
        name: decision.teamName,
        sessionCreationPolicy: decision.requiredByPolicy ? 'team_required' : decision.defaultGrant ? 'team_default' : 'private_default',
        externalSharingPolicy: decision.externalSharingPolicy,
    };
}

/**
 * The New Session access draft, edited entirely in the synchronized creation
 * document.
 *
 * It shares the exact editor component, row projector and directory sources
 * with the live controller and differs only in where a change lands: a draft
 * row is local, so adding, changing and removing are immediate and need no
 * acknowledgement, and the value travels to the server once — as the canonical
 * `initialAccess` of the fresh-create transaction. It issues no grant mutation,
 * writes no Follow, read or notification state, and applies no Team policy: the
 * creating transaction revalidates every subject, level and delegation.
 */
export function useNewSessionAccessDraftController(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    draftScope: ServerAccountScope | null;
    access: SessionInitialAccessDraftV1 | null;
    primaryTeamId: string | null;
    availability: SessionCollaborationAvailability;
    homeReconciled?: boolean;
    /** The Team whose default row was already offered, or that came with a stored draft and so isn't a new choice. */
    enteredContextTeamId: React.RefObject<string | null>;
    /**
     * Whether a mounted editor presentation is actually demanding candidate
     * discovery. The composer keeps this controller mounted for its chip label,
     * which is projected from authored grants alone; the Home directory is
     * detail work and must not start until the editor is open.
     */
    demanded: boolean;
    onChange: (next: SessionInitialAccessDraftV1 | null) => void;
    onPrimaryTeamIdChange: (next: string | null) => void;
}>): SessionAccessEditorController & Readonly<{ placementPending: boolean }> {
    const { access, availability, demanded, draftId, draftScope, enteredContextTeamId, onChange, onPrimaryTeamIdChange, primaryTeamId, scope } = input;
    const { teamSignInIntentId } = useNewSessionHostParams<{ teamSignInIntentId?: string }>();
    const { router: hostRouter } = useNewSessionHostNavigation();
    const draftServerId = draftScope?.serverId;
    const draftAccountId = draftScope?.accountId;
    const teamSignInOrigin = React.useMemo(() => {
        if (!draftServerId || !draftAccountId) {
            return { pathname: '/new', search: new URLSearchParams({ draftId }).toString() };
        }
        const { pathname, params } = buildNewSessionDraftContinueRoute(draftId, { serverId: draftServerId, accountId: draftAccountId });
        return { pathname, search: new URLSearchParams({ ...params, spawnServerId: scope.serverId }).toString() };
    }, [draftId, draftServerId, draftAccountId, scope.serverId]);
    const viewerProfile = useShareViewerProfile(scope);
    const [query] = React.useState(createSessionAccessQuery);
    const setQuery = query.write;
    const [revision, setRevision] = React.useState(0);
    const [explainedReason, setExplainedReason] = React.useState<Readonly<{ code: string; message: string }> | null>(null);
    const [creationDecisionRetryRevision, setCreationDecisionRetryRevision] = React.useState(0);
    // An answer belongs to the Team it was read for. For another one nothing has been read yet.
    const creationRequestKey = availability === 'available' && primaryTeamId !== null
        ? JSON.stringify([scope.serverId, scope.accountId, primaryTeamId, creationDecisionRetryRevision]) : null;
    const [creationRead, setCreationRead] = React.useState<Readonly<{ key: string; outcome: TeamCreationObservation }> | null>(null);
    const creationOutcome = creationRead !== null && creationRead.key === creationRequestKey ? creationRead.outcome : undefined;
    // The Home's typed sign-in refusal belongs to its Team choice.
    const creationReadError = creationOutcome === null ? unavailableTeam()
        : creationOutcome && 'message' in creationOutcome ? creationOutcome : null;
    const creationRefusal = creationOutcome && 'code' in creationOutcome && !('message' in creationOutcome) ? creationOutcome : null;
    const creationDecision = creationOutcome && !('code' in creationOutcome) ? creationOutcome : null;
    const [contextRefusal, setContextRefusal] = React.useState<SessionAccessCreationRefusalV1 | null>(null);
    const teamRefusal = contextRefusal ?? creationRefusal;
    // Read at press time: navigation is not an input of the projected reason.
    const router = useRouter();
    const routerRef = React.useRef(router);
    routerRef.current = router;
    const [pendingSelection, setPendingContextDecision] = React.useState<Readonly<{ scopeKey: string; teamId: string; retry: number }> | null>(null);
    const [pendingConfirmation, setPendingConfirmation] = React.useState<Readonly<{
        scopeKey: string;
        decision: SessionAccessCreationDecisionV1 | null;
    }> | null>(null);
    const [contextDecisionError, setContextDecisionError] = React.useState<SessionAccessUiError | null>(null);
    // Candidate names serve accounts and Groups; Team names remain live in the
    // existing qualified Team owner, including after restoring a draft.
    const scopeKey = JSON.stringify([scope.serverId, scope.accountId]);
    const pendingContextDecision = pendingSelection?.scopeKey === scopeKey ? pendingSelection : null;
    const confirmation = pendingConfirmation?.scopeKey === scopeKey ? pendingConfirmation : null;
    const pendingContextTarget = React.useMemo(() => confirmation?.decision
        ? projectCreationDecisionPolicy(confirmation.decision) : null, [confirmation]);
    const [resolvedPrincipals, setResolvedPrincipals] = React.useState<Readonly<{
        scopeKey: string;
        values: Readonly<Record<string, SessionAccessPrincipalSummaryV1>>;
    }>>({ scopeKey, values: {} });
    const resolved = resolvedPrincipals.scopeKey === scopeKey ? resolvedPrincipals.values : {};
    React.useEffect(() => {
        setPendingContextDecision(null);
        setPendingConfirmation(null);
        setContextDecisionError(null);
        setContextRefusal(null);
    }, [scopeKey]);
    const grants = React.useMemo(() => access?.grants ?? [], [access]);
    const subjectsKey = React.useMemo(() => JSON.stringify(
        [...new Map(grants.map(({ subject }) => [sessionAccessSubjectKey(subject), subject] as const))]
            .sort(([left], [right]) => left.localeCompare(right)).map(([, subject]) => subject),
    ), [grants]);
    const subjects = React.useMemo(
        () => JSON.parse(subjectsKey) as SessionInitialAccessDraftV1['grants'][number]['subject'][],
        [subjectsKey],
    );
    const teamNames = useSessionAccessTeamNames(scope, subjects);
    const groupLabelInputs = React.useMemo(() => Object.values(resolved).flatMap((principal) =>
        principal.kind === 'group' ? [{ id: principal.groupId, name: principal.name }] : []), [resolved]);
    const openedGroupDisplayNames = useTeamGroupNameProjectionDisplayNames({ scope, groups: groupLabelInputs });
    const names = React.useMemo<Readonly<Record<string, SessionAccessPrincipalPresentation>>>(() => {
        const next: Record<string, SessionAccessPrincipalPresentation> = {};
        for (const principal of Object.values(resolved)) {
            const projected = projectSessionAccessPrincipal(
                principal,
                { accountId: scope.accountId, profile: viewerProfile },
                principal.kind === 'group' ? openedGroupDisplayNames.get(principal.groupId) : undefined,
            );
            next[projected.key] = projected;
        }
        return next;
    }, [openedGroupDisplayNames, resolved, scope.accountId, viewerProfile]);
    const grantsRef = React.useRef(grants);
    grantsRef.current = grants;

    // A creation access draft is carried atomically by the fresh-create
    // transaction wherever the target Home shares Sessions at all.
    const editable = availability === 'available';

    const publish = React.useCallback((next: readonly SessionInitialAccessDraftV1['grants'][number][]) => {
        onChange(next.length === 0 ? null : { grants: [...next] });
    }, [onChange]);

    const contextTeams = React.useMemo<readonly SessionAccessDirectoryTeamContext[]>(() => grants
        .filter((grant) => grant.subject.kind === 'team')
        .map((grant) => ({ teamId: grant.subject.kind === 'team' ? grant.subject.teamId : '', name: teamNames.get(grant.subject.kind === 'team' ? grant.subject.teamId : '') ?? names[sessionAccessSubjectKey(grant.subject)]?.displayName ?? t('session.access.team') })), [grants, names, teamNames]);

    // Candidate discovery is editor detail and waits for an open presentation.
    // The primary Team's creation decision comes from the server-owned create
    // contract; it must not cause the detailed directory to mount in the chip.
    const directory = useSessionAccessDirectory({
        scope, availability, contextTeams, operations: {}, revision,
        teamSignInOrigin,
        enabled: editable && demanded,
    });
    const creationDecisionRevision = React.useRef(0);
    const creationDecisionCache = React.useRef<Readonly<{
        key: string;
        value?: TeamCreationObservation;
        pending?: Promise<TeamCreationObservation>;
    }> | null>(null);
    React.useEffect(() => {
        const requestKey = creationRequestKey;
        if (requestKey === null || primaryTeamId === null) {
            creationDecisionRevision.current += 1;
            creationDecisionCache.current = null;
            setCreationRead(null);
            return;
        }
        const cached = creationDecisionCache.current;
        if (cached?.key === requestKey && cached.value !== undefined) {
            setCreationRead({ key: requestKey, outcome: cached.value });
            return;
        }
        const revision = ++creationDecisionRevision.current;
        let active = true;
        setCreationRead(null);
        const pending = cached?.key === requestKey && cached.pending
            ? cached.pending
            : resolveSessionAccessCreationDecision({
                scope, availability, teamId: primaryTeamId,
                // The request is shared across StrictMode replays. Effect
                // liveness is checked by each consumer below; this predicate
                // only cancels the shared request when its scope/retry key is
                // no longer the active cache entry.
                isCurrent: () => creationDecisionCache.current?.key === requestKey,
            }).catch(presentCreationReadFailure).then((decision) => {
                if (creationDecisionCache.current?.key === requestKey) {
                    creationDecisionCache.current = { key: requestKey, value: decision };
                }
                return decision;
            });
        if (creationDecisionCache.current?.key !== requestKey || creationDecisionCache.current.pending !== pending) {
            creationDecisionCache.current = { key: requestKey, pending };
        }
        void pending.then((decision) => {
            if (active && creationDecisionRevision.current === revision) setCreationRead({ key: requestKey, outcome: decision });
        });
        return () => { active = false; };
    }, [availability, creationRequestKey, primaryTeamId, scope.accountId, scope.serverId]);
    const resolveRevision = React.useRef(0);
    React.useEffect(() => {
        setResolvedPrincipals((current) => current.scopeKey === scopeKey ? current : { scopeKey, values: {} });
        if (!editable || !demanded || subjects.length === 0) return;
        const requestRevision = ++resolveRevision.current;
        let active = true;
        void resolveSessionAccessPrincipals({
            scope, availability, subjects,
            isCurrent: () => active && resolveRevision.current === requestRevision,
        }).then((principals) => {
            if (!active || resolveRevision.current !== requestRevision) return;
            setResolvedPrincipals((current) => {
                const base = current.scopeKey === scopeKey ? current.values : {};
                const next = { ...base };
                for (const principal of principals) {
                    next[sessionAccessSubjectKey(principal)] = principal;
                }
                return { scopeKey, values: next };
            });
        }).catch(() => {});
        return () => { active = false; };
    }, [availability, demanded, editable, scope.accountId, scope.serverId, scopeKey, subjects]);
    const primaryTeamDecisionPolicy = React.useMemo(
        () => creationDecision ? projectCreationDecisionPolicy(creationDecision) : null,
        [creationDecision],
    );
    // Directory rows are presentation and discovery only. Creation policy is
    // authoritative only when the selected-Home server has returned its typed
    // decision; a missing decision must never be inferred from a cached row.
    const primaryTeamPolicy = primaryTeamDecisionPolicy;
    const primaryTeamPolicyUnavailable = primaryTeamId !== null && creationReadError !== null;
    // Private still means no recipients. A restored draft can leave a Team
    // without a decision once its audience is empty.
    const privateWithoutTeam = primaryTeamId !== null && creationOutcome === null && grants.length === 0;
    const teamRefusalReason = React.useMemo(() => {
        if (!teamRefusal) return null;
        if (teamRefusal.code === 'session_access_authentication_unavailable') return presentSessionAccessReason(teamRefusal.code);
        return presentTeamSignInRequired({
            code: teamRefusal.code, teamId: teamRefusal.teamId, serverId: scope.serverId,
            accepted: teamRefusal.accepted,
            origin: () => {
                if (!contextRefusal || !draftServerId || !draftAccountId) return teamSignInOrigin;
                // A return URL can reopen a draft. Only a choice made in that draft may change its Team.
                const intentId = storeTempData({
                    kind: 'newSessionTeamSignIn', draftId,
                    draftScope: { serverId: draftServerId, accountId: draftAccountId },
                    scope: { serverId: scope.serverId, accountId: scope.accountId },
                    teamId: contextRefusal.teamId,
                } satisfies TeamSignInIntent);
                const query = new URLSearchParams(teamSignInOrigin.search);
                query.set('teamSignInIntentId', intentId);
                return { pathname: teamSignInOrigin.pathname, search: query.toString() };
            },
            navigate: (href) => routerRef.current.push(href as Href),
        });
    }, [contextRefusal, draftId, draftServerId, draftAccountId, scope.serverId, scope.accountId, teamRefusal, teamSignInOrigin]);
    // Signing in again on this Home is the natural boundary: the decision is read again then, not polled.
    React.useEffect(() => subscribeHomeCredentialChange((event) => {
        if (event.serverId !== scope.serverId) return;
        setContextRefusal(null);
        setCreationDecisionRetryRevision((value) => value + 1);
    }), [scope.serverId]);
    const primaryTeamDecisionPending = primaryTeamId !== null && creationOutcome === undefined;

    const rows = React.useMemo<readonly SessionAccessGrantRowModel[]>(() => grants.map((grant) => {
        const key = sessionAccessSubjectKey(grant.subject);
        const requiredByTeamPolicy = grant.subject.kind === 'team'
            && grant.subject.teamId === primaryTeamId
            && primaryTeamPolicy?.sessionCreationPolicy === 'team_required';
        const teamName = grant.subject.kind === 'team' ? teamNames.get(grant.subject.teamId) : null;
        const principal = grant.subject.kind === 'team' && teamName
            ? projectSessionAccessPrincipal({ kind: 'team', teamId: grant.subject.teamId, name: teamName })
            : names[key] ?? fallbackPrincipal(grant.subject);
        return {
            grant: grant.subject,
            principal,
            level: editable
                ? { kind: 'editable', value: grant.accessLevel, options: ACCESS_LEVEL_OPTIONS
                    .filter((value) => !requiredByTeamPolicy || value !== 'view') }
                : { kind: 'locked', value: grant.accessLevel, reason: { code: 'session_access_sharing_unavailable', message: t('session.collaboration.accessUnavailableReason') } },
            permissionDelegation: projectSessionAccessDelegationControl({
                accessLevel: grant.accessLevel,
                canApprovePermissions: grant.canApprovePermissions,
                canChange: editable,
                reason: { code: 'session_access_sharing_unavailable', message: t('session.collaboration.accessUnavailableReason') },
            }),
            removal: requiredByTeamPolicy
                ? { kind: 'blocked', reason: { code: 'session_access_team_policy_required', message: t('session.access.required') } }
                : editable
                ? { kind: 'allowed' }
                : { kind: 'blocked', reason: { code: 'session_access_sharing_unavailable', message: t('session.collaboration.accessUnavailableReason') } },
            requiredByTeamPolicy,
            operation: { kind: 'idle' },
        };
    }), [editable, grants, names, teamNames, primaryTeamId, primaryTeamPolicy?.sessionCreationPolicy]);

    const replace = React.useCallback((subject: PrincipalRefV1, next: SessionInitialAccessDraftV1['grants'][number] | null) => {
        if (!editable) return;
        if (subject.kind === 'team' && subject.teamId === primaryTeamId
            && primaryTeamPolicy?.sessionCreationPolicy === 'team_required'
            && (next === null || next.accessLevel === 'view')) return;
        const key = sessionAccessSubjectKey(subject);
        const current = grantsRef.current;
        const index = current.findIndex((grant) => sessionAccessSubjectKey(grant.subject) === key);
        if (next === null) {
            if (index < 0) return;
            publish(current.filter((_, position) => position !== index));
            return;
        }
        publish(index < 0 ? [...current, next] : current.map((grant, position) => (position === index ? next : grant)));
    }, [editable, primaryTeamId, primaryTeamPolicy?.sessionCreationPolicy, publish]);

    /**
     * The one place a Team-policy floor is derived, for every route into a Team
     * context: a reviewed context change, a restored draft, and the Team
     * credential's visibility requirement all land here instead of seeding their
     * own grant at their own level.
     *
     * Both Team-context policies start from the same collaborative V1 proposal —
     * Edit with no delegation. Only `team_required` is enforced whenever its
     * policy is known; `team_default` merely proposes its row when this editor
     * actually enters the context, so a later removal stays the creator's
     * explicit private override and survives normal draft restoration.
     */
    const contextCreationPolicy = primaryTeamPolicy?.sessionCreationPolicy;
    React.useEffect(() => {
        const entering = enteredContextTeamId.current !== primaryTeamId;
        if (primaryTeamId === null) enteredContextTeamId.current = null;
        else if (contextCreationPolicy) enteredContextTeamId.current = primaryTeamId;
        if (!editable || primaryTeamId === null || primaryTeamDecisionPending) return;
        if (contextCreationPolicy !== 'team_required'
            && !(entering && contextCreationPolicy === 'team_default')) return;
        const subject = { kind: 'team' as const, teamId: primaryTeamId };
        const existing = grantsRef.current.find((grant) => sessionAccessSubjectKey(grant.subject) === sessionAccessSubjectKey(subject));
        if (existing && existing.accessLevel !== 'view') return;
        replace(subject, sessionAccessGrantMutation(subject, { accessLevel: 'edit', canApprovePermissions: false }));
    }, [contextCreationPolicy, editable, enteredContextTeamId, primaryTeamDecisionPending, primaryTeamId, replace]);

    const submitContext = React.useCallback((decision: SessionAccessCreationDecisionV1 | null) => {
        if (decision) {
            const key = JSON.stringify([scope.serverId, scope.accountId, decision.teamId, creationDecisionRetryRevision]);
            creationDecisionCache.current = { key, value: decision };
        } else {
            setPendingContextDecision(null);
        }
        onPrimaryTeamIdChange(decision?.teamId ?? null);
        setPendingConfirmation(null);
        setContextDecisionError(null);
    }, [creationDecisionRetryRevision, onPrimaryTeamIdChange, scope.accountId, scope.serverId]);

    React.useEffect(() => {
        const request = pendingContextDecision;
        if (request === null) return;
        let active = true;
        void resolveSessionAccessCreationDecision({
            scope, availability, teamId: request.teamId,
            isCurrent: () => active,
        }).then((decision) => {
            if (!active) return;
            if (decision !== null && 'code' in decision) {
                setPendingContextDecision(null);
                setContextDecisionError(null);
                setContextRefusal(decision);
                return;
            }
            if (decision === null) {
                setPendingContextDecision(null);
                setContextDecisionError(unavailableTeam());
                return;
            }
            const target = projectCreationDecisionPolicy(decision);
            setPendingContextDecision(null);
            setContextDecisionError(null);
            const consequences = projectSessionAccessContextChange({
                target,
                current: primaryTeamPolicy,
                grants: grantsRef.current,
            });
            if (consequences.length > 0) {
                setPendingConfirmation({ scopeKey, decision });
                return;
            }
            submitContext(decision);
        }).catch((error) => {
            if (!active) return;
            const issue = presentCreationReadFailure(error);
            if (!issue.retryable) setPendingContextDecision(null);
            setContextDecisionError(issue);
        });
        return () => { active = false; };
    }, [availability, pendingContextDecision, primaryTeamPolicy, scope.accountId, scope.serverId, scopeKey, submitContext]);

    const setContext = React.useCallback((teamId: string | null) => {
        if (!editable || primaryTeamId === teamId || creationDecision?.requiredByPolicy === true) return;
        if (teamId === null && (creationRefusal !== null || privateWithoutTeam)) {
            setContextRefusal(null);
            submitContext(null);
            return;
        }
        if (primaryTeamDecisionPending || primaryTeamPolicyUnavailable) return;
        setContextRefusal(null);
        if (teamId !== null && teamId !== primaryTeamId) {
            setContextDecisionError(null);
            setExplainedReason(null);
            setPendingContextDecision((current) => ({ scopeKey, teamId, retry: (current?.scopeKey === scopeKey && current.teamId === teamId ? current.retry : 0) + 1 }));
            return;
        }
        const current = primaryTeamPolicy;
        if (primaryTeamId !== null && !current) return;
        const consequences = projectSessionAccessContextChange({ target: null, current, grants: grantsRef.current });
        if (consequences.length > 0) {
            setPendingConfirmation({ scopeKey, decision: null });
            return;
        }
        submitContext(null);
    }, [creationDecision?.requiredByPolicy, creationRefusal, editable, primaryTeamDecisionPending, primaryTeamId, primaryTeamPolicy, primaryTeamPolicyUnavailable, privateWithoutTeam, scopeKey, submitContext]);

    React.useEffect(() => {
        if (typeof teamSignInIntentId !== 'string' || !editable || !scope.accountId || !draftScope
            || primaryTeamDecisionPending) return;
        const intent = getTempData<TeamSignInIntent>(teamSignInIntentId);
        hostRouter.setParams({ teamSignInIntentId: undefined });
        if (intent?.kind !== 'newSessionTeamSignIn' || intent.draftId !== draftId
            || !areServerAccountScopesEqual(intent.draftScope, draftScope)
            || !areServerAccountScopesEqual(intent.scope, scope)) return;
        setContext(intent.teamId);
    }, [draftId, draftScope, editable, hostRouter, primaryTeamDecisionPending, scope, setContext, teamSignInIntentId]);

    const retryContent = React.useCallback(() => {
        if (pendingContextDecision !== null) {
            setContextDecisionError(null);
            setPendingContextDecision((current) => current === null ? current : { ...current, retry: current.retry + 1 });
        } else {
            setCreationDecisionRetryRevision((value) => value + 1);
        }
        setRevision((value) => value + 1);
    }, [pendingContextDecision]);
    const creationIssue = contextDecisionError ?? (primaryTeamPolicyUnavailable ? creationReadError : null);
    const contextUnavailableReason: SessionAccessUiReason | undefined = creationIssue ? {
        code: creationIssue.code,
        message: creationIssue.message,
        ...(creationIssue.retryable ? { action: { label: t('common.retry'), onPress: retryContent } } : {}),
    } : undefined;
    const actions = React.useMemo<SessionAccessEditorActions>(() => ({
        setQuery,
        retryContent,
        retryDirectory: (kind) => { directory.retry(kind); setRevision((value) => value + 1); },
        loadMore: (kind) => directory.loadMore(kind),
        retryMutation: () => {},
        addPrincipal: (subject) => {
            // Candidate additions use the neutral direct-share default. A
            // primary-Team required floor is composed only by the reviewed
            // context transition below from that Team's server projection.
            replace(subject, sessionAccessGrantMutation(subject, { accessLevel: 'view', canApprovePermissions: false }));
            setQuery('');
        },
        setAccessLevel: (subject, level) => {
            const existing = grantsRef.current.find((grant) => sessionAccessSubjectKey(grant.subject) === sessionAccessSubjectKey(subject));
            if (!existing) return;
            replace(subject, sessionAccessGrantMutation(subject, { accessLevel: level, canApprovePermissions: level === 'view' ? false : existing.canApprovePermissions }));
        },
        setPermissionDelegation: (subject, enabled) => {
            const existing = grantsRef.current.find((grant) => sessionAccessSubjectKey(grant.subject) === sessionAccessSubjectKey(subject));
            if (!existing || existing.accessLevel === 'view') return;
            replace(subject, sessionAccessGrantMutation(subject, { accessLevel: existing.accessLevel, canApprovePermissions: enabled }));
        },
        // A draft principal has never been granted anything, so removing it is
        // immediate and confirmation would be ceremony without consequence.
        requestRemove: (subject) => replace(subject, null),
        confirmRemove: (subject) => replace(subject, null),
        cancelRemove: () => {},
        explain: (reason) => {
            if (reason !== teamRefusalReason && reason.code !== creationIssue?.code) setExplainedReason(reason);
        },
        setContext,
        confirmContext: () => { if (confirmation) submitContext(confirmation.decision); },
        cancelContext: () => setPendingConfirmation(null),
        clearAccess: () => {
            onChange(null);
            onPrimaryTeamIdChange(null);
        },
        // A draft has no committed audience yet: there is nothing to prepare or inspect
        // until the Session and its grants exist.
        prepareAccess: () => {},
        toggleAllRecipients: () => {},
        loadMoreRecipients: () => {},
    }), [confirmation, creationIssue?.code, directory, replace, retryContent, setContext, submitContext, teamRefusalReason]);

    // The context choice already carries the refusal. The Teams directory leaves that Team out.
    const refusedContextTeamKey = teamRefusal
        ? sessionAccessSubjectKey({ kind: 'team', teamId: teamRefusal.teamId }) : null;
    // Candidate presentation is captured as it is chosen so the selected row
    // keeps its real name without a second identity lookup.
    const sections = React.useMemo(() => directory.sections.map((section) => {
        const offered = section.kind === 'team' && refusedContextTeamKey !== null
            ? (rows: readonly SessionAccessCandidateRowModel[]) => rows.filter((row) => row.principal.key !== refusedContextTeamKey)
            : null;
        return {
            ...section,
            // The list keeps resolved rows by this key, so the row it now leaves out is part of it.
            ...(offered ? { candidates: offered(section.candidates), resolverKey: `${section.resolverKey ?? section.kind}:without:${refusedContextTeamKey}` } : {}),
            ...(section.resolveCandidates ? {
                resolveCandidates: async (...args: Parameters<NonNullable<typeof section.resolveCandidates>>) => {
                    const resolvedCandidates = await section.resolveCandidates!(...args);
                    const candidates = offered ? offered(resolvedCandidates) : resolvedCandidates;
                    setResolvedPrincipals((current) => {
                        // Copy-on-first-change: unchanged names keep their identity so the
                        // rows around them are not rebuilt by a search that found nothing new.
                        const base = current.scopeKey === scopeKey ? current.values : {};
                        let next: Record<string, SessionAccessPrincipalSummaryV1> | null = null;
                        for (const candidate of candidates) {
                            const summary = candidate.principalSummary;
                            if (!summary || (next ?? base)[candidate.principal.key] === summary) continue;
                            const updated: Record<string, SessionAccessPrincipalSummaryV1> = next ?? { ...base };
                            updated[candidate.principal.key] = summary;
                            next = updated;
                        }
                        return next === null ? current : { scopeKey, values: next };
                    });
                    return candidates;
                },
            } : {}),
        };
    }), [directory.sections, refusedContextTeamKey, scopeKey]);

    const defaultGrant = creationDecision?.defaultGrant;
    const differsFromDefault = primaryTeamId === null
        ? grants.length > 0
        : grants.some((grant) => grant.subject.kind !== 'team' || grant.subject.teamId !== primaryTeamId) ? true
        : creationDecision?.teamId !== primaryTeamId ? false
        : defaultGrant === null ? grants.length > 0
        : grants.length !== 1 || !grants.some((grant) => grant.subject.kind === 'team'
            && grant.subject.teamId === primaryTeamId
            && grant.accessLevel === defaultGrant?.accessLevel
            && grant.canApprovePermissions === defaultGrant?.canApprovePermissions);

    const noTeamContextLabel = t(grants.length === 0 ? 'session.access.private' : 'session.access.noPrimaryTeam');

    return {
        query,
        placementPending: differsFromDefault || primaryTeamPolicyUnavailable || contextDecisionError !== null
            || pendingContextDecision !== null || confirmation !== null || explainedReason !== null
            || input.homeReconciled === true || (!editable && grants.length > 0),
        actions,
        model: {
            revision,
            accessMode: editable ? 'editable' : 'read_only',
            ...(editable ? {} : { readOnlyReason: { code: 'session_access_sharing_unavailable', message: t('session.collaboration.accessUnavailableReason') } }),
            content: { phase: 'ready', hasLastAcknowledgedSnapshot: true },
            owner: null,
            grants: rows,
            directory: { sections },
            summary: projectSessionAccessChipSummary({ grants: rows, audienceComplete: true }),
            context: {
                primaryTeamId,
                ...(contextUnavailableReason ? { operation: 'error' as const, unavailableReason: contextUnavailableReason }
                    : pendingContextDecision ? { operation: 'saving' as const } : {}),
                options: [
                    { teamId: null, label: noTeamContextLabel,
                        ...(primaryTeamPolicy?.sessionCreationPolicy === 'team_required' ? { blockedReason: {
                            code: 'session_access_team_policy_required', message: t('session.access.required'),
                        } } : primaryTeamPolicyUnavailable && !privateWithoutTeam && contextUnavailableReason ? {
                            blockedReason: contextUnavailableReason,
                        } : {}) },
                    ...[
                        ...(primaryTeamPolicy && !directory.teamContexts.some((team) => team.teamId === primaryTeamPolicy.teamId) ? [primaryTeamPolicy] : []),
                        ...(teamRefusal && !directory.teamContexts.some((team) => team.teamId === teamRefusal.teamId)
                            ? [{ teamId: teamRefusal.teamId, name: teamRefusal.teamName }] : []),
                        ...directory.teamContexts,
                    ].map((team) => ({ teamId: team.teamId, label: team.name,
                        ...(teamRefusalReason && team.teamId === teamRefusal?.teamId ? { blockedReason: teamRefusalReason }
                        : primaryTeamDecisionPending || pendingContextDecision?.teamId === team.teamId ? { blockedReason: {
                            code: 'session_access_context_policy_unavailable', message: t('session.access.contextPolicyUnavailable'),
                        } } : creationDecision?.requiredByPolicy === true && team.teamId !== primaryTeamId
                            ? { blockedReason: { code: 'session_access_team_policy_required', message: t('session.access.required') } }
                            : team.teamId === primaryTeamId && primaryTeamPolicyUnavailable && contextUnavailableReason
                                ? { blockedReason: contextUnavailableReason } : {}),
                    })),
                ],
                ...(confirmation ? { confirmation: {
                    teamId: confirmation.decision?.teamId ?? null,
                    label: pendingContextTarget?.name ?? noTeamContextLabel,
                    consequences: projectSessionAccessContextChange({
                        target: pendingContextTarget,
                        current: primaryTeamPolicy,
                        grants,
                    }),
                } } : {}),
            },
            ...(explainedReason
                ? { notice: { message: explainedReason.message, reason: explainedReason } }
                : input.homeReconciled
                    ? { notice: { message: t('session.access.homeReconciled'), reason: {
                        code: 'session_access_home_reconciled', message: t('session.access.homeReconciled'),
                    } } }
                : editable || grants.length === 0
                    ? {}
                    : { notice: { message: t('session.collaboration.accessUnavailableReason'), action: 'clear_access' as const } }),
        },
    };
}
