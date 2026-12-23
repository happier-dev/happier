import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { classifyManagedProvisionerKind } from '@/components/settings/machines/managed/managedProvisionerKind';
import {
  defineSettingsCollectionAdapter,
  type SettingsCollectionFilter,
  type SettingsCollectionRowFacts,
} from '@/components/settings/shell/settingsCollectionAdapter';
import { t } from '@/text';

/**
 * The machine picker's Kind filter (machine-pick-1204 p-menu / p-filter): the session list's filter owner over one
 * `kind` set field. A row can be several kinds at once (one of your machines that is a sandbox), so Sandboxes narrows
 * Presets and Your machines alike. Rows that are not records (the actions group, a failed read) are never filtered.
 */
export const MACHINE_PICKER_KINDS = [
  'mine',
  'cloud',
  'sandbox',
  'preset',
  'shared',
  'pool',
] as const;
export type MachinePickerKind = (typeof MACHINE_PICKER_KINDS)[number];
export type MachinePickerKindFacts = SettingsCollectionRowFacts<'kind'>;
export type MachinePickerKindFilter = SettingsCollectionFilter;

export const machinePickerKindAdapter = defineSettingsCollectionAdapter([
  'kind',
]);
export const NO_MACHINE_PICKER_KIND_FILTER: MachinePickerKindFilter =
  Object.freeze({});

export function machinePickerKindFacts(
  key: string,
  kinds: readonly MachinePickerKind[],
): MachinePickerKindFacts {
  return {
    key,
    title: key,
    context: null,
    status: null,
    fields: { kind: kinds },
  };
}

/** A machine: yours or shared with you, plus what its provider makes when it is a managed one. */
export function readMachinePickerMachineKinds(
  shared: boolean,
  managed: ManagedMachineV1 | undefined,
): readonly MachinePickerKind[] {
  // A managed Machine from a private preset has no launch facts here.
  const made = managed?.launch
    ? (classifyManagedProvisionerKind(managed.launch.provider) ??
      (managed.enrollmentIdentity?.role === 'sandbox' ? 'sandbox' : null))
    : null;
  const owner: MachinePickerKind = shared ? 'shared' : 'mine';
  return made ? [owner, made] : [owner];
}

/** A saved preset, plus what its provider makes. */
export function readMachinePickerPresetKinds(
  provisionerKind: 'sandbox' | 'cloud' | null | undefined,
): readonly MachinePickerKind[] {
  return provisionerKind ? ['preset', provisionerKind] : ['preset'];
}

export function machinePickerKindLabel(kind: MachinePickerKind): string {
  switch (kind) {
    case 'mine':
      return t('managedMachines.picker.kinds.mine');
    case 'cloud':
      return t('managedMachines.picker.kinds.cloud');
    case 'sandbox':
      return t('managedMachines.picker.kinds.sandbox');
    case 'preset':
      return t('managedMachines.picker.kinds.preset');
    case 'shared':
      return t('managedMachines.picker.kinds.shared');
    case 'pool':
      return t('managedMachines.picker.kinds.pool');
  }
}
