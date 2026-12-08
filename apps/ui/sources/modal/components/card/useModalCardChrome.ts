import * as React from 'react';

import { areChromeConfigsEqual } from '../customModalChrome';
import type { CustomModalChromeCardConfig, CustomModalInjectedProps } from '../../types';

export function useModalCardChrome(
    setChrome: CustomModalInjectedProps['setChrome'] | undefined,
    chrome: CustomModalChromeCardConfig | null,
): void {
    const lastPublishedRef = React.useRef<{
        setChrome: CustomModalInjectedProps['setChrome'] | undefined;
        chrome: CustomModalChromeCardConfig | null;
    } | null>(null);

    React.useLayoutEffect(() => {
        if (!setChrome) {
            lastPublishedRef.current = null;
            return;
        }
        const prev = lastPublishedRef.current;
        if (prev && prev.setChrome === setChrome && areChromeConfigsEqual(prev.chrome, chrome)) {
            return;
        }
        lastPublishedRef.current = { setChrome, chrome };
        setChrome(chrome);
    }, [chrome, setChrome]);
}

