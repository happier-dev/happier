import * as React from 'react';

import { useLocalSetting } from '@/sync/store/settingsReadHooks';

import { ItemGroupDefaultSurfaceProvider } from './ItemGroup';

/**
 * The person's choice of page section surface (Settings → Appearance → Section style), read once for the whole app.
 * A section that names its surface, or a nearer provider (a side pane), still decides for itself.
 */
export function PageSectionSurfacePreference(props: Readonly<{ children?: React.ReactNode }>) {
    return <ItemGroupDefaultSurfaceProvider value={useLocalSetting('uiPageSectionSurface')}>{props.children}</ItemGroupDefaultSurfaceProvider>;
}
