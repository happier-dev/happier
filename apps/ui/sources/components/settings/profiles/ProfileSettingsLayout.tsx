import * as React from 'react';
import { SettingsCollectionLayout } from '@/components/settings/shell/SettingsCollectionLayout';

import { ProfileCollectionRail } from './ProfileCollectionList';
import { PROFILES_COLLECTION_ROOT, resolveProfilesChildRoute } from './profileCollectionRoutes';

/** The narrowest detail that still fits an environment variable row beside its label. */
const PROFILE_DETAIL_MIN_WIDTH_PX = 480;

/**
 * Profiles as a collection beside the selected profile's editor. Narrow: the list page pushes each
 * profile.
 */
export const ProfileSettingsLayout = React.memo(function ProfileSettingsLayout() {
    return (
        <SettingsCollectionLayout
            navigator="profiles"
            rootPathname={PROFILES_COLLECTION_ROOT}
            resolveChildRoute={resolveProfilesChildRoute}
            rail={<ProfileCollectionRail />}
            railWidth="standard"
            detailMinWidthPx={PROFILE_DETAIL_MIN_WIDTH_PX}
            testID="settings-profiles"
        />
    );
});
