import { describe, expect, it } from 'vitest';
import { readSessionMessageProvenance, SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildWorkflowSessionInputAdmissionV2 } from '@/session/services/sessionInputAdmissionIdentity';
import { stampTurnFacts } from './stampTurnFacts';

describe('stampTurnFacts', () => {
    it('follows the admitted cause rather than the manager tree or destination depth', () => {
        expect(stampTurnFacts({ sessionWorkDepth: 4 })).toEqual({ initiator: 'user', workDepth: 0 });
        expect(stampTurnFacts({ sessionWorkDepth: 4, provenance: { v: 1, kind: 'happierSession', sourceSessionId: 'sender', via: 'mcp', callerDepth: 2 } })).toEqual({ initiator: 'agent_session', workDepth: 3 });
        expect(stampTurnFacts({ sessionWorkDepth: 4, hostContextOnly: true })).toEqual({ initiator: 'host', workDepth: 4 });
        expect(stampTurnFacts({ sessionWorkDepth: 4, hostContextOnly: true, workflowInvocation: { runId: 'workflow', invocationRecordId: 'step' }, workflowWorkDepth: 2 })).toEqual({ initiator: 'workflow', workDepth: 2, workflowInvocation: { runId: 'workflow', invocationRecordId: 'step' } });
    });

    it('runs a message whose depth is missing at the depth of its Session, never as a user turn', () => {
        const { provenance } = buildWorkflowSessionInputAdmissionV2({ purpose: 'invocation', runId: 'workflow', invocationRecordId: 'step' });
        const stored = readSessionMessageProvenance({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: provenance }, 'stored') ?? undefined;
        expect(stored).toEqual(provenance);
        expect(stampTurnFacts({ sessionWorkDepth: 2, provenance: stored })).toEqual({ initiator: 'workflow', workDepth: 2,
            workflowInvocation: { runId: 'workflow', invocationRecordId: 'step' } });
        expect(stampTurnFacts({ sessionWorkDepth: 2, provenance: { v: 1, kind: 'happierSession', sourceSessionId: 'sender', via: 'mcp' } }))
            .toEqual({ initiator: 'agent_session', workDepth: 3 });
    });
});
