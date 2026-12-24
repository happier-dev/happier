import { useMemo } from 'react';
import { Action, usePluginTranslation } from '@happier-dev/plugin-ui';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';

/** A database read that failed, with the App's words for its error under what this screen could not do. */
export function CatalogueReadFailure({ error, refresh, title, layout = 'line' }: Readonly<{
  error: unknown; refresh: () => void; title?: string; layout?: 'line' | 'centered';
}>) {
  const translate = usePluginTranslation();
  const execution = useMemo(() => projectPluginActionRejectionV1(error, translate), [error, translate]);
  return <Action.Failure execution={execution} layout={layout} {...(title === undefined ? {} : { title, kind: 'unavailable' as const })} onRetry={refresh} retryLabel={translate('plugins.database.retry', 'Try again')} />;
}
