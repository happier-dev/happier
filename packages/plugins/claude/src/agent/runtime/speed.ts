import { isRecord } from '@happier-dev/plugin-sdk';
import { MODEL_BOUND_SESSION_CONFIG_OPTION_CATEGORY, type AgentSessionModelOption } from '@happier-dev/plugin-sdk/agents/runtime';

export const CLAUDE_SPEED_OPTION_ID = 'service_tier';

export type ClaudeSpeed = 'standard' | 'fast';
export type ClaudeSpeedCapabilities = ReadonlySet<string>;
export type ClaudeSpeedEvidence = Readonly<{
  supportedModels: ClaudeSpeedCapabilities;
  observedSpeed: ClaudeSpeed;
}>;

export function readClaudeSpeed(value: unknown): ClaudeSpeed | null {
  return value === 'fast' || value === 'standard' ? value : null;
}

export function readClaudeSpeedCapabilities(initialize: unknown): ClaudeSpeedCapabilities {
  if (!isRecord(initialize) || !Array.isArray(initialize.models)) return new Set();
  const models = initialize.models.filter(isRecord);
  const supported = new Set<string>();
  const denied = new Set(models.filter(model => model.supportsFastMode === false).map(model => model.value));
  for (const model of models) {
    if (model.supportsFastMode !== true) continue;
    if (typeof model.value === 'string') supported.add(model.value);
    if (typeof model.resolvedModel === 'string' && !denied.has(model.resolvedModel)) supported.add(model.resolvedModel);
  }
  return supported;
}

export function readClaudeResultInferenceSpeed(usage: unknown): ClaudeSpeed | null {
  return isRecord(usage) ? readClaudeSpeed(usage.speed) : null;
}

export function readClaudeSpeedObservation(message: unknown): { speed: ClaudeSpeed; reason?: string } | null {
  if (!isRecord(message)) return null;
  if (message.type !== 'result') return null;
  const reason = typeof message.fast_mode_disabled_reason === 'string' ? message.fast_mode_disabled_reason : undefined;
  // The mode can be on even when the answer used standard speed.
  const speed = readClaudeResultInferenceSpeed(message.usage)
    ?? (message.fast_mode_state === 'off' && reason?.trim() ? 'standard' : null);
  if (!speed) return null;
  return { speed, ...(reason?.trim() ? { reason } : {}) };
}

export function withClaudeSpeedOption<T extends { id: string; modelOptions?: readonly AgentSessionModelOption[] }>(
  model: T,
  observedSpeed: ClaudeSpeed,
): T {
  return {
    ...model,
    modelOptions: [
      ...(model.modelOptions ?? []).filter(option => option.id !== CLAUDE_SPEED_OPTION_ID),
      {
        id: CLAUDE_SPEED_OPTION_ID,
        name: 'Speed',
        category: MODEL_BOUND_SESSION_CONFIG_OPTION_CATEGORY,
        description: 'Fast gives quicker answers from the same model. On a Claude subscription it is paid from usage credits, not from your plan.',
        type: 'select',
        currentValue: observedSpeed,
        options: [
          { value: 'standard', name: 'Standard' },
          { value: 'fast', name: 'Fast' },
        ],
      },
    ],
  };
}
