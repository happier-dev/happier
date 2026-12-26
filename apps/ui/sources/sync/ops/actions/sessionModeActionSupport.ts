import type { ResolvedActionOption } from '@happier-dev/protocol/actions/actionCatalog';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { getAgentSessionModesKind, readSessionModeActionCatalog } from '@happier-dev/agents/sessionModes';

import {
  computeSessionModePickerControl,
  getSessionModePickerOptions,
  type SessionModePickerControl,
} from '@/sync/domains/sessionControl/sessionModeControl';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

type SessionModeActionSource = Parameters<typeof readSessionOwnerMetadataView>[0];

export function readSessionModeActionInventory(session: SessionModeActionSource | null | undefined) {
  const metadata = session ? readSessionOwnerMetadataView(session) : null;
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  const control = agentId ? computeSessionModePickerControl({ agentId, metadata }) : null;
  const catalog = readSessionModeActionCatalog(metadata)
    ?? (control && getAgentSessionModesKind(control.agentId) === 'staticAgentModes' ? control.options : null);

  return {
    items: serializeSessionModeActionOptions(control).map(({ value, ...option }) => ({ id: value, ...option })),
    availableModeIds: catalog?.map((option) => option.id) ?? null,
  };
}

export function serializeSessionModeActionOptions(
  control: SessionModePickerControl | null,
): readonly ResolvedActionOption[] {
  if (!control) return [];

  // The control already holds only the modes the Session's permission mode allows.
  return getSessionModePickerOptions(control.options, control.agentId, 'yolo').map((option) => ({
    value: option.id,
    label: option.name,
    ...(typeof option.description === 'string' && option.description.trim().length > 0
      ? { description: option.description }
      : {}),
  }));
}
