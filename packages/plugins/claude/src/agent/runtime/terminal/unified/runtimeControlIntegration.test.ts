import { describe, expect, it, vi } from 'vitest';

import {
  createClaudeUnifiedRuntimeConfigOutcomeEmitter,
  mapApplyOutcomeToUpdateOutcome,
  mapRuntimeConfigUpdateToDesired,
} from './runtimeControlIntegration.js';
import { aggregateApplyOutcome } from './tuiControls/outcome.js';

const CONTEXT = {
  launchPermissionMode: 'acceptEdits',
  effectiveModelId: 'claude-opus-4-7',
  supportsEffort: true,
} as const;

describe('mapRuntimeConfigUpdateToDesired', () => {
  it('carries the selected effort when disabling ultracode or changing models', () => {
    const selectedContext = { ...CONTEXT, selectedEffort: 'medium', selectedUltracode: true };
    expect(mapRuntimeConfigUpdateToDesired(
      { configOption: { id: 'ultracode', value: false } }, selectedContext,
    )).toEqual({ kind: 'desired', desired: { ultracode: false, reasoningEffort: 'medium' } });
    expect(mapRuntimeConfigUpdateToDesired(
      { modelId: 'claude-opus-5-5' }, selectedContext,
    )).toEqual({ kind: 'desired', desired: { model: 'claude-opus-5-5', reasoningEffort: 'medium', ultracode: true } });
    expect(mapRuntimeConfigUpdateToDesired(
      { modelId: 'claude-sonnet-4-6' }, selectedContext,
    )).toEqual({ kind: 'desired', desired: { model: 'claude-sonnet-4-6', reasoningEffort: 'medium' } });
  });

  it('restores selected ultracode after applying regular effort', () => {
    expect(mapRuntimeConfigUpdateToDesired(
      { configOption: { id: 'reasoning_effort', value: 'medium' } },
      { ...CONTEXT, selectedUltracode: true },
    )).toEqual({ kind: 'desired', desired: { reasoningEffort: 'medium', ultracode: true } });
  });

  it('maps modelId / effort / ultracode / plan-mode directives onto the desired config', () => {
    expect(mapRuntimeConfigUpdateToDesired({ modelId: 'claude-sonnet-4-6' }, CONTEXT)).toEqual({
      kind: 'desired',
      desired: { model: 'claude-sonnet-4-6' },
    });
    expect(mapRuntimeConfigUpdateToDesired({ configOption: { id: 'reasoning_effort', value: 'high' } }, CONTEXT)).toEqual({
      kind: 'desired',
      desired: { reasoningEffort: 'high' },
    });
    expect(mapRuntimeConfigUpdateToDesired({ configOption: { id: 'ultracode', value: true } }, CONTEXT)).toEqual({
      kind: 'desired',
      desired: { ultracode: true },
    });
    expect(mapRuntimeConfigUpdateToDesired({ permissionMode: 'acceptEdits' }, CONTEXT)).toEqual({
      kind: 'desired',
      desired: { permissionMode: 'acceptEdits' },
    });
    expect(mapRuntimeConfigUpdateToDesired({ modeId: 'plan' }, CONTEXT)).toEqual({
      kind: 'desired',
      desired: { agentModeId: 'plan' },
    });
  });

  it('cycles back to the launch permission mode when a non-plan mode id arrives (plan exit)', () => {
    expect(mapRuntimeConfigUpdateToDesired({ modeId: 'code' }, CONTEXT)).toEqual({
      kind: 'desired',
      desired: { agentModeId: null, permissionMode: 'acceptEdits' },
    });
    expect(mapRuntimeConfigUpdateToDesired({ modeId: 'code' }, { ...CONTEXT, launchPermissionMode: null })).toEqual({
      kind: 'desired',
      desired: { agentModeId: null, permissionMode: 'default' },
    });
  });

  it('rejects effort controls when the installed CLI or effective model cannot honor them', () => {
    expect(
      mapRuntimeConfigUpdateToDesired(
        { configOption: { id: 'ultracode', value: true } },
        { ...CONTEXT, effectiveModelId: 'claude-sonnet-4-6' },
      ),
    ).toEqual({ kind: 'not_controllable', reason: 'ultracode_unsupported_for_model' });
    expect(
      mapRuntimeConfigUpdateToDesired(
        { configOption: { id: 'reasoning_effort', value: 'xhigh' } },
        { ...CONTEXT, supportsEffort: false },
      ),
    ).toEqual({ kind: 'not_controllable', reason: 'effort_unsupported_by_installed_cli' });
  });

  it('preserves a supported native effort for live TUI control', () => {
    expect(mapRuntimeConfigUpdateToDesired(
      { configOption: { id: 'reasoning_effort', value: 'max' } },
      { ...CONTEXT, effectiveModelId: 'claude-sonnet-4-6' },
    )).toEqual({ kind: 'desired', desired: { reasoningEffort: 'max' } });
  });

  it('uses the exact Provider descriptor without native downgrade or Claude-id inference', () => {
    const providerModel = {
      id: 'claude-opus-4-8',
      name: 'Gateway Opus',
      capabilities: { reasoningControls: 'supported' as const },
      modelOptions: [{
        id: 'reasoning_effort',
        name: 'Reasoning',
        type: 'select' as const,
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
        ],
      }],
    };
    const providerContext = { ...CONTEXT, effectiveModelId: providerModel.id, providerModel };

    expect(mapRuntimeConfigUpdateToDesired(
      { configOption: { id: 'reasoning_effort', value: 'max' } },
      providerContext,
    )).toEqual({ kind: 'not_controllable', reason: 'effort_unsupported_for_model' });
    expect(mapRuntimeConfigUpdateToDesired(
      { configOption: { id: 'ultracode', value: true } },
      providerContext,
    )).toEqual({ kind: 'not_controllable', reason: 'ultracode_unsupported_for_model' });

    expect(mapRuntimeConfigUpdateToDesired(
      {
        modelId: providerModel.id,
        providerBinding: {
          connectionId: 'provider-connection-1',
          model: providerModel,
          materialization: { v: 1, kind: 'spawnEnv' },
        },
      },
      providerContext,
    )).toEqual({
      kind: 'desired',
      desired: { model: providerModel.id },
    });
  });

  it('does not consume the retired plural configOptions alias', () => {
    expect(mapRuntimeConfigUpdateToDesired({ configOptions: { reasoning_effort: 'high' } }, CONTEXT)).toEqual({
      kind: 'not_controllable',
      reason: 'unknown_directive:configOptions',
    });
  });

  it('fails the whole update over to the legacy path for non-controllable directives', () => {
    expect(mapRuntimeConfigUpdateToDesired({ modelId: 'default' }, CONTEXT).kind).toBe('not_controllable');
    expect(mapRuntimeConfigUpdateToDesired({ modelId: 'default' }, {
      ...CONTEXT, providerModel: { id: 'default', name: 'Opaque Provider default' },
    }).kind).toBe('not_controllable');
    expect(mapRuntimeConfigUpdateToDesired({ fallbackModel: 'claude-haiku-4-5' }, CONTEXT).kind).toBe('not_controllable');
    expect(mapRuntimeConfigUpdateToDesired({ configOption: { id: 'mystery', value: 1 } }, CONTEXT).kind).toBe('not_controllable');
    expect(mapRuntimeConfigUpdateToDesired({ somethingNew: true }, CONTEXT).kind).toBe('not_controllable');
    // A model change alongside an unknown directive must not be partially honored.
    expect(mapRuntimeConfigUpdateToDesired({ modelId: 'sonnet', somethingNew: true }, CONTEXT).kind).toBe('not_controllable');
    expect(mapRuntimeConfigUpdateToDesired({}, CONTEXT).kind).toBe('not_controllable');
  });
});

