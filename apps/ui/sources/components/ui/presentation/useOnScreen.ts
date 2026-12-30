import * as React from 'react';
import { Platform, type View } from 'react-native';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';

import { createExactWidgetViewportTracker, useMeasuredNearViewport } from '@/components/widgets/nearViewport';

/**
 * Whether `target` can be seen now. A browser knows it for any scroller around it, and says no for a hidden page. On a
 * device the scroller around it tells where its window is; outside a scroller a mounted view counts as seen.
 */
export function useOnScreen(target: React.RefObject<View | null>): boolean {
    const browser = Platform.OS === 'web';
    const [seen, setSeen] = React.useState(false);
    React.useEffect(() => {
        const node = target.current as unknown as Element | null;
        if (!browser || typeof IntersectionObserver !== 'function' || !node) return;
        const observer = new IntersectionObserver(entries => {
            setSeen(entries.at(-1)?.isIntersecting === true);
        });
        observer.observe(node);
        return () => { observer.disconnect(); };
    }, [browser, target]);
    const scroller = useOptionalPluginUiScrollActivityTracker();
    const window = React.useMemo(() => browser || !scroller ? null : createExactWidgetViewportTracker(scroller), [browser, scroller]);
    const { near } = useMeasuredNearViewport(window, target, false, 'on-screen');
    return browser ? seen : near;
}
