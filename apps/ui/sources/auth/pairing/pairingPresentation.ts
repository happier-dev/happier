import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
const LOCALE_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
});
import { PAIRING_CONTENT_RELINK_REQUIRED, type PairingProvisioningFailure } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { PresentUserApprovalRequiredError } from '@happier-dev/cli-common/homeEnrollment';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';

import type { ReversePairingHomeFailure } from './resolveReversePairingHome';

export type HomeEnrollmentPresentationPhase =
    | 'generating'
    | 'ready'
    | 'verifying'
    | 'adding'
    | 'retryable_error'
    | 'expired'
    | 'invalid_request'
    | 'pairing_disabled'
    | 'code_generation_failed'
    | 'update_required'
    | 'succeeded'
    | 'partial_commit'
    | 'cancelled'
    | 'no_target';

export type HomeEnrollmentPresentationModel = Readonly<{
    phase: HomeEnrollmentPresentationPhase;
    primaryTranslationKey:
        | 'approvals.decisionAuthorityError'
        | 'common.loading'
        | 'common.success'
        | 'connect.addPhoneQrInstructions'
        | 'connect.browserHomeUnreachable'
        | 'connect.homeAddedPreservedFocusBody'
        | 'connect.homeEnrollmentPartialCommitBody'
        | 'connect.homeEnrollmentRetryBody'
        | 'connect.legacyPairingUpdateRequiredBody'
        | 'connect.pairingAlreadyRequestedBody'
        | 'connect.pairingApproverRelinkRequiredBody'
        | 'connect.pairingInvalidTitle'
        | 'connect.pairingRejectedBody'
        | 'connect.pairingQrExpired'
        | 'connect.requesterCodeUnavailableBody'
        | 'connect.requesterDeviceAddedBody'
        | 'connect.requesterDeviceQrExpiredBody'
        | 'connect.requesterDeviceRequestInvalidBody'
        | 'connect.requesterDeviceRetryBody'
        | 'connect.requesterDeviceWrongHomeBody'
        | 'connect.requesterHomeAddressDiffersBody'
        | 'connect.requesterHomeRequired'
        | 'connect.requesterPairingRejectedBody'
        | 'connect.restoreWithSecretKeyInstead'
        | 'connect.scanComputerQrInstructions'
        | 'connect.scanComputerQrUnavailableBody'
        | 'connect.securingCredentials'
        | 'connect.showRequesterQrInstructions'
        | 'connect.unsupportedEnrollmentResponseBody'
        | 'connect.updateRequiredBody'
        | 'connect.wrongHomeBody'
        | 'errors.homeAddressMismatchTitle'
        | 'homeSetup.codeFailed'
        | 'settingsAccount.accountKeyReplacement.kept'
        | 'status.canceled'
        | 'terminal.invalidConnectionLinkDescription'
        | 'welcome.serverUnavailableTitle';
    contextualFacts: 'none' | 'target' | 'target_and_expiry' | 'target_and_requester';
    /**
     * The one way forward this state offers. `retry` returns the scanner to the same code;
     * an expired code instead needs a fresh one, scanned (`scan_new_code`) or pasted (`enter_new_link`).
     */
    recoveryAction: 'none' | 'automatic_retry' | 'retry' | 'retry_retained_home' | 'create_new_qr' | 'scan_new_code' | 'enter_new_link';
    liveRegion: 'none' | 'polite' | 'assertive';
    activity: boolean;
}>;

export type HomeEnrollmentScannerResult =
    | 'succeeded'
    | 'partial_commit'
    | 'retryable_error'
    /** The Home this device approves for did not answer: no transport, or its features could not be read. */
    | 'home_unreachable'
    | 'relays_missing'
    | 'expired'
    | 'invalid_request'
    | 'already_requested'
    | 'invalid_proposed_expiry'
    | 'pair_id_conflict'
    | PresentUserApprovalRequiredError['code']
    | 'rejected'
    /** The person kept the key this sign-in would have replaced. */
    | 'account_key_kept'
    | 'wrong_target'
    | 'malformed_response'
    | Exclude<PairingProvisioningFailure, 'expired'>
    | typeof PAIRING_CONTENT_RELINK_REQUIRED
    | 'legacy_pairing'
    | 'update_required';

