import { logger } from '@/ui/logger';

export type SessionModelFallback = Readonly<{ requestedModelId: string; modelId: string }>;

export function resolveUnavailableSessionModel(params: Readonly<{
  requestedModelId: string | null | undefined;
  // Callers supply only an authoritative catalog observed by this runtime.
  offeredModels: readonly { id: string }[] | null;
  preferredModelId?: string | null;
  // Provider-owned resolution of the requested id (for example an alias that resolves to a
  // catalog family id). When supplied, an offered match on either form means the request is valid.
  resolvedRequestedModelId?: string | null;
}>): SessionModelFallback | null {
  const requestedModelId = params.requestedModelId;
  const offeredModels = params.offeredModels;
  if (!requestedModelId?.trim() || requestedModelId.trim() === 'default' || !offeredModels?.length) return null;
  const resolvedRequestedModelId = params.resolvedRequestedModelId ?? null;
  if (offeredModels.some(({ id }) => id === requestedModelId || (resolvedRequestedModelId !== null && id === resolvedRequestedModelId))) return null;

  const concreteModels = offeredModels.filter(({ id }) => id.trim() && id !== 'default');
  const modelId = concreteModels.find(({ id }) => id === params.preferredModelId)?.id ?? concreteModels[0]?.id;
  return modelId ? { requestedModelId, modelId } : null;
}

export function formatUnavailableSessionModelFailureMessage(requestedModelId: string): string {
  return `The model ${requestedModelId} is no longer offered for this chat, and Happier could not apply a replacement. You can choose another model in the model picker.`;
}

export function notifyUnavailableSessionModel(params: Readonly<{
  provider: string;
  fallback: SessionModelFallback;
  sendSessionEvent?: (event: { type: 'message'; message: string }) => unknown;
}>): void {
  const { requestedModelId, modelId } = params.fallback;
  logger.warnFile(`[${params.provider}] Requested session model is unavailable; using an offered model`, params.fallback);
  params.sendSessionEvent?.({
    type: 'message',
    message: `The model ${requestedModelId} is no longer offered for this chat. Happier is using ${modelId}. You can choose another model in the model picker.`,
  });
}
