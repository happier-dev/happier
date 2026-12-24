import { useMemo } from 'react';
import { usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { SeoWords } from './words.js';

export function useSeoWords(): SeoWords {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  return useMemo(() => ({ text, locale }), [text, locale]);
}