type HomeEnrollmentPresentationSource =
    | Readonly<{
        kind: 'trusted_home_display';
        phase: 'generating' | 'ready' | 'adding' | 'retryable_error' | 'expired' | 'invalid_request' | 'update_required' | 'succeeded';
    }>
    | Readonly<{
        kind: 'requester_display';
        phase: 'generating' | 'ready' | 'adding' | 'cancelled' | 'retryable_error' | 'expired' | 'invalid' | 'no_target' | 'rejected' | 'account_key_kept' | 'pairing_disabled' | 'code_generation_failed' | 'update_required' | 'succeeded';
        partialCommit?: boolean;
        failure?: Exclude<PairingProvisioningFailure, 'expired'> | typeof PAIRING_CONTENT_RELINK_REQUIRED;
        canRetryRetainedHome?: boolean;
    }>
    | Readonly<{ kind: 'requester_display'; phase: 'target_failure'; reason: ReversePairingHomeFailure }>
    | Readonly<{
        kind: 'scanner';
        phase: 'idle' | 'requesting' | 'securing';
        direction?: 'trusted_home_displays' | 'requester_displays';
        /** How the current code arrived: from the camera, or as a pasted or opened link. */
        inviteOrigin?: 'scanned' | 'link';
        /** Whether the host can take a pasted link (the only way to replace a link without a camera). */
        linkEntryAvailable?: boolean;
        canRetryRetainedHome?: boolean;
        result?: HomeEnrollmentScannerResult;
    }>;

const UNUSABLE_REQUESTER_CODE: HomeEnrollmentPresentationModel = {
    phase: 'invalid_request',
    primaryTranslationKey: 'connect.requesterDeviceRequestInvalidBody',
    contextualFacts: 'target',
    recoveryAction: 'scan_new_code',
    liveRegion: 'assertive',
    activity: false,
};

