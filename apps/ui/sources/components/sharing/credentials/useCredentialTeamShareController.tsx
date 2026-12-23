import * as React from 'react';
import type {
    TeamCredentialBrokerPlacementV1,
    TeamCredentialResourceSummaryV1,
    TeamCredentialRouteV1,
    TeamCredentialSourceCandidateListOutputV1,
} from '@happier-dev/protocol/teams';

import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import {
    credentialApprovalFailureMessage,
    credentialDirectExportFailureMessage,
    credentialFailureMessage,
} from '@/components/settings/teams/credentials/teamCredentialPresentation';
import {
    confirmTeamCredentialDisclosure,
    EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT,
    offeredDeliveryModes,
} from '@/components/settings/teams/credentials/teamCredentialEditorDraft';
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
}>;

type Resolution =
    /** `held` is the offer's own administration record when the Team already holds it. */
    | Readonly<{ kind: 'offer'; offer: CredentialTeamOffer; held?: TeamCredentialResourceSummaryV1 }>
    | Readonly<{ kind: 'refused'; reason: ShareUiReason }>;

type SharedState = Readonly<{
    offer: CredentialTeamOffer;
    resourceId: string;
    revision: number;
    /** The Team-wide routes this sheet set; null when a Team admin decides who uses it. */
    routes: readonly TeamCredentialRouteV1[] | null;
    placement: TeamCredentialBrokerPlacementV1 | null;
}>;

type Phase =
    | Readonly<{ kind: 'resolving' }>
    | Readonly<{ kind: 'placement'; offer: CredentialTeamOffer }>
    | Readonly<{ kind: 'creating'; offer: CredentialTeamOffer; placement: TeamCredentialBrokerPlacementV1 | null; approval: boolean }>
    | Readonly<{ kind: 'shared'; shared: SharedState; saving: 'level' | 'placement' | 'remove' | null; error: string | null }>
    | Readonly<{ kind: 'refused'; reason: ShareUiReason }>
    | Readonly<{ kind: 'failed'; offer: CredentialTeamOffer; placement: TeamCredentialBrokerPlacementV1 | null; message: string }>;

/** An offer this Team already holds: its row opens on the offer's own administration read. */
type HeldOffer = Readonly<{ resourceId: string }>;

type TeamShareRow = Readonly<{
    teamId: string;
    /** Set for a Team that held the credential when the sheet opened; null for one added here. */
    held: HeldOffer | null;
    principal: SharePrincipalPresentation;
    /** The create's retry identity: retrying the same offer never offers this credential twice. */
    requestId: string;
    phase: Phase;
    confirmingRemove: boolean;
}>;

const VALUE_ROUTES: readonly TeamCredentialRouteV1[] = Object.freeze(['brokered', 'direct']);
const USE_ROUTES: readonly TeamCredentialRouteV1[] = Object.freeze(['brokered']);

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

function lockedUse(reason: ShareUiReason): ShareGrantRowModel['level'] {
    return { kind: 'locked', value: 'view', reason };
}

function rowModel(row: TeamShareRow): ShareGrantRowModel {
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
        case 'creating':
            return {
                ...base,
                level: lockedUse(phase.approval
                    ? { code: 'credential_approval_pending', message: t('teams.credentials.approvalPending') }
                    : { code: 'saving', message: t('common.loading') }),
                removal: { kind: 'blocked', reason: { code: 'saving', message: t('common.loading') } },
                operation: { kind: 'saving' },
            };
        case 'refused':
            return { ...base, level: lockedUse(phase.reason), removal, operation: { kind: 'idle' } };
        case 'failed':
            return { ...base, level: lockedUse({ code: 'credential_offer_failed', message: phase.message }), removal,
                operation: { kind: 'error', error: { code: 'credential_offer_failed', message: phase.message, retryable: true } } };
        case 'shared': {
            const { shared } = phase;
            const level: ShareGrantRowModel['level'] = shared.routes === null
                ? lockedUse({ code: 'credential_admin_chooses', message: t('shareSheet.credentials.reasons.adminChooses') })
                : directOffered(shared.offer)
                    ? { kind: 'editable', value: shared.routes.includes('direct') ? 'edit' : 'view', options: ['view', 'edit'] }
                    : lockedUse(directRefusal(shared.offer));
            const operation: ShareGrantRowModel['operation'] = phase.saving === 'remove' ? { kind: 'removing' }
                : phase.saving === 'level' || phase.saving === 'placement' ? { kind: 'saving' }
                    : phase.error ? { kind: 'error', error: { code: 'credential_share_failed', message: phase.error, retryable: false } }
                        : { kind: 'idle' };
            return { ...base, level, removal, operation };
        }
    }
}

