import * as React from 'react';
import { readTeamInvitationSeatPurchaseV1 } from '@happier-dev/protocol/teams';
import type {
    SessionHistoryAccessV1,
    TeamInvitationAdmissibleRoleV1,
    TeamInvitationCreateResultV1,
} from '@happier-dev/protocol/teams';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useTeamInvitations } from '@/hooks/teams/useTeamInvitations';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { randomUUID } from '@/platform/randomUUID';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { readTeamSeats } from '@/sync/ops/teams/teamSeatOperations';
import {
    createTeamInvitation,
    reissueTeamInvitation,
} from '@/sync/ops/teams/teamInvitationOperations';
import { getPreferredLanguage, t } from '@/text';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { homeAdministrationEmailPath, homeAdministrationReachPath } from '@/components/settings/home/governance/homeAdministrationRoutes';

import type { TeamSectionContext } from '../teamSectionContext';
import { askAdministratorsText } from '../collection/teamsCreateGuidanceText';
import { useEligibleProviderRecoveryViewer } from '../identity/eligibleProviderAvailability';
import { teamRoleLabel } from '../teamLabels';
import { teamMutationFailureLabel } from '../teamMutationPresentation';
import { teamSignInFailureAction } from '../useTeamReadFailureAction';
import { useTeamMemberSeatShown } from '../plan/TeamMemberSeatSection';
import { readTeamSeatCost } from '../plan/TeamSeatReceipt';
import { useTeamPlanRead } from '../plan/useTeamPlanRead';
import { useTeamSeatsCheckout } from '../seats/TeamSeatsSection';
import {
    TeamInvitationDraftBody,
    TeamInvitationDraftFooter,
    TeamInvitationReadyBody,
    TeamInvitationReadyFooter,
    teamInvitationReadyFacts,
    teamInvitationSheetChrome,
    type TeamInvitationDelivery,
} from './TeamInvitationSheet';
import { homeHasNoAddressForInvitations } from './teamInvitationPresentation';

/**
 * The one invitation form: delivery, role, history access and the confined bearer, drawn as a one-step flow sheet
 * (`TeamInvitationSheet`). The Home console's and a Team's Invite people dialog render it and give it their frame.
 */
