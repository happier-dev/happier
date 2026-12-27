import {
  writeAcpConfigOptionIntentToMetadata,
  writePermissionModeIntentToMetadata,
} from './bindings/intent.js';

export function computeNextPermissionIntentMetadata(params: Readonly<{
  metadata: Record<string, unknown>;
  permissionMode: string;
  permissionModeUpdatedAt: number;
}>): Record<string, unknown> {
  return writePermissionModeIntentToMetadata(params.metadata, {
    permissionMode: params.permissionMode,
    updatedAt: params.permissionModeUpdatedAt,
  });
}

export function computeNextMetadataConfigOptionOverrideV1(params: Readonly<{
  metadata: Record<string, unknown>;
  configId: string;
  value: unknown;
  updatedAt: number;
}>): Record<string, unknown> {
  if (typeof params.value !== 'string') return params.metadata;
  const value = params.value.trim();
  if (!value) return params.metadata;
  return writeAcpConfigOptionIntentToMetadata(params.metadata, {
    configId: params.configId,
    value,
    updatedAt: params.updatedAt,
  });
}
