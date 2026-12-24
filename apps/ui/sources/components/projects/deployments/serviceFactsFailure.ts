import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import { resolvePluginSurfaceStatePresentation } from '@/sync/domains/surfaces/copy/resolveReasonCopy';

/** One line for a plugin's service facts that could not be read: who, then why, in the shared plugin copy. */
export function serviceFactsFailure(projection: PluginUiProjectionModel | null | undefined, pluginId: string,
  error: PluginUiResourceSnapshot['error']): Readonly<{ emphasis?: string; reason: string }> {
  const notice = resolvePluginSurfaceStatePresentation({ state: 'failedRetry', reasonCode: error?.code, diagnostics: error?.diagnostics,
    subjectName: resolveInstalledPluginText(pluginId, 'displayName', projection?.installedPackagesById[pluginId]?.displayName), hasRetainedContent: true }).contentNotice;
  const reason = [notice?.title, notice?.reason].filter(Boolean).join(' · ');
  return { ...(notice?.title ? { emphasis: notice.title } : {}), reason };
}
