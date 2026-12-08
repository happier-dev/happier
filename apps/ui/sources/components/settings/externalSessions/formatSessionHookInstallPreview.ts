import type { PluginSessionHookInstallPreviewV1 } from '@happier-dev/protocol/sessions/external/hookManagementV1';

import { t } from '@/text';

export function formatSessionHookInstallPreview(preview: PluginSessionHookInstallPreviewV1): string {
    return preview.targets.map((target) => [
        target.absolutePath,
        ...target.changes.map((change) => [
            `${change.nativeEventName} · ${change.collectionId}`,
            change.entry.matcher ?? t('externalSessions.settingsIntegrationPreviewNoMatcher'),
            change.entry.hooks[0].command,
        ].join('\n')),
    ].join('\n')).join('\n\n');
}
