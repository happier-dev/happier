import * as React from 'react';

import { hapticsLight } from '@/components/ui/theme/haptics';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import type { WorkflowRunStateV1 } from '@happier-dev/protocol/workflows';

import { isObservedCompletionTransition } from './workflowRunDetailPresentation';

/** One completion moment per watched transition, after the Run's outcome settles. */
export function useWorkflowCompletionMoment(params: Readonly<{
    /** The authoritative parent state, or `null` before the Run has resolved. */
    state: WorkflowRunStateV1 | null;
    /** False when this instance is not the one the user is watching. */
    observing: boolean;
    /** What the state belongs to. A change re-baselines instead of transitioning. */
    identity?: string | null;
    outcome: 'pending' | 'quiet' | 'clean';
}>): boolean {
    const { identity = null, state, observing, outcome } = params;
    const reducedMotion = useReducedMotionPreference();
    const previousRef = React.useRef({ identity, state, observing });
    const waitingForOutcomeRef = React.useRef(false);
    const [emphasised, setEmphasised] = React.useState(false);

    React.useEffect(() => {
        const previous = previousRef.current;
        previousRef.current = { identity, state, observing };
        if (previous.identity !== identity || !previous.observing || !observing || state !== 'succeeded') {
            waitingForOutcomeRef.current = false;
            setEmphasised(false);
            return;
        }
        if (isObservedCompletionTransition({ previousState: previous.state, nextState: state })) {
            waitingForOutcomeRef.current = true;
        }
        if (reducedMotion) setEmphasised(false);
        if (!waitingForOutcomeRef.current || outcome === 'pending') return;
        waitingForOutcomeRef.current = false;
        if (outcome !== 'clean') return;

        void hapticsLight();
        setEmphasised(!reducedMotion);
    }, [identity, observing, outcome, reducedMotion, state]);

    return emphasised;
}
