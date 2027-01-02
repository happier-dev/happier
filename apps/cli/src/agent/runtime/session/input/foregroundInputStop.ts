import { INPUT_STOPPED_BEFORE_READ, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';

import { INPUT_STOPPED_PREVIEW } from '@/agent/runtime/session/errors/sessionRuntimeIssuePreview';

export const foregroundInputStop = new DOMException('Foreground input stopped before dispatch', 'AbortError');

export const stoppedProviderInputRejection = {
    kind: 'rejected_before_effect',
    reason: PROVIDER_REJECTED_BEFORE_ACCEPTANCE,
    diagnostic: { code: INPUT_STOPPED_BEFORE_READ, severity: 'error', message: INPUT_STOPPED_PREVIEW },
    retryable: false,
    retireLocalCustodyAfterDurableBlock: true,
} as const;
