import * as React from 'react';
import type { DatabaseTargetV1, DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { PageHeader, SurfaceState, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { WorkbenchTargetDisplay } from './subPath.js';

/** The name an unreached database's address carries: its display facts, else the file it points at. */
export function workbenchTargetName(target: DatabaseTargetV1, display: WorkbenchTargetDisplay | undefined): string | undefined {
  if (display) return display.label;
  const file = target.kind === 'session_file' ? target.path
    : target.kind === 'worktree' && target.source.kind === 'sqlite_file' ? target.source.path : undefined;
  return file?.split(/[\\/]/u).pop() || undefined;
}

/** The Machine a worktree database is reached through. */
export function worktreeMachine({ workspace }: DatabaseWorktreeTargetV1): Readonly<{ serverId: string; machineId: string }> {
  return { serverId: workspace.serverId, machineId: workspace.kind === 'managed' ? workspace.controller.machineId : workspace.machineId };
}

/**
 * The Machine this database is reached through is offline: which Machine, what that means for this database and the way
 * to check again (lab dbFind/offline). It says the host's offline notice itself, so the page states it once.
 */
export function MachineOfflineState({ hostApi, target, name, titled, retry }: Readonly<{
  hostApi: RenderContext['hostApi'];
  target: DatabaseWorktreeTargetV1;
  name: string | undefined;
  /** A phone has no rail beside the state, so its bar names the database. */
  titled: boolean;
  retry: () => void;
}>) {
  const t = usePluginTranslation();
  const { serverId, machineId } = worktreeMachine(target);
  const [machine, setMachine] = React.useState<string>();
  React.useEffect(() => {
    const request = new AbortController();
    void hostApi.readMachineDisplayName({ serverId, machineId }, { signal: request.signal }).then(result => {
      if (!request.signal.aborted && result.status === 'ready') setMachine(result.displayName);
    }, () => undefined);
    return () => request.abort();
  }, [hostApi, serverId, machineId]);
  const database = name ?? t('plugins.database.rail.unnamed', 'This database');
  return <>
    {titled ? <PageHeader title={database} /> : null}
    <SurfaceState kind="unavailable" size="page" namesHostCause
      title={machine ? t('plugins.database.machineOffline.title', '{machine} is offline', { machine })
        : t('plugins.database.machineOffline.titleUnnamed', 'Its Machine is offline')}
      description={t('plugins.database.machineOffline.body',
        '{name} is reached through this Machine, so it can’t be opened right now. It opens here again as soon as the Machine is back.',
        { name: database })}
      action={{ label: t('plugins.database.retry', 'Try again'), onPress: retry }} />
  </>;
}
