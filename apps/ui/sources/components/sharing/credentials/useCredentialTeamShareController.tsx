import * as React from 'react';
import type {
    TeamCredentialBrokerPlacementV1,
    TeamCredentialResourceSummaryV1,
    TeamCredentialRouteV1,
    TeamCredentialSourceCandidateListOutputV1,
} from '@happier-dev/protocol/teams';

import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { TeamCredentialAudiencePrincipal } from '@/components/settings/teams/credentials/TeamCredentialAudiencePicker';
import {
    audienceSummary,
    credentialApprovalFailureMessage,
    credentialDeleteFailureMessage,
    credentialDirectExportFailureMessage,
    credentialFailureMessage,
    resourceDirectExposure,
} from '@/components/settings/teams/credentials/teamCredentialPresentation';
import {
    confirmTeamCredentialDisclosure,
    EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT,
    offeredDeliveryModes,
} from '@/components/settings/teams/credentials/teamCredentialEditorDraft';
import { onlyTeamCredentialBrokerPlacement } from '@/components/settings/teams/credentials/teamCredentialBrokerMachineSelection';
import { submitTeamCredentialOffer } from '@/components/settings/teams/credentials/teamCredentialOfferSubmit';
import {
    findTeamCredentialResourceOfferingHint,
    findTeamCredentialSourceCandidateForHint,
    teamCredentialSourceLocatorForHint,
} from '@/components/settings/teams/credentials/teamCredentialSourceHint';
import { resourceStateLabel } from '@/components/settings/teams/credentials/readinessPresentation';
import type { TeamCredentialSourceHint } from '@/components/settings/teams/teamsRoutes';
import type { TeamCredentialSourceCandidatePresentationV1 } from '@/hooks/teams/composeTeamCredentialProviderSourceOffer';
import { useTeamCredentialResource, useTeamCredentialResources, useTeamCredentialSourceCandidates } from '@/hooks/teams/useTeamCredentialResources';
import type { TeamCredentialPoolAccountsRead } from '@/hooks/teams/useTeamCredentialPoolAccounts';
import { useTeamCredentialShareAvailability, useTeamCredentialShareStates } from '@/hooks/teams/useTeamCredentialShares';
import type { TeamCredentialUnencryptedMember } from '@/sync/domains/teams/teamCredentialShareContract';
import { teamCredentialReadableCopyRecipients } from '@/components/settings/teams/credentials/teamCredentialReadableCopies';
import { ACCOUNT_ENCRYPTION_SETTINGS_PATH, teamCredentialPoolIsReviewable } from '@/components/settings/teams/credentials/TeamCredentialShareReview';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useTeamCredentialProviderSourceOffers } from '@/hooks/teams/useTeamCredentialProviderSourceOffers';
import { randomUUID } from '@/platform/randomUUID';
import { useProviderSettingsTarget, type ProviderSettingsMachineRowV1 } from '@/providers/hooks/targetMachine';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { deleteTeamCredentialResource, listTeamCredentialSourceResources, updateTeamCredentialResource } from '@/sync/ops/teams/teamCredentialOperations';
import { t } from '@/text';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { presentSharePrincipal } from '../sharePrincipalPresentation';
import type {
    ShareGrantRowModel,
    SharePrincipalPresentation,
    ShareUiReason,
} from '../shareSheetTypes';

type BrokerPresentation = TeamCredentialSourceCandidateListOutputV1['brokerPresentation'];

/** What the chosen Team's Home answered about offering this exact credential to it. */
export type CredentialTeamOffer = Readonly<{
    candidate: TeamCredentialSourceCandidatePresentationV1;
    /** The Home's own answer: only a credential manager chooses where use runs and who in the Team gets it. */
    managesAudience: boolean;
    brokerPresentation: BrokerPresentation;
    /** The Team's people without encryption, who could only get a copy the server can read. */
    unencryptedMembers: readonly TeamCredentialUnencryptedMember[];
}>;

/** What the sharer agreed to for a share this Team holds, and why it can't change here. */
type HeldAgreement = Readonly<{
    /** `null` when it can't be read now: then it is neither shown nor sent. */
    unencryptedRecipients: boolean | null; locked: ShareUiReason | null }>;
const NEW_AGREEMENT: HeldAgreement = Object.freeze({ unencryptedRecipients: false, locked: null });

type Resolution =
    /** `held` is the offer's own administration record when the Team already holds it. */
    | Readonly<{ kind: 'offer'; offer: CredentialTeamOffer; held?: TeamCredentialResourceSummaryV1; agreement?: HeldAgreement }>
    | Readonly<{ kind: 'refused'; reason: ShareUiReason }>;

type SharedState = Readonly<{
    offer: CredentialTeamOffer;
    resourceId: string;
    revision: number;
    /** The Home's Team-wide grant, if it is editable here. */
    routes: readonly TeamCredentialRouteV1[] | null;
    audience: ReturnType<typeof lockedUse> | null;
    placement: TeamCredentialBrokerPlacementV1 | null;
    agreement: HeldAgreement;
}>;

