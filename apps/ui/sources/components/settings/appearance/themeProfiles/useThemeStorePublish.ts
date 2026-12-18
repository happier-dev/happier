import * as React from 'react';
import { THEME_ARTIFACT_KIND } from '@happier-dev/protocol/account/settings/themeProfileArtifact';

import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import type { ThemeReference } from '@/theme/profiles/themeProfileTypes';

/** The saved Theme's author entry delegates the public copy and publish flow to the shared document sheet. */
export function useThemeStorePublish() {
    const scope = useAccountSettingsScope();
    return React.useCallback((reference: ThemeReference, name: string) => {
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
}
