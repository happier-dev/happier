import type { SurfaceStateKind } from '@/components/ui/surfaces/SurfaceStateCard';
import type { IconName } from '@/components/ui/icons/Icon';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import {
    readBlockedSessionContentAvailability,
    type BlockedSessionContentAvailability,
    type SessionContentAvailability,
} from '@/sync/domains/session/encryptedContentAvailability';
import { isSessionTeamAuthenticationRefusalCode, type SessionRouteHydrationState } from '@/sync/domains/session/sessionRouteHydrationState';
import { t } from '@/text';

import type { AccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';

import type { SessionAuthSurfaceState } from './sessionAuthSurfaceState';

/**
 * The one precedence decision for a Session detail surface that must not render its transcript.
 *
 * Account recovery, route authorization and encrypted-content delivery are separate facts, and each
 * one has a different truthful answer; resolving them here keeps the shell from reinterpreting a
 * raw crypto or route failure on its own. `not_found` deliberately produces no blocked state: an
 * ambiguous missing Session keeps the existing unavailable presentation.
 */
export type SessionBlockedSurfaceState =
    | Readonly<{ kind: 'account_recovery'; auth: SessionAuthSurfaceState }>
    | Readonly<{ kind: 'access_denied' }>
    /** The Team that shares this Session accepts another sign-in than the current one. */
    | Readonly<{ kind: 'team_sign_in_required'; signInTeamId: string | null }>
    /** The by-ID owner settled that this Session's stored details cannot be read; not a deletion. */
    | Readonly<{ kind: 'details_unreadable' }>
    | Readonly<{ kind: 'client_e2ee_required' }>
    | Readonly<{ kind: 'content_blocked'; availability: BlockedSessionContentAvailability }>;

export function resolveSessionBlockedSurfaceState(params: Readonly<{
    /** Already resolved by the one auth surface owner, so precedence has a single input. */
    authSurfaceState: SessionAuthSurfaceState | null;
    routeHydrationState?: SessionRouteHydrationState | null;
    sessionPresent: boolean;
    /** From `readSessionContentAvailability`; `null` is unsettled and never blocks. */
    contentAvailability?: SessionContentAvailability | null;
}>): SessionBlockedSurfaceState | null {
    const routeMissing = params.routeHydrationState?.kind === 'missing'
        ? params.routeHydrationState
        : null;

    // Account recovery outranks everything else: without usable credentials no other answer can be
    // trusted, and the route cause has already been narrowed to the authentication ones.
    if (params.authSurfaceState && (!params.sessionPresent || routeMissing)) {
        return { kind: 'account_recovery', auth: params.authSurfaceState };
    }

    // An explicit denial is authoritative even while a previously cached Session is still in the
    // store; the cached row must never keep content reachable after access was removed.
    if (routeMissing?.cause === 'forbidden') {
        return { kind: 'access_denied' };
    }

    if (routeMissing && isSessionTeamAuthenticationRefusalCode(routeMissing.cause)) {
        return { kind: 'team_sign_in_required', signInTeamId: routeMissing.signInTeamId ?? null };
    }

    if (routeMissing?.cause === 'metadata_unavailable') {
        return { kind: 'details_unreadable' };
    }

    if (routeMissing?.cause === 'client_e2ee_required') {
        return { kind: 'client_e2ee_required' };
    }

    const availability = readBlockedSessionContentAvailability(params.contentAvailability ?? null);
    if (params.sessionPresent && availability !== null) {
        return { kind: 'content_blocked', availability };
    }
    return null;
}

/** The states in which nothing this device still holds about the Session is the viewer's to see: only the refusal stays. */
export function isSessionWithheldFromViewer(
    kind: SessionBlockedSurfaceState['kind'] | null | undefined,
): kind is 'access_denied' | 'team_sign_in_required' {
    return kind === 'access_denied' || kind === 'team_sign_in_required';
}

export function resolveSessionLinkBlockedSurfaceState(hydration: SessionRouteHydrationState | undefined) {
    const state = resolveSessionBlockedSurfaceState({
        authSurfaceState: null, routeHydrationState: hydration, sessionPresent: false,
    });
    return state?.kind === 'team_sign_in_required' || state?.kind === 'client_e2ee_required' || state?.kind === 'details_unreadable'
        ? state : null;
}

/** What the person can actually do next; the shell owns how each intent is performed. */
export type SessionBlockedSurfaceActionIntent =
    | 'account_encryption_setup'
    | 'retry_session_hydration'
    | 'open_session_access';

export type SessionBlockedSurfaceAction = Readonly<{
    /** `link_device_again` is performed by the card itself. */
    intent: SessionBlockedSurfaceActionIntent | 'link_device_again';
    label: string;
}>;

export type SessionBlockedSurfacePresentation = Readonly<{
    testID: string;
    kind: SurfaceStateKind;
    iconName: IconName;
    title: string;
    reason: string;
    /** Raw state for QA/diagnostics only — never rendered or announced. */
    diagnosticCode: string;
    action: SessionBlockedSurfaceAction | null;
    secondaryAction: SessionBlockedSurfaceAction | null;
}>;

function resolveOpenAccessAction(collaborationAvailable: boolean): SessionBlockedSurfaceAction | null {
    return collaborationAvailable
        ? { intent: 'open_session_access', label: t('session.access.openAccessAction') }
        : null;
}

/** Account recovery and the Team's sign-in have their own cards. */
export type SessionBlockedStateWithCopy = Exclude<SessionBlockedSurfaceState, { kind: 'account_recovery' | 'team_sign_in_required' }>;

/**
 * Copy for a settled state. Every case names what happened, what still has to happen and who can
 * do it, so no case can leave the person on an activity indicator waiting for nothing.
 */
export function projectSessionBlockedSurfacePresentation(
    state: SessionBlockedStateWithCopy,
    options: Readonly<{
        collaborationAvailable: boolean;
        /** This device's own Account setup run, from the enrollment scheduler. */
        selfEnrollment?: AccountPqSelfEnrollment | null;
        /** This App was linked without the current Account key, so only linking it again opens current keys. */
        needsRelink?: boolean;
    }>,
): SessionBlockedSurfacePresentation {
    if (state.kind === 'access_denied') {
        return {
            testID: 'session-access-denied',
            kind: 'unavailable',
            iconName: 'user-minus',
            title: t('session.access.removedTitle'),
            reason: t('session.access.removedBody'),
            diagnosticCode: 'session_access_denied',
            action: null,
            secondaryAction: null,
        };
    }

    if (state.kind === 'details_unreadable') {
        return {
            testID: 'session-details-unreadable',
            kind: 'unavailable',
            // The neutral unavailable glyph: an unreadable plain Session is not an encryption state.
            iconName: resolvePluginUiIconName('unavailable'),
            title: t('session.access.detailsUnreadableTitle'),
            reason: t('session.access.detailsUnreadableBody'),
            diagnosticCode: 'session_metadata_unavailable',
            action: { intent: 'retry_session_hydration', label: t('session.access.retryAction') },
            secondaryAction: null,
        };
    }

    if (state.kind === 'client_e2ee_required') {
        return {
            testID: 'session-content-unavailable',
            kind: 'warning',
            iconName: 'lock',
            title: t('settingsAccount.requireE2ee'),
            reason: t('settingsAccount.requireE2eeDescription'),
            diagnosticCode: state.kind,
            action: null,
            secondaryAction: null,
        };
    }

    const openAccess = resolveOpenAccessAction(options.collaborationAvailable);
    const base = {
        testID: 'session-content-unavailable',
        diagnosticCode: state.availability,
    } as const;

    // Setup this device already finished leaves only key delivery, which is the pending state.
    const availability = state.availability === 'recipient_encryption_setup_required'
        && options.selfEnrollment?.status === 'enrolled' ? 'encrypted_access_pending' : state.availability;
    switch (availability) {
        case 'encrypted_access_pending':
            return {
                ...base,
                kind: 'unavailable',
                iconName: 'key',
                title: t('session.access.pending'),
                reason: t('session.access.pendingBody'),
                action: openAccess,
                secondaryAction: null,
            };
        case 'recipient_encryption_setup_required':
            if (options.selfEnrollment?.status === 'enrolling') {
                return {
                    ...base,
                    kind: 'unavailable',
                    iconName: 'key',
                    title: t('session.access.pending'),
                    reason: t('session.access.setupFinishingBody'),
                    action: null,
                    secondaryAction: null,
                };
            }
            return {
                ...base,
                kind: 'warning',
                iconName: 'key',
                title: t('session.access.setup'),
                reason: options.selfEnrollment?.status === 'failed'
                    ? t('settingsAccount.accountEncryptionSetupModuleLoadFailed')
                    : t('session.access.setupBody'),
                action: {
                    intent: 'account_encryption_setup',
                    label: t('session.access.setupAction'),
                },
                secondaryAction: null,
            };
        case 'encrypted_access_needs_repair':
            if (options.needsRelink) {
                return {
                    ...base,
                    kind: 'warning',
                    iconName: 'key',
                    title: t('session.access.repair'),
                    reason: t('session.access.repairRelinkBody'),
                    action: { intent: 'link_device_again', label: t('connect.signInShowQr') },
                    secondaryAction: null,
                };
            }
            return {
                ...base,
                kind: 'warning',
                iconName: 'key',
                title: t('session.access.repair'),
                reason: t('session.access.repairBody'),
                action: {
                    intent: 'retry_session_hydration',
                    label: t('session.access.retryAction'),
                },
                secondaryAction: openAccess,
            };
        case 'update_required':
            return {
                ...base,
                kind: 'warning',
                iconName: 'arrow-up',
                title: t('connect.updateRequiredTitle'),
                reason: t('session.access.contentUpdateRequiredBody'),
                action: null,
                secondaryAction: null,
            };
        case 'encrypted_content_unavailable':
            return {
                ...base,
                kind: 'unavailable',
                iconName: 'lock',
                title: t('session.access.unavailable'),
                reason: t('session.access.unavailableBody'),
                action: openAccess,
                secondaryAction: null,
            };
    }
}
