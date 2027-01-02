import { useCallback, useMemo, useRef } from 'react';
import { readDatabaseProviderReadRecoveryDetailsV1 } from '@happier-dev/database-protocol';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { Stack, SurfaceState, usePluginTranslation } from '@happier-dev/plugin-ui';
import { useHostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import { workbenchTargetKey } from '../../targetIdentity.js';
import { useOptionalWorkbenchInstance } from '../hooks.js';
import { SQLiteFileConnection } from './DatabaseConnection.js';
import { ReadAccessSetup } from './ReadAccessSetup.js';
import { DATABASE_ONE_TIME_ADDRESS_FORGOTTEN } from './oneTimeConnection.js';
import type { WorkbenchTargetDisplay } from './subPath.js';
import { renderWorkbenchWriteSetup } from './writeSetup.js';

type ReadRefusal = Readonly<{ code?: string; details?: unknown }>;

export function workbenchReadRefusal(error: unknown): ReadRefusal | undefined {
  return isPluginError(error) ? error : undefined;
}

/** Present the same recovery when an initial read or a held connection's reopen is refused. */
export function useWorkbenchReadRecovery(
  target: DatabaseTargetV1, refusal: ReadRefusal | undefined, retry: (() => void) | undefined, dismissRefusal?: () => void,
) {
  const instance = useOptionalWorkbenchInstance();
  const configured = () => {
    if (instance) instance.releaseTargetReads(workbenchTargetKey(target));
    else retry?.();
    dismissRefusal?.();
  };
  const { code, details } = refusal ?? {};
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
  const serviceChanged = useCallback(() => latestRetry.current?.(), []);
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
    if (code === DATABASE_ONE_TIME_ADDRESS_FORGOTTEN) {
      return <SurfaceState kind="unavailable" icon="database" size={size}
        title={t('plugins.database.oneTimeForgotten.title', 'Connect this database again')}
        description={t('plugins.database.oneTimeForgotten.body', 'It was opened once, so Happier didn’t keep its address. Connect it again from Databases.')}
        note={railNamesIt ? undefined : display?.label} />;
    }
    if (code === 'database_connection_not_shared') {
      return <SurfaceState kind="unavailable" icon="database" size={size}
        description={t('plugins.database.failure.database_connection_not_shared',
          'You don’t have access to the database behind this. Ask its owner to share the connection with you.')}
        note={railNamesIt ? undefined : display?.label}
        action={retry ? { label: retryLabel ?? t('plugins.database.retry', 'Try again'), onPress: retry } : undefined} />;
    }
    if (code === 'database_connection_wrong_machine' || code === 'database_connection_wrong_installation') {
      return <SurfaceState kind="unavailable" icon="database" size={size}
        description={code === 'database_connection_wrong_machine'
          ? t('plugins.database.failure.database_connection_wrong_machine',
            'This connection is saved on another computer. Choose the computer you used to save it.')
          : t('plugins.database.failure.database_connection_wrong_installation',
            'This connection is saved in a different Happier CLI installation on this computer. Use the original installation or save the connection again.')}
        note={railNamesIt ? undefined : display?.label}
        action={retry ? { label: retryLabel ?? t('plugins.database.retry', 'Try again'), onPress: retry } : undefined} />;
    }
    if (code === 'database_target_unavailable' || code === 'saved_secret_unavailable') {
      const savedSecret = code === 'saved_secret_unavailable';
      const checkoutFile = !savedSecret && target.kind === 'worktree' && target.source.kind === 'sqlite_file' ? target : null;
      const fileUnavailable = !savedSecret && (target.kind === 'session_file' || checkoutFile !== null);
      return <SurfaceState kind="unavailable" icon="database" size={size}
        title={savedSecret ? t('plugins.database.savedSecretUnavailable.title', 'The Saved Secret for this database is unavailable')
          : fileUnavailable ? t('plugins.database.fileUnavailable.title', 'This SQLite file can’t be opened')
          : t('plugins.database.targetUnavailable.title', 'The database isn’t answering')}
        description={savedSecret ? t('plugins.database.savedSecretUnavailable.body', 'Check the connection in Saved Secrets, then try again.')
          : fileUnavailable ? t('plugins.database.fileUnavailable.body', 'It may have been moved, renamed or deleted. Check the path or open another file.')
          : t('plugins.database.targetUnavailable.body', 'Check that it’s running and reachable, then try again.')}
        body={checkoutFile ? <SQLiteFileConnection scope={checkoutFile} /> : undefined}
        details={fileUnavailable ? code : undefined}
        note={retry ? railNamesIt ? undefined : display?.label : t('plugins.database.oneTimeForgotten.title', 'Connect this database again')}
        action={retry ? { label: retryLabel ?? t('plugins.database.retry', 'Try again'), onPress: retry } : undefined} />;
    }
    if (!retry) return null;
    if (target.kind === 'managed_deployment' && readDatabaseProviderReadRecoveryDetailsV1(code, details)) {
      const setup = host?.renderProviderReadSetup?.({ target, onConfigured: configured });
      if (setup != null) return <SurfaceState kind="unavailable" icon="database" size={size}
        title={t('plugins.database.readSetup.providerReadRefusal', 'The saved login could not be verified as read-only.')}
        description={t('plugins.database.readSetup.providerReadNext', 'Switch to provider read-only access to run queries. This removes the login binding from this Environment. Structure and Rows require a verified login.')}
        note={railNamesIt ? undefined : display?.label}
        body={<Stack align="center">{setup}</Stack>} />;
    }
    if (code === 'read_role_setup_required') {
      if (target.kind === 'managed_deployment') {
        const setup = <ReadAccessSetup target={target} display={display} onConfigured={configured} />;
        return host?.renderReadAccessSetup?.({ target, setup, askManager: <SurfaceState kind="unavailable" icon="database" size={size}
          title={t('plugins.database.readSetup.title', 'Set up read-only access')}
          description={t('plugins.database.readSetup.nativeManager', 'Ask an Environment manager to set up read-only access.')}
          note={railNamesIt ? undefined : display?.label || target.database} /> }) ?? setup;
      }
      if (target.kind === 'deployment_service') {
        const setup = renderWorkbenchWriteSetup(host, target, code, configured);
        if (setup != null) return <SurfaceState kind="unavailable" icon="database" size={size}
          title={t('plugins.database.readSetup.title', 'Set up read-only access')}
          note={display?.label || target.database} body={<Stack align="center">{setup}</Stack>} />;
      }
    }
    return null;
  } };
}
