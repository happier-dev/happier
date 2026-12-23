import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit';

// The walkthrough form's Narrator choices come from the Machine its review runs on: the form's
// Session, or for a detached walkthrough the Machine its launch context names.
describe('walkthrough Narrator choices', () => {
    const resolveNarrator = (draftInput: Record<string, unknown>, context: Record<string, unknown> = {}) => {
        const reviewEnginesList = vi.fn(async () => ({ items: [{ value: 'codex', label: 'Codex' }] }));
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ reviewEnginesList }));
        const result = executor.execute('action.options.resolve', {
            actionId: 'review.walkthrough', fieldPath: 'narrator.engineId',
            draftInput: { runId: 'review-run', comparisonId: 'comparison-1', ...draftInput },
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, ...context });
        return { result, reviewEnginesList };
    };

    it('asks for the Session when the form has none, instead of a Machine the form cannot choose', async () => {
        const { result, reviewEnginesList } = resolveNarrator({ sessionId: null });
        await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'session_not_selected' });
        expect(reviewEnginesList).not.toHaveBeenCalled();
    });

    it('reads the engines of the chosen Session', async () => {
        const { result, reviewEnginesList } = resolveNarrator({ sessionId: 'session-1' });
        await expect(result).resolves.toMatchObject({ ok: true });
        expect(reviewEnginesList).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1' }));
    });

    it('keeps a detached walkthrough on the Machine its launch context names', async () => {
        const { result, reviewEnginesList } = resolveNarrator(
            { target: { kind: 'detached' } }, { executionRunTargetMachineId: 'machine-1' });
        const value = await result;
        expect(value.ok ? 'ok' : value.errorCode).toBe('ok');
        expect(reviewEnginesList).toHaveBeenCalledWith(expect.objectContaining({ sessionId: null, machineId: 'machine-1' }));
    });
});
