import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import * as React from 'react';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { useViewportClass } from '@/utils/platform/useViewportClass';

import { useUnistyles } from 'react-native-unistyles';
import type { ProjectWorkerActionOutputV1 } from '@happier-dev/protocol/actions/specs/projectWorkers';

import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { useProjectCommandOutputOpener } from '@/components/inbox/actionOperations/projectCommandOutputHost';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { SettingCard, SettingCardRow } from '@/components/ui/lists/SettingCard';
import { CheckoutReachabilityLine, useCheckoutReachability } from '@/components/workspaces/reachability/checkoutReachability';
import { Switch } from '@/components/ui/forms/Switch';
import { useProjectRowsRetry } from '@/components/projects/ProjectOpenResolution';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { describeAsleepAsOf } from '@/components/settings/machines/managed/managedLifecyclePresentation';
import { useMachineTabFacts } from '@/components/machines/page/useMachineTabFacts';
import { Icon } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Item } from '@/components/ui/lists/Item';
import { useActiveActionOperations } from '@/sync/domains/actionOperations/useActionOperations';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { useMachineFreshCopies, type MachineFreshCopy, type MachineFreshCopyNotice } from './useMachineFreshCopies';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { useMachineDisplayNamesById, useServerScopedMachine } from '@/sync/store/hooks';
import { joinList } from '@/utils/text/joinList';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveMachineTargetUnavailableReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { showActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { executeProjectWorkerActionV1 } from '@/sync/ops/actions/projectWorkerActions';
import { isMachineActivityPlaceholder } from '@/sync/domains/machines/machineActivity';
import { t } from '@/text';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { presentProjectRun } from '@/components/projects/projectSetup/projectScriptPresentation';

import { useObservedWorkerSetting } from './useObservedWorkerSetting';
import { describeObservedWorkerSettingNotice } from './observedWorkerSettingNotice';

type ReadyPolicy = Extract<ProjectWorkerActionOutputV1<'machines.worker.policy.get'>, { status: 'ready' }>;
type MachineWorkerPolicyEdit = (current: ReadyPolicy['policy']) => ReadyPolicy['policy'];

/** The Machine's own finite work policy, read and changed through `machines.worker.policy.*` (30s1). */
export function useMachineWorkerPolicy(serverId: string, machineId: string) {
  const machine = useServerScopedMachine(serverId, machineId);
  const setting = useObservedWorkerSetting<ReadyPolicy, MachineWorkerPolicyEdit, ProjectWorkerActionOutputV1<'machines.worker.policy.set'>>({
    // The metadata port needs the discovered row's storage/encryption context. Credentials
    // and presence can arrive first; a heartbeat-only row is not that context.
    enabled: machine != null && !isMachineActivityPlaceholder(machine),
    serverId,
    scopeKey: JSON.stringify(['machines.worker.policy', serverId, machineId]),
    read: (accountId, signal) =>
      executeProjectWorkerActionV1(
        'machines.worker.policy.get',
        { serverId, machineId },
        { expectedAccountId: accountId, signal },
      ),
    // A receipt that carries the policy is what the Machine now stores.
    observedFromReceipt: (receipt): ReadyPolicy | null =>
      'policy' in receipt
        ? { status: 'ready', source: 'stored', policy: receipt.policy, metadataVersion: receipt.metadataVersion }
        : null,
  });
  const { mutate } = setting;
  const save = React.useCallback(
    (apply: MachineWorkerPolicyEdit) =>
      mutate((_accountId, current, approvalOptions) =>
        executeProjectWorkerActionV1(
          'machines.worker.policy.set',
          {
            serverId,
            machineId,
            expectedPolicy: current.policy,
            expectedMetadataVersion: current.metadataVersion,
            policy: apply(current.policy),
          },
          approvalOptions,
        ),
        apply,
      ),
    [machineId, mutate, serverId],
  );
  return { ...setting, save };
}

/**
 * One of your runs on this Machine, read through the Scripts row presentation (plan 31 §2/§8):
 * queued/copying/preparing/offline/stop-unconfirmed come from the operation's own facts, and the
 * clock starts only once a terminal exists. Open uses the same output opener as the Scripts row.
 */
function RunningHereRow(
  props: Readonly<{ operation: ActionOperationProjection; machineName: string; testID: string; first: boolean }>,
) {
  const ref = props.operation.snapshot.domainRef;
  const command = ref?.kind === 'projectCommand' ? ref : null;
  const source = useServerScopedMachine(
    command?.sourceWorkspace?.serverId ?? props.operation.serverId,
    command?.sourceWorkspace?.machineId ?? '',
  );
  const presentation = presentProjectRun(props.operation, props.machineName, '');
  const output = useProjectCommandOutputOpener(props.operation);
  const name =
    command?.script?.name ??
    props.operation.snapshot.title ??
    command?.cwd ??
    '';
  const openOutput = () => { void output.open(props.operation, { title: `${name} · ${props.machineName}`, name }); };
  useCurrentUiContextLocalCommands([
    { key: 'output', title: `${t('projectWorkers.open')}: ${name}`, invoke: openOutput },
  ], { contextKey: props.operation.snapshot.operationId });
  return (
    <SettingCardRow
      testID={props.testID}
      first={props.first}
      label={t('projectWorkers.runningHere')}
      meta={[name, source ? t('projectWorkers.yours', { machine: getMachineSentenceName(source) }) : null, presentation.text]
        .filter(Boolean).join(' · ')}
      onPress={openOutput}
    />
  );
}

/**
 * One kept worker copy (lab `s-workers MACHINE` / `MACHINEp`): where it came from, when it was last
 * cleanly synced and its measured size (unknown facts are left out, never guessed). Remove… names the
 * two outcomes; consent belongs to the Action, so a pending approval is shown, not asked again here.
 */
const DEPENDENCY_STATE: Readonly<Record<NonNullable<MachineFreshCopyNotice['dependencies']>[number]['state'], () => string>> = {
  queued: () => t('projectWorkers.dependencyQueued'),
  reserved: () => t('projectWorkers.dependencyReserved'),
  copying: () => t('projectWorkers.dependencyCopying'),
  setup: () => t('projectWorkers.dependencySetup'),
  running: () => t('projectWorkers.dependencyRunning'),
};

export function FreshCopyRow(
  props: Readonly<{
    testID: string;
    serverId: string;
    machineName: string;
    copy: MachineFreshCopy;
    compact: boolean;
    /** The first option row of its card draws no divider above it. */
    first?: boolean;
    busy: boolean;
    approvalId: string | null;
    notice: MachineFreshCopyNotice | null;
    onRemove: (choice?: Readonly<{ removeFiles?: boolean }>) => void;
    onRefresh: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const source = useServerScopedMachine(props.serverId, props.copy.sourceMachineId);
  const from = source ? t('projectWorkers.copyFrom', { machine: getMachineSentenceName(source) }) : null;
  const time =
    props.copy.lastCleanSyncAtMs === null
      ? null
      : formatRelativeTimeShort(props.copy.lastCleanSyncAtMs, Date.now());
  const synced =
    time === null
      ? null
      : props.compact
        ? t('projectWorkers.copySynced', { time })
        : t('projectWorkers.copyLastSynced', { time });
  const size = props.copy.sizeBytes === null ? null : formatAppDataBytes(props.copy.sizeBytes, { kind: 'storage' });
  // Phone keeps the row to "Synced … · size"; where it came from moves into the opened sheet.
  const facts = [props.compact ? null : from, synced, size].filter(Boolean).join(' · ');
  const icon = <Icon name="folder" size={18} color={theme.colors.text.secondary} />;
  const anchor = React.useRef<View>(null);
  const choices = [
    {
      id: 'keep',
      testID: `${props.testID}.remove:keep`,
      title: t('projectWorkers.removeKeepFiles'),
      subtitle: t('projectWorkers.removeDetail'),
    },
    {
      id: 'files',
      testID: `${props.testID}.remove:files`,
      title: t('projectWorkers.removeWithFiles'),
      subtitle: t('projectWorkers.removeWithFilesDetail', { machine: props.machineName }),
      destructive: true,
    },
  ];
  const choose = (id: string) => props.onRemove(id === 'files' ? { removeFiles: true } : undefined);
  const menu = (trigger: (control: Readonly<{ toggle: () => void }>) => React.ReactNode) => (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      rowKind="item"
      showCategoryTitles={false}
      placement="bottom"
      popoverAnchorAlign="end"
      matchTriggerWidth={false}
      maxWidthCap={340}
      items={choices}
      onSelect={choose}
      trigger={trigger}
    />
  );
  const openFailureDetails = () => { if (props.notice) showFreshCopyFailureDetails(props.notice); };
  useCurrentUiContextLocalCommands(props.notice?.kind === 'failed' && props.notice.failure ? [
    { key: 'failure-details', title: `${t('approvals.technicalDetails')}: ${props.copy.relationship.relationshipId}`, invoke: openFailureDetails },
  ] : [], { contextKey: props.copy.relationship.relationshipId });
  const approvalId = props.notice?.kind === 'approval' ? props.approvalId : null;
  // A removal refused because the Machine that controls this copy is offline, stopped or suspended names that
  // Machine, as your Machine list names it; read only while that refusal shows.
  const refusal = props.notice?.kind === 'failed' ? props.notice.failure : undefined;
  const controllerMachineId = props.copy.relationship.controllerMachineId;
  const controllerIds = React.useMemo(() => [controllerMachineId], [controllerMachineId]);
  const controllerName = useMachineDisplayNamesById(controllerIds, { serverId: props.serverId, presented: Boolean(refusal) })[controllerMachineId];
  const reason = (refusal && controllerName ? resolveMachineTargetUnavailableReasonCopy(refusal.details, controllerName) : null)
    ?? props.notice?.reason;
  // The executor's typed dependencies, named from your own operations where known (31s3).
  const active = useActiveActionOperations();
  const dependencies = props.notice?.dependencies ?? [];
  const activeById = React.useMemo(() => {
    if (dependencies.length === 0 || active.length === 0) return null;
    const map = new Map<string, (typeof active)[number]>();
    for (const operation of active) map.set(operation.snapshot.operationId, operation);
    return map;
  }, [active, dependencies.length]);
  let ownDependency: (typeof active)[number] | null = null;
  if (activeById) {
    for (const dependency of dependencies) {
      const match = activeById.get(dependency.operationId);
      if (match !== undefined) {
        ownDependency = match;
        break;
      }
    }
  }
  const dependencyLines = dependencies.map((dependency) => {
    const operation = activeById?.get(dependency.operationId);
    const ref = operation?.snapshot.domainRef;
    const name = (ref?.kind === 'projectCommand' ? ref.script?.name : null) ?? operation?.snapshot.title ?? t('projectWorkers.dependencyOther');
    return `${name} · ${DEPENDENCY_STATE[dependency.state]()}`;
  });
  return (
    <>
      {props.compact ? (
        <View ref={anchor} collapsable={false}>
          <SettingCardRow
            testID={props.testID}
            first={props.first}
            label={props.copy.name}
            meta={facts || undefined}
            onPress={props.busy ? undefined : () => setOpen(true)}
          />
          <Popover
            open={open}
            anchorRef={anchor}
            phonePresentation="sheet"
            accessibilityLabel={props.copy.name}
            onRequestClose={() => setOpen(false)}
          >
            {({ maxHeight }) => (
              <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme">
                <Item
                  title={props.copy.name}
                  subtitle={[from, synced, size].filter(Boolean).join(' · ') || undefined}
                  icon={icon}
                  mode="info"
                  showChevron={false}
                />
                {choices.map((choice) => (
                  <Item
                    key={choice.id}
                    testID={choice.testID}
                    title={choice.title}
                    subtitle={choice.subtitle}
                    destructive={choice.destructive === true}
                    showChevron={false}
                    onPress={() => {
                      setOpen(false);
                      choose(choice.id);
                    }}
                  />
                ))}
              </FloatingOverlay>
            )}
          </Popover>
        </View>
      ) : (
        <SettingCardRow
          testID={props.testID}
          first={props.first}
          label={props.copy.name}
          meta={facts || undefined}
          control={menu(({ toggle }) => (
            <IconButton
              testID={`${props.testID}.remove`}
              iconName="trash"
              variant="plain"
              accessibilityLabel={t('machineDetailPage.settingsTab.removeCopy', { name: props.copy.name })}
              tooltip={t('machineDetailPage.settingsTab.removeCopy', { name: props.copy.name })}
              disabled={props.busy}
              onPress={toggle}
            />
          ))}
        />
      )}
      {props.notice ? (
        <AttentionBanner
          testID={`${props.testID}.notice`}
          tone={props.notice.kind === 'saving' || props.notice.kind === 'approval' ? 'neutral' : 'warning'}
          title={props.notice.text}
          description={reason}
          details={dependencyLines.length > 0 ? dependencyLines : undefined}
          secondaryAction={props.notice.kind === 'failed' && props.notice.failure ? {
            label: t('approvals.technicalDetails'),
            testID: `${props.testID}.technicalDetails`,
            onPress: openFailureDetails,
          } : null}
          action={
            approvalId
              ? {
                  label: t('approvals.title'),
                  testID: `${props.testID}.approval`,
                  onPress: () =>
                    router.push(
                      buildApprovalHref(approvalId, props.serverId),
                    ),
                }
              : ownDependency
                ? {
                    label: t('projectWorkers.openWork'),
                    testID: `${props.testID}.openWork`,
                    onPress: () =>
                      openActionOperationDetail({
                        serverId: ownDependency.serverId,
                        operationId: ownDependency.snapshot.operationId,
                      }),
                  }
                : props.notice.kind === 'unknown'
                  ? {
                      // Inspection only: rereads the copy's facts, never repeats the removal.
                      label: t('projectWorkers.checkAgain'),
                      testID: `${props.testID}.checkAgain`,
                      onPress: props.onRefresh,
                    }
                  : null
          }
        />
      ) : null}
    </>
  );
}

/** The deliberate reveal of a refused removal: its code and the owner's typed cause, never prose. */
function showFreshCopyFailureDetails(notice: MachineFreshCopyNotice) {
  if (!notice.failure) return;
  const presentation = presentActionExecutionFailure(notice.failure, notice.text, { closedCodesOnly: true });
  showActionFailureDetails({ code: notice.failure.errorCode, context: Object.fromEntries(
    presentation.technicalDetails.filter(detail => detail.key !== 'code').map(detail => [detail.key, detail.value])),
  });
}

const NO_MACHINE_IDS: readonly string[] = Object.freeze([]);

/** A removed copy with something left out: its Project cleanup, or Machines that could not be asked, named and never by id. */
export function FreshCopyRetiredNotice(props: Readonly<{
  testID: string;
  serverId: string;
  notice: MachineFreshCopyNotice;
  onDismiss: () => void;
}>) {
  const ids = props.notice.uncheckedMachineIds ?? NO_MACHINE_IDS;
  const names = useMachineDisplayNamesById(ids, { serverId: props.serverId });
  const named = ids.map(id => names[id]).filter((name): name is string => Boolean(name));
  return (
    <AttentionBanner
      testID={props.testID}
      tone="warning"
      title={props.notice.text}
      description={props.notice.cleanupSkipped ? t('projectWorkers.removeCleanupSkipped') : named.length > 0
        ? t('projectWorkers.removeUnchecked', { machines: joinList(named) })
        : t('projectWorkers.removeUncheckedUnnamed')}
      onDismiss={props.onDismiss}
    />
  );
}

type MachineWorkCardProps = Readonly<{
  serverId: string;
  machineId: string;
  machineName: string;
  testID?: string;
  /** Set by `ItemGroup` when its columns collapse into one shared card (a phone). */
  showDivider?: boolean;
}>;

/**
 * Accept new work in the machine's Settings (machine-surfaces-1204 b5): whether your Projects can send their scripts
 * here, what runs here now and at most how many at once, read and changed through `machines.worker.policy.*` (30s1).
 */
const NO_LIMIT_ID = 'none';
/** The counts Run at most offers before Custom…, which takes any whole number (the field's own range). */
const CAPACITY_PRESETS = [1, 2, 3, 4] as const;

export function MachineAcceptWorkCard(props: MachineWorkCardProps) {
  const testID = props.testID ?? 'machine-project-work';
  const policy = useMachineWorkerPolicy(props.serverId, props.machineId);
  const active = useActiveActionOperations();
  const running = React.useMemo(
    () =>
      active.filter((operation) => {
        const ref = operation.snapshot.domainRef;
        return (
          ref?.kind === 'projectCommand' &&
          ref.machineId === props.machineId &&
          ref.serverId === props.serverId
        );
      }),
    [active, props.machineId, props.serverId],
  );
  const [capacityError, setCapacityError] = React.useState<string | null>(null);
  const compact = useViewportClass() === 'compact';
  const capacityAnchor = React.useRef<View>(null);
  const [capacityOpen, setCapacityOpen] = React.useState(false);
  const state = policy.state;
  const value = state.kind === 'ready' ? state.value.policy : null;
  // An unreachable Machine keeps its last-known policy, says so once, and takes no edits it can't receive.
  // Whether it takes new work is not a fact while it is offline, so its Accept new work switch is not shown.
  const machineScope = React.useMemo(() => ({ serverId: props.serverId, machineId: props.machineId }), [props.serverId, props.machineId]);
  const reachability = useCheckoutReachability(machineScope);
  const unreachable = reachability.unreachable;
  // Someone who only uses this Machine reads its policy; Manage changes it, and the card says so.
  const { recipient } = useMachineTabFacts(props.serverId, props.machineId);
  const disabled = !value || policy.busy || unreachable || recipient;
  const notice = describeObservedWorkerSettingNotice(policy.notice);
  const commitCapacity = (draft: string) => {
    if (!value) return;
    const trimmed = draft.trim();
    if (trimmed === '') {
      if (value.runAtMost !== null) void policy.save(current => ({ ...current, runAtMost: null }));
      return '';
    }
    const count = Number(trimmed);
    if (!Number.isSafeInteger(count) || count < 1) {
      // The typed draft stays so it can be corrected; nothing is written.
      setCapacityError(t('projectWorkers.capacityInvalid'));
      return;
    }
    if (count !== value.runAtMost) void policy.save(current => ({ ...current, runAtMost: count }));
    return String(count);
  };
  const capacityValue = value?.runAtMost === null || value?.runAtMost === undefined ? '' : String(value.runAtMost);
  const capacityChoices = React.useMemo(() => [
    { id: NO_LIMIT_ID, title: t('projectWorkers.noLimit') },
    ...CAPACITY_PRESETS.map((count) => ({ id: String(count), title: String(count) })),
  ], []);
  const openCapacity = () => setCapacityOpen(true);
  useCurrentUiContextLocalCommands(
    compact && !disabled ? [{ key: 'capacity', title: t('projectWorkers.capacity'), invoke: openCapacity }] : [],
    { contextKey: JSON.stringify(['accept', props.serverId, props.machineId]) },
  );
  const failedRead = state.kind === 'refused' || state.kind === 'error';
  // The card's line says where new work stands now (and while it is read, that it is being read).
  // A read that failed says so in its own line below, never that it is still loading.
  const acceptingState = !value
    ? failedRead ? undefined : t('common.loading')
    : value.accepting
      // The switch says Accepting; the line says what that means.
      ? t('projectWorkers.acceptingDetail')
      : `${t('projectWorkers.notAccepting')} · ${t('projectWorkers.notAcceptingDetail')}`;
  const subtitle = recipient && value ? `${acceptingState} · ${t('machines.widgets.body.common.recipient')}` : acceptingState;
  return (
    <SettingCard
      testID={`${testID}.accepting`}
      icon="play"
      title={t('projectWorkers.accepting')}
      subtitle={subtitle}
      disabled={disabled}
      showDivider={props.showDivider}
      control={unreachable || failedRead ? undefined : (
        <Switch
          testID={`${testID}.accepting.switch`}
          value={value?.accepting ?? true}
          disabled={disabled}
          accessibilityLabel={t('projectWorkers.accepting')}
          onValueChange={(accepting) => {
            if (value) void policy.save(current => ({ ...current, accepting }));
          }}
        />
      )}
      rowsEnd={failedRead ? 'text' : compact ? 'text' : 'select'}
      rows={
        <>
          {/* The Machine page already says its Machine is offline; standing alone, the card says it once itself. */}
          {reachability.announced ? null : (
            <CheckoutReachabilityLine scope={machineScope} testID={`${testID}.reachability`} />
          )}
          {notice ? (
            <AttentionBanner
              testID={`${testID}.notice`}
              tone={
                policy.notice === 'saving' || policy.notice === 'approval'
                  ? 'neutral'
                  : 'warning'
              }
              title={notice}
              // Retry reapplies the intended edit to the current policy.
              {...(policy.draft && policy.notice !== 'saving' && policy.notice !== 'approval'
                ? {
                    description: t('projectWorkers.draftKept'),
                    action: {
                      label: t('projectWorkers.draftRetry'),
                      testID: `${testID}.draft.retry`,
                      onPress: () => { if (policy.draft) void policy.save(policy.draft); },
                    },
                    secondaryAction: {
                      label: t('projectWorkers.draftDiscard'),
                      testID: `${testID}.draft.discard`,
                      onPress: policy.discardDraft,
                    },
                  }
                : {})}
            />
          ) : null}
          {failedRead ? (
            // While the Machine is offline, a failed read is the page's one offline fact, said above; no second cause
            // here and no Retry that cannot answer until it is back.
            unreachable ? null : <SurfaceStateCard
              testID={`${testID}.unavailable`}
              size="line"
              kind="unavailable"
              title={t('projectWorkers.policyUnavailable')}
              action={{ label: t('common.retry'), onPress: policy.refresh }}
            />
          ) : (
            <>
              {/* Present only once something runs here (MPG-8): an empty "Running here" is noise. */}
              {running.map((operation, index) => (
                <RunningHereRow
                  machineName={props.machineName}
                  key={operation.snapshot.operationId}
                  operation={operation}
                  first={index === 0}
                  testID={`${testID}.running:${operation.snapshot.operationId}`}
                />
              ))}
              {/* One row: a phone shows its value and opens the field in a sheet (lab MACHINEp); a wide card draws the same
                  bordered select as Read every (lab b5), its presets plus Custom…, which opens that field. */}
              <View ref={capacityAnchor} collapsable={false}>
                <SettingCardRow
                  testID={`${testID}.capacity.row`}
                  first={running.length === 0}
                  label={t('projectWorkers.capacity')}
                  {...(compact ? {
                    // Only a read policy has a ceiling to show; loading never claims No limit.
                    meta: !value ? t('common.loading') : value.runAtMost === null ? t('projectWorkers.noLimit') : String(value.runAtMost),
                    onPress: disabled ? undefined : openCapacity,
                  } : {
                    control: (
                      <PolicyValueSelect
                        testID={`${testID}.capacity.select`}
                        fieldSpan="content"
                        label={t('projectWorkers.capacity')}
                        value={!value ? t('common.loading') : value.runAtMost === null ? t('projectWorkers.noLimit') : String(value.runAtMost)}
                        choices={capacityChoices}
                        selectedId={!value ? null : value.runAtMost === null ? NO_LIMIT_ID
                          : capacityChoices.some((choice) => choice.id === String(value.runAtMost)) ? String(value.runAtMost) : null}
                        onSelect={(id) => { commitCapacity(id === NO_LIMIT_ID ? '' : id); }}
                        onCustom={openCapacity}
                        disabled={disabled}
                        invalid={capacityError !== null}
                      />
                    ),
                  })}
                />
                <Popover
                  open={capacityOpen}
                  anchorRef={capacityAnchor}
                  phonePresentation="sheet"
                  accessibilityLabel={t('projectWorkers.capacity')}
                  onRequestClose={() => setCapacityOpen(false)}
                >
                  {({ maxHeight }) => (
                    <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme">
                      <FieldValueItem
                        testID={`${testID}.capacity`}
                        fieldTestID={`${testID}.capacity.field`}
                        title={t('projectWorkers.capacity')}
                        subtitle={t('projectWorkers.capacityDetail')}
                        kind="integer"
                        allowEmpty
                        error={capacityError}
                        onDraftChange={() => setCapacityError(null)}
                        placeholder={t('projectWorkers.noLimit')}
                        disabled={disabled}
                        value={capacityValue}
                        onCommit={commitCapacity}
                      />
                    </FloatingOverlay>
                  )}
                </Popover>
              </View>
            </>
          )}
        </>
      }
    />
  );
}

/**
 * Fresh copies in the machine's Settings (machine-surfaces-1204 b5): the clean checkouts "Any worker" scripts run in,
 * one row each with its facts and Remove…, and the census's own states (asleep, loading, unknown, none).
 */
export function MachineFreshCopiesCard(props: MachineWorkCardProps) {
  const testID = props.testID ?? 'machine-project-work';
  const router = useRouter();
  const compact = useViewportClass() === 'compact';
  const freshCopies = useMachineFreshCopies(props.serverId, props.machineId);
  const retryProjectRows = useProjectRowsRetry();
  const { nativeState, lastSeenAt } = useMachinePresenceSummary(props.serverId, props.machineId);
  const openHandoffSettings = () => router.push('/settings/session/handoff');
  useCurrentUiContextLocalCommands([
    { key: 'handoff-settings', title: t('projectWorkers.manageInSync'), invoke: openHandoffSettings },
  ], { contextKey: JSON.stringify(['copies', props.serverId, props.machineId]) });
  const copies = freshCopies.copies;
  const listed = copies !== null && copies.length > 0 && !(copies === null && nativeState === 'asleep') && !freshCopies.loading;
  return (
    <SettingCard
      testID={`${testID}.copies`}
      icon="folder"
      title={t('projectWorkers.freshCopies')}
      subtitle={t('machineDetailPage.settingsTab.freshCopies')}
      showDivider={props.showDivider}
      rowsEnd={listed ? 'icon' : 'text'}
      rows={
        <>
          {[...freshCopies.notices.values()].filter(notice => notice.kind === 'retired'
            && !copies?.some(copy => copy.relationship.relationshipId === notice.relationshipId)).map(notice => (
            <FreshCopyRetiredNotice
              key={notice.relationshipId}
              testID={`${testID}.copies.notice:${notice.relationshipId}`}
              serverId={props.serverId}
              notice={notice}
              onDismiss={() => freshCopies.dismissNotice(notice.relationshipId)}
            />
          ))}
          {[...freshCopies.notices.values()].filter(notice => (notice.filesUnknown || notice.filesPresent)
            && !copies?.some(copy => copy.relationship.relationshipId === notice.relationshipId)).map(notice => (
            <AttentionBanner
              key={notice.relationshipId}
              testID={`${testID}.copies.notice:${notice.relationshipId}`}
              tone="warning"
              title={copies === null ? notice.text : t('projectWorkers.copyDefinitionRetired')}
              description={copies === null ? undefined : notice.text}
              points={[[{ code: notice.targetRootPath }]]}
              action={{
                label: t('projectWorkers.checkAgain'),
                testID: `${testID}.copies.checkAgain:${notice.relationshipId}`,
                onPress: freshCopies.refresh,
              }}
              onDismiss={() => freshCopies.dismissNotice(notice.relationshipId)}
            />
          ))}
          {freshCopies.incomplete ? (
            <SurfaceStateCard
              testID={`${testID}.copies.unavailable`}
              size="line"
              kind="unavailable"
              title={t('projectWorkers.freshCopiesUnavailable')}
              action={{ label: t('projectWorkers.checkAgain'), onPress: retryProjectRows }}
            />
          ) : null}
          {copies === null && nativeState === 'asleep' ? (
            <SurfaceStateCard
              testID={`${testID}.copies.asleep`}
              size="line"
              kind="empty"
              title={lastSeenAt == null ? t('managedPower.asleep') : describeAsleepAsOf(lastSeenAt)}
            />
          ) : freshCopies.loading ? (
            <SurfaceStateCard
              testID={`${testID}.copies.loading`}
              size="line"
              kind="loading"
              title={t('common.loading')}
            />
          ) : copies === null ? (
            // A settled unknown census is not evidence that there are no copies.
            <SurfaceStateCard
              testID={`${testID}.copies.unavailable`}
              size="line"
              kind="unavailable"
              title={t('projectWorkers.freshCopiesUnavailable')}
              action={{ label: t('projectWorkers.checkAgain'), onPress: retryProjectRows }}
            />
          ) : copies.length === 0 && !freshCopies.incomplete ? (
            // A nested line on the card's text column at row type, like its rows (lab b5).
            <SettingCardRow testID={`${testID}.copies.empty`} first label={t('projectWorkers.freshCopiesEmpty')} />
          ) : (
            copies.map((copy, index) => (
              <FreshCopyRow
                key={copy.relationship.relationshipId}
                testID={`${testID}.copy:${copy.relationship.relationshipId}`}
                serverId={props.serverId}
                machineName={props.machineName}
                copy={copy}
                compact={compact}
                first={index === 0}
                busy={freshCopies.busy}
                approvalId={freshCopies.approvalId}
                notice={freshCopies.notices.get(copy.relationship.relationshipId) ?? null}
                onRemove={(choice) => void freshCopies.remove(copy, choice)}
                onRefresh={freshCopies.refresh}
              />
            ))
          )}
        </>
      }
    />
  );
}
