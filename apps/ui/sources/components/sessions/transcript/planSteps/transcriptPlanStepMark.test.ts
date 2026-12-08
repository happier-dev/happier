import { describe, expect, it } from 'vitest';

import { resolveTranscriptPlanStepMark } from './transcriptPlanSteps';

describe('plan step mark', () => {
    const base = { status: 'active' as const, turnRunning: true, awaitsApproval: false, failed: false };
    it('spins while the turn works on the step, and is quiet when the step is done', () => {
        expect(resolveTranscriptPlanStepMark(base)).toBe('running');
        expect(resolveTranscriptPlanStepMark({ ...base, status: 'complete' })).toBe('done');
    });
    it('needs the person when a call waits for approval or the turn ended with the step open', () => {
        expect(resolveTranscriptPlanStepMark({ ...base, awaitsApproval: true })).toBe('needsYou');
        expect(resolveTranscriptPlanStepMark({ ...base, turnRunning: false })).toBe('needsYou');
    });
    it('shows a finished step with a failed call as failed, and keeps the spinner while work continues', () => {
        expect(resolveTranscriptPlanStepMark({ ...base, status: 'complete', failed: true })).toBe('failed');
        expect(resolveTranscriptPlanStepMark({ ...base, failed: true })).toBe('running');
    });
});
