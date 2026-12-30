import * as React from 'react';
import { View } from 'react-native';

import { CheckForm, VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import type { CheckPreviewRead } from '@/components/workflows/checks/useCheckPreview';
import { AT_ONCE, defaultCheckSchedule, type ViewCheckRecord } from '@/components/workflows/checks/viewCheck';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const ORDERS = [61, 59, 63, 60, 62, 48, null, 49, 61, 59, 47, 60, 62, 59, 61, 63, 60, 62, 61, 68, 71, 70, 69, 72, 70, 71, 74, 63];
const SOURCE = { viewRef: { artifactId: 'specimen', revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' } as const;

function numbers(values: readonly (number | null)[], counted?: number, span = DAY): CheckPreviewRead {
    const today = Math.floor(Date.now() / span) * span;
    const all = values.map((value, index) => ({ period: { from: today - (values.length - index) * span, to: today - (values.length - 1 - index) * span }, value }));
    return { kind: 'ready', source: span === HOUR ? { ...SOURCE, granularity: 'hour' } : SOURCE, machineId: 'specimen', homeCanLook: false, preview: { previewRange: { from: today - 30 * DAY, to: today }, series: {
        periods: all.flatMap(({ period, value }) => value === null ? [] : [{ period, value, ...(counted === undefined ? {} : { sampleCount: counted }) }]),
        missingPeriods: all.filter(({ value }) => value === null).map(({ period }) => period),
        provenance: { queryRef: { rowId: 'specimen' }, completeness: { complete: true } } } } };
}

const SCENES: Readonly<Record<string, CheckPreviewRead>> = {
    orders: numbers(ORDERS),
    revenue: numbers(ORDERS.map(value => value === null ? null : value * 1234.5)),
    counted: numbers(ORDERS, 340),
    few: numbers([61, 47]),
    hours: numbers([70, 69, 68, 67, 66, 65, 64, 63], undefined, HOUR),
    first: numbers([]),
    loading: { kind: 'loading', source: null, machineId: null, homeCanLook: false },
    table: { kind: 'no_numbers', source: SOURCE, machineId: null, homeCanLook: false },
    failed: { kind: 'failed', source: SOURCE, machineId: null, homeCanLook: false, message: null },
};

/** One the Home already makes for the same numbers. */
const HOME_CHECK = { kind: 'window', looker: 'home', triggerId: 'specimen' as never,
    set: { automationId: 'specimen', revision: 1, enabled: true, triggers: [{ id: 'specimen', enabled: true }] } as never,
    value: { side: 'below', limit: 50, care: AT_ONCE, when: { ...defaultCheckSchedule('day'), timezone: 'UTC' } } } satisfies ViewCheckRecord;

function Specimen({ scene, name, ...modal }: Readonly<{ scene: string; name: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const home = scene.startsWith('home');
    return <CheckForm {...modal} artifactId="specimen" name={name} record={scene.startsWith('home-saved') ? HOME_CHECK : null} lifetime={lifetime} onNew={() => {}} retry={() => {}}
        sealed={scene === 'home-sealed'} canApprove={scene !== 'home-saved-browser'} read={home ? { ...SCENES.orders!, homeCanLook: true } : SCENES[scene] ?? SCENES.orders!} />;
}

/** The window "Tell me when…" with numbers of its own, for looking at each state. Nothing here is saved. */
export function ViewCheckSpecimen(props: Readonly<{ scene: string; name: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Specimen, ...VIEW_CHECK_SHEET, props });
        return () => Modal.hide(id);
    }, [props.scene, props.name]);
    return <View />;
}
