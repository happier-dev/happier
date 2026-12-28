import { useEffect } from 'react';

import { trackFaqOpened } from './events';
import { useLinkClicks } from './useLinkClicks';
import { useSectionViewed } from './useSectionViewed';

/** Page-scoped instrumentation shared by server prerendering and client entries. */
export function useSiteAnalytics(): void {
    useSectionViewed();
    useLinkClicks();

    useEffect(() => {
        function onFaqToggle(event: Event) {
            const disclosure = event.target;
            if (!(disclosure instanceof HTMLDetailsElement) || !disclosure.matches('[data-section="faq"] details.faq__item')) return;
            const question = disclosure.querySelector(':scope > summary')?.textContent?.trim();
            if (question) trackFaqOpened({ question, open: disclosure.open });
        }

        // Native toggle events do not bubble.
        document.addEventListener('toggle', onFaqToggle, true);
        return () => document.removeEventListener('toggle', onFaqToggle, true);
    }, []);
}
