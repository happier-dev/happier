import { createWidget } from 'expo-widgets';

import type { ActivitySurfaceSnapshot } from '@/activity/presentation/activitySurfaceSnapshot';

/**
 * Holds the Happier Sessions widget's timeline: the runtime writes each ActivitySurfaceSnapshot through
 * `updateSnapshot`. The widget is drawn natively by `apps/ui/widgets/native/HappierActivityWidgets.swift`,
 * which the expo-widgets `entryView` option puts in place of the JavaScript-evaluated layout, so this
 * layout is never evaluated.
 */
export default createWidget<ActivitySurfaceSnapshot>('HappierSessionsWidget', () => {
    'widget';
    return <></>;
});
