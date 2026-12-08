
/** Action identity leaf: schema modules and the registry share these constants. */
export const MACHINE_CLI_UPDATE_ACTION_ID = 'machines.cli.update' as const;
export const UPDATES_BATCH_START_ACTION_ID = 'updates.batch.start' as const;
export const UPDATES_ACTION_IDS = ['updates.get', MACHINE_CLI_UPDATE_ACTION_ID, 'updates.check', UPDATES_BATCH_START_ACTION_ID, 'updates.batch.stop'] as const;

export function isManagedUpdatesParentActionIdV1(actionId: string | undefined): boolean {
  return actionId === MACHINE_CLI_UPDATE_ACTION_ID || actionId === UPDATES_BATCH_START_ACTION_ID;
}
