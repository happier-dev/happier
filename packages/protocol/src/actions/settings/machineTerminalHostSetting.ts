import { z } from '../../zodRuntimePolicy.js';
import { ACCOUNT_SETTING_DEFINITIONS, type AccountSettings } from '../../account/settings/accountSettings.js';
import { buildMachineTerminalSettingsPatch, MACHINE_TERMINAL_HOSTS, readMachineTerminalHostOverride } from './accountSettingBindings.js';

export const MachineTerminalHostSettingKeySchema = z.string().check(z.trim(), z.minLength(1), z.refine((value) => value !== '__proto__', { message: 'Prototype setter keys are not valid machine ids' }));
export const MachineTerminalHostSettingChangeSchema = z.strictObject({
  host: z.optional(z.nullable(z.enum(MACHINE_TERMINAL_HOSTS))),
  tmux: z.optional(z.strictObject({
    sessionName: z.optional(z.string()),
    isolated: z.optional(z.boolean()),
    tmpDir: z.optional(z.nullable(z.string())),
  }).check(z.refine(value => Object.keys(value).length > 0))),
}).check(z.refine(value => Object.keys(value).length > 0));

export function readMachineTerminalHostSetting(settings: Parameters<typeof readMachineTerminalHostOverride>[0], machineId: string) {
  const { host, tmux } = readMachineTerminalHostOverride(settings, machineId);
  return { host, tmux: tmux ?? null };
}

type MachineTerminalSettingsPatch = Partial<Pick<AccountSettings,
  'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId' | 'sessionTmuxOptionsByMachineId'>>;
type MachineTerminalSettings = Parameters<typeof buildMachineTerminalSettingsPatch>[0]['settings']
  & Pick<AccountSettings, 'sessionTmuxOptionsByMachineId'>;

export function buildMachineTerminalHostSettingMutation(
  settings: MachineTerminalSettings, machineId: string, value: unknown,
): MachineTerminalSettingsPatch | null {
  const key = MachineTerminalHostSettingKeySchema.safeParse(machineId);
  const change = MachineTerminalHostSettingChangeSchema.safeParse(value);
  if (!key.success || !change.success) return null;
  const patch: MachineTerminalSettingsPatch = {};
  if (change.data.host !== undefined) {
    const hostsPatch = buildMachineTerminalSettingsPatch({ settings, machineId: key.data, host: change.data.host });
    const tmux = ACCOUNT_SETTING_DEFINITIONS.sessionTmuxByMachineId.parseMutationValue(hostsPatch.sessionTmuxByMachineId);
    const hosts = ACCOUNT_SETTING_DEFINITIONS.sessionTerminalHostByMachineId.parseMutationValue(hostsPatch.sessionTerminalHostByMachineId);
    if (!tmux.success || !hosts.success) return null;
    patch.sessionTmuxByMachineId = tmux.data;
    patch.sessionTerminalHostByMachineId = hosts.data;
  }
  if (change.data.tmux) {
    const options = settings.sessionTmuxOptionsByMachineId;
    const prior = Object.hasOwn(options, key.data) ? options[key.data] : undefined;
    const parsed = ACCOUNT_SETTING_DEFINITIONS.sessionTmuxOptionsByMachineId.parseMutationValue({
      ...options,
      [key.data]: { ...prior, ...change.data.tmux },
    });
    if (!parsed.success) return null;
    patch.sessionTmuxOptionsByMachineId = parsed.data;
  }
  return patch;
}