type Phase =
    | Readonly<{ kind: 'resolving' }>
    | Readonly<{ kind: 'placement'; offer: CredentialTeamOffer; routes: readonly TeamCredentialRouteV1[] }>
    | Readonly<{ kind: 'level'; offer: CredentialTeamOffer }>
    | Readonly<{ kind: 'creating'; offer: CredentialTeamOffer; routes: readonly TeamCredentialRouteV1[]; placement: TeamCredentialBrokerPlacementV1 | null; approval: boolean }>
    | Readonly<{ kind: 'shared'; shared: SharedState; saving: 'level' | 'placement' | 'copies' | 'remove' | null; error: string | null }>
    | Readonly<{ kind: 'refused'; reason: ShareUiReason }>
    | Readonly<{ kind: 'failed'; offer: CredentialTeamOffer; routes: readonly TeamCredentialRouteV1[]; placement: TeamCredentialBrokerPlacementV1 | null; message: string }>;

/** Where one Team's use runs, as its row shows it. */
type PlacementRow = Readonly<{
    brokerPresentation: BrokerPresentation;
    placement: TeamCredentialBrokerPlacementV1 | null;
    editable: boolean;
}>;

/** An offer this Team already holds: its row opens on the offer's own administration read. */
type HeldOffer = Readonly<{ resourceId: string }>;

type SelectedMember = Extract<TeamCredentialAudiencePrincipal, { kind: 'member' }>;

type TeamShareRow = Readonly<{
    teamId: string;
    /** Set for a Team that held the credential when the sheet opened; null for one added here. */
    held: HeldOffer | null;
    principal: SharePrincipalPresentation;
    /** The create's retry identity: retrying the same offer never offers this credential twice. */
    requestId: string;
    phase: Phase;
    /** Null selects the whole Team. An empty selection waits for a member or an explicit switch back. */
    members: readonly SelectedMember[] | null;
    confirmingRemove: boolean;
}>;

const VALUE_ROUTES: readonly TeamCredentialRouteV1[] = Object.freeze(['brokered', 'direct']);
const USE_ROUTES: readonly TeamCredentialRouteV1[] = Object.freeze(['brokered']);
const OWN_LOGIN_ROUTES: readonly TeamCredentialRouteV1[] = Object.freeze(['direct']);

function directOffered(offer: CredentialTeamOffer): boolean {
    return offeredDeliveryModes({
        deliveryPolicy: { preferredAllowedModes: VALUE_ROUTES },
        directExportSupport: offer.candidate.candidate.directExportSupport,
        directExportFailure: offer.candidate.candidate.directExportFailure,
    }).includes('direct');
}

/** Why this row cannot reach "Give them the value", in the source owner's own words. */
function directRefusal(offer: CredentialTeamOffer): ShareUiReason {
    const candidate = offer.candidate.candidate;
    return {
        code: 'credential_direct_unavailable',
        message: credentialDirectExportFailureMessage(candidate.directExportFailure, candidate.directExportSupport, candidate.source)
            ?? t('teams.credentials.edit.directUnsupported'),
    };
}

function levelOf(routes: readonly TeamCredentialRouteV1[]): 'view' | 'edit' {
    return routes.includes('direct') ? 'edit' : 'view';
}

function blockedLevels(offer: CredentialTeamOffer, ownLoginOnly: boolean, members: TeamShareRow['members']): readonly ('view' | 'edit')[] {
    if (members?.length === 0) return ['view', 'edit'];
    if (ownLoginOnly) return ['view'];
    return directOffered(offer) ? [] : ['edit'];
}

function lockedUse(reason: ShareUiReason, routes = USE_ROUTES): Extract<ShareGrantRowModel['level'], { kind: 'locked' }> {
    return { kind: 'locked', value: levelOf(routes), reason };
}

function rowModel(row: TeamShareRow, ownLoginOnly: boolean): ShareGrantRowModel {
    const { phase } = row;
    const base = { grant: row.principal.ref, principal: row.principal };
    const loading: ShareUiReason = { code: 'resolving', message: t('common.loading') };
    // A held offer is withdrawn only once its row has opened on it; forgetting the row would not withdraw it.
    // Its reason is the level's own, so the row says it once, with its way out on the same line.
    const removal: ShareGrantRowModel['removal'] = row.confirmingRemove ? { kind: 'confirming', consequences: [] }
        : row.held !== null && phase.kind !== 'shared'
            ? { kind: 'blocked', reason: phase.kind === 'refused' ? phase.reason : loading }
            : { kind: 'allowed' };
    switch (phase.kind) {
        case 'resolving':
            return { ...base, level: lockedUse(loading), removal, operation: { kind: 'saving' } };
        case 'placement':
            return { ...base, level: lockedUse({ code: 'credential_placement_required', message: t('shareSheet.credentials.reasons.choosePlacement') }), removal, operation: { kind: 'idle' } };
        case 'level':
            return { ...base, level: { kind: 'editable', value: 'view', unchosen: true, options: ['view', 'edit'],
                blocked: blockedLevels(phase.offer, ownLoginOnly, row.members) },
                removal, operation: { kind: 'idle' } };
        case 'creating':
            return {
                ...base,
                level: lockedUse(phase.approval
                    ? { code: 'credential_approval_pending', message: t('teams.credentials.approvalPending') }
                    : { code: 'saving', message: t('common.loading') }, phase.routes),
                removal: { kind: 'blocked', reason: { code: 'saving', message: t('common.loading') } },
                operation: { kind: 'saving' },
            };
        case 'refused':
            return { ...base, level: lockedUse(phase.reason), removal, operation: { kind: 'idle' } };
        case 'failed':
            return { ...base, level: lockedUse({ code: 'credential_offer_failed', message: phase.message }, phase.routes), removal,
                operation: { kind: 'error', error: { code: 'credential_offer_failed', message: phase.message, retryable: true } } };
        case 'shared': {
            const { shared } = phase;
            const level: ShareGrantRowModel['level'] = shared.routes === null
                ? shared.audience ?? lockedUse({ code: 'credential_admin_chooses', message: t('shareSheet.credentials.reasons.adminChooses') })
                : shared.agreement.locked ? lockedUse(shared.agreement.locked, shared.routes)
                : directOffered(shared.offer)
                    ? { kind: 'editable', value: levelOf(shared.routes), options: ['view', 'edit'],
                        ...(ownLoginOnly && shared.routes.includes('direct') ? { blocked: ['view'] } : {}) }
                    : lockedUse(directRefusal(shared.offer));
            const operation: ShareGrantRowModel['operation'] = phase.saving === 'remove' ? { kind: 'removing' }
                : phase.saving !== null ? { kind: 'saving' }
                    : phase.error ? { kind: 'error', error: { code: 'credential_share_failed', message: phase.error, retryable: false } }
                        : { kind: 'idle' };
            return { ...base, level, removal, operation };
        }
    }
}

