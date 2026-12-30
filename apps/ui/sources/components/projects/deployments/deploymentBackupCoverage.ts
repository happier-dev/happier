import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import type { ProjectReadinessReadInputV1, ProjectReadinessReadResultV1 } from '@happier-dev/protocol/projects/readinessV1';

type Environment = Pick<DeploymentEnvironmentHeaderV1, 'id' | 'serverId' | 'projectSourceId' | 'controllerMachineId' | 'revision'>;
export type BackupReadinessObservation = Readonly<{ input: ProjectReadinessReadInputV1;
  result: ProjectReadinessReadResultV1 | null; pending: boolean; failureCode: string | null }>;
export type EnvironmentBackupCoverage = Readonly<{ environment: Environment;
  /** `unverified`: backups exist but none is verified yet, which is not the same as having none.
   * `hosted`: the Home deploys it with no Machine (`controllerMachineId === null`), so no Machine reads its backup facts;
   * a chosen placement, never a missing Machine or a read still owed. */
  status: 'covered' | 'unverified' | 'uncovered' | 'notNeeded' | 'hosted' | 'loading' | 'unavailable'; reason: string | null; refreshing: boolean;
  /** When its last backup completed (the recorded facts readiness already reads); null when none is recorded. */
  lastBackupAt: number | null;
  /** Services the last backup left out because they weren't running; it did save the others. */
  missingServices?: readonly string[] }>;

/** Pass only the index's visible Environment headers. Closed surfaces select zero reads.
 * One existing projects.readiness.read per (Home, Project Source, Machine), never per app. */
export function planVisibleBackupReadiness(visible: readonly Environment[], active: boolean): readonly ProjectReadinessReadInputV1[] {
  if (!active) return [];
  const groups = new Map<string, ProjectReadinessReadInputV1>();
  for (const environment of visible) {
    const machineId = environment.controllerMachineId;
    if (machineId === null) continue;
    const key = JSON.stringify([environment.serverId, environment.projectSourceId, machineId]);
    let group = groups.get(key);
    if (!group) {
      group = { serverId: environment.serverId, projectId: environment.projectSourceId,
        machineId, environments: [] };
      groups.set(key, group);
    }
    group.environments.push({ environmentId: environment.id, expectedRevision: environment.revision });
  }
  return [...groups.values()];
}

function selectionKey(environment: Environment) {
  return JSON.stringify([environment.serverId, environment.projectSourceId, environment.controllerMachineId, environment.id, environment.revision]);
}

/** What the Environment's coverage says about one of its services: a backup that left another service out did save this one. */
export function serviceBackupCoverage(row: EnvironmentBackupCoverage, service: string): Pick<EnvironmentBackupCoverage, 'status' | 'lastBackupAt'> {
  if (row.missingServices?.includes(service)) return { status: 'uncovered', lastBackupAt: null };
  return { status: row.missingServices && row.status === 'uncovered' ? 'unverified' : row.status, lastBackupAt: row.lastBackupAt };
}

/** Presentation of the canonical backup facts, independent of CI/health aggregate status.
 * The readiness owner omits backups exactly when it has admitted an Environment with no durable data. */
export function projectBackupCoverage<T extends BackupReadinessObservation>(visible: readonly Environment[], observations: readonly T[]) {
  const outcomes = new Map<string, Omit<EnvironmentBackupCoverage, 'environment'>>();
  const retryable: T[] = [];
  let degraded = false;
  const visibleKeys = new Set(visible.map(selectionKey));
  for (const observation of observations) {
    const { input, result, pending, failureCode } = observation;
    const facts = new Map(result?.facts.filter(fact => fact.kind === 'backups').map(fact => [fact.environmentId, fact]));
    const admitted = new Set(result?.facts.filter(fact => fact.kind === 'health').map(fact => fact.environmentId));
    let needsRetry = false;
    for (const selection of input.environments) {
      const key = selectionKey({ serverId: input.serverId, projectSourceId: input.projectId, controllerMachineId: input.machineId,
        id: selection.environmentId, revision: selection.expectedRevision });
      if (!visibleKeys.has(key)) continue;
      degraded ||= pending || failureCode !== null;
      const fact = facts.get(selection.environmentId);
      const status = fact ? fact.status === 'ready' ? fact.reason === 'notNeeded' ? 'notNeeded' : 'covered'
        : fact.status === 'actionNeeded' ? fact.reason === 'backup_verification_required' ? 'unverified' : 'uncovered' : 'unavailable'
        : admitted.has(selection.environmentId) ? 'notNeeded' : failureCode ? 'unavailable' : 'loading';
      needsRetry ||= failureCode !== null || status === 'unavailable';
      outcomes.set(key,
      { status, reason: fact?.reason ?? failureCode, refreshing: pending,
        lastBackupAt: fact?.backups?.lastSuccessfulBackup?.completedAt ?? null,
        ...(fact?.backups?.lastSuccessfulBackup?.missingServices ? { missingServices: fact.backups.lastSuccessfulBackup.missingServices } : {}) });
    }
    if (!pending && needsRetry) retryable.push(observation);
  }
  const rows: readonly EnvironmentBackupCoverage[] = visible.map(environment => ({ environment,
    ...(outcomes.get(selectionKey(environment)) ?? { status: environment.controllerMachineId === null ? 'hosted' : 'loading',
      reason: null, refreshing: false, lastBackupAt: null }) }));
  const count = (status: EnvironmentBackupCoverage['status']) => rows.filter(row => row.status === status).length;
  const covered = count('covered'); const uncovered = count('uncovered'); const unverified = count('unverified');
  const notNeeded = count('notNeeded'); const hosted = count('hosted');
  const unresolved = count('loading') + count('unavailable');
  const status = rows.length === 0 ? 'empty' : rows.every(row => row.status === 'loading') ? 'loading'
    : rows.every(row => row.status === 'unavailable') ? 'unavailable' : unresolved > 0 || degraded ? 'partial' : 'ready';
  return { status, rows, covered, unverified, uncovered, notNeeded, hosted, unresolved, retryable,
    total: rows.length - notNeeded - hosted } as const;
}
