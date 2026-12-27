import * as React from 'react';
import { MACHINE_TERMINAL_HOSTS } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import { readMachineTerminalHostSetting } from '@happier-dev/protocol/actions/settings/machineTerminalHostSetting';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import {
  machineRunsSessionsWithoutTerminalHost,
  resolveTerminalHost,
  TERMINAL_HOST_DISPLAY_NAMES,
  type TerminalHost,
} from '@/sync/domains/settings/terminalSettings';
import { useMachineFields, useSettingsSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type MachineTerminalHostOption = Readonly<{
  id: TerminalHost;
  label: string;
  unavailableReason?: string;
}>;

/** A host's name as people read it: "Directly" for none, else the multiplexer's own name. */
export function machineTerminalHostLabel(host: TerminalHost): string {
  return host === 'none'
    ? t('machineDetailPage.settingsTab.directly')
    : TERMINAL_HOST_DISPLAY_NAMES[host];
}

const SEPARATE_USERS_FIELDS = [
  { section: 'metadata', field: 'platform' },
  { section: 'metadata', field: 'agentIsolation' },
] as const;

/**
 * Which terminal host new sessions on one machine open in: the account's host until this machine overrides it, and
 * the choice written through the keyed `machines.terminal.host` setting (the same Action an agent would use). The
 * one owner for every place that chooses it (Settings' Terminal select, the Terminal page). tmux the machine reported
 * missing stays listed with its reason and is refused before any write. With Separate users on there is nothing to
 * choose: `fixedReason` says why sessions run directly, and the saved choice waits for when that is off again.
 */
export function useMachineTerminalHostChoice(
  props: Readonly<{
    serverId: string;
    machineId: string;
    /** Whether the machine reported tmux; `null` while unknown. */
    tmuxAvailable: boolean | null;
  }>,
) {
  const { machineId, tmuxAvailable } = props;
  const execution = useMountedActionExecution(props.serverId);
  const { overridden, value, accountHost } = useSettingsSelector(
    (settings) => {
      const override = readMachineTerminalHostSetting(settings, machineId);
      const account = resolveTerminalHost({ settings, machineId: null });
      return {
        overridden: override.host !== null,
        value: override.host ?? account,
        accountHost: account,
      };
    },
    [
      'sessionTerminalHost',
      'sessionUseTmux',
      'sessionTerminalHostByMachineId',
      'sessionTmuxByMachineId',
    ],
  );
  const [platform, agentIsolation] = useMachineFields(machineId, SEPARATE_USERS_FIELDS, { serverId: props.serverId });
  const fixedReason = machineRunsSessionsWithoutTerminalHost({ platform, agentIsolation })
    ? t('machineDetailPage.settingsTab.directlySeparateUsers')
    : null;
  const options = React.useMemo<readonly MachineTerminalHostOption[]>(
    () =>
      MACHINE_TERMINAL_HOSTS.map((id) => ({
        id,
        label: machineTerminalHostLabel(id),
        ...(id === 'tmux' && tmuxAvailable === false
          ? { unavailableReason: t('machine.tmux.notDetectedSubtitle') }
          : {}),
      })),
    [tmuxAvailable],
  );
  const write = React.useCallback(
    (host: TerminalHost | null, tag: string) => {
      fireAndForget(
        (async () => {
          const result = await execution.execute('settings.set', {
            anchor: 'machines.terminal.host',
            key: machineId,
            value: { host },
          });
          if (!result.ok)
            Modal.alert(
              t('common.error'),
              resolveActionExecutionErrorMessage(
                result,
                t('common.requestFailed'),
              ),
            );
        })(),
        { tag },
      );
    },
    [execution, machineId],
  );
  const select = React.useCallback(
    (next: TerminalHost) => {
      if (next === 'tmux' && tmuxAvailable === false) {
        Modal.alert(t('common.error'), t('machine.tmux.notDetectedMessage'));
        return;
      }
      write(next, 'useMachineTerminalHostChoice.select');
    },
    [tmuxAvailable, write],
  );
  /** Override the account's host here (starting from it), or follow the account again. */
  const setOverridden = React.useCallback(
    (next: boolean) => {
      write(next ? accountHost : null, 'useMachineTerminalHostChoice.override');
    },
    [accountHost, write],
  );
  return { value: fixedReason ? ('none' as const) : value, fixedReason, overridden, options, select, setOverridden };
}
