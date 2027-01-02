import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import {
  readAutomationArmingKindV1,
  type AutomationArmingPlacementV1,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { AutomationArmingReadbackV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { readSessionProjectFilesCopySourceOperandV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';

import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { createOwnAgentVersionSourceV1, readKeptAccountsStateV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { readHeldWorkflowSetupRefusalV1, readWorkflowSessionContentPlacementRefusalV1 } from '@happier-dev/protocol/workflows/workflowSessionContentPlacementV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useHostedWorkflowCustody, type HostedWorkflowCustody } from '@/components/automations/settings/useHostedWorkflowCustody';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { readHomeRunnableProviderAccount } from '@/components/settings/machines/managed/managedProvisionerKind';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { useCloudRunsEndedByEncryption } from '@/components/settings/machines/managed/usePresetsWithoutCloudRuns';
import { machinePresetCollectionHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider, type SurfaceFreshnessAction } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Item } from '@/components/ui/lists/Item';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { saveUnheldTriggerSet } from '@/sync/domains/workflows/workflowTriggerActions';
import { workflowBlockCardName, workflowFailingStepName } from '@/sync/domains/workflows/workflowBlockLabel';
import { projectPresetArmingPlacement, type PendingDeviceArmingPlacement } from '@/sync/domains/workflows/triggerArmingCustody';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useProfile, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { getAcpCatalogSnapshot, subscribeAcpCatalogSnapshots } from '@/sync/store/settings/acpCatalogSnapshot';
import { getSavedSecretCatalogSnapshot, subscribeSavedSecretCatalogSnapshots } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import type { TranslationKeyNoParams } from '@/text/i18n';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { WorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { formatRequesterRunsOn } from '@/components/machines/managed/requesterDisclosureNotice';
import { useWorkflowRequesterDisclosure } from '../presentation/WorkflowRequesterDisclosure';
import { publishWorkflowTriggerPostWriteFailure } from '../presentation/workflowPostWriteNotice';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { readWorkflowRunMachineId } from '@/sync/domains/workflows/workflowProjectTarget';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { readHeldWorkflowSteps, useHeldWorkflowSignIns } from './useHeldWorkflowSignIns';

type ArmKind = NonNullable<ReturnType<typeof readAutomationArmingKindV1>>;
type CustodyCopy = Readonly<{ value: TranslationKeyNoParams; description: TranslationKeyNoParams }>;

const DEVICE_COPY = {
  'personal-device': {
    value: 'workflows.triggers.custody.ownComputers',
    description: 'workflows.triggers.custody.ownComputersDescription',
  },
  'team-device': {
    value: 'workflows.triggers.custody.teamComputer',
    description: 'workflows.triggers.custody.refusals.presetManagedByOtherMember',
  },
} as const satisfies Record<Extract<ArmKind, `${string}-device`>, CustodyCopy>;

const HELD_BY_HAPPIER = {
  value: 'workflows.triggers.custody.heldByHappier',
  description: 'workflows.triggers.custody.heldByHappierDescription',
} as const satisfies CustodyCopy;

/** On a self-hosted Home, Happier holds nothing: the Home and whoever runs it do. */
const HELD_BY_THIS_HOME = {
  value: 'workflows.triggers.custody.heldByThisHome',
  description: 'workflows.triggers.custody.heldByThisHomeDescription',
} as const satisfies CustodyCopy;

/** A Home without a storage keyring (`workflows.hostedEscrow` off) holds nothing, so there is no choice to offer. */
const HOSTED_UNAVAILABLE = {
  value: 'workflows.triggers.custody.hostedUnavailable',
  description: 'workflows.triggers.custody.hostedUnavailableDescription',
} as const satisfies CustodyCopy;

/** Before the save, a controller's custody is unknown: the captured Account decides own or Team when it verifies it. */
const DEVICE_PENDING = {
  value: 'workflows.triggers.custody.presetComputer',
  description: 'workflows.triggers.custody.presetComputerDescription',
} as const satisfies CustodyCopy;

function readCustodyCopy(kind: ArmKind | 'device', homeServerUrl: string): CustodyCopy {
  switch (kind) {
    case 'device':
      return DEVICE_PENDING;
    case 'personal-device':
    case 'team-device':
      return DEVICE_COPY[kind];
    case 'hosted-workflow':
    case 'hosted-channels':
      return isHappierCloudServerUrl(homeServerUrl) ? HELD_BY_HAPPIER : HELD_BY_THIS_HOME;
  }
}

/** The saved arm's kind. Only the Home's own summary says whose computer holds it; a private Broker's arm reads as hosted. */
function readSavedArmKind(arming: AutomationArmingReadbackV1): ArmKind {
  if (arming.kind === 'hosted') return 'hosted-workflow';
  return arming.scope === 'team' ? 'team-device' : 'personal-device';
}

/** What a trigger set says about its custody, and the one thing the person can do about it here. */
export type TriggerCustody = Readonly<{
  value: string;
  description: string;
  /**
   * The Workflow or a Role changed since the save, so runs use the old one; `action` saves it, while nothing else is being edited.
   * `neutral`: nothing is wrong, it only says which of the person's choices runs use. Why its save failed is a `problem` of its own.
   */
  savedOlder?: Readonly<{ notice: string; action?: SurfaceFreshnessAction; tone?: 'neutral' | 'warning'; actionPlacement?: 'after'; problem?: string }>;
  /** A step, its account or the preset's setup certainly can't be used there, so the trigger can't be turned on; the description says which. */
  cannotStart?: true;
  action: Readonly<{ id: 'allow' | 'retry' | 'save' | 'preset'; title: string; loading: boolean; onPress: () => void }> | null;
}>;

/** While the Account has not let its Home hold encrypted Workflows: what it would mean, and the choice. */
export function readHostedWorkflowChoice(custody: HostedWorkflowCustody, homeServerUrl: string): TriggerCustody {
  const { choice, saving, saveFailed, change, retry } = custody;
  const happier = isHappierCloudServerUrl(homeServerUrl);
  const unreadable = choice === 'unreadable';
  const description = choice === 'loading' ? (happier ? 'offer' : 'offerHome')
    : unreadable || choice === 'unfinished' ? choice : happier ? 'offDescription' : 'offDescriptionHome';
  return {
    value: t(`workflows.triggers.custody.optIn.${choice === 'loading' ? 'checking' : unreadable ? 'unreadableValue' : choice === 'unfinished' ? 'unfinishedValue' : 'off'}`),
    description: [t(`workflows.triggers.custody.optIn.${description}`), ...(saveFailed ? [t('workflows.triggers.custody.optIn.saveFailed')] : [])].join('\n'),
    action: choice === 'loading' ? null : {
      id: unreadable ? 'retry' : 'allow',
      title: t(unreadable ? 'common.retry' : 'workflows.triggers.custody.optIn.allow'),
      loading: saving,
      onPress: unreadable ? retry : () => { void change(true); },
    },
  };
}

/**
 * The custody step of saving an enabled unattended trigger: who keeps what the workflow needs while the
 * person is away. The saving Home's service decides who holds a hosted arm. A set with no arm kind has none.
 */
function useTriggerCustody(kind: ArmKind | 'device' | 'hosted-unavailable' | null, homeServerUrl: string, hostedWorkflowCustody: HostedWorkflowCustody, saved: boolean, off = false): TriggerCustody | null {
  if (kind === null) return null;
  // Turning the set off withdraws its arm, so nothing keeps access and nothing runs on its own.
  if (off) return { value: t('workflows.triggers.custody.offState'), description: t('workflows.triggers.custody.offStateDescription'), action: null };
  if (kind === 'hosted-unavailable') return { value: t(HOSTED_UNAVAILABLE.value), description: t(HOSTED_UNAVAILABLE.description), cannotStart: true, action: null };
  const asks = kind === 'hosted-workflow' && !saved;
  if (asks && hostedWorkflowCustody.choice !== 'on') return readHostedWorkflowChoice(hostedWorkflowCustody, homeServerUrl);
  const copy = readCustodyCopy(kind, homeServerUrl);
  // Allowed, now or earlier, but only the save has anything held.
  if (asks) return { value: t('workflows.triggers.custody.optIn.allowed'), description: t(copy.description), action: null };
  // The Home lets no other member's computer start this person's triggers, so nothing is kept there.
  if (kind === 'team-device') return { value: t(copy.value), description: t(copy.description), cannotStart: true, action: null };
  return {
    value: t(copy.value),
    // The arm lasts until it is turned off or the set changes; there is no countdown to show.
    description: `${t(copy.description)}\n${t('workflows.triggers.custody.armedState')}`,
    action: null,
  };
}

/** A saved trigger that is on while nothing holds its start: it says so, and can be saved here as it is. */
export function readUnheldTriggerCustody({ saving, problem, save }: Readonly<{ saving: boolean; problem: string | null; save: () => Promise<void> }>,
  /** Who would keep the access once it is saved. */ holder: string,
  /** Its Broker's key is on the person's phone or tablet, so a Save here can't renew it. */ appRequired = false): TriggerCustody {
  if (appRequired) return { value: t('workflows.triggers.custody.optIn.off'),
    description: t('workflows.triggers.custody.refusals.installedAppRequired'), action: null };
  return {
    value: t('workflows.triggers.custody.optIn.off'),
    // Who keeps it comes first, so that what is wrong now and the Save stand together.
    description: [holder, t('workflows.triggers.custody.refusals.rearmRequired'), ...(problem ? [problem] : [])].join('\n'),
    action: { id: 'save', title: t('common.save'), loading: saving, onPress: () => { void save(); } },
  };
}

/** Saves a set as it is: one that is on while nothing holds its start, or whose start holds an old Role or Workflow. */
function useSaveUnheldTrigger(set: WorkflowTriggerSetV1 | undefined, accountLifetime: ServerAccountScopeLifetime | null | undefined, refreshWorkSettings: boolean) {
  const activeLifetime = useActiveServerAccountScopeLifetime(set !== undefined && !accountLifetime);
  const lifetime = accountLifetime ?? activeLifetime;
  const [state, setState] = React.useState<Readonly<{ saving: boolean; problem: string | null; revision?: number }>>({ saving: false, problem: null });
  const save = React.useCallback(async () => {
    if (!set || !lifetime) return;
    setState({ saving: true, problem: null });
    const problem = await saveUnheldTriggerSet(set, lifetime, refreshWorkSettings ? 'work-settings' : undefined).then(written => {
      if (written) publishWorkflowTriggerPostWriteFailure(written);
      return null;
    }, formatWorkflowProblemMessage);
    setState({ saving: false, problem, revision: set.revision });
  }, [lifetime, refreshWorkSettings, set]);
  // What was refused for one saved version says nothing about a newer one.
  return { saving: state.saving, problem: state.revision === set?.revision ? state.problem : null, save };
}

/** "12 December", or "12 December 2025" outside the current year, in the reader's language. */
function formatSavedDay(at: number): string {
  return formatWithCachedDateTimeFormatter(at, undefined, { day: 'numeric', month: 'long',
    ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}

type TriggerStartDefinition = Pick<WorkflowDefinitionV1, 'blocks' | 'defaults'>;
const STEP_REFUSAL_KEYS = {
  placement_requires_session_machine: 'workflows.problem.placementRequiresSessionMachine',
  placement_cannot_read_private_session_preset: 'workflows.problem.placementCannotReadPrivateSessionPreset',
  placement_cannot_create_deployment_environment: 'workflows.problem.placementCannotCreateDeploymentEnvironment',
  placement_requires_own_computer: 'workflows.problem.placementRequiresOwnComputer',
} as const satisfies Record<NonNullable<ReturnType<typeof readWorkflowSessionContentPlacementRefusalV1>>['code'], TranslationKeyNoParams>;
const SETUP_REFUSAL_KEYS = {
  placement_cannot_open_setup_secrets: 'workflows.problem.placementCannotOpenSetupSecrets',
  placement_cannot_install_setup_apps: 'workflows.problem.placementCannotInstallSetupApps',
} as const satisfies Record<NonNullable<ReturnType<typeof readHeldWorkflowSetupRefusalV1>>, TranslationKeyNoParams>;
const subscribeToNothing = () => () => {};

/** What the Home's own start would refuse in these steps, as a sentence that names the step; `null` when all can run. */
function readStepRefusal(definition: TriggerStartDefinition | undefined, placement: 'restricted' | 'unavailable' = 'restricted'): string | null {
  const refusal = definition && readWorkflowSessionContentPlacementRefusalV1([definition], placement);
  if (!definition || !refusal) return null;
  const block = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).find(candidate => candidate.id === refusal.blockId);
  return [...(block ? [t('workflows.triggers.custody.stepCannotRun', { step: workflowBlockCardName(block) })] : []),
    t(STEP_REFUSAL_KEYS[refusal.code])].join('\n');
}

/** The row for one exact placement. Home's shared placement check (`readAutomationArmingKindV1`) decides the arm kind. */
export function TriggerArmCustodyRow(
  props: Readonly<{
    testID: string;
    placement: AutomationArmingPlacementV1 | PendingDeviceArmingPlacement;
    /** The saving Home's server URL. */
    homeServerUrl: string;
    /** The Account's choice, which a Workflow held by the Home needs. Scheduled deliveries carry their own consent. */
    hostedWorkflowCustody: HostedWorkflowCustody;
  }>,
): React.ReactElement | null {
  const custody = useTriggerCustody(readPlacementKind(props.placement), props.homeServerUrl, props.hostedWorkflowCustody, false);
  return custody ? <TriggerCustodyItem testID={props.testID} custody={custody} /> : null;
}

function readPlacementKind(placement: AutomationArmingPlacementV1 | PendingDeviceArmingPlacement): ArmKind | 'device' | null {
  return placement.kind === 'device' ? 'device' : readAutomationArmingKindV1(placement);
}

/** The custody line as a row. */
export function TriggerCustodyItem(props: Readonly<{ testID: string; custody: TriggerCustody }>): React.ReactElement {
  const { value, description, action } = props.custody;
  return (
    <Item
      testID={props.testID}
      mode="info"
      showChevron={false}
      title={t('workflows.triggers.custody.rowTitle')}
      detail={value}
      subtitle={description}
      subtitleLines={0}
      accessoryLayout="adaptive"
      rightElement={action ? <TriggerCustodyAction testID={props.testID} action={action} /> : undefined}
    />
  );
}

/** What a saved schedule's runs use, with the save that renews it: the same above the canvas's schedule and in its details. */
export function TriggerSavedOlderLine(props: Readonly<{ testID: string; change: NonNullable<TriggerCustody['savedOlder']> }>): React.ReactElement {
  return <SurfaceFreshnessOnSheetProvider>
    <SurfaceFreshnessLine testID={props.testID} tone={props.change.tone ?? 'warning'} reason={props.change.notice} action={props.change.action}
      actionPlacement={props.change.actionPlacement} busy={props.change.action?.busy} />
    {props.change.problem ? <SurfaceFreshnessLine testID={`${props.testID}-problem`} tone="warning" reason={props.change.problem} /> : null}
  </SurfaceFreshnessOnSheetProvider>;
}

/** The choice beside or beneath the custody text, at its own width. */
export function TriggerCustodyAction(props: Readonly<{ testID: string; action: NonNullable<TriggerCustody['action']> }>): React.ReactElement {
  const { id, title, loading, onPress } = props.action;
  return (
    <View style={styles.action}>
      <RoundButton testID={`${props.testID}-${id}`} size="small" display="secondary" title={title} loading={loading} onPress={onPress} />
    </View>
  );
}

const styles = StyleSheet.create({
  action: { flexDirection: 'row' },
});

/**
 * The custody a trigger set that runs on a preset states. The save asks the same placement owner
 * (`projectPresetArmingPlacement`) whether to arm, so what is stated and what the save does agree.
 */
function usePresetCustody(props: Readonly<{
  target: WorkflowRunsOnTargetV1 | null;
  accountLifetime?: ServerAccountScopeLifetime | null;
  /** The schedule form already reads this preset to offer funded provisioning. */
  preset?: OpenedManagedMachinePresetV1 | null;
  /** The saved set's arm, when the shown target is the saved one. */
  arming?: AutomationArmingReadbackV1;
  /** The saved start holds an older version of the Workflow, or of one inside it. */
  outdated?: boolean;
  /** The saved set, whose copy on another person's computer may hold older AI accounts than the person has now. */
  kept?: Parameters<typeof readKeptAccountsStateV1>[0] & Pick<WorkflowTriggerSetV1, 'armedRolesOutdated' | 'triggers' | 'scheduleHolds'>;
  /** The saved set while nothing about it is being edited: when nothing holds its start, it can be saved here as it is. */
  unchangedSet?: WorkflowTriggerSetV1;
  /** Every trigger in the set is off, so a save withdraws the arm instead of requesting one. */
  off?: boolean;
  /** The steps the trigger starts: a draft source while they are being edited, else the saved ones. */
  definition?: TriggerStartDefinition;
  definitionSource?: WorkflowEditorReadable<TriggerStartDefinition | undefined>;
}>): TriggerCustody | null {
  const accountLifetime = useWorkflowAccountLifetime(props.accountLifetime);
  const activeScope = useActiveServerAccountScope();
  const scope = accountLifetime === undefined ? activeScope : accountLifetime?.scope ?? null;
  const placement = props.target?.sessionPlacement;
  const profile = scope ? getServerProfileById(scope.serverId) : null;
  const presetId = placement?.kind === 'preset' && placement.homeId === profile?.serverIdentityId ? placement.presetId : '';
  const { state: { value: readPreset } } = useMachinePreset(props.preset === undefined ? scope?.serverId ?? '' : '',
    props.preset === undefined ? presetId : '');
  const preset = props.preset === undefined ? readPreset : props.preset;
  const armPlacement = preset && presetId && scope ? projectPresetArmingPlacement(preset, scope.accountId) : null;
  const router = useRouter();
  const cloudRunsEnded = useCloudRunsEndedByEncryption(scope, preset?.hostedProviderSecretRef);
  const requester = useWorkflowRequesterDisclosure({ machineId: readWorkflowRunMachineId(props.target), accountLifetime: props.accountLifetime, retention: 'trigger' });
  const savedArm = props.arming && !props.off ? props.arming : undefined;
  const requested = !armPlacement || !profile ? null : readPlacementKind(armPlacement);
  // Whether this Home can hold a Workflow is its own published fact; nothing is offered while it is still being read.
  const hostedEscrow = useFeatureDecision(!savedArm && requested === 'hosted-workflow' ? 'workflows.hostedEscrow' : null,
    { scopeKind: 'spawn', serverId: scope?.serverId });
  const kind = !requested ? null : savedArm ? readSavedArmKind(savedArm)
    : requested !== 'hosted-workflow' || hostedEscrow?.state === 'enabled' ? requested
      : hostedEscrow === null || hostedEscrow.state === 'unknown' ? null : 'hosted-unavailable';
  // Only a Workflow this Home would hold needs the choice, so nothing else reads it.
  const homeServerUrl = profile?.serverUrl ?? '';
  const hostedWorkflowCustody = useHostedWorkflowCustody(kind === 'hosted-workflow' && !props.arming && !props.off ? scope : null, homeServerUrl);
  const custody = useTriggerCustody(kind, homeServerUrl, hostedWorkflowCustody, props.arming !== undefined, props.off);
  const unheldSet = custody && !props.off && props.unchangedSet?.enabled && !props.unchangedSet.arming
    && kind !== 'hosted-unavailable' && (kind !== 'hosted-workflow' || hostedWorkflowCustody.choice === 'on') ? props.unchangedSet : undefined;
  const appRequired = readInstalledBrokerClient() === null && (props.unchangedSet ?? props.kept)?.context?.armedWorkflow?.holder?.kind === 'broker';
  const roleChanged = props.kept?.armedRolesOutdated === true && !props.off;
  const armed = props.kept?.context?.armedWorkflow;
  const keptSchedule = !props.off && armed?.holder?.kind === 'computer'
    && props.kept?.triggers?.some(trigger => trigger.kind === 'schedule' && trigger.enabled);
  // The Home no longer has the start this schedule was saved with, so a Restricted computer can't run it until it is saved again.
  const startEnded = keptSchedule === true && props.kept?.scheduleHolds?.some(hold => hold.reason === 'machine_restricted') === true;
  const isOlder = roleChanged || startEnded || props.outdated === true && !props.off;
  const olderSet = isOlder && (roleChanged || startEnded || !appRequired) ? props.unchangedSet : undefined;
  const savedWorkSettings = keptSchedule ? armed?.savedWorkSettings : undefined;
  const settingsSet = savedWorkSettings || startEnded ? props.unchangedSet : undefined;
  const unheld = useSaveUnheldTrigger(unheldSet ?? olderSet ?? settingsSet, accountLifetime, !!settingsSet);
  const ownScope = props.kept?.context?.armedWorkflow?.ownAgents?.length ? scope : null;
  const readOwnAgents = () => ownScope ? getAcpCatalogSnapshot(ownScope)?.data?.definitions : undefined;
  const readOwnKeys = () => getSavedSecretCatalogSnapshot(ownScope)?.data;
  const ownAgents = React.useSyncExternalStore(ownScope ? subscribeAcpCatalogSnapshots : subscribeToNothing, readOwnAgents, readOwnAgents);
  const ownKeys = React.useSyncExternalStore(ownScope ? subscribeSavedSecretCatalogSnapshots : subscribeToNothing, readOwnKeys, readOwnKeys);
  const keptAccounts = useProfile(profile => props.kept && requester && !props.off && profile.id === scope?.accountId
    ? readKeptAccountsStateV1(props.kept, profile.connectedAccountsV4, ownAgents && ownKeys ? createOwnAgentVersionSourceV1(ownAgents, ownKeys) : null) : null, ['id', 'connectedAccountsV4']);
  // Another person's computer starts an encrypted Account's Workflow without the Account's keys, as one that Happier starts does.
  const activeLifetime = useActiveServerAccountScopeLifetime(requester !== null && !accountLifetime);
  const account = usePluginSurfaceAccountEncryptionMode({ accountLifetime: requester ? accountLifetime ?? activeLifetime : null });
  const encryptedElsewhere = requester !== null && account.status === 'ready' && account.mode === 'e2ee';
  // A computer that Happier starts holds no Account key. One started by the person's own computer usually may.
  const setupRefusal = kind === 'hosted-workflow' ? readHeldWorkflowSetupRefusalV1(preset?.setup) : undefined;
  const readRefusal = () => kind !== 'hosted-workflow' ? encryptedElsewhere ? readStepRefusal(props.definitionSource?.get() ?? props.definition, 'unavailable') : null
    : setupRefusal ? t(SETUP_REFUSAL_KEYS[setupRefusal])
      : readStepRefusal(props.definitionSource?.get() ?? props.definition);
  const subscribe = props.definitionSource?.subscribe ?? subscribeToNothing;
  const stepRefusal = React.useSyncExternalStore(subscribe, readRefusal, readRefusal);
  const held = kind === 'hosted-workflow';
  const readSteps = () => readHeldWorkflowSteps(held ? props.definitionSource?.get() ?? props.definition : undefined);
  const signIns = useHeldWorkflowSignIns(held ? scope : null, React.useSyncExternalStore(subscribe, readSteps, readSteps),
    held && preset?.launch ? readHomeRunnableProviderAccount(preset.launch.provider, preset.launch.credentials, preset.contentEncryptionMode) : null);
  const refusal = stepRefusal ?? (signIns.computerSignInEnds
    ? t('workflows.triggers.custody.computerSignInEnds', { account: signIns.computerSignInEnds }) : signIns.unusableStep
    ? `${t('workflows.triggers.custody.stepCannotRun', { step: signIns.unusableStep })}\n${t('workflows.triggers.custody.accountCannotBeHeld')}`
    : signIns.stepWithoutProvider
      ? `${t('workflows.triggers.custody.stepCannotRun', { step: signIns.stepWithoutProvider })}\n${t('workflows.problem.placementCannotUseProvider')}` : null);
  // The preset's own page holds the permission; nothing here gives it again.
  if (cloudRunsEnded && scope) return { value: t('machinePresets.cloudRunsEnded'), description: t('machinePresets.cloudRunsEndedByEncryption'), cannotStart: true,
    action: { id: 'preset', title: t('machinePresets.openPreset'), loading: false,
      onPress: () => router.push(machinePresetCollectionHref({ serverId: scope.serverId, presetId }) as never) } };
  if (refusal === null) {
    // A schedule on another person's computer runs the copy it was saved with; the disclosure says what stays there.
    const failingSteps = props.off ? [] : props.kept?.context?.armedWorkflow?.failingSteps ?? [];
    const names = (steps: typeof failingSteps) => [...new Set(steps.map(workflowFailingStepName))].map(name => `“${name}”`);
    const otherSteps = names(failingSteps.filter(step => !step.roleUnavailable)).join(', ');
    const roleSteps = joinList(names(failingSteps.filter(step => step.roleUnavailable)));
    const workSettings = savedWorkSettings ? t('workflows.triggers.custody.savedWorkSettings', { date: formatSavedDay(savedWorkSettings.savedAt) }) : undefined;
    // An older Role or Workflow asks for a Save, and that Save renews the choices too, so it stays the one action.
    const savedOlder: Pick<TriggerCustody, 'savedOlder'> = isOlder ? { savedOlder: {
      notice: [t(`workflows.triggers.custody.${roleChanged ? 'roleChanged' : startEnded ? 'refusals.rearmRequired' : 'olderVersion'}`),
        ...(!roleChanged && !startEnded && appRequired ? [t('workflows.triggers.custody.refusals.installedAppRequired')] : []),
        ...(workSettings ? [workSettings] : []), ...(unheld.problem ? [unheld.problem] : [])].join('\n'),
      ...(olderSet ? { action: { label: t('common.save'), busy: unheld.saving, disabled: unheld.saving, onPress: () => { void unheld.save(); } } } : {}),
    } } : workSettings ? { savedOlder: {
      notice: workSettings, tone: 'neutral', actionPlacement: 'after', ...(unheld.problem ? { problem: unheld.problem } : {}),
      ...(settingsSet ? { action: { label: t('workflows.triggers.custody.updateWorkSettings'), busy: unheld.saving, disabled: unheld.saving,
        onPress: () => { void unheld.save(); } } } : {}),
    } } : {};
    const notes = [...(encryptedElsewhere && !props.off && props.kept?.context?.armedWorkflow?.hasSelectedStartContent
      ? [t('workflows.triggers.custody.keptStartContent')] : []),
      ...(keptAccounts === 'outdated' ? [t('workflows.triggers.custody.olderAccounts')] : []),
      ...(otherSteps ? [t('workflows.triggers.custody.failingSteps', { steps: otherSteps })] : []),
      ...(roleSteps ? [t('workflows.triggers.custody.roleUnavailable', { steps: roleSteps })] : [])];
    if (!custody) return requester && (isOlder || notes.length > 0 || workSettings)
      ? { value: formatRequesterRunsOn(requester.owner, requester.machine), description: notes.join('\n'), ...savedOlder, action: null } : null;
    const saved = { ...custody, ...savedOlder, description: [custody.description, ...notes].join('\n') };
    // First whether this Home may hold the Workflow at all, then each account its steps use there.
    if (saved.action || props.off) return saved;
    if (signIns.ask) {
      const { text, pending, allow } = signIns.ask;
      return { value: savedArm ? custody.value : t('workflows.triggers.custody.optIn.off'), description: text,
        action: { id: 'allow', title: t('workflows.triggers.custody.optIn.allow'), loading: pending, onPress: allow } };
    }
    if (unheldSet && kind && kind !== 'hosted-unavailable') return readUnheldTriggerCustody(unheld, t(readCustodyCopy(kind, homeServerUrl).description), appRequired);
    return signIns.stepWithoutAccount
      ? { ...saved, description: `${saved.description}\n${t('workflows.triggers.custody.stepWithoutAccount', { step: signIns.stepWithoutAccount })}` } : saved;
  }
  return { value: requester && kind !== 'hosted-workflow' ? formatRequesterRunsOn(requester.owner, requester.machine)
    : t(savedArm ? readCustodyCopy('hosted-workflow', homeServerUrl).value : 'workflows.triggers.custody.optIn.off'), description: refusal, cannotStart: true, action: null };
}

/** The custody row for a trigger set that runs on a preset. */
export function TriggerPresetCustodyRow(props: Readonly<{
  testID: string;
  target: WorkflowRunsOnTargetV1 | null;
  accountLifetime?: ServerAccountScopeLifetime | null;
  preset?: OpenedManagedMachinePresetV1 | null;
}>): React.ReactElement | null {
  const custody = useTriggerPresetCustody(props);
  return custody ? <TriggerCustodyItem testID={props.testID} custody={custody} /> : null;
}

export function useTriggerPresetCustody(props: Parameters<typeof usePresetCustody>[0]): TriggerCustody | null {
  const custody = usePresetCustody(props);
  const placement = props.target?.sessionPlacement;
  const source = placement?.kind === 'preset' ? readSessionProjectFilesCopySourceOperandV1({ placement })?.input : null;
  const label = useServerScopedMachineLabel(source?.serverId, source?.machineId);
  if (!custody || custody.cannotStart || props.off || source?.source.kind !== 'folder') return custody;
  const disclosure = t('workflows.triggers.custody.copyOnceConsent', { folder: source.source.path, computer: label ?? source.machineId });
  return { ...custody, description: [custody.description, disclosure].join('\n') };
}
