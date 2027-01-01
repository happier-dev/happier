import type { CapabilityInvokeFailure } from '@happier-dev/protocol/capabilities';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { t } from '@/text';

/** Reuse the existing recovery copy; keep an unfamiliar capability reason visible without classifying it. */
export function presentCapabilityInvokeFailure(failure: CapabilityInvokeFailure): string {
    if (failure.errorCode === 'agent_isolation_unavailable') return t('errors.agentIsolationUnavailable');
    if (failure.errorCode === 'member_not_prepared') return t('newSession.requesterFoldersSetupPending');
    return `${t(presentProviderError(failure.errorCode).descriptionKey)} (${failure.errorCode})`;
}
