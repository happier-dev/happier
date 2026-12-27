import { MACHINE_PRESET_TEAM_KEY_PENDING } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';

export { MACHINE_PRESET_TEAM_KEY_PENDING };
/** The Team preset is encrypted and this Account does not use encryption, so no key can be delivered to it. */
export const MACHINE_PRESET_ACCOUNT_ENCRYPTION_OFF = 'account_encryption_off';
/** Why an admitted Team preset stays closed for this Account, when what opens it is known. */
export type MachinePresetUnopenedReason = typeof MACHINE_PRESET_TEAM_KEY_PENDING | typeof MACHINE_PRESET_ACCOUNT_ENCRYPTION_OFF;
