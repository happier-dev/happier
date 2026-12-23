
/** Action identity leaf: schema modules and the registry share these constants. */
export const MACHINE_PROCESSES_ACTION_IDS = [
  'machines.processes.list', 'machines.processes.get', 'machines.processes.check', 'machines.processes.stop',
  'machines.processes.startAgain', 'machines.processes.kill', 'machines.processes.leftBehind.cleanUp',
] as const;

/** These end work that already runs. `startAgain` starts some, so it isn't one of them. */
const MACHINE_PROCESSES_END_ACTION_IDS: readonly string[] = [
  'machines.processes.stop', 'machines.processes.kill', 'machines.processes.leftBehind.cleanUp',
] satisfies readonly (typeof MACHINE_PROCESSES_ACTION_IDS)[number][];

export function endsMachineProcessesActionV1(actionId: string): boolean {
  return MACHINE_PROCESSES_END_ACTION_IDS.includes(actionId);
}
