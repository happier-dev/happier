import { describe, expect, it } from 'vitest';

import {
    selectExecutionRunSessionAdapter,
    type ExecutionRunSessionAdapterInput,
} from './retainedInteractionEligibility';
import type { AgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';

const sessionCapable: AgentSessionCapabilities = {
    open: ['create', 'resume'],
    delivery: ['newTurn', 'steer'],
    cancel: true,
    executionRunContext: { versions: [1] },
};

function input(overrides: Partial<ExecutionRunSessionAdapterInput> = {}): ExecutionRunSessionAdapterInput {
    return {
        scope: 'session_owned',
        hasParentSessionCustody: true,
        agentExposesSessionRuntime: true,
        sessionCapabilities: sessionCapable,
        ...overrides,
    };
}

describe('selectExecutionRunSessionAdapter', () => {
    const cases: readonly (readonly [string, ExecutionRunSessionAdapterInput, ReturnType<typeof selectExecutionRunSessionAdapter>])[] = [
        [
            'an attached Run with declared Session capabilities selects the retained interaction',
            input(),
            'retained_agent_session',
        ],
        [
            'a detached Run with declared Run context retains its conversation',
            input({ scope: 'detached', hasParentSessionCustody: false }),
            'retained_agent_session',
        ],
        [
            'a Session-owned Run without exact parent custody stays finite',
            input({ scope: 'session_owned', hasParentSessionCustody: false }),
            'finite_agent_session',
        ],
        [
            'a detached run never consumes accidentally supplied parent custody',
            input({ scope: 'detached', hasParentSessionCustody: true }),
            'retained_agent_session',
        ],
        [
            'an Agent without declared Run context cannot open a detached Run',
            input({ scope: 'detached', hasParentSessionCustody: false, sessionCapabilities: { ...sessionCapable, executionRunContext: undefined } }),
            'finite_agent_session',
        ],
        [
            'an Agent without declared Session capabilities cannot be retained',
            input({ sessionCapabilities: null }),
            'finite_agent_session',
        ],
        [
            'an Agent that cannot create a Session cannot be retained',
            input({ sessionCapabilities: { ...sessionCapable, open: ['fork'] } }),
            'finite_agent_session',
        ],
        [
            'an Agent that cannot take a new turn cannot be retained',
            input({ sessionCapabilities: { ...sessionCapable, delivery: ['followUp'] } }),
            'finite_agent_session',
        ],
        [
            'an Agent whose genuine owner is native execution runs keeps that adapter',
            input({ agentExposesSessionRuntime: false }),
            'native_execution_run',
        ],
        [
            'a detached run on an execution-primary Agent keeps the native adapter',
            input({ scope: 'detached', agentExposesSessionRuntime: false, hasParentSessionCustody: false }),
            'native_execution_run',
        ],
    ];

    for (const [name, value, expected] of cases) {
        it(name, () => {
            expect(selectExecutionRunSessionAdapter(value)).toBe(expected);
        });
    }

});
