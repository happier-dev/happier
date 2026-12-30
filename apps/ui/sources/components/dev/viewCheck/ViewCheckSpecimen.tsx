import * as React from 'react';
import { View } from 'react-native';

import { CheckForm, VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import type { CheckPreviewRead } from '@/components/workflows/checks/useCheckPreview';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

const DAY = 86_400_000;
const ORDERS = [61, 59, 63, 60, 62, 48, null, 49, 61, 59, 47, 60, 62, 59, 61, 63, 60, 62, 61, 68, 71, 70, 69, 72, 70, 71, 74, 63];
const SOURCE = { viewRef: { artifactId: 'specimen', revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' } as const;

function numbers(values: readonly (number | null)[], counted?: number): CheckPreviewRead {
    const today = Math.floor(Date.now() / DAY) * DAY;
    const all = values.map((value, index) => ({ period: { from: today - (values.length - index) * DAY, to: today - (values.length - 1 - index) * DAY }, value }));
    return { kind: 'ready', source: SOURCE, machineId: 'specimen', preview: { previewRange: { from: today - 30 * DAY, to: today }, series: {
        periods: all.flatMap(({ period, value }) => value === null ? [] : [{ period, value, ...(counted === undefined ? {} : { sampleCount: counted }) }]),
        missingPeriods: all.filter(({ value }) => value === null).map(({ period }) => period),
        provenance: { queryRef: { rowId: 'specimen' }, completeness: { complete: true } } } } };
}

const SCENES: Readonly<Record<string, CheckPreviewRead>> = {
    orders: numbers(ORDERS),
    revenue: numbers(ORDERS.map(value => value === null ? null : value * 1234.5)),
    counted: numbers(ORDERS, 340),
    few: numbers([61, 47]),
    first: numbers([]),
    loading: { kind: 'loading', source: null, machineId: null },
    table: { kind: 'no_numbers', source: SOURCE, machineId: null },
    failed: { kind: 'failed', source: SOURCE, machineId: null, message: null },
};

function Specimen({ scene, name, ...modal }: Readonly<{ scene: string; name: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    return <CheckForm {...modal} name={name} record={null} lifetime={lifetime} onNew={() => {}} retry={() => {}} read={SCENES[scene] ?? SCENES.orders!} />;
}

/** The window "Tell me when…" with numbers of its own, for looking at each state. Nothing here is saved. */
export function ViewCheckSpecimen(props: Readonly<{ scene: string; name: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Specimen, ...VIEW_CHECK_SHEET, props });
        return () => Modal.hide(id);
    }, [props.scene, props.name]);
    return <View />;
}
