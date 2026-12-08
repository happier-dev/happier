import { describe, expect, it, vi } from 'vitest';

import { createClaudeStatuslineApplier } from './apply.js';
import type { ClaudeStatuslinePayload } from './payload.js';

function createHarness(identity?: Readonly<{
    providerSessionId?: string | null;
    transcriptPath?: string | null;
}>) {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    const onRuntimeTruth = vi.fn();
    const onEffectiveModel = vi.fn();
    const applier = createClaudeStatuslineApplier({
        logger,
        readIdentity: () => ({
            providerSessionId: identity?.providerSessionId ?? null,
            transcriptPath: identity?.transcriptPath ?? null,
        }),
        onRuntimeTruth,
        onEffectiveModel,
    });
    return { applier, logger, onRuntimeTruth, onEffectiveModel };
}

const basePayload: ClaudeStatuslinePayload = {
    session_id: 'claude-session-1',
    transcript_path: '/projects/demo/transcript.jsonl',
    model: { id: 'claude-fable-5', display_name: 'Fable 5' },
    context_window: { context_window_size: 1_000_000, used_percentage: 12 },
    version: '2.1.170',
};

describe('createClaudeStatuslineApplier', () => {
    it('keeps native selection authoritative over resolved assistant inference ids', async () => {
        const harness = createHarness();
        await harness.applier.applyModelEvidence({ modelId: 'resolved-startup', source: 'assistant' });
        expect(harness.onEffectiveModel).toHaveBeenLastCalledWith({ modelId: 'resolved-startup' });
        await harness.applier.apply(basePayload);
        await harness.applier.applyModelEvidence({ modelId: 'resolved-inference', source: 'assistant' });
        expect(harness.onEffectiveModel).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: basePayload.model!.id }));
        await harness.applier.applyModelEvidence({ modelId: 'control-selected', source: 'control' });
        expect(harness.onEffectiveModel).toHaveBeenLastCalledWith({ modelId: 'control-selected' });
        await harness.applier.apply({ ...basePayload, model: { id: 'native-new-selection' } });
        await harness.applier.applyModelEvidence({ modelId: 'resolved-new-inference', source: 'assistant' });
        expect(harness.onEffectiveModel).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: 'native-new-selection' }));
    });

    it('refines effort only for the model already observed by this applier', async () => {
        const harness = createHarness();
        await harness.applier.applyModelEvidence({ source: 'control', modelId: null, reasoningEffort: 'high' });
        expect(harness.onEffectiveModel).not.toHaveBeenCalled();
        await harness.applier.applyModelEvidence({ source: 'control', modelId: 'actual-model' });
        expect(harness.onRuntimeTruth).toHaveBeenLastCalledWith({ modelId: 'actual-model', effortLevel: null });
        await harness.applier.applyModelEvidence({ source: 'control', modelId: null, reasoningEffort: 'medium' });
        expect(harness.onEffectiveModel).toHaveBeenLastCalledWith({ modelId: 'actual-model', reasoningEffort: 'medium' });
        expect(harness.onRuntimeTruth).toHaveBeenLastCalledWith({ modelId: 'actual-model', effortLevel: 'medium' });
        await harness.applier.applyModelEvidence({ source: 'control', modelId: 'new-model' });
        expect(harness.onRuntimeTruth).toHaveBeenLastCalledWith({ modelId: 'new-model', effortLevel: null });
        await harness.applier.applyModelEvidence({ source: 'control', modelId: null, reasoningEffort: 'low' });
        expect(harness.onEffectiveModel).toHaveBeenLastCalledWith({ modelId: 'new-model', reasoningEffort: 'low' });
    });

    it('publishes effective model identity and the direct context window once', async () => {
        const harness = createHarness();

        await harness.applier.apply(basePayload);
        await harness.applier.apply(basePayload);

        expect(harness.onEffectiveModel).toHaveBeenCalledTimes(1);
        expect(harness.onEffectiveModel).toHaveBeenCalledWith({
            modelId: 'claude-fable-5',
            displayName: 'Fable 5',
            contextWindowTokens: 1_000_000,
        });
    });

    it('publishes new effective evidence when the model or window changes', async () => {
        const harness = createHarness();

        await harness.applier.apply(basePayload);
        await harness.applier.apply({
            ...basePayload,
            context_window: { context_window_size: 200_000 },
        });

        expect(harness.onEffectiveModel).toHaveBeenCalledTimes(2);
        expect(harness.onEffectiveModel).toHaveBeenLastCalledWith(expect.objectContaining({
            modelId: 'claude-fable-5',
            contextWindowTokens: 200_000,
        }));
    });

    it('ignores payloads from a foreign Claude session when identity is known', async () => {
        const harness = createHarness({
            providerSessionId: 'other-session',
            transcriptPath: '/other/transcript.jsonl',
        });

        await harness.applier.apply(basePayload);

        expect(harness.onEffectiveModel).not.toHaveBeenCalled();
        expect(harness.onRuntimeTruth).not.toHaveBeenCalled();
    });

    it('accepts payloads before session identity is adopted', async () => {
        const harness = createHarness();

        await harness.applier.apply(basePayload);

        expect(harness.onEffectiveModel).toHaveBeenCalledTimes(1);
    });

    it('matches on transcript path after provider identity rotates', async () => {
        const harness = createHarness({
            providerSessionId: 'pre-rotation-id',
            transcriptPath: '/projects/demo/transcript.jsonl',
        });

        await harness.applier.apply(basePayload);

        expect(harness.onEffectiveModel).toHaveBeenCalledTimes(1);
    });

    it('tolerates payloads without model facts', async () => {
        const harness = createHarness();

        await expect(harness.applier.apply({ version: '2.1.170' })).resolves.toBeUndefined();
        expect(harness.onEffectiveModel).not.toHaveBeenCalled();
    });

    it('feeds verified model and effort truth with a separate dedupe key', async () => {
        const harness = createHarness();

        await harness.applier.apply({ ...basePayload, effort: { level: 'high' } });
        await harness.applier.apply({ ...basePayload, effort: { level: 'high' } });
        await harness.applier.apply({ ...basePayload, effort: { level: 'medium' } });

        expect(harness.onRuntimeTruth).toHaveBeenCalledTimes(2);
        expect(harness.onRuntimeTruth).toHaveBeenLastCalledWith({
            modelId: 'claude-fable-5',
            effortLevel: 'medium',
        });
        expect(harness.onEffectiveModel).toHaveBeenLastCalledWith(expect.objectContaining({
            modelId: 'claude-fable-5', reasoningEffort: 'medium',
        }));
    });

    it('logs a change-only runtime canary line', async () => {
        const harness = createHarness();

        await harness.applier.apply(basePayload);
        await harness.applier.apply(basePayload);
        await harness.applier.apply({ ...basePayload, fast_mode: true });

        const canaryCalls = harness.logger.debug.mock.calls.filter(
            (call) => typeof call[0] === 'string' && call[0].includes('statusline runtime state'),
        );
        expect(canaryCalls).toHaveLength(2);
    });
    it('rejects a statusline payload that only matches the provider session id after trimming', async () => {
        // Claude minted the padded bytes; a payload carrying the trimmed form is a
        // DIFFERENT session and must not enrich this one.
        const harness = createHarness({ providerSessionId: '  provider\nses/AB+cd==  ' });

        await harness.applier.apply({
            ...basePayload,
            session_id: 'provider\nses/AB+cd==',
            transcript_path: '/projects/other/transcript.jsonl',
        });

        expect(harness.onEffectiveModel).not.toHaveBeenCalled();
    });

    it('accepts the statusline payload that carries the provider session id exactly', async () => {
        const harness = createHarness({ providerSessionId: '  provider\nses/AB+cd==  ' });

        await harness.applier.apply({
            ...basePayload,
            session_id: '  provider\nses/AB+cd==  ',
            transcript_path: '/projects/other/transcript.jsonl',
        });

        expect(harness.onEffectiveModel).toHaveBeenCalledTimes(1);
    });
});
