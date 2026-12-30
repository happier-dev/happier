import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SCM_HOSTING_REPOSITORY_RESOLVE_ADDRESS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scmActionIdsV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ScmHostingRepositoryResolveAddressResponseV1Schema,
  type ScmHostingRepositoryResolveAddressResponseV1,
} from '@happier-dev/protocol/scm/repositoryClone';
import type { UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { MachineInventoryStatus } from '@/sync/domains/machines/machineInventorySnapshots';
import { isMachineVisibleForLaunchSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

export type ProjectSourceAddressMachines = Readonly<{
  inventoryStatus: MachineInventoryStatus;
  machines: readonly Readonly<
    Pick<Machine, 'id' | 'active'> &
      Partial<
        Pick<
          Machine,
          | 'activeAt'
          | 'kind'
          | 'revokedAt'
          | 'replacedByMachineId'
          | 'availability'
        >
      >
  >[];
  preferredMachineId?: string | null;
}>;
export type ProjectSourceAddressResolution =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'waiting_for_machines'; address: string; preferredMachineId?: string | null }>
  | Readonly<{ kind: 'resolving'; address: string; machineId?: string }>
  | Readonly<{ kind: 'no_reachable_machine'; address: string }>
  /** The Home's Machine list could not be read, or the asked Machine's check failed (then it is named). */
  | Readonly<{ kind: 'unavailable'; address: string; machineId?: string; errorCode?: string }>
  | (ScmHostingRepositoryResolveAddressResponseV1 &
      Readonly<{ address: string; machineId?: string }>);
/** Why an address cannot be used yet, as a translation key; null once it resolved. */
export type ProjectSourceAddressRefusal =
  | 'projects.sources.addressNoMachine'
  | 'projects.sources.backendUnavailable'
  | 'projects.sources.addressUnknown'
  | 'projects.sources.addressUnsupported'
  | 'projects.sources.addressCheckFailed'
  | 'projects.sources.addressInvalid'
  | 'projects.sources.loading';
/** Why a Source's Save is disabled: an address refusal, or no address yet. */
export type ProjectSourceSaveDisabledReason = ProjectSourceAddressRefusal | 'projects.sources.saveNeedsAddress';

/** Source Control's current Machine choice, shared by address and visibility reads. */
export function selectProjectSourceMachine(scope: ServerAccountScope, inventory: ProjectSourceAddressMachines) {
  if (inventory.inventoryStatus !== 'idle') return undefined;
  const reachable = inventory.machines.filter(machine => isMachineVisibleForLaunchSelection(machine)
    && machine.availability?.kind !== 'locked' && isMachineSelectableForFleet(scope, machine));
  return reachable.find(candidate => candidate.id === inventory.preferredMachineId) ?? reachable[0];
}

type Execute = (
  actionId: ActionId,
  input: unknown,
  context?: UiActionExecutorContext,
) => Promise<ActionExecuteResult>;

/**
 * Read a typed address through the SCM Action. An answering Machine can include forge metadata;
 * the App can identify GitHub repositories without a Machine. Resolves to null when aborted.
 */
export async function resolveProjectSourceAddress(
  params: Readonly<{
    text: string;
    scope: ServerAccountScope;
    execute: Execute;
    machines: ProjectSourceAddressMachines;
    signal: AbortSignal;
    onResolving?: (
      resolution: Extract<
        ProjectSourceAddressResolution,
        { kind: 'resolving' }
      >,
    ) => void;
  }>,
): Promise<Readonly<{
  resolution: ProjectSourceAddressResolution;
  refusal: ProjectSourceAddressRefusal | null;
}> | null> {
  const address = params.text.trim();
  if (!address)
    return {
      resolution: { success: true, kind: 'invalid', address },
      refusal: 'projects.sources.addressInvalid',
    };
  if (params.machines.inventoryStatus === 'loading')
    return {
      resolution: { kind: 'waiting_for_machines', address, preferredMachineId: params.machines.preferredMachineId },
      refusal: 'projects.sources.loading',
    };
  if (params.machines.inventoryStatus !== 'idle')
    return {
      resolution: { kind: 'unavailable', address },
      refusal: 'projects.sources.backendUnavailable',
    };
  const machine = selectProjectSourceMachine(params.scope, params.machines);
  const placement = machine ? { machineId: machine.id } : {};
  params.onResolving?.({ kind: 'resolving', address, ...placement });
  let failureCode = 'invalid_response';
  try {
    const outcome = await params.execute(
      SCM_HOSTING_REPOSITORY_RESOLVE_ADDRESS_ACTION_ID_V1,
      { address },
      {
        surface: 'ui',
        serverId: params.scope.serverId,
        expectedAccountId: params.scope.accountId,
        ...(machine ? { externalActionTarget: { kind: 'machine', machineId: machine.id } as const } : {}),
        signal: params.signal,
      },
    );
    if (params.signal.aborted) return null;
    if (!outcome.ok) {
      failureCode = outcome.errorCode;
      throw new Error(outcome.errorCode);
    }
    const result = ScmHostingRepositoryResolveAddressResponseV1Schema.parse(
      outcome.result,
    );
    if (!machine && result.kind === 'unknown') {
      return { resolution: { kind: 'no_reachable_machine', address }, refusal: 'projects.sources.addressNoMachine' };
    }
    return {
      resolution: { ...result, address, ...placement },
      refusal:
        result.kind === 'resolved'
          ? null
          : result.kind === 'invalid'
            ? 'projects.sources.addressInvalid'
            : result.kind === 'unknown'
              ? 'projects.sources.addressUnknown'
              : 'projects.sources.addressUnsupported',
    };
  } catch {
    if (params.signal.aborted) return null;
    // The Machine that was asked could not answer: say which one and why, never that the repository is unsupported.
    return {
      resolution: { kind: 'unavailable', address, ...placement, errorCode: failureCode },
      refusal: 'projects.sources.addressCheckFailed',
    };
  }
}

/**
 * While a Machine reads the address: the line that says which Machine is checking, for every place an address is typed
 * (Source detail, New app, Open). A Machine that has not answered keeps the check pending, so the person is told it is
 * under way instead of facing a bare field; null once it settled or before it starts.
 */
export function presentProjectSourceAddressReading(
  resolution: ProjectSourceAddressResolution,
  machineName: (machineId: string) => string,
): string | null {
  if (resolution.kind !== 'resolving') return null;
  return resolution.machineId ? t('projects.sources.addressResolving', { machine: machineName(resolution.machineId) }) : t('projects.sources.loading');
}

/** The refusal in words; a failed check names the Machine asked, and its cause reads from `presentProjectSourceAddressRefusalCause`. */
export function presentProjectSourceAddressRefusal(
  resolution: ProjectSourceAddressResolution,
  refusal: ProjectSourceSaveDisabledReason,
  machineName: (machineId: string) => string,
): string {
  if (refusal === 'projects.sources.addressCheckFailed') {
    return resolution.kind === 'unavailable' && resolution.machineId
      ? t('projects.sources.addressCheckFailed', { machine: machineName(resolution.machineId) })
      : t('projects.sources.backendUnavailable');
  }
  return t(refusal);
}

/**
 * Why a failed check failed, in the shared Action failure copy; null when the code has no words of its own, so a
 * machine code is never shown in its place. The check is a read that changes nothing, so a lost answer is safe to
 * retry; the refusal's own Try again says so, so the bare retry sentence is no cause worth a second line.
 */
export function presentProjectSourceAddressRefusalCause(resolution: ProjectSourceAddressResolution): string | null {
  if (resolution.kind !== 'unavailable' || !resolution.errorCode) return null;
  const cause = resolveActionExecutionErrorMessage({ code: resolution.errorCode }, '', { closedCodesOnly: true, safeToRetry: true });
  return cause && cause !== t('errors.tryAgain') ? cause : null;
}
