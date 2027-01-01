import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { MACHINE_REPAIR_SPECIMEN_SHEETS, MachineRepairSpecimen } from '@/components/dev/machines/MachineRepairSpecimen';

/** Dev-only: repair over SSH on the Machine page. `?sheet=setup|again|running|password|refused|key-service|key-service-command|key-service-down|key-service-down-warning|key-service-runs-warning|key-service-identity|key-service-refused|admin-off|turn-off|turn-off-offline|leftover|inbox-refused|inbox-password`. */
export default function MachineRepairDevScreen() {
    const params = useLocalSearchParams<{ sheet?: string }>();
    return <MachineRepairSpecimen sheet={MACHINE_REPAIR_SPECIMEN_SHEETS.find(sheet => sheet === params.sheet) ?? null} />;
}
