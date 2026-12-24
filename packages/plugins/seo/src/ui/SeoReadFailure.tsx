import { useMemo } from 'react';
import { Action, usePluginTranslation } from '@happier-dev/plugin-ui';
import { seoFailure } from './useSeoRead.js';

/** A Resource that could not be read, with the App's words for its error. */
export function SeoReadFailure({ error, title, onRetry }: Readonly<{ error: unknown; title: string; onRetry?: () => unknown }>) {
  const text = usePluginTranslation();
  const failure = useMemo(() => seoFailure(error, text), [error, text]);
  return <Action.Failure layout="centered" title={title} execution={failure} onRetry={onRetry} />;
}