/**
 * Shares a credential through the Team credential owner. A manager can offer it to everyone in
 * the Team or to selected members. The Home owns the audience, broker and delivery decisions.
 */
export function useCredentialTeamShareController(input: Readonly<{
    scope: ServerAccountScope;
    source: TeamCredentialSourceHint;
    /** Opens the Team's page for an offer, where its owner can turn it on or withdraw it. */
    openResource: (teamId: string, resourceId: string, section?: 'access') => void;
    /** The Pool's accounts as the sheet lists them; `null` when the credential isn't a Pool. */
    pool: TeamCredentialPoolAccountsRead | null;
    /** Use through the holding machine gives members nothing. */
    ownLoginOnly: boolean;
}>) {
    const { scope, source, ownLoginOnly } = input;
    const poolRef = React.useRef(input.pool);
    poolRef.current = input.pool;
    const openResource = useEventCallback(input.openResource);
    const heldRefusal = React.useCallback((teamId: string, held: HeldOffer, reason: ShareUiReason): Phase => ({
        kind: 'refused',
        reason: { ...reason, action: { label: t('shareSheet.credentials.reasons.openShared'), onPress: () => openResource(teamId, held.resourceId) } },
    }), [openResource]);
    const [openRowRequest, setOpenRowRequest] = React.useState<Readonly<{ key: string }> | undefined>(undefined);
    const [rows, setRows] = React.useState<ReadonlyMap<string, TeamShareRow>>(() => new Map());
    const rowsRef = React.useRef(rows);
    rowsRef.current = rows;
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const { requestApproval } = useActionApprovalContinuation({
        scopeKey: `${scope.serverId}:${scope.accountId}:credential-share`,
        serverId: scope.serverId,
        onExecuted: () => {},
    });

    const update = React.useCallback((teamId: string, next: (row: TeamShareRow) => TeamShareRow | null) => {
        if (!mounted.current) return;
        setRows((current) => {
            const row = current.get(teamId);
            if (!row) return current;
            const replaced = next(row);
            const map = new Map(current);
            if (replaced === null) map.delete(teamId); else map.set(teamId, replaced);
            return map;
        });
    }, []);
    const setPhase = React.useCallback((teamId: string, phase: Phase) => {
        update(teamId, (row) => ({ ...row, phase, confirmingRemove: false,
            members: phase.kind === 'shared' ? null : row.members }));
    }, [update]);

    // The Teams that already hold this credential open as their own rows, from the source owner's administration read.
    React.useEffect(() => {
        const abort = new AbortController();
        const read = async () => {
            let cursor: string | null = null;
            do {
                const outcome = await listTeamCredentialSourceResources({
                    scope, source: teamCredentialSourceLocatorForHint(source), signal: abort.signal, cursor,
                });
                if (abort.signal.aborted || outcome.kind !== 'succeeded') return;
                const offers = outcome.value.resources.flatMap((resource) => resource.team === null ? [] : [{ team: resource.team, resource }]);
                setRows((current) => {
                    const added = offers.filter(({ team }) => !current.has(team.id));
                    if (added.length === 0) return current;
                    const next = new Map(current);
                    for (const { team, resource } of added) {
                        const held: HeldOffer = { resourceId: resource.id };
                        next.set(team.id, {
                            teamId: team.id,
                            held,
                            principal: presentSharePrincipal({ ref: { kind: 'team', teamId: team.id }, name: team.name }),
                            requestId: randomUUID(),
                            // A turned-off offer isn't in use; its own page turns it on or withdraws it.
                            phase: resource.enabled ? { kind: 'resolving' } : heldRefusal(team.id, held, {
                                code: 'credential_turned_off', message: resourceStateLabel('resource_unavailable'),
                            }),
                            members: null,
                            confirmingRemove: false,
                        });
                    }
                    return next;
                });
                cursor = outcome.value.nextCursor;
            } while (cursor !== null);
        };
        // When the read fails the sheet opens as for a new offer; adding a Team still finds what it holds.
        void read().catch(() => {});
        return () => abort.abort();
    }, [heldRefusal, scope, source]);

    const address = React.useCallback((teamId: string): TeamAddress => ({ serverId: scope.serverId, teamId }), [scope.serverId]);

    const sharedPhase = React.useCallback((teamId: string, summary: TeamCredentialResourceSummaryV1,
        offer: CredentialTeamOffer, agreement = NEW_AGREEMENT): Phase => ({
        kind: 'shared',
        shared: {
            offer, resourceId: summary.id, revision: summary.revision,
            routes: offer.managesAudience ? summary.allMembersAllowedRoutes : null,
            placement: summary.brokerPlacement, agreement,
            audience: offer.managesAudience && summary.allMembersAllowedRoutes === null ? lockedUse({
                code: 'credential_scoped_audience', message: audienceSummary(summary),
                action: { label: t('teams.credentials.detail.access'), onPress: () => openResource(teamId, summary.id, 'access') },
            }, resourceDirectExposure(summary) === 'none' ? USE_ROUTES : VALUE_ROUTES) : null,
        },
        saving: null,
        error: null,
    }), [openResource]);

    const create = React.useCallback(async (row: TeamShareRow, offer: CredentialTeamOffer, placement: TeamCredentialBrokerPlacementV1 | null,
        deliveryRoutes = USE_ROUTES) => {
        const { teamId, members } = row;
        setPhase(teamId, { kind: 'creating', offer, routes: deliveryRoutes, placement, approval: false });
        const routes = offer.managesAudience && members === null ? deliveryRoutes : null;
        const saved = (summary: TeamCredentialResourceSummaryV1) => setPhase(teamId, sharedPhase(teamId, summary, offer));
        const refused = (code: string | null, message: string | null) => {
            if (code === 'share_again_required') {
                setPhase(teamId, heldRefusal(teamId, { resourceId: row.requestId }, {
                    code, message: t('teams.credentials.share.againCause') }));
                return;
            }
            if (code === 'share_pool_accounts_required') poolRef.current?.reload();
            setPhase(teamId, { kind: 'failed', offer, routes: deliveryRoutes, placement, message: message ?? t('teams.errors.generic') });
        };
        try {
            const outcome = await submitTeamCredentialOffer({
                // The person answered the disclosure question before a value is offered.
                ...(deliveryRoutes.includes('direct') ? { confirmedByPresentUser: true as const } : {}),
                scope,
                address: address(teamId),
                resourceId: row.requestId,
                name: offer.candidate.candidate.label,
                source: offer.candidate.candidate.source,
                share: { ...(poolRef.current?.accountIds.length ? { poolAccountIds: [...poolRef.current.accountIds] } : {}), unencryptedRecipients: false },
                deliveryPolicy: { preferredAllowedModes: [...deliveryRoutes] },
                sessionUsePolicy: EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT.sessionUsePolicy,
                brokerPlacement: placement,
                requestPolicy: null,
                allMembersAllowedRoutes: routes ? [...routes] : null,
                groupGrants: [],
                memberGrants: (members ?? []).map(({ id }) => ({ teamMembershipId: id, allowedRoutes: [...deliveryRoutes] })),
                usageLimits: [],
                handlers: {
                    onApprovalSucceeded: saved,
                    onApprovalFailed: (code) => refused(code, credentialApprovalFailureMessage(code)),
                },
            });
            if (outcome.kind === 'succeeded') saved(outcome.value);
            else if (outcome.kind === 'name_unsealed') refused(null, null);
            else refused(outcome.failure.code, credentialFailureMessage(outcome.failure));
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) {
                setPhase(teamId, { kind: 'creating', offer, routes: deliveryRoutes, placement, approval: true });
                requestApproval(cause.registration);
                return;
            }
            setPhase(teamId, { kind: 'failed', offer, routes: deliveryRoutes, placement, message: t('teams.errors.generic') });
        }
    }, [address, heldRefusal, requestApproval, scope, setPhase, sharedPhase]);

    const resolve = React.useCallback((teamId: string, resolution: Resolution) => {
        const row = rowsRef.current.get(teamId);
        if (!row || row.phase.kind !== 'resolving') return;
        if (resolution.kind === 'refused') {
            setPhase(teamId, row.held === null ? { kind: 'refused', reason: resolution.reason } : heldRefusal(teamId, row.held, resolution.reason));
            return;
        }
        const { offer } = resolution;
        if (row.held !== null) {
            if (resolution.held) setPhase(teamId, sharedPhase(teamId, resolution.held, offer, resolution.agreement));
            return;
        }
        if (ownLoginOnly && !directOffered(offer)) {
            setPhase(teamId, { kind: 'refused', reason: directRefusal(offer) });
            return;
        }
        if (ownLoginOnly || offer.managesAudience) {
            setPhase(teamId, { kind: 'level', offer });
            setOpenRowRequest({ key: row.principal.key });
            return;
        }
        void create(row, offer, onlyTeamCredentialBrokerPlacement(offer.brokerPresentation));
    }, [create, heldRefusal, ownLoginOnly, setPhase, sharedPhase]);

    const chooseMember = React.useCallback((teamId: string, member: SelectedMember) => {
        update(teamId, (row) => row.phase.kind === 'level' && row.phase.offer.managesAudience
            && !row.members?.some(({ id }) => id === member.id) ? { ...row, members: [...(row.members ?? []), member] } : row);
    }, [update]);

    const removeMember = React.useCallback((teamId: string, membershipId: string) => {
        update(teamId, (row) => row.phase.kind === 'level' && row.members !== null
            ? { ...row, members: row.members.filter(({ id }) => id !== membershipId) } : row);
    }, [update]);

    const chooseEveryone = React.useCallback((teamId: string) => {
        update(teamId, (row) => row.phase.kind === 'level' && row.phase.offer.managesAudience
            ? { ...row, members: null } : row);
    }, [update]);

    /**
     * The one write that changes a shared Team's terms: who may use which routes (its level) and where its use
     * runs (its broker location). A widening to direct delivery is confirmed by the caller before it gets here.
     */
    const replace = React.useCallback(async (teamId: string, change: Readonly<{
        widening: boolean;
    } & ({ saving: 'level' | 'placement'; routes: readonly TeamCredentialRouteV1[]; placement: TeamCredentialBrokerPlacementV1 | null }
        | { saving: 'copies'; unencryptedRecipients: boolean })>) => {
        const row = rowsRef.current.get(teamId);
        if (!row || row.phase.kind !== 'shared' || row.phase.saving !== null) return;
        const { shared } = row.phase;
        const unencryptedRecipients = change.saving === 'copies' ? change.unencryptedRecipients : shared.agreement.unencryptedRecipients;
        update(teamId, (current) => current.phase.kind === 'shared'
            ? { ...current, phase: { ...current.phase, saving: change.saving, error: null } } : current);
        const failed = (message: string) => update(teamId, (current) => current.phase.kind === 'shared'
            ? { ...current, phase: { ...current.phase, saving: null, error: message } } : current);
        const refused = (code: string | null, message: string | null) => {
            if (code === 'share_again_required') {
                setPhase(teamId, heldRefusal(teamId, { resourceId: shared.resourceId }, {
                    code, message: t('teams.credentials.share.againCause') }));
                return;
            }
            failed(message ?? t('teams.errors.generic'));
        };
        const saved = (revision: number) => update(teamId, (current) => current.phase.kind === 'shared' ? {
            ...current,
            phase: { kind: 'shared', shared: { ...current.phase.shared, revision,
                ...(change.saving === 'copies' ? {} : { routes: change.routes, placement: change.placement }),
                agreement: { ...current.phase.shared.agreement, unencryptedRecipients } }, saving: null, error: null },
        } : current);
        try {
            const outcome = await updateTeamCredentialResource({
                scope,
                address: address(teamId),
                resourceId: shared.resourceId,
                expectedRevision: shared.revision,
                ...(change.widening ? { confirmedByPresentUser: true as const } : {}),
                // Moving where its use runs, or the choice of readable copies, changes nothing else: the Home keeps
                // everybody's access, the delivery and the accounts agreed to when the Team was added.
                ...(change.saving === 'placement' ? { brokerPlacement: change.placement }
                    : change.saving === 'copies' ? { share: { teamId, unencryptedRecipients: change.unencryptedRecipients } } : { replacement: {
                    allMembersAllowedRoutes: [...change.routes],
                    custodian: {
                        source: shared.offer.candidate.candidate.source,
                        deliveryPolicy: { preferredAllowedModes: [...change.routes] },
                        brokerPlacement: change.placement,
                    },
                } }),
                handlers: {
                    onApprovalSucceeded: (result) => saved(result.revision),
                    onApprovalFailed: (code) => refused(code, credentialApprovalFailureMessage(code)),
                },
            });
            if (outcome.kind === 'failed') { refused(outcome.failure.code, credentialFailureMessage(outcome.failure)); return; }
            saved(outcome.value.revision);
        } catch (cause) {
            // The row stays saving until its approval settles through the handlers above.
            if (isTeamActionApprovalPendingError(cause)) { requestApproval(cause.registration); return; }
            failed(t('teams.errors.generic'));
        }
    }, [address, heldRefusal, requestApproval, scope, setPhase, update]);

    /** People without encryption get a copy the server could read, or stop getting one. */
    const setReadableCopies = React.useCallback((teamId: string, unencryptedRecipients: boolean) => {
        const row = rowsRef.current.get(teamId);
        if (row?.phase.kind !== 'shared' || row.phase.shared.routes === null || row.phase.shared.agreement.locked) return;
        void replace(teamId, { saving: 'copies', widening: unencryptedRecipients, unencryptedRecipients });
    }, [replace]);

    const choosePlacement = React.useCallback((teamId: string, placement: TeamCredentialBrokerPlacementV1 | null) => {
        const row = rowsRef.current.get(teamId);
        if (!row || placement === null) return;
        if (row.phase.kind === 'placement') { void create(row, row.phase.offer, placement, row.phase.routes); return; }
        // A shared Team moves where its use runs through the same write as its level.
        if (row.phase.kind !== 'shared' || row.phase.shared.routes === null) return;
        const current = row.phase.shared.placement;
        const unchanged = placement.kind === 'machine'
            ? current?.kind === 'machine' && current.machineId === placement.machineId
            : current?.kind === 'machine_pool' && current.poolId === placement.poolId;
        if (unchanged) return;
        void replace(teamId, { routes: row.phase.shared.routes, placement, saving: 'placement', widening: false });
    }, [create, replace]);

    const setLevel = React.useCallback(async (teamId: string, level: 'view' | 'edit') => {
        const row = rowsRef.current.get(teamId);
        if (row?.phase.kind === 'level') {
            const { offer } = row.phase;
            if (blockedLevels(offer, ownLoginOnly, row.members).includes(level)) return;
            if (level === 'edit') {
                const recipients = offer.managesAudience
                    ? row.members?.map(({ name }) => name) ?? [row.principal.displayName]
                    : [];
                if (!await confirmTeamCredentialDisclosure(recipients) || !mounted.current || rowsRef.current.get(teamId) !== row) return;
            }
            const routes = ownLoginOnly ? OWN_LOGIN_ROUTES : level === 'edit' ? VALUE_ROUTES : USE_ROUTES;
            const placement = ownLoginOnly ? null : onlyTeamCredentialBrokerPlacement(offer.brokerPresentation);
            if (placement === null && routes.includes('brokered')) setPhase(teamId, { kind: 'placement', offer, routes });
            else await create(row, offer, placement, routes);
            return;
        }
        if (!row || row.phase.kind !== 'shared' || row.phase.saving !== null) return;
        const { shared } = row.phase;
        if (shared.routes === null || shared.agreement.locked || !directOffered(shared.offer)) return;
        const routes = level === 'edit' ? VALUE_ROUTES : USE_ROUTES;
        if (levelOf(routes) === levelOf(shared.routes) || (ownLoginOnly && level === 'view')) return;
        const widening = routes.includes('direct');
        if (widening && !await confirmTeamCredentialDisclosure([row.principal.displayName])) return;
        await replace(teamId, { routes, placement: shared.placement, saving: 'level', widening });
    }, [create, ownLoginOnly, replace, setPhase]);

    const remove = React.useCallback(async (teamId: string) => {
        const row = rowsRef.current.get(teamId);
        if (!row) return;
        if (row.phase.kind !== 'shared') {
            // Nothing was written for this Team yet, so stopping is only forgetting the row.
            if (row.phase.kind !== 'creating') update(teamId, () => null);
            return;
        }
        const { shared } = row.phase;
        update(teamId, (current) => current.phase.kind === 'shared'
            ? { ...current, confirmingRemove: false, phase: { ...current.phase, saving: 'remove', error: null } } : current);
        const failed = (message: string) => update(teamId, (current) => current.phase.kind === 'shared'
            ? { ...current, phase: { ...current.phase, saving: null, error: message } } : current);
        try {
            const outcome = await deleteTeamCredentialResource({
                scope, address: address(teamId), resourceId: shared.resourceId, expectedRevision: shared.revision,
                // The sheet's own Remove confirmation is the person's answer; the Action doesn't ask a second time.
                confirmedByPresentUser: true,
                handlers: {
                    onApprovalSucceeded: () => update(teamId, () => null),
                    onApprovalFailed: (code) => failed(credentialDeleteFailureMessage({ code }) ?? t('teams.errors.generic')),
                },
            });
            if (outcome.kind === 'failed') { failed(credentialDeleteFailureMessage(outcome.failure) ?? t('teams.errors.generic')); return; }
            update(teamId, () => null);
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) { requestApproval(cause.registration); return; }
            failed(t('teams.errors.generic'));
        }
    }, [address, requestApproval, scope, update]);

    const add = React.useCallback((principal: SharePrincipalPresentation) => {
        if (principal.ref.kind !== 'team') return;
        const teamId = principal.ref.teamId;
        if (rowsRef.current.has(teamId)) return;
        setRows((current) => new Map(current).set(teamId, {
            teamId, held: null, principal, requestId: randomUUID(), phase: { kind: 'resolving' }, members: null, confirmingRemove: false,
        }));
    }, []);

    const retry = React.useCallback((teamId: string) => {
        const row = rowsRef.current.get(teamId);
        if (row?.phase.kind !== 'failed') return;
        const { offer, placement, routes } = row.phase;
        // A yes covers the accounts the person saw, and a pool can change in between: giving the value is asked again.
        if (routes.includes('direct')) setPhase(teamId, { kind: 'level', offer });
        else void create(row, offer, placement, routes);
    }, [create, setPhase]);

    const setConfirmingRemove = React.useCallback((teamId: string, confirming: boolean) => {
        update(teamId, (row) => ({ ...row, confirmingRemove: confirming }));
    }, [update]);

    const grants = React.useMemo(() => [...rows.values()].map((row) => rowModel(row, ownLoginOnly)), [ownLoginOnly, rows]);
    const resolving = React.useMemo(
        () => [...rows.values()].filter((row) => row.phase.kind === 'resolving')
            .map((row) => ({ teamId: row.teamId, heldResourceId: row.held?.resourceId ?? null })),
        [rows],
    );
    const placementRows = React.useMemo(() => new Map([...rows.values()].flatMap((row): readonly (readonly [string, PlacementRow])[] => {
        const { phase } = row;
        if (phase.kind === 'placement') return [[row.teamId, { brokerPresentation: phase.offer.brokerPresentation, placement: null, editable: true }]];
        // Once chosen, the row keeps saying where its use runs, and a shared Team can move it.
        if ((phase.kind === 'creating' || phase.kind === 'failed') && phase.placement !== null) {
            return [[row.teamId, { brokerPresentation: phase.offer.brokerPresentation, placement: phase.placement, editable: false }]];
        }
        if (phase.kind === 'shared' && phase.shared.placement !== null) {
            return [[row.teamId, { brokerPresentation: phase.shared.offer.brokerPresentation, placement: phase.shared.placement,
                editable: phase.saving === null && phase.shared.routes !== null }]];
        }
        return [];
    })), [rows]);

    const audienceDrafts = React.useMemo(() => new Map([...rows.values()].flatMap((row) => (
        row.phase.kind === 'level' && row.phase.offer.managesAudience ? [[row.teamId, row.members] as const] : []
    ))), [rows]);

    const readableCopies = React.useMemo(() => new Map([...rows.values()].flatMap((row) => {
        if (row.phase.kind !== 'shared' || row.phase.shared.routes === null) return [];
        const { offer, routes, agreement } = row.phase.shared;
        const recipients = teamCredentialReadableCopyRecipients({
            members: offer.unencryptedMembers, deliveryRoutes: routes,
            audience: { allMembers: routes, groups: [], members: new Map() },
        });
        return recipients.length === 0 || agreement.unencryptedRecipients === null ? [] : [[row.teamId, { recipients, value: agreement.unencryptedRecipients,
            editable: row.phase.saving === null && agreement.locked === null }] as const];
    })), [rows]);

    const requestRemove = React.useCallback((teamId: string) => {
        const row = rowsRef.current.get(teamId);
        if (!row) return;
        // A written offer is withdrawn only after the person confirms it; any other row is only forgotten.
        if (row.phase.kind === 'shared') setConfirmingRemove(teamId, true);
        else void remove(teamId);
    }, [remove, setConfirmingRemove]);

    return React.useMemo(() => ({
        grants,
        resolving,
        placementRows,
        audienceDrafts,
        chooseMember,
        removeMember,
        chooseEveryone,
        readableCopies,
        setReadableCopies,
        openRowRequest,
        add,
        resolve,
        choosePlacement,
        setLevel,
        requestRemove,
        remove,
        retry,
        setConfirmingRemove,
    }), [add, audienceDrafts, chooseEveryone, chooseMember, choosePlacement, grants, openRowRequest, placementRows, readableCopies, remove, removeMember, requestRemove, resolve, resolving, retry, setConfirmingRemove, setLevel, setReadableCopies]);
}

