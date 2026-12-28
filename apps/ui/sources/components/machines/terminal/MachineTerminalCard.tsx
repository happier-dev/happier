import * as React from 'react';

import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { SettingCard, SettingCardRow } from '@/components/ui/lists/SettingCard';
import { t } from '@/text';

import { MACHINE_SUB_PAGE_TITLE_KEYS } from '../page/machineSubPages';
import { useCachedTmuxAvailable } from './useCachedTmuxAvailable';
import { machineTerminalHostLabel, useMachineTerminalHostChoice } from './useMachineTerminalHostChoice';

/**
 * Settings' Terminal card (machine-surfaces-1204 b5): the terminal host new sessions open in here, chosen in place
 * through the one choice owner. The Terminal page owns the override and launch options, and probes tool availability.
 */
export function MachineTerminalCard(
  props: Readonly<{
    serverId: string;
    machineId: string;
    onOpenTerminalPage: () => void;
    showDivider?: boolean;
  }>,
) {
  const terminal = useMachineTerminalHostChoice({
    serverId: props.serverId,
    machineId: props.machineId,
    tmuxAvailable: useCachedTmuxAvailable(props.machineId, props.serverId),
  });
  return (
    <SettingCard
      testID="machine-settings-terminal"
      controlIsField={!terminal.fixedReason}
      icon="terminal"
      title={t(MACHINE_SUB_PAGE_TITLE_KEYS.terminal)}
      subtitle={terminal.fixedReason ?? t('machineDetailPage.settingsTab.terminal')}
      value={machineTerminalHostLabel(terminal.value)}
      showDivider={props.showDivider}
      control={terminal.fixedReason ? undefined : (
        <PolicyValueSelect
          testID="machine-settings-terminal-select"
          label={t(MACHINE_SUB_PAGE_TITLE_KEYS.terminal)}
          value={machineTerminalHostLabel(terminal.value)}
          choices={terminal.options.map((option) => ({
            id: option.id,
            title: option.label,
            ...(option.unavailableReason ? { subtitle: option.unavailableReason } : {}),
          }))}
          selectedId={terminal.value}
          onSelect={(id) => {
            const chosen = terminal.options.find((option) => option.id === id);
            if (chosen) terminal.select(chosen.id);
          }}
          fieldSpan="content"
        />
      )}
      rows={
        !terminal.fixedReason ? (
          <SettingCardRow
            testID="machine-settings-terminal-details"
            first
            label={t('common.settings')}
            onPress={props.onOpenTerminalPage}
          />
        ) : undefined
      }
    />
  );
}
