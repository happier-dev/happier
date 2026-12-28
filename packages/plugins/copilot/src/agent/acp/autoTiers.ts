import { isRecord } from '@happier-dev/plugin-sdk';

const PREFIX = 'copilot-auto-tier:';

function isAutoTierId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id === id.trim() && !id.includes('\0');
}

function copilotAutoTierModelId(id: string): string {
  return PREFIX + id;
}

export function readCopilotReportedAutoTierModel(autoTier: unknown): string | null {
  return isAutoTierId(autoTier) ? copilotAutoTierModelId(autoTier) : null;
}

export function readCopilotAutoTierId(modelId: string | null | undefined): string | null {
  if (!modelId?.startsWith(PREFIX)) return null;
  const id = modelId.slice(PREFIX.length);
  return isAutoTierId(id) ? id : null;
}

export function readCopilotAutoTierModels(response: unknown) {
  if (!isRecord(response) || !isRecord(response.auto) || !Array.isArray(response.auto.tiers)) return [];
  return response.auto.tiers.flatMap(value => {
    if (!isRecord(value) || !isAutoTierId(value.id)
      || typeof value.displayName !== 'string' || !value.displayName.trim()
      || !isRecord(value.status) || value.status.enabled !== true || value.status.pickerVisible === false
      || (value.type !== 'auto' && !isAutoTierId(value.fusionTier))) return [];
    return [{
      id: copilotAutoTierModelId(value.id),
      name: value.displayName,
      preflightOnly: true as const,
      ...(typeof value.description === 'string' ? { description: value.description } : {}),
    }];
  });
}
