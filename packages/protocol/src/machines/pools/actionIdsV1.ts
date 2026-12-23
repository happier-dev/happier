
/** Action identity leaf: schema modules and the registry share these constants. */
export const MACHINE_POOL_RESOLVE_ACTION_ID_V1 = 'machines.pools.resolve';
export const MACHINE_POOL_LIST_ACTION_ID_V1 = 'machines.pools.list';
export const MACHINE_POOL_GET_ACTION_ID_V1 = 'machines.pools.get';
export const MACHINE_POOL_CREATE_ACTION_ID_V1 = 'machines.pools.create';
export const MACHINE_POOL_UPDATE_ACTION_ID_V1 = 'machines.pools.update';

/**
 * Six genuine user intents for personal Machine Pools, carried by one Action family so hosts wire a
 * single `machinePoolAction` dependency instead of six.
 */
export const MACHINE_POOL_ACTION_IDS_V1 = [
  MACHINE_POOL_LIST_ACTION_ID_V1,
  MACHINE_POOL_GET_ACTION_ID_V1,
  MACHINE_POOL_CREATE_ACTION_ID_V1,
  MACHINE_POOL_UPDATE_ACTION_ID_V1,
  'machines.pools.delete',
  MACHINE_POOL_RESOLVE_ACTION_ID_V1,
] as const;

export type MachinePoolActionIdV1 = typeof MACHINE_POOL_ACTION_IDS_V1[number];

const MACHINE_POOL_ACTION_ID_SET: ReadonlySet<string> = new Set(MACHINE_POOL_ACTION_IDS_V1);

export function isMachinePoolActionIdV1(value: string): value is MachinePoolActionIdV1 {
  return MACHINE_POOL_ACTION_ID_SET.has(value);
}
