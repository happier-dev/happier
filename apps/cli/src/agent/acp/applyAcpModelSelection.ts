import type { AgentBackend, SessionId } from '@/agent/core/AgentBackend';
import type { SessionConfigOption } from '@/agent/acp/AcpBackend';
import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';

export type AcpModelSelectableBackend = AgentBackend &
  Partial<{
    setSessionModel: (sessionId: SessionId, modelId: string) => Promise<void>;
    setSessionConfigOption: (
      sessionId: SessionId,
      configId: string,
      value: string | number | boolean | null,
    ) => Promise<void>;
    getSessionConfigOptionsState: () => ReadonlyArray<SessionConfigOption> | null;
  }>;

export type AcpModelApply = Readonly<{
  method: 'set_model' | 'config_option';
  configOptionId?: string;
}>;

/**
 * Selects an already provider-resolved model id through the provider's catalog-declared ACP method.
 * A session that does not advertise the model config option takes the model through `set_model`.
 * Returns false when the backend exposes neither setter.
 */
export async function applyAcpModelSelection(
  target: AcpModelSelectableBackend,
  sessionId: SessionId,
  modelId: string,
  modelApply: AcpModelApply | undefined,
): Promise<boolean> {
  const modelConfigOptionId = readNonBlankSessionControlIdentifier(modelApply?.configOptionId);
  if (
    modelApply?.method === 'config_option'
    && modelConfigOptionId
    && typeof target.setSessionConfigOption === 'function'
    && (typeof target.getSessionConfigOptionsState !== 'function'
      || (target.getSessionConfigOptionsState() ?? []).some((option) => option.id === modelConfigOptionId))
  ) {
    await target.setSessionConfigOption(sessionId, modelConfigOptionId, modelId);
    return true;
  }
  if (typeof target.setSessionModel === 'function') {
    await target.setSessionModel(sessionId, modelId);
    return true;
  }
  return false;
}
