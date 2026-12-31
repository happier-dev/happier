import * as React from 'react';
import { resolveRoleRunsAsKindV1, type RoleArtifactV1, type RoleEngineV1, type RoleRunsAsV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

import { describeRoleRunsAs } from '@/components/roles/catalog/rolePresentation';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { t } from '@/text';

export type RoleRuntimeChoices = Pick<RoleArtifactV1, 'engine' | 'runsAs' | 'workspaceWrites' | 'secondOpinion' | 'canDelegateToOtherRoles'>;

/** "How it runs": the same choices on a role's page and while a new one is written. */
export function RoleHowItRuns(props: Readonly<{
  testIDPrefix: string;
  /** What the role runs with now, a reader's own changes included. */
  role: RoleRuntimeChoices;
  /** The stored values an edit starts from. */
  engine: RoleEngineV1 | undefined;
  runsAs: RoleRunsAsV1;
  onChange: (patch: Partial<RoleRuntimeChoices>) => unknown;
  serverId?: string | null;
  orchestrator?: boolean;
  migratedFromV0_2?: boolean;
  /** Rows of this section only a saved role has. */
  children?: React.ReactNode;
}>) {
  const { testIDPrefix, role, onChange, orchestrator, migratedFromV0_2 } = props;
  const engine = useRoleEnginePresentation(props.serverId)(role.engine);
  return (
    <ItemGroup title={t('roles.settings.howItRunsTitle')}>
      <Item
        testID={`${testIDPrefix}.engine`}
        title={t('roles.settings.engineTitle')}
        subtitle={
          engine.unavailable && role.engine
            ? t('roles.settings.engineUnavailable')
            : role.engine
              ? t('roles.settings.engineDescription')
              : migratedFromV0_2
                ? t('roles.settings.engineChooseMigrated')
                : t('roles.settings.engineFollowsDefault')
        }
        accessoryLayout="adaptive"
        showChevron={false}
        rightElement={
          <RoleEngineField
            testID={`${testIDPrefix}.engine.field`}
            engine={props.engine}
            serverId={props.serverId}
            label={engine.label}
            leading={engine.icon}
            pending={engine.pending}
            onChange={(next: RoleEngineV1) => {
              onChange({ engine: next });
            }}
          />
        }
      />
      {orchestrator ? (
        // An orchestrator is the session it is switched on in: there is no runs-as to choose.
        <Item
          testID={`${testIDPrefix}.runsAs`}
          title={t('roles.settings.runsAsTitle')}
          subtitle={t('roles.settings.runsAsOrchestratorDescription')}
          detail={t('roles.settings.runsAsThisSession')}
          detailTestID={`${testIDPrefix}.runsAs.thisSession`}
          showChevron={false}
        />
      ) : <SegmentedChoiceItem<'session' | 'background_run'>
        testIDPrefix={`${testIDPrefix}.runsAs`}
        title={t('roles.settings.runsAsTitle')}
        value={role.runsAs.kind}
        options={[
          {
            id: 'session',
            label: describeRoleRunsAs('session'),
            description: t('roles.settings.runsAsSessionDescription'),
          },
          {
            id: 'background_run',
            label: describeRoleRunsAs('background_run'),
            description: t('roles.settings.runsAsBackgroundDescription'),
          },
        ]}
        onChange={(kind) => {
          const runsAs: RoleRunsAsV1 =
            resolveRoleRunsAsKindV1(kind, props.runsAs);
          onChange({ runsAs });
        }}
      />}
      <Item
        testID={`${testIDPrefix}.handsOff`}
        title={t('roles.settings.handsOffTitle')}
        subtitle={t('roles.settings.handsOffDescription')}
        showChevron={false}
        rightElement={
          <Switch
            value={role.workspaceWrites === 'deny'}
            onValueChange={(on) => {
              onChange({ workspaceWrites: on ? 'deny' : 'allow' });
            }}
          />
        }
      />
      <SegmentedChoiceItem<'off' | 'encouraged'>
        testIDPrefix={`${testIDPrefix}.secondOpinion`}
        title={t('roles.settings.secondOpinionTitle')}
        subtitle={t('roles.settings.secondOpinionDescription')}
        value={role.secondOpinion}
        options={[
          { id: 'off', label: t('roles.settings.secondOpinionOff') },
          {
            id: 'encouraged',
            label: t('roles.settings.secondOpinionEncouraged'),
          },
        ]}
        onChange={(secondOpinion) => {
          onChange({ secondOpinion });
        }}
      />
      <Item
        testID={`${testIDPrefix}.canDelegateToOtherRoles`}
        title={t('roles.settings.canDelegateToOtherRolesTitle')}
        subtitle={t('roles.settings.canDelegateToOtherRolesDescription')}
        showChevron={false}
        rightElement={
          <Switch
            value={role.canDelegateToOtherRoles === true}
            onValueChange={(canDelegateToOtherRoles) => {
              onChange({ canDelegateToOtherRoles });
            }}
          />
        }
      />
      {props.children}
    </ItemGroup>
  );
}
