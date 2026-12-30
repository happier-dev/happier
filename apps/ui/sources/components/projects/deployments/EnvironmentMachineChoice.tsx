import * as React from 'react';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { prepareMachineSetupSoftwareApplyInput, readMachineSetupSoftwareCurrentPlan } from '@/components/settings/machines/managed/machineSetupSoftware';
import { readMachineSetupRecipeInputState } from '@/components/settings/machines/managed/machineSetupRecipeInputsModel';
import { usePluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import type { MachineSetupPreparedApply } from '@/components/settings/machines/managed/machineSetupReview';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { subscribeMachineWatchRecovery } from '@/sync/ops/scm/subscribeMachineWatchRecovery';

import { buildDeployHostCheckTargetV1, buildDeployHostObserveTargetV1, DEPLOY_HOST_DOCKER_ITEM, readDeployHostRecipe, readDeployHostReadiness, type DeployHostReadiness } from '@happier-dev/protocol/deployments/deployHostReadiness';

import { readDeploymentActionError } from './deploymentActionOutcome';

function readHostReadinessFailure(error: unknown) {
  const outcome = readDeploymentActionError(error);
  const code = outcome.kind === 'refused' && outcome.code !== 'unknown_error' ? outcome.code : 'managed_request_failed';
  return outcome.kind === 'refused' && outcome.failure ? outcome.failure : { ok: false as const, errorCode: code, error: code };
}

const frontDoor = createFrontDoorActionExecute();
const HOST_RECIPE_SECTIONS = Object.freeze(['familiesById.machineRecipes']);
type HostRefreshRequest = Readonly<{ lifetime: ServerAccountScopeLifetime; machineId: string }>;
type HostCurrentState = Readonly<{ lifetime: ServerAccountScopeLifetime; machineId: string;
  /** The refresh this answer belongs to; a newer one is still being read. */
  refreshRequest: HostRefreshRequest | null;
  result: Awaited<ReturnType<typeof readMachineSetupSoftwareCurrentPlan>>; readiness: DeployHostReadiness;
  setup: MachineSetupV1 }>;

/**
 * Reads current readiness once per choice; a read that failed runs again when its Home or Machine reconnects. Required recipe inputs settle inline before an explicit effects
 * review, through the same Software preparation Store uses; Apply retains that exact reviewed input.
 */
export function useDeployHostReadiness(lifetime: ServerAccountScopeLifetime | null, machineId: string | null) {
  const [state, setState] = React.useState<HostCurrentState | null>(null);
  const [reviewState, setReviewState] = React.useState<Readonly<{ current: HostCurrentState; pending: boolean;
    prepared: MachineSetupPreparedApply | null }> | null>(null);
  const reviewController = React.useRef<AbortController | null>(null);
  const [settledByLifetime] = React.useState(() => ({ current: new WeakMap<ServerAccountScopeLifetime, Map<string, HostCurrentState>>() }));
  const readSettled = (targetLifetime: ServerAccountScopeLifetime | null, targetMachineId: string | null) =>
    targetLifetime && targetMachineId ? settledByLifetime.current.get(targetLifetime)?.get(targetMachineId) ?? null : null;
  const [refreshRequest, setRefreshRequest] = React.useState<HostRefreshRequest | null>(null);
  const refresh = React.useCallback((targetLifetime: ServerAccountScopeLifetime, targetMachineId: string) => {
    settledByLifetime.current.get(targetLifetime)?.delete(targetMachineId);
    setReviewState(previous => previous?.current.lifetime === targetLifetime && previous.current.machineId === targetMachineId
      ? null : previous);
    setRefreshRequest({ lifetime: targetLifetime, machineId: targetMachineId });
  }, [settledByLifetime]);
  const selectedRefresh = refreshRequest?.lifetime === lifetime && refreshRequest.machineId === machineId ? refreshRequest : null;
  React.useEffect(() => {
    if (!lifetime || !machineId) return;
    const cached = readSettled(lifetime, machineId);
    if (cached) {
      setState(previous => previous === cached ? previous : cached);
      return () => { reviewController.current?.abort(); };
    }
    const controller = new AbortController();
    const serverId = lifetime.scope.serverId;
    const homeId = getServerProfileById(serverId)?.serverIdentityId ?? serverId;
    const isCurrent = () => !controller.signal.aborted && lifetime.isCurrent();
    const target = { homeId, machineId };
    const readPlan = async (planTarget: Parameters<typeof readMachineSetupSoftwareCurrentPlan>[0]['targets'][number]) => {
      const plan = await readMachineSetupSoftwareCurrentPlan({ executeAction: frontDoor,
        context: { surface: 'ui', serverId, expectedAccountId: lifetime.scope.accountId, signal: controller.signal },
        ...target, targets: [planTarget], selectedMachineId: machineId, isCurrent });
      if (!plan.ok) return plan;
      const row = plan.plan.targets.find(row => row.homeId === homeId && row.machineId === machineId);
      if (!row) return { ok: false as const, errorCode: 'managed_response_invalid', error: 'managed_response_invalid' };
      return 'status' in row
        ? { ok: false as const, errorCode: row.errorCode, error: row.errorCode, details: { reason: row.reason } }
        : plan;
    };
    let outcome: 'pending' | 'failed' | 'answered' = 'pending';
    let recoveredWhilePending = false;
    const stopRecovery = subscribeMachineWatchRecovery({ machineId, serverId, account: lifetime,
      hasReadyWatch: () => outcome === 'answered' }, () => {
      if (!isCurrent()) return;
      if (outcome === 'failed') refresh(lifetime, machineId);
      else recoveredWhilePending = true;
    });
    const settle = (result: HostCurrentState['result'], readiness: DeployHostReadiness = 'unknown') => {
      if (!isCurrent()) return;
      outcome = result.ok ? 'answered' : 'failed';
      // The connection came back while this read was still failing on the old one.
      if (!result.ok && recoveredWhilePending) { refresh(lifetime, machineId); return; }
      const next: HostCurrentState = { lifetime, machineId, refreshRequest: selectedRefresh, result, readiness,
        setup: { items: [result.ok ? readDeployHostRecipe(result.plan, machineId)?.item ?? DEPLOY_HOST_DOCKER_ITEM : DEPLOY_HOST_DOCKER_ITEM] } };
      if (result.ok) {
        let byMachine = settledByLifetime.current.get(lifetime);
        if (!byMachine) {
          byMachine = new Map();
          settledByLifetime.current.set(lifetime, byMachine);
        }
        byMachine.set(machineId, next);
      }
      setState(next);
    };
    async function observe() {
      const primary = await readPlan(buildDeployHostObserveTargetV1(target));
      const current = !primary.ok && primary.errorCode === 'invalid_parameters' ? await readPlan(target) : primary;
      const checkTarget = current.ok && buildDeployHostCheckTargetV1(current.plan, target);
      const observed = checkTarget ? await readPlan(checkTarget) : current;
      if (!observed.ok) settle(observed);
      else settle(current, machineId ? readDeployHostReadiness(observed.plan, machineId) : 'unknown');
    }
    void observe().catch(error => settle(readHostReadinessFailure(error)));
    return () => { stopRecovery(); controller.abort(); reviewController.current?.abort(); };
  }, [lifetime, machineId, refresh, selectedRefresh]);
  const current = state?.machineId === machineId && state.lifetime === lifetime
    ? state
    : readSettled(lifetime, machineId);
  const currentReadiness = current?.readiness ?? null;
  const readFailed = current?.result.ok === false;
  const activeReview = reviewState?.current === current ? reviewState : null;
  const prepared = activeReview?.prepared ?? (current?.result.ok === false ? current.result : null);
  const readiness = prepared && machineId ? readDeployHostReadiness(prepared, machineId) : currentReadiness;
  const editable = current?.result.ok === true && currentReadiness === 'needsSetup' && readiness !== 'ready';
  const projection = usePluginUiProjectionCurrentness({ machineId, serverId: lifetime?.scope.serverId,
    enabled: editable, sections: HOST_RECIPE_SECTIONS });
  const inputs = React.useMemo(() => current ? readMachineSetupRecipeInputState(current.setup, projection.pluginUiProjection) : null,
    [current, projection.pluginUiProjection]);
  const reviewing = activeReview?.pending === true;
  const canReview = editable && projection.interactionEnabled && inputs?.valid === true && !reviewing;
  const setSetup = (setup: MachineSetupV1) => {
    if (!current) return;
    reviewController.current?.abort();
    setReviewState(null);
    const next = { ...current, setup };
    if (current.result.ok) {
      let byMachine = settledByLifetime.current.get(current.lifetime);
      if (!byMachine) {
        byMachine = new Map();
        settledByLifetime.current.set(current.lifetime, byMachine);
      }
      byMachine.set(current.machineId, next);
    }
    setState(previous => previous === current || previous === null ? next : previous);
  };
  const review = async () => {
    if (!current?.result.ok || !canReview) return;
    reviewController.current?.abort();
    const controller = new AbortController();
    reviewController.current = controller;
    setReviewState({ current, pending: true, prepared: null });
    const serverId = current.lifetime.scope.serverId;
    const homeId = getServerProfileById(serverId)?.serverIdentityId ?? serverId;
    const isCurrent = () => !controller.signal.aborted && current.lifetime.isCurrent();
    let next: MachineSetupPreparedApply;
    try {
      next = await prepareMachineSetupSoftwareApplyInput({ executeAction: frontDoor,
        context: { surface: 'ui', serverId, expectedAccountId: current.lifetime.scope.accountId, signal: controller.signal },
        homeId, machineId: current.machineId, targets: [{ homeId, machineId: current.machineId }], selectedMachineId: current.machineId,
        currentPlan: current.result.plan, setup: current.setup, intent: 'edit', isCurrent });
    } catch (error) { next = readHostReadinessFailure(error); }
    if (isCurrent()) setReviewState({ current, pending: false, prepared: next });
  };
  return { prepared, readiness, readFailed, rereading: readFailed && current?.refreshRequest !== selectedRefresh,
    setup: editable && current ? current.setup : null, inputProjection: editable ? projection.pluginUiProjection : null,
    setSetup, canReview, reviewing, review, refresh };
}
