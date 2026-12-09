import type { AgentBackend, SessionId } from '@/agent/core/AgentBackend';
import type { SessionConfigOption } from '@/agent/acp/AcpBackend';
import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';
import { resolveAcpModelConfigOption } from './configOptionChoiceNormalization';

export type AcpModelSelectableBackend = AgentBackend & Partial<{
  setSessionModel: (sessionId: SessionId, modelId: string) => Promise<void>;
  setSessionConfigOption: (
    sessionId: SessionId,
    configId: string,
    value: string | number | boolean | null,
  ) => Promise<unknown>;
  getSessionConfigOptionsState: () => ReadonlyArray<SessionConfigOption> | null;
}>;

export type AcpModelApply = Readonly<{
  method: 'set_model' | 'config_option';
  configOptionId?: string;
}>;

/**
 * Selects an already provider-resolved model through the same advertised selector as discovery.
 * Legacy sessions retain their catalog-declared application and compatibility path.
 * Returns false when the backend exposes neither setter.
 */
export async function applyAcpModelSelection(
  target: Pick<AcpModelSelectableBackend, 'setSessionModel' | 'setSessionConfigOption' | 'getSessionConfigOptionsState'>,
  sessionId: SessionId,
  modelId: string,
  modelApply?: AcpModelApply,
): Promise<boolean> {
  const modelConfigOptionId = readNonBlankSessionControlIdentifier(modelApply?.configOptionId);
  const advertised = resolveAcpModelConfigOption(target.getSessionConfigOptionsState?.() ?? [], modelConfigOptionId);
  const configId = advertised?.id ?? (
    modelApply?.method === 'config_option' && typeof target.getSessionConfigOptionsState !== 'function'
      ? modelConfigOptionId
      : null
  );
  if (
    configId
    && typeof target.setSessionConfigOption === 'function'
  ) {
    // A rejection of the advertised selector is authoritative; never hide it with a legacy write.
    await target.setSessionConfigOption(sessionId, configId, modelId);
    return true;
  }
  if (typeof target.setSessionModel === 'function') {
    try {
      await target.setSessionModel(sessionId, modelId);
    } catch (error) {
      // Preserve the catalog compatibility path only after the legacy request has settled.
      if (!modelConfigOptionId || !target.setSessionConfigOption) throw error;
      try {
        await target.setSessionConfigOption(sessionId, modelConfigOptionId, modelId);
      } catch {
        throw error;
      }
    }
    return true;
  }
  if (modelConfigOptionId && target.setSessionConfigOption) {
    await target.setSessionConfigOption(sessionId, modelConfigOptionId, modelId);
    return true;
  }
  return false;
}
