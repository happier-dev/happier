import * as React from 'react';
import { StoreBrowserExtensionReview, type StoreBrowserExtensionReviewProps } from './StoreBrowserExtensionReview';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { MachineSetupRecipeItemV1, MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { createActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import type { MachineSetupPreparedApply, MachineSetupPreparedRemove } from '@/components/settings/machines/managed/machineSetupReview';
import { describeMachineSetupPlanFailure, MachineSetupPlanReview, MachineSetupReviewFooter, MachineSetupUnavailableTargetRows } from '@/components/settings/machines/managed/MachineSetupPlanReview';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { openMachineSetupAddItems } from '@/components/settings/machines/managed/MachineSetupAddItems';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useMachineDisplaysByServerId } from '@/sync/store/hooks';
import { t } from '@/text';

import type { StoreSoftwareEntryState } from './StoreSoftwareEntry';
import { selectSoftwarePlanningMachine, SoftwareMachineSelect, useSoftwareMachines, type SoftwareMachines } from './StoreSoftwareTargets';
import type { InstalledSoftwareRow } from './catalog/storeSoftwareInstalled';
import { prepareMachineSetupSoftwareRemoveInput, removeMachineSetupSoftware } from '@/components/settings/machines/managed/machineSetupSoftware';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { prepareMachineSetupPresetApplyInput, prepareMachineSetupSourcesAdditionApplyInput, type MachineSetupAdmittedPresetApply, type MachineSetupPresetInput } from '@/components/settings/machines/managed/machineSetupApply';
import { reviewMachineSetupRecipeInputs } from '@/components/settings/machines/managed/MachineSetupRecipeInputs';

const execute = createFrontDoorActionExecute();

type Prepared = MachineSetupAdmittedPresetApply | Extract<MachineSetupPreparedRemove, { ok: true }>;
type RemainingPresetReview = Readonly<{
  unavailableTargets: NonNullable<MachineSetupAdmittedPresetApply['unavailableTargets']>;
  retryTarget: NonNullable<MachineSetupAdmittedPresetApply['retryTarget']>;
}>;
type InstallReviewProps = Readonly<{
  intent?: 'install';
  name: string;
  prepared: Extract<MachineSetupPreparedApply, { ok: true }>;
  machines: SoftwareMachines;
  apply: StoreSoftwareEntryState['apply'];
  /** Plans the install again when the person changes where it runs. */
  prepareOn?: (selectedMachineId: string) => Promise<MachineSetupPreparedApply>;
  retargetOnHostChange?: boolean;
  scope: ServerAccountScope;
}>;
type RemoveReviewProps = Readonly<{
  intent: 'remove';
  name: string;
  row: Extract<InstalledSoftwareRow, { subject: 'recipe' }>;
  machineId?: string;
  scope: ServerAccountScope;
}>;
type PresetReviewProps = Readonly<{
  intent: 'preset';
  name: string;
  preset: MachineSetupPresetInput;
  scope: ServerAccountScope;
}>;
type RecipeReviewProps = Readonly<{
  intent: 'recipe';
  name: string;
  item: MachineSetupRecipeItemV1;
  scope: ServerAccountScope;
  machineId?: string;
}>;
type ReviewProps = InstallReviewProps | RemoveReviewProps | PresetReviewProps | RecipeReviewProps;

/** The one review for every chosen Machine (lab `w:review`); its Install is the one apply, which asks first. */
export function showStoreSoftwareReview(props: ReviewProps) {
  Modal.show({ component: StoreSoftwareReview, props });
}

/** The Installed row uses the same review, with one exact installation chosen before native preparation. */
export function showStoreSoftwareRemovalReview(props: Omit<RemoveReviewProps, 'intent' | 'scope'>) {
  Modal.show({ component: StoreSoftwareReview, props: { ...props, intent: 'remove', scope: props.row.scope } });
}

/** Store presets choose their Machines in the existing review before Plan. */
export function showStoreSoftwarePresetReview(props: Omit<PresetReviewProps, 'intent'>) {
  Modal.show({ component: StoreSoftwareReview, props: { ...props, intent: 'preset' } });
}

/** Run the exact recipe through the existing Machine choice, Setup review and Action. */
export function showStoreMachineRecipeReview(props: Omit<RecipeReviewProps, 'intent'>) {
  Modal.show({ component: StoreSoftwareReview, props: { ...props, intent: 'recipe' } });
}

function StoreSoftwareReview(props: ReviewProps & CustomModalInjectedProps) {
  const router = useRouter();
  const { onClose } = props;
  const { serverId, accountId } = props.scope;
  const apply = 'apply' in props ? props.apply : undefined;
  const prepareOn = 'prepareOn' in props ? props.prepareOn : undefined;
  const [review, setReview] = React.useState<Prepared | RemainingPresetReview | null>('prepared' in props ? props.prepared : null);
  const prepared = review && 'ok' in review ? review : null;
  const remaining = review && !('ok' in review) ? review : null;
  const retargetOnHostChange = 'retargetOnHostChange' in props && props.retargetOnHostChange;
  const allMachines = useSoftwareMachines(props.scope);
  const machines = 'machines' in props ? props.machines : allMachines;
  const row = props.intent === 'remove' ? props.row : null;
  const preset = props.intent === 'preset' ? props.preset : null;
  const [composedSetup, setComposedSetup] = React.useState<MachineSetupV1 | undefined>(preset?.setup);
  const effectivePreset = React.useMemo<MachineSetupPresetInput | null>(
    () => (preset && 'kind' in preset && composedSetup ? { ...preset, setup: composedSetup } : preset),
    [preset, composedSetup],
  );
  const hasComposedApp = Boolean(effectivePreset?.setup?.items?.some((item) => item.kind === 'app'));
  const recipe = props.intent === 'recipe' ? props.item : null;
  const recipeMachineId = props.intent === 'recipe' ? props.machineId : undefined;
  const pickingSetupMachine = preset !== null || recipe !== null;
  const installedMachines = React.useMemo(() => ({ targets: machines.targets.filter(entry =>
    row?.installations.some(installation => installation.machineId === entry.machine.machineId)) }), [machines.targets, row]);
  const removalMachineId = props.intent === 'remove' ? props.machineId : undefined;
  const [selectedIds, setSelectedIds] = React.useState<ReadonlySet<string>>(() => {
    const initial = recipeMachineId ?? removalMachineId ?? (row?.installations.length === 1 ? row.installations[0]!.machineId : null);
    return new Set(initial ? [initial] : []);
  });
  const selectedId = selectedIds.values().next().value;
  const { binding } = useServerCredentialAccountScopeBinding(props.scope.serverId);
  const preparation = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => { preparation.current?.abort(); }, [props.scope.serverId, props.scope.accountId]);
  const [replanning, setReplanning] = React.useState(false);
  const targets = !prepared ? [] : 'targets' in prepared.input ? prepared.input.targets : [prepared.input];
  const setupMachineIds = React.useMemo(() => {
    if (!prepared || !('targets' in prepared.input)) return [];
    return [...new Set([prepared.input.machineId,
      ...prepared.input.targets.map(target => target.machineId),
      ...(prepared.review?.machines ?? []).map(machine => machine.machineId)])];
  }, [prepared]);
  const machineDisplays = useMachineDisplaysByServerId([serverId], { machineIds: setupMachineIds })[serverId];
  const hasOwnEncryptedTarget = prepared && 'targets' in prepared.input && prepared.input.targets.some(target => {
    const access = machineDisplays?.[target.machineId]?.access;
    return access?.custodian.accountId === accountId && access.resourceMode === 'e2ee';
  });
  const hostUnavailableReason = React.useCallback((machineId: string) => {
    const machine = machineDisplays?.[machineId];
    if (hasOwnEncryptedTarget && (machine?.access
      ? machine.access.custodian.accountId !== accountId
      : machine?.isShared === true)) {
      return t('capabilities.store.softwarePage.ownEncryptedSetupPage');
    }
    return undefined;
  }, [accountId, hasOwnEncryptedTarget, machineDisplays]);
  const setupUnavailableReason = prepared ? hostUnavailableReason(prepared.input.machineId) : undefined;
  const nameOf = React.useCallback(
    (machineId: string) => {
      const machine = machines.targets.find(
        (entry) => entry.machine.machineId === machineId,
      )?.machine;
      return machine?.name ?? t('storeInstalled.machineFallback');
    },
    [machines.targets],
  );
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | ActionExecuteFailure | { plan: ActionExecuteFailure; retry: () => void } | null>(null);
  const approval = useActionApprovalContinuation({
    scopeKey: JSON.stringify([
      props.scope.serverId,
      props.scope.accountId,
      selectedId ?? prepared?.input.machineId,
    ]),
    serverId: props.scope.serverId,
    onExecuted: () => {},
  });
  const { requestApproval } = approval;
  const opened = React.useCallback(
    (result: unknown) => {
      const output =
        ManagedMachineActionOutputSchemasV1[props.intent === 'remove' ? MACHINE_SETUP_REMOVE_ACTION_ID_V1 : MACHINE_SETUP_APPLY_ACTION_ID_V1].safeParse(
          result,
        );
      if (!output.success) {
        setError('managed_response_invalid');
        setPending(false);
        return;
      }
      if (prepared && 'retryTarget' in prepared && prepared.retryTarget && prepared.unavailableTargets?.length) {
        const { unavailableTargets, retryTarget } = prepared;
        setReview({ unavailableTargets, retryTarget });
        setSelectedIds(new Set(unavailableTargets.map(target => target.machineId)));
        setPending(false);
      } else {
        onClose();
      }
      actionOperationPresentationCoordinator.openDetailOnStart({
        serverId: props.scope.serverId,
        operationId: output.data.operationId,
      });
    },
    [onClose, prepared, props.scope.serverId, props.intent],
  );
  const install = React.useCallback(async () => {
    if (pending || replanning || !prepared || setupUnavailableReason) return;
    setPending(true);
    setError(null);
    const input = prepared.input;
    const actionId = props.intent === 'remove' ? MACHINE_SETUP_REMOVE_ACTION_ID_V1 : MACHINE_SETUP_APPLY_ACTION_ID_V1;
    let result;
    try {
      if (props.intent === 'remove' && !('targets' in prepared.input)) {
        result = await removeMachineSetupSoftware({ executeAction: execute, prepared: { ...prepared, input: prepared.input },
          context: { surface: 'ui', serverId: props.scope.serverId, expectedAccountId: props.scope.accountId } });
      } else if (pickingSetupMachine && 'targets' in prepared.input) {
        result = await execute.confirmed(MACHINE_SETUP_APPLY_ACTION_ID_V1, prepared.input, {
          surface: 'ui', serverId: props.scope.serverId, expectedAccountId: props.scope.accountId,
        });
      } else if (apply && 'targets' in prepared.input) result = await apply(prepared.input);
      else return;
    } catch {
      setError('managed_request_failed');
      setPending(false);
      return;
    }
    if (!result.ok) {
      setError(result);
      setPending(false);
      return;
    }
    const outcome = classifyHomeActionOutcome(result);
    if (outcome.kind === 'approval_pending') {
      requestApproval(
        createActionApprovalContinuation({
          artifactId: outcome.artifactId,
          actionId,
          scope: { serverId, accountId },
          expectedInput: input,
          onSucceeded: opened,
          onFailed: (code, failure) => {
            setError(failure ?? code);
            setPending(false);
          },
        }),
      );
      return;
    }
    if (outcome.kind === 'completed') opened(outcome.result);
  }, [accountId, apply, opened, pending, pickingSetupMachine, prepared, props.intent, replanning, requestApproval, serverId, setupUnavailableReason]);
  const failPlan = React.useCallback((plan: ActionExecuteFailure, retry: () => void) => {
    setReview(null);
    setError({ plan, retry });
  }, []);
  const changeHost = React.useCallback(async (machineId: string) => {
    if (!prepareOn || replanning || (!retargetOnHostChange && hostUnavailableReason(machineId))) return;
    setReplanning(true);
    setError(null);
    const retry = () => { void changeHost(machineId); };
    try {
      const next = await prepareOn(machineId);
      if (next.ok) setReview(next);
      else failPlan(next, retry);
    } catch {
      failPlan({ ok: false, errorCode: 'managed_request_failed', error: 'managed_request_failed' }, retry);
    } finally {
      setReplanning(false);
    }
  }, [failPlan, hostUnavailableReason, prepareOn, replanning, retargetOnHostChange]);
  const selectPresetPlanningMachine = useEventCallback((machineIds: ReadonlySet<string>, preferredMachineId: string) =>
    selectSoftwarePlanningMachine(machines, machineIds, preferredMachineId));
  const reviewSelection = React.useCallback(async (
    machineId: string, removeItemKeys?: string[], selectedHost?: string, reviewedSetup?: MachineSetupV1,
    retryTarget?: MachineSetupAdmittedPresetApply['retryTarget'],
  ): Promise<void> => {
    if ((!row && !pickingSetupMachine) || !binding?.isCurrent() || binding.accountId !== props.scope.accountId) return;
    const homeId = getServerProfileById(props.scope.serverId)?.serverIdentityId;
    if (!homeId) return;
    preparation.current?.abort();
    const controller = new AbortController();
    preparation.current = controller;
    setReplanning(true);
    setError(null);
    let draft = reviewedSetup ?? composedSetup;
    const retry = () => { void reviewSelection(machineId, removeItemKeys, selectedHost, draft); };
    try {
      const request = { executeAction: execute,
        context: { surface: 'ui' as const, serverId: props.scope.serverId, expectedAccountId: props.scope.accountId, signal: controller.signal },
        homeId, machineId, ...(removeItemKeys === undefined ? {} : { removeItemKeys }),
        isCurrent: () => binding.isCurrent() && !controller.signal.aborted };
      if (recipe && !draft) {
        const setup = await reviewMachineSetupRecipeInputs({ setup: { items: [recipe] },
          context: request.context, isCurrent: request.isCurrent, target: { machineId, executeAction: execute } });
        draft = setup ?? undefined;
      }
      const previousTargets = prepared && 'requestedTargets' in prepared ? prepared.requestedTargets : undefined;
      const next = retryTarget ? await retryTarget(machineId, request, remaining ? 'afterApply' : 'beforeApply')
        : effectivePreset ? await prepareMachineSetupPresetApplyInput({
          ...request,
          preset: effectivePreset,
          draft,
          onRecipeInputsReviewed: (setup) => { draft = setup; setComposedSetup(setup); },
          ...(selectedId !== undefined && selectedIds.size > 1 ? {
            machineId: selectPresetPlanningMachine(selectedIds, selectedId)?.machineId ?? selectedId,
            targets: [...selectedIds].map(id => ({
              machineId: id,
              removeItemKeys: id === machineId && removeItemKeys !== undefined
                ? removeItemKeys : previousTargets?.find(target => target.machineId === id)?.removeItemKeys,
            })),
            selectedMachineId: selectedHost,
          } : {
            ...(selectedHost !== undefined || hasComposedApp ? { selectedMachineId: selectedHost ?? machineId } : {}),
          }),
        })
        : recipe ? draft ? await prepareMachineSetupSourcesAdditionApplyInput({
          ...request, selectedMachineId: machineId, sources: [{ kind: 'direct', setup: draft }],
        }) : null
        : await prepareMachineSetupSoftwareRemoveInput({ ...request, setup: { items: [{ kind: 'softwareRecipe', selection: row!.native }] } });
      if (controller.signal.aborted || !binding.isCurrent()) return;
      if (next === null) {
        if (recipeMachineId) onClose();
        else if (!effectivePreset) setSelectedIds(new Set());
        return;
      }
      if (next.ok) setReview(next);
      else if (retryTarget) setError(next);
      else failPlan(next, retry);
    } catch {
      if (!controller.signal.aborted && binding.isCurrent()) {
        if (retryTarget) setError('managed_request_failed');
        else failPlan({ ok: false, errorCode: 'managed_request_failed', error: 'managed_request_failed' }, retry);
      }
    } finally {
      if (preparation.current === controller) { preparation.current = null; setReplanning(false); }
    }
  }, [binding, composedSetup, effectivePreset, failPlan, hasComposedApp, onClose, pickingSetupMachine, prepared,
    props.scope.accountId, props.scope.serverId, recipe, recipeMachineId, remaining, row, selectedId, selectedIds, selectPresetPlanningMachine]);
  React.useEffect(() => {
    if ((row || recipe) && selectedId) void reviewSelection(selectedId);
  }, [row, recipe, selectedId, binding]);
  const waiting =
    approval.approvalId !== null && approval.approvalId !== undefined;
  const label = props.intent === 'remove' ? t('common.remove') : pickingSetupMachine ? t('common.use') :
    targets.length === 1
      ? t('capabilities.store.softwarePage.installOnOne', {
          machine: nameOf(targets[0]!.machineId),
        })
      : t('capabilities.store.softwarePage.installOnMany', {
          count: targets.length,
        });
  const typedFailure = typeof error === 'string' ? null : error;
  const planFailure = typedFailure && 'plan' in typedFailure ? typedFailure : null;
  const footer = React.useMemo(
    () => (
      <MachineSetupReviewFooter
        prepared={prepared}
        nameOf={nameOf}
        onCancel={onClose}
        cancelTestID="store.software.review.cancel"
        note={remaining ? null : undefined}
        primary={waiting ? undefined : prepared ? {
          label, testID: props.intent === 'remove' ? 'store.software.review.remove' : 'store.software.review.install', loading: pending,
          disabled: pending || replanning || Boolean(setupUnavailableReason), disabledReason: setupUnavailableReason,
          onPress: () => { void install(); },
        } : !remaining && effectivePreset && selectedId && !planFailure?.retry ? {
          label: t('capabilities.store.appPage.review'), testID: 'store.software.review.prepare', loading: replanning, disabled: replanning,
          onPress: () => { void reviewSelection(selectedId); },
        } : undefined}
      />
    ),
    [effectivePreset, install, label, nameOf, onClose, pending, planFailure?.retry, prepared, props.intent, remaining, replanning, reviewSelection, selectedId, setupUnavailableReason, waiting],
  );
  const chrome = React.useMemo(
    () => ({
      kind: 'card' as const,
      // A review is titled by what it installs; its verb is the footer's ("Install on …"). A listing named as an action
      // ("Install a package by name") then never reads twice (round 18 d). Removing says its verb in the title.
      title: props.intent === 'remove' ? t('capabilities.store.softwarePage.removeTitle', { name: props.name }) : props.name,
      subtitle: t(pickingSetupMachine ? 'machinePresets.setup.tab.reviewHelp' : props.intent === 'remove' ? 'capabilities.store.softwarePage.removeDescription' : 'capabilities.store.softwarePage.reviewDescription'),
      footer,
      phonePresentation: 'sheet' as const,
      dimensions: { size: 'md' as const, maxHeightRatio: 0.84 },
    }),
    [footer, pickingSetupMachine, props.name, props.intent],
  );
  useModalCardChrome(props.setChrome, chrome);
  const actionFailure = typedFailure && ('plan' in typedFailure ? typedFailure.plan : typedFailure);
  const failurePresentation = actionFailure ? presentActionExecutionFailure(actionFailure, '') : null;
  const retryTarget = remaining?.retryTarget ?? (prepared && 'retryTarget' in prepared ? prepared.retryTarget : undefined);
  const onRetryTarget = retryTarget
    ? (machineId: string) => { void reviewSelection(machineId, undefined, undefined, undefined, retryTarget); }
    : undefined;
  return (
    <ItemList presentation="grouped" keyboardShouldPersistTaps="handled">
      {waiting ? (
        <AttentionBanner
          testID="store.software.review.waiting"
          tone="neutral"
          title={t('capabilities.store.softwarePage.waitingTitle')}
          description={t('capabilities.store.softwarePage.waitingBody')}
          action={{
            label: t('capabilities.store.softwarePage.openApproval'),
            onPress: () => {
              onClose();
              router.push(
                `/inbox/approvals/${encodeURIComponent(approval.approvalId!)}?serverId=${encodeURIComponent(props.scope.serverId)}` as never,
              );
            },
          }}
        />
      ) : null}
      {!review && ((pickingSetupMachine && !recipeMachineId) || (row && !removalMachineId && row.installations.length > 1)) ? (
        <SectionContentRow>
          <SoftwareMachineSelect testID="store.software.review.machine" machines={pickingSetupMachine ? machines : installedMachines}
            {...(effectivePreset ? { selectedIds, disabled: replanning } : {
              selectedId: selectedId ?? null, placeholder: t('capabilities.store.softwarePage.chooseMachine'),
            })}
            onSelect={({ machine }) => {
              if (effectivePreset) {
                setError(null);
                setSelectedIds(current => {
                  const next = new Set(current);
                  if (!next.delete(machine.machineId)) next.add(machine.machineId);
                  return next;
                });
              } else {
                preparation.current?.abort();
                setReview(null);
                setSelectedIds(new Set([machine.machineId]));
              }
            }} />
        </SectionContentRow>
      ) : null}
      {!review && replanning ? <SurfaceStateCard testID="store.software.review.loading" kind="loading" size="line" title={t('common.loading')} /> : null}
      {!remaining && effectivePreset && 'kind' in effectivePreset ? (
        <SectionContentRow>
          <RoundButton
            testID="store.software.review.addItems"
            size="small"
            display="secondary"
            title={t('machinePresets.setup.addItemsTitle', { name: props.name })}
            disabled={pending || waiting || replanning}
            onPress={() => {
              openMachineSetupAddItems({
                scope: props.scope,
                name: props.name,
                setup: effectivePreset.setup,
                onChange: (nextSetup) => {
                  preparation.current?.abort();
                  setComposedSetup(nextSetup);
                  setReview(null);
                  setError(null);
                },
              });
            }}
          />
        </SectionContentRow>
      ) : null}
      {prepared ? <MachineSetupPlanReview
        testID="store.software.review"
        prepared={prepared}
        nameOf={nameOf}
        disabled={pending || waiting || replanning}
        onRetryTarget={onRetryTarget}
        onReplan={(removeItemKeys) => {
          if (prepareOn) void changeHost(prepared.input.machineId);
          else if (selectedId) void reviewSelection(selectedId, removeItemKeys, effectivePreset ? prepared.review?.machineId ?? undefined : undefined);
        }}
        {...(prepareOn || (effectivePreset && selectedIds.size > 1) ? {
          onChangeHost: (machineId: string) => {
            if (prepareOn) void changeHost(machineId);
            else if (selectedId && !hostUnavailableReason(machineId)) void reviewSelection(selectedId, undefined, machineId);
          },
          ...(retargetOnHostChange ? {
            hostMachines: machines.targets.map(({ machine }) => ({ machineId: machine.machineId, online: machine.online === true })),
          } : { hostUnavailableReason }),
        } : {})}
        {...(row || pickingSetupMachine ? {
          onChangeRemoval: (machineId: string, keys: string[]) => {
            void reviewSelection(machineId, keys, effectivePreset ? prepared.review?.machineId ?? undefined : undefined);
          },
        } : {})}
      /> : remaining ? (
        <ItemGroup title={t('machinePresets.setup.review.machines')}>
          <MachineSetupUnavailableTargetRows
            testID="store.software.review"
            targets={remaining.unavailableTargets}
            nameOf={nameOf}
            onRetryTarget={onRetryTarget}
            disabled={replanning}
          />
        </ItemGroup>
      ) : null}
      {error ? (
        <SurfaceStateCard
          testID="store.software.review.error"
          kind="error"
          size="line"
          title={t(props.intent === 'remove' ? 'capabilities.store.softwarePage.removeFailed' : 'capabilities.store.softwarePage.applyFailed')}
          reason={planFailure ? describeMachineSetupPlanFailure(planFailure.plan, nameOf) : failurePresentation?.reason}
          diagnosticCode={actionFailure?.errorCode ?? (typeof error === 'string' ? error : null)}
          diagnosticDetail={failurePresentation?.technicalDetails.filter(detail => detail.key !== 'code')
            .map(detail => detail.value).join(' · ')}
          action={planFailure?.retry ? {
            label: t('common.retry'), testID: 'store.software.review.retry', onPress: planFailure.retry,
          } : undefined}
        />
      ) : null}
    </ItemList>
  );
}

/** Closing, leaving the Account or removing the modal host settles the same declined consent. */
export function showStoreBrowserExtensionReview(props: Omit<StoreBrowserExtensionReviewProps, 'onDecision'> & Readonly<{
    signal: AbortSignal;
}>): Promise<boolean> {
    if (props.signal.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
        let modalId: string | undefined;
        const settle = (accepted: boolean) => {
            props.signal.removeEventListener('abort', abort);
            resolve(accepted);
        };
        const abort = () => {
            settle(false);
            if (modalId) Modal.hide(modalId);
        };
        props.signal.addEventListener('abort', abort, { once: true });
        modalId = Modal.show({ component: StoreBrowserExtensionReview,
            props: { review: props.review, restartRequired: props.restartRequired, confirmText: props.confirmText, onDecision: settle },
            onRequestClose: () => settle(false), onHostUnmount: () => settle(false),
        });
        if (props.signal.aborted) abort();
    });
}
