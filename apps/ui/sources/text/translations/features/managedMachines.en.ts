import { managedMachinesEn } from '../managedMachinesTranslations.shared';

export const managedMachines = {
    ...managedMachinesEn,
    managedPower: {
        ...managedMachinesEn.managedPower,
        stoppedDiskDeadline: managedMachinesEn.managedPower.stoppedDiskDeadline,
    },
};
