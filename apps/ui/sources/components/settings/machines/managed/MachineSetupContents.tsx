import * as React from 'react';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';

import { useMachineSetupRecipeOptions } from '@/components/store/catalog/storeSoftware';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { t } from '@/text';

import { MachineSetupChangeGroupRow } from './MachineSetupChangeGroupRow';
import { groupMachineSetupItems, machineSetupItemPresentation } from './machineSetupItems';
import { machineSetupScriptCommandLines, machineSetupToolchainFileLines } from './machineSetupReviewChanges';
import { describeMachineSetup, machineSetupItemReadRow, MACHINE_SETUP_ITEM_GROUP_TITLE } from './MachineSetupSection';
import { ManagedSectionCount } from './ManagedSectionCount';

/**
 * What a preset puts on every Machine it sets up, read-only (lab `p/editor` "Sets it up"): its items by kind in
 * apply order, the same rows the editor shows, with the tools, the setup script's exact commands and the secrets
 * it hands over closing Setup. Nothing for an empty setup unless `onEdit` can add to it.
 */
export function MachineSetupContents(
  props: Readonly<{
    setup: MachineSetupV1 | undefined;
    /** The Account whose recipe declarations name the recipe items. */
    scope: AccountSettingsScope | null;
    onEdit?: () => void;
    testID: string;
  }>,
) {
  const items = props.setup?.items ?? [];
  const groups = groupMachineSetupItems(items);
  const target = React.useMemo(() => props.scope ? { scope: props.scope, machine: null } : null, [props.scope]);
  const recipeOptions = useMachineSetupRecipeOptions(target, { presented: items.some((item) => item.kind !== 'app') });
  const offers = recipeOptions.state.status === 'ready' ? recipeOptions.state.options : null;
  const facts = describeMachineSetup(props.setup).filter((fact) =>
    fact.id !== 'setup-items' && fact.id !== 'setup-script' && fact.id !== 'setup-toolchain');
  const commandLines = machineSetupScriptCommandLines(props.setup?.scripts);
  const toolchainLines = machineSetupToolchainFileLines(props.setup?.toolchain);
  const setupExtras = facts.length + (commandLines.length ? 1 : 0) + toolchainLines.length;
  const total = items.length + setupExtras;
  if (total === 0 && !props.onEdit) return null;
  const setupGroups = setupExtras && !groups.some((group) => group.kind === 'setupRecipe')
    ? [{ kind: 'setupRecipe' as const, rows: [] }, ...groups] : groups;
  const edit = props.onEdit ? <SectionActionButton testID={`${props.testID}.edit`} icon="pencil-simple"
    title={t('machinePresets.editSetup')} onPress={props.onEdit} /> : undefined;
  const rowsOf = (group: (typeof setupGroups)[number]) => {
    const extras = group.kind === 'setupRecipe' ? setupExtras : 0;
    return (
      <>
        {group.rows.map(({ item, index }) => {
          const read = machineSetupItemReadRow(item, machineSetupItemPresentation(item, offers));
          return <Item key={`${item.kind}:${index}:${read.title}`} testID={`${props.testID}.item.${index}`} {...read}
            subtitleLines={0} mode="info" showChevron={false} />;
        })}
        {extras && toolchainLines.length ? <MachineSetupChangeGroupRow testID={`${props.testID}.files`} targetCount={0}
          nameOf={String} group={{ kind: 'files', lines: toolchainLines, added: toolchainLines.length, removed: 0 }} /> : null}
        {extras ? facts.map((fact) => <Item key={fact.id} testID={`${props.testID}.${fact.id}`} title={fact.label}
          subtitle={fact.value} subtitleLines={0} mode="info" showChevron={false} />) : null}
        {extras && commandLines.length ? <MachineSetupChangeGroupRow testID={`${props.testID}.script`} targetCount={0}
          nameOf={String} group={{ kind: 'commands', lines: commandLines, added: commandLines.length, removed: 0 }} /> : null}
      </>
    );
  };
  // One kind of setup is one section: its rows sit under the page's own heading, never under a second one.
  const [only] = setupGroups;
  if (setupGroups.length === 1 && only) return (
    <ItemGroup testID={props.testID} title={t('machinePresets.setup.itemsTitle')}
      titleAccessory={<ManagedSectionCount count={total} />} action={edit}>
      {rowsOf(only)}
    </ItemGroup>
  );
  return (
    <>
      {/* The total and the apply order speak only across several kinds. */}
      <ItemGroup testID={props.testID} title={t('machinePresets.setup.itemsTitle')}
        titleAccessory={setupGroups.length > 1 ? <ManagedSectionCount count={total} /> : undefined}
        description={total === 0 ? t('machinePresets.setup.itemsEmpty') : setupGroups.length > 1 ? t('machinePresets.setup.itemsOrder') : undefined}
        action={edit} surface="none">{null}</ItemGroup>
      {setupGroups.map((group) => (
        <ItemGroup key={group.kind} testID={`${props.testID}.${group.kind}`} title={t(MACHINE_SETUP_ITEM_GROUP_TITLE[group.kind])}
          titleAccessory={<ManagedSectionCount count={group.rows.length + (group.kind === 'setupRecipe' ? setupExtras : 0)} />}>
          {rowsOf(group)}
        </ItemGroup>
      ))}
    </>
  );
}
