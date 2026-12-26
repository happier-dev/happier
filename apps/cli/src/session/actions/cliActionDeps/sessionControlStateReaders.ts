import { readSessionModeActionCatalog } from '@happier-dev/agents/sessionModes';

export function readSessionModeActionInventory(sessionId: string, metadata: Record<string, unknown> | null) {
  const catalog = readSessionModeActionCatalog(metadata);
  if (catalog === null) return { sessionId, items: [] };
  return {
    sessionId,
    items: catalog.map(({ id, name, description }) => ({ id, label: name, description })),
    availableModeIds: catalog.map(({ id }) => id),
  };
}
