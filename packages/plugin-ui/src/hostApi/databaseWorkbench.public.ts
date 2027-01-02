import type {
  DatabaseAccessReadResultV1,
  DatabaseDescriptorV1,
  DatabaseTargetV1,
  DatabaseTargetsListInputV1,
} from '@happier-dev/plugin-sdk/database';
import type { PluginUiNewSessionPlacementV1 } from '@happier-dev/protocol/plugins/ui';
import type { ReactNode } from 'react';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import type { HostDatabaseActivityResource, HostDatabaseLastLook } from '../databaseWorkbench/index.js';

export type { HostDatabaseActivityResource, HostDatabaseLastLook } from '../databaseWorkbench/index.js';

type DeploymentDatabaseTarget = Extract<DatabaseTargetV1, { kind: 'deployment_service' | 'managed_deployment' }>;
/** A worktree database a dev server's launch environment provides. */
export type WorktreeServiceDatabaseTarget = Extract<DatabaseTargetV1, { kind: 'worktree' }>
  & Readonly<{ source: Extract<Extract<DatabaseTargetV1, { kind: 'worktree' }>['source'], { kind: 'service' }> }>;
type EnvironmentAccessPolicy =Extract<DatabaseAccessReadResultV1, { setBy: 'environment' }>;

export type HostDatabaseWorkbench = Readonly<{
  readShareGroupGuests?(teamId: string, groupId: string, signal: AbortSignal): Promise<boolean | undefined>;
  readShareGroups?(teamId: string, signal: AbortSignal): Promise<readonly Readonly<{ id: string; name: string }>[]>;
  /** The addressed Window's same-page Back location, whether or not its chrome draws a Back control. */
  readBackLocation?: () => string | undefined;
  /** The computer the host selected to serve the addressed page. */
  pageMachineId?: string;
  /** The SQLite file selected in this same-realm Workspace Files mount. */
  openableSqliteTarget?: Extract<DatabaseTargetV1, { kind: 'worktree' | 'session_file' }>;
  /**
   * The Services Start Action for the stopped dev server a worktree database comes from (the same Action an agent
   * calls). The database page shows it when the database refuses with `database_service_stopped`.
   */
  renderWorktreeServiceStart?(target: WorktreeServiceDatabaseTarget): ReactNode;
  /** Native service membership changes. A discovery read already in flight can skip replay of held membership. */
  useWorktreeTargetChanges?(
    scope: Extract<DatabaseTargetsListInputV1['scope'], { kind: 'worktree' }> | null,
    onChanged: () => void,
    options?: Readonly<{ replayHeldMembership?: boolean }>,
  ): void;
  /** Cadence for presented Activity. Null means the Account preference is loading. */
  useActivityRefreshIntervalMs?(presented: boolean): number | null;
  /** The selected Machine's published reachability, only while a surface that states it is presented. */
  useActivityMachineOffline?(serverId: string | undefined, machineId: string | undefined): boolean;
  /** Whether the computer (or the one this page runs on) belongs to another person. An unknown computer is not called theirs. */
  useSomebodyElsesComputer?(machineId: string | 'page'): boolean;
  activityResource<T>(source: Readonly<{
    read(options: Readonly<{ signal: AbortSignal }>): Promise<T>;
  }>): HostDatabaseActivityResource<T>;
  /** Scope is the mounted viewer's explicit Home/Account, never the focused tab. */
  lastLook(scope: Readonly<{ serverId: string; accountId: string }>, target: DatabaseTargetV1): HostDatabaseLastLook;
  /** The already-known Project checkout for the Environment's source. */
  readEnvironmentProjectPlacement?(environment: DeploymentDatabaseTarget['environment']):
    (Extract<PluginUiNewSessionPlacementV1, { kind: 'exactTarget' }> & { directory: string }) | undefined;
  /** Revalidate the selected database's access on its Environment's Home wake. */
  renderEnvironmentAccessObserver?(input: Readonly<{
    target: DeploymentDatabaseTarget;
    environment?: DatabaseDescriptorV1['origin']['environment'];
    policyEnvironmentId?: string;
    onChanged(): void;
  }>): ReactNode;
  renderEnvironmentAccessSettings?(input: Readonly<{
    target: DeploymentDatabaseTarget;
    policy: EnvironmentAccessPolicy;
    /** The subscribed Environment record now permits this person to edit. */
  }>): ReactNode;
  renderProductionBackup?(target: DeploymentDatabaseTarget): ReactNode;
  /** Review the selected managed target’s switch from a refused native login to provider read access. */
  renderProviderReadSetup?(input: Readonly<{
    target: Extract<DeploymentDatabaseTarget, { kind: 'managed_deployment' }>;
    onConfigured(): void;
  }>): ReactNode;
  /** Shows `setup` to a person who may change the Environment's bindings and `askManager` to anybody else. */
  renderReadAccessSetup?(input: Readonly<{
    target: Extract<DeploymentDatabaseTarget, { kind: 'managed_deployment' }>;
    setup: ReactNode;
    askManager: ReactNode;
  }>): ReactNode;
  /** The host's Environment binding setup, including the native read role. */
  renderWriteSetup?(input: Readonly<{
    target: DeploymentDatabaseTarget;
    code: 'read_role_setup_required' | 'write_role_setup_required' | 'write_connection_setup_required';
    /** The binding settled successfully and the operation can be attempted again. */
    onConfigured(): void;
  }>): ReactNode;
}>;

/** Same-realm factories; unsupported hosts expose no replacement controller or persistence. */
export function useHostDatabaseWorkbench(): HostDatabaseWorkbench | null {
  return useOptionalPluginUiPresentationHost()?.databaseWorkbench ?? null;
}
