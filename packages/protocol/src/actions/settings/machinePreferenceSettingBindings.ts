import { ACCOUNT_SETTING_DEFINITIONS, type AccountSettings } from '../../account/settings/accountSettings.js';
import { ComputerUseSettingsV1Schema, readComputerUseSettingsForMachine } from '../../computer/v1.js';
import { z } from '../../zodRuntimePolicy.js';
import {
  MachineInstallablePolicyChangeSchema,
  MachineInstallablePolicyKeySchema,
  buildMachineInstallablePolicySettingMutation,
  readMachineInstallablePolicySetting,
} from './machineInstallablePolicySetting.js';

const machineComputerUseSetting = {
  key: z.string().check(z.trim(), z.minLength(1)),
  value: ComputerUseSettingsV1Schema,
  read: readComputerUseSettingsForMachine,
  mutate(settings: Pick<AccountSettings, 'computerUseByMachineId'>, key: string, value: unknown) {
    const definition = ACCOUNT_SETTING_DEFINITIONS.computerUseByMachineId;
    const admitted = definition.parseMutationValue({ ...settings.computerUseByMachineId, [key]: value });
    if (!admitted.success) return null;
    const next = definition.schema.parse(admitted.data);
    return Object.hasOwn(next, key) ? { computerUseByMachineId: next } : null;
  },
};

const machineInstallablePolicySetting = {
  key: MachineInstallablePolicyKeySchema,
  value: MachineInstallablePolicyChangeSchema,
  read: readMachineInstallablePolicySetting,
  mutate: buildMachineInstallablePolicySettingMutation,
};

export function readMachinePreferenceSettingBinding(anchor: string) {
  switch (anchor) {
    case 'machines.computerUse.providers': return machineComputerUseSetting;
    case 'machines.installables.policy': return machineInstallablePolicySetting;
    default: return null;
  }
}
