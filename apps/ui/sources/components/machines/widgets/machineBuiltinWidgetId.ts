import { MACHINE_BUILTIN_WIDGET_IDS_V1, type MachineBuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';

const MACHINE_WIDGET_IDS: ReadonlySet<string> = new Set(MACHINE_BUILTIN_WIDGET_IDS_V1);

export function isMachineBuiltinWidgetId(id: string): id is MachineBuiltinWidgetIdV1 {
    return MACHINE_WIDGET_IDS.has(id);
}