describe('mapApplyOutcomeToUpdateOutcome', () => {
  it('projects aggregate status/timing and the first change reason', () => {
    const outcome = aggregateApplyOutcome([
      { key: 'model', status: 'applied', timing: 'before_next_prompt' },
    ]);
    expect(mapApplyOutcomeToUpdateOutcome(outcome)).toEqual({ status: 'applied', timing: 'before_next_prompt' });

    const deferred = aggregateApplyOutcome([
      { key: 'reasoningEffort', status: 'applied', timing: 'next_idle', reason: 'generating' },
    ]);
    expect(mapApplyOutcomeToUpdateOutcome(deferred)).toEqual({ status: 'applied', timing: 'next_idle', reason: 'generating' });

    const failed = aggregateApplyOutcome([
      { key: 'model', status: 'failed', reason: 'not_delivered' },
    ]);
    expect(mapApplyOutcomeToUpdateOutcome(failed)).toMatchObject({ status: 'failed', reason: 'not_delivered' });
  });
});

describe('createClaudeUnifiedRuntimeConfigOutcomeEmitter', () => {
  it('groups changes per public status and emits one accurate event per group', async () => {
    const sendSessionEvent = vi.fn(async () => ({ status: 'custodied' as const }));
    const emitter = createClaudeUnifiedRuntimeConfigOutcomeEmitter({ sendSessionEvent });

    await emitter.emit(aggregateApplyOutcome([
      { key: 'model', status: 'applied', timing: 'before_next_prompt', requested: 'sonnet', effective: 'Sonnet 4.6' },
      { key: 'reasoningEffort', status: 'applied', timing: 'before_next_prompt', requested: 'high', effective: 'high' },
      { key: 'maxThinkingTokens', status: 'unsupported', requested: 4096, reason: 'no_tui_control' },
    ]));

    expect(sendSessionEvent).toHaveBeenCalledTimes(2);
    expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'runtime-config-outcome',
      agentId: 'claude',
      runtime: 'claude-unified-terminal',
      status: 'applied',
      timing: 'before_next_prompt',
      changes: [
        expect.objectContaining({ key: 'model', requested: 'sonnet', effective: 'Sonnet 4.6' }),
        expect.objectContaining({ key: 'reasoningEffort', requested: 'high' }),
      ],
    }));
    expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
      status: 'unsupported',
      reason: 'no_tui_control',
      changes: [expect.objectContaining({ key: 'maxThinkingTokens' })],
    }));
  });

  it('emits the sessionMode change key directly (frozen contract includes it)', async () => {
    const sendSessionEvent = vi.fn(async () => ({ status: 'custodied' as const }));
    const emitter = createClaudeUnifiedRuntimeConfigOutcomeEmitter({ sendSessionEvent });

    await emitter.emit(aggregateApplyOutcome([
      { key: 'sessionMode', status: 'applied', timing: 'current_window', requested: 'plan', effective: 'plan' },
    ]));

    expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
      status: 'applied',
      changes: [expect.objectContaining({ key: 'sessionMode', effective: 'plan' })],
    }));
  });

  it('dedups unchanged (status,timing,reason) signatures and re-emits only on transitions', async () => {
    const sendSessionEvent = vi.fn(async () => ({ status: 'custodied' as const }));
    const emitter = createClaudeUnifiedRuntimeConfigOutcomeEmitter({ sendSessionEvent });
    const blocked = aggregateApplyOutcome([
      { key: 'reasoningEffort', status: 'applied', timing: 'queued_until_safe_window', requested: 'high', reason: 'unsafe_overlay' },
    ]);

    await emitter.emit(blocked);
    await emitter.emit(blocked);
    await emitter.emit(blocked);
    expect(sendSessionEvent).toHaveBeenCalledTimes(1);

    await emitter.emit(aggregateApplyOutcome([
      { key: 'reasoningEffort', status: 'applied', timing: 'before_next_prompt', requested: 'high', effective: 'high' },
    ]));
    expect(sendSessionEvent).toHaveBeenCalledTimes(2);
  });

  it('emits a model switch back and suppresses a subsequent duplicate', async () => {
    const published: unknown[] = [];
    const emitter = createClaudeUnifiedRuntimeConfigOutcomeEmitter({
      sendSessionEvent: async event => {
        published.push(event.changes[0]?.requested);
        return { status: 'custodied' };
      },
    });

    for (const model of ['sonnet', 'haiku', 'sonnet', 'sonnet']) {
      await emitter.emit(aggregateApplyOutcome([
        { key: 'model', status: 'applied', timing: 'current_window', requested: model, effective: model },
      ]));
    }

    expect(published).toEqual(['sonnet', 'haiku', 'sonnet']);
  });

  it('does not commit transition dedupe until durable transcript custody is accepted', async () => {
    const sendSessionEvent = vi
      .fn()
      .mockRejectedValueOnce(new Error('durable custody unavailable'))
      .mockResolvedValueOnce({ status: 'custodied' as const });
    const emitter = createClaudeUnifiedRuntimeConfigOutcomeEmitter({ sendSessionEvent });
    const outcome = aggregateApplyOutcome([
      { key: 'model', status: 'applied', timing: 'current_window', requested: 'sonnet', effective: 'sonnet' },
    ]);

    await expect(emitter.emit(outcome)).rejects.toThrow('durable custody unavailable');
    await expect(emitter.emit(outcome)).resolves.toBeUndefined();

    expect(sendSessionEvent).toHaveBeenCalledTimes(2);
  });
});
