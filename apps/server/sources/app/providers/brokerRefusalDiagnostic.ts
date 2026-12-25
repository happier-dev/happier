import { logger } from '@/utils/logging/log';

type BrokerOperation = 'open' | 'catalog' | 'request' | 'account_open' | 'account_admit' | 'action_open' | 'resource_test';

type BrokerAdmissionFailure = Readonly<{ ok: false; reasonCode: string; refusalReason?: string;
    revisionComparison?: Readonly<{ expectedRevision: number; observedRevision: number }> }>;

/** Emit the settled refusal outside replayable transactions. Callers supply only closed causes. */
export function reportBrokerAdmissionFailure<const T extends BrokerAdmissionFailure>(
    operation: BrokerOperation, result: T,
    // Each refusal keeps its own code; merged into one shape, they no longer match the answer's separate arms.
): T extends unknown ? Omit<T, 'refusalReason' | 'revisionComparison'> : never;
export function reportBrokerAdmissionFailure<const T extends BrokerAdmissionFailure>(
    operation: BrokerOperation, result: T,
): Omit<T, 'refusalReason' | 'revisionComparison'> {
    const { refusalReason, revisionComparison, ...response } = result;
    try {
        logger.warn({ module: 'provider-broker-admission', operation,
            reasonCode: result.reasonCode, refusalReason: refusalReason ?? result.reasonCode, ...revisionComparison });
    } catch {
        // A diagnostic sink failure cannot replace the admission decision.
    }
    return response;
}
