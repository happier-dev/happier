import * as React from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { hasOpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

import { ManagedMachineConfigurationView } from '@/components/settings/machines/managed/ManagedMachineConfigurationView';
import {
  MachineProvisionerPicker,
  type ManagedProvisionerSelection,
} from '@/components/settings/machines/managed/MachineProvisionerPicker';
import type { MachinePresetEditContinuation } from '@/components/settings/machines/managed/machinePresetEditDraft';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';

import type { StorePresetDoorItem } from './storePresetDoor';
import type { StorePresetChoice } from './StoreAddToPreset';
import { useStoreListingPaneTitle } from '../storeListingPaneTitle';

/**
 * The hand-off into the one preset editor (P20): the chosen preset's saved draft plus this item. Entering or
 * cancelling writes nothing; the editor's own Save stores it and returns here.
 */
export function StorePresetEditorHandoff(
  props: Readonly<{
    choice: StorePresetChoice;
    item: StorePresetDoorItem;
    onReturn: MachinePresetEditContinuation['onReturn'];
  }>,
) {
  const { preset, serverId } = props.choice;
  if (!preset)
    return <StoreNewPresetHandoff serverId={serverId} item={props.item} itemName={props.choice.itemName} onReturn={props.onReturn} />;
  return <StoreSavedPresetHandoff serverId={serverId} preset={preset} item={props.item} onReturn={props.onReturn} />;
}

function StoreSavedPresetHandoff(
  props: Readonly<{
    serverId: string;
    preset: OpenedManagedMachinePresetV1;
    item: StorePresetDoorItem;
    onReturn: MachinePresetEditContinuation['onReturn'];
  }>,
) {
  const { preset, serverId, onReturn } = props;
  useStoreListingPaneTitle(preset.name);
  const continuation = React.useMemo(
    (): MachinePresetEditContinuation => ({
      item: props.item,
      draft: {
        name: preset.name,
        ...(preset.setup ? { setup: preset.setup } : {}),
      },
      preset: { id: preset.id, revision: preset.revision },
      onReturn,
    }),
    [preset, props.item, onReturn],
  );
  const provisioner = hasOpenedManagedMachinePresetCreationV1(preset)
    ? buildQualifiedPluginContributionKey(preset.launch.provider)
    : '';
  return (
    <ManagedMachineConfigurationView
      serverId={serverId}
      provisioner={provisioner}
      presetId={preset.id}
      presetOnly
      presetContinuation={continuation}
    />
  );
}

/**
 * "New preset" keeps the shared picker in place so the item travels into the selected configuration's editor.
 */
function StoreNewPresetHandoff(
  props: Readonly<{
    serverId: string;
    item: StorePresetDoorItem;
    itemName?: string;
    onReturn: MachinePresetEditContinuation['onReturn'];
  }>,
) {
  const { item, onReturn } = props;
  useStoreListingPaneTitle(t('capabilities.store.softwarePage.presetsNew'));
  const [selection, setSelection] =
    React.useState<ManagedProvisionerSelection | null>(null);
  const continuation = React.useMemo(
    (): MachinePresetEditContinuation => ({ item, draft: { name: '' }, onReturn }),
    [item, onReturn],
  );
  if (!selection)
    return (
      <ItemList>
        <PageHeader
          title={t('capabilities.store.softwarePage.presetsNew')}
          // Why the person is here: the item joins the new preset's Setup (Store delta 2 fix 5).
          description={props.itemName
            ? t('capabilities.store.softwarePage.presetAddsItem', { name: props.itemName })
            : t('machinePresets.empty')}
          actions={
            <RoundButton
              testID="store.preset.new.cancel"
              size="normal"
              display="secondary"
              title={t('common.cancel')}
              onPress={() => onReturn()}
            />
          }
        />
        <MachineProvisionerPicker
          serverId={props.serverId}
          presetOnly
          onSelectProvisioner={setSelection}
          onSelectSetupOnly={serverId => setSelection({ serverId, provisioner: '' })}
        />
      </ItemList>
    );
  return (
    <ManagedMachineConfigurationView
      serverId={selection.serverId}
      provisioner={selection.provisioner}
      {...(selection.controller ? { initialController: selection.controller } : {})}
      {...(selection.connectPurpose ? { initialConnectPurpose: selection.connectPurpose } : {})}
      presetOnly
      presetContinuation={continuation}
    />
  );
}
