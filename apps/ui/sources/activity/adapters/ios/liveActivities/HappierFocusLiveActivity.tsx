import { createLiveActivity } from 'expo-widgets';

import type { LiveActivityPresentationSnapshot } from './buildLiveActivitySnapshots';

/**
 * Starts and updates the Focus Live Activity with its JSON snapshot. The activity is drawn natively by
 * `apps/ui/widgets/native/HappierFocusLiveActivityView.swift`, which the expo-widgets `liveActivity`
 * plugin option compiles into the widget extension in place of the JavaScript-rendered layout, so this
 * factory registers no layout of its own.
 */
export default createLiveActivity<LiveActivityPresentationSnapshot>('HappierFocusLiveActivity', () => {
    'widget';
    return { banner: null };
});