const TERMINAL_SCANNER_PRESENTATIONS: Readonly<Record<HomeEnrollmentScannerResult, HomeEnrollmentPresentationModel>> = {
    succeeded: {
        phase: 'succeeded',
        primaryTranslationKey: 'connect.homeAddedPreservedFocusBody',
        contextualFacts: 'target',
        recoveryAction: 'none',
        liveRegion: 'polite',
        activity: false,
    },
    partial_commit: {
        phase: 'partial_commit',
        primaryTranslationKey: 'connect.homeEnrollmentPartialCommitBody',
        contextualFacts: 'target',
        recoveryAction: 'none',
        liveRegion: 'assertive',
        activity: false,
    },
    retryable_error: {
        phase: 'retryable_error',
        primaryTranslationKey: 'connect.homeEnrollmentRetryBody',
        contextualFacts: 'target',
        recoveryAction: 'retry',
        liveRegion: 'polite',
        activity: false,
    },
    home_unreachable: {
        phase: 'retryable_error',
        primaryTranslationKey: 'connect.homeEnrollmentRetryBody',
        contextualFacts: 'target',
        recoveryAction: 'retry',
        liveRegion: 'polite',
        activity: false,
    },
    relays_missing: {
        phase: 'invalid_request',
        primaryTranslationKey: 'connect.browserHomeUnreachable',
        contextualFacts: 'target',
        recoveryAction: 'none',
        liveRegion: 'assertive',
        activity: false,
    },
    expired: {
        phase: 'expired',
        primaryTranslationKey: 'connect.pairingQrExpired',
        contextualFacts: 'target',
        recoveryAction: 'scan_new_code',
        liveRegion: 'assertive',
        activity: false,
    },
    invalid_proposed_expiry: UNUSABLE_REQUESTER_CODE,
    pair_id_conflict: UNUSABLE_REQUESTER_CODE,
    invalid_request: {
        phase: 'invalid_request',
        primaryTranslationKey: 'terminal.invalidConnectionLinkDescription',
        contextualFacts: 'target',
        recoveryAction: 'retry',
        liveRegion: 'assertive',
        activity: false,
    },
    already_requested: {
        phase: 'invalid_request',
        primaryTranslationKey: 'connect.pairingAlreadyRequestedBody',
        contextualFacts: 'target',
        recoveryAction: 'scan_new_code',
        liveRegion: 'assertive',
        activity: false,
    },
    rejected: {
        phase: 'invalid_request',
        primaryTranslationKey: 'connect.pairingRejectedBody',
        contextualFacts: 'target',
        recoveryAction: 'retry',
        liveRegion: 'assertive',
        activity: false,
    },
    account_key_kept: {
        phase: 'invalid_request',
        primaryTranslationKey: 'settingsAccount.accountKeyReplacement.kept',
        contextualFacts: 'target',
        recoveryAction: 'scan_new_code',
        liveRegion: 'polite',
        activity: false,
    },
    present_user_required: {
        phase: 'invalid_request',
        primaryTranslationKey: 'approvals.decisionAuthorityError',
        contextualFacts: 'target',
        recoveryAction: 'none',
        liveRegion: 'assertive',
        activity: false,
    },
    [PAIRING_CONTENT_RELINK_REQUIRED]: {
        phase: 'invalid_request',
        primaryTranslationKey: 'connect.pairingApproverRelinkRequiredBody',
        contextualFacts: 'target',
        recoveryAction: 'scan_new_code',
        liveRegion: 'assertive',
        activity: false,
    },
    wrong_target: {
        phase: 'invalid_request',
        primaryTranslationKey: 'connect.wrongHomeBody',
        contextualFacts: 'target',
        recoveryAction: 'scan_new_code',
        liveRegion: 'assertive',
        activity: false,
    },
    unknown_pairing_envelope: {
        phase: 'invalid_request',
        primaryTranslationKey: 'connect.unsupportedEnrollmentResponseBody',
        contextualFacts: 'target',
        recoveryAction: 'scan_new_code',
        liveRegion: 'assertive',
        activity: false,
    },
    wrong_pairing_transcript: {
        phase: 'invalid_request',
        primaryTranslationKey: 'connect.pairingInvalidTitle',
        contextualFacts: 'target',
        recoveryAction: 'scan_new_code',
        liveRegion: 'assertive',
        activity: false,
    },
    malformed_response: {
        phase: 'invalid_request',
        primaryTranslationKey: 'connect.unsupportedEnrollmentResponseBody',
        contextualFacts: 'target',
        recoveryAction: 'retry',
        liveRegion: 'assertive',
        activity: false,
    },
    legacy_pairing: {
        phase: 'update_required',
        primaryTranslationKey: 'connect.legacyPairingUpdateRequiredBody',
        contextualFacts: 'none',
        recoveryAction: 'scan_new_code',
        liveRegion: 'assertive',
        activity: false,
    },
    update_required: {
        phase: 'update_required',
        primaryTranslationKey: 'connect.updateRequiredBody',
        contextualFacts: 'target',
        recoveryAction: 'none',
        liveRegion: 'assertive',
        activity: false,
    },
};

/**
 * On the reverse direction the scanner is the approving, already-enrolled
 * device, so joiner/restore guidance is false for it. Results not listed here
 * (update_required) are direction-neutral; the approver never publishes the
 * joiner-only results (partial_commit, rejected, ...).
 */
const APPROVER_SCANNER_TRANSLATION_KEYS: Readonly<Partial<Record<
    HomeEnrollmentScannerResult,
    HomeEnrollmentPresentationModel['primaryTranslationKey']
>>> = {
    succeeded: 'connect.requesterDeviceAddedBody',
    retryable_error: 'connect.requesterDeviceRetryBody',
    home_unreachable: 'connect.requesterDeviceRetryBody',
    wrong_target: 'connect.requesterDeviceWrongHomeBody',
    expired: 'connect.requesterDeviceQrExpiredBody',
    invalid_request: 'connect.requesterDeviceRequestInvalidBody',
    already_requested: 'connect.requesterDeviceRequestInvalidBody',
    [PAIRING_CONTENT_RELINK_REQUIRED]: 'connect.restoreWithSecretKeyInstead',
};

