import * as React from 'react';
import type { ColorValue } from 'react-native';

import { Stack } from '@/components/appShell/workspace/destinationRoute';
import { useAppStackUsesCustomHeader } from '@/components/navigation/createAppStackScreenOptions';
import { HeaderTitleStack, NavigationHeaderTitle } from '@/components/navigation/Header';

import { useNavigationTitleChromeShowsTitle } from './navigationTitleChrome';

/**
 * Names a phone's bar for a route that leaves it unnamed, because only the opened record knows its name. Where the page
 * draws its own title (a computer, a pane) it does nothing.
 */
export function RouteBarTitle(props: Readonly<{ title: string; subtitle?: string }>) {
    const chromeShowsTitle = useNavigationTitleChromeShowsTitle();
    const customHeader = useAppStackUsesCustomHeader();
    const { title, subtitle } = props;
    const options = React.useMemo(() => customHeader ? { headerTitle: title, headerSubtitle: subtitle }
        : { headerTitle: ({ tintColor }: Readonly<{ tintColor?: ColorValue }>) => {
            const name = <NavigationHeaderTitle title={title} tintColor={tintColor} />;
            return subtitle === undefined ? name : <HeaderTitleStack title={name} subtitle={subtitle} />;
        } }, [customHeader, subtitle, title]);
    return chromeShowsTitle ? <Stack.Screen options={options as React.ComponentProps<typeof Stack.Screen>['options']} /> : null;
}
