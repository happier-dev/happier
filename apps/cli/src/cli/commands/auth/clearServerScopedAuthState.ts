import { rm } from 'node:fs/promises';

import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { resolveMemoryIndexPaths } from '@/daemon/memory/memoryIndexPaths';
import { clearServerAccountChangesCursors } from '@/persistence';
import { sanitizeServerIdForFilesystem } from '@/server/serverId';

export async function clearServerScopedAuthState(serverId: string): Promise<void> {
  if (!serverId.trim()) return;
  const target = sanitizeServerIdForFilesystem(serverId, 'cloud');
  await clearServerAccountChangesCursors(target);
  await rm(resolveMemoryIndexPaths(target).memoryDir, { recursive: true, force: true });
  await updateMachineRegistration(() => ({}), target);
}
