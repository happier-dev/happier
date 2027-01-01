import * as React from 'react';
import { HappyError } from '@/utils/errors/errors';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

type PlanStartDelivery = 'native_answer' | 'queued_native_answer' | 'queued_input' | 'delivered_input';
/** `not_released`: the plan's Tasks weren't saved, so nothing was sent. The Tasks part says why. */
export type PlanSubmission = PlanStartDelivery | 'revision_requested' | 'changed_offer' | 'declined_offer' | 'not_released' | 'overtaken';
export type PlanStartState =
    | { status: 'waiting' }
    | { status: 'sending' }
    | { status: 'started'; via: 'native_answer' }
    | { status: 'queued'; via: 'queued_native_answer' | 'queued_input' }
    | { status: 'delivered'; via: 'delivered_input' }
    | { status: 'observed_turn'; turnId: string }
    | { status: 'changed_offer' | 'declined_offer' }
    | { status: 'overtaken' }
    | { status: 'not_sent'; error: unknown }
    | { status: 'unconfirmed'; error: unknown };

/** A card runs its save and submission here. Only the source can admit or replay Start. */
export function usePlanStart(offerKey: string | undefined, observedTurnId?: string) {
    const [attempt, setAttempt] = React.useState<{ key: string | undefined; state: PlanStartState }>();
    const inFlight = React.useRef<{ key: string | undefined; result: Promise<boolean> } | null>(null);
    const start = React.useCallback((deliver: () => Promise<PlanSubmission>) => {
        if (inFlight.current?.key === offerKey && inFlight.current) return inFlight.current.result;
        setAttempt({ key: offerKey, state: { status: 'sending' } });
        const result = Promise.resolve().then(deliver).then(via => {
            if (inFlight.current?.result === result) {
                const state: PlanStartState = via === 'revision_requested' || via === 'not_released' ? { status: 'waiting' }
                    : via === 'native_answer' ? { status: 'started', via }
                    : via === 'delivered_input' ? { status: 'delivered', via }
                    : via === 'changed_offer' || via === 'declined_offer' ? { status: via }
                    : via === 'overtaken' ? { status: 'overtaken' }
                    : { status: 'queued', via };
                setAttempt({ key: offerKey, state });
            }
            return via !== 'overtaken' && via !== 'not_released';
        }, error => {
            const state: PlanStartState = isActionOutcomeUnknownErrorCodeV1(readActionErrorCodeV1(error))
                && !(error instanceof HappyError && error.effectAttempted === false)
                ? { status: 'unconfirmed', error }
                : { status: 'not_sent', error };
            if (inFlight.current?.result === result) setAttempt({ key: offerKey, state });
            throw error;
        }).finally(() => {
            if (inFlight.current?.result === result) inFlight.current = null;
        });
        inFlight.current = { key: offerKey, result };
        return result;
    }, [offerKey]);
    const state: PlanStartState = observedTurnId ? { status: 'observed_turn', turnId: observedTurnId }
        : attempt && attempt.key === offerKey ? attempt.state : { status: 'waiting' };
    return { start, state };
}
