import * as React from 'react';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { t } from '@/text';
import { useIsTablet } from '@/utils/platform/responsive';

/**
 * "Customize" in Home's header: it puts the page itself into Customize (lab `widget-groups` wgmenu E). Nothing opens
 * over the page; the bar under the greeting (`HomeCustomizeBar`) and the groups' own bars are where the editing
 * happens, and the bar's Done takes the page back out, so Home shows this only while it is not being customized. A
 * section's "⋯ → Customize" enters the same state, so the state belongs to Home.
 */
export const HubCustomizeButton = React.memo(function HubCustomizeButton(props: Readonly<{
    onPress: () => void;
}>) {
    // A phone's header has no room beside the greeting for a labelled button: the glyph alone (I1p).
    const compact = !useIsTablet();
    return compact ? (
        <IconButton
            testID="home-hub.customize"
            variant="plain"
            iconName="sliders-horizontal"
            accessibilityLabel={t('homeIndex.customizeTitle')}
            onPress={props.onPress}
        />
    ) : (
        <SectionActionButton
            testID="home-hub.customize"
            title={t('homeIndex.customize')}
            icon="sliders-horizontal"
            onPress={props.onPress}
        />
    );
});
