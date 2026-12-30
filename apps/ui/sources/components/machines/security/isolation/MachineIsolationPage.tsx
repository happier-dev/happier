import * as React from 'react';
import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import type { MachineIsolationMutationV1 } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';
import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { readMachineProvisionerAgentNativeSandboxSupportV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { useManagedProvisioners } from '@/components/settings/machines/managed/useManagedProvisioners';
import { qualifyManagedProvisionerAvailabilityInput, readManagedProvisionerAvailabilities } from '@/components/settings/machines/managed/managedProvisionerAvailability';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import {
  MANAGED_PROVISIONER_MARK_SIZE,
  ManagedPresetMark,
  useManagedProvisionerPresentation,
} from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import {
  createPluginUiProjectedActionResolver,
  isPluginProjectedActionExecutable,
} from '@/sync/domains/plugins/ui/projection';
import { useMachineIsolationPolicy } from '@/hooks/machine/useMachineIsolationPolicy';
import { Modal } from '@/modal';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { t } from '@/text';

import {
  usesMachineIsolationSandbox,
  withMachineIsolationLifecycle,
  withMachineIsolationSandbox,
  withMachineIsolationWorkTarget,
  withoutMachineIsolationSandbox,
  type MachineIsolationLifecycle,
  type MachineIsolationWorkKind,
} from './machineIsolationChoices';
import {
  MachineIsolationPageView,
  type MachineIsolationEntryRow,
  type MachineIsolationFailure,
  type MachineIsolationPageViewProps,
  type MachineIsolationProviderSignOutAction,
} from './MachineIsolationPageView';
import { readBundledConfiguredSandboxType } from './machineIsolationSummary';
import { useMachineIsolationPresets } from './useMachineIsolationSummary';
import { describeMachineIsolationAvailability } from './MachineIsolationAvailability';
import { MachineIsolationAddSandboxModal, type MachineIsolationAddedSandbox } from './MachineIsolationAddSandboxModal';
import { randomUUID } from '@/platform/randomUUID';
import { useHostMachineSandboxes } from '@/components/settings/machines/managed/useHostMachineSandboxes';
import { projectManagedPresetAllocationCounts } from '@/components/settings/machines/managed/hostMachineSandboxes';


type SaveFailure = Readonly<
  | { kind: 'failed'; mutation: MachineIsolationMutationV1; code?: string; message?: string }
  | { kind: 'conflict' }
>;
type ViewBase = Omit<MachineIsolationPageViewProps, 'entries' | 'checkFailure'>;

/**
 * Machine → Security → Isolation. The policy is the synced Machine metadata read by `useMachineIsolationPolicy`, so it
 * stays visible offline; every change is one `machines.isolation.set` with the complete policy. Choosing never creates
 * a sandbox: they are created when work starts.
 */
export function MachineIsolationPage(
  props: Readonly<{
    serverId: string;
    machine: Machine;
    machineName: string;
    online: boolean | null;
    /** Another door asked to add a sandbox for this kind of work: the add flow opens once, then the intent clears. */
    addFor?: MachineIsolationWorkKind;
    onAddHandled?: () => void;
  }>,
) {
  const { serverId, machine, machineName } = props;
  const isolation = useMachineIsolationPolicy({ serverId, machine });
  const { policy, preparePolicySave, savePolicy, targetKey } = isolation;
  const latestPolicy = React.useRef(policy);
  latestPolicy.current = policy;
  const latestTarget = React.useRef(targetKey);
  latestTarget.current = targetKey;
  const [failedSave, setFailedSave] = React.useState<Readonly<{ targetKey: string; failure: SaveFailure }> | null>(null);
  const failure = failedSave?.targetKey === targetKey ? failedSave.failure : null;
  const controller = React.useMemo<ManagedControllerV1 | undefined>(
    () =>
      machine.installationId
        ? { machineId: machine.id, installationId: machine.installationId }
        : undefined,
    [machine.id, machine.installationId],
  );
  const { readOnlyReason, offline } = describeMachineIsolationAvailability(machine, props.online);

  const submitSave = React.useCallback(
    async (mutation: MachineIsolationMutationV1) => {
      if (latestTarget.current !== targetKey) return;
      setFailedSave(null);
      const showFailure = (failure: SaveFailure) => {
        if (latestTarget.current === targetKey) setFailedSave({ targetKey, failure });
      };
      try {
        const attempt = await savePolicy(mutation);
        if (!attempt) return;
        const { result, status } = attempt;
        if (
          status === 'applied' ||
          status === 'satisfied' ||
          status === 'unchanged' ||
          status === 'cancelled'
        )
          return;
        if (status === 'conflict') {
          showFailure({ kind: 'conflict' });
          return;
        }
        if (!result.ok && result.errorCode === 'action_account_scope_changed')
          return;
        showFailure({
          kind: 'failed',
          mutation,
          code: result.ok ? (status ?? 'invalid_result') : result.errorCode,
          message: result.ok
            ? undefined
            : resolveActionExecutionErrorMessage(result, t('machineDetailPage.isolation.saveFailed')),
        });
      } catch {
        showFailure({ kind: 'failed', mutation, code: 'unavailable' });
      }
    },
    [savePolicy, targetKey],
  );
  const save = React.useCallback((policy: MachineIsolationPolicyV1) => {
    const mutation = preparePolicySave(policy);
    if (mutation) void submitSave(mutation);
  }, [preparePolicySave, submitSave]);
  const onChooseTarget = React.useCallback(
    (kind: MachineIsolationWorkKind, id: string | null) => {
      if (latestPolicy.current)
        void save(
          withMachineIsolationWorkTarget(latestPolicy.current, kind, id),
        );
    },
    [save],
  );
  const onChooseLifecycle = React.useCallback(
    (kind: MachineIsolationWorkKind, lifecycle: MachineIsolationLifecycle) => {
      if (latestPolicy.current)
        void save(
          withMachineIsolationLifecycle(latestPolicy.current, kind, lifecycle),
        );
    },
    [save],
  );
  const onToggleNative = React.useCallback(
    (on: boolean) => {
      if (latestPolicy.current)
        void save({ ...latestPolicy.current, agentNativeSandboxEnabled: on });
    },
    [save],
  );
  const onRemove = React.useCallback(
    (entry: MachineIsolationEntryRow) => {
      const remove = () => {
        if (latestPolicy.current)
          void save(withoutMachineIsolationSandbox(latestPolicy.current, entry.id));
      };
      // Nothing runs in it, so nothing is lost: adding it again is the same two presses.
      if (latestPolicy.current && !usesMachineIsolationSandbox(latestPolicy.current, entry.id)) {
        remove();
        return;
      }
      void Modal.confirm(
        t('machineDetailPage.isolation.sandboxes.removeTitle', {
          name: entry.name,
        }),
        t('machineDetailPage.isolation.sandboxes.removeBody'),
        {
          confirmText: t('machineDetailPage.isolation.sandboxes.remove'),
          destructive: true,
        },
      ).then((confirmed) => {
        if (confirmed) remove();
      });
    },
    [save],
  );
  const canAdd = readOnlyReason === null && isolation.snapshot.status === 'ready';
  const openAdd = React.useCallback((useFor?: MachineIsolationWorkKind) => {
    Modal.show({ component: MachineIsolationAddSandboxModal, props: { serverId, controller, machineName,
      ...(useFor ? { useFor } : {}),
      onAdded: (entry: MachineIsolationAddedSandbox) => {
        if (latestPolicy.current) void save(withMachineIsolationSandbox(latestPolicy.current, { ...entry, ...(useFor ? { useFor } : {}) }, randomUUID).policy);
      } } });
  }, [serverId, controller, machineName, save]);
  const onAdd = React.useCallback(() => openAdd(), [openAdd]);
  const { addFor, onAddHandled } = props;
  React.useEffect(() => {
    if (!addFor || !canAdd) return;
    onAddHandled?.();
    openAdd(addFor);
  }, [addFor, canAdd, onAddHandled, openAdd]);
  const onRetryRead = React.useCallback(() => {
    void getSyncSingleton()
      .refreshMachines({ serverId, machineId: machine.id })
      .catch(() => {});
  }, [machine.id, serverId]);

  const saveFailure: MachineIsolationFailure | null =
    failure?.kind === 'conflict'
      ? { title: t('machineDetailPage.isolation.changed') }
      : failure?.code === 'presetNotOwnedByMachineOwner'
        ? { title: t('machineDetailPage.isolation.sandboxes.presetOwnerRequired'), code: failure.code }
      : failure
        ? {
            title: failure.message ?? t('machineDetailPage.isolation.saveFailed'),
            code: failure.code,
            onRetry: () => {
              void submitSave(failure.mutation);
            },
          }
        : null;
  const view: ViewBase = {
    machineName,
    status: isolation.snapshot.status,
    policy,
    readOnlyReason,
    offline,
    busy: isolation.saving,
    saveFailure,
    onRetryRead,
    onChooseTarget,
    onChooseLifecycle,
    onToggleNative,
    onRemove,
    // A manager sees the add row even offline (disabled there, like every control on the page).
    ...(isolation.snapshot.status === 'ready' && canManageMachine(machine) ? { onAdd } : {}),
  };
  // Presets and sandbox type declarations are read only once a sandbox is configured.
  return policy && Object.keys(policy.configuredSandboxes).length > 0 ? (
    <MachineIsolationConfiguredPage
      {...view}
      policy={policy}
      serverId={serverId}
      controller={controller}
    />
  ) : (
    <MachineIsolationPageView
      {...view}
      entries={NO_ENTRIES}
      checkFailure={null}
    />
  );
}

const NO_ENTRIES: readonly MachineIsolationEntryRow[] = Object.freeze([]);

function MachineIsolationConfiguredPage(
  props: ViewBase &
    Readonly<{
      policy: MachineIsolationPolicyV1;
      serverId: string;
      controller: ManagedControllerV1 | undefined;
    }>,
) {
  const { policy, serverId, controller, ...view } = props;
  const presets = useMachineIsolationPresets(serverId, policy);
  // Running (MACH-PRESETS-DATA-1119): this host's live sandboxes per preset, from the existing managed inventory;
  // nothing is said while that read hasn't settled or a sandbox's power is unknown.
  const host = useHostMachineSandboxes({ serverId, controller });
  const hostSettled = host.entry?.status === 'ready';
  const running = React.useMemo(
    () => (hostSettled && controller ? projectManagedPresetAllocationCounts(host.sandboxes, controller) : null),
    [controller, host.sandboxes, hostSettled],
  );
  const approvalHandler = React.useRef<(registration: ActionApprovalRegistration) => void>(() => {});
  const onApprovalPending = React.useCallback((registration: ActionApprovalRegistration) => approvalHandler.current(registration), []);
  const catalog = useManagedProvisioners(serverId, onApprovalPending, controller);
  const approval = useActionApprovalContinuation({ serverId,
    scopeKey: JSON.stringify([serverId, catalog.binding?.accountId, controller?.machineId, controller?.installationId]), onExecuted() {} });
  approvalHandler.current = approval.requestApproval;
  const accountScope = catalog.binding?.scope ?? null;
  const catalogSettled = !catalog.loading && !catalog.error;
  const presentation = useManagedProvisionerPresentation({
    serverId,
    controller,
    accountScope,
    purpose: 'repair',
    onApprovalPending,
  });
  const signOutChecks = React.useMemo(() => {
    const homeId = catalog.homeId;
    if (!controller || !homeId) return [];
    const resolveAction = createPluginUiProjectedActionResolver(presentation.projection.actionsById);
    return Object.entries(policy.configuredSandboxes).flatMap(([id, configured]) => {
      const key = buildQualifiedPluginContributionKey(configured.provisioner);
      const provisioner = catalog.provisionersByKey.get(key);
      const launch = presets.byEntry.get(id)?.launch;
      if (!provisioner || !launch || !isPluginProjectedActionExecutable(resolveAction({
        pluginId: configured.provisioner.pluginId, localId: 'sign-out',
      }))) return [];
      return [{ key, pluginId: configured.provisioner.pluginId, occurrenceId: provisioner.occurrenceId,
        nativeInput: qualifyManagedProvisionerAvailabilityInput({ homeId, controller,
          contribution: configured.provisioner, ...(launch.credentials ? { credentials: launch.credentials } : {}) },
        provisioner.descriptor, launch.choices) }];
    });
  }, [controller, catalog.homeId, catalog.provisionersByKey, policy.configuredSandboxes, presets.byEntry, presentation.projection.actionsById]);
  const [providerChecks, setProviderChecks] = React.useState<Readonly<{
    requests: typeof signOutChecks;
    binding: typeof catalog.binding;
    results: readonly Awaited<ReturnType<typeof readManagedProvisionerAvailabilities>[number]>[];
  }> | null>(null);
  React.useEffect(() => {
    const { binding, client } = catalog;
    if (!binding || !client || catalog.reading || signOutChecks.length === 0
      || !signOutChecks.every(check => catalog.isCurrentFor(check.key))) return;
    const abort = new AbortController();
    const retirement = binding.onRetire(() => abort.abort());
    const publish = (results: NonNullable<typeof providerChecks>['results']) => {
      if (abort.signal.aborted || !binding.isCurrent()) return;
      setProviderChecks(previous => previous?.requests === signOutChecks && previous.binding === binding
        && previous.results.every((result, index) => result === results[index]) ? previous
        : { requests: signOutChecks, binding, results });
    };
    void Promise.all(readManagedProvisionerAvailabilities({ binding, client, signal: abort.signal, onApprovalPending }, signOutChecks))
      .then(publish).catch(() => publish(signOutChecks.map(() => ({ kind: 'failed', code: 'unavailable' }))));
    return () => { abort.abort(); retirement.dispose(); };
  }, [catalog.binding, catalog.client, catalog.reading, catalog.isCurrentFor, signOutChecks, onApprovalPending]);
  const signOutAbortRef = React.useRef<AbortController | null>(null);
  React.useEffect(
    () => () => {
      signOutAbortRef.current?.abort();
    },
    [],
  );
  const [pendingSignOutPluginId, setPendingSignOutPluginId] = React.useState<string | null>(null);
  const [providerActionFailure, setProviderActionFailure] = React.useState<MachineIsolationFailure | null>(null);
  const invokeProviderSignOut = React.useCallback(
    (pluginId: string) => {
      const binding = catalog.binding;
      if (!binding?.isCurrent()) return;
      signOutAbortRef.current?.abort();
      const abort = new AbortController();
      signOutAbortRef.current = abort;
      setPendingSignOutPluginId(pluginId);
      setProviderActionFailure(null);
      void presentation
        .repair({ action: { pluginId, localId: 'sign-out' }, input: {} }, binding, abort.signal)
        .then((outcome) => {
          if (abort.signal.aborted || !binding.isCurrent()) return;
          if (outcome.ok) {
            catalog.refresh();
          } else {
            setProviderActionFailure({
              title: outcome.message ?? t('machineMaintenance.providerSignOutFailed'),
              code: outcome.code,
            });
          }
        })
        .catch(() => {
          if (abort.signal.aborted || !binding.isCurrent()) return;
          setProviderActionFailure({
            title: t('machineMaintenance.providerSignOutFailed'),
            code: 'unavailable',
          });
        })
        .finally(() => {
          setPendingSignOutPluginId((current) => (current === pluginId ? null : current));
        });
    },
    [catalog.binding, catalog.refresh, presentation.repair],
  );
  const providerSignOutActions = React.useMemo<readonly MachineIsolationProviderSignOutAction[]>(() => {
    if (providerChecks?.requests !== signOutChecks || providerChecks.binding !== catalog.binding) return [];
    const resolveAction = createPluginUiProjectedActionResolver(presentation.projection.actionsById);
    const seenPlugins = new Set<string>();
    const actions: MachineIsolationProviderSignOutAction[] = [];
    for (const [index, { key, pluginId }] of signOutChecks.entries()) {
      if (seenPlugins.has(pluginId)) continue;
      const check = providerChecks.results[index];
      if (check?.kind !== 'succeeded' || check.value.available !== true) continue;
      const contributed = resolveAction({ pluginId, localId: 'sign-out' });
      if (!isPluginProjectedActionExecutable(contributed)) continue;
      seenPlugins.add(pluginId);
      const provisioner = catalog.provisionersByKey.get(key);
      actions.push({
        pluginId,
        title: presentation.localized(pluginId, contributed.title),
        providerTitle: provisioner
          ? presentation.localized(pluginId, provisioner.descriptor.title)
          : pluginId,
        disabled: pendingSignOutPluginId === pluginId,
        onPress: () => invokeProviderSignOut(pluginId),
      });
    }
    return actions;
  }, [
    catalog.binding,
    catalog.provisionersByKey,
    invokeProviderSignOut,
    pendingSignOutPluginId,
    providerChecks,
    signOutChecks,
    presentation.localized,
    presentation.projection.actionsById,
  ]);
  const entries = React.useMemo(
    () =>
      Object.entries(policy.configuredSandboxes).map(
        ([id, configured]): MachineIsolationEntryRow => {
          const preset = presets.byEntry.get(id) ?? null;
          const key = buildQualifiedPluginContributionKey(
            configured.provisioner,
          );
          const provisioner = catalog.provisionersByKey.get(key);
          return {
            id,
            name:
              preset?.name ??
              (provisioner
                ? presentation.localized(configured.provisioner.pluginId, provisioner.descriptor.title)
                : readBundledConfiguredSandboxType(configured)) ??
              t('homeSettings.choices.sandbox'),
            supportsAgentNativeSandbox:
              provisioner && preset?.launch
                ? readMachineProvisionerAgentNativeSandboxSupportV1(
                    provisioner.descriptor,
                    preset.launch.choices,
                  )
                : null,
            missingType: catalogSettled && !provisioner,
            ...(running && !running.get(configured.presetId)?.powerUnknown
              ? { running: running.get(configured.presetId)?.running ?? 0 } : {}),
            serverId,
            accountScope,
            ...(preset
              ? {
                  mark: (
                    <ManagedPresetMark
                      serverId={serverId}
                      accountScope={accountScope}
                      preset={preset}
                      size={MANAGED_PROVISIONER_MARK_SIZE.row}
                    />
                  ),
                  preset,
                }
              : {}),
          };
        },
      ),
    [
      policy.configuredSandboxes,
      presets.byEntry,
      catalog.provisionersByKey,
      catalogSettled,
      presentation.localized,
      running,
      serverId,
      accountScope,
    ],
  );
  const checkFailure: MachineIsolationFailure | null = catalog.error
    ? {
        title: t('machineDetailPage.isolation.sandboxes.checkFailed'),
        code: catalog.error,
        onRetry: catalog.refresh,
      }
    : null;
  return (
    <>
      {approval.approvalId ? <AttentionBanner testID="machine-isolation-provider-check-approval"
        title={t('approvals.title')} description={t('approvals.status.open')}
        action={{ label: t('approvals.details'), onPress: approval.openApproval }} /> : null}
      <MachineIsolationPageView
        {...view}
        policy={policy}
        entries={entries}
        checkFailure={checkFailure}
        providerSignOutActions={providerSignOutActions}
        providerActionFailure={providerActionFailure}
      />
    </>
  );
}
