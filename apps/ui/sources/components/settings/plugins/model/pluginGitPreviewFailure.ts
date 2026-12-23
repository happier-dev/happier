import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RegistrySourceStatusV1Schema } from '@happier-dev/protocol/registries';
import { describeRegistrySourceStatus, registrySourceFailureRecovery } from '@/registries/describeRegistrySourceStatus';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** Why a Git link's Preview failed, and whether pressing Retry on the same input can succeed. */
export type PluginGitPreviewFailure = Readonly<{ kind: 'failed'; message: string; retryable: boolean; needsMachine?: true }>;

/**
 * The `plugins.git.preview` refusal in plain words. Whether Retry can help is the registry owner's decision
 * (`registrySourceFailureRecovery`, shared with the Skill link input): only a source that waits (a limit, a Machine)
 * offers it; an address to fix or a source this input cannot change does not, and Preview stays beside the field.
 * A code that is not a registry state keeps the Action owner's own message and its Retry.
 */
export function describePluginGitPreviewFailure(failure: ActionExecuteFailure): PluginGitPreviewFailure {
  if (failure.errorCode === 'needs_machine') return describePluginGitPreviewNeedsMachine();
  const recovery = registrySourceFailureRecovery(failure.errorCode);
  if (recovery === null) {
    return { kind: 'failed', retryable: true,
      message: resolveActionExecutionFailureMessage(failure, t('common.requestFailed')) ?? t('common.requestFailed') };
  }
  return { kind: 'failed', message: describeGitSourceFailure(failure), retryable: recovery === 'waits' };
}

/** No Machine to read the link on is the registry owner's `needs_machine` state: it says why, and it waits (Retry). */
export function describePluginGitPreviewNeedsMachine(): PluginGitPreviewFailure {
  return { kind: 'failed', message: describeRegistrySourceStatus({ state: 'needs_machine' }),
    retryable: registrySourceFailureRecovery('needs_machine') === 'waits', needsMachine: true };
}

function describeGitSourceFailure(failure: ActionExecuteFailure): string {
  switch (failure.errorCode) {
    case 'invalid_source':
    case 'not_found': return t('settingsPlugins.gitInstall.notAPlugin');
    case 'auth_failed': return t('settingsPlugins.gitInstall.noAccess');
    case 'unreachable': return t('settingsPlugins.gitInstall.unreachable');
  }
  // States that carry detail (a newer format, a restriction) arrive here as a bare code; parse what can be parsed.
  const status = RegistrySourceStatusV1Schema.safeParse({ state: failure.errorCode });
  return status.success ? describeRegistrySourceStatus(status.data)
    : resolveActionExecutionFailureMessage(failure, t('common.requestFailed')) ?? t('common.requestFailed');
}
