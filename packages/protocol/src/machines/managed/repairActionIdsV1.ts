export const MACHINE_REPAIR_ACTION_IDS_V1 = {
    get: 'machines.repair.get',
    restart: 'machines.repair.restart',
    reboot: 'machines.repair.reboot',
    disable: 'machines.repair.disable',
} as const;
export type MachineRepairActionIdV1 = typeof MACHINE_REPAIR_ACTION_IDS_V1[keyof typeof MACHINE_REPAIR_ACTION_IDS_V1];
