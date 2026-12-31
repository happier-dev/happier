import { Modal } from '@/modal';
import { readSafeFailureDetails, type ActionFailureContext } from './actionFailureDetails';
import { t, type TranslationKeyNoParams } from '@/text';
import { type ActionFailureCauseV1, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { presentDemoUnavailableNotice } from '@/components/ui/surfaces/demoUnavailablePresentation';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { getSessionInputFailureLabelKey } from '@/components/sessions/pending/sessionInputFailureLabel';
import { describeUploadFailure } from '@/components/transfers/describeUploadFailure';
import type { SessionInputAdmissionRejectionCodeV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';

export { readRejectedInputFields, readSafeFailureDetails, type ActionFailureContext } from './actionFailureDetails';

/** The names Technical details give the references they reveal; a key without one is shown as itself. */
export const ACTION_FAILURE_DETAIL_LABELS = {
    code: 'common.error',
    phase: 'approvals.failureTechnicalLabels.phase',
    causePhase: 'approvals.failureTechnicalLabels.causePhase',
    causeCode: 'approvals.failureTechnicalLabels.causeCode',
    errorClass: 'approvals.failureTechnicalLabels.errorClass',
    nativeErrorCode: 'approvals.failureTechnicalLabels.nativeErrorCode',
    nativeErrorReason: 'approvals.failureTechnicalLabels.nativeErrorReason',
    effectAttempted: 'approvals.failureTechnicalLabels.effectAttempted',
    httpStatus: 'approvals.failureTechnicalLabels.httpStatus',
    requestId: 'approvals.failureTechnicalLabels.requestId',
    reason: 'approvals.failureTechnicalLabels.reason',
    step: 'approvals.failureTechnicalLabels.step',
    signal: 'approvals.failureTechnicalLabels.signal',
    requiredFact: 'approvals.failureTechnicalLabels.requiredFact',
    remedy: 'approvals.failureTechnicalLabels.remedy',
    targetHome: 'common.home',
} as const satisfies Record<string, TranslationKeyNoParams>;

/** Technical details as one labelled line per reference ("Error: outcome_unknown"), never a JSON dump. */
type ActionFailureDetails = Readonly<{ code: string; context?: ActionFailureContext; failureCause?: ActionFailureCauseV1 }>;

export function formatActionFailureDetails(failure: ActionFailureDetails): string {
    const cause = failure.failureCause;
    const causeContext: Record<string, string | number | boolean | null> = {};
    // Preserve the closed cause's scalar facts; nested payloads are never coerced to prose.
    if (cause) {
        for (const [key, value] of Object.entries(cause)) {
            if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
                causeContext[key === 'errorCode' ? 'causeCode' : key] = value;
            }
        }
        Object.assign(causeContext, readSafeFailureDetails('diagnostic' in cause ? { diagnostic: cause.diagnostic } : undefined));
    }
    const labels: Readonly<Record<string, TranslationKeyNoParams>> = ACTION_FAILURE_DETAIL_LABELS;
    return Object.entries({ code: failure.code, ...failure.context,
        ...causeContext,
    })
        .filter(([, value]) => value !== null && value !== undefined && value !== '')
        .map(([key, value]) => `${labels[key] ? t(labels[key]) : key}: ${String(value)}`)
        .join('\n');
}

/** The deliberate reveal shared by inline recovery and failure alerts. */
export function showActionFailureDetails(failure: ActionFailureDetails, alert = Modal.alert.bind(Modal)): void {
    alert(t('approvals.technicalDetails'), formatActionFailureDetails(failure));
}

type ActionFailureAlert = Readonly<{
    title?: string;
    /** `null` when the code alone says it: the alert keeps only the title and Technical details. */
    reason: string | null;
    /** Operation-specific wording for a lost acknowledgement. */
    outcomeUnknownReason?: string;
    code: string | null;
    requestId?: string | null;
    /** A refused start: an Embed's visitor reads who can help, for a refusal only the site's settings can lift. */
    startsSession?: true;
    context?: ActionFailureContext;
    failureCause?: ActionFailureCauseV1;
    recovery?: Readonly<{ label: string; onPress: () => void }>;
}>;

/** The refusals about a visitor's own message, choice or access. Their words are the app's own and name nobody. */
const VISITOR_INPUT_REFUSALS = ['session_input_invalid', 'model_not_granted', 'permission_mode_not_granted', 'attachment_unavailable',
    'session_input_archived', 'session_input_unauthorized', 'session_access_forbidden'] as const satisfies readonly SessionInputAdmissionRejectionCodeV1[];

/** What an Embed's visitor may read about a refusal that is theirs, by its closed code alone; null for the owner's. */
export function describeVisitorRefusal(code: unknown): string | null {
    if (code === 'attachment_too_large') return describeUploadFailure('tooLarge', '');
    if (code === 'credential_scope_denied' || code === 'permission_denied') return t('errors.permissionDenied');
    const key = VISITOR_INPUT_REFUSALS.some(own => own === code) ? getSessionInputFailureLabelKey({ code }) : null;
    return key && t(key);
}

/**
 * What failed, as its reader may see it. An Embed's visitor gets the words for a refusal of their own, else one
 * neutral sentence, and the codes: a reason, its title and its repair can name the owner's computer, provider, folder or account.
 */
export function readableActionFailure(failure: ActionFailureAlert): ActionFailureAlert {
    if (!isEmbedWindowContext()) return failure;
    const refusal = failure.startsSession && failure.code === 'credential_scope_denied'
        ? t('session.embedded.startRefused') : describeVisitorRefusal(failure.code);
    return { reason: refusal ?? t('common.requestFailed'), code: failure.code, requestId: failure.requestId,
        context: failure.context, failureCause: failure.failureCause };
}

/** One Action over several rows: one message names the rows it could not change, under the reason they share. */
export function alertActionFailures(failures: readonly (ActionFailureAlert & Readonly<{ title: string; code: string }>)[]): void {
    const [first, ...others] = failures;
    if (!first) return;
    if (others.length === 0 || first.code === DEMO_UNAVAILABLE) return alertActionFailure(first);
    const titlesByReason = new Map<string, string[]>();
    for (const { title, reason, outcomeUnknownReason, code } of failures) {
        const said = isActionOutcomeUnknownErrorCodeV1(code) ? outcomeUnknownReason ?? t('toolView.pending.unknownDescription') : reason ?? t('common.requestFailed');
        titlesByReason.set(said, [...titlesByReason.get(said) ?? [], title]);
    }
    const details = failures.map(failure => `${failure.title}\n${formatActionFailureDetails({ ...failure, context: {
        ...failure.context, ...(failure.requestId ? { requestId: failure.requestId } : {}),
    } })}`).join('\n\n');
    Modal.alert(
        t('session.transcriptNavigation.failedCount', { count: failures.length }),
        [...titlesByReason].map(([reason, titles]) => [reason, ...titles].join('\n')).join('\n\n'),
        [
            { text: t('approvals.technicalDetails'), quiet: true, onPress: () => Modal.alert(t('approvals.technicalDetails'), details) },
            { text: t('common.ok'), style: 'cancel' },
        ],
    );
}

/** Deliberate disclosure of a typed Action failure, never its private transport details. */
export function alertActionFailure(input: ActionFailureAlert, alert = Modal.alert.bind(Modal)): void {
    const failure = readableActionFailure(input);
    const code = failure.code;
    if (!code) {
        const title = failure.title ?? t('common.error');
        const recovery = failure.recovery;
        if (!recovery) alert(title, failure.reason ?? undefined);
        else alert(title, failure.reason ?? undefined, [
            { text: recovery.label, onPress: recovery.onPress },
            { text: t('common.ok'), style: 'cancel' },
        ]);
        return;
    }
    // The demo's definite refusal is not an error: a calm notice says so and offers Get Happier.
    if (code === DEMO_UNAVAILABLE) {
        presentDemoUnavailableNotice();
        return;
    }
    const uncertain = isActionOutcomeUnknownErrorCodeV1(code);
    alert(
        failure.title ?? t(uncertain ? 'toolView.pending.unknownTitle' : 'common.error'),
        uncertain ? failure.outcomeUnknownReason ?? t('toolView.pending.unknownDescription') : failure.reason ?? undefined,
        [
            ...(failure.recovery ? [{ text: failure.recovery.label, onPress: failure.recovery.onPress }] : []),
            { text: t('approvals.technicalDetails'), quiet: true, onPress: () => showActionFailureDetails({ code, failureCause: failure.failureCause, context: {
                ...failure.context,
                ...(failure.requestId ? { requestId: failure.requestId } : {}),
            } }, alert) },
            { text: t('common.ok'), style: 'cancel' },
        ],
    );
}
