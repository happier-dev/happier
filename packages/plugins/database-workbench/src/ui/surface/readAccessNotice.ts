import { usePluginTranslation } from '@happier-dev/plugin-ui';
import { usePluginHostApi } from '@happier-dev/plugin-ui/hostApi';

export function useReadAccessNotice() {
  const host = usePluginHostApi();
  const t = usePluginTranslation();
  return (omittedSchemas: readonly string[] | undefined) => {
    if (!omittedSchemas?.length) return;
    void host.notify(t('plugins.database.readSetup.omittedSchemas',
      'Setup skipped these schemas for the new read-only login ({schemas}).', { schemas: omittedSchemas.join(', ') }),
      { severity: 'warning' }).catch(() => {});
  };
}
