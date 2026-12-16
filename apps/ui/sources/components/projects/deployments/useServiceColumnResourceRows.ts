import { useMemo } from 'react';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import { PluginServiceListFieldResourceResultV1Schema } from '@happier-dev/plugin-sdk/ui';

export function useServiceColumnResourceRows(value: PluginUiResourceSnapshot['value']) {
  const bytes = value?.bytes;
  const contentType = value?.contentType;
  return useMemo(() => {
    if (!bytes || contentType !== 'application/json') return null;
    try {
      const parsed = PluginServiceListFieldResourceResultV1Schema.safeParse(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      );
      return parsed.success ? parsed.data.items : null;
    } catch { return null; }
  }, [bytes, contentType]);
}
