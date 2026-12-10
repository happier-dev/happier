import * as React from 'react';

import { MachineTerminalCard } from '@/components/machines/terminal/MachineTerminalCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { SettingCard } from '@/components/ui/lists/SettingCard';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';

/**
 * Dev-only: Machine → Settings' Terminal card (lab b5, "Settings chooses the terminal in place") through the real
 * `MachineTerminalCard`, beside a neighbour card as it sits in "Sessions here". Choosing writes the signed-in
 * Account's keyed terminal setting for the specimen machine; "tmux" shows its one-press row to the Terminal page.
 */
export function MachineTerminalCardSpecimen() {
  const scope = useActiveServerAccountScope();
  return (
    <ItemList testID="machine-terminal-card-specimen">
      <PageHeader title="devbox-fsn1" description="Specimen · Settings → Sessions here" />
      <ItemGroup
        title={t('machineDetailPage.settingsTab.sessionsTitle')}
        description={t('machineDetailPage.settingsTab.sessionsDescription', { machine: 'devbox-fsn1' })}
        columns={2}
      >
        <MachineTerminalCard
          serverId={scope?.serverId ?? ''}
          machineId="specimen-devbox-fsn1"
          onOpenTerminalPage={() => undefined}
        />
        <SettingCard
          testID="machine-terminal-card-specimen-share"
          icon="users"
          title={t('machineDetailPage.settingsTab.shareTitle')}
          subtitle={t('machineDetailPage.settingsTab.share')}
          value="Only you"
          onPress={() => undefined}
        />
      </ItemGroup>
    </ItemList>
  );
}
