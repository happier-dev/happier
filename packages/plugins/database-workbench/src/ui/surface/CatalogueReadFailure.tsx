import { useMemo } from 'react';
import { Action, usePluginTranslation, type PluginTranslate } from '@happier-dev/plugin-ui';
import { projectPluginActionRejectionV1, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';

/** A database read that failed, with the App's words for its error under what this screen could not do. */
export function CatalogueReadFailure({ refresh, title, layout = 'line', ...failure }: Readonly<{
  refresh?: () => void; title?: string; layout?: 'line' | 'centered';
} & ({ error: unknown } | { execution: PluginActionExecution })>) {
  const translate = usePluginTranslation();
  const error = 'error' in failure ? failure.error : undefined;
  const settled = 'execution' in failure ? failure.execution : undefined;
  const execution = useMemo(() => {
    const result = settled ?? projectPluginActionRejectionV1(error, translate);
    if (result.status !== 'error' || result.code !== 'plugin_service_unavailable') return result;
    const { details } = result;
    const plugin = details && typeof details === 'object' && !Array.isArray(details) ? Reflect.get(details, 'enginePluginName') : undefined;
    if (typeof plugin !== 'string') return result;
    const message = translate('plugins.database.connect.enginePluginUnavailable',
      'In Settings → Plugins, install or re-enable the {plugin} plugin on this computer.', { plugin });
    return { ...result, message, authoredMessage: message };
  }, [error, settled, translate]);
  return <Action.Failure execution={execution} layout={layout} {...(title === undefined ? {} : { title, kind: 'unavailable' as const })} onRetry={refresh} retryLabel={translate('plugins.database.retry', 'Try again')} />;
}

/** Whether two failed reads would tell the person the same thing. */
export function isSameCatalogueReadFailure(left: unknown, right: unknown, translate: PluginTranslate): boolean {
  const [a, b] = [left, right].map(error => projectPluginActionRejectionV1(error, translate));
  return a?.status === 'error' && b?.status === 'error' && a.code === b.code && a.message === b.message;
}
