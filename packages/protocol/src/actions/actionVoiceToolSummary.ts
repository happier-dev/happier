import type { ActionSpec } from './actionSpecs.js';

export function getVoiceActionToolName(spec: Pick<ActionSpec, 'bindings' | 'prompting'>): string | undefined {
  const { bindings, prompting } = spec;
  return bindings?.voiceClientToolName
    ?? (bindings?.voiceActionById && prompting?.voiceToolSchema === 'inline' ? bindings.mcpToolName : undefined);
}

function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function describeActionForVoiceTool(spec: Pick<ActionSpec, 'title' | 'description' | 'inputHints' | 'surfaceBindings'>): string {
  return (
    normalizeText(spec.surfaceBindings?.voice?.toolDescription) ??
    normalizeText(spec.description) ??
    normalizeText(spec.inputHints?.description) ??
    normalizeText(spec.inputHints?.title) ??
    normalizeText(spec.title) ??
    'Voice action'
  );
}
