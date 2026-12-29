import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceIdentityV1';

import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { DEPLOYMENT_PROJECT_SEARCH_FROM, type DeploymentProjectChoiceModel } from './DeploymentProjectChoice';

/**
 * A personal app's content is sealed with its owner's key, which someone else's Machine never holds; a Team's app is
 * sealed for the Team. An Account without end-to-end encryption has no such limit.
 */
export function useSharedMachineStops(input: Readonly<{
  lifetime: ServerAccountScopeLifetime | null | undefined;
  machine: Readonly<{ isShared?: boolean }> | null | undefined;
  /** Whose Project the app goes in; null while none is chosen. */
  owner: ProjectSourceOwnerV1 | null | undefined;
}>): boolean {
  const personal = input.machine?.isShared === true && input.owner?.kind === 'account';
  const mode = useAccountEncryptionMode({ binding: input.lifetime, enabled: personal });
  return personal && mode === 'e2ee';
}

/** Its own bare section, said once after the Machine it is about and before anything is sent. Neither way on touches what is already filled in. */
export function DeploymentSharedMachineStop(props: Readonly<{
  testID: string;
  machine: string;
  ownMachine: Readonly<{ name: string; onUse: () => void }> | null;
  onAddMachine: () => void;
  projectChoice?: DeploymentProjectChoiceModel | null;
}>) {
  return (
    <ItemGroup testID={props.testID} surface="none" header="none">
      <SurfaceStateCard size="line" kind="unavailable" iconName="lock" accessibilitySemantics="status"
        title={t('newApp.deploy.sharedMachine.title', { machine: props.machine })} />
      <BareSectionContent>
        <View style={styles.ways}>
          {props.ownMachine ? <TextLinkButton testID={`${props.testID}.ownMachine`} tone="strong" size="meta"
            label={t('newApp.deploy.sharedMachine.useMachine', { machine: props.ownMachine.name })} onPress={props.ownMachine.onUse} />
            : <TextLinkButton testID={`${props.testID}.addMachine`} tone="strong" size="meta"
              label={t('newApp.auto.addMachine')} onPress={props.onAddMachine} />}
          {props.projectChoice && !props.projectChoice.fixed
            ? <DeploymentTeamProjectLink model={props.projectChoice} testID={`${props.testID}.team`} /> : null}
        </View>
      </BareSectionContent>
    </ItemGroup>
  );
}

/**
 * The way from a personal Project to a Team's: the Team Projects the person manages, and a new one in each of those
 * Teams. It answers the same Project choice, so a new Project keeps its name.
 */
function DeploymentTeamProjectLink(props: Readonly<{ model: DeploymentProjectChoiceModel; testID: string }>) {
  const { model } = props;
  const [open, setOpen] = React.useState(false);
  const { demandTeams } = model;
  React.useEffect(() => { demandTeams(); }, [demandTeams]);
  const items = React.useMemo((): DropdownMenuItem[] => [
    ...model.sources.rows.flatMap((row): DropdownMenuItem[] => {
      const { owner } = row;
      const team = owner.kind === 'team' ? model.creatableTeams.find((entry) => entry.id === owner.teamId) : undefined;
      return team ? [{ id: row.id, title: row.name, subtitle: team.name }] : [];
    }),
    ...model.creatableTeams.map((team): DropdownMenuItem => ({ id: `team:${team.id}`,
      title: t('newApp.deploy.sharedMachine.newTeamProject', { team: team.name }) })),
  ], [model.creatableTeams, model.sources.rows]);
  if (items.length === 0) return null;
  return <DropdownMenu testID={props.testID} open={open} onOpenChange={setOpen} items={items} selectedId={null}
    search={items.length > DEPLOYMENT_PROJECT_SEARCH_FROM} matchTriggerWidth={false}
    onSelect={(id) => {
      setOpen(false);
      if (id.startsWith('team:')) { model.setNewProject(true); model.setSourceId(null); model.setOwnerId(id); }
      else { model.setNewProject(false); model.setSourceId(id); }
    }}
    trigger={({ toggle }) => <TextLinkButton testID={`${props.testID}.trigger`} label={t('newApp.deploy.sharedMachine.chooseTeamProject')}
      tone="strong" size="meta" expanded={open} onPress={toggle} />} />;
}

const styles = StyleSheet.create((theme) => ({
  ways: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
}));
