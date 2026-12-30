import * as React from 'react';
import { THEME_ARTIFACT_KIND } from '@happier-dev/protocol/account/settings/themeProfileArtifact';

import { useStorePublishDestinations } from '@/components/store/publish/useStorePublishDestinations';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import type { ThemeReference } from '@/theme/profiles/themeProfileTypes';

/**
 * The saved Theme's author entry delegates the public copy and publish flow to the shared document sheet, and is named
 * for what that sheet offers now: a Store to publish to, else a catalog file. Null until that is known.
 */
export function useThemeStorePublish() {
    const scope = useAccountSettingsScope();
    const { destinations, loading } = useStorePublishDestinations(scope);
    const open = React.useCallback((reference: ThemeReference, name: string) => {
        if (reference.kind !== 'artifact') return;
        void import('@/components/sharing/documents/showDocumentShareSheet').then(({ showDocumentShareSheet }) => {
            showDocumentShareSheet({
                artifactId: reference.id,
                kind: THEME_ARTIFACT_KIND,
                kindLabel: t('settingsAppearance.theme'),
                name,
                ...(scope ? { scope } : {}),
            });
        });
    }, [scope]);
    const publishes = destinations.length > 0;
    return React.useMemo(() => loading ? null : { open, title: t(publishes ? 'capabilities.store.community.publish.entry'
        : 'capabilities.store.community.publish.destinationFile') }, [loading, open, publishes]);
}