/**
 * The problem a requester-displayed approval ends in, and its one way on besides Go to Home. Expired, already added,
 * another Home and an unreachable Home have their own words; an approval that did not finish can be tried again; the
 * Home's typed refusals keep their cause (the presentation's sentence) and offer a new scan only for a code that
 * cannot be used.
 */
export type RequesterApprovalProblem = Readonly<{
    kind: 'expired' | 'already_added' | 'wrong_home' | 'unreachable' | 'unfinished' | 'refused';
    next: 'scan_again' | 'open_devices' | 'try_again' | null;
}>;

export function resolveRequesterApprovalProblem(result: HomeEnrollmentScannerResult): RequesterApprovalProblem | null {
    switch (result) {
        case 'succeeded': return null;
        case 'expired': return { kind: 'expired', next: 'scan_again' };
        case 'already_requested': return { kind: 'already_added', next: 'open_devices' };
        case 'wrong_target': return { kind: 'wrong_home', next: null };
        case 'home_unreachable': return { kind: 'unreachable', next: 'try_again' };
        case 'relays_missing': return { kind: 'unreachable', next: null };
        case 'retryable_error':
        case 'malformed_response':
            return { kind: 'unfinished', next: 'try_again' };
        case 'partial_commit':
            return { kind: 'unfinished', next: null };
        // A code this approval cannot use: the new device shows a new one.
        case 'invalid_request':
        case 'invalid_proposed_expiry':
        case 'pair_id_conflict':
        case 'unknown_pairing_envelope':
        case 'wrong_pairing_transcript':
            return { kind: 'refused', next: 'scan_again' };
        case 'rejected':
        case 'account_key_kept':
        case 'present_user_required':
        case PAIRING_CONTENT_RELINK_REQUIRED:
        case 'legacy_pairing':
        case 'update_required':
            return { kind: 'refused', next: null };
    }
}

/**
 * Replace an unusable code by the route it came in. A pasted link is replaced by pasting
 * a new link where the host takes one.
 */
function resolveScannerReplacement(
    source: Extract<HomeEnrollmentPresentationSource, { kind: 'scanner' }>,
): 'scan_new_code' | 'enter_new_link' {
    const openedAsLink = source.inviteOrigin === 'link';
    return openedAsLink && source.linkEntryAvailable === true ? 'enter_new_link' : 'scan_new_code';
}

/**
 * Pure semantic projection shared by the three QR surfaces. It deliberately
 * contains no transport, protocol, secret, or workflow state ownership.
 */
