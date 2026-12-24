import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { isManagedControllerCandidate } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { resolveMachinePickerPresence } from '@/sync/domains/machines/identity/resolveMachinePickerPresence';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import type { ManagedFieldRowModel } from './MachinePresetDetail';

const HOME_CHOICE = 'home:this';

export function describeControllerPresence(machine: Machine, nowMs: number, scope: ServerAccountScope | null): string {
    const { status } = resolveMachinePickerPresence(machine, nowMs, scope);
    return status === 'online' ? t('status.online') : status === 'offline' ? t('status.offline') : t('common.unknown');
}

/**
 * "Managed from" as one field, in the form and on the preset page: the Home by its name first, where it can run the
 * preset itself, then the machines that can manage. No controller is the Home. Null while there is nothing to choose.
 */
export function managedFromField(input: Readonly<{
    /** The Home's name where it is a choice (`canHomeManageProvider`), else null. */
    homeName: string | null;
    machines: readonly Machine[];
    presenceOf: (machine: Machine) => string;
    controller: ManagedControllerV1 | undefined;
    disabled: boolean;
    onChange: (next: ManagedControllerV1 | null) => void;
}>): ManagedFieldRowModel | null {
    const { homeName, machines, presenceOf, controller } = input;
    const candidates = machines.filter(isManagedControllerCandidate);
    if (homeName === null && candidates.length === 0) return null;
    const chosen = controller && candidates.find(machine => machine.id === controller.machineId
        && machine.installationId === controller.installationId);
    return {
        // "Machine" would be untrue with the Home among the choices.
        title: t(homeName === null ? 'machinePresets.controllerRow' : 'machinePresets.controllerTarget'),
        ...(chosen ? { subtitle: presenceOf(chosen) } : {}),
        choices: [...(homeName === null ? [] : [{ id: HOME_CHOICE, title: homeName }]),
            ...candidates.map(machine => ({ id: machine.id, title: getMachineDisplayName(machine, machines) ?? machine.id,
                subtitle: presenceOf(machine) }))],
        value: controller?.machineId ?? (homeName === null ? undefined : HOME_CHOICE),
        disabled: input.disabled,
        onChange: id => {
            if (id === HOME_CHOICE) { if (controller) input.onChange(null); return; }
            const machine = candidates.find(candidate => candidate.id === id);
            if (!machine?.installationId || id === controller?.machineId && machine.installationId === controller.installationId) return;
            input.onChange({ machineId: machine.id, installationId: machine.installationId });
        },
    };
}
