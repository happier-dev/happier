import * as React from 'react';
import type {
    TeamCredentialBrokerPlacementV1,
    TeamCredentialResourceAccountGrantV1,
    TeamCredentialResourceSummaryV1,
    TeamCredentialSourceResourceAdministrationV1,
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
import { submitTeamCredentialBrokerShare, submitTeamCredentialOffer, type TeamCredentialOfferAttempt } from '@/components/settings/teams/credentials/teamCredentialOfferSubmit';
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
import { Modal } from '@/modal';
import { createPrivateLabelClient } from '@/sync/ops/privateLabels/privateLabelClient';
import { randomUUID } from '@/platform/randomUUID';
import { useProviderSettingsTarget, type ProviderSettingsMachineRowV1 } from '@/providers/hooks/targetMachine';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { deleteTeamCredentialResource, getTeamCredentialPreparation, getTeamCredentialResource, listTeamCredentialSourceResources, setTeamCredentialAudience, updateTeamCredentialResource } from '@/sync/ops/teams/teamCredentialOperations';
import { t } from '@/text';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { teamCredentialShareId } from './teamCredentialShareId';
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
    offer: CredentialTeamOffer | null;
    accountShare?: AccountShareAdministration;
    resourceId: string;
    revision: number;
    /** The Home's Team-wide grant, if it is editable here. */
    routes: readonly TeamCredentialRouteV1[] | null;
    audience: ReturnType<typeof lockedUse> | null;
    placement: TeamCredentialBrokerPlacementV1 | null;
    agreement: HeldAgreement;
}>;

type AccountShareAdministration = Pick<TeamCredentialSourceResourceAdministrationV1,
    'brokerPresentation' | 'capabilities' | 'deliveryPolicy' | 'directExportFailure'>
    & Readonly<{ accountGrants: readonly TeamCredentialResourceAccountGrantV1[] }>;

type Phase =
    | Readonly<{ kind: 'resolving' }>
    | Readonly<{ kind: 'placement'; offer: CredentialTeamOffer; routes: readonly TeamCredentialRouteV1[]; unencryptedRecipients: boolean }>
    | Readonly<{ kind: 'level'; offer: CredentialTeamOffer }>
    | Readonly<{ kind: 'creating'; offer: CredentialTeamOffer; routes: readonly TeamCredentialRouteV1[]; placement: TeamCredentialBrokerPlacementV1 | null; approval: boolean }>
    | Readonly<{ kind: 'shared'; shared: SharedState; saving: 'level' | 'placement' | 'copies' | 'member' | 'remove' | null; error: string | null }>
    | Readonly<{ kind: 'refused'; reason: ShareUiReason }>
    | Readonly<{ kind: 'failed'; offer: CredentialTeamOffer; routes: readonly TeamCredentialRouteV1[]; placement: TeamCredentialBrokerPlacementV1 | null; message: string;
        accountDisclosure?: Readonly<{ unencryptedRecipients: boolean; poolAccountIds: readonly string[] }> }>;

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
    /** The persisted offer when this principal already held the credential. */
    held: HeldOffer | null;
    principal: SharePrincipalPresentation;
    /** The create's retry identity: retrying the same offer never offers this credential twice. */
    attempt: TeamCredentialOfferAttempt;
    phase: Phase;
    /** Null selects the whole Team. An empty selection waits for a member or an explicit switch back. */
    members: readonly SelectedMember[] | null;
    confirmingRemove: boolean;
}>;

function brokerMemberShare(row: TeamShareRow) {
    if (row.principal.ref.kind !== 'team' || row.phase.kind !== 'shared') return null;
    const candidate = row.phase.shared.offer?.candidate.candidate;
    if (candidate?.secretLocation !== 'broker' || candidate.source.kind !== 'connected_account') return null;
    const { resourceId, revision, routes, audience } = row.phase.shared;
    // A share with chosen Groups or members keeps its level on the audience the sheet shows.
    const givesValue = routes ? routes.includes('direct') : audience?.value === 'edit';
    return { source: candidate.source, teamId: row.principal.ref.teamId, resourceId,
        ...(givesValue ? { giveValue: { resourceRevision: revision } } : {}) };
}

function accountGrantRowKey(resourceId: string, accountId: string): string {
    return JSON.stringify([resourceId, accountId]);
}

function accountGrantPrincipal(principal: SharePrincipalPresentation, resourceId: string): SharePrincipalPresentation {
    if (principal.ref.kind !== 'account') return principal;
    return { ...principal, key: accountGrantRowKey(resourceId, principal.ref.accountId), directoryKey: principal.key };
}

function accountSharedPhase(
    resource: Pick<TeamCredentialSourceResourceAdministrationV1, 'id' | 'revision' | 'brokerPlacement'>,
    accountShare: AccountShareAdministration,
    routes: readonly TeamCredentialRouteV1[],
    offer: CredentialTeamOffer | null = null,
): Phase {
    return { kind: 'shared', shared: { offer, accountShare, resourceId: resource.id, revision: resource.revision,
        routes, audience: null, placement: resource.brokerPlacement, agreement: NEW_AGREEMENT },
        saving: null, error: null };
}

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

function accountShareLevel(
    administration: AccountShareAdministration,
    offer: CredentialTeamOffer | null,
    routes: readonly TeamCredentialRouteV1[],
    ownLoginOnly: boolean,
): ShareGrantRowModel['level'] {
    if (!administration.capabilities.manageAudience) {
        return lockedUse({ code: 'credential_admin_chooses', message: t('shareSheet.credentials.reasons.adminChooses') }, routes);
    }
    const blocked: ('view' | 'edit')[] = [];
    if (ownLoginOnly) blocked.push('view');
    const directAllowed = administration.deliveryPolicy.preferredAllowedModes.includes('direct')
        || administration.capabilities.widenDisclosure;
    if (!routes.includes('direct') && (!directAllowed
        || administration.directExportFailure || (offer && !directOffered(offer)))) blocked.push('edit');
    return { kind: 'editable', value: levelOf(routes), options: ['view', 'edit'], blocked };
}

