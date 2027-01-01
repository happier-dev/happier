
import { LOCAL_HISTORY_READ_ACTION_IDS, LOCAL_HISTORY_WRITE_ACTION_IDS } from './localHistoryActionIdsV1.js';

export const MACHINE_STORAGE_CATEGORY_LIST_ACTION_ID = 'machines.storage.category.list' as const;
export const MACHINE_STORAGE_DOCKER_PRUNE_ACTION_ID = 'machines.storage.docker.prune' as const;

/** Action identity leaf: schema modules and the registry share these constants. */
export const MACHINE_STORAGE_OPERATION_ACTION_IDS = [
  'machines.storage.summary.get', 'machines.storage.path.capacity.get', MACHINE_STORAGE_CATEGORY_LIST_ACTION_ID, 'machines.storage.size.refresh',
  'machines.storage.pile.get', 'machines.storage.pile.set', 'machines.storage.items.check',
  'machines.storage.trash.move', 'machines.storage.deleteNow', 'machines.storage.trash.empty', 'machines.storage.trash.restore',
  'machines.storage.worktrees.list', 'machines.storage.suggestions.list', 'machines.storage.suggestions.decline',
  'machines.storage.scan.start', 'machines.storage.scan.get', 'machines.storage.scan.cancel', 'machines.storage.scan.skip',
  'machines.storage.protected.add', 'machines.storage.protected.remove',
  MACHINE_STORAGE_DOCKER_PRUNE_ACTION_ID,
] as const;
export const MACHINE_STORAGE_ACTION_IDS = [
  ...MACHINE_STORAGE_OPERATION_ACTION_IDS, ...LOCAL_HISTORY_READ_ACTION_IDS, ...LOCAL_HISTORY_WRITE_ACTION_IDS,
] as const;