export const TeamInvitationForm = React.memo(function TeamInvitationForm(props: Readonly<{
    context: TeamSectionContext;
    onDone?: () => void;
    /** The dialog's frame: the form titles it, says its facts and puts its actions in the footer. */
    setChrome?: CustomModalInjectedProps['setChrome'];
}>) {
    const { context } = props;
    const router = useRouter();
    // Who can set up email: a Home owner fixes it on the Home's Email page; anyone else is told whom to ask.
    const fixer = useEligibleProviderRecoveryViewer(context.scope);
    const ownsHome = fixer.viewerHomeRole === 'owner';
    const [delivery, setDelivery] = React.useState<TeamInvitationDelivery>('link');
    const [email, setEmail] = React.useState('');
    const [role, setRole] = React.useState<TeamInvitationAdmissibleRoleV1>('member');
    const [historyAccess, setHistoryAccess] = React.useState<SessionHistoryAccessV1>(
        context.team.policy.defaultSessionHistoryAccess,
    );
    // Where the seat's price stands beside the button, an owner's invitation is their yes to it. An ending plan is not
    // renewed by somebody joining later, so its seat is asked for then.
    const ownsSeats = useTeamMemberSeatShown(context) && context.team.capabilities.manageOwners;
    const seatsRead = useTeamPlanRead(context, readTeamSeats, ownsSeats);
    const seatCost = seatsRead.value && seatsRead.value.paidSeats > 0 ? readTeamSeatCost(seatsRead.value, getPreferredLanguage()) : null;
    const purchaseShown = seatsRead.value ? readTeamInvitationSeatPurchaseV1(seatsRead.value) : undefined;
    const seatPrice = seatCost && purchaseShown ? seatCost.monthlyRate : null;
    const approveSeat = role !== 'guest' && seatPrice !== null;
    const readingSeatPrice = ownsSeats && role !== 'guest' && seatsRead.loading && !seatsRead.value;
    const [submitting, setSubmitting] = React.useState(false);
    const [retryingDelivery, setRetryingDelivery] = React.useState(false);
    const checkout = useTeamSeatsCheckout(context);
    const [failure, setFailure] = React.useState<HomeDomainFailure<string> | null>(null);
    /**
     * The one confined delivery of the raw bearer. It lives in this screen's
     * memory only: it is never persisted, never placed in a snapshot, and cannot
     * be recovered from the invitation list afterwards.
     */
    const [issued, setIssued] = React.useState<TeamInvitationCreateResultV1 | null>(null);
    const isIssued = issued !== null;
    const seatsRequired = failure?.code === 'team_seats_required';
    const guestLimitReached = seatsRequired && role === 'guest' && (seatsRead.value?.paidSeats ?? 0) > 0;
    const error = guestLimitReached ? t('teams.seats.guestCapacity') : failure ? teamMutationFailureLabel(failure) : null;
    const canBuySeats = seatsRequired && seatsRead.value?.checkoutAvailable === true
        && context.team.capabilities.manageOwners && context.canMutate && supportsHostedCheckout();
    const signInRecovery = !isIssued && failure && error
        ? teamSignInFailureAction(failure, context.address, (href) => router.push(href), 'team-invite-refusal')
        : undefined;

    /**
     * Whether this Home can currently mail an invitation at all.
     *
     * It is the Home's answer, carried on the invitation page — this device
     * cannot tell from its own origin whether a mail boundary exists or whether
     * the Home can render the link that mail must contain. The sheet renders no
     * rows, so it asks for the smallest page the Home will answer with.
     */
    const canManageInvitations = context.team.capabilities.manageInvitations;
    const { emailDelivery, linkDelivery } = useTeamInvitations({
        scope: context.scope,
        address: context.address,
        state: null,
        enabled: canManageInvitations,
        limit: 1,
    });
    // Until the Home has answered, Email is not offered. Offering it optimistically
    // would put a manager in a form whose submission the Home is going to refuse.
    const emailAvailable = emailDelivery === 'available';
    /**
     * This Home has published no join target, so it can render no shareable
     * link — and therefore no mail either. This is the one state in which a
     * created invitation has no way to reach anyone, so both halves of the
     * sheet say that rather than offering a link to share or to reissue.
     */
    const linkUnavailable = linkDelivery === 'unavailable';
    useServerProfilesGeneration();
    const home = getServerProfileById(context.scope.serverId);
    const noPublicAddress = linkUnavailable || (home !== null && homeHasNoAddressForInvitations(home));
    /**
     * The Home's answer outranks a stale local selection. If mail stops being
     * possible while this sheet is open, the sheet falls back to the link rather
     * than keeping a hidden email intent that would be submitted and refused.
     */
    const effectiveDelivery: TeamInvitationDelivery = emailAvailable ? delivery : 'link';

    /**
     * This form's mount lifetime, and the whole custody of a bearer it asks for.
     *
     * Creation and reissue are live-only: an explicit UI approval keeps the
     * invocation pending through the shared blocking waiter and the raw link
     * comes back to *this* call and nowhere else, because the durable Artifact
     * keeps only the safe projection. So the request is bound to this mount —
     * TeamSection remounts this form when the Home, Account or Team changes, so
     * that switch cancels the wait instead of letting an answer arrive for a
     * Team the person is no longer looking at. A cancelled wait cannot be
     * recovered, and this screen never pretends otherwise: reissue is the only
     * honest way back to a link.
     */
    const [bearerLifetime] = React.useState<React.MutableRefObject<AbortController>>(() => ({ current: new AbortController() }));
    React.useEffect(() => {
        const lifetime = bearerLifetime.current;
        return () => lifetime.abort();
    }, []);

    // One retry identity per submission; a lost response must not mint a second
    // live bearer for the same intent.
    const requestKey = React.useRef(randomUUID());
    const submitInFlightRef = React.useRef(false);
    const deliveryRetryInFlightRef = React.useRef(false);
    const deliveryRetryIdentity = React.useRef<Readonly<{
        invitationId: string;
        requestKey: string;
    }> | null>(null);
    const startAnother = () => {
        if (deliveryRetryInFlightRef.current) return;
        setIssued(null);
        setFailure(null);
        setDelivery('link');
        setEmail('');
        setRole('member');
        setHistoryAccess(context.team.policy.defaultSessionHistoryAccess);
        deliveryRetryIdentity.current = null;
        requestKey.current = randomUUID();
    };
    const done = () => {
        if (deliveryRetryInFlightRef.current) return;
        startAnother();
        props.onDone?.();
    };
    React.useEffect(() => {
        requestKey.current = randomUUID();
    }, [delivery, email, role, historyAccess, approveSeat, purchaseShown]);

    const historyChoiceAvailable = context.team.admission.historyChoice[role] === 'choice';
    const trimmedEmail = email.trim();
    const canSubmit = !submitting
        && !readingSeatPrice
        && context.canMutate
        && (effectiveDelivery === 'link' ? !linkUnavailable : trimmedEmail.length >= 3);

    const submit = React.useCallback(async () => {
        if (submitInFlightRef.current) return;
        submitInFlightRef.current = true;
        setSubmitting(true);
        setFailure(null);
        let outcome: Awaited<ReturnType<typeof createTeamInvitation>>;
        try {
            outcome = await createTeamInvitation({
                scope: context.scope,
                address: context.address,
                role,
                historyAccess: historyChoiceAvailable ? historyAccess : 'from_membership',
                recipientEmail: effectiveDelivery === 'email' ? trimmedEmail : null,
                approveSeat,
                purchaseShown,
                requestKey: requestKey.current,
                // An explicit UI approval keeps this exact call pending rather
                // than handing custody to anything durable, so the button stays
                // busy for as long as the person is being asked — and the link,
                // when it comes, comes back here.
                signal: bearerLifetime.current.signal,
            });
        } catch {
            submitInFlightRef.current = false;
            if (bearerLifetime.current.signal.aborted) return;
            setFailure({ kind: 'unknown', code: null, retryable: false });
            setSubmitting(false);
            return;
        }
        submitInFlightRef.current = false;
        setSubmitting(false);
        if (outcome.kind === 'succeeded') {
            setIssued(outcome.value);
            return;
        }
        // One failure vocabulary, shared with every other Team mutation. An
        // operation this Home does not have is an update fact about the Home,
        // never relabelled as a mail-delivery problem, and an answer that was
        // lost says so rather than claiming no invitation exists.
        setFailure(outcome.failure);
    }, [context, role, historyAccess, historyChoiceAvailable, effectiveDelivery, trimmedEmail, approveSeat, purchaseShown]);

    const reissueIssuedInvitation = React.useCallback(async () => {
        if (!issued || deliveryRetryInFlightRef.current) return;
        deliveryRetryInFlightRef.current = true;

        const retryIdentity = deliveryRetryIdentity.current?.invitationId === issued.invitation.id
            ? deliveryRetryIdentity.current
            : Object.freeze({ invitationId: issued.invitation.id, requestKey: randomUUID() });
        deliveryRetryIdentity.current = retryIdentity;

        setRetryingDelivery(true);
        setFailure(null);
        let outcome: Awaited<ReturnType<typeof reissueTeamInvitation>>;
        try {
            outcome = await reissueTeamInvitation({
                scope: context.scope,
                address: context.address,
                invitationId: retryIdentity.invitationId,
                // Null means preserve the exact stored recipient, including no
                // recipient for a transferable link. The Home revokes the
                // inaccessible bearer and creates its replacement atomically.
                recipientEmail: null,
                requestKey: retryIdentity.requestKey,
                // Live-only custody, exactly as creation: the replacement link
                // returns to this pending call and is never recoverable from
                // anywhere else.
                signal: bearerLifetime.current.signal,
            });
        } catch {
            deliveryRetryInFlightRef.current = false;
            if (bearerLifetime.current.signal.aborted) return;
            setFailure({ kind: 'unknown', code: null, retryable: false });
            setRetryingDelivery(false);
            return;
        }
        deliveryRetryInFlightRef.current = false;
        setRetryingDelivery(false);
        if (outcome.kind === 'succeeded') {
            deliveryRetryIdentity.current = null;
            setIssued({ invitation: outcome.value.replacement, joinUrl: outcome.value.joinUrl });
            return;
        }
        // One failure vocabulary, shared with every other Team mutation. An
        // operation this Home does not have is an update fact about the Home,
        // never relabelled as a mail-delivery problem, and an answer that was
        // lost says so rather than claiming no invitation exists.
        setFailure(outcome.failure);
    }, [context, issued]);

    const team = context.team.name;
    const deliveryResult = issued?.invitation.lastEmailDelivery ?? null;
    const emailBound = issued ? issued.invitation.recipientEmailMask !== null : false;
    const canRetryEmail = emailBound && deliveryResult?.status !== 'sent';
    const readyFacts = issued ? teamInvitationReadyFacts({
        sent: deliveryResult?.status === 'sent',
        recipientMask: issued.invitation.recipientEmailMask,
        expires: formatCalendarDate(issued.invitation.expiresAt, undefined),
    }) : '';
    const footer = !canManageInvitations ? null : issued ? (
        <TeamInvitationReadyFooter busy={retryingDelivery} onAnother={startAnother} onDone={done} />
    ) : (
        <TeamInvitationDraftFooter
            note={effectiveDelivery === 'email'
                ? t('teams.invitations.emailNotice')
                : !linkUnavailable
                ? t('teams.invitations.linkNotice', { role: teamRoleLabel(role) })
                : null}
            status={checkout.feedback?.message ?? (checkout.awaitingPayment ? t('planSurface.checkoutPendingTitle') : error)}
            onCancel={props.onDone}
            busy={submitting}
            secondary={checkout.awaitingPayment ? (
                <RoundButton testID="team-invite-check-again" display="secondary" title={t('planSurface.checkAgain')}
                    loading={checkout.busy} action={checkout.continueCheckout} />
            ) : canBuySeats ? (
                <RoundButton testID="team-invite-checkout" display="secondary" title={t('teams.seats.checkout')}
                    loading={checkout.busy} action={checkout.continueCheckout} />
            ) : null}
            signIn={signInRecovery ?? null}
            seatPrice={approveSeat ? seatPrice : null}
            submit={{ disabled: !canSubmit, onPress: () => void submit() }}
        />
    );
    const chrome = React.useMemo(() => !canManageInvitations ? null : teamInvitationSheetChrome(issued ? {
        step: 'ready',
        title: t('teams.invitations.readyTitle'),
        subtitle: readyFacts,
        ...(deliveryResult?.status === 'sent' ? { subtitleTestID: 'team-invite-delivery-sent' } : {}),
        footer,
    } : {
        step: 'draft',
        title: t('teams.invitations.inviteTitle', { team }),
        subtitle: t('teams.invitations.inviteLead'),
        footer,
    }), [canManageInvitations, deliveryResult?.status, footer, issued, readyFacts, team]);
    useModalCardChrome(props.setChrome, chrome);

    if (!canManageInvitations) {
        return (
            <SurfaceStateCard
                testID="team-invite-forbidden"
                kind="denied"
                size="line"
                title={t('teams.denied.title')}
            />
        );
    }

    const body = issued ? (
        <TeamInvitationReadyBody
            role={issued.invitation.role}
            joinUrl={issued.joinUrl}
            emailBound={emailBound}
            linkUnavailable={linkUnavailable}
            deliveryFailure={deliveryResult?.status !== 'sent' && (deliveryResult !== null || canRetryEmail) ? {
                description: error,
                retry: canRetryEmail ? {
                    busy: retryingDelivery,
                    disabled: !context.canMutate || retryingDelivery,
                    onPress: () => void reissueIssuedInvitation(),
                } : null,
            } : null}
            error={error}
            deliveryKnown={deliveryResult !== null}
            reissue={{
                busy: retryingDelivery,
                disabled: !context.canMutate || retryingDelivery,
                onPress: () => void reissueIssuedInvitation(),
            }}
        />
    ) : (
        <TeamInvitationDraftBody
            email={emailAvailable ? { kind: 'choice' }
                : emailDelivery === 'unavailable' ? {
                    kind: 'unavailable',
                    setUp: ownsHome ? {
                        label: t('teams.invitations.emailSetUpOwner'),
                        onPress: () => router.push(homeAdministrationEmailPath(context.scope.serverId)),
                    } : null,
                    ask: ownsHome ? null : askAdministratorsText(fixer.administratorNames ?? []),
                } : { kind: 'none' }}
            linkUnavailable={linkUnavailable}
            noPublicAddress={noPublicAddress ? {
                setUp: ownsHome ? {
                    label: t('homeGovernance.overviewPage.setUpReach'),
                    onPress: () => router.push(homeAdministrationReachPath(context.scope.serverId)),
                } : null,
                ask: ownsHome ? null : askAdministratorsText(fixer.administratorNames ?? []),
            } : null}
            delivery={delivery}
            onDelivery={setDelivery}
            address={email}
            onAddress={setEmail}
            role={role}
            onRole={setRole}
            seatPrice={seatPrice}
            history={historyChoiceAvailable ? { value: historyAccess, onChange: setHistoryAccess } : null}
        />
    );
    return body;
});
