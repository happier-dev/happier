import { useCallback, useMemo, useRef } from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { Stack, SurfaceState, usePluginTranslation } from '@happier-dev/plugin-ui';
import { useHostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import { ReadAccessSetup } from './ReadAccessSetup.js';
import type { WorkbenchTargetDisplay } from './subPath.js';
import { renderWorkbenchWriteSetup } from './writeSetup.js';

export function workbenchReadRefusalCode(error: unknown): string | undefined {
  return isPluginError(error) ? error.code : undefined;
}

/** Present the same recovery when an initial read or a held connection's reopen is refused. */
export function useWorkbenchReadRecovery(target: DatabaseTargetV1, code: string | undefined, retry: () => void) {
  const host = useHostDatabaseWorkbench();
  const t = usePluginTranslation();
  const worktreeService = target.kind === 'worktree' && target.source.kind === 'service' ? target : null;
  const serviceScope = useMemo(() => {
    if (!worktreeService) return null;
    const { source: _source, ...scope } = worktreeService;
    return scope;
  }, [worktreeService]);
  const latestRetry = useRef(retry);
  latestRetry.current = retry;
  const serviceChanged = useCallback(() => latestRetry.current(), []);
  // Only a stopped service waits on membership; a subscribing host reports a service already running, so nothing is missed.
  host?.useWorktreeTargetChanges?.(code === 'database_service_stopped' ? serviceScope : null, serviceChanged);

  const fullPage = code === 'read_role_setup_required' && target.kind === 'managed_deployment';
  return { fullPage, render({ display, railNamesIt = false, size = 'page', retryLabel }: Readonly<{
    display?: WorkbenchTargetDisplay;
    railNamesIt?: boolean;
    size?: 'page' | 'pane';
    retryLabel?: string;
  }> = {}) {
    if (code === 'database_service_stopped' && worktreeService?.source.kind === 'service') {
      return <SurfaceState kind="unavailable" icon="database" size={size}
        // A short title names the state; the description carries the database and when it returns (lab dbFind/offline).
        title={t('plugins.database.serviceStopped.titleUnnamed', 'The dev server is stopped')}
        description={t('plugins.database.serviceStopped.bodyUnnamed', 'This database opens here again as soon as its dev server runs.')}
        body={host?.renderWorktreeServiceStart
          ? <Stack align="center">{host.renderWorktreeServiceStart({ ...worktreeService, source: worktreeService.source })}</Stack>
          : undefined} />;
    }
    if (code === 'database_target_unavailable' || code === 'saved_secret_unavailable') {
      const savedSecret = code === 'saved_secret_unavailable';
      return <SurfaceState kind="unavailable" icon="database" size={size}
        title={savedSecret ? t('plugins.database.savedSecretUnavailable.title', 'The Saved Secret for this database is unavailable')
          : t('plugins.database.targetUnavailable.title', 'The database isn’t answering')}
        description={savedSecret ? t('plugins.database.savedSecretUnavailable.body', 'Check the connection in Saved Secrets, then try again.')
          : t('plugins.database.targetUnavailable.body', 'Check that it’s running and reachable, then try again.')}
        note={railNamesIt ? undefined : display?.label}
        action={{ label: retryLabel ?? t('plugins.database.retry', 'Try again'), onPress: retry }} />;
    }
    if (code === 'read_role_setup_required') {
      if (target.kind === 'managed_deployment') return <ReadAccessSetup target={target} display={display} onConfigured={retry} />;
      if (target.kind === 'deployment_service') {
        const setup = renderWorkbenchWriteSetup(host, target, code, retry);
        if (setup != null) return <SurfaceState kind="unavailable" icon="database" size={size}
          title={t('plugins.database.readSetup.title', 'Set up read-only access')}
          note={display?.label || target.database} body={<Stack align="center">{setup}</Stack>} />;
      }
    }
    return null;
  } };
}
