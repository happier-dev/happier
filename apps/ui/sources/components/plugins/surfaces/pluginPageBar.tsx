import * as React from 'react';

import { DefaultBackButton } from '@/components/navigation/Header';
import { useNavigationTitleChromePublisher, useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';

/**
 * What a plugin page hands the phone's bar: its title, and the way back out of a detail it pushed over itself.
 *
 * While a pushed detail holds the way back, the bar says only where Back goes. The detail's title stands right under
 * it, so the bar repeats neither the page behind it nor the plugin's own name. A header inside the detail that names
 * itself still does.
 */
export function usePluginPageBar(): Readonly<{
    publishBack?: (press: (() => void) | null, label?: string) => void;
    publishTitle?: (title: string | undefined) => void;
}> {
    const showsTitle = useNavigationTitleChromeShowsTitle();
    const publisher = useNavigationTitleChromePublisher();
    const setBack = publisher?.setBack;
    const setTitle = publisher?.setTitle;
    return React.useMemo(() => {
        if (!showsTitle || setBack === undefined) return setTitle === undefined ? {} : { publishTitle: setTitle };
        let title: string | undefined;
        let pushed = false;
        const drawTitle = () => setTitle?.(title === undefined && pushed ? null : title);
        return {
            publishBack: (press, label) => {
                pushed = press !== null;
                // The page behind the detail named the bar: that name returns with the page.
                setBack(press === null ? null : <DefaultBackButton onPress={press} label={label} />);
                setTitle?.(pushed ? null : title);
            },
            publishTitle: (next: string | undefined) => {
                title = next;
                drawTitle();
            },
        };
    }, [setBack, setTitle, showsTitle]);
}
