
/** Action identity leaf: schema modules and the registry share these constants. */
/**
 * Six genuine user intents for personal Machine Pools, carried by one Action family so hosts wire a
 * single `machinePoolAction` dependency instead of six.
 */
export const MACHINE_POOL_ACTION_IDS_V1 = [
  'machines.pools.list',
  'machines.pools.get',
  'machines.pools.create',
  'machines.pools.update',
  'machines.pools.delete',
  'machines.pools.resolve',
] as const;

export type MachinePoolActionIdV1 = typeof MACHINE_POOL_ACTION_IDS_V1[number];

const MACHINE_POOL_ACTION_ID_SET: ReadonlySet<string> = new Set(MACHINE_POOL_ACTION_IDS_V1);

export function isMachinePoolActionIdV1(value: string): value is MachinePoolActionIdV1 {
  return MACHINE_POOL_ACTION_ID_SET.has(value);
}
