import { utf8ByteLength } from '../../bugs/reports/utf8.js';
import type { SettingsDeclarationDescriptorV1 } from '../settingsDeclarationActionFamily.js';

type DiscoveryInput = Readonly<{ maxBytes?: number; cursor?: number }>;
type DiscoveryResult = { items: SettingsDeclarationDescriptorV1[]; total?: number; nextCursor?: number };

type DescriptorAccessReason = NonNullable<SettingsDeclarationDescriptorV1['unavailableReason']>;

/** Project one row from its declaration and the answering host's access decisions. */
export function projectSettingsDeclarationDescriptorV1(row: Readonly<{
  anchor: string;
  pageId: string;
  title: string;
  description?: string;
  sensitive: boolean;
  storage?: Readonly<{ scope: string; access: 'read_write' | 'read_only' | 'sensitive' }>;
  targetKinds: readonly NonNullable<SettingsDeclarationDescriptorV1['targetKinds']>[number][];
  allowedValues?: readonly NonNullable<SettingsDeclarationDescriptorV1['allowedValues']>[number][];
  operation?: Readonly<{ kind: 'invoke' | 'interaction'; requiresHumanInteraction: boolean; requiresApproval?: boolean }>;
  readUnavailable?: Exclude<DescriptorAccessReason, 'read_only'>;
  writeUnavailable?: DescriptorAccessReason;
}>): SettingsDeclarationDescriptorV1 {
  const { anchor, pageId, title, description, storage, targetKinds, allowedValues, operation } = row;
  const sensitive = row.sensitive || storage?.access === 'sensitive';
  const readUnavailable = row.readUnavailable ?? (sensitive ? 'sensitive' : !storage ? 'not_bound' : undefined);
  const unavailableReason = readUnavailable ?? row.writeUnavailable ?? (storage?.access === 'read_only' ? 'read_only' : undefined);
  const storageScope = storage?.scope;
  return {
    anchor, pageId, title, ...(description ? { description } : {}),
    sensitive, readable: !readUnavailable, writable: !unavailableReason,
    ...(storageScope === 'account' || storageScope === 'local' ? { storageScope } : {}),
    ...(targetKinds.length ? { targetKinds: [...targetKinds], targetRequired: storageScope === 'team' || storageScope === 'project' } : {}),
    ...(allowedValues && !sensitive && (!readUnavailable || readUnavailable === 'client_unavailable')
      ? { allowedValues: [...allowedValues] } : {}),
    ...(unavailableReason ? { unavailableReason } : {}),
    ...(operation ? { operation: { actionId: 'settings.invoke', requiresHumanInteraction: operation.requiresHumanInteraction,
      ...(operation.kind === 'invoke' ? { requiresApproval: operation.requiresApproval !== false } : {}) } } : {}),
  };
}

function insufficientBudget(minimumBytes: number) {
  return { ok: false as const, errorCode: 'settings_discovery_budget_too_small' as const,
    error: 'settings_discovery_budget_too_small', details: { minimumBytes } };
}

/** The delivery caller owns the budget. Ordinary discovery remains complete and unbounded. */
export function projectSettingsDeclarationDiscoveryV1(items: SettingsDeclarationDescriptorV1[], input: DiscoveryInput):
  DiscoveryResult | { ok: false; errorCode: 'settings_discovery_budget_too_small'; error: string; details: { minimumBytes: number } } {
  if (input.maxBytes === undefined && input.cursor === undefined) return { items };
  const start = input.cursor ?? 0;
  const selected: SettingsDeclarationDescriptorV1[] = [];
  let itemBytes = 0;
  for (let index = start; index < items.length; index += 1) {
    const next = index + 1;
    const continuation = next < items.length ? { nextCursor: next } : {};
    const addedBytes = utf8ByteLength(JSON.stringify(items[index])) + (selected.length ? 1 : 0);
    const resultBytes = utf8ByteLength(JSON.stringify({ items: [], total: items.length, ...continuation }))
      + itemBytes + addedBytes;
    if (input.maxBytes !== undefined && resultBytes > input.maxBytes) {
      if (!selected.length) return insufficientBudget(resultBytes);
      return { items: selected, total: items.length, nextCursor: index };
    }
    selected.push(items[index]);
    itemBytes += addedBytes;
  }
  const result = { items: selected, total: items.length };
  if (!selected.length && input.maxBytes !== undefined) {
    const resultBytes = utf8ByteLength(JSON.stringify(result));
    if (resultBytes > input.maxBytes) return insufficientBudget(resultBytes);
  }
  return result;
}
