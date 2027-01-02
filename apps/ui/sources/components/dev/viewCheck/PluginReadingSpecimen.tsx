import * as React from 'react';
import { View } from 'react-native';

import type { InputFieldOptionsState } from '@/components/sessions/actions/inputFieldOptionsStore';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { CheckPluginReadingChoices, CheckPluginReadingGroup, type OpenedPluginReading } from '@/components/workflows/checks/CheckPluginReadingRows';
import { CheckSourceGroup, CheckSourceRow } from '@/components/workflows/checks/CheckSourceRows';
import { VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import { Modal } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

const n = 'projects.deployments.monitoring.metric' as const;
const COMPUTER = 'Studio Mac';
const CONNECTION = 'Orders (production)';
const READING: OpenedPluginReading = { title: 'How long a statement takes', computer: COMPUTER, projection: null, choice: {
    action: { pluginId: 'specimen.database', localId: 'stats' }, machineId: 'specimen', presentation: { title: 'How long a statement takes' },
    reading: { measure: 'specimen.mean_time', unit: 'ms', granularity: 'hour', subjectInput: 'statementKey', previousSampleInput: 'previousSample' }, canPreview: false, select: () => undefined } };
const CONNECTIONS: InputFieldOptionsState = { status: 'ready', options: [CONNECTION, 'Orders (staging)', 'Billing'].map(label => ({ value: label, label })) };
const STATEMENTS: InputFieldOptionsState = { status: 'ready', nextCursor: 'more', options: [
    'select o.id, o.total, c.name from orders o join customers c on c.id = o.customer_id where o.created_at > ? order by o.created_at desc limit ?',
    'update stock set left_over = left_over - ? where product_id = ?',
    'select count(*) from visits where day = ?',
].map(label => ({ value: label, label })) };
const QUESTIONS: Readonly<Record<string, Readonly<{ question: string; about: string; state: InputFieldOptionsState }>>> = {
    'reading-connections': { question: 'Connection', about: COMPUTER, state: CONNECTIONS },
    'reading-statements': { question: 'Statement', about: CONNECTION, state: STATEMENTS },
    'reading-loading': { question: 'Statement', about: CONNECTION, state: { status: 'loading', options: [] } },
    'reading-empty': { question: 'Statement', about: CONNECTION, state: { status: 'ready', options: [] } },
    'reading-off': { question: 'Connection', about: COMPUTER, state: { status: 'failed', options: [], errorCode: 'machine_offline' } },
    'reading-removed': { question: 'Statement', about: CONNECTION, state: { status: 'failed', options: [], errorCode: 'database_target_unavailable' } },
};
const nothing = () => {};

/** Dev-only: a number that a plugin reads: its row (`reading-pick`), then what it is read of (`-connections`, `-statements`, `-loading`, `-empty`, `-off`, `-removed`). */
function Window({ scene, setChrome }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    const gutter = useFlowSheetGutterPx();
    const step = QUESTIONS[scene];
    React.useEffect(() => { if (!step) setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`) }); }, [setChrome, step]);
    return <View style={{ paddingHorizontal: gutter, paddingBottom: gutter, gap: 12 }}>
        {step ? <CheckPluginReadingChoices {...step} setChrome={setChrome} retry={nothing} loadMore={nothing} onBack={nothing} onChoose={nothing} /> : <>
            <CompactSearchField value="" onChangeText={nothing} placeholder={t(`${n}.pickSearch`)} />
            <CheckSourceGroup><CheckSourceRow testID="check-number.specimen.orders-per-day" title="Orders per day" icon="chart-line" onPress={nothing} /></CheckSourceGroup>
            <CheckPluginReadingGroup plugin="Database" readings={[READING]} onOpen={nothing} />
        </>}
    </View>;
}

export function PluginReadingSpecimen({ scene }: Readonly<{ scene: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Window, ...VIEW_CHECK_SHEET, props: { scene } });
        return () => Modal.hide(id);
    }, [scene]);
    return <View />;
}
