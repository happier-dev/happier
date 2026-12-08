import * as React from 'react';
import { UsageDailyChart as SharedUsageDailyChart } from '@happier-dev/plugin-ui/presentation';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '../../../../../../../packages/plugin-sdk/src/ui/surfaceContext.fixture';

export const SURFACE_THEME = SURFACE_CONTEXT_THEME_FIXTURE;

/** A settled two-Agent month of Daily bars at a given plot height, with its axis, scale and legend (the cold Overview's shape). */
export function UsageDailyChart(props: Readonly<{ theme: typeof SURFACE_THEME; plotPx: number }>) {
    const series = ['codex', 'claude'].map((id, agent) => ({ id, label: id === 'codex' ? 'Codex' : 'Claude', color: agent ? '#e63' : '#27e',
        points: Array.from({ length: 30 }, (_, day) => ({ id: `d${day}`, x: `Nov ${day + 1}`, y: 1e6 + ((day * 37 + agent * 11) % 7) * 2e5 })) }));
    return <SharedUsageDailyChart theme={props.theme} gap={10} testID="daily" chart={{ label: 'Daily usage', series, size: 'full',
        viewportHeight: props.plotPx, barGap: 4, barMinHeight: 0, showGrid: true, scaleGutter: 44,
        axisTicks: [{ label: 'Nov 7', bucket: 0 }, { label: 'Nov 14', bucket: 7 }, { label: 'Nov 22', bucket: 15 }, { label: 'Today', bucket: 29 }],
        minimumMaximum: 1, showScaleValues: true, showPeakValue: false, showLegend: true, valuesLabel: 'Exact values' }} />;
}
