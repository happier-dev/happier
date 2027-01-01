import * as React from 'react';
import { resolveRoleRunsAsKindV1, type RoleArtifactV1, type RoleEngineV1, type RoleRunsAsV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

import { describeRoleRunsAs, describeRoleWorkspaceWrites } from '@/components/roles/catalog/rolePresentation';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { t } from '@/text';

export type RoleRuntimeChoices = Pick<RoleArtifactV1, 'engine' | 'runsAs' | 'workspaceWrites' | 'secondOpinion' | 'canDelegateToOtherRoles'>;

const WORKSPACE_WRITES_BY_CHOICE = { never: 'deny', ask: 'ask', yes: 'allow' } as const;

/** "How it runs" (lab `settings:a`): what a role runs on and the most it may do, on its page and while a new one is written. */
export function RoleHowItRuns(props: Readonly<{
  testIDPrefix: string;
  /** What the role runs with now, a reader's own changes included. */
  role: RoleRuntimeChoices;
  /** The stored values an edit starts from. */
  engine: RoleEngineV1 | undefined;
  onChange: (patch: Partial<RoleRuntimeChoices>) => unknown;
  serverId?: string | null;
  migratedFromV0_2?: boolean;
  /** A role being written says when its own agent counts, before one is chosen. */
  isNew?: boolean;
}>) {
  const { testIDPrefix, role, onChange, migratedFromV0_2 } = props;
  const engine = useRoleEnginePresentation(props.serverId, { namesDefault: false })(role.engine);
  return (
    <ItemGroup title={t('roles.settings.howItRunsTitle')}>
      <Item
        testID={`${testIDPrefix}.engine`}
        title={t('profilesPage.agentSection')}
        subtitle={
          engine.unavailable && role.engine
            ? t('roles.settings.engineUnavailable')
            : migratedFromV0_2 && !role.engine
              ? t('roles.settings.engineChooseMigrated')
              : role.engine || props.isNew ? t('roles.settings.engineDescription') : undefined
        }
        accessoryLayout="adaptive"
        showChevron={false}
        rightElement={
          <RoleEngineField
            testID={`${testIDPrefix}.engine.field`}
            engine={props.engine}
            serverId={props.serverId}
            label={engine.label}
            emptyLabel={t('roles.settings.engineYourPick')}
            leading={engine.icon}
            pending={engine.pending}
            onChange={(next: RoleEngineV1) => {
              onChange({ engine: next });
            }}
          />
        }
      />
      <SegmentedChoiceItem<keyof typeof WORKSPACE_WRITES_BY_CHOICE>
        testIDPrefix={`${testIDPrefix}.changesFiles`}
        title={t('roles.settings.changeFilesTitle')}
        subtitle={t('roles.settings.changeFilesDescription')}
        value={role.workspaceWrites === 'deny' ? 'never' : role.workspaceWrites === 'ask' ? 'ask' : 'yes'}
        options={[
          { id: 'never', label: describeRoleWorkspaceWrites('deny') },
          { id: 'ask', label: describeRoleWorkspaceWrites('ask') },
          { id: 'yes', label: describeRoleWorkspaceWrites('allow') },
        ]}
        onChange={(choice) => {
          onChange({ workspaceWrites: WORKSPACE_WRITES_BY_CHOICE[choice] });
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
    </ItemGroup>
  );
}

/** "Advanced": what a role rarely needs changed, last on its page. */
export function RoleAdvanced(props: Readonly<{
  testIDPrefix: string;
  role: RoleRuntimeChoices;
  /** The stored value an edit starts from. */
  runsAs: RoleRunsAsV1;
  onChange: (patch: Partial<RoleRuntimeChoices>) => unknown;
  orchestrator?: boolean;
  /** Rows only a saved role has. */
  children?: React.ReactNode;
}>) {
  const { testIDPrefix, role, onChange, orchestrator } = props;
  return (
    <ItemGroup title={t('roles.settings.advancedTitle')}>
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
      {props.children}
    </ItemGroup>
  );
}
