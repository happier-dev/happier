import { databaseReadOnlyOmittedSchemasNotice } from '@happier-dev/database-protocol';
import { usePluginTranslation } from '@happier-dev/plugin-ui';
import { usePluginHostApi } from '@happier-dev/plugin-ui/hostApi';

export function useReadAccessNotice() {
  const host = usePluginHostApi();
  const t = usePluginTranslation();
  return (omittedSchemas: readonly string[] | undefined) => {
    const notice = databaseReadOnlyOmittedSchemasNotice(omittedSchemas);
    if (notice) void host.notify(t(notice.key, notice.fallback, notice.params), { severity: 'warning' }).catch(() => {});
  };
}