/**
 * One credential's Teams on the one share sheet. Adding a Team offers this exact credential to it
 * through the Team credential owner (`teams.credentials.create`), so its members can use it through
 * your machine at once; "Give them the value" widens that same resource to direct delivery after the
 * owner's disclosure question. Nothing here decides who may offer, which machines may broker or which
 * credentials can be delivered: each is the Home's answer for the chosen Team.
 */
export function useCredentialTeamShareController(input: Readonly<{
    scope: ServerAccountScope;
    source: TeamCredentialSourceHint;
    /** Opens the Team's page for an offer, where its owner can turn it on or withdraw it. */
    openResource: (teamId: string, resourceId: string) => void;
}>) {
    const { scope, source } = input;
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
        update(teamId, (row) => ({ ...row, phase, confirmingRemove: false }));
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

    const create = React.useCallback(async (teamId: string, offer: CredentialTeamOffer, placement: TeamCredentialBrokerPlacementV1 | null) => {
        const row = rowsRef.current.get(teamId);
        if (!row) return;
        setPhase(teamId, { kind: 'creating', offer, placement, approval: false });
        const routes = offer.managesAudience ? USE_ROUTES : null;
        const sharedFrom = (summary: TeamCredentialResourceSummaryV1): Phase => ({
            kind: 'shared',
            shared: { offer, resourceId: summary.id, revision: summary.revision, routes, placement },
            saving: null,
            error: null,
        });
        try {
            const outcome = await submitTeamCredentialOffer({
                scope,
                address: address(teamId),
                resourceId: row.requestId,
                name: offer.candidate.candidate.label,
                source: offer.candidate.candidate.source,
                deliveryPolicy: { preferredAllowedModes: [...USE_ROUTES] },
                sessionUsePolicy: EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT.sessionUsePolicy,
                brokerPlacement: offer.managesAudience ? placement : null,
                requestPolicy: null,
                allMembersAllowedRoutes: routes ? [...routes] : null,
                groupGrants: [],
                memberGrants: [],
                usageLimits: [],
                handlers: {
                    onApprovalSucceeded: (summary) => setPhase(teamId, sharedFrom(summary)),
                    onApprovalFailed: (code) => setPhase(teamId, { kind: 'failed', offer, placement, message: (credentialApprovalFailureMessage(code) ?? t('teams.errors.generic')) }),
                },
            });
            if (outcome.kind === 'succeeded') setPhase(teamId, sharedFrom(outcome.value));
            else setPhase(teamId, { kind: 'failed', offer, placement,
                message: outcome.kind === 'name_unsealed' ? t('teams.errors.generic') : (credentialFailureMessage(outcome.failure) ?? t('teams.errors.generic')) });
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) {
                setPhase(teamId, { kind: 'creating', offer, placement, approval: true });
                requestApproval(cause.registration);
                return;
            }
            setPhase(teamId, { kind: 'failed', offer, placement, message: t('teams.errors.generic') });
        }
    }, [address, requestApproval, scope, setPhase]);

    const resolve = React.useCallback((teamId: string, resolution: Resolution) => {
        const row = rowsRef.current.get(teamId);
        if (!row || row.phase.kind !== 'resolving') return;
        if (resolution.kind === 'refused') {
            setPhase(teamId, row.held === null ? { kind: 'refused', reason: resolution.reason } : heldRefusal(teamId, row.held, resolution.reason));
            return;
        }
        if (row.held !== null) {
            const summary = resolution.held;
            if (!summary) return;
            setPhase(teamId, { kind: 'shared', shared: {
                offer: resolution.offer,
                resourceId: summary.id,
                revision: summary.revision,
                // The offer's own Team-wide grant, never inferred from its delivery ceiling.
                routes: resolution.offer.managesAudience ? summary.allMembersAllowedRoutes : null,
                placement: summary.brokerPlacement,
            }, saving: null, error: null });
            return;
        }
        if (resolution.offer.managesAudience) {
            setPhase(teamId, { kind: 'placement', offer: resolution.offer });
            // Where its use runs is the one choice left, so its row opens on it.
            setOpenRowRequest({ key: row.principal.key });
            return;
        }
        void create(teamId, resolution.offer, null);
    }, [create, heldRefusal, setPhase]);

    /**
     * The one write that changes a shared Team's terms: who may use which routes (its level) and where its use
     * runs (its broker location). A widening to direct delivery is confirmed by the caller before it gets here.
     */
    const replace = React.useCallback(async (teamId: string, change: Readonly<{
        routes: readonly TeamCredentialRouteV1[];
        placement: TeamCredentialBrokerPlacementV1 | null;
        saving: 'level' | 'placement';
        widening: boolean;
    }>) => {
        const row = rowsRef.current.get(teamId);
        if (!row || row.phase.kind !== 'shared' || row.phase.saving !== null) return;
        const { shared } = row.phase;
        const { routes, placement } = change;
        update(teamId, (current) => current.phase.kind === 'shared'
            ? { ...current, phase: { ...current.phase, saving: change.saving, error: null } } : current);
        const failed = (message: string) => update(teamId, (current) => current.phase.kind === 'shared'
            ? { ...current, phase: { ...current.phase, saving: null, error: message } } : current);
        const saved = (revision: number) => update(teamId, (current) => current.phase.kind === 'shared' ? {
            ...current,
            phase: { kind: 'shared', shared: { ...current.phase.shared, revision, routes, placement }, saving: null, error: null },
        } : current);
        try {
            const outcome = await updateTeamCredentialResource({
                scope,
                address: address(teamId),
                resourceId: shared.resourceId,
                expectedRevision: shared.revision,
                ...(change.widening ? { confirmedByPresentUser: true as const } : {}),
                // Moving where its use runs changes nothing else, so the Home keeps the offer's grant and delivery as they are.
                ...(change.saving === 'placement' ? { brokerPlacement: placement } : { replacement: {
                    allMembersAllowedRoutes: [...routes],
                    custodian: {
                        source: shared.offer.candidate.candidate.source,
                        deliveryPolicy: { preferredAllowedModes: [...routes] },
                        brokerPlacement: placement,
                    },
                } }),
                handlers: {
                    onApprovalSucceeded: (result) => saved(result.revision),
                    onApprovalFailed: (code) => failed((credentialApprovalFailureMessage(code) ?? t('teams.errors.generic'))),
                },
            });
            if (outcome.kind === 'failed') { failed((credentialFailureMessage(outcome.failure) ?? t('teams.errors.generic'))); return; }
            saved(outcome.value.revision);
        } catch (cause) {
            // The row stays saving until its approval settles through the handlers above.
            if (isTeamActionApprovalPendingError(cause)) { requestApproval(cause.registration); return; }
            failed(t('teams.errors.generic'));
        }
    }, [address, requestApproval, scope, update]);

    const choosePlacement = React.useCallback((teamId: string, placement: TeamCredentialBrokerPlacementV1 | null) => {
        const row = rowsRef.current.get(teamId);
        if (!row || placement === null) return;
        if (row.phase.kind === 'placement') { void create(teamId, row.phase.offer, placement); return; }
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
        if (!row || row.phase.kind !== 'shared' || row.phase.saving !== null) return;
        const { shared } = row.phase;
        if (shared.routes === null || !directOffered(shared.offer)) return;
        const routes = level === 'edit' ? VALUE_ROUTES : USE_ROUTES;
        if (routes.includes('direct') === shared.routes.includes('direct')) return;
        const widening = routes.includes('direct');
        if (widening && !await confirmTeamCredentialDisclosure({
            ...EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT,
            source: shared.offer.candidate.candidate.source,
            deliveryPolicy: { preferredAllowedModes: routes },
            brokerPlacement: shared.placement,
            audience: { allMembers: routes, groups: new Map(), members: new Map() },
        })) return;
        await replace(teamId, { routes, placement: shared.placement, saving: 'level', widening });
    }, [replace]);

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
                    onApprovalFailed: (code) => failed((credentialApprovalFailureMessage(code) ?? t('teams.errors.generic'))),
                },
            });
            if (outcome.kind === 'failed') { failed((credentialFailureMessage(outcome.failure) ?? t('teams.errors.generic'))); return; }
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
            teamId, held: null, principal, requestId: randomUUID(), phase: { kind: 'resolving' }, confirmingRemove: false,
        }));
    }, []);

    const retry = React.useCallback((teamId: string) => {
        const row = rowsRef.current.get(teamId);
        if (row?.phase.kind === 'failed') void create(teamId, row.phase.offer, row.phase.placement);
    }, [create]);

    const setConfirmingRemove = React.useCallback((teamId: string, confirming: boolean) => {
        update(teamId, (row) => ({ ...row, confirmingRemove: confirming }));
    }, [update]);

    const grants = React.useMemo(() => [...rows.values()].map(rowModel), [rows]);
    const resolving = React.useMemo(
        () => [...rows.values()].filter((row) => row.phase.kind === 'resolving')
            .map((row) => ({ teamId: row.teamId, heldResourceId: row.held?.resourceId ?? null })),
        [rows],
    );
    const placementRows = React.useMemo(() => new Map([...rows.values()].flatMap((row) => {
        const { phase } = row;
        if (phase.kind === 'placement') return [[row.teamId, { brokerPresentation: phase.offer.brokerPresentation, placement: null, editable: true }] as const];
        // Once chosen, the row keeps saying where its use runs, and a shared Team can move it.
        if ((phase.kind === 'creating' || phase.kind === 'failed') && phase.placement !== null) {
            return [[row.teamId, { brokerPresentation: phase.offer.brokerPresentation, placement: phase.placement, editable: false }] as const];
        }
        if (phase.kind === 'shared' && phase.shared.placement !== null) {
            return [[row.teamId, { brokerPresentation: phase.shared.offer.brokerPresentation, placement: phase.shared.placement,
                editable: phase.saving === null }] as const];
        }
        return [];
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
        openRowRequest,
        add,
        resolve,
        choosePlacement,
        setLevel,
        requestRemove,
        remove,
        retry,
        setConfirmingRemove,
    }), [add, choosePlacement, grants, openRowRequest, placementRows, remove, requestRemove, resolve, resolving, retry, setConfirmingRemove, setLevel]);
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
    onResolved: (teamId: string, resolution: Resolution) => void;
    onOpenResource: (teamId: string, resourceId: string) => void;
}>) {
    const { scope, teamId, source, heldResourceId, onResolved, onOpenResource } = props;
    const address = React.useMemo<TeamAddress>(() => ({ serverId: scope.serverId, teamId }), [scope.serverId, teamId]);
    const projection = useTeamCredentialResources({ scope, address, enabled: true });
    // A held offer's row starts from its own administration record: its grant, delivery and location as the Home holds them.
    const held = useTeamCredentialResource({ scope, address, resourceId: heldResourceId ?? '', enabled: heldResourceId !== null });
    const mayOffer = projection.viewer?.offerOwnCredential === true;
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
        if (sources.error !== null && !sources.hasObservation) {
            answer({ kind: 'refused', reason: { code: 'credential_sources_unreadable', message: (credentialFailureMessage(sources.error) ?? t('teams.errors.generic')) } });
            return;
        }
        if (sources.status !== 'ready' || (providerSource && providerOffers.loading && providerOffers.offers.length === 0)) return;
        if (heldResourceId !== null) {
            if (!held.resolved) return;
            if (held.resource === null) {
                answer({ kind: 'refused', reason: { code: 'credential_offer_unreadable', message: credentialFailureMessage(held.error) ?? t('teams.errors.generic') } });
                return;
            }
            const candidate = sources.candidates.find((row) => row.candidate.offeredByResourceId === heldResourceId);
            answer(candidate === undefined
                ? { kind: 'refused', reason: { code: 'credential_source_unavailable', message: t('shareSheet.credentials.reasons.sourceUnavailable') } }
                : { kind: 'offer', held: held.resource, offer: {
                    candidate,
                    managesAudience: projection.viewer.manageCredentials === true,
                    brokerPresentation: sources.brokerPresentation,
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
            } });
    }, [held.error, held.resolved, held.resource, heldResourceId, mayOffer, onOpenResource, onResolved, projection.error, projection.viewer, providerOffers.loading, providerOffers.offers.length,
        providerSource, source, sources.brokerPresentation, sources.candidates, sources.error, sources.hasObservation, sources.status, teamId]);
    return null;
});
