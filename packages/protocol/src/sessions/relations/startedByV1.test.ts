import { describe, expect, it } from 'vitest';

import { resolveWorkerReturnRecipient, type StartedByV1, type WorkerReturnStarterState } from './startedByV1.js';

const exactStarter = { kind: 'execution_run', runId: 'original', sessionId: 'producer-session', requestLocalId: 'request' } as const;
const failedAncestor = { kind: 'execution_run', runId: 'ancestor', sessionId: 'producer-session' } as const;
const survivingStarter = { kind: 'session', sessionId: 'surviving-session' } as const;

function starterId(starter: StartedByV1): string {
    return starter.kind === 'execution_run' ? starter.runId : starter.sessionId;
}

describe('resolving the existing route for a worker return', () => {
    it('looks up each ended starter once, then checks current disclosure for the surviving recipient', async () => {
        const lookedUp: string[] = [];
        const records = new Map<string, WorkerReturnStarterState | Readonly<{ kind: 'accepts_return' }>>([
            [exactStarter.runId, { kind: 'ended', startedBy: failedAncestor }],
            [failedAncestor.runId, { kind: 'ended', startedBy: survivingStarter }],
            [survivingStarter.sessionId, { kind: 'accepts_return' }],
        ]);
        const admissions: StartedByV1[] = [];
        const route = await resolveWorkerReturnRecipient({
            starter: exactStarter,
            readStarter: async starter => {
                lookedUp.push(starterId(starter));
                return records.get(starterId(starter)) ?? { kind: 'unavailable' };
            },
            authorizeReturn: async recipient => {
                admissions.push(recipient);
                return { ok: true };
            },
        });
        expect(route).toEqual({ kind: 'deliver', recipient: survivingStarter, meantFor: exactStarter });
        expect(lookedUp).toEqual(['original', 'ancestor', 'surviving-session']);
        expect(admissions).toEqual([survivingStarter]);
    });

    it('preserves the disclosure owner refusal and leaves the original outcome openable', async () => {
        const route = await resolveWorkerReturnRecipient({
            starter: exactStarter,
            readStarter: async starter => starter.kind === 'execution_run'
                ? { kind: 'ended', startedBy: survivingStarter }
                : { kind: 'accepts_return' },
            authorizeReturn: async () => ({ ok: false, reason: 'destination_audience_broader' as const }),
        });
        expect(route).toEqual({ kind: 'openable', reason: 'destination_audience_broader', meantFor: exactStarter });
    });

    it.each(['stopped', 'unavailable'] as const)('leaves a return at the producer if its starter is %s', async kind => {
        const route = await resolveWorkerReturnRecipient({
            starter: exactStarter,
            readStarter: async () => ({ kind }),
            authorizeReturn: async () => { throw new Error('there is no surviving recipient to authorize'); },
        });
        expect(route).toEqual({ kind: 'openable', reason: `starter_${kind}`, meantFor: exactStarter });
    });

    it('uses the admitted route for an exact starter that can take the return', async () => {
        const route = await resolveWorkerReturnRecipient({
            starter: exactStarter,
            readStarter: async () => ({ kind: 'accepts_return' }),
            authorizeReturn: async () => { throw new Error('the existing addressed route already owns admission'); },
        });
        expect(route).toEqual({ kind: 'deliver', recipient: exactStarter });
    });
});
