import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { HostedWorkflowCustodyGroup } from '@/components/automations/settings/HostedWorkflowCustodySection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemList } from '@/components/ui/lists/ItemList';
import { HostedDataViewScheduleFields, initialHostedScheduleDelivery, type HostedScheduleDeliveryDraft } from '@/components/workflows/triggers/HostedDataViewScheduleFields';
import { ScheduleLimitPause } from '@/components/workflows/triggers/ScheduleLimitPause';
import { ScheduleSpendingLimit, type ScheduleLimit } from '@/components/workflows/triggers/ScheduleSpendingLimit';
import { useProposedScheduleOccurrence } from '@/components/workflows/triggers/useProposedScheduleOccurrence';
import { DeploymentPushTriggerFields } from '@/components/workflows/triggers/DeploymentPushTriggerFields';
import { namesExactDeploymentBranch } from '@/components/workflows/triggers/deploymentPushSetup';
import { TriggerPopover } from '@/components/workflows/triggers/TriggerPopover';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { TriggerTurnOffPendingCard } from '@/components/workflows/triggers/TriggerTurnOffPendingCard';
import { NewSessionAutomationStatusLine } from '@/components/sessions/new/components/NewSessionAutomationStatusLine';
import { readHostedWorkflowChoice, readUnheldTriggerCustody, TriggerArmCustodyRow, TriggerCustodyItem } from '@/components/workflows/triggers/TriggerArmCustodyRow';
import type { HostedWorkflowCustody } from '@/components/automations/settings/useHostedWorkflowCustody';
import type { AutomationArmingPlacementV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { buildTriggerDefinition, type TriggerFormValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { t } from '@/text';
import { WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { firstMonthlySpendingLimit } from '@/components/sessions/stayInCharge/spendingLimitTerms';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';

const noopAsync = async () => {};
const noop = () => {};

type CustodyScene = 'custody-hosted' | 'custody-off' | 'custody-home-off' | 'custody-checking' | 'custody-unreadable' | 'custody-save-failed' | 'custody-unfinished' | 'custody-home' | 'custody-own' | 'custody-team' | 'custody-channels';
type DeliveryScene = 'alert' | 'digest';
type LimitScene = 'limit-none' | 'limit' | 'limit-paused';
/** Deploy on push with a key shared with the Team; `push-team-unsigned` is a GitLab that can't sign its pushes. */
const PUSH_SCENES = ['push-team', 'push-team-unsigned'] as const;
type SavedScene = 'daily' | 'monthly' | 'hourly' | LimitScene | 'pull-request' | 'turn-off-pending';
/** A saved trigger that nothing holds, and what New Session says before Create. */
const UNHELD_SCENES = ['not-held', 'not-held-failed', 'not-held-app', 'new-session-off', 'new-session-home-off', 'new-session-created'] as const;
/** The same choice on Run settings. */
const RUN_SETTINGS_SCENES = ['run-settings-off', 'run-settings-on', 'run-settings-home', 'run-settings-fingerprint', 'run-settings-checking', 'run-settings-unreadable', 'run-settings-save-failed', 'run-settings-unfinished'] as const;
export type TriggerPopoverSpecimenScene = SavedScene | 'new' | DeliveryScene | CustodyScene | typeof UNHELD_SCENES[number] | typeof RUN_SETTINGS_SCENES[number] | typeof PUSH_SCENES[number];
type Scene = TriggerPopoverSpecimenScene;

/** The placement each custody scene stands for; Home's shared placement check picks the custody. */
const CUSTODY_PLACEMENTS: Readonly<Record<CustodyScene, AutomationArmingPlacementV1>> = {
  'custody-hosted': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-home': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-off': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-home-off': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-checking': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-unreadable': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-unfinished': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-save-failed': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-own': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me', controllerAccountId: 'me' },
  'custody-team': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'team-owner', controllerAccountId: 'team-owner' },
  'custody-channels': { kind: 'scheduled-data-view' },
};

/** What the Account chose in each scene; a scene not named here has allowed it. */
const CUSTODY_CHOICES: Readonly<Partial<Record<Scene, HostedWorkflowCustody['choice']>>> = {
  'custody-off': 'off',
  'new-session-off': 'off',
  'new-session-home-off': 'off',
  'custody-home-off': 'off',
  'custody-checking': 'loading',
  'custody-unreadable': 'unreadable',
  'custody-save-failed': 'off',
  'custody-unfinished': 'unfinished',
  'run-settings-off': 'off',
  'run-settings-home': 'off',
  'run-settings-checking': 'loading',
  'run-settings-unreadable': 'unreadable',
  'run-settings-save-failed': 'off',
  'run-settings-unfinished': 'unfinished',
};

/** Pressing Allow in an off scene stores it here, so the row shows what it says next. */
function useSpecimenCustody(scene: Scene): HostedWorkflowCustody {
  const [choice, setChoice] = React.useState<HostedWorkflowCustody['choice']>(CUSTODY_CHOICES[scene] ?? 'on');
  return {
    choice, saving: false, saveFailed: scene.endsWith('save-failed'), retry: noop,
    change: async enabled => { setChoice(enabled ? 'on' : 'off'); return true; },
  };
}

export function isTriggerPopoverSpecimenScene(value: string | undefined): value is Scene {
  return value === 'new' || (value !== undefined && value in FORMS) || value === 'alert' || value === 'digest' || (value !== undefined && (value in CUSTODY_PLACEMENTS || UNHELD_SCENES.some(scene => scene === value) || RUN_SETTINGS_SCENES.some(scene => scene === value) || PUSH_SCENES.some(scene => scene === value)));
}

/** Approval profiles chosen around a pull request trigger: an id, or null for the person's own settings. */
type SpecimenApprovals = Readonly<Partial<Record<'profile' | 'set' | 'workflow', string | null>>>;

function pullRequestForm({ profile, workflow }: SpecimenApprovals): TriggerFormValue {
  return {
    ...PULL_REQUEST_FORM,
    when: { ...PULL_REQUEST_FORM.when, ...(profile === undefined ? {} : { defaultApprovalProfileId: profile }) },
    ...(workflow === undefined ? {} : { then: { kind: 'kept' as const, inputs: {},
      target: { kind: 'inline' as const, definition: createWorkflowDefinitionFixture({ defaults: { approvalProfileId: workflow } }) } } }),
  };
}

const PULL_REQUEST_FORM = {
  enabled: true,
  when: { kind: 'prComment', pullRequest: { repository: 'happier-dev/happier', number: 1482 } },
  then: { kind: 'notifyMe', title: 'Review comment', message: 'Someone commented on the pull request.', channels: [] },
} as const satisfies TriggerFormValue;

const DAILY_FORM = {
  enabled: true,
  when: {
    kind: 'schedule',
    schedule: { repeat: 'daily', hour: 2, minute: 0, day: 1 },
    expression: '0 2 * * *',
    timezone: 'Europe/Zurich',
  },
  then: {
    kind: 'notifyMe',
    title: 'Nightly release check',
    message: 'The release build finished.',
    channels: [],
  },
} as const satisfies TriggerFormValue;

const MONTHLY_FORM = {
  enabled: true,
  when: {
    kind: 'schedule',
    schedule: { repeat: 'monthlyWeekday', ordinal: 'first', hour: 9, minute: 0, day: 1 },
    expression: '0 9 * * 1#1',
    timezone: 'Europe/Zurich',
  },
  then: {
    kind: 'notifyMe',
    title: 'Marketing report',
    message: 'Last month is ready to read.',
    channels: [],
  },
} as const satisfies TriggerFormValue;

/** A schedule whose monthly limit was reached: it rests until the first of the next month. */
function limitPausedSet(limit: ScheduleLimit): WorkflowTriggerSetV1 {
  const now = new Date();
  const until = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  return WorkflowTriggerSetV1Schema.parse({ automationId: 'marketing', revision: 1, enabled: true, health: 'available',
    triggers: [{ id: 'monthly-report', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule', triggerDefinitionEnvelope: null, nextRunAt: until,
      pausedUntil: until, pauseSource: 'spending_limit', schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1#1', everyMs: null, timezone: 'Europe/Zurich' } }],
    context: { executionTarget: { kind: 'session' }, spendingLimits: { 'monthly-report': limit } } });
}

const FORMS: Readonly<Record<SavedScene, TriggerFormValue>> = {
  'limit-none': MONTHLY_FORM,
  limit: MONTHLY_FORM,
  'limit-paused': MONTHLY_FORM,
  'pull-request': PULL_REQUEST_FORM,
  daily: DAILY_FORM,
  monthly: MONTHLY_FORM,
  'turn-off-pending': DAILY_FORM,
  hourly: {
    enabled: true,
    when: {
      kind: 'schedule',
      schedule: { repeat: 'hourly', hour: 9, minute: 54, day: 1 },
      expression: '54 * * * *',
      timezone: 'Europe/Zurich',
    },
    then: {
      kind: 'notifyMe',
      title: 'Inbox sweep',
      message: 'Anything new that needs me?',
      channels: [],
    },
  },
};

/**
 * Dev-only: the real trigger popover on a saved Account schedule (`?scene=daily|monthly|hourly|new`, with a monthly spending limit `limit-none|limit|limit-paused`), a pull request
 * trigger (`?scene=turn-off-pending` is a set whose turning off isn't confirmed yet; `?scene=pull-request`, with the approval profile chosen on it in `profile`, on its set in `set` and on its
 * workflow in `workflow`; `settings` is the person's own settings, any other value a profile's id), a scheduled
 * saved View that sends an alert or a digest (`?scene=alert|digest`, lab data-views v6 and v8), or a new trigger
 * with its unattended custody row (`?scene=custody-hosted|custody-home|custody-own|custody-team|custody-channels`; `custody-home` is a self-hosted Home;
 * `custody-off|custody-home-off|custody-checking|custody-unreadable|custody-save-failed|custody-unfinished` are the Account's choice),
 * or the same choice on Run settings (`?scene=run-settings-off|-on|-home|-fingerprint|-checking|-unreadable|-save-failed|-unfinished`), anchored
 * (`?scene=not-held|not-held-failed` is a saved trigger whose start nothing holds, `not-held-app` one that only the App on a phone can
 * renew; `?scene=new-session-off|new-session-home-off` is New Session's line before Create and `new-session-created` after it), or Deploy on push with a
 * key shared with the Team (`?scene=push-team|push-team-unsigned`), under a button the way a Library row anchors it. Never linked from product surfaces.
 */
export function TriggerPopoverSpecimen(props: Readonly<{ scene: Scene; approvals?: SpecimenApprovals }>) {
  const anchorRef = React.useRef<View>(null);
  const [open, setOpen] = React.useState(true);
  // The Account host's Runs on row, on this Account's real Machines (AccountTriggersSection).
  const [project, setProject] = React.useState<WorkflowRunsOnTargetV1 | null>(null);
  const [delivery, setDelivery] = React.useState<HostedScheduleDeliveryDraft>(
    { ...initialHostedScheduleDelivery, ...(props.scene === 'alert' || props.scene === 'digest' ? { outcome: props.scene } : {}) });
  const sends = props.scene === 'alert' || props.scene === 'digest';
  const custody = useSpecimenCustody(props.scene);
  const [limit, setLimit] = React.useState(() => props.scene === 'limit-none' ? null
    : firstMonthlySpendingLimit('money_billed', -new Date().getTimezoneOffset()));
  // The limit as saved: with an Account signed in, Options asks its Home what the schedule used, else says it can't be read.
  const [savedLimit] = React.useState(limit);
  const pausedSet = props.scene === 'limit-paused' && limit ? limitPausedSet(limit) : null;
  const approvals = props.approvals ?? {};
  const [saved] = React.useState(() => props.scene === 'pull-request' ? pullRequestForm(approvals)
    : props.scene in FORMS ? FORMS[props.scene as SavedScene] : props.scene.startsWith('not-held') ? DAILY_FORM : null);
  const pullRequest = saved?.when.kind === 'prComment';
  // The next time is the schedule's own, as its Home works it out; a paused one has none.
  const savedTrigger = saved?.when.kind === 'schedule' && props.scene !== 'limit-paused'
    ? buildTriggerDefinition({ when: saved.when, enabled: true, sessionId: null }) : null;
  const next = useProposedScheduleOccurrence(savedTrigger?.kind === 'schedule' ? savedTrigger.schedule : null);
  // The approval profiles are this Account's own, as in the Account's trigger list.
  const account = useServerCredentialAccountScopeBinding(useActiveServerAccountScope()?.serverId);
  const placement = props.scene in CUSTODY_PLACEMENTS ? CUSTODY_PLACEMENTS[props.scene as CustodyScene] : null;
  if (props.scene === 'new-session-created') return (
    <View style={styles.page}>
      <NewSessionAutomationStatusLine status={{ kind: 'created', when: t('workflows.triggers.composerSentence.everyDay'), startsFromYourDevices: true }}
        onOpen={noop} onRunNow={noop} onDismiss={noop} />
    </View>
  );
  if (props.scene.startsWith('new-session')) {
    const homeServerUrl = props.scene === 'new-session-home-off' ? 'https://home.example.test' : HAPPIER_CLOUD_ORIGIN;
    return (
      <View style={styles.page}>
        <NewSessionAutomationStatusLine status={{ kind: 'unattended', custody: readHostedWorkflowChoice(custody, homeServerUrl) }} />
      </View>
    );
  }
  if (props.scene.startsWith('run-settings')) {
    return (
      <ItemList>
        <HostedWorkflowCustodyGroup custody={custody}
          homeServerUrl={props.scene === 'run-settings-home' || props.scene === 'run-settings-fingerprint' ? 'https://home.example.test' : HAPPIER_CLOUD_ORIGIN}
          brokerDigest={props.scene === 'run-settings-fingerprint' ? 'sha256:4f1c9ab2e07d5836c1a4f0927be3d85a' : null} />
      </ItemList>
    );
  }
  if (PUSH_SCENES.some(scene => scene === props.scene)) return <PushTeamSpecimen unsigned={props.scene === 'push-team-unsigned'} />;
  return (
    <View style={styles.page} testID="trigger-popover-specimen">
      <View ref={anchorRef} collapsable={false} style={styles.anchor}>
        <RoundButton
          size="small"
          display="secondary"
          title={t('common.open')}
          onPress={() => setOpen(true)}
        />
      </View>
      {open ? (
        <TriggerPopover
          testID="trigger-popover-specimen-popover"
          anchorRef={anchorRef}
          onRequestClose={() => setOpen(false)}
          whenKinds={pullRequest ? ['prComment', 'ciFailed'] : ['schedule', 'pluginEvent']}
          sessionId={null}
          {...(pullRequest ? { accountLifetime: account.binding } : {})}
          {...(approvals.set === undefined ? {} : { triggerSet: { approvalProfileId: approvals.set, approvalProfileChosen: true as const } })}
          initial={saved}
          {...(saved === null
            ? {}
            : {
                savedNextRunAt: next?.status === 'ready' ? next.nextRunAt : null,
                onHistory: noop,
                onToggleEnabled: { enabled: true, onPress: noop },
                onDelete: noopAsync,
              })}
          afterRows={props.scene.startsWith('limit') ? when => <ScheduleSpendingLimit testID="trigger-popover-specimen" when={when} limit={limit} onChange={setLimit}
            usageSource={savedLimit ? { automationId: 'marketing', triggerId: 'monthly-report', savedLimit } : undefined} /> : undefined}
          workflowOptions={[]}
          hostComplete={project !== null}
          showThen={!sends}
          setRows={sends ? (
            <HostedDataViewScheduleFields lifetime={null} artifactId="dev-checkout-conversion" draft={delivery} onChange={setDelivery} />
          ) : (
            <>
              {pausedSet ? <ScheduleLimitPause testID="trigger-popover-specimen-limit-pause" set={pausedSet}
                triggerId={pausedSet.triggers[0]!.id} accountLifetime={null} /> : null}
              {props.scene === 'turn-off-pending' ? <TriggerTurnOffPendingCard testID="trigger-popover-specimen-turn-off-pending"
                set={{ automationId: 'nightly', revision: 1, enabled: false, health: 'available', triggers: [] }} accountLifetime={null} /> : null}
              <TriggerRunsOnRow
                testID="trigger-popover-specimen-runs-on"
                target={project}
                onChange={setProject}
                description={t('workflows.triggers.editor.runsOnAccountDescription')}
              />
              {props.scene.startsWith('not-held') ? <TriggerCustodyItem testID="trigger-popover-specimen-custody" custody={readUnheldTriggerCustody({
                saving: false, problem: props.scene === 'not-held-failed' ? t('workflows.triggers.custody.optIn.saveFailed') : null, save: noopAsync }, t('workflows.triggers.custody.heldByHappierDescription'), props.scene === 'not-held-app')} /> : null}
              {placement ? <TriggerArmCustodyRow testID="trigger-popover-specimen-custody" placement={placement}
                hostedWorkflowCustody={custody}
                homeServerUrl={props.scene.startsWith('custody-home') ? 'https://home.example.test' : HAPPIER_CLOUD_ORIGIN} /> : null}
            </>
          )}
          machineId={null}
          onSubmit={noopAsync}
        />
      ) : null}
    </View>
  );
}

const PUSH_SOURCE = {
  kind: 'pluginEvent', enabled: true, eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' },
  sourceInstanceId: 'github:repository:123', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'acme/widgets', filter: null, maximumObservationAgeMs: null,
  observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { machineId: 'home', materializationId: 'github', pluginId: 'happier.scm.forge.github' } },
} as const;

function PushTeamSpecimen({ unsigned }: Readonly<{ unsigned: boolean }>) {
  const anchorRef = React.useRef<View>(null);
  const [branch, setBranch] = React.useState('');
  return (
    <View style={styles.page} testID="trigger-popover-specimen">
      <View ref={anchorRef} collapsable={false} style={styles.anchor} />
      <TriggerPopover testID="trigger-popover-specimen-popover" anchorRef={anchorRef} onRequestClose={noop}
        newTitle={t('workflows.examples.deployOnPush.title')} initial={null} initialWhen={{ kind: 'pluginEvent', value: PUSH_SOURCE }}
        fixedEventSource whenKinds={['pluginEvent']} sessionId={null} showThen={false} workflowOptions={[]} machineId={null}
        hostComplete={!unsigned && namesExactDeploymentBranch(branch)}
        afterRows={() => <DeploymentPushTriggerFields teamKey branch={branch} onBranchChange={setBranch} approval="automatic" inherited
          askOnlyReason={unsigned ? t('projects.deployments.overviewStatus.pushTeamKey.unsigned') : undefined}
          onApprovalChange={noop} environment={null} source={PUSH_SOURCE} />}
        onSubmit={noopAsync} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    backgroundColor: theme.colors.surface.base,
    padding: theme.space.s16,
  },
  anchor: { alignSelf: 'flex-end', marginRight: theme.space.s16 * 6 },
}));
