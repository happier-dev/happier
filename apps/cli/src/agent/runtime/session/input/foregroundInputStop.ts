import { INPUT_STOPPED_BEFORE_READ, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';

import { INPUT_STOPPED_PREVIEW } from '@/agent/runtime/session/errors/sessionRuntimeIssuePreview';

export class ForegroundInputStop extends DOMException {
    constructor(
        readonly stopsClaimedInput: boolean,
        readonly publication?: Promise<void>,
    ) {
        super('The foreground input was stopped.', 'AbortError');
    }
}

export function stopsClaimedForegroundInput(signal?: AbortSignal): boolean {
    const stop = signal?.reason;
    return stop instanceof ForegroundInputStop && stop.stopsClaimedInput;
}

export const stoppedProviderInputRejection = {
    kind: 'rejected_before_effect',
    reason: PROVIDER_REJECTED_BEFORE_ACCEPTANCE,
    diagnostic: { code: INPUT_STOPPED_BEFORE_READ, severity: 'error', message: INPUT_STOPPED_PREVIEW },
    retryable: false,
    retireLocalCustodyAfterDurableBlock: true,
} as const;