const NO_PROVIDER_MACHINES: readonly ProviderSettingsMachineRowV1[] = Object.freeze([]);

/**
 * Reads, for one Team just added or already holding the credential, whether this viewer may offer it
 * there and the Home's exact pinned candidate for it. It renders nothing; it reports one answer and is unmounted.
 */
export const CredentialTeamOfferResolver = React.memo(function CredentialTeamOfferResolver(props: Readonly<{
    scope: ServerAccountScope;
    teamId: string;
    source: TeamCredentialSourceHint;
    /** The offer this Team already holds, or null when the Team was added here. */
    heldResourceId: string | null;
    /** The Pool's accounts, on screen before a Team is offered them. */
    pool: TeamCredentialPoolAccountsRead | null;
    onResolved: (teamId: string, resolution: Resolution) => void;
    onOpenResource: (teamId: string, resourceId: string) => void;
}>) {
    const { scope, teamId, source, heldResourceId, onResolved, onOpenResource } = props;
    const address = React.useMemo<TeamAddress>(() => ({ serverId: scope.serverId, teamId }), [scope.serverId, teamId]);
    const projection = useTeamCredentialResources({ scope, address, enabled: true });
    // A held offer's row starts from its own administration record: its grant, delivery and location as the Home holds them.
    const held = useTeamCredentialResource({ scope, address, resourceId: heldResourceId ?? '', enabled: heldResourceId !== null });
    const mayOffer = projection.viewer?.offerOwnCredential === true;
    const router = useRouter();
    const { availability } = useTeamCredentialShareAvailability(scope);
    const heldResources = React.useMemo(() => held.resource ? [held.resource] : [], [held.resource]);
    const shareStates = useTeamCredentialShareStates(scope, heldResources);
    const heldShare = held.resource ? shareStates.stateFor(held.resource) : null;
    const poolStatus = props.pool === null ? 'ready' : props.pool.status === 'ready' && !teamCredentialPoolIsReviewable(props.pool) ? 'unavailable' : props.pool.status;
    const providerSource = source.kind === 'provider_connection';
    const providerTarget = useProviderSettingsTarget({ rows: 'choices' });
    const providerMachines = providerSource && providerTarget.selectedTargetServerMatchesActiveAccount
        && areServerProfileIdentifiersEquivalent(providerTarget.serverId, scope.serverId)
        ? providerTarget.machineRows : NO_PROVIDER_MACHINES;
    const providerOffers = useTeamCredentialProviderSourceOffers({
        enabled: providerSource && mayOffer,
        machines: providerMachines,
        preferredMachineId: source.kind === 'provider_connection' ? source.machineId : null,
    });
    const sources = useTeamCredentialSourceCandidates({
        scope, address, enabled: mayOffer, providerSourceOffers: providerOffers.offers,
    });
    const answered = React.useRef(false);
    React.useEffect(() => {
        if (answered.current) return;
        const answer = (resolution: Resolution) => { answered.current = true; onResolved(teamId, resolution); };
        if (projection.viewer === null) {
            if (projection.error !== null) answer({ kind: 'refused', reason: { code: 'credential_team_unreadable', message: (credentialFailureMessage(projection.error) ?? t('teams.errors.generic')) } });
            return;
        }
        if (!mayOffer) { answer({ kind: 'refused', reason: { code: 'credential_offer_forbidden', message: t('teams.credentials.create.notAllowed') } }); return; }
        const keyRequired: ShareUiReason = {
            code: 'share_requires_account_key',
            message: t('teams.credentials.share.keyBody'),
            action: { label: t('teams.credentials.share.keyAction'), onPress: () => router.push(ACCOUNT_ENCRYPTION_SETTINGS_PATH) },
        };
        if (availability.kind === 'loading') return;
        if (heldResourceId === null) {
            if (availability.kind === 'needs_key') { answer({ kind: 'refused', reason: keyRequired }); return; }
            if (availability.kind === 'unavailable') { answer({ kind: 'refused', reason: { code: 'share_record_unavailable', message: t('teams.credentials.share.checkUnavailable') } }); return; }
            if (poolStatus === 'loading') return;
            if (poolStatus === 'unavailable') { answer({ kind: 'refused', reason: { code: 'credential_pool_unreadable', message: t('teams.credentials.share.accountsUnavailable') } }); return; }
        }
        if (sources.error !== null && !sources.hasObservation) {
            answer({ kind: 'refused', reason: { code: 'credential_sources_unreadable', message: (credentialFailureMessage(sources.error) ?? t('teams.errors.generic')) } });
            return;
        }
        if (sources.status !== 'ready' || (providerSource && providerOffers.loading && providerOffers.offers.length === 0)) return;
        const unencryptedMembers = availability.kind === 'plain' ? [] : sources.unencryptedMembers;
        if (heldResourceId !== null) {
            if (!held.resolved) return;
            if (held.resource === null) {
                answer({ kind: 'refused', reason: { code: 'credential_offer_unreadable', message: (held.error === null ? null : credentialFailureMessage(held.error)) ?? t('teams.errors.generic') } });
                return;
            }
            if (heldShare?.kind === 'loading') return;
            const agreement: HeldAgreement = {
                unencryptedRecipients: heldShare !== null && 'recorded' in heldShare ? heldShare.recorded?.unencryptedRecipients === true : null,
                locked: heldShare?.kind === 'needs_key' ? keyRequired
                    : heldShare?.kind === 'share_again' ? {
                        code: 'share_again_required', message: t(heldShare.usable ? 'teams.credentials.share.accountsChanged' : 'teams.credentials.share.againCause'),
                        action: { label: t('shareSheet.credentials.reasons.openShared'), onPress: () => onOpenResource(teamId, heldResourceId) },
                    } : null,
            };
            const candidate = sources.candidates.find((row) => row.candidate.offeredByResourceId === heldResourceId);
            const { source: heldSource, directExportSupport, directExportFailure } = held.resource;
            answer(candidate === undefined || heldSource === null
                ? { kind: 'refused', reason: { code: 'credential_source_unavailable', message: t('shareSheet.credentials.reasons.sourceUnavailable') } }
                : { kind: 'offer', held: held.resource, agreement, offer: {
                    candidate: {
                        ...candidate,
                        candidate: { ...candidate.candidate, source: heldSource, directExportSupport, directExportFailure },
                    },
                    managesAudience: projection.viewer.manageCredentials === true,
                    brokerPresentation: sources.brokerPresentation,
                    unencryptedMembers,
                } });
            return;
        }
        const offeredBy = findTeamCredentialResourceOfferingHint(sources.candidates, source);
        if (offeredBy !== null) {
            answer({ kind: 'refused', reason: {
                code: 'credential_already_offered',
                message: t('shareSheet.credentials.reasons.alreadyShared'),
                action: { label: t('shareSheet.credentials.reasons.openShared'), onPress: () => onOpenResource(teamId, offeredBy) },
            } });
            return;
        }
        const candidate = findTeamCredentialSourceCandidateForHint(sources.candidates, source);
        answer(candidate === null
            ? { kind: 'refused', reason: { code: 'credential_source_unavailable', message: t('shareSheet.credentials.reasons.sourceUnavailable') } }
            : { kind: 'offer', offer: {
                candidate,
                managesAudience: projection.viewer.manageCredentials === true,
                brokerPresentation: sources.brokerPresentation,
                unencryptedMembers,
            } });
    }, [availability, heldShare, poolStatus, router, held.error, held.resolved, held.resource, heldResourceId, mayOffer, onOpenResource, onResolved, projection.error, projection.viewer, providerOffers.loading, providerOffers.offers.length,
        providerSource, source, sources.brokerPresentation, sources.candidates, sources.error, sources.hasObservation, sources.status, sources.unencryptedMembers, teamId]);
    return null;
});
