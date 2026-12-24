import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMachineFields } from '@/sync/store/hooks';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachineSecurityInspectResultV1 } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { randomUUID } from '@/platform/randomUUID';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useMachineUpdates, type UseMachineUpdatesInput } from './useMachineUpdates';
import { useScopedActionRun } from './useScopedActionRun';

const execute = createFrontDoorActionExecute();

/** Check as administrator: idle, running (its operation may ask for the administrator password), or its typed failure. */
export type MachineSecurityAdministratorCheckState =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'checking'; requestId: string }>
  | Readonly<{ kind: 'failed'; failure: Extract<ActionExecuteResult, { ok: false }> }>;

type SecurityObservationInput = UseMachineUpdatesInput & Readonly<{
  installationId?: string | null;
  canManage?: boolean;
}>;

const SECURITY_OBSERVATION_FIELDS = [
  { section: 'daemonState', field: 'adminAccess' },
  { section: 'metadata', field: 'adminAccess' },
  { section: 'daemonState', field: 'agentIsolation' },
  { section: 'metadata', field: 'agentIsolation' },
  { section: 'daemonState', field: 'reachability' },
] as const;

export function useMachineSecurityObservation(input: SecurityObservationInput) {
  const presented = useLayoutPresentationActive();
  const enabled = input.enabled && presented;
  const updates = useMachineUpdates({ ...input, enabled }, true);
  const { projection, failure, publishedUpdates, refresh } = updates;
  const options = { serverId: input.serverId, enabled: enabled && input.reachable === true };
  const [admin, adminMeta, isolation, isolationPolicy, reachability] = useMachineFields(
    input.machineId,
    SECURITY_OBSERVATION_FIELDS,
    options,
  );
  const adminMode = adminMeta?.mode;
  const last = React.useRef<Readonly<{ refresh: typeof refresh; facts: readonly unknown[] }> | null>(null);
  React.useEffect(() => {
    const before = last.current;
    const facts = [publishedUpdates, admin, adminMode, isolation, isolationPolicy, reachability];
    last.current = { refresh, facts };
    if (!options.enabled || before?.refresh !== refresh) return;
    const updatesChanged = publishedUpdates !== before.facts[0];
    const otherFactChanged = facts.slice(1).some((fact, index) => fact !== before.facts[index + 1]);
    if (!updatesChanged && !otherFactChanged) return;
    // The initial/open inspect publishes its own updates observation back to the store.
    // Do not fire a second settled inspect RPC when the echoed updates match the active projection.
    if (!otherFactChanged && updatesChanged && projection?.updates !== undefined
      && sameStrictJsonValue(publishedUpdates, projection.updates)) {
      return;
    }
    void refresh('settled');
  }, [admin, adminMode, isolation, isolationPolicy, options.enabled, projection?.updates, publishedUpdates, reachability, refresh]);
  const administratorCheck = useMachineSecurityAdministratorCheck(input);
  const { clear } = administratorCheck;
  // Check again asks the Machine afresh, so the administrator's one-off result gives way to the new passive read.
  const explicitRefresh = React.useCallback((observation?: 'settled') => {
    if (!observation) clear();
    return refresh(observation);
  }, [clear, refresh]);
  const shown = administratorCheck.projection ?? projection;
  const status: 'offline' | 'ready' | 'failed' | 'unsupported' | 'reading' = input.reachable === false ? 'offline'
    : shown ? 'ready'
    : failure ? 'failed'
    : updates.read.kind === 'settled' ? 'unsupported' : 'reading';
  return {
    projection: shown, checking: updates.refreshing,
    checkedAt: administratorCheck.projection ? administratorCheck.checkedAt : updates.checkedAt, updates: { ...updates, projection: shown, refresh: explicitRefresh }, status, failure,
    refresh: explicitRefresh, administratorCheck,
  };
}

/**
 * The one visible elevation on Security (P20-R05): the setup Plan check with `checkAccess: 'administrator'`, one
 * elevation in its own operation, whose `security` is the same projection the passive read gives with the protected
 * facts read. The result stays on this screen; it is never fetched again through the passive inspect.
 */
function useMachineSecurityAdministratorCheck(input: SecurityObservationInput) {
  const { lifetime, run, abort } = useScopedActionRun(input.serverId);
  const scope = React.useMemo(() => lifetime && input.canManage ? {
    lifetime, machineId: input.machineId, installationId: input.installationId,
  } : null, [lifetime, input.canManage, input.machineId, input.installationId]);
  const [record, setRecord] = React.useState<Readonly<{
    scope: NonNullable<typeof scope>;
    state: MachineSecurityAdministratorCheckState;
    projection: MachineSecurityInspectResultV1 | null;
    checkedAt?: number;
  }> | null>(null);
  const current = record?.scope === scope ? record : null;
  const state = current?.state ?? { kind: 'idle' as const };
  React.useEffect(() => abort, [abort, scope]);
  const check = React.useCallback(async () => {
    if (!scope || state.kind === 'checking') return;
    const requestId = randomUUID();
    const actionInput = { homeId: scope.lifetime.scope.serverId, machineId: scope.machineId, mode: 'check',
      checkAccess: 'administrator' } as const;
    setRecord(previous => ({ scope, state: { kind: 'checking', requestId },
      projection: previous?.scope === scope ? previous.projection : null }));
    const settled = await run(MACHINE_SETUP_PLAN_ACTION_ID_V1, actionInput, (signal, bound) =>
      execute(MACHINE_SETUP_PLAN_ACTION_ID_V1, actionInput, { surface: 'ui', serverId: input.serverId,
        expectedAccountId: bound.scope.accountId, actionRequestId: requestId, signal }), () => {});
    if (!settled) return;
    const finish = (state: MachineSecurityAdministratorCheckState, projection?: MachineSecurityInspectResultV1) =>
      setRecord(previous => previous?.scope === scope ? { ...previous, state,
        ...(projection ? { projection, checkedAt: Date.now() } : {}) } : previous);
    if (!settled.ok) {
      const declined = settled.errorCode === 'cancelled' || settled.errorCode === 'approval_canceled'
        || settled.errorCode === 'approval_declined';
      finish(declined ? { kind: 'idle' } : { kind: 'failed', failure: settled });
      return;
    }
    const parsed = MachineSetupPlanResultV1Schema.safeParse(settled.result);
    if (!parsed.success || !parsed.data.security) {
      finish({ kind: 'failed', failure: { ok: false, errorCode: 'action_invalid_output', error: 'action_invalid_output' } });
      return;
    }
    finish({ kind: 'idle' }, parsed.data.security);
  }, [input.serverId, scope, run, state.kind]);
  // While it runs, the operation owner carries the administrator-password question (the System Task card).
  const operation = useActionOperation(null, state.kind === 'checking' ? {
    machineId: input.machineId, actionId: MACHINE_SETUP_PLAN_ACTION_ID_V1, lifetime, requestId: state.requestId,
  } : undefined);
  const clear = React.useCallback(() => setRecord(previous => previous?.projection ? { ...previous, projection: null } : previous), []);
  return { state, run: check, operation: state.kind === 'checking' ? operation : null, projection: current?.projection ?? null,
    checkedAt: current?.checkedAt ?? null, clear };
}