export function resolveHomeEnrollmentPresentation(
    source: HomeEnrollmentPresentationSource,
): HomeEnrollmentPresentationModel {
    if (source.kind === 'scanner') {
        if (source.result) {
            const presentation = TERMINAL_SCANNER_PRESENTATIONS[source.result];
            const roleCopy = source.direction === 'requester_displays'
                ? APPROVER_SCANNER_TRANSLATION_KEYS[source.result]
                : undefined;
            return {
                ...presentation,
                primaryTranslationKey: roleCopy ?? presentation.primaryTranslationKey,
                recoveryAction: source.result === 'partial_commit' && source.canRetryRetainedHome
                    ? 'retry_retained_home'
                    : presentation.recoveryAction === 'scan_new_code'
                        ? resolveScannerReplacement(source)
                        : presentation.recoveryAction,
            };
        }
        if (source.phase === 'idle') {
            return {
                phase: 'ready',
                primaryTranslationKey: 'connect.scanComputerQrInstructions',
                contextualFacts: 'none',
                recoveryAction: 'none',
                liveRegion: 'none',
                activity: false,
            };
        }
        return {
            phase: source.phase === 'requesting' ? 'verifying' : 'adding',
            primaryTranslationKey: source.phase === 'requesting' ? 'common.loading' : 'connect.securingCredentials',
            contextualFacts: 'target_and_expiry',
            recoveryAction: source.phase === 'requesting' ? 'automatic_retry' : 'none',
            liveRegion: 'polite',
            activity: true,
        };
    }

    if (source.kind === 'requester_display') {
        if (source.phase === 'target_failure') {
            if (source.reason === 'address_mismatch') {
                return {
                    phase: 'invalid_request', primaryTranslationKey: 'connect.requesterHomeAddressDiffersBody', contextualFacts: 'target',
                    recoveryAction: 'none', liveRegion: 'assertive', activity: false,
                };
            }
            return source.reason === 'identity_conflict'
                ? {
                    phase: 'invalid_request', primaryTranslationKey: 'errors.homeAddressMismatchTitle', contextualFacts: 'target',
                    recoveryAction: 'none', liveRegion: 'assertive', activity: false,
                }
                : {
                    phase: 'retryable_error', primaryTranslationKey: 'welcome.serverUnavailableTitle', contextualFacts: 'target',
                    recoveryAction: 'retry', liveRegion: 'polite', activity: false,
                };
        }
        if (source.phase === 'generating') {
            return {
                phase: 'generating', primaryTranslationKey: 'common.loading', contextualFacts: 'none',
                recoveryAction: 'none', liveRegion: 'polite', activity: true,
            };
        }
        if (source.phase === 'ready') {
            return {
                phase: 'ready', primaryTranslationKey: 'connect.showRequesterQrInstructions', contextualFacts: 'target_and_expiry',
                recoveryAction: 'none', liveRegion: 'polite', activity: false,
            };
        }
        if (source.phase === 'adding') {
            return {
                phase: 'adding', primaryTranslationKey: 'connect.securingCredentials', contextualFacts: 'target_and_expiry',
                recoveryAction: 'none', liveRegion: 'polite', activity: true,
            };
        }
        if (source.phase === 'retryable_error') {
            return source.partialCommit
                ? {
                    phase: 'partial_commit', primaryTranslationKey: 'connect.homeEnrollmentPartialCommitBody', contextualFacts: 'target',
                    recoveryAction: source.canRetryRetainedHome ? 'retry_retained_home' : 'none', liveRegion: 'assertive', activity: false,
                }
                : {
                    phase: 'retryable_error', primaryTranslationKey: 'connect.homeEnrollmentRetryBody', contextualFacts: 'target',
                    recoveryAction: 'retry', liveRegion: 'polite', activity: false,
                };
        }
        if (source.phase === 'expired') {
            return {
                phase: 'expired', primaryTranslationKey: 'connect.pairingQrExpired', contextualFacts: 'target',
                recoveryAction: 'create_new_qr', liveRegion: 'assertive', activity: false,
            };
        }
        if (source.phase === 'update_required') return TERMINAL_SCANNER_PRESENTATIONS.update_required;
        if (source.phase === 'rejected') {
            return {
                ...TERMINAL_SCANNER_PRESENTATIONS.rejected,
                primaryTranslationKey: 'connect.requesterPairingRejectedBody',
                recoveryAction: 'create_new_qr',
            };
        }
        if (source.phase === 'account_key_kept') {
            return { ...TERMINAL_SCANNER_PRESENTATIONS.account_key_kept, recoveryAction: 'create_new_qr' };
        }
        if (source.phase === 'cancelled') {
            return {
                phase: 'cancelled', primaryTranslationKey: 'status.canceled', contextualFacts: 'target',
                recoveryAction: 'create_new_qr', liveRegion: 'polite', activity: false,
            };
        }
        if (source.phase === 'no_target') {
            return {
                phase: 'no_target', primaryTranslationKey: 'connect.requesterHomeRequired', contextualFacts: 'none',
                recoveryAction: 'none', liveRegion: 'polite', activity: false,
            };
        }
        if (source.phase === 'invalid') {
            if (source.failure) {
                return { ...TERMINAL_SCANNER_PRESENTATIONS[source.failure], recoveryAction: 'create_new_qr' };
            }
            return {
                phase: 'invalid_request', primaryTranslationKey: 'connect.pairingInvalidTitle', contextualFacts: 'target',
                recoveryAction: 'create_new_qr', liveRegion: 'assertive', activity: false,
            };
        }
        if (source.phase === 'pairing_disabled' || source.phase === 'code_generation_failed') {
            return {
                phase: source.phase,
                primaryTranslationKey: source.phase === 'pairing_disabled'
                    ? 'connect.scanComputerQrUnavailableBody'
                    : 'connect.requesterCodeUnavailableBody',
                contextualFacts: 'target', recoveryAction: 'none', liveRegion: 'assertive', activity: false,
            };
        }
        return {
            phase: 'succeeded', primaryTranslationKey: 'connect.homeAddedPreservedFocusBody', contextualFacts: 'target',
            recoveryAction: 'none', liveRegion: 'polite', activity: false,
        };
    }

    if (source.phase === 'generating') {
        return {
            phase: 'generating', primaryTranslationKey: 'common.loading', contextualFacts: 'none',
            recoveryAction: 'none', liveRegion: 'polite', activity: true,
        };
    }
    if (source.phase === 'ready') {
        return {
            phase: 'ready', primaryTranslationKey: 'connect.addPhoneQrInstructions', contextualFacts: 'target_and_expiry',
            recoveryAction: 'none', liveRegion: 'polite', activity: false,
        };
    }
    if (source.phase === 'adding' || source.phase === 'retryable_error') {
        return {
            phase: source.phase,
            primaryTranslationKey: source.phase === 'retryable_error' ? 'connect.homeEnrollmentRetryBody' : 'connect.securingCredentials',
            contextualFacts: 'target_and_requester',
            recoveryAction: source.phase === 'adding' ? 'none' : 'automatic_retry',
            liveRegion: 'polite',
            activity: true,
        };
    }
    if (source.phase === 'expired') {
        return {
            phase: 'expired', primaryTranslationKey: 'connect.pairingQrExpired', contextualFacts: 'target_and_expiry',
            recoveryAction: 'create_new_qr', liveRegion: 'assertive', activity: false,
        };
    }
    if (source.phase === 'invalid_request') {
        return {
            phase: 'invalid_request', primaryTranslationKey: 'homeSetup.codeFailed', contextualFacts: 'none',
            recoveryAction: 'create_new_qr', liveRegion: 'assertive', activity: false,
        };
    }
    if (source.phase === 'update_required') {
        return {
            phase: 'update_required', primaryTranslationKey: 'connect.updateRequiredBody', contextualFacts: 'none',
            recoveryAction: 'none', liveRegion: 'assertive', activity: false,
        };
    }
    return {
        phase: 'succeeded', primaryTranslationKey: 'common.success', contextualFacts: 'target_and_requester',
        recoveryAction: 'none', liveRegion: 'polite', activity: false,
    };
}

export function formatHomeEnrollmentTargetLabel(descriptor: HomeConnectionDescriptorV1): string {
    try {
        return new URL(descriptor.canonicalServerUrl).host;
    } catch {
        return descriptor.canonicalServerUrl;
    }
}

export function formatEnrollmentExpiry(expiresAtMs: number): string {
    return formatWithCachedDateTimeFormatter(expiresAtMs, undefined, LOCALE_DATE_TIME_OPTIONS);
}

const LOCALE_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ hour: 'numeric', minute: '2-digit' });

/** When a code stops working, as the time of day ("Its code works until 15:31"). The time never breaks from its day period. */
export function formatEnrollmentExpiryTime(expiresAtMs: number): string {
    return formatWithCachedDateTimeFormatter(expiresAtMs, undefined, LOCALE_TIME_OPTIONS).replace(/ /g, '\u00A0');
}

/**
 * Time left on a live invite as `m:ss` ("New code in 4:32"). Rounds up, so the last second of a
 * working code reads 0:01 rather than 0:00; an expired invite reads 0:00.
 */
export function formatPairingCountdown(expiresAtMs: number, nowMs: number): string {
    const totalSeconds = Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