function rowModel(row: TeamShareRow, ownLoginOnly: boolean): ShareGrantRowModel {
    const { phase } = row;
    const base = { grant: row.principal.ref, principal: row.principal };
    const loading: ShareUiReason = { code: 'resolving', message: t('common.loading') };
    // Before a write, only a row opened on a saved offer has a level to name.
    const withoutWrite = (reason: ShareUiReason): ShareGrantRowModel['level'] => row.held === null
        ? { ...lockedUse(reason), unchosen: true } : lockedUse(reason);
    // A held offer is withdrawn only once its row has opened on it; forgetting the row would not withdraw it.
    // Its reason is the level's own, so the row says it once, with its way out on the same line.
    const removal: ShareGrantRowModel['removal'] = row.confirmingRemove ? { kind: 'confirming', consequences: [] }
        : row.held !== null && phase.kind !== 'shared'
            ? { kind: 'blocked', reason: phase.kind === 'refused' ? phase.reason : loading }
            : { kind: 'allowed' };
    switch (phase.kind) {
        case 'resolving':
            return { ...base, level: withoutWrite(loading), removal, operation: { kind: 'saving' } };
        case 'placement':
            return { ...base, level: withoutWrite({ code: 'credential_placement_required', message: t('shareSheet.credentials.reasons.choosePlacement') }), removal, operation: { kind: 'idle' } };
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
            return { ...base, level: withoutWrite(phase.reason), removal, operation: { kind: 'idle' } };
        case 'failed':
            return { ...base, level: lockedUse({ code: 'credential_offer_failed', message: phase.message }, phase.routes), removal,
                operation: { kind: 'error', error: { code: 'credential_offer_failed', message: phase.message, retryable: true } } };
        case 'shared': {
            const { shared } = phase;
            const level: ShareGrantRowModel['level'] = shared.routes === null
                ? shared.audience ?? lockedUse({ code: 'credential_admin_chooses', message: t('shareSheet.credentials.reasons.adminChooses') })
                : shared.agreement.locked ? lockedUse(shared.agreement.locked, shared.routes)
                : shared.accountShare
                    ? accountShareLevel(shared.accountShare, shared.offer, shared.routes, ownLoginOnly)
                : shared.offer && directOffered(shared.offer)
                    ? { kind: 'editable', value: levelOf(shared.routes), options: ['view', 'edit'],
                        ...(ownLoginOnly && shared.routes.includes('direct') ? { blocked: ['view'] } : {}) }
                    : shared.offer ? lockedUse(directRefusal(shared.offer))
                        : lockedUse({ code: 'credential_source_unavailable', message: t('shareSheet.credentials.reasons.sourceUnavailable') }, shared.routes);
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

    const update = React.useCallback((key: string, next: (row: TeamShareRow) => TeamShareRow | null) => {
        if (!mounted.current) return;
        setRows((current) => {
            const row = current.get(key);
            if (!row) return current;
            const replaced = next(row);
            const map = new Map(current);
            if (replaced === null) map.delete(key); else map.set(key, replaced);
            return map;
        });
    }, []);
    const setPhase = React.useCallback((key: string, phase: Phase) => {
        update(key, (row) => ({ ...row, phase, confirmingRemove: false,
            members: phase.kind === 'shared' ? null : row.members }));
    }, [update]);

    // Saved grants come from the source owner's administration read.
    React.useEffect(() => {
        const abort = new AbortController();
        const read = async () => {
            let cursor: string | null = null;
            let includeAccountShares: true | undefined = true;
            do {
                const outcome = await listTeamCredentialSourceResources({
                    scope, source: teamCredentialSourceLocatorForHint(source), includeAccountShares, signal: abort.signal, cursor,
                });
                if (abort.signal.aborted || outcome.kind !== 'succeeded') return;
                includeAccountShares = outcome.includeAccountShares;
                const resources = outcome.value.resources;
                setRows((current) => {
                    const next = new Map(current);
                    for (const resource of resources) {
                        if (resource.team) {
                            const team = resource.team;
                            const principal = presentSharePrincipal({ ref: { kind: 'team', teamId: team.id }, name: team.name });
                            if (next.has(principal.key)) continue;
                            const held: HeldOffer = { resourceId: resource.id };
                            next.set(principal.key, {
                                held, principal, attempt: { resourceId: randomUUID() },
                                phase: resource.enabled ? { kind: 'resolving' } : heldRefusal(team.id, held, {
                                    code: 'credential_turned_off', message: resourceStateLabel('resource_unavailable'),
                                }),
                                members: null, confirmingRemove: false,
                            });
                            continue;
                        }
                        if (!resource.accountGrants) continue;
                        const accountShare = { ...resource, accountGrants: resource.accountGrants };
                        const names = new Map(resource.accountGrantProfiles?.map(profile => [profile.accountId, profile.displayName]));
                        for (const { accountId, allowedRoutes } of resource.accountGrants) {
                            const principal = accountGrantPrincipal(presentSharePrincipal({
                                ref: { kind: 'account', accountId }, name: names.get(accountId),
                            }), resource.id);
                            if (next.has(principal.key)) continue;
                            next.set(principal.key, {
                                held: { resourceId: resource.id }, principal, attempt: { resourceId: randomUUID() },
                                phase: accountSharedPhase(resource, accountShare, allowedRoutes),
                                members: null, confirmingRemove: false,
                            });
                        }
                    }
                    return next.size === current.size ? current : next;
                });
                cursor = outcome.value.nextCursor;
            } while (cursor !== null);
        };
        // When the read fails the sheet opens as for a new offer; adding a Team still finds what it holds.
        void read().catch(() => {});
        return () => abort.abort();
    }, [heldRefusal, scope, source]);

    const addressFor = React.useCallback((principal: SharePrincipalPresentation): TeamAddress | null => principal.ref.kind === 'team'
        ? { serverId: scope.serverId, teamId: principal.ref.teamId } : null, [scope.serverId]);

    const sharedPhase = React.useCallback((teamId: string, summary: TeamCredentialResourceSummaryV1,
        offer: CredentialTeamOffer, agreement = NEW_AGREEMENT): Extract<Phase, { kind: 'shared' }> => ({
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

    const refreshAfterConflict = React.useCallback(async (key: string, shared: SharedState, message: string) => {
        const outcome = await getTeamCredentialResource({ scope, resourceId: shared.resourceId }).catch(() => null);
        if (!mounted.current) return;
        const summary = outcome?.kind === 'succeeded' ? outcome.value : null;
        const gone = outcome?.kind === 'failed' && outcome.failure.code === 'not_found_or_not_visible';
        setRows((current) => {
            const next = new Map(current);
            for (const [rowKey, listed] of current) {
                if (listed.phase.kind !== 'shared' || listed.phase.shared.resourceId !== shared.resourceId) continue;
                if (listed.phase.shared.revision > (summary?.revision ?? shared.revision)) continue;
                if (gone) { next.delete(rowKey); continue; }
                let phase: Phase = listed.phase;
                const { ref } = listed.principal;
                if (summary && ref.kind === 'account' && listed.phase.shared.accountShare) {
                    const accountGrants = summary.accountGrants ?? [];
                    const grant = accountGrants.find(({ accountId }) => accountId === ref.accountId);
                    if (!grant) { next.delete(rowKey); continue; }
                    phase = accountSharedPhase(summary, { ...summary, accountGrants }, grant.allowedRoutes);
                } else if (summary && ref.kind === 'team' && shared.offer) {
                    const offer = summary.source ? { ...shared.offer, candidate: {
                        ...shared.offer.candidate, candidate: { ...shared.offer.candidate.candidate,
                            source: summary.source, directExportSupport: summary.directExportSupport, directExportFailure: summary.directExportFailure },
                    } } : null;
                    const refreshed = sharedPhase(ref.teamId, summary, offer ?? shared.offer, shared.agreement);
                    phase = { ...refreshed, shared: { ...refreshed.shared, offer } };
                }
                if (phase.kind === 'shared') next.set(rowKey, { ...listed, confirmingRemove: false,
                    phase: { ...phase, saving: rowKey === key ? null : listed.phase.saving, error: rowKey === key ? message : phase.error } });
            }
            return next;
        });
    }, [scope, sharedPhase]);

    const create = React.useCallback(async (row: TeamShareRow, offer: CredentialTeamOffer, placement: TeamCredentialBrokerPlacementV1 | null,
        deliveryRoutes = USE_ROUTES, unencryptedRecipients = false) => {
        const { principal, members } = row;
        const { key, ref } = principal;
        const address = addressFor(principal);
        const poolAccountIds = [...(poolRef.current?.accountIds ?? [])];
        const accountDisclosure = ref.kind === 'account' && deliveryRoutes.includes('direct')
            ? { unencryptedRecipients, poolAccountIds } : undefined;
        setPhase(key, { kind: 'creating', offer, routes: deliveryRoutes, placement, approval: false });
        const routes = address && offer.managesAudience && members === null ? deliveryRoutes : null;
        const saved = (summary: TeamCredentialResourceSummaryV1) => {
            if (ref.kind === 'account') {
                const grant = summary.accountGrants?.find(({ accountId }) => accountId === ref.accountId);
                if (!grant) { refused(null, null); return; }
                setPhase(key, accountSharedPhase(summary, { ...summary, accountGrants: summary.accountGrants ?? [] }, grant.allowedRoutes, offer));
                return;
            }
            if (address) setPhase(key, sharedPhase(address.teamId, summary, offer));
        };
        const refused = (code: string | null, message: string | null) => {
            // This id belongs to someone else or to an older Home's history: Retry shares under a new one.
            if (code === 'not_found_or_not_visible' && address) update(key, (current) => ({ ...current, attempt: { resourceId: randomUUID() } }));
            if (code === 'share_again_required' && address) {
                setPhase(key, heldRefusal(address.teamId, { resourceId: row.attempt.resourceId }, {
                    code, message: t('teams.credentials.share.againCause') }));
                return;
            }
            if (code === 'share_pool_accounts_required') poolRef.current?.reload();
            setPhase(key, { kind: 'failed', offer, routes: deliveryRoutes, placement, message: message ?? t('teams.errors.generic'), accountDisclosure });
        };
        try {
            const outcome = await submitTeamCredentialOffer({
                // The person answered the disclosure question before a value is offered.
                ...(deliveryRoutes.includes('direct') ? { confirmedByPresentUser: true as const } : {}),
                scope,
                address,
                attempt: row.attempt,
                name: offer.candidate.candidate.label,
                source: offer.candidate.candidate.source,
                secretLocation: offer.candidate.candidate.secretLocation,
                selectedBrokerAccountIds: members?.map(({ accountId }) => accountId),
                share: { ...(poolAccountIds.length ? { poolAccountIds } : {}), unencryptedRecipients },
                deliveryPolicy: { preferredAllowedModes: [...deliveryRoutes] },
                sessionUsePolicy: EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT.sessionUsePolicy,
                brokerPlacement: placement,
                requestPolicy: null,
                allMembersAllowedRoutes: routes ? [...routes] : null,
                groupGrants: [],
                memberGrants: (members ?? []).map(({ id }) => ({ teamMembershipId: id, allowedRoutes: [...deliveryRoutes] })),
                ...(ref.kind === 'account' ? { accountGrants: [{ accountId: ref.accountId, allowedRoutes: [...deliveryRoutes] }] } : {}),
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
                setPhase(key, { kind: 'creating', offer, routes: deliveryRoutes, placement, approval: true });
                requestApproval(cause.registration);
                return;
            }
            refused(null, null);
        }
    }, [addressFor, heldRefusal, requestApproval, scope, setPhase, sharedPhase, update]);

    const resolve = React.useCallback((key: string, resolution: Resolution) => {
        const row = rowsRef.current.get(key);
        if (!row || row.phase.kind !== 'resolving') return;
        const ref = row.principal.ref;
        if (resolution.kind === 'refused') {
            setPhase(key, row.held && ref.kind === 'team' ? heldRefusal(ref.teamId, row.held, resolution.reason)
                : { kind: 'refused', reason: resolution.reason });
            return;
        }
        const { offer } = resolution;
        if (row.held !== null) {
            if (resolution.held && ref.kind === 'team') setPhase(key, sharedPhase(ref.teamId, resolution.held, offer, resolution.agreement));
            return;
        }
        if (ownLoginOnly && !directOffered(offer)) {
            setPhase(key, { kind: 'refused', reason: directRefusal(offer) });
            return;
        }
        const attempt = ref.kind === 'team' ? { resourceId: teamCredentialShareId({
            teamId: ref.teamId, accountId: scope.accountId, source: offer.candidate.candidate.source,
        }) } : row.attempt;
        update(key, (current) => ({ ...current, attempt }));
        if (ref.kind === 'account' || ownLoginOnly || offer.managesAudience) {
            setPhase(key, { kind: 'level', offer });
            setOpenRowRequest({ key: row.principal.key });
            return;
        }
        void create({ ...row, attempt }, offer, offer.candidate.candidate.secretLocation === 'broker' ? null : onlyTeamCredentialBrokerPlacement(offer.brokerPresentation));
    }, [create, heldRefusal, ownLoginOnly, scope.accountId, setPhase, sharedPhase, update]);

    const chooseMember = React.useCallback((key: string, member: SelectedMember) => {
        const row = rowsRef.current.get(key);
        if (!row) return;
        const share = brokerMemberShare(row);
        if (row.phase.kind === 'shared' && share && row.phase.saving === null) {
            setPhase(key, { ...row.phase, saving: 'member', error: null });
            void (async () => {
                const failure = await submitTeamCredentialBrokerShare({ scope, ...share, shareAgainForAccountId: member.accountId });
                update(key, (current) => current.phase.kind === 'shared' && current.phase.saving === 'member'
                    ? { ...current, phase: { ...current.phase, saving: null, error: failure
                        ? credentialFailureMessage(failure) ?? t('teams.errors.generic') : null } } : current);
            })();
            return;
        }
        update(key, (current) => current.phase.kind === 'level' && current.phase.offer.managesAudience
            && !current.members?.some(({ id }) => id === member.id) ? { ...current, members: [...(current.members ?? []), member] } : current);
    }, [scope, setPhase, update]);

    const removeMember = React.useCallback((key: string, membershipId: string) => {
        update(key, (row) => row.phase.kind === 'level' && row.members !== null
            ? { ...row, members: row.members.filter(({ id }) => id !== membershipId) } : row);
    }, [update]);

    const chooseEveryone = React.useCallback((key: string) => {
        update(key, (row) => row.phase.kind === 'level' && row.phase.offer.managesAudience
            ? { ...row, members: null } : row);
    }, [update]);

    /**
     * The one write that changes a shared Team's terms: who may use which routes (its level) and where its use
     * runs (its broker location). A widening to direct delivery is confirmed by the caller before it gets here.
     */
    const replace = React.useCallback(async (key: string, change: Readonly<{
        widening: boolean;
    } & ({ saving: 'level' | 'placement'; routes: readonly TeamCredentialRouteV1[]; placement: TeamCredentialBrokerPlacementV1 | null; allowReadableCopies?: true }
        | { saving: 'copies'; unencryptedRecipients: boolean })>) => {
        const row = rowsRef.current.get(key);
        if (!row || row.phase.kind !== 'shared' || row.phase.saving !== null) return;
        const { shared } = row.phase;
        const { offer, accountShare } = shared;
        const ref = row.principal.ref;
        const address = addressFor(row.principal);
        const accountGrants = ref.kind === 'account' && accountShare && change.saving === 'level'
            ? accountShare.accountGrants.map(grant => grant.accountId === ref.accountId
                ? { ...grant, allowedRoutes: [...change.routes] } : grant)
            : null;
        const unencryptedRecipients = change.saving === 'copies' ? change.unencryptedRecipients : shared.agreement.unencryptedRecipients;
        update(key, (current) => current.phase.kind === 'shared'
            ? { ...current, phase: { ...current.phase, saving: change.saving, error: null } } : current);
        const failed = (message: string) => update(key, (current) => current.phase.kind === 'shared'
            ? { ...current, phase: { ...current.phase, saving: null, error: message } } : current);
        const refused = (code: string | null, message: string | null) => {
            if (code === 'share_again_required' && address) {
                setPhase(key, heldRefusal(address.teamId, { resourceId: shared.resourceId }, {
                    code, message: t('teams.credentials.share.againCause') }));
                return;
            }
            if (code === 'resource_changed') {
                void refreshAfterConflict(key, shared, t('teams.credentials.edit.conflict'));
                return;
            }
            failed(message ?? t('teams.errors.generic'));
        };
        const savedTeam = (revision: number) => update(key, (current) => current.phase.kind === 'shared' ? {
            ...current,
            phase: { kind: 'shared', shared: { ...current.phase.shared, revision,
                ...(change.saving === 'copies' ? {} : { routes: change.routes, placement: change.placement }),
                agreement: { ...current.phase.shared.agreement, unencryptedRecipients } }, saving: null, error: null },
        } : current);
        let deliveryPolicy = accountShare?.deliveryPolicy;
        const saved = (revision: number) => {
            if (!mounted.current) return;
            if (!accountShare || !deliveryPolicy) { savedTeam(revision); return; }
            const updatedShare = { ...accountShare, accountGrants: accountGrants ?? accountShare.accountGrants, deliveryPolicy };
            setRows((current) => new Map([...current].map(([rowKey, row]) => {
                if (row.phase.kind !== 'shared' || row.phase.shared.resourceId !== shared.resourceId) return [rowKey, row];
                return [rowKey, { ...row, phase: { ...row.phase, saving: null, error: null, shared: {
                    ...row.phase.shared, revision,
                    ...(change.saving !== 'copies' ? { placement: change.placement } : {}),
                    routes: rowKey === key && change.saving === 'level' ? change.routes : row.phase.shared.routes,
                    accountShare: updatedShare,
                } } }];
            })));
        };
        const finishShare = async (resourceRevision: number) => {
            const candidate = offer?.candidate.candidate;
            if (address && change.saving === 'level' && change.widening
                && candidate?.secretLocation === 'broker' && candidate.source.kind === 'connected_account') {
                const failure = await submitTeamCredentialBrokerShare({
                    scope, source: candidate.source, teamId: address.teamId, resourceId: shared.resourceId,
                    giveValue: { resourceRevision },
                });
                if (failure) { refused(failure.code, credentialFailureMessage(failure)); return; }
            }
            saved(resourceRevision);
        };
        try {
            const handlers = {
                onApprovalSucceeded: ({ revision }: { revision: number }) => finishShare(revision),
                onApprovalFailed: (code: string) => refused(code, credentialApprovalFailureMessage(code)),
            };
            const common = { scope, resourceId: shared.resourceId, expectedRevision: shared.revision, handlers,
                ...(address ? { address } : {}), ...(change.widening ? { confirmedByPresentUser: true as const } : {}) };
            if (accountGrants && accountShare && ref.kind === 'account' && change.saving === 'level') {
                const previousModes = accountShare.deliveryPolicy.preferredAllowedModes;
                const preferredAllowedModes = [...new Set([...previousModes, ...accountGrants.flatMap(grant => grant.allowedRoutes)])];
                if (preferredAllowedModes.length === previousModes.length && !change.allowReadableCopies) {
                    const outcome = await setTeamCredentialAudience({ ...common,
                        accountGrants, allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [] });
                    if (outcome.kind === 'failed') { refused(outcome.failure.code, credentialFailureMessage(outcome.failure)); return; }
                    saved(outcome.value.revision);
                    return;
                }
                const current = await getTeamCredentialResource({ scope, resourceId: shared.resourceId });
                if (current.kind === 'failed') { refused(current.failure.code, credentialFailureMessage(current.failure)); return; }
                if (!current.value.source) { failed(t('shareSheet.credentials.reasons.sourceUnavailable')); return; }
                deliveryPolicy = { preferredAllowedModes };
                const outcome = await updateTeamCredentialResource({
                    ...common,
                    ...(change.allowReadableCopies ? { share: { teamId: null, unencryptedRecipients: true } } : {}),
                    replacement: {
                        accountGrants,
                        custodian: { source: current.value.source, deliveryPolicy, brokerPlacement: change.placement },
                    },
                });
                if (outcome.kind === 'failed') { refused(outcome.failure.code, credentialFailureMessage(outcome.failure)); return; }
                saved(outcome.value.revision);
                return;
            }
            if (change.saving === 'level' && !offer) { failed(t('shareSheet.credentials.reasons.sourceUnavailable')); return; }
            const outcome = await updateTeamCredentialResource({
                ...common,
                // Moving where its use runs, or the choice of readable copies, changes nothing else: the Home keeps
                // everybody's access, the delivery and the accounts agreed to when the Team was added.
                ...(change.saving === 'placement' ? { brokerPlacement: change.placement }
                    : change.saving === 'copies' ? { share: { teamId: address?.teamId, unencryptedRecipients: change.unencryptedRecipients } } : offer ? { replacement: {
                    allMembersAllowedRoutes: [...change.routes],
                    custodian: {
                        source: offer.candidate.candidate.source,
                        deliveryPolicy: { preferredAllowedModes: [...change.routes] },
                        brokerPlacement: change.placement,
                    },
                } } : {}),
            });
            if (outcome.kind === 'failed') { refused(outcome.failure.code, credentialFailureMessage(outcome.failure)); return; }
            await finishShare(outcome.value.revision);
        } catch (cause) {
            // The row stays saving until its approval settles through the handlers above.
            if (isTeamActionApprovalPendingError(cause)) { requestApproval(cause.registration); return; }
            failed(t('teams.errors.generic'));
        }
    }, [addressFor, heldRefusal, refreshAfterConflict, requestApproval, scope, setPhase, update]);

    /** People without encryption get a copy the server could read, or stop getting one. */
    const setReadableCopies = React.useCallback((key: string, unencryptedRecipients: boolean) => {
        const row = rowsRef.current.get(key);
        if (row?.phase.kind !== 'shared' || row.phase.shared.routes === null || row.phase.shared.agreement.locked) return;
        void replace(key, { saving: 'copies', widening: unencryptedRecipients, unencryptedRecipients });
    }, [replace]);

    const choosePlacement = React.useCallback((key: string, placement: TeamCredentialBrokerPlacementV1 | null) => {
        const row = rowsRef.current.get(key);
        if (!row || placement === null) return;
        if (row.phase.kind === 'placement') { void create(row, row.phase.offer, placement, row.phase.routes, row.phase.unencryptedRecipients); return; }
        // A shared Team moves where its use runs through the same write as its level.
        if (row.phase.kind !== 'shared' || row.phase.shared.routes === null) return;
        const current = row.phase.shared.placement;
        const unchanged = placement.kind === 'machine'
            ? current?.kind === 'machine' && current.machineId === placement.machineId
            : current?.kind === 'machine_pool' && current.poolId === placement.poolId;
        if (unchanged) return;
        void replace(key, { routes: row.phase.shared.routes, placement, saving: 'placement', widening: false });
    }, [create, replace]);

    const confirmAccountDisclosure = React.useCallback(async (
        row: TeamShareRow,
        resourceId: string,
        otherDirectGrants: readonly TeamCredentialResourceAccountGrantV1[] = [],
        confirmedReadableCopy?: boolean,
    ): Promise<boolean | null> => {
        const { principal } = row;
        if (principal.ref.kind !== 'account') return null;
        const { accountId } = principal.ref;
        const result = await createPrivateLabelClient(scope).requestRecipientCensus({
            kind: 'account_audience', resourceId, accountIds: [accountId, ...otherDirectGrants.map(grant => grant.accountId)],
        }).catch(() => null);
        if (!mounted.current || rowsRef.current.get(principal.key) !== row) return null;
        if (!result || 'error' in result) {
            Modal.alert(
                t('shareSheet.credentials.title'),
                result?.error === 'encryption_unavailable'
                    ? t('connectedServices.errors.catalogEncryptionUnavailable')
                    : t('teams.errors.generic'),
            );
            return null;
        }
        // The readable-copy choice applies to the whole share, so name everyone that choice can affect.
        const unencryptedAccountIds = result.contentEncryptionMode === 'e2ee' ? result.unencryptedAccountIds ?? [] : [];
        const readableCopyRecipients = unencryptedAccountIds.includes(accountId) ? unencryptedAccountIds.map(id => {
            const ref = { kind: 'account', accountId: id } as const;
            return id === accountId ? principal.displayName
                : rowsRef.current.get(accountGrantRowKey(resourceId, id))?.principal.displayName ?? presentSharePrincipal({ ref }).displayName;
        }) : [];
        const readableCopy = readableCopyRecipients.length > 0;
        return confirmedReadableCopy === readableCopy || await confirmTeamCredentialDisclosure([principal.displayName], readableCopyRecipients)
            ? readableCopy : null;
    }, [scope]);

    const setLevel = React.useCallback(async (key: string, level: 'view' | 'edit') => {
        const row = rowsRef.current.get(key);
        if (row?.phase.kind === 'level') {
            const { offer } = row.phase;
            if (blockedLevels(offer, ownLoginOnly, row.members).includes(level)) return;
            let unencryptedRecipients = false;
            if (level === 'edit') {
                if (row.principal.ref.kind === 'account') {
                    const confirmed = await confirmAccountDisclosure(row, row.attempt.resourceId);
                    if (confirmed === null) return;
                    unencryptedRecipients = confirmed;
                } else {
                    const recipients = offer.managesAudience
                        ? row.members?.map(({ name }) => name) ?? [row.principal.displayName]
                        : [];
                    if (!await confirmTeamCredentialDisclosure(recipients)) return;
                }
                if (!mounted.current || rowsRef.current.get(key) !== row) return;
            }
            const routes = ownLoginOnly ? OWN_LOGIN_ROUTES : level === 'edit' ? VALUE_ROUTES : USE_ROUTES;
            const hosted = row.principal.ref.kind === 'team' && offer.candidate.candidate.secretLocation === 'broker';
            const placement = ownLoginOnly || hosted ? null : onlyTeamCredentialBrokerPlacement(offer.brokerPresentation);
            if (placement === null && !hosted && routes.includes('brokered')) setPhase(key, { kind: 'placement', offer, routes, unencryptedRecipients });
            else await create(row, offer, placement, routes, unencryptedRecipients);
            return;
        }
        if (!row || row.phase.kind !== 'shared' || row.phase.saving !== null) return;
        const { shared } = row.phase;
        if (shared.routes === null || shared.agreement.locked) return;
        if (shared.accountShare) {
            const currentLevel = accountShareLevel(shared.accountShare, shared.offer, shared.routes, ownLoginOnly);
            if (currentLevel.kind !== 'editable' || currentLevel.blocked?.includes(level)) return;
        } else if (!shared.offer || !directOffered(shared.offer)) return;
        const routes = ownLoginOnly ? OWN_LOGIN_ROUTES : level === 'edit' ? VALUE_ROUTES : USE_ROUTES;
        if (levelOf(routes) === levelOf(shared.routes) || (ownLoginOnly && level === 'view')) return;
        const widening = routes.includes('direct');
        let allowReadableCopies = false;
        if (widening) {
            if (row.principal.ref.kind === 'account' && shared.accountShare) {
                const { accountId } = row.principal.ref;
                const otherDirectGrants = shared.accountShare.accountGrants.filter(grant =>
                    grant.accountId !== accountId && grant.allowedRoutes.includes('direct'));
                const confirmed = await confirmAccountDisclosure(row, shared.resourceId, otherDirectGrants);
                if (confirmed === null) return;
                allowReadableCopies = confirmed;
            } else if (!await confirmTeamCredentialDisclosure([row.principal.displayName])) return;
            if (!mounted.current || rowsRef.current.get(key) !== row) return;
        }
        await replace(key, { routes, placement: shared.placement, saving: 'level', widening,
            ...(allowReadableCopies ? { allowReadableCopies: true as const } : {}) });
    }, [confirmAccountDisclosure, create, ownLoginOnly, replace, setPhase]);

    const remove = React.useCallback(async (key: string) => {
        const row = rowsRef.current.get(key);
        if (!row) return;
        if (row.phase.kind !== 'shared') {
            // Nothing was written for this Team yet, so stopping is only forgetting the row.
            if (row.phase.kind !== 'creating') update(key, () => null);
            return;
        }
        if (row.phase.saving !== null) return;
        const { shared } = row.phase;
        const { ref } = row.principal;
        const address = addressFor(row.principal);
        const remaining = ref.kind === 'account' ? shared.accountShare?.accountGrants.filter(({ accountId }) => accountId !== ref.accountId) : undefined;
        update(key, (current) => current.phase.kind === 'shared'
            ? { ...current, confirmingRemove: false, phase: { ...current.phase, saving: 'remove', error: null } } : current);
        const failed = (message: string) => update(key, (current) => current.phase.kind === 'shared'
            ? { ...current, phase: { ...current.phase, saving: null, error: message } } : current);
        const refused = (failure: Parameters<typeof credentialDeleteFailureMessage>[0]) => {
            if (failure.code === 'resource_changed') {
                void refreshAfterConflict(key, shared, t('teams.credentials.edit.conflict'));
                return;
            }
            failed(credentialDeleteFailureMessage(failure) ?? t('teams.errors.generic'));
        };
        const saved = ({ revision }: { revision: number }) => {
            if (!mounted.current) return;
            setRows((current) => {
                const next = new Map(current);
                next.delete(key);
                if (remaining) for (const [rowKey, row] of next) {
                    if (row.phase.kind !== 'shared' || row.phase.shared.resourceId !== shared.resourceId || !row.phase.shared.accountShare) continue;
                    next.set(rowKey, { ...row, phase: { ...row.phase, shared: { ...row.phase.shared, revision,
                        accountShare: { ...row.phase.shared.accountShare, accountGrants: remaining },
                    } } });
                }
                return next;
            });
        };
        try {
            // The sheet's Remove confirmation is also the Action's approval.
            const common = { scope, resourceId: shared.resourceId, expectedRevision: shared.revision,
                confirmedByPresentUser: true as const, ...(address ? { address } : {}),
                handlers: {
                    onApprovalSucceeded: saved,
                    onApprovalFailed: (code: string) => refused({ code }),
                } };
            const outcome = remaining?.length
                ? await setTeamCredentialAudience({ ...common, accountGrants: remaining,
                    allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [] })
                : await deleteTeamCredentialResource(common);
            if (outcome.kind === 'failed') { refused(outcome.failure); return; }
            saved(outcome.value);
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) { requestApproval(cause.registration); return; }
            failed(t('teams.errors.generic'));
        }
    }, [addressFor, refreshAfterConflict, requestApproval, scope, update]);

    const add = React.useCallback((principal: SharePrincipalPresentation) => {
        if (principal.ref.kind === 'group') return;
        const attempt = { resourceId: randomUUID() };
        const draft = accountGrantPrincipal(principal, attempt.resourceId);
        setRows((current) => {
            if ([...current.values()].some(({ principal: existing }) => (existing.directoryKey ?? existing.key) === principal.key)) return current;
            return new Map(current).set(draft.key, {
                held: null, principal: draft, attempt, phase: { kind: 'resolving' }, members: null, confirmingRemove: false,
            });
        });
    }, []);

    const retry = React.useCallback(async (key: string) => {
        const row = rowsRef.current.get(key);
        if (row?.phase.kind !== 'failed') return;
        const { offer, placement, routes, accountDisclosure } = row.phase;
        if (!routes.includes('direct')) { await create(row, offer, placement, routes); return; }
        const samePool = () => {
            const pool = poolRef.current;
            const accounts = pool?.accountIds ?? [];
            return accountDisclosure && (pool === null || pool.status === 'ready')
                && accounts.length === accountDisclosure.poolAccountIds.length
                && accounts.every(id => accountDisclosure.poolAccountIds.includes(id));
        };
        if (!accountDisclosure || !samePool()) { setPhase(key, { kind: 'level', offer }); return; }
        const confirmed = await confirmAccountDisclosure(row, row.attempt.resourceId, [], accountDisclosure.unencryptedRecipients);
        if (confirmed === null || !mounted.current || rowsRef.current.get(key) !== row) return;
        if (!samePool()) { setPhase(key, { kind: 'level', offer }); return; }
        await create(row, offer, placement, routes, confirmed);
    }, [confirmAccountDisclosure, create, setPhase]);

    const setConfirmingRemove = React.useCallback((key: string, confirming: boolean) => {
        update(key, (row) => ({ ...row, confirmingRemove: confirming }));
    }, [update]);

    const grants = React.useMemo(() => [...rows.values()].map((row) => rowModel(row, ownLoginOnly)), [ownLoginOnly, rows]);
    const resolving = React.useMemo(
        () => [...rows.values()].filter((row) => row.phase.kind === 'resolving')
            .map(({ principal, held }) => ({ key: principal.key,
                teamId: principal.ref.kind === 'team' ? principal.ref.teamId : null, heldResourceId: held?.resourceId ?? null })),
        [rows],
    );
    const placementRows = React.useMemo(() => new Map([...rows.values()].flatMap((row): readonly (readonly [string, PlacementRow])[] => {
        const { phase } = row;
        if (phase.kind === 'placement') return [[row.principal.key, { brokerPresentation: phase.offer.brokerPresentation, placement: null, editable: true }]];
        // Once chosen, the row keeps saying where its use runs, and a shared Team can move it.
        if ((phase.kind === 'creating' || phase.kind === 'failed') && phase.placement !== null) {
            return [[row.principal.key, { brokerPresentation: phase.offer.brokerPresentation, placement: phase.placement, editable: false }]];
        }
        if (phase.kind === 'shared' && phase.shared.placement !== null) {
            const brokerPresentation = phase.shared.accountShare?.brokerPresentation ?? phase.shared.offer?.brokerPresentation;
            if (brokerPresentation) return [[row.principal.key, { brokerPresentation, placement: phase.shared.placement,
                editable: phase.saving === null && phase.shared.routes !== null
                    && (phase.shared.accountShare?.capabilities.updateBrokerPlacement ?? true) }]];
        }
        return [];
    })), [rows]);

    const audienceDrafts = React.useMemo(() => new Map([...rows.values()].flatMap((row) => (
        row.principal.ref.kind === 'team' && row.phase.kind === 'level' && row.phase.offer.managesAudience ? [[row.principal.key, row.members] as const] : []
    ))), [rows]);

    const brokerMemberShares = React.useMemo(() => new Map([...rows.values()].flatMap((row) =>
        row.phase.kind === 'shared' && brokerMemberShare(row)
            ? [[row.principal.key, row.phase.saving === null] as const] : []
    )), [rows]);

    // The Home counts who still has to get the value. Each finished change on a row asks it again.
    const valueShares = JSON.stringify([...rows.values()].flatMap((row) => {
        const share = row.phase.kind === 'shared' && row.phase.saving === null ? brokerMemberShare(row) : null;
        return share?.giveValue ? [[row.principal.key, share.teamId, share.resourceId, share.giveValue.resourceRevision]] : [];
    }));
    const [waitingPeople, setWaitingPeople] = React.useState<ReadonlyMap<string, number>>(() => new Map());
    React.useEffect(() => {
        const abort = new AbortController();
        for (const [key, teamId, resourceId] of JSON.parse(valueShares) as readonly (readonly [string, string, string, number])[]) {
            void getTeamCredentialPreparation({ scope, teamId, resourceId, signal: abort.signal }).catch(() => null).then((outcome) => {
                if (abort.signal.aborted) return;
                // An unread count says nothing rather than an old number.
                const count = outcome?.kind === 'succeeded' ? outcome.value.counts.pending : 0;
                setWaitingPeople((current) => (current.get(key) ?? 0) === count ? current : new Map(current).set(key, count));
            });
        }
        return () => abort.abort();
    }, [scope, valueShares]);

    const managedAccounts = React.useMemo(() => new Map([...rows.values()].flatMap((row) => {
        if (row.phase.kind !== 'shared' || !row.phase.shared.accountShare?.capabilities.manageLimits) return [];
        const { resourceId, revision } = row.phase.shared;
        return [[row.principal.key, { resourceId, revision }] as const];
    })), [rows]);

    const readableCopies = React.useMemo(() => new Map([...rows.values()].flatMap((row) => {
        if (row.phase.kind !== 'shared' || row.phase.shared.routes === null) return [];
        const { offer, routes, agreement } = row.phase.shared;
        if (!offer || row.principal.ref.kind !== 'team') return [];
        const recipients = teamCredentialReadableCopyRecipients({
            members: offer.unencryptedMembers, deliveryRoutes: routes,
            audience: { allMembers: routes, groups: [], members: new Map() },
        });
        return recipients.length === 0 || agreement.unencryptedRecipients === null ? [] : [[row.principal.key, { recipients, value: agreement.unencryptedRecipients,
            editable: row.phase.saving === null && agreement.locked === null }] as const];
    })), [rows]);

    const requestRemove = React.useCallback((key: string) => {
        const row = rowsRef.current.get(key);
        if (!row) return;
        // A written offer is withdrawn only after the person confirms it; any other row is only forgotten.
        if (row.phase.kind === 'shared') setConfirmingRemove(key, true);
        else void remove(key);
    }, [remove, setConfirmingRemove]);

    return React.useMemo(() => ({
        grants,
        managedAccounts,
        resolving,
        placementRows,
        audienceDrafts,
        brokerMemberShares,
        waitingPeople,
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
    }), [add, audienceDrafts, brokerMemberShares, chooseEveryone, chooseMember, choosePlacement, grants, managedAccounts, openRowRequest, placementRows, readableCopies, remove, removeMember, requestRemove, resolve, resolving, retry, setConfirmingRemove, setLevel, setReadableCopies, waitingPeople]);
}

const NO_PROVIDER_MACHINES: readonly ProviderSettingsMachineRowV1[] = Object.freeze([]);

/**
 * Reads, for one Team just added or already holding the credential, whether this viewer may offer it
 * there and the Home's exact pinned candidate for it. It renders nothing; it reports one answer and is unmounted.
 */
export const CredentialTeamOfferResolver = React.memo(function CredentialTeamOfferResolver(props: Readonly<{
    scope: ServerAccountScope;
    rowKey: string;
    teamId: string | null;
    source: TeamCredentialSourceHint;
    /** The offer this Team already holds, or null when the Team was added here. */
    heldResourceId: string | null;
    /** The Pool's accounts, on screen before a Team is offered them. */
    pool: TeamCredentialPoolAccountsRead | null;
    onResolved: (key: string, resolution: Resolution) => void;
    onOpenResource: (teamId: string, resourceId: string) => void;
}>) {
    const { scope, rowKey, teamId, source, heldResourceId, onResolved, onOpenResource } = props;
    const sourceAddress = React.useMemo(() => ({ serverId: scope.serverId, teamId }), [scope.serverId, teamId]);
    const address = React.useMemo<TeamAddress | null>(() => teamId === null ? null : { serverId: scope.serverId, teamId }, [scope.serverId, teamId]);
    const projection = useTeamCredentialResources({ scope, address, enabled: address !== null });
    // A held offer's row starts from its own administration record: its grant, delivery and location as the Home holds them.
    const held = useTeamCredentialResource({ scope, address, resourceId: heldResourceId ?? '', enabled: heldResourceId !== null });
    const mayOffer = teamId === null || projection.viewer?.offerOwnCredential === true;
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
        scope, address: sourceAddress, enabled: mayOffer, providerSourceOffers: providerOffers.offers,
    });
    const answered = React.useRef(false);
    React.useEffect(() => {
        if (answered.current) return;
        const answer = (resolution: Resolution) => { answered.current = true; onResolved(rowKey, resolution); };
        if (teamId !== null && projection.viewer === null) {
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
        if (teamId !== null && heldResourceId !== null) {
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
                    managesAudience: projection.viewer?.manageCredentials === true,
                    brokerPresentation: sources.brokerPresentation,
                    unencryptedMembers,
                } });
            return;
        }
        const offeredBy = findTeamCredentialResourceOfferingHint(sources.candidates, source);
        if (teamId !== null && offeredBy !== null) {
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
                managesAudience: projection.viewer?.manageCredentials === true,
                brokerPresentation: sources.brokerPresentation,
                unencryptedMembers,
            } });
    }, [availability, heldShare, poolStatus, router, held.error, held.resolved, held.resource, heldResourceId, mayOffer, onOpenResource, onResolved, projection.error, projection.viewer, providerOffers.loading, providerOffers.offers.length,
        providerSource, rowKey, source, sources.brokerPresentation, sources.candidates, sources.error, sources.hasObservation, sources.status, sources.unencryptedMembers, teamId]);
    return null;
});
